'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {create,verify}=require('../lib/vps-auth');
function database(){const db=new DatabaseSync(':memory:');db.transaction=fn=>({immediate:()=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}}});return db;}
function request(path,body={},cookie,method='POST'){return {path,method,body,headers:{host:'localhost:3000',origin:'http://localhost:3000','content-type':'application/json','x-requested-with':'VPS',...(cookie?{cookie}:{})},rawHeaders:['Host','localhost:3000'],protocol:'http',secure:false,ip:'127.0.0.1'};}
function response(){return {headers:{},setHeader(k,v){this.headers[k]=v},json(v){this.body=v;return this}};}
const env={SESSION_SECRET:'test-placeholder-secret-32-bytes-long'};
test('register without setup token; persisted 30-day session; CSRF; change password revokes sessions',async()=>{
 const db=database(),auth=create(db,env),r=response();
 await auth.authRoute(request('/register',{username:'test-admin',password:'test-password-only',confirmPassword:'test-password-only'}),r);
 const cookie=r.headers['Set-Cookie'].split(';')[0];assert.match(r.headers['Set-Cookie'],/^__Host-vps_session=/);assert.match(r.headers['Set-Cookie'],/Max-Age=2592000/);assert.match(r.headers['Set-Cookie'],/; Secure$/);assert.match(r.headers['Set-Cookie'],/; Path=\/; HttpOnly; SameSite=Strict;/);assert.doesNotMatch(r.headers['Set-Cookie'],/Domain=/i);
 const state=response();await auth.authRoute(request('/session',{},cookie,'GET'),state);assert.equal(state.body.authenticated,true);
 const other=create(db,env);const restarted=response();await other.authRoute(request('/session',{},cookie,'GET'),restarted);assert.equal(restarted.body.authenticated,true);
 await assert.rejects(auth.authRoute(request('/register',{}),response()),{status:409});
 let error;auth.protect(request('/settings',{},cookie,'GET'),response(),e=>error=e);assert.equal(error.status,403);
 const req=request('/change-password',{oldPassword:'test-password-only',password:'replacement-password',confirmPassword:'replacement-password'},cookie);req.headers['x-csrf-token']=state.body.csrfToken;
 await auth.authRoute(req,response());const after=response();await auth.authRoute(request('/session',{},cookie,'GET'),after);assert.equal(after.body.authenticated,false);
 assert.equal(await verify('replacement-password',db.prepare('SELECT password_hash FROM admin_account').get().password_hash),true);
});
test('optional setup token enforced; rate limits persist; origin mismatch rejected',async()=>{
 const db=database(),auth=create(db,{...env,SETUP_TOKEN:'test-setup-only'});
 for(let i=0;i<5;i++)await assert.rejects(auth.authRoute(request('/register',{username:'test'}),response()),{status:401});
 await assert.rejects(create(db,{...env,SETUP_TOKEN:'test-setup-only'}).authRoute(request('/register'),response()),{status:429});
 const req=request('/login');req.headers.origin='http://localhost:3001';await assert.rejects(auth.authRoute(req,response()),{status:403});
});
test('concurrent registration has one winner; fixed expiry; legacy HTTP cookie is ignored',async()=>{
 const db=database(),auth=create(db,env),b={username:'test',password:'test-only-password',confirmPassword:'test-only-password'},responses=[response(),response()];
 const result=await Promise.allSettled(responses.map(r=>{const q=request('/register',b);q.protocol='https';q.secure=true;q.headers.origin='https://localhost:3000';return auth.authRoute(q,r)}));assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(result.find(r=>r.status==='rejected').reason.status,409);
 assert.match(responses.find(r=>r.headers['Set-Cookie']).headers['Set-Cookie'],/^__Host-vps_session=.*; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure$/);
 const cookie=responses.find(r=>r.headers['Set-Cookie']).headers['Set-Cookie'].split(';')[0];
 const req=request('/session',{},cookie,'GET');req.secure=true;req.protocol='https';req.headers.origin='https://localhost:3000';const out=response();await auth.authRoute(req,out);assert.equal(out.body.authenticated,true);
 req.headers.cookie=cookie.replace('__Host-vps_session=', 'vps_session=');const legacy=response();await auth.authRoute(req,legacy);assert.equal(legacy.body.authenticated,false);
 db.prepare('UPDATE sessions SET expires_at=?').run(Date.now()-1);const expired=response();await auth.authRoute(request('/session',{},cookie,'GET'),expired);assert.equal(expired.body.authenticated,false);
});
test('external token scope and settings isolation',()=>{
 const db=database();db.exec("CREATE TABLE groups(name TEXT); INSERT INTO groups VALUES('默认分组')");const auth=create(db,env),settings=require('../lib/vps-settings').create(db);
 let error;const r=response();settings(request('/settings/external-api/token'),r,e=>error=e);assert.equal(error,undefined);assert.match(r.body.token,/^vps_[a-f0-9]{64}$/);
 const token=r.body.token;assert.equal(JSON.stringify(db.prepare('SELECT * FROM external_api').get()).includes(token),false);
 const check=path=>{let err;const q=request(path);q.headers.authorization='Bearer '+token;auth.protect(q,response(),e=>err=e);return err};assert.equal(check('/domain-mail').status,401);
 settings(request('/settings/external-api',{enabled:true},null,'PATCH'),response(),e=>{throw e});assert.equal(check('/domain-mail'),undefined);assert.equal(check('/settings').status,403);
 settings(request('/settings',{password:'invalid'},null,'PATCH'),response(),e=>error=e);assert.equal(error.status,400);
 settings(request('/settings',{values:{mailLimit:5},revisions:{mailLimit:0}},null,'PATCH'),response(),e=>{throw e});const out=response();settings(request('/settings',{},null,'GET'),out,e=>{throw e});assert.equal(out.body.values.mailLimit,5);
});
test('login cannot issue a session after concurrent credential reset',async()=>{
 const db=database(),auth=create(db,env),b={username:'admin',password:'test-password-only',confirmPassword:'test-password-only'};
 await auth.authRoute(request('/register',b),response());
 const login=auth.authRoute(request('/login',b),response());
 db.exec('UPDATE admin_account SET credential_version=credential_version+1; DELETE FROM sessions');
 await assert.rejects(login,{status:401});assert.equal(db.prepare('SELECT count(*) n FROM sessions').get().n,0);
});
test('token revision is rechecked after body parsing and stale settings cannot overwrite',()=>{
 const db=database();db.exec("CREATE TABLE groups(name TEXT); INSERT INTO groups VALUES('默认分组')");
 const auth=create(db,env),settings=require('../lib/vps-settings').create(db),r=response();
 settings(request('/settings/external-api/token'),r,e=>{throw e});settings(request('/settings/external-api',{enabled:true},null,'PATCH'),response(),e=>{throw e});
 const q=request('/domain-mail');q.headers.authorization='Bearer '+r.body.token;auth.protect(q,response(),e=>{if(e)throw e});
 settings(request('/settings/external-api/token',{},null,'DELETE'),response(),e=>{throw e});
 let error;auth.recheck(q,response(),e=>error=e);assert.equal(error.status,401);
 const patch={values:{mailLimit:5},revisions:{mailLimit:0}};
 settings(request('/settings',patch,null,'PATCH'),response(),e=>{throw e});
 settings(request('/settings',{...patch,values:{mailLimit:10}},null,'PATCH'),response(),e=>error=e);assert.equal(error.status,409);
 const out=response();settings(request('/settings',{},null,'GET'),out,e=>{throw e});assert.equal(out.body.values.mailLimit,5);
});
test('multiple configured origins and per-IP failure isolation',async()=>{
 const db=database(),auth=create(db,{...env,APP_ORIGIN:'http://localhost:3000, https://localhost:3000',SETUP_TOKEN:'required'});
 for(let i=0;i<5;i++)await assert.rejects(auth.authRoute(request('/register',{}),response()),{status:401});
 const q=request('/register',{});q.ip='other';q.protocol='https';q.secure=true;q.headers.origin='https://localhost:3000';await assert.rejects(auth.authRoute(q,response()),{status:401});
});
