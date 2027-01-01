/* Deliberately separate from the legacy POS. This API never returns the
   management-wide StoreHub payload or accepts identity in client input. */
import { requireSameOrigin } from "./_auth.js";
import { requireStaffSession, publicAccount } from "./_pos-session.mjs";
import { getJSON, updateStaffShift, usingRedis } from "./_store.js";
import { requireRate } from "./_ratelimit.js";
import { staffAsk } from "./_staff-ai.mjs";
import { checkout, checkoutStatus, staffCheckoutProductAllowed, staffCheckoutAvailable } from "./_staff-checkout.mjs";
import { applyPhotos, generatedPhotoFor } from "./_photos.js";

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
const money = x => Math.round(x*100)/100;
const staffCost = (raw,multiplier) => {
  // A missing cost is not a zero-cost item. No guessed or inferred value.
  if(raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw)) || Number(raw)<=0) return null;
  return money(Number(raw)*multiplier);
};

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
  // Only explicitly allowed fields. An authorized staff account gets the
  // transformed staff cost, never the raw StoreHub cost or other private values.
  const allowCheckout=await staffCheckoutAvailable(a,branch);
  const rows=[...counts].map(([id,quantity])=>{
    const p=names.get(id);
    return p ? {id,name:String(p.name||"Product"),sku:String(p.sku||""),category:String(p.category||"Other"),unit:/weed|flower|top|hash|bud/i.test(String(p.category||"")+" "+String(p.name||"").slice(0,30))?"g":"pc",quantity,price:Math.round(n(p.unitPrice)*1.07),...(a.viewAdjustedCost ? {staffCost:staffCost(p.cost,a.staffCostMultiplier)}:{}),...(a.canCheckout?{checkoutAllowed:allowCheckout&&staffCheckoutProductAllowed(p)}:{})} : null;
  }).filter(Boolean).sort((x,y)=>x.name.localeCompare(y.name));
  return {available:true,items:(await applyPhotos(rows)).map(p=>({...p,fallbackImage:generatedPhotoFor(p)}))};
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
// Return totals only, from the selected authorized branches, for a Bangkok
// calendar day. Refuse partial pagination, never report an incomplete zero.
export async function branchSales(a, branch, date) {
  const stores=(await scopedStores(a)).filter(s=>branch==="all"||branchOf(s)===branch);
  const byStore=new Map(stores.map(s=>[String(s.id),branchOf(s)]));
  const branches=(branch==="all"?a.branches:[branch]);
  if(!branches.every(b=>[...byStore.values()].includes(b)))return {available:false,reason:"branch_unmapped"};
  const start=new Date(date+"T00:00:00+07:00"),end=new Date(start.getTime()+86400000);
  const seen=new Set(),result=new Map(branches.map(b=>[b,{branch:b,total:0,bills:0,refunds:0}]));
  let complete=false;
  for(let page=1;page<=50;page++){
    const query=new URLSearchParams({from:start.toISOString(),to:end.toISOString(),page:String(page),limit:"100"});
    const rows=await sh("transactions?"+query);
    let added=0;
    for(const t of rows){
      const id=t.id??t.transactionId??t.refId??t._id;
      const ts=t.transactionTime??t.createdAt??t.date;
      if(!id||seen.has(String(id)))continue;
      seen.add(String(id));added++;
      if(bkkDate(Date.parse(ts))!==date)continue;
      const r=result.get(byStore.get(String(t.storeId??"")));
      if(!r)continue;
      const type=String(t.transactionType??t.type??"sale").toLowerCase();
      if(/void|cancel/.test(type)||t.isVoid===true)continue;
      if(/refund|return/.test(type)){r.refunds+=Math.abs(n(t.total));r.total-=Math.abs(n(t.total));}
      else if(type==="sale"||type==="sales"||type===""){r.total+=n(t.total);r.bills++;}
    }
    if(rows.length<100){complete=true;break;}
    if(!added)break;
  }
  if(!complete)throw new Error("Incomplete sales");
  const summaries=[...result.values()].map(r=>({...r,total:money(r.total),refunds:money(r.refunds)}));
  return {available:true,date,summaries,total:money(summaries.reduce((v,r)=>v+r.total,0)),bills:summaries.reduce((v,r)=>v+r.bills,0),refunds:money(summaries.reduce((v,r)=>v+r.refunds,0))};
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
      if(action==="checkout-status"){const result=await checkoutStatus(a,u.searchParams.get("id"));return res.status(result.status).json(result.body);}
      if(action==="shifts"){
        if(!usingRedis())return res.status(503).json({error:"Shift tracking is not configured"});
        return res.status(200).json({ok:true,...safeShift(await getJSON(keyOf(a)))});
      }
      if(action==="branch-sales"){
        if(!a.viewBranchSales)return res.status(403).json({error:"Branch sales not authorized"});
        const branch=u.searchParams.get("branch")||"all";
        if(branch!=="all"&&!a.branches.includes(branch))return res.status(403).json({error:"Branch not authorized"});
        const date=u.searchParams.get("date")||bkkDate(Date.now());
        if(!/^20\d{2}-\d{2}-\d{2}$/.test(date)||bkkDate(Date.parse(date+"T00:00:00+07:00"))!==date||date>bkkDate(Date.now()))return res.status(400).json({error:"Invalid sales date"});
        return res.status(200).json({ok:true,...await branchSales(a,branch,date)});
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
      if(action==="checkout"){const result=await checkout(a,b);return res.status(result.status).json(result.body);}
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
