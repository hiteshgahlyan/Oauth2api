'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');
const {buildCanonicalString}=require('../domain-mail/auth');
const {RAW_LIMIT}=require('../domain-mail/constants');
const dependencies=['express','dotenv','better-sqlite3','mailparser'];
const missing=dependencies.filter(name=>{try{require.resolve(name);return false;}catch{return true;}});
test('isolated Express / MIME / SQLite integration', {skip:missing.length?`Missing existing dependencies: ${missing.join(', ')}`:false},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'domain-integration-'));
 const keys=['DATA_DIR','DB_PATH','DOMAIN_MAIL_DOMAINS','DOMAIN_MAIL_SECRET','MOEMAIL_WEBHOOK_TOKEN','PASSWORD','VERCEL','SESSION_SECRET','APP_ORIGIN','SETUP_TOKEN','TRUST_PROXY'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 Object.assign(process.env,{DATA_DIR:dir,DB_PATH:path.join(dir,'isolated.db'),DOMAIN_MAIL_DOMAINS:'example.invalid',DOMAIN_MAIL_SECRET:'00'.repeat(32),MOEMAIL_WEBHOOK_TOKEN:'11'.repeat(32),PASSWORD:'synthetic-query-password',SESSION_SECRET:'integration-session-secret-0123456789'});delete process.env.VERCEL;delete process.env.APP_ORIGIN;delete process.env.SETUP_TOKEN;delete process.env.TRUST_PROXY;
 t.after(()=>{for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}});
 const previousCwd=process.cwd();process.chdir(dir);
 t.after(()=>process.chdir(previousCwd));
 const app=require('../vps');
 const store=require('../store-db');
 const server=http.createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
 async function request(route,body,headers={},chunked=false) {
  return new Promise((resolve,reject)=>{
   const req=http.request({host:'127.0.0.1',port:server.address().port,path:route,method:headers['X-Test-Method']||'POST',headers:{...headers,...(!chunked?{'Content-Length':body.length}:{'Transfer-Encoding':'chunked'})}},res=>{let data='';res.setEncoding('utf8');res.on('data',chunk=>data+=chunk);res.on('end',()=>{resolve({status:res.statusCode,headers:res.headers,body:data?JSON.parse(data):null});});});req.on('error',reject);req.end(body);
  });
 }
 function sign(raw) {
  const timestamp=String(Math.floor(Date.now()/1000)),encodedFrom=Buffer.from('sender@example.invalid').toString('base64url'),encodedTo=Buffer.from('bcc@example.invalid').toString('base64url');
  const signature=crypto.createHmac('sha256',Buffer.from(process.env.DOMAIN_MAIL_SECRET,'hex')).update(buildCanonicalString({timestamp,encodedFrom,encodedTo,rawSha256Hex:crypto.createHash('sha256').update(raw).digest('hex')})).digest('hex');
  return {'Content-Type':'message/rfc822','X-Mail-Timestamp':timestamp,'X-Mail-From':encodedFrom,'X-Mail-To':encodedTo,'X-Mail-Signature':signature};
 }
 const raw=Buffer.from('From: Sender <sender@example.invalid>\r\nTo: unrelated@example.invalid\r\nMessage-ID: <integration@example.invalid>\r\nSubject: Verification code\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nYour verification code is 012345\r\n');
 const first=await request('/api/domain-ingest',raw,sign(raw));assert.equal(first.status,201);
 const row=store.domainMail.getMessageById(first.body.id);assert.deepEqual(Buffer.from(row.raw_mime),raw);assert.equal(row.recipient,'bcc@example.invalid');assert.equal(row.message_id,'<integration@example.invalid>');
 const replay=await request('/api/domain-ingest',raw,sign(raw));assert.equal(replay.body.id,first.body.id);assert.equal(replay.status,replay.body.duplicate?200:201);
 const concurrent=await Promise.all(Array.from({length:3},()=>request('/api/domain-ingest',raw,sign(raw))));assert.ok(concurrent.every(r=>r.body.id===first.body.id));
 const multipart=Buffer.from('From: sender@example.invalid\r\nSubject: multipart\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/html\r\n\r\n<p>OTP 654321</p><img src="cid:pixel">\r\n--x\r\nContent-Type: image/png\r\nContent-Disposition: inline; filename="pixel.png"\r\nContent-ID: <pixel>\r\nContent-Transfer-Encoding: base64\r\n\r\nU0VDUkVU\r\n--x--\r\n');
 const attachment=await request('/api/domain-ingest',multipart,sign(multipart));assert.equal(attachment.status,201);
 const attached=store.domainMail.getMessageById(attachment.body.id);assert.equal(attached.raw_mime,null);assert.equal(JSON.parse(attached.attachments_json).length,1);assert.ok(!attached.body_html.includes('data:'));assert.ok(!attached.attachments_json.includes('content"'));
 const ordinary=Buffer.from(multipart.toString().replace('inline; filename=', 'attachment; filename=').replace('Content-ID: <pixel>\r\n',''));
 const ordinaryResult=await request('/api/domain-ingest',ordinary,sign(ordinary));assert.equal(ordinaryResult.status,201);assert.equal(store.domainMail.getMessageById(ordinaryResult.body.id).raw_mime,null);
 const token=process.env.MOEMAIL_WEBHOOK_TOKEN;
 const webhook=await request(`/api/moemail-webhook?token=${token}`,Buffer.from(JSON.stringify({messageId:'legacy-id',toAddress:'legacy@example.invalid',content:'OTP 9876'})),{'Content-Type':'application/json','X-Webhook-Event':'new_message'});assert.equal(webhook.status,201);
 assert.equal(store.domainMail.getMessageById(webhook.body.id).raw_mime,null);
 const malformed=await request(`/api/moemail-webhook?token=${token}`,Buffer.from('{PRIVATE'),{'Content-Type':'application/json','X-Webhook-Event':'new_message'});assert.equal(malformed.status,400);assert.ok(!JSON.stringify(malformed).includes('PRIVATE'));
 assert.equal((await request('/api/domain-ingest',raw,{...sign(raw),'Content-Type':'application/json'})).status,415);
 const large=Buffer.alloc(RAW_LIMIT+1,65);Buffer.from('Subject: too big\r\n\r\n').copy(large);
 for(const chunked of [false,true])assert.equal((await request('/api/domain-ingest',large,sign(large),chunked)).status,413);
 const state=store.getState();assert.ok(!('domain_messages' in state));assert.deepEqual(Object.keys(state).sort(),['emails','groups','revision']);
 // Old PASSWORD must not authorize domain queries; a real session is required.
 const origin=`http://127.0.0.1:${server.address().port}`;
 const browser={'Content-Type':'application/json','Origin':origin,'X-Requested-With':'VPS'};
 assert.equal((await request('/api/domain-mail',Buffer.from(JSON.stringify({action:'get',id:first.body.id,password:process.env.PASSWORD})),browser)).status,401);
 const registered=await request('/api/auth/register',Buffer.from(JSON.stringify({username:'admin',password:'integration-password',confirmPassword:'integration-password'})),browser);
 assert.equal(registered.status,200);
 const cookie=String(registered.headers['set-cookie'][0]).split(';')[0];
 const session=await request('/api/auth/session',Buffer.alloc(0),{Cookie:cookie,'X-Test-Method':'GET'});
 assert.equal(session.status,200);assert.ok(session.body.csrfToken);
 const result=await request('/api/domain-mail',Buffer.from(JSON.stringify({action:'get',id:first.body.id})),{...browser,Cookie:cookie,'X-Csrf-Token':session.body.csrfToken});
 assert.equal(result.status,200);assert.equal(result.body.message.text.trim(),'Your verification code is 012345');
 assert.ok(app._router.stack.some(layer=>layer.route?.path==='/api/refresh-token'));
 const Database=require('better-sqlite3');const check=new Database(process.env.DB_PATH);assert.equal(check.pragma('journal_mode',{simple:true}),'wal');check.close();
});
