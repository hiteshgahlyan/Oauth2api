const {test}=require('node:test');const assert=require('node:assert/strict');
const {verifyWorkerRequest}=require('../domain-mail/auth');
const {RAW_LIMIT}=require('../domain-mail/constants');
const env={MAIL_MODE:'forward',INGEST_URL:'https://api.example.invalid/api/domain-ingest',DOMAIN_MAIL_SECRET:'00'.repeat(32)};
const raw=Buffer.concat([Buffer.from('Subject: test\r\n\r\nfixture\r\n'),Buffer.from([255,0,128])]);
async function run(t,fetcher,options={}) {
 const original=global.fetch;global.fetch=fetcher;t.after(()=>{global.fetch=original;});
 const worker=(await import('../workers/cf-email/index.mjs')).default;
 const rejected=[];const message={from:'from@example.invalid',to:'random@example.invalid',rawSize:raw.length,raw:new Response(raw).body,setReject:s=>rejected.push(s),...options};
 return {invoke:()=>worker.email(message,env,{}),rejected,worker};
}
test('binary transfer, arbitrary new address, auth interoperability and no logs',async t=>{
 const logs=[];const saved=console.log;console.log=(...args)=>logs.push(args);t.after(()=>console.log=saved);
 const {invoke}=await run(t,async(url,options)=>{
  assert.equal(url,env.INGEST_URL);assert.deepEqual(Buffer.from(options.body),raw);assert.equal(options.redirect,'manual');
  const h=options.headers;
  assert.equal(verifyWorkerRequest({secret:env.DOMAIN_MAIL_SECRET,raw:Buffer.from(options.body),timestamp:h['X-Mail-Timestamp'],signature:h['X-Mail-Signature'],encodedFrom:h['X-Mail-From'],encodedTo:h['X-Mail-To']}).to,'random@example.invalid');
  return Response.json({ok:true,id:1},{status:201});
 });await invoke();assert.deepEqual(logs,[]);
});
test('fixed Worker vector matches independent expected signature',async t=>{
 const saved=Date.now;Date.now=()=>1700000000000;t.after(()=>Date.now=saved);
 const {invoke}=await run(t,async(url,options)=>{
  assert.equal(options.headers['X-Mail-Signature'],'c043cd01bf92b822883a504a17bf8448ef7c5be4a95a09ac4386fef381228006');
  return Response.json({ok:true,id:1,duplicate:true});
 },{to:'to@example.invalid',raw:new Response(Buffer.from('Subject: test\r\n\r\nfixture\r\n')).body});await invoke();
});
for(const status of [401,400,403,404,405,415,429,500,502,503,504,302]) test(`status ${status} rejects`,async t=>{
 const {invoke}=await run(t,async()=>new Response('',{status}));await assert.rejects(invoke(),/Mail forwarding failed/);
});
for(const [status,reason] of [[413,'Message too large'],[422,'Invalid MIME message']])test(`permanent ${status}`,async t=>{
 const {invoke,rejected}=await run(t,async()=>new Response('',{status}));await invoke();assert.deepEqual(rejected,[reason]);
});
for(const response of [()=>new Response('<html>login</html>'),()=>Response.json({ok:true,id:1}),()=>Response.json({ok:true,id:-1,duplicate:true}),()=>new Response('')])test('invalid acknowledgement',async t=>{
 const {invoke}=await run(t,async()=>response());await assert.rejects(invoke());
});
test('oversize and invalid configuration do not fetch',async t=>{
 let calls=0;const {invoke,rejected,worker}=await run(t,async()=>{calls++;throw Error();},{rawSize:RAW_LIMIT+1});
 await invoke();assert.equal(calls,0);assert.deepEqual(rejected,['Message too large']);
 for(const patch of [{DOMAIN_MAIL_SECRET:''},{INGEST_URL:'http://example.invalid/api/domain-ingest'},{INGEST_URL:'https://example.invalid/api/domain-ingest?token=x'},{INGEST_URL:'https://user:pass@example.invalid/api/domain-ingest'}]) await assert.rejects(worker.email({}, {...env,...patch},{}));assert.equal(calls,0);
});
test('actual size limit is mirrored',async t=>{
 let calls=0;const {invoke,rejected}=await run(t,async()=>{calls++;},{rawSize:1,raw:new Response(Buffer.alloc(RAW_LIMIT+1)).body});await invoke();assert.equal(calls,0);assert.deepEqual(rejected,['Message too large']);
});
test('network failure and abort propagate',async t=>{
 const {invoke}=await run(t,async()=>{throw Error('synthetic network');});await assert.rejects(invoke());
});
test('15 second timeout signals abort without waiting real time',async t=>{
 const original=global.setTimeout;let timeout;global.setTimeout=(fn,ms)=>{timeout=ms;return original(fn,0);};t.after(()=>global.setTimeout=original);
 const {invoke}=await run(t,async(url,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')))));
 await assert.rejects(invoke());assert.equal(timeout,15000);
});
