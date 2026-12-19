const {test}=require('node:test');const assert=require('node:assert/strict');
const {createHmac,createHash}=require('node:crypto');
const {buildCanonicalString}=require('../domain-mail/auth');
const query=require('../api/domain-mail');const rawHandler=require('../lib/domain-ingest');const moe=require('../lib/moemail-webhook');
function env(t,patch={}) {const names=['VERCEL','PASSWORD','DOMAIN_MAIL_DOMAINS','DOMAIN_MAIL_SECRET','MOEMAIL_WEBHOOK_TOKEN'];const saved=Object.fromEntries(names.map(n=>[n,process.env[n]]));for(const n of names)delete process.env[n];process.env.DOMAIN_MAIL_DOMAINS='example.invalid';Object.assign(process.env,patch);t.after(()=>{for(const n of names){if(saved[n]===undefined)delete process.env[n];else process.env[n]=saved[n];}});}
function res(){return {headers:{},setHeader(k,v){this.headers[k]=v;},status(s){this.code=s;return this;},json(b){this.body=b;return this;}};}
async function call(body,repository={},handler=query,extra={}){const r=res();await handler({method:'POST',body,domainRepository:repository,vpsAuthorized:true,...extra},r);assert.equal(r.headers['Cache-Control'],'no-store');return r;}
test('Vercel exits without loading database',async t=>{env(t,{VERCEL:'1'});for(const handler of [query,rawHandler,moe])assert.equal((await call({},null,handler)).code,501);});
test('query auth and validation happen before repository access',async t=>{
 env(t,{PASSWORD:'synthetic'});
 for(const password of [undefined,'wrong','synthetic'])assert.equal((await call({action:'latest',address:'a@example.invalid',password},{},query,{vpsAuthorized:false})).code,401);
 assert.equal((await call({action:'latest',address:'a@example.invalid',password:'synthetic'},{getLatestMessage:()=>null})).code,200);
 delete process.env.PASSWORD;
 for(const body of [{},{action:'bad'},{action:'get',id:0},{action:'get',id:'1'},{action:'list',address:'a@example.invalid',domain:'example.invalid'},{action:'list',address:'a@example.invalid',limit:101},{action:'list',address:'a@example.invalid',offset:10001},{action:'latest',domain:'example.invalid',from:2,to:1},{action:'latest',domain:'example.invalid',limit:1},{action:'otp',domain:'example.invalid'},{action:'otp',address:'a@example.invalid',from:0,to:86400001}])assert.equal((await call(body)).code,400,JSON.stringify(body));
 for(const handler of [query,rawHandler,moe]) {const r=await call({},null,handler,{method:'GET'});assert.equal(r.code,405);assert.equal(r.headers.Allow,'POST');}
});
test('list redaction, null details, missing id and OTP defaults',async t=>{
 env(t);
 const r=await call({action:'list',domain:'EXAMPLE.invalid'},{listMessages:input=>{assert.equal(input.domain,'example.invalid');return [{id:1,attachments_json:null,body_text:'PRIVATE',otp_json:'PRIVATE',raw_mime:'PRIVATE'}];}});assert.equal(r.body.items[0].attachmentCount,null);assert.ok(!JSON.stringify(r.body).includes('PRIVATE'));
 assert.deepEqual((await call({action:'latest',address:'a@example.invalid'},{getLatestMessage:()=>null})).body,{message:null});
 assert.equal((await call({action:'get',id:1},{getMessageById:()=>null})).code,404);
 const before=Date.now();const empty=await call({action:'otp',address:'a@example.invalid'},{getLatestOtp:input=>{assert.equal(input.to-input.from,600000);assert.ok(input.to>=before);return null;}});assert.deepEqual(empty.body,{code:null,messageId:null,context:null});
 const otp=await call({action:'otp',address:'a@example.invalid',from:0,to:86400000},{getLatestOtp:()=>({id:2,otp_json:'{"code":"012345","context":"test","source":"text","keyword":"OTP"}'})});assert.equal(otp.body.code,'012345');assert.equal(otp.body.messageId,2);
});
test('ingest auth failure never uses repository',async t=>{
 env(t,{DOMAIN_MAIL_DOMAINS:'example.invalid'});let calls=0;const repository={insertMessage(){calls++;}};
 assert.equal((await call(Buffer.from('test'),repository,rawHandler)).code,503);
 process.env.DOMAIN_MAIL_SECRET='00'.repeat(32);
 assert.equal((await call(Buffer.from('test'),repository,rawHandler)).code,401);
 process.env.MOEMAIL_WEBHOOK_TOKEN='11'.repeat(32);
 assert.equal((await call({},repository,moe,{query:{token:['11'.repeat(32),'11'.repeat(32)]}})).code,401);assert.equal(calls,0);
});
test('authenticated handlers and duplicate status',async t=>{
 const secret='00'.repeat(32),token='11'.repeat(32);env(t,{DOMAIN_MAIL_DOMAINS:'example.invalid',DOMAIN_MAIL_SECRET:secret,MOEMAIL_WEBHOOK_TOKEN:token});
 const raw=Buffer.from('Subject: test\r\n\r\nfixture'),timestamp=String(Math.floor(Date.now()/1000)),encodedFrom='-',encodedTo=Buffer.from('a@example.invalid').toString('base64url');
 const signature=createHmac('sha256',Buffer.from(secret,'hex')).update(buildCanonicalString({timestamp,encodedFrom,encodedTo,rawSha256Hex:createHash('sha256').update(raw).digest('hex')})).digest('hex');
 const headers={'x-mail-timestamp':timestamp,'x-mail-from':encodedFrom,'x-mail-to':encodedTo,'x-mail-signature':signature};
 const repository={insertMessage:()=>({ok:true,id:42,duplicate:true})};
 const r=await call(raw,repository,rawHandler,{headers,domainParseMime:async()=>({})});assert.equal(r.code,200);assert.equal(r.body.id,42);
 const m=await call({messageId:1,toAddress:'a@example.invalid'},repository,moe,{headers:{'x-webhook-event':'new_message'},query:{token}});assert.equal(m.code,200);assert.equal(m.body.id,42);
});
test('dedicated parsers, prechecks, concurrency release and safe errors',async t=>{
 env(t,{DOMAIN_MAIL_DOMAINS:'example.invalid',DOMAIN_MAIL_SECRET:'00'.repeat(32),MOEMAIL_WEBHOOK_TOKEN:'11'.repeat(32)});
 const {EventEmitter}=require('node:events');
 const routes={},pending=[],parserOptions=[];
 const express={raw(options){parserOptions.push(options);return (req,res,next)=>pending.push({req,res,next});},json(options){parserOptions.push(options);return(req,res,next)=>pending.push({req,res,next});}};
 require('../domain-mail/http').mountIngestRoutes({all(path,handler){routes[path]=handler;}},express);
 assert.equal(parserOptions[0].limit,10485760);assert.equal(parserOptions[0].inflate,false);assert.equal(parserOptions[1].limit,2097152);
 function response(){const r=Object.assign(new EventEmitter(),res());const json=r.json;r.json=function(body){json.call(this,body);this.emit('finish');return this;};return r;}
 const headers={'x-mail-timestamp':String(Math.floor(Date.now()/1000)),'x-mail-signature':'00'.repeat(32),'x-mail-from':'-','x-mail-to':'YQ','content-type':'message/rfc822'};
 function request(patch={},path='/api/domain-ingest'){const r=response();routes[path]({method:'POST',headers:{...headers,...patch},query:{token:process.env.MOEMAIL_WEBHOOK_TOKEN}},r);return r;}
 assert.equal(request({'content-type':'application/json'}).code,415);
 assert.equal(request({'content-encoding':'gzip'}).code,415);
 assert.equal(request({'content-length':String(10485761)}).code,413);
 const active=Array.from({length:4},()=>request());assert.equal(pending.length,4);assert.equal(request().code,503);
 active[0].emit('close');active[0].emit('finish');request();assert.equal(pending.length,5);assert.equal(request().code,503);
 for(const item of pending.splice(0))item.next(Object.assign(new Error('PRIVATE BODY'),{type:'entity.too.large'}));
 const next=request();assert.equal(next.code,undefined);assert.equal(pending.length,1);pending.pop().next(Object.assign(new Error('PRIVATE BODY'),{type:'entity.parse.failed'}));assert.equal(next.code,400);assert.ok(!JSON.stringify(next.body).includes('PRIVATE'));
 const json=request({'content-type':'application/json','x-webhook-event':'new_message'},'/api/moemail-webhook');pending.pop().next(Object.assign(new Error('PRIVATE'),{type:'entity.parse.failed'}));assert.equal(json.code,400);
});
test('verified window replay returns original ACK without reparsing and failures retry',async t=>{
 const secret='00'.repeat(32);env(t,{DOMAIN_MAIL_DOMAINS:'example.invalid',DOMAIN_MAIL_SECRET:secret});
 const raw=Buffer.from('Subject: replay\r\n\r\nOTP 012345');
 const timestamp=String(Math.floor(Date.now()/1000)),encodedFrom='-',encodedTo=Buffer.from('a@example.invalid').toString('base64url');
 const signature=createHmac('sha256',Buffer.from(secret,'hex')).update(buildCanonicalString({timestamp,encodedFrom,encodedTo,rawSha256Hex:createHash('sha256').update(raw).digest('hex')})).digest('hex');
 const headers={'x-mail-timestamp':timestamp,'x-mail-from':encodedFrom,'x-mail-to':encodedTo,'x-mail-signature':signature};
 let parses=0,inserts=0,fail=true;
 const repository={insertMessage(){inserts++;return {ok:true,id:7,duplicate:false};}};
 const extra={headers,domainParseMime:async()=>{parses++;if(fail)throw Error('temporary');return {text:'OTP 012345'};}};
 assert.equal((await call(raw,repository,rawHandler,extra)).code,500);fail=false;
 const responses=await Promise.all(Array.from({length:4},()=>call(raw,repository,rawHandler,extra)));
 responses.push(await call(raw,repository,rawHandler,extra));
 for(const response of responses){assert.equal(response.code,201);assert.deepEqual(response.body,{ok:true,id:7,duplicate:false});}
 assert.equal(parses,2);assert.equal(inserts,1);
 assert.equal((await call(Buffer.concat([raw,Buffer.from('tampered')]),repository,rawHandler,extra)).code,401);
 assert.equal(parses,2);
});
