function mkRes(){const r={code:200,body:null,headers:{}};
  r.setHeader=(k,v)=>{r.headers[k]=v;};r.status=c=>{r.code=c;return r;};
  r.json=b=>{r.body=b;return r;};r.send=b=>{r.body=b;return r;};r.end=()=>r;return r;}
const {default:sh}=await import('../storehub/[...path].mjs');
let pass=0,fail=0;
const ok=(n,c,e='')=>{c?(pass++,console.log('  ✓',n)):(fail++,console.log('  ✗',n,e));};
process.env.STOREHUB_USER='u';process.env.STOREHUB_KEY='k';
globalThis.fetch=async()=>({ok:true,status:200,json:async()=>([{id:1,name:'secret product'}]),text:async()=>JSON.stringify([{id:1,name:'secret product'}]),headers:{get:()=>"application/json"}});

console.log('\nstorehub proxy access control');
// 1. bare URL in a browser address bar: no Origin, no Referer
let res=mkRes();
await sh({method:'GET',url:'/api/storehub/customers',headers:{host:'pos.test'},query:{}},res);
ok('bare URL (no origin/referer) is refused', res.code===401, res.code+' '+JSON.stringify(res.body).slice(0,90));

// 2. another site calling it
res=mkRes();
await sh({method:'GET',url:'/api/storehub/customers',headers:{host:'pos.test',origin:'https://evil.example'},query:{}},res);
ok('cross-origin is refused', res.code===401, res.code);

// 3. the POS itself
res=mkRes();
await sh({method:'GET',url:'/api/storehub/products',headers:{host:'pos.test',origin:'https://pos.test'},query:{}},res);
ok('POS same-origin without authenticated session is refused', res.code===401);

// 4. script with STAFF_KEY
process.env.POS_REPORT_KEY='fixture-report-key';
process.env.STAFF_KEY='fixture-support-key';
res=mkRes();
await sh({method:'GET',url:'/api/storehub/products',headers:{host:'pos.test','x-pos-report-key':'fixture-report-key'},query:{}},res);
ok('private report key integration passes the guard', res.code===200, 'did not reach upstream');

// 5. wrong key
res=mkRes();
await sh({method:'GET',url:'/api/storehub/products',headers:{host:'pos.test','x-pos-report-key':'wrong'},query:{}},res);
ok('wrong report key refused', res.code===401, res.code);

console.log(`\n${fail?'FAIL':'PASS'} — ${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
