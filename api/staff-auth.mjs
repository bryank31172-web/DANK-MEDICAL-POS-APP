/* POST /api/staff-auth — server-managed PINs only. All credentials are
   supplied via Vercel configuration; no PIN is sent to the browser. */
import { requireSameOrigin } from "./_auth.js";
import { rateLimit } from "./_ratelimit.js";
import { usingRedis } from "./_store.js";
import { lookupAccount, publicAccount, issueSession, readSession, setSessionCookie, sessionConfigured } from "./_pos-session.mjs";

const DENY = { ok: false, error: "invalid" };
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method === "GET") {
    const a = readSession(req);
    return a ? res.status(200).json({ok:true,...publicAccount(a)}) : res.status(401).json(DENY);
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST only" });
  if (!requireSameOrigin(req, res)) return;
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  if (body.action === "logout") {
    setSessionCookie(res,null);
    return res.status(200).json({ok:true});
  }
  const verifyOnly = body.action === "verify";
  if (!verifyOnly) setSessionCookie(res,null);
  const limit = await rateLimit(req,"staff_auth",8,300);
  if (sessionConfigured() && process.env.VERCEL && (!usingRedis() || !limit.count)) return res.status(503).json({ok:false,error:"Login is temporarily unavailable"});
  if (!limit.ok) { res.setHeader("Retry-After",String(Math.max(1,limit.retryAfter))); return res.status(429).json({ok:false,error:"Too many attempts"}); }
  if (!process.env.MASTER_PIN && !process.env.STAFF_PINS) {
    return res.status(200).json({ok:false,error:"not configured"});
  }
  const pin = body.pin;
  if (typeof pin !== "string" || (pin.length < 4 || pin.length > 32)) return res.status(200).json(DENY);
  const a = lookupAccount(pin);
  if (!a) return res.status(200).json(DENY);
  // A staff PIN cannot authorize another person's claim.
  if (verifyOnly) return a.access === "management" ? res.status(200).json({ok:true,...publicAccount(a)}) : res.status(200).json(DENY);
  if (a.access === "staff" && (!sessionConfigured() || !a.branches.length)) return res.status(503).json({ok:false,error:"Staff account is not configured"});
  const token = issueSession(a);
  if (token) setSessionCookie(res,token);
  return res.status(200).json({ok:true,...publicAccount(a)});
}
