// Staff till: only the server decides the branch, employee, prices and stock.
// Live writes are explicitly gated until a designated StoreHub test is verified.
import { createHash } from "node:crypto";
import { getJSON, usingRedis, claimStaffCheckout, saveStaffCheckout, acquireCheckoutLock, releaseCheckoutLock } from "./_store.js";
const idPattern=/^[a-zA-Z0-9_-]{15,80}$/;
const money=x=>Math.round(x*100)/100;
const branchName=x=>String(x||"").toLowerCase().replace(/[^a-z0-9]/g,"");
function branchOf(store){
 const n=branchName(store?.name);
 if(n.includes("pattanakarn")||n.includes("phatthanakarn")||n.includes("pattanakan"))return "Pattanakarn";
 if(n.includes("sathorn")||n.includes("sathon"))return "Sathorn";
 return null;
}
const keyOf=(a,id)=>"pos:staff-checkout:"+encodeURIComponent(String(a.id))+":"+id;
const activeKey=a=>"pos:staff-checkout-active:"+encodeURIComponent(String(a.id));
const fail=(status,error)=>({status,body:{error}});
const send=(status,record)=>({status,body:{ok:true,state:record.state,ref:record.ref,requestId:record.requestId,branch:record.receipt.branch,...(record.state==="saved"?{receipt:record.receipt}:{}),...(record.state==="rejected"?{error:"StoreHub rejected the bill. Contact your manager before re-entering."}:{}),...(record.state==="pending"?{message:"Bill outcome unconfirmed. Do not charge again or create another receipt."}:{})}});
function auth(){
 const u=process.env.STOREHUB_USER,k=process.env.STOREHUB_KEY;
 if(!u||!k)throw Error("StoreHub unavailable");
 return "Basic "+Buffer.from(u+":"+k).toString("base64");
}
async function get(path){
 const r=await fetch("https://api.storehubhq.com/"+path,{headers:{Authorization:auth(),Accept:"application/json"},signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error("StoreHub unavailable");
 const data=await r.json();if(!Array.isArray(data))throw Error("Invalid StoreHub response");return data;
}
export function checkoutPricing(products, inventory, input) {
 if(!Array.isArray(input)||!input.length||input.length>50)throw Error("Select 1–50 products");
 const catalog=new Map(products.filter(p=>!p.isParentProduct&&!p.isDeleted&&p.isActive!==false).map(p=>[String(p.id),p]));
 const counts=new Map();for(const x of inventory){const id=String(x.productId??x.id??"");const q=Number(x.quantityOnHand??x.qty??x.quantity??x.stock??x.onHand);if(id&&Number.isFinite(q))counts.set(id,(counts.get(id)||0)+q);}
 const seen=new Set(),items=[];
 for(const line of input){
  if(!line||typeof line.id!=="string"||!Number.isFinite(line.qty)||line.qty<=0||line.qty>1000||Math.abs(line.qty*1000-Math.round(line.qty*1000))>1e-6||seen.has(line.id))throw Error("Invalid product or quantity");
  seen.add(line.id);
  const p=catalog.get(line.id), stock=counts.get(line.id);
  if(!p||!Number.isFinite(stock)||line.qty>stock+1e-8)throw Error("Product unavailable or stock changed. Refresh the cart.");
  const unitPrice=Math.round(Number(p.unitPrice)*1.07);
  if(!Number.isFinite(unitPrice)||unitPrice<=0)throw Error("Product price unavailable");
  if(line.price!==unitPrice)throw Error("Price changed. Refresh the cart.");
  items.push({id:line.id,name:String(p.name||"Product"),qty:line.qty,price:unitPrice,lineTotal:money(unitPrice*line.qty)});
 }
 const subtotal=money(items.reduce((v,i)=>v+i.lineTotal,0));
 // Same service charge as the existing Master till; listed separately.
 const serviceCharge=money(subtotal*0.10),total=money(subtotal+serviceCharge);
 return {items,subtotal,serviceCharge,total};
}
function matches(t,r){
 return t&&t.refId===r.ref&&(t.id??t.transactionId??t._id)&&Number(t.total)===r.receipt.total&&String(t.storeId)===String(r.storeId)&&String(t.employeeId)===String(r.employeeId);
}
async function reconcile(a,key,record){
 if(record.state!=="pending")return record;
 try{
  const start=new Date(record.createdAt).toISOString().slice(0,10);
  const end=new Date(Date.parse(record.createdAt)+86400000).toISOString().slice(0,10);
  for(let page=1;page<=5;page++){
   const rows=await get("transactions?"+new URLSearchParams({from:start,to:end,page:String(page),limit:"100"}));
   if(rows.some(t=>matches(t,record))){
    const saved={...record,state:"saved"};await saveStaffCheckout(key,saved,activeKey(a));return saved;
   }
   if(rows.length<100)break;
  }
 }catch{}
 return record;
}
export async function checkoutStatus(a,id){
 if(!a.canCheckout)return fail(403,"Checkout not authorized");
 if(!usingRedis())return fail(503,"Checkout storage unavailable");
 if(!id){const active=await getJSON(activeKey(a));if(!active)return {status:200,body:{ok:true,state:"none"}};id=active.id;}
 if(!idPattern.test(id||""))return fail(400,"Invalid bill reference");
 const key=keyOf(a,id);const record=await getJSON(key);
 if(!record)return fail(404,"No matching bill");
 const updated=await reconcile(a,key,record);return send(updated.state==="pending"?202:200,updated);
}
export async function checkout(a,b){
 if(!a.canCheckout)return fail(403,"Checkout not authorized");
 if(process.env.STAFF_CHECKOUT_ENABLED!=="1"||!usingRedis())return fail(503,"Live checkout is not enabled. Use the existing till.");
 if(!b||!idPattern.test(b.requestId||"")||!a.branches.includes(b.branch)||!["Pattanakarn","Sathorn"].includes(b.branch))return fail(400,"Invalid bill or branch");
 if(!a.storehubEmployeeId)return fail(409,"Staff employee mapping required");
 // Only cash is enabled until the original StoreHub payment codes for other
 // methods have been confirmed. No payment gateway call or card data.
 if(b.method!=="cash"||b.confirmed!==true)return fail(400,"Confirm cash received");
 const key=keyOf(a,b.requestId);
 const prior=await getJSON(key);if(prior)return send(prior.state==="pending"?202:200,prior);
 const unresolved=await getJSON(activeKey(a));if(unresolved){const record=await getJSON(keyOf(a,unresolved.id));if(record)return send(record.state==="pending"?202:200,record);return fail(409,"Unresolved bill. Contact the manager.");}
 const lock="pos:staff-checkout-lock:"+b.branch;
 const ref="DCK-ST-"+createHash("sha256").update(String(a.id)+":"+b.requestId).digest("hex").slice(0,26);
 if(!await acquireCheckoutLock(lock,ref))return fail(409,"Another bill is being saved. Please wait.");
 try{
  const duplicate=await getJSON(key);if(duplicate)return send(duplicate.state==="pending"?202:200,duplicate);
  const stores=(await get("stores")).filter(s=>s.id!==undefined&&branchOf(s)===b.branch);
  if(stores.length!==1)return fail(409,"Branch store mapping is ambiguous");
  const storeId=stores[0].id;
  const [products,inventory]=await Promise.all([get("products"),get("inventory/"+encodeURIComponent(String(storeId)))]);
  let pricing;try{pricing=checkoutPricing(products,inventory,b.items);}catch(e){return fail(409,e.message);}
  if(b.total!==pricing.total||!Number.isFinite(b.cashGiven)||b.cashGiven<pricing.total||b.cashGiven>1000000||money(b.cashGiven)!==b.cashGiven)return fail(409,"Total changed or cash is insufficient");
  const receipt={ref,createdAt:new Date().toISOString(),branch:b.branch,staff:a.name,method:"cash",cashGiven:b.cashGiven,change:money(b.cashGiven-pricing.total),...pricing};
  const pending={state:"pending",ref,requestId:b.requestId,createdAt:receipt.createdAt,receipt,storeId,employeeId:a.storehubEmployeeId};
  if(!await claimStaffCheckout(key,pending,activeKey(a))){const cur=await getJSON(activeKey(a));const stored=await getJSON(key)||(cur&&await getJSON(keyOf(a,cur.id)));return stored?send(stored.state==="pending"?202:200,stored):fail(409,"Unresolved bill. Contact the manager.");}
  // A timeout or 5xx might mean the upstream received the bill. Never send
  // it again automatically. The durable reservation remains pending.
  let response;
  try{response=await fetch("https://api.storehubhq.com/transactions",{
   method:"POST",headers:{Authorization:auth(),"Content-Type":"application/json",Accept:"application/json"},
   body:JSON.stringify({refId:ref,storeId,employeeId:a.storehubEmployeeId,transactionType:"Sale",transactionTime:receipt.createdAt,subTotal:pricing.subtotal,total:pricing.total,serviceCharge:pricing.serviceCharge,discount:0,items:pricing.items.map(i=>({productId:i.id,quantity:i.qty,unitPrice:i.price,total:i.lineTotal})),payments:[{paymentMethod:"Cash",amount:pricing.total}]}),
   signal:AbortSignal.timeout(15000),
  });}catch{return send(202,pending);}
  // Only a positive acceptance with an identifiable matching transaction
  // is a confirmed receipt. Unclear bodies stay pending for reconciliation.
  if(!response.ok){
   // Even a duplicate conflict may mean StoreHub already has this reference.
   // Do not automatically release a rejected/ambiguous bill for re-entry.
   return send(202,pending);
  }
  let result;try{result=await response.json();}catch{return send(202,pending);}
  const received=result?.data??result?.transaction??result;
  if(!matches(received,pending))return send(202,pending);
  const saved={...pending,state:"saved",receipt};
  try{await saveStaffCheckout(key,saved,activeKey(a));}catch{return send(202,pending);}
  return send(200,saved);
 }finally{try{await releaseCheckoutLock(lock,ref);}catch{}}
}
