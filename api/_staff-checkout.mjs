// Staff till: only the server decides the branch, employee, prices and stock.
// Live writes are explicitly gated until a designated StoreHub test is verified.
import { createHash } from "node:crypto";
import { adjustedStaffCost, discountedPrice } from "../assets/staff-discount.mjs";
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
const pilotKey=()=> "pos:staff-checkout-pilot:"+encodeURIComponent(process.env.STAFF_CHECKOUT_PILOT_ID||"");
const activeKey=a=>"pos:staff-checkout-active:"+encodeURIComponent(String(a.id));
const fail=(status,error)=>({status,body:{error}});
// A manager-confirmed test records no real cash. Keep the original attempt
// and pilot reservation for reconciliation; never issue a paid receipt for it.
const send=(status,record)=>record.testOnly?.noCashReceived===true?{status:200,body:{ok:true,state:record.state==="saved"?"test_review":"test_closed",ref:record.ref,requestId:record.requestId,branch:record.receipt.branch}}:({status,body:{ok:true,state:record.state,ref:record.ref,requestId:record.requestId,branch:record.receipt.branch,...(record.state==="saved"?{receipt:record.receipt}:{}),...(record.state==="rejected"?{error:"StoreHub rejected the bill. Contact your manager before re-entering."}:{}),...(record.state==="pending"?{message:"Bill outcome unconfirmed. Do not charge again or create another receipt."}:{})}});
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
// Only verified ordinary, non-alcoholic retail items can be authorized.
// Exact StoreHub product IDs must be configured and matched to an exact name;
// ambiguous, renamed or unconfigured products stay unavailable for checkout.
const ordinaryRetailName = name => /^(?:\(coffee (?:frappe|hot|iced)\) (?:cappuccino|latte|mocha|americano|espresso)|coffee|soft drink|\(drink\) soft drink \( coke , fanta , schweppes, sprite a&w \)|\(drink\) monster energy|snack|\(snack\) ice cream ete (?:bolarn|size l|size xl|stick))$/i.test(String(name||"").trim());
function checkoutAllowlist(){
 try{
  const v=JSON.parse(process.env.STAFF_CHECKOUT_ALLOWED_PRODUCTS||"{}");
  return v&&typeof v==="object"&&!Array.isArray(v)?v:{};
 }catch{return {};}
}
export function staffCheckoutProductAllowed(p){
 const id=String(p?.id??""),name=String(p?.name||"").trim(),allowed=checkoutAllowlist();
 return !!id&&Object.hasOwn(allowed,id)&&allowed[id]===name&&ordinaryRetailName(name);
}
export function staffCheckoutConfigured(a){
 return !!a?.canCheckout&&!!a.storehubEmployeeId&&process.env.STAFF_CHECKOUT_PILOT_ENABLED==="1"&&String(a.id)===process.env.STAFF_CHECKOUT_PILOT_STAFF_ID&&idPattern.test(process.env.STAFF_CHECKOUT_PILOT_ID||"")&&Object.keys(checkoutAllowlist()).length===1&&usingRedis()&&!!process.env.STOREHUB_USER&&!!process.env.STOREHUB_KEY&&Object.values(checkoutAllowlist()).some(ordinaryRetailName);
}
export async function staffCheckoutAvailable(a,branch){
 if(!staffCheckoutConfigured(a)||branch!=="Pattanakarn")return false;
 try{return !await getJSON(pilotKey())&&!await getJSON(activeKey(a));}catch{return false;}
}
export function checkoutPricing(products, inventory, input, account = null) {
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
  // Ignore any client-supplied floor/cost or computed discounted price.
  const floor=account?.viewAdjustedCost===true?adjustedStaffCost(p.cost,account.staffCostMultiplier):null;
  const requested=line.discount===undefined?{mode:"none"}:line.discount;
  const price=discountedPrice(unitPrice,floor,requested);
  const listTotal=money(unitPrice*line.qty),lineTotal=money(price*line.qty);
  items.push({id:line.id,name:String(p.name||"Product"),qty:line.qty,listPrice:unitPrice,price,lineTotal,discount:money(listTotal-lineTotal)});
 }
 const grossSubtotal=money(items.reduce((v,i)=>v+money(i.listPrice*i.qty),0)),subtotal=money(items.reduce((v,i)=>v+i.lineTotal,0));
 const discount=money(grossSubtotal-subtotal);
 // Same service charge as the existing Master till, on the net sale amount.
 const serviceCharge=money(subtotal*0.10),total=money(subtotal+serviceCharge);
 const undiscountedTotal=money(grossSubtotal+money(grossSubtotal*0.10));
 return {items,grossSubtotal,subtotal,discount,serviceCharge,total,undiscountedTotal};
}
// StoreHub's live transaction list uses invoiceNumber, not an internal id.
// Keep legacy identifiers as a fallback, but never infer a receipt from a total
// alone. A voided or ambiguous bill is not a successful checkout.
const billId=t=>[t?.invoiceNumber,t?.id,t?.transactionId,t?._id].find(v=>(typeof v==="string"&&v.trim())||(typeof v==="number"&&Number.isFinite(v)&&v>0));
function matches(t,r){
 return !!(t&&t.refId===r.ref&&billId(t)&&t.isCancelled!==true&&Number(t.total)===r.receipt.total&&String(t.storeId)===String(r.storeId)&&String(t.employeeId)===String(r.employeeId));
}
async function reconcile(a,key,record){
 if(record.state!=="pending")return record;
 try{
  // Bangkok business date; query the same inclusive date-range API used by
  // the management reporting proxy. Do not POST again, even if no row exists.
  const localTime=Date.parse(record.createdAt)+7*3600000;
  const start=new Date(localTime).toISOString().slice(0,10);
  const end=new Date(localTime+86400000).toISOString().slice(0,10);
  const rows=await get("transactions?"+new URLSearchParams({from:start,to:end}));
  const candidates=rows.filter(t=>matches(t,record));
  if(candidates.length===1){
   const saved={...record,state:"saved",receipt:{...record.receipt,storehubBillId:String(billId(candidates[0]))}};await saveStaffCheckout(key,saved,activeKey(a));return saved;
  }
 }catch{console.warn("Staff checkout: reconciliation read unavailable");}
 return record;
}
export async function checkoutStatus(a,id){
 if(!a.canCheckout)return fail(403,"Checkout not authorized");
 if(!usingRedis())return fail(503,"Checkout storage unavailable");
 if(!id){const active=await getJSON(activeKey(a))||(staffCheckoutConfigured(a)?await getJSON(pilotKey()):null);if(!active)return {status:200,body:{ok:true,state:"none"}};id=active.id;}
 if(!idPattern.test(id||""))return fail(400,"Invalid bill reference");
 const key=keyOf(a,id);const record=await getJSON(key);
 if(!record)return fail(404,"No matching bill");
 const updated=await reconcile(a,key,record);return send(updated.state==="pending"?202:200,updated);
}
export async function checkout(a,b){
 if(process.env.VERCEL_ENV==="preview")return fail(503,"Preview only — no bill recorded.");
 if(!a.canCheckout)return fail(403,"Checkout not authorized");
 if(!staffCheckoutConfigured(a))return fail(503,"Live checkout is not configured.");
 if(!b||!idPattern.test(b.requestId||"")||!a.branches.includes(b.branch)||b.branch!=="Pattanakarn")return fail(400,"Invalid bill or branch");
 if(!a.storehubEmployeeId)return fail(409,"Staff employee mapping required");
 // Only cash is enabled until the original StoreHub payment codes for other
 // methods have been confirmed. No payment gateway call or card data.
 if(b.method!=="cash"||b.confirmed!==true)return fail(400,"Confirm cash received");
 if(!Array.isArray(b.items)||b.items.length!==1||b.items[0]?.qty!==1)return fail(400,"Pilot is limited to one coffee.");
 const key=keyOf(a,b.requestId);
 const prior=await getJSON(key);if(prior)return send(prior.state==="pending"?202:200,prior);
 const unresolved=await getJSON(activeKey(a));if(unresolved){const record=await getJSON(keyOf(a,unresolved.id));if(record)return send(record.state==="pending"?202:200,record);return fail(409,"Unresolved bill. Contact the manager.");}
 if(await getJSON(pilotKey()))return fail(409,"Pilot already used. Do not accept another payment.");
 const lock="pos:staff-checkout-lock:"+b.branch;
 const ref="DCK-ST-"+createHash("sha256").update(String(a.id)+":"+b.requestId).digest("hex").slice(0,26);
 if(!await acquireCheckoutLock(lock,ref))return fail(409,"Another bill is being saved. Please wait.");
 try{
  const duplicate=await getJSON(key);if(duplicate)return send(duplicate.state==="pending"?202:200,duplicate);
  const stores=(await get("stores")).filter(s=>s.id!==undefined&&branchOf(s)===b.branch);
  if(stores.length!==1)return fail(409,"Branch store mapping is ambiguous");
  const storeId=stores[0].id;
  const [products,inventory]=await Promise.all([get("products"),get("inventory/"+encodeURIComponent(String(storeId)))]);
  let pricing;try{
   // The allowlist is enforced server-side on the fresh upstream catalogue.
   // A client cannot override it by crafting a checkout request.
   pricing=checkoutPricing(products,inventory,b.items,a);
   const allowedIds=new Set(products.filter(staffCheckoutProductAllowed).map(p=>String(p.id)));
   if(pricing.items.some(i=>!allowedIds.has(i.id)))return fail(403,"Product not approved for Staff checkout.");
  }catch(e){return fail(409,e.message);}
  if(pricing.undiscountedTotal!==Number(process.env.STAFF_CHECKOUT_PILOT_TOTAL)||b.total!==pricing.total||!Number.isFinite(b.cashGiven)||b.cashGiven<pricing.total||b.cashGiven>1000000||money(b.cashGiven)!==b.cashGiven)return fail(409,"Total changed or cash is insufficient");
  const receipt={ref,createdAt:new Date().toISOString(),branch:b.branch,staff:a.name,method:"cash",cashGiven:b.cashGiven,change:money(b.cashGiven-pricing.total),...pricing};
  const pending={state:"pending",ref,requestId:b.requestId,createdAt:receipt.createdAt,receipt,storeId,employeeId:a.storehubEmployeeId};
  if(!await claimStaffCheckout(key,pending,activeKey(a),pilotKey())){const cur=await getJSON(activeKey(a));const stored=await getJSON(key)||(cur&&await getJSON(keyOf(a,cur.id)));return stored?send(stored.state==="pending"?202:200,stored):fail(409,"Unresolved bill. Contact the manager.");}
  // A timeout or 5xx might mean the upstream received the bill. Never send
  // it again automatically. The durable reservation remains pending.
  let response;
  try{response=await fetch("https://api.storehubhq.com/transactions",{
   method:"POST",headers:{Authorization:auth(),"Content-Type":"application/json",Accept:"application/json"},
   // Submit the net line prices to avoid discount being taken twice. Original price
   // and the discount amount remain in the durable scoped receipt for audit.
   body:JSON.stringify({refId:ref,storeId,employeeId:a.storehubEmployeeId,transactionType:"Sale",transactionTime:receipt.createdAt,subTotal:pricing.subtotal,total:pricing.total,serviceCharge:pricing.serviceCharge,discount:0,items:pricing.items.map(i=>({productId:i.id,quantity:i.qty,unitPrice:i.price,total:i.lineTotal})),payments:[{paymentMethod:"Cash",amount:pricing.total}]}),
   signal:AbortSignal.timeout(15000),
  });}catch{console.warn("Staff checkout: StoreHub POST network outcome unknown");return send(202,pending);}
  // Only a positive acceptance with an identifiable matching transaction
  // is a confirmed receipt. Unclear bodies stay pending for reconciliation.
  if(!response.ok){
   // Even a duplicate conflict may mean StoreHub already has this reference.
   // Do not automatically release a rejected/ambiguous bill for re-entry.
   console.warn("Staff checkout: StoreHub POST HTTP",response.status);
   return send(202,pending);
  }
  let result;try{result=await response.json();}catch{console.warn("Staff checkout: StoreHub POST response is not JSON");return send(202,pending);}
  const received=result?.data??result?.transaction??result;
  if(!matches(received,pending)){console.warn("Staff checkout: StoreHub POST response not confirmed");return send(202,pending);}
  const saved={...pending,state:"saved",receipt:{...receipt,storehubBillId:String(billId(received))}};
  try{await saveStaffCheckout(key,saved,activeKey(a));}catch{return send(202,pending);}
  return send(200,saved);
 }finally{try{await releaseCheckoutLock(lock,ref);}catch{}}
}
