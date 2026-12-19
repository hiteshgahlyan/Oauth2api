const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {query}=require('../domain-mail/query');
const {createDomainRepository,migrateDomainSchema,SCHEMA_SQL,EXTRA_SQL}=require('../domain-mail/repository');
const allowed=new Set(['example.invalid']);
const rec=(patch={})=>({channel:'cf-worker',dedupe_key:'one',recipient:'a@example.invalid',domain:'example.invalid',received_at:100,ingested_at:101,subject:'验证码 012345',body_text:'验证码 012345',body_html:'',attachments_json:'[]',otp_json:JSON.stringify({code:'012345',context:'test'}),...patch});
function dbRepo(){const db=new DatabaseSync(':memory:');db.exec(SCHEMA_SQL+EXTRA_SQL);return {db,repo:createDomainRepository(db)};}
test('migration repeatable, history backfill and note preserved across duplicate mail',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(SCHEMA_SQL.replace(', body_truncated INTEGER NOT NULL DEFAULT 0, attachment_count INTEGER NOT NULL DEFAULT 0',''));
 db.prepare(`INSERT INTO domain_messages(channel,dedupe_key,recipient,domain,received_at,ingested_at,subject,body_text,body_html,attachments_json) VALUES('cf-worker','old','a@example.invalid','example.invalid',100,101,'','','','[{}]')`).run();
 db.transaction=fn=>({immediate:()=>{db.exec('BEGIN IMMEDIATE');try{fn();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}});
 migrateDomainSchema(db);migrateDomainSchema(db);
 const repo=createDomainRepository(db);assert.equal(repo.getMessageById(1).attachment_count,1);
 await query({action:'setNote',address:'A@example.invalid',note:'用途'},repo,allowed,true);
 repo.insertMessage(rec());repo.insertMessage(rec());
 const row=(await query({action:'addresses',domain:'example.invalid'},repo,allowed)).items[0];assert.equal(row.messageCount,2);assert.equal(row.note,'用途');assert.equal(row.lastReceivedAt,100);
 await query({action:'setNote',address:'b@example.invalid',note:''},repo,allowed,true);
 assert.equal((await query({action:'addresses',domain:'example.invalid'},repo,allowed)).items[1].messageCount,0);
 assert.equal((await query({action:'otpList',domain:'example.invalid',from:0,to:101},repo,allowed)).items[0].code,'012345');
 assert.equal((await query({action:'otpList',domain:'example.invalid',from:0,to:100},repo,allowed)).items.length,0);
 assert.equal((await query({action:'domains'},repo,allowed)).domains[0],'example.invalid');
 await assert.rejects(query({action:'setNote',address:'a@example.invalid',note:'x'},repo,allowed),{status:403});
 const foreign=repo.insertMessage(rec({dedupe_key:'other',domain:'other.invalid',recipient:'a@other.invalid'}));
 await assert.rejects(query({action:'get',id:foreign.id},repo,allowed),{status:404});db.close();
});
test('D1 migration SQL twice keeps rows, trigger counts only inserted messages',()=>{
 const {db,repo}=dbRepo();repo.insertMessage(rec());db.exec(fs.readFileSync('workers/cf-email/migrations/0001_init.sql','utf8'));repo.insertMessage(rec());assert.equal(db.prepare('SELECT message_count FROM domain_addresses').get().message_count,1);db.close();
});
test('Worker API auth, strict CORS, malformed JSON and explicit mode',async()=>{
 const {api}=await import('../workers/cf-email/api.mjs');const env={ALLOWED_ORIGINS:'https://page.invalid',DOMAIN_MAIL_DOMAINS:'example.invalid',DOMAIN_MAIL_API_TOKEN:'00'.repeat(32),DB:{prepare(){throw Error('db failure');}}};
 const req=(headers={},body='{"action":"domains"}',method='POST')=>new Request('https://worker.invalid/api/domain-mail',{method,headers:{'Content-Type':'application/json',...headers},...(method==='POST'?{body}:{})});
 assert.equal((await api(req(),env)).status,401);
 assert.equal((await api(req({Origin:'https://evil.invalid'}),env)).status,403);
 const auth={Authorization:'Bearer '+env.DOMAIN_MAIL_API_TOKEN};
 const ok=await api(req(auth),env);assert.equal(ok.status,200); assert.deepEqual(await ok.json(),{domains:['example.invalid']});
 assert.equal((await api(req(auth,JSON.stringify({action:'list',domain:'example.invalid'})),env)).status,503);
 assert.equal((await api(req({...auth,Origin:'https://page.invalid'},'{'),env)).status,400);
 assert.equal((await api(req({Origin:'https://page.invalid','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type'},'', 'OPTIONS'),env)).status,204);
 const worker=(await import('../workers/cf-email/index.mjs')).default;
 await assert.rejects(worker.email({},{}),/MAIL_MODE/);
 assert.equal((await worker.fetch(req(),{MAIL_MODE:'forward'})).status,404);
});
test('D1 receive pre-read limits, parser guards, metadata-only storage and temporary failures',async()=>{
 const {receive,validateMime,truncate}=await import('../workers/cf-email/receive.mjs');
 const env={DOMAIN_MAIL_DOMAINS:'example.invalid',MAX_PARSE_BYTES:'65536'};
 let read=0,forwarded=0,rejected=[];
 const big={from:'',to:'a@example.invalid',rawSize:65537,get raw(){read++;throw Error();},setReject:s=>rejected.push(s),forward:async()=>{forwarded++;}};
 await receive(big,env);assert.equal(read,0);assert.equal(rejected.length,1);
 await receive(big,{...env,OVERSIZE_FORWARD_TO:'backup@else.invalid'});assert.equal(forwarded,1);
 await assert.rejects(receive(Object.create(big,{forward:{value:async()=>{throw Error('temporary');}}}),{...env,OVERSIZE_FORWARD_TO:'backup@else.invalid'}),/temporary/);
 assert.equal(truncate('中文',5),'中');
 assert.throws(()=>validateMime(Buffer.from('Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nSubject: no close\r\n\r\nx')));
 const raw=Buffer.from('Message-ID: <fixture>\r\nSubject: test\r\n\r\ncode 012345');
 const message=()=>({from:'',to:'a@example.invalid',rawSize:raw.length,raw:new Response(raw).body,setReject:s=>{throw Error(s);}});
 let saved;const options={parseMime:async()=>({subject:'验证码 012345',text:'验证码 012345',html:'<img src="data:image/png;base64,YQ==">',attachments:[{filename:'a',content:new Uint8Array([1]),mimeType:'image/png'}]}),repository:{insertMessage:async r=>{saved=r;return {ok:true,id:1};}}};
 await receive(message(),env,options);assert.equal(saved.raw_mime,null);assert.equal(saved.raw_headers,null);assert.equal(saved.attachment_count,1);assert.equal(JSON.parse(saved.otp_json).code,'012345');assert.ok(!saved.body_html.includes('data:'));
 await assert.rejects(receive(message(),env,{...options,repository:{insertMessage:async()=>{throw Error('D1 quota');}}}),/D1 quota/);
});
test('D1 repository matches SQLite query contract with asynchronous bindings',async()=>{
 const {db,repo}=dbRepo();const {createRepository}=await import('../workers/cf-email/repository.mjs');
 const binding={prepare(sql){return {bind(...args){return {async all(){return {success:true,results:db.prepare(sql).all(...args)};},async first(){return db.prepare(sql).get(...args)||null;},async run(){const r=db.prepare(sql).run(...args);return {success:true,meta:{changes:Number(r.changes)}};}};}};}};
 const d1=createRepository(binding);
 await d1.setNote({recipient:'a@example.invalid',domain:'example.invalid',note:'用途',updatedAt:1});
 const row=rec({body_truncated:0,attachment_count:0});const result=await d1.insertMessage(row);assert.equal((await d1.insertMessage(row)).duplicate,true);
 for(const body of [{action:'domains'},{action:'addresses',domain:'example.invalid'},{action:'list',domain:'example.invalid'},{action:'latest',address:'a@example.invalid'},{action:'get',id:result.id},{action:'otp',address:'a@example.invalid',from:0,to:101},{action:'otpList',domain:'example.invalid',from:0,to:101}]) {
  assert.deepEqual(await query(body,d1,allowed),await query(body,repo,allowed));
 }
 assert.equal((await d1.listAddresses({domain:'example.invalid',limit:20,offset:0}))[0].message_count,1);db.close();
});
