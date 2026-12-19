const {test}=require('node:test');
const assert=require('node:assert/strict');
const {extractOtp}=require('../domain-mail/otp');
for(const [text,code] of [
 ['您的验证码是 012345，请勿泄露','012345'],['Your verification code is 839201','839201'],['123456 is your security code','123456'],['OTP: 9876','9876'],['登录验证码：１２３４５６','123456'],['订单号 123456，您的验证码是 998877','998877'],['驗證碼：098765','098765'],['验证码 01\u200b2345','012345'],
 ['2026 年度账单',null],['Verification code: 2026',null],['付款金额 ¥123456.00',null],['联系电话 13812345678',null],['订单编号 12345678',null],['欢迎注册，您的编号是 839201',null],['https://example.invalid/?code=123456',null],['验证码 123456789',null],['123456',null],['验证码 111111。验证码 222222',null],['hello\n> 验证码 123456',null],['hello\n-----Original Message-----\n验证码 123456',null],['x'.repeat(100000)+'验证码 123456',null],['security code: order 123456',null]
]) test(text.slice(0,60),()=>assert.equal(extractOtp({text})?.code??null,code));
test('HTML only and attributes excluded',()=>{
 assert.equal(extractOtp({html:'<p>Your code is <b>654321</b></p>'}).code,'654321');
 assert.equal(extractOtp({html:'<head>验证码 123456</head><script>验证码 123456</script><style>验证码 123456</style><img alt="验证码 123456" src="https://example.invalid/?code=123456">'}),null);
 assert.equal(extractOtp({html:'<!-- 验证码 123456 --><p>OTP &#48;12345</p>'}).code,'012345');
});
test('source ranking and repeated same code',()=>{
 assert.equal(extractOtp({subject:'验证码 123456',text:'验证码 123456'}).source,'subject');
 assert.equal(extractOtp({text:'code 9876\nYour verification code is 012345'}).code,'012345');
});
test('dense digits and keywords stay bounded and preserve the best code',()=>{
 const text='验证码 012345。'+(' 9876 '.repeat(8000))+(' verification code '.repeat(2500));
 const start=performance.now();
 assert.equal(extractOtp({text}).code,'012345');
 assert.ok(performance.now()-start<1500,'dense input should finish within 1.5 seconds');
 const html='<p>OTP 012345</p>'+'x'.repeat(100000)+'<p>OTP 654321</p>';
 assert.equal(extractOtp({html}).code,'012345');
});
test('unclosed HTML blocks and comments stay bounded and retain the visible OTP',()=>{
 for(const opening of ['<script>','<style>','<head>','<!--','<']) {
  const html='<p>OTP 012345</p>'+opening.repeat(Math.floor(95000/opening.length));
  const start=performance.now();
  assert.equal(extractOtp({html}).code,'012345',opening);
  assert.ok(performance.now()-start<1500,opening+' should finish within 1.5 seconds');
 }
 for(const opening of ['<script>','<style>','<head>','<!--']) {
  assert.equal(extractOtp({html:opening+'OTP 654321'}),null,'unclosed hidden content must be discarded');
 }
});
test('repeated hidden openings with one closing marker preserve the following OTP',()=>{
 for(const [opening,closing] of [['<script>','</script>'],['<style>','</style>'],['<head>','</head>'],['<!--','-->']]) {
  const html=opening.repeat(Math.floor(95000/opening.length))+closing+'<p>OTP 012345</p>';
  const start=performance.now();
  assert.equal(extractOtp({html}).code,'012345',opening);
  assert.ok(performance.now()-start<1500,opening+' should finish within 1.5 seconds');
 }
});
test('comments restore visible or hidden state without leaking closing tags',()=>{
 for(const name of ['head']) {
  const hidden=`<${name}><!-- </${name}> OTP 654321 --></${name.toUpperCase()}>`;
  assert.equal(extractOtp({html:hidden}),null);
  assert.equal(extractOtp({html:hidden+'<p>OTP 123456</p>'}).code,'123456');
  assert.equal(extractOtp({html:`<${name}><!-- </${name}> -->OTP 654321</${name}>`}),null);
  assert.equal(extractOtp({html:`<${name}><!-- </${name}> OTP 654321`}),null);
  assert.equal(extractOtp({html:`<${name}><!-- </${name}> --><!-- OTP 654321 --></${name}>OTP 123456`}).code,'123456');
 }
 assert.equal(extractOtp({html:'<!-- OTP 654321 --><!-- OTP 654321 -->OTP 123456'}).code,'123456');
 const start=performance.now();
 assert.equal(extractOtp({html:'<head><!-- </head> OTP 654321'+'x'.repeat(100000)}),null);
 assert.ok(performance.now()-start<1500);
});
test('script and style raw text ignore comment openings and restore visible text',()=>{
 assert.equal(extractOtp({html:'<script>const s="<!--";</script><p>OTP 123456</p>'}).code,'123456');
 for(const name of ['script','style']) {
  for(const content of ['<!--','<!-- OTP 654321','<!-- <head> OTP 654321','<!-- </head> OTP 654321','<script><style> OTP 654321']) {
   assert.equal(extractOtp({html:`<${name}>${content}</${name.toUpperCase()}><p>OTP 123456</p>`}).code,'123456');
   assert.equal(extractOtp({html:`<${name}>${content}`}),null);
  }
  // Even a quoted closing tag ends raw text; the following text is visible.
  assert.equal(extractOtp({html:`<${name}><!-- </${name}> OTP 123456`}).code,'123456');
 }
});
test('head restores its hidden state after nested script or style raw text',()=>{
 const example='<head><script>const s="</head>"; /* OTP 654321 */</script></head>';
 assert.equal(extractOtp({html:example}),null);
 assert.equal(extractOtp({html:example+'<p>OTP 123456</p>'}).code,'123456');
 for(const name of ['script','style']) {
  for(const content of ['"</head>"; OTP 654321','<!-- </head> OTP 654321','<!-- <head> OTP 654321']) {
   const html=`<head><${name}>${content}</${name}> OTP 654321`;
   assert.equal(extractOtp({html}),null);
   assert.equal(extractOtp({html:html+'</head><p>OTP 123456</p>'}).code,'123456');
  }
 }
 const start=performance.now();
 const html='<head>'+('<script><!-- "</head>"; OTP 654321</script><style><!--</style>'.repeat(1500))+'</head><p>OTP 123456</p>';
 assert.equal(extractOtp({html}).code,'123456');
 assert.ok(performance.now()-start<1500,'nested raw text scanning stays bounded');
});
