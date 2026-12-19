const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {buildCanonicalString,verifyWorkerRequest,verifyWebhookToken}=require('../domain-mail/auth');
const {normalizeAddress,normalizeEnvelope,parseAllowedDomains}=require('../domain-mail/normalize');
const secret='00'.repeat(32),timestamp='1700000000',raw=Buffer.from('Subject: test\r\n\r\nfixture\r\n');
const input={secret,timestamp,raw,nowSeconds:1700000000,encodedFrom:Buffer.from('from@example.invalid').toString('base64url'),encodedTo:Buffer.from('to@example.invalid').toString('base64url')};
function sign(i){return crypto.createHmac('sha256',Buffer.from(secret,'hex')).update(buildCanonicalString({...i,rawSha256Hex:crypto.createHash('sha256').update(i.raw).digest('hex')})).digest('hex');}
input.signature=sign(input);
test('fixed independent protocol vector',()=>{
 assert.equal(crypto.createHash('sha256').update(raw).digest('hex'),'5a6690b1df304be816fba59e3e56f0f985ccc8b7c386533532aa7150a6b28db2');
 assert.equal(input.signature,'c043cd01bf92b822883a504a17bf8448ef7c5be4a95a09ac4386fef381228006');
 assert.equal(verifyWorkerRequest(input).to,'to@example.invalid');
});
for(const [name,patch] of Object.entries({byte:{raw:Buffer.concat([raw,Buffer.from('x')])},time:{timestamp:'1700000001'},to:{encodedTo:Buffer.from('other@example.invalid').toString('base64url')},from:{encodedFrom:'b3RoZXI'},short:{signature:'00'},hex:{signature:'z'.repeat(64)},duplicate:{duplicateHeaders:true},past:{nowSeconds:1700000301},future:{nowSeconds:1699999699}})) test(`reject ${name}`,()=>assert.throws(()=>verifyWorkerRequest({...input,...patch}),{status:401}));
test('window boundaries and disabled configuration',()=>{
 for(const n of [-300,300]) assert.ok(verifyWorkerRequest({...input,nowSeconds:1700000000+n}));
 for(const secret of [undefined,'x','00']) assert.throws(()=>verifyWorkerRequest({...input,secret}),{status:503});
});
test('empty sender, canonical base64 and normalization',()=>{
 const empty={...input,encodedFrom:'-'};empty.signature=sign(empty);assert.equal(verifyWorkerRequest(empty).from,'');
 for(const encodedTo of ['!','YWJj=','_w']) {const i={...input,encodedTo};i.signature=sign(i);assert.throws(()=>verifyWorkerRequest(i),{status:401});}
 assert.equal(normalizeAddress(' User+ABC@Example.invalid '),'user+abc@example.invalid');
 assert.equal(normalizeEnvelope({from:'',to:'a@example.invalid'}).from,'');
 assert.equal(normalizeAddress('u@例子.测试'),'u@xn--fsqu00a.xn--0zwm56d');
 for(const v of ['Name <a@example.invalid>','a@example.invalid,b@example.invalid','a@-bad.invalid','a@bad..invalid','a\r@example.invalid','a b@example.invalid']) assert.throws(()=>normalizeAddress(v));
 assert.ok(!parseAllowedDomains('example.invalid').has('sub.example.invalid'));
 assert.throws(()=>parseAllowedDomains(''),{status:503});
});
test('independent webhook token',()=>{
 const token='11'.repeat(32);assert.equal(verifyWebhookToken(token,token),true);
 for(const actual of [undefined,[token,token],'xx',secret]) assert.throws(()=>verifyWebhookToken(actual,token),{status:401});
 assert.throws(()=>verifyWebhookToken(token,''),{status:503});
});
test('domain delimiters rejected before IDNA conversion',()=>{
 const {normalizeDomain}=require('../domain-mail/normalize');
 for(const suffix of ['?ignored','#ignored','/path','\\path','%2einvalid','%3Fignored']) {
  assert.throws(()=>normalizeDomain('example.invalid'+suffix),{status:400});
  assert.throws(()=>normalizeAddress('user@example.invalid'+suffix),{status:400});
  assert.throws(()=>parseAllowedDomains('example.invalid'+suffix),{status:503});
 }
 assert.equal(normalizeDomain('例子.测试'),'xn--fsqu00a.xn--0zwm56d');
});
test('successful replay cache expires and failed work can retry',async()=>{
 const {processVerifiedRequest}=require('../domain-mail/auth');
 const repository={};let calls=0;
 const work=async()=>{calls++;return {id:calls};};
 assert.deepEqual(await processVerifiedRequest(repository,input,work,1700000000),{id:1});
 assert.deepEqual(await processVerifiedRequest(repository,input,work,1700000300),{id:1});
 assert.deepEqual(await processVerifiedRequest(repository,input,work,1700000301),{id:2});
 const other={...input,signature:'a'.repeat(64)};
 await assert.rejects(processVerifiedRequest(repository,other,async()=>{throw Error('retry');},1700000000));
 assert.deepEqual(await processVerifiedRequest(repository,other,work,1700000000),{id:3});
});
