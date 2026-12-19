const {test}=require('node:test');const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {SCHEMA_SQL,createDomainRepository}=require('../domain-mail/repository');
const {createIngestService}=require('../domain-mail/ingest');
const {RAW_LIMIT}=require('../domain-mail/constants');
const clock=1700000000000;
function setup(t,parser=async()=>({subject:'test',text:'验证码 012345',html:'',messageId:'<test>',attachments:[]})) {
 const previous=process.env.DOMAIN_MAIL_DOMAINS;process.env.DOMAIN_MAIL_DOMAINS='example.invalid';t.after(()=>{if(previous===undefined)delete process.env.DOMAIN_MAIL_DOMAINS;else process.env.DOMAIN_MAIL_DOMAINS=previous;});
 const db=new DatabaseSync(':memory:');db.exec(SCHEMA_SQL);t.after(()=>db.close());const repository=createDomainRepository(db);
 return {repository,service:createIngestService({repository,parseMime:parser,now:()=>clock})};
}
const input={channel:'cf-worker',raw:Buffer.from('Subject: test\r\n\r\nhello'),envelope:{from:'',to:'Random+tag@Example.invalid'},receivedAt:1};
test('raw and SMTP reuse, idempotency, binary preservation',async t=>{
 const {service,repository}=setup(t);const first=await service.ingestRawMail(input);const row=repository.getMessageById(first.id);
 assert.equal(row.recipient,'random+tag@example.invalid');assert.equal(row.received_at,1);assert.deepEqual(Buffer.from(row.raw_mime),input.raw);assert.equal(JSON.parse(row.otp_json).code,'012345');
 const duplicates=await Promise.all(Array.from({length:5},()=>service.ingestRawMail(input)));assert.ok(duplicates.every(r=>r.duplicate&&r.id===first.id));
 const smtp=await service.ingestRawMail({...input,channel:'smtp'});assert.equal(repository.getMessageById(smtp.id).received_at,1);
 await assert.rejects(service.ingestRawMail({...input,envelope:{from:'',to:'a@sub.example.invalid'}}),{status:403});
 await assert.rejects(service.ingestRawMail({...input,channel:'external'}),{status:400});
});
test('attachment allowlist and data URI cleanup',async t=>{
 const {service,repository}=setup(t,async()=>({html:'<img src="data:image/png;base64,SECRET"><img src="cid:test">',attachments:[{filename:'x',contentType:'image/png',size:6,contentDisposition:'inline',contentId:'test',checksum:'00',content:Buffer.from('SECRET'),stream:'SECRET'}]}));
 const row=repository.getMessageById((await service.ingestRawMail(input)).id);
 assert.equal(row.raw_mime,null);assert.ok(!JSON.stringify(row).includes('SECRET'));assert.deepEqual(Object.keys(JSON.parse(row.attachments_json)[0]),['filename','contentType','size','contentDisposition','contentId','checksum']);
});
test('limits and parser failures do not insert',async t=>{
 let calls=0;const {service,repository}=setup(t,async()=>{calls++;return {};});
 const large=Buffer.alloc(RAW_LIMIT,65);Buffer.from('Subject: test\r\n\r\n').copy(large);
 await service.ingestRawMail({...input,raw:large});assert.equal(calls,1);
 await assert.rejects(service.ingestRawMail({...input,raw:Buffer.alloc(RAW_LIMIT+1)}),{status:413});assert.equal(calls,1);
 await assert.rejects(service.ingestRawMail({...input,raw:Buffer.from('broken')}),{status:422});
 const failing=createIngestService({repository,parseMime:async()=>{throw new Error('synthetic failure');}});
 await assert.rejects(failing.ingestRawMail(input),/synthetic failure/);assert.equal(repository.listMessages({domain:'example.invalid',limit:20,offset:0}).length,1);
});
test('webhook mapping, NULL provenance, time fallback and validation',async t=>{
 const {service,repository}=setup(t);
 const body={emailId:1,messageId:2,toAddress:'a@example.invalid',fromAddress:'sender',subject:'OTP',content:'验证码 012345',html:'',receivedAt:'1700000000'};
 const first=await service.ingestMoeWebhook(body), row=repository.getMessageById(first.id);
 assert.equal(row.source_email_id,'1');assert.equal(row.source_message_id,'2');assert.equal(row.received_at,clock);assert.equal(row.channel,'moemail-webhook');
 for(const key of ['envelope_from','envelope_to','header_to','message_id','raw_headers','raw_mime','raw_size','raw_sha256','attachments_json'])assert.equal(row[key],null);
 assert.equal((await service.ingestMoeWebhook({...body,content:'changed'})).duplicate,true);
 for(const [index,receivedAt] of [undefined,'invalid',clock+300001,'1700000000000','2023-11-14T22:13:20.000Z'].entries()) {
  const r=await service.ingestMoeWebhook({...body,messageId:String(index+10),receivedAt});assert.equal(repository.getMessageById(r.id).received_at,clock);
 }
 for(const patch of [{messageId:''},{messageId:{}},{emailId:[]},{content:1},{toAddress:'bad'}]) await assert.rejects(service.ingestMoeWebhook({...body,...patch}),{status:400});
});
test('CSS and inline data payloads are removed even without parsed attachments',async t=>{
 const html='<style>.a {background:url(data:image/png;base64,SECRET)}</style><p style="background:url(\'data:image/png;base64,SECRET\')">OTP 012345</p>';
 const {service,repository}=setup(t,async()=>({html,text:'OTP 012345',attachments:[]}));
 const row=repository.getMessageById((await service.ingestRawMail({...input,raw:Buffer.from('Subject: inline\r\n\r\n'+html)})).id);
 assert.equal(row.raw_mime,null);assert.doesNotMatch(row.body_html,/data:|SECRET/i);
 const webhook=repository.getMessageById((await service.ingestMoeWebhook({messageId:'css',toAddress:'a@example.invalid',html})).id);
 assert.doesNotMatch(webhook.body_html,/data:|SECRET/i);
});
test('plain text data URI also prevents raw storage',async t=>{
 const {service,repository}=setup(t,async()=>({text:'data:application/octet-stream;base64,SECRET'}));
 const row=repository.getMessageById((await service.ingestRawMail(input)).id);
 assert.equal(row.raw_mime,null);assert.doesNotMatch(row.body_text,/data:|SECRET/i);
});
test('header-only messages accept single CRLF, LF, and no final newline',async t=>{
 const {service,repository}=setup(t,async()=>({subject:'empty',text:''}));
 for(const ending of ['\r\n','\n','']) {
  const result=await service.ingestRawMail({...input,raw:Buffer.from('Subject: empty'+ending)});
  const row=repository.getMessageById(result.id);
  assert.equal(row.body_text,'');assert.equal(row.subject,'empty');
 }
});
test('metadata and ordinary data labels preserve body text, OTP and raw MIME',async t=>{
 const text='metadata: 说明；mydata:image/png;base64,ordinary；data: 说明，验证码 012345';
 const html='<p>'+text+'</p>';
 const {service,repository}=setup(t,async()=>({text,html,attachments:[]}));
 const row=repository.getMessageById((await service.ingestRawMail({...input,raw:Buffer.from('Subject: metadata\r\n\r\n'+text)})).id);
 assert.equal(row.body_text,text);assert.equal(row.body_html,html);assert.deepEqual(Buffer.from(row.raw_mime),Buffer.from('Subject: metadata\r\n\r\n'+text));
 assert.equal(JSON.parse(row.otp_json).code,'012345');
 const webhook=repository.getMessageById((await service.ingestMoeWebhook({messageId:'metadata',toAddress:'a@example.invalid',content:text,html})).id);
 assert.equal(webhook.body_text,text);assert.equal(webhook.body_html,html);assert.equal(JSON.parse(webhook.otp_json).code,'012345');
});
test('encoded data URI colons and CSS payloads are removed while following OTP survives',async t=>{
 const {service,repository}=setup(t,async raw=>{
  const html=raw.toString().split('\r\n\r\n')[1];
  return {text:html,html,attachments:[]};
 });
 for(const [index,colon] of [':','&#58;','&#x3a;','&#X003A;','&#00058;','&colon;'].entries()) {
  const html=`<p style="background:url(data${colon}image/png;base64,SECRET)">metadata: 说明，验证码 012345</p>`;
  const row=repository.getMessageById((await service.ingestRawMail({...input,raw:Buffer.from('Subject: encoded\r\n\r\n'+html)})).id);
  assert.equal(row.raw_mime,null);
  const webhook=repository.getMessageById((await service.ingestMoeWebhook({messageId:'encoded-'+index,toAddress:'a@example.invalid',content:html,html})).id);
  for(const result of [row,webhook]) {
   assert.doesNotMatch(result.body_html,/\bdata:|SECRET/i);assert.doesNotMatch(result.body_text,/SECRET/);
   assert.ok(result.body_html.includes('url()'));assert.ok(result.body_html.includes('metadata: 说明'));
   assert.equal(JSON.parse(result.otp_json).code,'012345');
  }
 }
});
test('minimal data URI forms stop before following plain text',async t=>{
 const {service,repository}=setup(t);
 for(const [index,uri] of ['data:,SECRET','DATA:;BASE64,SECRET','data:text/plain,SECRET'].entries()) {
  const row=repository.getMessageById((await service.ingestMoeWebhook({messageId:'minimal-'+index,toAddress:'a@example.invalid',content:uri+' 验证码 012345'})).id);
  assert.equal(row.body_text,' 验证码 012345');assert.equal(JSON.parse(row.otp_json).code,'012345');
 }
});
test('decoded URI detection deletes source spans in raw and both webhook fields',async t=>{
 const {service,repository}=setup(t,async raw=>{
  const body=raw.toString().split('\r\n\r\n')[1];return {text:body,html:body,attachments:[]};
 });
 const p='image/png;base64,SECRET';
 const cases=[
  ...['d&#97;ta:','&#x64;ata:','D&#00065;TA:','&#100;&#97;&#116;&#97;&#58;','d&#97ta:'].map(prefix=>[prefix+p,'']),
  ['data&colon;image&sol;png&semi;base64&comma;SECRET',''],
  ['A&amp;B <img src="d&#97;ta:'+p+'"> 正文','A&amp;B <img src=""> 正文'],
  ['url(d&#97;ta:'+p+')正文','url()正文'],
  ['data:'+p+'&quot;正文','&quot;正文'],
  ['data:'+p+'&#32正文','&#32正文'],
  ['data:'+p+'&Tab;TAIL 正文',' 正文'],
  ['data:,SECRET data:;base64,SECRET d&#97;ta:'+p,'  '],
  ...['metadata:'+p,'meta&#100;ata:'+p,'metadata: 正文','普通 &amp; &bad; &#x; &#0;','d&amp;#97;ta:'+p,'&#'+'9'.repeat(100000)+';正文'].map(s=>[s,s])
 ];
 for(const [index,[body,expected]] of cases.entries()) {
  const raw=Buffer.from('Subject: scan\r\n\r\n'+body);
  const start=performance.now();
  const row=repository.getMessageById((await service.ingestRawMail({...input,raw})).id);
  const webhook=repository.getMessageById((await service.ingestMoeWebhook({messageId:'scan-'+index,toAddress:'a@example.invalid',content:body,html:body})).id);
  for(const result of [row,webhook]) { assert.equal(result.body_text,expected);assert.equal(result.body_html,expected); }
  if(body!==expected) { assert.equal(row.raw_mime,null);assert.doesNotMatch(row.body_text,/SECRET/); }
  else assert.deepEqual(Buffer.from(row.raw_mime),raw);
  assert.equal(webhook.raw_mime,null);
  assert.ok(performance.now()-start<1500,'entity scanning stays bounded');
 }
});
test('URL-ignored Tab/LF/CR are removed across encoded schemes and payloads',async t=>{
 const {service,repository}=setup(t,async raw=>{
  const body=raw.toString().split('\r\n\r\n')[1];return {text:body,html:body,attachments:[]};
 });
 const controls=['\t','\n','\r','&#9;','&#10;','&#13;','&#x09;','&#x0a;','&#x0D;','&Tab;','&NewLine;'];
 let index=0;
 for(const control of controls) {
  for(const uri of [
   `d&#97;${control}ta:,SECRET`,
   `data${control}:;base64,SECRET`,
   `data:image/${control}png;base64,SECRET`,
   `data:image/png;base64,SEC${control}RET`,
   `data:,SEC${control}RE${control}T${control}`
  ]) {
   const body=`<p>metadata: 说明 <img src="${uri}">OTP 012345</p>`;
   const expected='<p>metadata: 说明 <img src="">OTP 012345</p>';
   const row=repository.getMessageById((await service.ingestRawMail({...input,raw:Buffer.from('Subject: controls\r\n\r\n'+body)})).id);
   const webhook=repository.getMessageById((await service.ingestMoeWebhook({messageId:'controls-'+index++,toAddress:'a@example.invalid',content:body,html:body})).id);
   assert.equal(row.raw_mime,null);
   for(const result of [row,webhook]) {
    assert.equal(result.body_text,expected);assert.equal(result.body_html,expected);
    assert.equal(JSON.parse(result.otp_json).code,'012345');
   }
  }
  const body=`meta${control}data:,ordinary meta&#100;${control}ata:image/png;base64,ordinary data: 说明`;
  const raw=Buffer.from('Subject: metadata controls\r\n\r\n'+body);
  const row=repository.getMessageById((await service.ingestRawMail({...input,raw})).id);
  const webhook=repository.getMessageById((await service.ingestMoeWebhook({messageId:'metadata-controls-'+index++,toAddress:'a@example.invalid',content:body,html:body})).id);
  for(const result of [row,webhook]) { assert.equal(result.body_text,body);assert.equal(result.body_html,body); }
  assert.deepEqual(Buffer.from(row.raw_mime),raw);
 }
 const body='data:image/png;base64,'+'SEC&#10;RET'.repeat(20000)+' 正文';
 const start=performance.now();
 const row=repository.getMessageById((await service.ingestMoeWebhook({messageId:'long-controls',toAddress:'a@example.invalid',content:body,html:body})).id);
 assert.equal(row.body_text,' 正文');assert.equal(row.body_html,' 正文');
 assert.ok(performance.now()-start<1500,'payload scanning stays bounded');
});
test('raw body, parsed text and parsed HTML independently block original storage',async t=>{
 const {service,repository}=setup(t,async raw=>{
  const mode=raw.toString().split('\r\n\r\n')[1];
  return {text:mode==='text'?'d&#97;&#9;ta:,SECRET':'ordinary',html:mode==='html'?'d&#97;&#13;ta:,SEC&#10;RET':'ordinary',attachments:[]};
 });
 for(const body of ['text','html','d&#97;ta:,SECRET','d&#97;&#10;ta:,SEC&#13;RET']) {
  const row=repository.getMessageById((await service.ingestRawMail({...input,raw:Buffer.from('Subject: independent\r\n\r\n'+body)})).id);
  assert.equal(row.raw_mime,null);assert.doesNotMatch(row.body_text+row.body_html,/SECRET/);
 }
});
