/* Deliberately separate from the legacy POS. This API never returns the
   management-wide StoreHub payload or accepts identity in client input. */
import { requireSameOrigin } from "./_auth.js";
import { requireStaffSession, publicAccount } from "./_pos-session.mjs";
import { getJSON, updateStaffShift, usingRedis } from "./_store.js";
import { requireRate } from "./_ratelimit.js";
import { staffAsk } from "./_staff-ai.mjs";

const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g,"");
export function branchOf(store) {
  const n = norm(store?.name);
  if (n.includes("pattanakarn") || n.includes("phatthanakarn") || n.includes("pattanakan")) return "Pattanakarn";
  if (n.includes("sathorn") || n.includes("sathon")) return "Sathorn";
  if (n.includes("petchaboon") || n.includes("phetchabun")) return "Petchaboon";
  if (n.includes("phuket")) return "Phuket";
  if (n.includes("bar") || n.includes("224")) return "Bars";
  return null; // Never guess an unfamiliar store's scope.
}
function list(x) { return Array.isArray(x) ? x : []; }
async function sh(path) {
  const u = process.env.STOREHUB_USER, k = process.env.STOREHUB_KEY;
  if (!u || !k) throw new Error("StoreHub is not configured");
  const r = await fetch("https://api.storehubhq.com/"+path,{headers:{Authorization:"Basic "+Buffer.from(u+":"+k).toString("base64"),Accept:"application/json"}});
  if (!r.ok) throw new Error("StoreHub unavailable");
  const j = await r.json();
  if (!Array.isArray(j)) throw new Error("Invalid StoreHub response");
  return j;
}
async function scopedStores(a) {
  return list(await sh("stores")).filter(s=>s.id !== undefined && a.branches.includes(branchOf(s)));
}
const bkkDate = d => Number.isFinite(d) ? new Date(d+7*3600000).toISOString().slice(0,10) : "";
const n = x => Number.isFinite(+x) ? +x : 0;
const qty = x => n(x.quantityOnHand ?? x.qty ?? x.quantity ?? x.stock ?? x.onHand);

export async function ownStock(a, branch) {
  const stores = (await scopedStores(a)).filter(s=>branchOf(s)===branch);
  if (!stores.length) return {available:false,items:[]};
  const [products,...inventory] = await Promise.all([sh("products"),...stores.map(s=>sh("inventory/"+encodeURIComponent(String(s.id))))]);
  const names = new Map(products.map(p=>[String(p.id),p]));
  const counts = new Map();
  for (const rows of inventory) for (const row of rows) {
    const id=String(row.productId??row.id??"");
    if (id) counts.set(id,(counts.get(id)||0)+qty(row));
  }
  // Every field is explicitly allowed: cost, margin, supplier, and unrelated
  // store details are omitted even when upstream adds new columns.
  return {available:true,items:[...counts].map(([id,quantity])=>{
    const p=names.get(id);
    return p ? {id,name:String(p.name||"Product"),sku:String(p.sku||""),category:String(p.category||""),quantity,price:Math.round(n(p.unitPrice)*1.07)} : null;
  }).filter(Boolean).sort((x,y)=>x.name.localeCompare(y.name))};
}
export async function ownSales(a, branch) {
  const stores=(await scopedStores(a)).filter(s=>branchOf(s)===branch);
  if (!stores.length) return {available:false,reason:"branch_unmapped"};
  let employeeId=a.storehubEmployeeId;
  if (!employeeId) {
    const matches=(await sh("employees")).filter(e=>norm(((e.firstName||"")+" "+(e.lastName||"")).trim())===norm(a.name) && e.id!==undefined);
    if (matches.length!==1) return {available:false,reason:"employee_unmapped"};
    employeeId=String(matches[0].id);
  }
  const date=bkkDate(Date.now()), ids=new Set(stores.map(s=>String(s.id)));
  const rows=await sh("transactions?from="+date+"&to="+date);
  const mine=rows.filter(t=>String(t.employeeId??"")===String(employeeId)&&ids.has(String(t.storeId??""))&&t.transactionTime&&bkkDate(new Date(t.transactionTime).getTime())===date);
  const unique=new Set();
  let total=0,bills=0,refunds=0;
  for(const t of mine){
    const id=t.id??t.transactionId??t.refId;
    if(id!==undefined){if(unique.has(String(id)))continue;unique.add(String(id));}
    if(/void/i.test(String(t.transactionType||"")))continue;
    if(/return|refund/i.test(String(t.transactionType||""))){refunds+=Math.abs(n(t.total));total-=Math.abs(n(t.total));}
    else {total+=n(t.total);bills++;}
  }
  return {available:true,date,total:Math.round(total*100)/100,bills,refunds:Math.round(refunds*100)/100};
}
const keyOf = a => "pos:staff-shift:"+encodeURIComponent(String(a.id));
function safeShift(v) {
  const row = x=>x&&typeof x==="object" ? {branch:String(x.branch||""),inAt:String(x.inAt||""),...(x.outAt?{outAt:String(x.outAt),note:String(x.note||"")}:{})}:null;
  return {open:row(v?.open),history:list(v?.history).map(row).filter(Boolean)};
}
export default async function handler(req,res){
  res.setHeader("Cache-Control","private, no-store");
  const a=requireStaffSession(req,res);if(!a)return;
  if (!(await requireRate(req,res,"staff-workspace",60,60))) return;
  const u=new URL(req.url,"https://local.invalid");
  const action=u.searchParams.get("action")||"profile";
  try{
    if(req.method==="GET"){
      if(action==="profile")return res.status(200).json({ok:true,profile:publicAccount(a)});
      if(action==="shifts"){
        if(!usingRedis())return res.status(503).json({error:"Shift tracking is not configured"});
        return res.status(200).json({ok:true,...safeShift(await getJSON(keyOf(a)))});
      }
      if(!["stock","sales"].includes(action))return res.status(400).json({error:"Unknown action"});
      const branch=u.searchParams.get("branch");
      if(!a.branches.includes(branch))return res.status(403).json({error:"Branch not authorized"});
      const data=action==="stock"?await ownStock(a,branch):await ownSales(a,branch);
      return res.status(200).json({ok:true,...data});
    }
    if(req.method==="POST"){
      if(!requireSameOrigin(req,res))return;
      let b=req.body;if(typeof b==="string"){try{b=JSON.parse(b);}catch{b={};}}b=b||{};
      if(action==="ask"){
        const result=await staffAsk(a,b);
        return res.status(result.status).json(result.answer?{ok:true,answer:result.answer,source:result.source}:{error:result.error});
      }
      if(action!=="shift")return res.status(400).json({error:"Unknown action"});
      if(!a.branches.includes(b.branch))return res.status(403).json({error:"Branch not authorized"});
      if(!["in","out"].includes(b.action))return res.status(400).json({error:"Invalid shift action"});
      const note=String(b.note||"").trim().slice(0,1000);
      if(b.action==="out"&&!note)return res.status(400).json({error:"Shift summary required"});
      const result=await updateStaffShift(keyOf(a),b.action,b.branch,new Date().toISOString(),note);
      if(!result.ok)return res.status(409).json({error:result.error});
      return res.status(200).json({ok:true,...safeShift(result.state)});
    }
    return res.status(405).json({error:"GET/POST only"});
  }catch(e){
    // Never leak upstream body, URL, credentials or identifiers.
    console.error("staff-workspace request failed");
    return res.status(502).json({error:"Service unavailable. Please retry."});
  }
}
