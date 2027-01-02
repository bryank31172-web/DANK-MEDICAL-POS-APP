import assert from "node:assert/strict";
import { chromium } from "./_playwright.mjs";
const b=await chromium.launch({headless:true});
let checks=0;
async function expect(p, selector, text){await p.waitForFunction(({selector,source})=>{const e=document.querySelector(selector);return !!e&&!e.hidden&&new RegExp(source).test(e.innerText);},{selector,source:text.source});assert.match(await p.locator(selector).innerText(),text);checks++;}
for(const [width,height] of [[390,844],[1280,900]]){
 const ctx=await b.newContext({viewport:{width,height}}),p=await ctx.newPage();
 const errs=[];p.on("pageerror",e=>errs.push(e.message));
 let logged=false,open=null,history=[];
 const profile={id:9,name:"Fixture Worker",role:"staff",accessMode:"staff",branches:["Pattanakarn","Sathorn"],viewAdjustedCost:true,viewBranchSales:true,canCheckout:true,checkoutEnabled:true};
 const reply=(route,status,body)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
 await p.route("**/api/staff-auth",async route=>{
   const q=route.request().postDataJSON()||{};
   if(q.action==="logout"){logged=false;return reply(route,200,{ok:true});}
   if(q.pin==="345678"){logged=true;return reply(route,200,{ok:true,...profile});}
   return reply(route,200,{ok:false,error:"invalid"});
 });
 await p.route("**/api/staff-workspace?*",route=>{
   const u=new URL(route.request().url()),action=u.searchParams.get("action"),branch=u.searchParams.get("branch");
   if(!logged)return reply(route,401,{error:"Staff authentication required"});
   if(action==="profile")return reply(route,200,{ok:true,profile});
   if(action==="ask"){assert.equal(route.request().postDataJSON().question,"How do I clock out?");return reply(route,200,{ok:true,answer:"Enter a shift summary and tap Clock out.",source:"SOP"});}
   if(action==="checkout-status")return reply(route,200,{ok:true,state:"none"});
   if(action==="checkout"){const q=route.request().postDataJSON();assert.equal(q.total,55);assert.equal(q.cashGiven,60);assert.equal(q.items[0].qty,1);assert.equal(q.branch,"Pattanakarn");assert.deepEqual(q.items[0].discount,{mode:"price",value:50});return reply(route,200,{ok:true,state:"saved",requestId:q.requestId,branch:q.branch,receipt:{ref:"DCK-FIXTURE",branch:q.branch,createdAt:"2027-01-02T08:00:00Z",items:[{name:"Pattanakarn product",qty:1,lineTotal:50}],grossSubtotal:120,discount:70,serviceCharge:5,total:55,cashGiven:60,change:5}});}
   if(action==="stock")return reply(route,200,{ok:true,available:true,items:[{id:"prod1",name:branch+" product",sku:"TEST",price:120,staffCost:44,quantity:5,checkoutAllowed:branch==="Pattanakarn"}]});
   if(action==="branch-sales")return reply(route,200,{ok:true,available:true,date:u.searchParams.get("date"),total:branch==="all"?300:150,bills:3,refunds:0,summaries:[{branch:branch==="all"?"Pattanakarn":branch,total:150,bills:3,refunds:0}]});
   if(action==="sales")return reply(route,200,{ok:true,available:true,date:"2027-01-01",total:100,bills:2,refunds:0});
   if(action==="shifts")return reply(route,200,{ok:true,open,history});
   if(action==="shift"){
     const q=route.request().postDataJSON();
     if(q.action==="in")open={branch:q.branch,inAt:"2027-01-01T08:00:00Z"};
     else {history=[{...open,outAt:"2027-01-01T09:00:00Z",note:q.note}];open=null;}
     return reply(route,200,{ok:true,open,history});
   }
   return reply(route,400,{error:"unknown"});
 });
 await p.goto("http://127.0.0.1:8799/staff-access.html");
 await p.locator("#pin").fill("111111");await p.locator("#loginBtn").click();await expect(p,"#loginMsg",/Sign-in failed/);
 await p.locator("#pin").fill("345678");await p.locator("#loginBtn").click();await expect(p,"#name",/Fixture Worker/);
 await p.locator("#tabs [data-view=shift]").click();await expect(p,"#sales",/100/);await p.locator("[data-view=inventory]").click();await expect(p,"#stockRows",/Pattanakarn product/);await expect(p,"#stockRows",/฿44/);await expect(p,"#stockRows",/฿120/);
 assert.deepEqual(await p.locator("#branch option").allTextContents(),["Pattanakarn","Sathorn"]);checks++;
 const body=await p.locator("body").innerText();assert.doesNotMatch(body,/Profit|Finance|Management report|Payroll|Supplier|ค่าใช้จ่าย|เงินเดือน|กำไร/);checks++;
 await p.locator("#moreBtn").click();await p.locator("#moreMenu [data-view=assistant]").click();await p.locator("#aiQuestion").fill("How do I clock out?");await p.locator("#aiSend").click();await expect(p,"#aiAnswer",/SOP.*Clock out/);
 await p.locator("#moreBtn").click();await p.locator("#moreMenu [data-view=dashboard]").click();await expect(p,"#branchTotal",/300/);await p.locator("#salesScope").selectOption("Sathorn");await expect(p,"#branchTotal",/150/);await p.locator("[data-view=inventory]").click();if(width<640)await p.locator("#branch").selectOption("Sathorn");else await p.locator("#headerBranches button").filter({hasText:"Sathorn"}).click();await expect(p,"#stockRows",/Sathorn product/);
 await p.locator("#search").fill("missing");await expect(p,"#stockMsg",/No items/);await p.locator("#search").fill("TEST");await expect(p,"#stockRows",/Sathorn product/);
 await p.locator("#refresh").click();await expect(p,"#status",/Refresh complete/);
 await p.locator("#tabs [data-view=pos]").click();
 assert.equal(await p.locator("#posProducts button").first().isEnabled(),false);
 await p.locator("#posBranches button").filter({hasText:"Pattanakarn"}).click();
 await p.waitForFunction(()=>document.querySelector("#posProducts button:not(:disabled)"));
 await p.locator("#posProducts button").first().click();if(width<640)await p.locator("#jumpCart").click();await expect(p,"#cartTotal",/132/);
 assert.equal(await p.locator("#cartItems button[aria-label^='เพิ่มจำนวน']").isEnabled(),false);
 await p.locator("[data-discount=percent]").click();await p.locator("#discountValue").fill("10");await expect(p,"#cartTotal",/118.8/);await expect(p,"#cartDiscount",/12/);
 await p.locator("#discountValue").fill("90");await expect(p,"#discountError",/ต่ำกว่าต้นทุน/);assert.equal(await p.locator("#checkoutBtn").isEnabled(),false);
 await p.locator("[data-discount=amount]").click();await p.locator("#discountValue").fill("20");await expect(p,"#cartTotal",/110/);
 await p.locator("[data-discount=price]").click();await p.locator("#discountValue").fill("43.99");await expect(p,"#discountError",/ต่ำกว่าต้นทุน/);
 await p.locator("#discountValue").fill("44");await expect(p,"#cartTotal",/48.4/);
 await p.locator("#discountValue").fill("50");await expect(p,"#cartTotal",/55/);await expect(p,"#cartDiscount",/70/);
 await p.locator("#cashGiven").fill("60");await expect(p,"#cashChange",/5/);
 assert.equal(await p.locator("#checkoutBtn").isEnabled(),false);
 await p.locator("#cashConfirm").check();await p.locator("#checkoutBtn").click();await expect(p,"#receiptDetails",/DCK-FIXTURE/);await expect(p,"#receiptDetails",/Discount/);
 await p.locator("#newSale").click();assert.equal(await p.locator("#receipt").isVisible(),false);checks++;
 if(width<640)await p.locator("#branch").selectOption("Sathorn");else await p.locator("#headerBranches button").filter({hasText:"Sathorn"}).click();

 await p.locator("#tabs [data-view=shift]").click();await p.locator("#clock").click();await expect(p,"#clockState",/Sathorn/);
 await p.locator("#note").fill("Fixture shift handover");
 await p.locator("#clock").click();await expect(p,"#history",/Fixture shift handover/);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);checks++;
 // The master-style operations menu remains navigable without pretending
 // that disconnected modules have data. Exercise each within Staff scope.
 for(const view of ["pos","crm","orders","work","workshifts","kitchen","scale","bar","marketing","suggest","staff","reports"]){
   const tab=p.locator('#tabs [data-view="'+view+'"]');
   if(await tab.count()&&await tab.isVisible())await tab.click();
   else {await p.locator("#moreBtn").click();await p.locator('#moreMenu [data-view="'+view+'"]').click();}
   assert.equal(await p.locator("[data-page]:visible").count(),1);checks++;
   assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);checks++;
 }
 await p.locator("#logout").click();await p.locator("#pin").waitFor();assert.equal(await p.locator("#workspace").isVisible(),false);checks++;
 assert.deepEqual(errs,[]);checks++;
 await ctx.close();
}
console.log("Staff browser checks:",checks,"passed (desktop + mobile).");await b.close();
