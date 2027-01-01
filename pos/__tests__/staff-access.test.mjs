import assert from "node:assert/strict";
import { chromium } from "./_playwright.mjs";
const b=await chromium.launch({headless:true});
let checks=0;
async function expect(p, selector, text){await p.waitForFunction(({selector,source})=>{const e=document.querySelector(selector);return !!e&&!e.hidden&&new RegExp(source).test(e.innerText);},{selector,source:text.source});assert.match(await p.locator(selector).innerText(),text);checks++;}
for(const [width,height] of [[390,844],[1280,900]]){
 const ctx=await b.newContext({viewport:{width,height}}),p=await ctx.newPage();
 const errs=[];p.on("pageerror",e=>errs.push(e.message));
 let logged=false,open=null,history=[];
 const profile={id:9,name:"Fixture Worker",role:"staff",accessMode:"staff",branches:["Pattanakarn","Sathorn"]};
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
   if(action==="stock")return reply(route,200,{ok:true,available:true,items:[{name:branch+" product",sku:"TEST",price:120,quantity:5}]});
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
 await expect(p,"#sales",/100/);await expect(p,"#stockRows",/Pattanakarn product/);
 assert.deepEqual(await p.locator("#branch option").allTextContents(),["Pattanakarn","Sathorn"]);checks++;
 const body=await p.locator("body").innerText();assert.doesNotMatch(body,/Profit|Finance|Cost Value|Management report|Payroll|Supplier/);checks++;
 await p.locator("#aiQuestion").fill("How do I clock out?");await p.locator("#aiSend").click();await expect(p,"#aiAnswer",/SOP.*Clock out/);
 await p.locator("#branch").selectOption("Sathorn");await expect(p,"#stockRows",/Sathorn product/);
 await p.locator("#search").fill("missing");await expect(p,"#stockMsg",/No items/);await p.locator("#search").fill("TEST");await expect(p,"#stockRows",/Sathorn product/);
 await p.locator("#refresh").click();await expect(p,"#status",/Refresh complete/);
 await p.locator("#clock").click();await expect(p,"#clockState",/Sathorn/);
 await p.locator("#note").fill("Fixture shift handover");
 await p.locator("#clock").click();await expect(p,"#history",/Fixture shift handover/);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);checks++;
 await p.locator("#logout").click();await p.locator("#pin").waitFor();assert.equal(await p.locator("#workspace").isVisible(),false);checks++;
 assert.deepEqual(errs,[]);checks++;
 await ctx.close();
}
console.log("Staff browser checks:",checks,"passed (desktop + mobile).");await b.close();
