'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {requireHttps,transport}=require('../lib/vps-https');
const {create}=require('../lib/vps-auth');
const {DatabaseSync}=require('node:sqlite');
const env={SESSION_SECRET:'test-placeholder-secret-32-bytes-long'};
const request=(host='mail.example.com',ip='203.0.113.1')=>({protocol:'http',ip,socket:{remoteAddress:ip},headers:{host}});

test('public HTTP rejected; local host and client must both be loopback',()=>{
 for(const host of ['mail.example.com','203.0.113.1','localhost','127.0.0.1'])assert.throws(()=>requireHttps(request(host)),{status:403});
 for(const host of ['localhost:3000','127.0.0.1:3000','[::1]:3000'])assert.doesNotThrow(()=>requireHttps(request(host,'127.0.0.1')));
 assert.throws(()=>requireHttps(request('mail.example.com','127.0.0.1')),{status:403});
 const proxied=request('localhost','203.0.113.1');proxied.socket.remoteAddress='127.0.0.1';assert.throws(()=>requireHttps(proxied),{status:403});
});
test('HTTPS has HSTS; rejected HTTP has clear error and no cookie',()=>{
 const req=request(),headers={},res={setHeader:(k,v)=>headers[k]=v};let error;
 transport(req,res,e=>error=e);assert.equal(error.status,403);assert.match(error.message,/HTTPS/);assert.equal(headers['Set-Cookie'],undefined);
 req.protocol='https';transport(req,res,e=>error=e);assert.equal(error,undefined);assert.equal(headers['Strict-Transport-Security'],'max-age=31536000');
});
test('forwarded headers cannot grant HTTPS without framework trust; trusted malformed protocol rejected',()=>{
 const req=request();req.headers['x-forwarded-proto']='https';req.app={get:()=>()=>false};
 assert.throws(()=>requireHttps(req),{status:403});
 req.protocol='https';req.app={get:()=>()=>true};assert.doesNotThrow(()=>requireHttps(req));
 for(const value of ['https,http','https, https','ftp']){req.headers['x-forwarded-proto']=value;assert.throws(()=>requireHttps(req),/Invalid proxy protocol/);}
});
test('APP_ORIGIN requires HTTPS except loopback; comma-separated origins allowed',()=>{
 for(const origin of ['http://example.com','http://localhost.example.com','https://example.com/','https://example.com, http://example.org'])assert.throws(()=>create(new DatabaseSync(':memory:'),{...env,APP_ORIGIN:origin}),/APP_ORIGIN/);
 assert.doesNotThrow(()=>create(new DatabaseSync(':memory:'),{...env,APP_ORIGIN:'https://example.com, https://example.org, http://localhost:3000, http://127.0.0.1:3000'}));
});
test('auth and Bearer entry points reject HTTP before authentication',async()=>{
 const db=new DatabaseSync(':memory:'),auth=create(db,env),req=request(),res={setHeader(){}};
 req.path='/register';req.method='POST';await assert.rejects(auth.authRoute(req,res),{status:403});
 req.headers.authorization='Bearer vps_'+'0'.repeat(64);let error;auth.protect(req,res,e=>error=e);assert.equal(error.status,403);assert.match(error.message,/HTTPS/);
 db.close();
});

let express;try{express=require('express')}catch{}
test('Express trusts forwarded protocol only from configured proxy', {skip:!express&&'Existing express dependency unavailable'},async t=>{
 const app=express();app.use(transport);app.use((req,res)=>res.json({ok:true}));app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url=`http://127.0.0.1:${server.address().port}/api/auth/session`;
 const get=(headers)=>fetch(url,{headers:{Host:'mail.example.com',...headers}});
 assert.equal((await get({'X-Forwarded-Proto':'https'})).status,403);
 app.set('trust proxy',['loopback']);
 const secure=await get({'X-Forwarded-Proto':'https'});assert.equal(secure.status,200);assert.equal(secure.headers.get('strict-transport-security'),'max-age=31536000');
 for(const proto of ['http','https,http','invalid'])assert.equal((await get({'X-Forwarded-Proto':proto})).status,403);
 assert.equal((await get({Host:'localhost','X-Forwarded-For':'203.0.113.1','X-Forwarded-Proto':'http'})).status,403);
 assert.equal((await get({Host:'localhost'})).status,200);
});
