const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {webcrypto}=require('node:crypto');
const source=fs.readFileSync('public/mail.js','utf8');
function extract(a,b){return source.slice(source.indexOf(a),source.indexOf(b))}
test('health boundaries and OTP preserve leading zeros and ignore unrelated numbers',()=>{
 const ctx={Date};vm.createContext(ctx);
 vm.runInContext(extract('  const healthLabel','  let domainRows')+extract('  function extractCode','  function updateDrawerOtp')+';globalThis.api={health,extractCode}',ctx);
 assert.equal(ctx.api.health({refreshStatus:'failed',lastRefreshAt:new Date().toISOString()}),'failed');
 assert.equal(ctx.api.health({lastRefreshAt:new Date().toISOString()}),'ok');
 assert.equal(ctx.api.health({lastRefreshAt:null}),'stale');
 assert.equal(ctx.api.extractCode({subject:'验证码：001234'}),'001234');
 assert.equal(ctx.api.extractCode({text:'Order 123456'}),'');
 assert.equal(ctx.api.extractCode({html:'Your verification code: <b>078910</b>'}),'078910');
});
test('backup key derivation encrypts and restores UTF-8 data; wrong password and modified ciphertext reject',async()=>{
 const ctx={crypto:webcrypto,TextEncoder};vm.createContext(ctx);
 vm.runInContext(extract('  async function backupKey','  const b64')+';globalThis.derive=backupKey',ctx);
 const salt=webcrypto.getRandomValues(new Uint8Array(16)),iv=webcrypto.getRandomValues(new Uint8Array(12));
 const input=new TextEncoder().encode(JSON.stringify({emails:[{email:'test@example.invalid',status:'已用',note:'中文'}]}));
 const encrypted=await webcrypto.subtle.encrypt({name:'AES-GCM',iv},await ctx.derive('example-test-password',salt,'encrypt'),input);
 const plain=await webcrypto.subtle.decrypt({name:'AES-GCM',iv},await ctx.derive('example-test-password',salt,'decrypt'),encrypted);
 assert.deepEqual(new Uint8Array(plain),input);
 await assert.rejects(webcrypto.subtle.decrypt({name:'AES-GCM',iv},await ctx.derive('wrong-test-password',salt,'decrypt'),encrypted));
 const changed=new Uint8Array(encrypted);changed[0]^=1;
 await assert.rejects(webcrypto.subtle.decrypt({name:'AES-GCM',iv},await ctx.derive('example-test-password',salt,'decrypt'),changed));
});
