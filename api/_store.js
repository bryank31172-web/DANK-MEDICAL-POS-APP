/* ============================================================
   Thread storage adapter.
   Production: Upstash Redis (free tier). Either naming works:
     UPSTASH_REDIS_REST_URL   / UPSTASH_REDIS_REST_TOKEN   (upstash.com direct)
     KV_REST_API_URL          / KV_REST_API_TOKEN          (Vercel Marketplace)
   The Vercel → Upstash integration injects only the KV_* pair, so reading just
   the UPSTASH_* names left the store silently in memory-only mode on a
   deployment that had a database attached and looked correctly configured.
   Without them: in-memory store — fine for local testing, but on
   Vercel serverless memory isn't shared between instances, so set
   Upstash before going live with staff chat.
   ============================================================ */

const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
// The read-only token is a last resort: reads work, writes fail loudly,
// which is still better than silently losing every write to memory.
const TOK = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN
  || process.env.KV_REST_API_READ_ONLY_TOKEN || "";
const mem = globalThis.__dankMem || (globalThis.__dankMem = new Map());

export const usingRedis = () => Boolean(URL_ && TOK);

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOK}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`redis ${r.status}`);
  return (await r.json()).result;
}

export async function getJSON(key) {
  if (usingRedis()) {
    const v = await redis(["GET", key]);
    return v ? JSON.parse(v) : null;
  }
  return mem.has(key) ? JSON.parse(mem.get(key)) : null;
}

export async function setJSON(key, val, ttlSeconds = 60 * 60 * 24 * 14) {
  const s = JSON.stringify(val);
  if (usingRedis()) return redis(["SET", key, s, "EX", String(ttlSeconds)]);
  mem.set(key, s);
}

/* Counter used by the rate limiters. Redis INCR is atomic, which is what makes
   the limit hold when two requests from the same address land on different
   serverless instances at the same moment; the in-memory fallback is
   per-instance and best-effort, like everything else here without Upstash.
   Kept in its own map so a counter can never be mistaken for a JSON value. */
const counts = globalThis.__dankCounts || (globalThis.__dankCounts = new Map());

export async function bump(key, ttlSeconds) {
  if (usingRedis()) {
    const n = Number(await redis(["INCR", key]));
    if (n === 1) await redis(["EXPIRE", key, String(Math.max(1, Math.round(ttlSeconds)))]);
    return n;
  }
  const now = Date.now();
  if (counts.size > 5000) for (const [k, v] of counts) if (v.exp <= now) counts.delete(k);
  const rec = counts.get(key);
  if (!rec || rec.exp <= now) {
    counts.set(key, { n: 1, exp: now + ttlSeconds * 1000 });
    return 1;
  }
  rec.n += 1;
  return rec.n;
}

/* How many ids stay in the live index, and how many are kept behind it.
   These used to be one number, 200, and anything past it was dropped on the
   floor by `idx.slice(0, 200)` on every single add. The staff console's Orders
   tab reads this index and nothing else, so the 201st order silently deleted
   the oldest one from the only place staff could see it — and since POST
   /api/order needs no key, a few hundred junk orders were enough to erase a
   real day's work. Now the overflow is moved to a companion archive index
   instead of being discarded, so an id can fall off the first page but never
   out of the system. */
const INDEX_LIVE_MAX = 2000;
const INDEX_ARCHIVE_MAX = 20000;
const archiveKey = (key) => key + ":archive";

export async function indexAdd(id, key = "threads:index") {
  const idx = (await getJSON(key)) || [];
  if (idx.includes(id)) return;
  idx.unshift(id);
  if (idx.length > INDEX_LIVE_MAX) {
    const overflow = idx.splice(INDEX_LIVE_MAX); // the oldest ids on the live page
    const ak = archiveKey(key);
    const archived = (await getJSON(ak)) || [];
    // Both lists are newest-first and everything overflowing is newer than
    // anything already archived, so concatenating in this order keeps the sort.
    await setJSON(ak, overflow.concat(archived).slice(0, INDEX_ARCHIVE_MAX));
  }
  await setJSON(key, idx);
}

export async function indexList(key = "threads:index", { includeArchive = false } = {}) {
  const live = (await getJSON(key)) || [];
  if (!includeArchive) return live;
  return live.concat((await getJSON(archiveKey(key))) || []);
}

// Atomic worker-specific clock change. A durable Redis store is mandatory;
// a disconnected instance must not tell an employee their shift was recorded.
export async function updateStaffShift(key, action, branch, at, note) {
  if (!usingRedis()) throw new Error("Staff shift storage unavailable");
  const script = `
local raw = redis.call('GET', KEYS[1])
local state = raw and cjson.decode(raw) or {history={}}
local action, branch, at, note = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
if action == 'in' then
  if state.open then return cjson.encode({ok=false,error='Shift already open'}) end
  state.open = {branch=branch,inAt=at}
elseif action == 'out' then
  if not state.open then return cjson.encode({ok=false,error='No open shift'}) end
  if state.open.branch ~= branch then return cjson.encode({ok=false,error='Clock out at the same branch'}) end
  state.open.outAt=at
  state.open.note=note
  table.insert(state.history,1,state.open)
  state.open=nil
  while #state.history > 366 do table.remove(state.history) end
else
  return cjson.encode({ok=false,error='Invalid action'})
end
redis.call('SET',KEYS[1],cjson.encode(state),'EX',63072000)
return cjson.encode({ok=true,state=state})
`;
  const result = await redis(["EVAL",script,"1",key,action,branch,at,note]);
  return JSON.parse(result);
}


// Atomic durable checkout reservation. No fallback to process-local storage:
// once an external payment is acknowledged, a timeout must never create a
// second transaction or silently drop the bill.
export async function claimStaffCheckout(key, value, activeKey, pilotKey) {
  if (!usingRedis()) throw new Error("Checkout storage unavailable");
  const script="if redis.call('EXISTS',KEYS[1]) == 1 or redis.call('EXISTS',KEYS[2]) == 1 or redis.call('EXISTS',KEYS[3]) == 1 then return 0 end redis.call('SET',KEYS[1],ARGV[1],'EX',63072000) redis.call('SET',KEYS[2],ARGV[2],'EX',63072000) redis.call('SET',KEYS[3],ARGV[2],'EX',63072000) return 1";
  return Number(await redis(["EVAL",script,"3",key,activeKey,pilotKey,JSON.stringify(value),JSON.stringify({id:value.requestId})]))===1;
}
export async function saveStaffCheckout(key, value, activeKey) {
  if (!usingRedis()) throw new Error("Checkout storage unavailable");
  const script="redis.call('SET',KEYS[1],ARGV[1],'EX',63072000) if redis.call('GET',KEYS[2])==ARGV[2] then redis.call('DEL',KEYS[2]) end return 1";
  if(Number(await redis(["EVAL",script,"2",key,activeKey,JSON.stringify(value),JSON.stringify({id:value.requestId})]))!==1)throw new Error("Checkout storage unavailable");
}
export async function acquireCheckoutLock(key, owner) {
  if (!usingRedis()) throw new Error("Checkout storage unavailable");
  return (await redis(["SET",key,owner,"NX","EX","120"]))==="OK";
}
export async function releaseCheckoutLock(key, owner) {
  if (!usingRedis()) return;
  await redis(["EVAL","if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end","1",key,owner]);
}
