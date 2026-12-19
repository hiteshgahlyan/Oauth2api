const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {SCHEMA_SQL,createDomainRepository}=require('../domain-mail/repository');
const {buildRawDedupeKey}=require('../domain-mail/ingest');
function setup(){const db=new DatabaseSync(':memory:');db.exec(SCHEMA_SQL);return {db,repo:createDomainRepository(db)};}
function record(patch={}){return {channel:'cf-worker',dedupe_key:'key',recipient:'a@example.invalid',domain:'example.invalid',received_at:100,ingested_at:110,subject:'test',body_text:'secret',body_html:'<p>secret</p>',attachments_json:'[]',...patch};}
test('schema idempotency and old tables isolation',()=>{
 const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE emails (id INTEGER PRIMARY KEY, email TEXT); CREATE TABLE groups (name TEXT); INSERT INTO emails VALUES (1,'synthetic'); INSERT INTO groups VALUES ('test')");
 const before=JSON.stringify(db.prepare('PRAGMA table_info(emails)').all());db.exec(SCHEMA_SQL);db.exec(SCHEMA_SQL);
 assert.equal(JSON.stringify(db.prepare('PRAGMA table_info(emails)').all()),before);assert.equal(db.prepare('SELECT email FROM emails').get().email,'synthetic');
 const repo=createDomainRepository(db);repo.insertMessage(record());db.exec('DELETE FROM emails; DELETE FROM groups');assert.equal(db.prepare('SELECT count(*) AS n FROM domain_messages').get().n,1);db.close();
});
test('atomic dedupe, channels, time boundaries, pagination and BLOB',()=>{
 const {db,repo}=setup();const first=repo.insertMessage(record({raw_mime:Buffer.from([0,255,1])}));
 assert.deepEqual(repo.insertMessage(record({body_text:'replacement',received_at:999})),{ok:true,id:first.id,duplicate:true});
 assert.equal(repo.getMessageById(first.id).received_at,100);assert.deepEqual(Buffer.from(repo.getMessageById(first.id).raw_mime),Buffer.from([0,255,1]));
 repo.insertMessage(record({dedupe_key:'second',recipient:'b@example.invalid'}));
 repo.insertMessage(record({channel:'smtp'}));repo.insertMessage(record({channel:'moemail-webhook'}));
 assert.equal(repo.listMessages({domain:'example.invalid',limit:20,offset:0}).length,4);
 assert.equal(repo.listMessages({recipient:'a@example.invalid',from:100,to:101,limit:20,offset:0}).length,3);
 assert.equal(repo.listMessages({recipient:'a@example.invalid',to:100,limit:20,offset:0}).length,0);
 assert.equal(repo.listMessages({domain:'example.invalid',limit:1,offset:1})[0].id,3);
 assert.equal(repo.getLatestMessage({recipient:'a@example.invalid'}).id,4);
 assert.equal(repo.getLatestMessage({recipient:'none@example.invalid'}),null);db.close();
});
test('raw stable keys',()=>{
 const make=(headers,body='content',recipient='a@example.invalid')=>buildRawDedupeKey({recipient,envelopeFrom:'sender@example.invalid',raw:Buffer.from(headers+'\r\n\r\n'+body)});
 assert.equal(make('Message-ID: <X>\r\nReceived: one'),make('Message-ID: <X>\r\nReceived: two'));
 assert.notEqual(make('Message-ID: <X>','a'),make('Message-ID: <X>','b'));
 assert.notEqual(make('Message-ID: <X>'),make('Message-ID: <X>','content','b@example.invalid'));
 assert.equal(make('Subject: hi\r\nReceived: one'),make('Subject: hi\r\nReceived: two'));
});
test('OTP independent and query indexes',()=>{
 const {db,repo}=setup();repo.insertMessage(record({otp_json:JSON.stringify({code:'012345'})}));repo.insertMessage(record({dedupe_key:'ordinary',received_at:101}));
 assert.equal(repo.getLatestMessage({recipient:'a@example.invalid'}).id,2);
 assert.equal(repo.getLatestOtp({recipient:'a@example.invalid',from:0,to:200}).id,1);
 for(const [where,index] of [['recipient = ?','idx_dm_recipient_time'],['domain = ?','idx_dm_domain_time'],['recipient = ? AND otp_json IS NOT NULL','idx_dm_otp_time']]) {
  const plan=db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM domain_messages WHERE ${where} AND received_at >= 0 ORDER BY received_at DESC,id DESC LIMIT 1`).all('a@example.invalid');
  assert.ok(plan.some(r=>r.detail.includes(index)),JSON.stringify(plan));
 }
 assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name='idx_dm_otp_time'").get().sql,/WHERE otp_json IS NOT NULL/);db.close();
});
