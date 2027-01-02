import assert from "node:assert/strict";
process.env.UPSTASH_REDIS_REST_URL="https://redis.test";
process.env.UPSTASH_REDIS_REST_TOKEN="fixture";
process.env.STOREHUB_USER="fixture";
process.env.STOREHUB_KEY="fixture";
const {checkout,checkoutStatus,checkoutPricing,staffCheckoutProductAllowed,staffCheckoutConfigured}=await import("../_staff-checkout.mjs");
const a={id:4,name:"Test cashier",canCheckout:true,branches:["Pattanakarn","Sathorn"],storehubEmployeeId:"e1",viewAdjustedCost:true,staffCostMultiplier:1.1};
const products=[{id:"p1",name:"Coffee",unitPrice:100,cost:25},{id:"p2",name:"Snack",unitPrice:20,cost:10}];
const inventory=[{productId:"p1",quantityOnHand:10},{productId:"p2",quantityOnHand:5}];
const key=new Map();let posts=0,mode="ok",last,expected={price:107,total:117.7};
globalThis.fetch=async(url,opt={})=>{
 if(url==="https://redis.test"){const [cmd,k,v,...rest]=JSON.parse(opt.body);let result=null;
   if(cmd==="GET")result=key.get(k)||null;else if(cmd==="SET"){if(!rest.includes("NX")||!key.has(k)){key.set(k,v);result="OK";}}
   else if(cmd==="EVAL"){
    if(v==="3"){const [record,active,pilot,recordValue,activeValue]=rest;if(key.has(record)||key.has(active)||key.has(pilot))result=0;else{key.set(record,recordValue);key.set(active,activeValue);key.set(pilot,activeValue);result=1;}}else if(v==="2"){const [record,active,recordValue,activeValue]=rest;
     if(k.includes("EXISTS")){if(key.has(record)||key.has(active))result=0;else{key.set(record,recordValue);key.set(active,activeValue);result=1;}}
     else{key.set(record,recordValue);if(key.get(active)===activeValue)key.delete(active);result=1;}
    }else{if(key.get(rest[0])===rest[1])key.delete(rest[0]);result=1;}
   }
   return {ok:true,json:async()=>({result})};
 }
 if(url.endsWith("/stores"))return {ok:true,json:async()=>[{id:"s1",name:"DANK Pattanakarn"},{id:"s2",name:"DANK Sathorn"},{id:"s3",name:"224 Bar"}]};
 if(url.endsWith("/products"))return {ok:true,json:async()=>products};
 if(url.includes("/inventory/"))return {ok:true,json:async()=>inventory};
 if(url.includes("/transactions?")){
  const query=new URL(url).searchParams;assert(query.has("from")&&query.has("to"));assert(!query.has("page"));
  return {ok:true,json:async()=>mode==="reconcile"?[last]:mode==="wrong-ref"?[{...last,refId:"another"}]:mode==="cancelled"?[{...last,isCancelled:true}]:mode==="ambiguous"?[last,{...last,invoiceNumber:"other"}]:[]};
 }
 if(url.endsWith("/transactions")&&opt.method==="POST"){
  posts++;const b=JSON.parse(opt.body);assert.equal(b.storeId,"s1");assert.equal(b.employeeId,"e1");assert.equal(b.total,expected.total);assert.equal(b.payments[0].amount,expected.total);assert.equal(b.items[0].unitPrice,expected.price);assert.equal(b.discount,0);assert(!("cost" in b.items[0]));last={...b,invoiceNumber:"INV-001"};
  if(mode==="timeout")throw Error("network timeout");
  return {ok:true,json:async()=>last};
 }
 throw Error("unexpected");
};
const body={requestId:"id-123456789012345",branch:"Pattanakarn",items:[{id:"p1",price:107,qty:1}],total:117.7,cashGiven:200,method:"cash",confirmed:true};
const p=checkoutPricing(products,inventory,body.items);assert.equal(p.subtotal,107);assert.equal(p.serviceCharge,10.7);assert.equal(p.total,117.7);
assert.throws(()=>checkoutPricing(products,inventory,[{id:"p1",price:1,qty:1}]),/Price changed/);
assert.throws(()=>checkoutPricing(products,inventory,[{id:"p1",price:107,qty:11}]),/stock changed/);
assert.throws(()=>checkoutPricing(products,inventory,[body.items[0],body.items[0]]),/Invalid/);
const priced=(mode,value,account=a,ps=products)=>checkoutPricing(ps,inventory,[{...body.items[0],discount:{mode,value}}],account);
assert.equal(priced("percent",10).items[0].price,96.3);
assert.equal(priced("amount",10).items[0].price,97);
assert.equal(priced("price",27.5).items[0].price,27.5);
assert.equal(priced("price",27.5).total,30.25);
assert.equal(priced("price",27.5).undiscountedTotal,117.7);
assert.equal(priced("price",27.5).discount,79.5);
assert.throws(()=>priced("price",27.49),/Below staff cost/);
assert.throws(()=>priced("percent",75),/Below staff cost/);
assert.throws(()=>priced("amount",80),/Below staff cost/);
assert.throws(()=>priced("price",108),/exceeds original/);
assert.throws(()=>priced("percent",101),/0–100/);
assert.throws(()=>priced("percent",-1),/valid discount/);
assert.throws(()=>priced("price",27.499),/valid discount/);
assert.throws(()=>priced("price",44,{...a,viewAdjustedCost:false}),/Cost unavailable/);
assert.throws(()=>priced("price",44,a,[{...products[0],cost:null}]),/Cost unavailable/);
assert.throws(()=>priced("none",0,a,[{...products[0],cost:100}]),/Below staff cost/);

assert.equal((await checkout(a,body)).status,503);
process.env.STAFF_CHECKOUT_PILOT_ENABLED="1";
process.env.STAFF_CHECKOUT_PILOT_STAFF_ID="4";
process.env.STAFF_CHECKOUT_PILOT_ID="fixture-pilot-0001";
process.env.STAFF_CHECKOUT_PILOT_TOTAL="117.7";
assert.equal(staffCheckoutConfigured(a),false);
assert.equal((await checkout(a,body)).status,503);
process.env.STAFF_CHECKOUT_ALLOWED_PRODUCTS=JSON.stringify({p1:"Coffee"});
assert.equal(staffCheckoutConfigured(a),true);
process.env.VERCEL_ENV="preview";assert.equal((await checkout(a,body)).status,503);assert.equal(posts,0);delete process.env.VERCEL_ENV;
assert.equal(staffCheckoutProductAllowed(products[0]),true);
assert.equal(staffCheckoutProductAllowed(products[1]),false);
assert.equal(staffCheckoutProductAllowed({id:"p1",name:"Renamed coffee"}),false);
assert.equal(staffCheckoutProductAllowed({id:"p3",name:"Unapproved item"}),false);
assert.equal((await checkout(a,{...body,items:[{id:"p2",price:21,qty:1}],total:23.1})).status,403);
assert.equal(posts,0);
assert.equal((await checkout(a,{...body,branch:"Sathorn"})).status,400);
assert.equal((await checkout(a,{...body,items:[{...body.items[0],qty:2}]})).status,400);
assert.equal((await checkout({...a,id:5},body)).status,503);
assert.equal((await checkout({...a,canCheckout:false},body)).status,403);
assert.equal((await checkout(a,{...body,branch:"Bars"})).status,400);
assert.equal((await checkout(a,{...body,method:"transfer"})).status,400);
assert.equal((await checkout(a,{...body,items:[{id:"p1",price:1,qty:1}]})).status,409);
assert.equal((await checkout(a,{...body,cashGiven:10})).status,409);assert.equal(posts,0);
// Malicious client cannot supply a lower floor or computed price.
assert.equal((await checkout(a,{...body,items:[{...body.items[0],staffCost:1,discount:{mode:"price",value:27.49}}],total:30.24})).status,409);
assert.equal((await checkout(a,{...body,items:[{...body.items[0],discount:{mode:"price",value:50}}],total:117.7})).status,409);
assert.equal(posts,0);

let r=await checkout(a,body);assert.equal(r.body.state,"saved");assert.equal(r.body.receipt.change,82.3);assert.equal(r.body.receipt.storehubBillId,"INV-001");assert.equal(posts,1);
assert.doesNotMatch(JSON.stringify(r.body),/"cost"|employeeId|storeId/);
r=await checkout(a,body);assert.equal(r.body.state,"saved");assert.equal(posts,1);
const b={...body,requestId:"id-223456789012345"};
assert.equal((await checkout(a,b)).status,409);assert.equal(posts,1);
process.env.STAFF_CHECKOUT_PILOT_ID="fixture-pilot-0002";mode="timeout";
r=await checkout(a,b);assert.equal(r.status,202);assert.equal(r.body.state,"pending");assert.equal(posts,2);
r=await checkout(a,b);assert.equal(r.status,202);assert.equal(posts,2);
r=await checkout(a,{...body,requestId:"id-323456789012345"});assert.equal(r.body.requestId,b.requestId);assert.equal(posts,2);
r=await checkoutStatus(a,b.requestId);assert.equal(r.status,202);
for(const invalid of ["wrong-ref","cancelled","ambiguous"]){mode=invalid;r=await checkoutStatus(a,b.requestId);assert.equal(r.body.state,"pending");assert.equal(posts,2);}
mode="reconcile";r=await checkoutStatus(a,b.requestId);assert.equal(r.body.state,"saved");assert.equal(r.body.receipt.storehubBillId,"INV-001");assert.equal(posts,2);
assert.equal((await checkoutStatus({...a,id:99},b.requestId)).status,404);
process.env.STAFF_CHECKOUT_PILOT_ID="fixture-pilot-0003";mode="ok";expected={price:50,total:55};
const discounted={...body,requestId:"id-423456789012345",items:[{...body.items[0],discount:{mode:"price",value:50}}],total:55,cashGiven:55};
r=await checkout(a,discounted);assert.equal(r.body.state,"saved");assert.equal(r.body.receipt.discount,57);assert.equal(r.body.receipt.grossSubtotal,107);assert.equal(r.body.receipt.total,55);assert.equal(posts,3);assert.equal(last.items[0].unitPrice,50);
assert.doesNotMatch(JSON.stringify(r.body),/"cost"|employeeId|storeId/);
assert.equal((await checkout(a,{...discounted,requestId:"id-523456789012345"})).status,409);assert.equal(posts,3);

// A confirmed no-cash test remains auditable and may be reconciled later,
// but cannot be represented to Staff as a paid receipt or replayed.
process.env.STAFF_CHECKOUT_PILOT_ID="fixture-pilot-0004";mode="timeout";expected={price:50,total:55};
const test={...discounted,requestId:"id-623456789012345"};
r=await checkout(a,test);assert.equal(r.body.state,"pending");assert.equal(posts,4);
const testKey="pos:staff-checkout:4:"+test.requestId;
const testRecord=JSON.parse(key.get(testKey));key.set(testKey,JSON.stringify({...testRecord,testOnly:{noCashReceived:true}}));
r=await checkoutStatus(a,test.requestId);assert.equal(r.status,200);assert.equal(r.body.state,"test_closed");assert(!r.body.receipt);assert.equal(posts,4);
mode="reconcile";r=await checkoutStatus(a,test.requestId);assert.equal(r.body.state,"test_review");assert(!r.body.receipt);assert.equal(posts,4);
r=await checkout(a,test);assert.equal(r.body.state,"test_review");assert.equal(posts,4);
console.log("Staff checkout: permissions, price/stock validation, Master service charge, cash validation, durable idempotency, uncertain outcome and reconciliation passed.");
