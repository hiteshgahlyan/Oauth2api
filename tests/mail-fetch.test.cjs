const test=require('node:test'); const assert=require('node:assert');
require.cache[require.resolve('../lib/imap-read')]={exports:{readMail:async({mailbox})=>[{send:'a@x',subject:'验证码 112233',text:'验证码 112233，5分钟',html:'',date:'2026-12-19T06:00:00Z'}]}};
const handler=require('../api/mail-all');
const {extractOtp}=require('../domain-mail/otp');
function res(){return {s:0,body:null,status(c){this.s=c;return this},json(b){this.body=b;return this}}}
const req=body=>({method:'POST',body:{email:'a@b.c',client_id:'cid',refresh_token:'rt',mailbox:'INBOX',limit:10,...body}});
const origFetch=global.fetch;
test.afterEach(()=>{global.fetch=origFetch; delete process.env.PASSWORD});

test('common code formats extract',()=>{
  for(const [t,c] of [['Your ChatGPT code is 482916','482916'],['安全代码: 731204','731204'],['【腾讯】验证码 668899，5分钟内有效','668899'],['482916 is your verification code','482916'],['Your GitHub launch code: 905118','905118']])
    assert.equal(extractOtp({text:t})?.code,c,t);
  assert.equal(extractOtp({text:'Order 123456 shipped'}),null);
});
test('graph scope failure falls back to IMAP token path (imap error classified, not graph 500)',async()=>{
  let calls=0;
  global.fetch=async(url,opt)=>{ calls++;
    if(String(opt.body).includes('graph.microsoft.com')) return new Response(JSON.stringify({error:'invalid_scope',error_description:'AADSTS70011: scope'}),{status:400});
    return new Response(JSON.stringify({access_token:'x'}),{status:200}); };
  const r=res(); await handler(req(),r); assert.equal(r.s,200); assert.equal(r.body[0].code,'112233');
  assert.equal(handler._test.classifyTokenError(400,JSON.stringify({error:'invalid_scope',error_description:'AADSTS70011'})).code,'scope_missing');
  assert.equal(handler._test.classifyTokenError(400,JSON.stringify({error:'invalid_grant',error_description:'AADSTS70000'})).code,'token_invalid');
});
test('invalid RT returns clear 401',async()=>{
  global.fetch=async()=>new Response(JSON.stringify({error:'invalid_grant',error_description:'AADSTS70000: revoked'}),{status:400});
  const r=res(); await handler(req(),r);
  assert.equal(r.s,401); assert.equal(r.body.code,'token_invalid'); assert.match(r.body.error,/重新取 RT/);
});
test('graph success returns rows with server-extracted code, junk maps correctly',async()=>{
  let graphUrl='';
  global.fetch=async(url,opt)=>{
    if(String(url).includes('login.microsoftonline')) return new Response(JSON.stringify({access_token:'x',scope:'https://graph.microsoft.com/Mail.Read'}),{status:200});
    graphUrl=String(url);
    return new Response(JSON.stringify({value:[
      {from:{emailAddress:{address:'news@x.com'}},subject:'Weekly',body:{contentType:'text',content:'hello'},receivedDateTime:'2026-12-19T07:00:00Z'},
      {from:{emailAddress:{address:'noreply@openai.com'}},subject:'Your ChatGPT code is 482916',body:{contentType:'html',content:'<p>code 482916</p>'},bodyPreview:'x',receivedDateTime:'2026-12-19T06:00:00Z'}]}),{status:200});};
  const r=res(); await handler(req({mailbox:'Junk'}),r);
  assert.equal(r.s,200); assert.match(graphUrl,/junkemail/); assert.equal(r.body[0].code,''); assert.equal(r.body[1].code,'482916');
});
test('PASSWORD unset allows, set requires match',async()=>{
  global.fetch=async()=>new Response(JSON.stringify({error:'invalid_grant'}),{status:400});
  let r=res(); await handler(req({password:''}),r); assert.equal(r.body.code,'token_invalid');
  process.env.PASSWORD='secret'; r=res(); await handler(req({password:'wrong'}),r);
  assert.equal(r.s,401); assert.equal(r.body.code,'password');
});
