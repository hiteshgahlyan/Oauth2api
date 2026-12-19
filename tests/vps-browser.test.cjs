'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
function boot(fetch) {
 const data=new Map([['emailData','test-local-data']]);
 const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 const context={window:{fetch},localStorage:storage,sessionStorage:storage,location:{href:'https://example.invalid/mail.html'},URL,Headers,AbortController,setTimeout,clearTimeout,console};
 vm.runInNewContext(fs.readFileSync(require.resolve('../public/vps-session.js'),'utf8'),context);return context;
}
test('Vercel explicit browser declaration retains local data and existing fetch options',async()=>{
 let options;const c=boot(async(url,o)=>{options=o;return {ok:true,json:async()=>({mode:'browser'})}});await c.window.vps.bootstrap();assert.equal(c.window.vps.isVps(),false);assert.equal(c.window.vps.storage.getItem('emailData'),'test-local-data');await c.window.vps.request('/api/mail-all',{headers:{'test':'value'}});assert.equal(options.headers.test,'value');
});
test('network errors and unknown mode fail closed',async()=>{
 const offline=boot(async()=>{throw new Error('offline')});await assert.rejects(offline.window.vps.bootstrap(),/offline/);
 const unknown=boot(async()=>({ok:true,json:async()=>({mode:'unknown'})}));await assert.rejects(unknown.window.vps.bootstrap(),/未知/);
});
