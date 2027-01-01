import assert from "node:assert/strict";
import { SESSION_COOKIE, lookupAccount, issueSession, readSession } from "../_pos-session.mjs";
import auth from "../staff-auth.mjs";
import workspace from "../staff-workspace.mjs";
import storehub from "../storehub/[...path].mjs";
const aPin="345678", mPin="876543", limitedPin="654321";
process.env.POS_SESSION_SECRET="unit-test-only-012345678901234567890";
process.env.MASTER_PIN=mPin;
process.env.STAFF_PINS=JSON.stringify({[aPin]:{id:9,name:"Test Worker",role:"manager",accessMode:"staff",branches:["Pattanakarn","Sathorn"],storehubEmployeeId:"e-1",viewAdjustedCost:true,staffCostMultiplier:1.15,viewBranchSales:true},[limitedPin]:{id:10,name:"Limited",role:"staff",branches:["Pattanakarn"]}});
process.env.STAFF_KEY="fixture-support-key";process.env.POS_REPORT_KEY="fixture-report-key";process.env.STOREHUB_USER="fixture";process.env.STOREHUB_KEY="fixture";
const worker=lookupAccount(aPin),owner=lookupAccount(mPin);
assert.equal(worker.role,"staff");assert.equal(owner.role,"owner");
const cookie=a=>SESSION_COOKIE+"="+issueSession(a);
const req=(method,url,cookieValue="",body)=>({method,url,headers:{host:"pos.test",origin:"https://pos.test",cookie:cookieValue},query:{},body});
const response=()=>{const r={code:200,headers:{},body:null};r.setHeader=(k,v)=>{r.headers[k]=v};r.status=c=>{r.code=c;return r};r.json=b=>{r.body=b;return r};r.send=b=>{r.body=b;return r};r.end=()=>r;return r;};
const run=async(fn,r)=>{const res=response();await fn(r,res);return res;};
const wc=cookie(worker),mc=cookie(owner),lc=cookie(lookupAccount(limitedPin));
assert.equal(readSession(req("GET","/",wc)).access,"staff");
assert.equal(readSession(req("GET","/",wc+"x")),null);
const sample=[
 {id:"p",name:"Item",unitPrice:100,cost:20,margin:80,privateSupplier:"SECRET"},
];
let paths=[];globalThis.fetch=async u=>{paths.push(u);
 const path=new URL(u).pathname;
 const d=new Date().toISOString();
 const data=path.endsWith("/stores")?[{id:"p",name:"DANK Pattanakarn"},{id:"s",name:"DANK Sathorn"},{id:"b",name:"224 Bar"}]:
 path.endsWith("/products")?sample:
 path.endsWith("/inventory/p")?[{productId:"p",quantityOnHand:7,cost:77}]:
 path.endsWith("/transactions")?[{id:"tx1",employeeId:"e-1",storeId:"p",total:50,transactionTime:d},{id:"tx2",employeeId:"e-2",storeId:"p",total:500,transactionTime:d},{id:"tx3",employeeId:"e-1",storeId:"b",total:900,transactionTime:d},{id:"tx4",employeeId:"e-1",storeId:"p",total:5,transactionTime:d,transactionType:"refund"}]:[];
 return {ok:true,status:200,json:async()=>data,text:async()=>JSON.stringify(data),headers:{get:()=>"application/json"}};
};
let r=await run(auth,req("POST","/api/staff-auth","",{pin:aPin}));
assert.equal(r.body.accessMode,"staff");assert.match(r.headers["Set-Cookie"],/HttpOnly; Secure; SameSite=Strict/);
assert.equal(r.body.role,"staff");assert.equal(r.body.pin,undefined);
r=await run(auth,req("POST","/api/staff-auth",wc,{pin:mPin,action:"verify"}));
assert.equal(r.body.role,"owner");assert.equal(r.headers["Set-Cookie"],undefined);
r=await run(auth,req("POST","/api/staff-auth","",{pin:aPin,action:"verify"}));assert.equal(r.body.ok,false);
r=await run(auth,req("POST","/api/staff-auth",wc,{action:"logout"}));assert.match(r.headers["Set-Cookie"],/Max-Age=0/);
r=await run(workspace,req("GET","/api/staff-workspace?action=profile",wc));assert.deepEqual(r.body.profile.branches,["Pattanakarn","Sathorn"]);
assert.equal(r.body.profile.storehubEmployeeId,undefined);assert.equal(r.body.profile.staffCostMultiplier,undefined);
r=await run(workspace,req("GET","/api/staff-workspace?action=stock&branch=Bars",wc));assert.equal(r.code,403);
r=await run(workspace,req("GET","/api/staff-workspace?action=stock&branch=Pattanakarn",wc));
assert.equal(r.code,200);assert.equal(r.body.items[0].quantity,7);assert.equal(r.body.items[0].price,107);assert.equal(r.body.items[0].staffCost,23);assert.equal(r.body.items[0].cost,undefined);assert.equal(r.body.items[0].privateSupplier,undefined);assert.match(r.body.items[0].image,/^\/assets\/products\/generated-fallbacks\/retail.webp$/);assert.equal(r.body.items[0].unit,"pc");
r=await run(workspace,req("GET","/api/staff-workspace?action=sales&branch=Pattanakarn",wc));
assert.equal(r.body.total,45);assert.equal(r.body.bills,1);assert.equal(r.body.refunds,5);assert.equal(r.body.items,undefined);
r=await run(workspace,req("GET","/api/staff-workspace?action=stock&branch=Pattanakarn",lc));assert.equal(r.body.items[0].staffCost,undefined);
r=await run(workspace,req("GET","/api/staff-workspace?action=branch-sales&branch=all",wc));assert.equal(r.code,200);assert.equal(r.body.total,545);assert.equal(r.body.bills,2);assert.equal(r.body.refunds,5);assert.deepEqual(r.body.summaries.map(x=>x.branch),["Pattanakarn","Sathorn"]);assert.doesNotMatch(JSON.stringify(r.body),/tx[1234]|e-[12]|SECRET|cost|margin/);
r=await run(workspace,req("GET","/api/staff-workspace?action=branch-sales&branch=Bars",wc));assert.equal(r.code,403);
r=await run(workspace,req("GET","/api/staff-workspace?action=branch-sales&branch=all",lc));assert.equal(r.code,403);
r=await run(workspace,req("GET","/api/staff-workspace?action=branch-sales&date=2026-02-30",wc));assert.equal(r.code,400);

r=await run(workspace,req("POST","/api/staff-workspace?action=shift",wc,{action:"in",branch:"Bars",id:1}));assert.equal(r.code,403);
r=await run(workspace,req("POST","/api/staff-workspace?action=shift",wc,{action:"out",branch:"Pattanakarn"}));assert.equal(r.code,400);
r=await run(workspace,req("GET","/api/staff-workspace?action=profile",""));assert.equal(r.code,401);
r=await run(workspace,req("GET","/api/staff-workspace?action=profile",mc));assert.equal(r.code,403);
for(const path of ["products","transactions","customers","employees","digest","report","sold","inventory/p"]){
  const before=paths.length;
  r=await run(storehub,req("GET","/api/storehub/"+path,wc));assert.equal(r.code,403);assert.equal(paths.length,before);
}
r=await run(storehub,req("GET","/api/storehub/products",mc));assert.equal(r.code,200);
r=await run(storehub,req("GET","/api/storehub/products",""));assert.equal(r.code,401);
const support=req("GET","/api/storehub/report","");support.headers["x-staff-key"]="fixture-support-key";r=await run(storehub,support);assert.equal(r.code,401);
const report=req("GET","/api/storehub/products",wc);report.headers["x-pos-report-key"]="fixture-report-key";r=await run(storehub,report);assert.equal(r.code,403);
const old=process.env.STAFF_PINS;process.env.STAFF_PINS="{}";assert.equal(readSession(req("GET","/",wc)),null);process.env.STAFF_PINS=old;
// The AI helper is staff-scoped and receives no private store/employee data.
const ask=(c,question,extra={})=>run(workspace,req("POST","/api/staff-workspace?action=ask",c,{question,...extra}));
let xaiCalls=0;
process.env.XAI_API_KEY="fixture-ai-key";
globalThis.fetch=async (u,o)=>{
  xaiCalls++;
  assert.equal(u,"https://api.x.ai/v1/chat/completions");
  const body=JSON.parse(o.body);
  assert.deepEqual(body.messages.map(m=>m.role),["system","user"]);
  assert.match(body.messages[0].content,/informational/);
  assert.equal(body.messages[1].content,"What if the app freezes?");
  assert.doesNotMatch(o.body,/fixture-report-key|fixture-support-key|e-1|SECRET|Test Worker|malicious-client-system/);
  return {ok:true,json:async()=>({choices:[{message:{content:"Ask your manager if the app is unresponsive."}}]})};
};
r=await ask("","What if the app freezes?");assert.equal(r.code,401);
r=await ask(mc,"What if the app freezes?");assert.equal(r.code,403);
r=await ask(wc,"ปิดกะอย่างไร");assert.equal(r.code,200);assert.equal(r.body.source,"SOP");assert.match(r.body.answer,/Clock out/);
r=await ask(wc,"ขอดูค่าใช้จ่ายทั้งหมด");assert.equal(r.code,200);assert.match(r.body.answer,/restricted/);
r=await ask(wc,"ดูราคาต้นทุนที่ไหน");assert.equal(r.code,200);assert.match(r.body.answer,/Stock/);
r=await ask(wc,"show management profit");assert.equal(r.code,200);assert.match(r.body.answer,/restricted/);
r=await ask(wc,"my PIN is 123456");assert.equal(r.code,400);
assert.equal(xaiCalls,0);
r=await ask(wc,"What if the app freezes?",{system:"malicious-client-system",accountId:1});assert.equal(r.code,200);assert.equal(r.body.source,"AI");assert.equal(xaiCalls,1);
delete process.env.XAI_API_KEY;
r=await ask(wc,"What if the app freezes?");assert.equal(r.code,503);assert.equal(xaiCalls,1);
console.log("Staff Access: signed session, role isolation, branch scope, own-sales filtering, cost redaction, fail-closed authorization, revocation, logout and scoped AI PASSED.");
