'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const { requireHttps, localHostname } = require('./vps-https');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const equal = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
async function hash(password) {
    if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 1024) fail(400, '密码须至少 12 个字符，最多 1024 字节');
    const salt = crypto.randomBytes(16).toString('hex');
    const key = await scrypt(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 });
    return `scrypt:1:${salt}:${key.toString('hex')}`;
}
async function verify(password, stored) {
    if (typeof password !== 'string' || Buffer.byteLength(password) > 1024) return false;
    const parts = stored.split(':');
    if (parts.length !== 4 || parts[0] !== 'scrypt' || parts[1] !== '1' || !/^[a-f0-9]{32}$/.test(parts[2]) || !/^[a-f0-9]{128}$/.test(parts[3])) throw new Error('Invalid password hash');
    return equal((await scrypt(password, parts[2], 64, { N:65536, r:8, p:2, maxmem:96*1024*1024 })).toString('hex'), parts[3]);
}
function create(db, env = process.env) {
    if (!env.SESSION_SECRET || Buffer.byteLength(env.SESSION_SECRET) < 32) throw new Error('SESSION_SECRET must contain at least 32 bytes');
    let origins;
    if (env.APP_ORIGIN) { origins = env.APP_ORIGIN.split(',').map(x=>x.trim()); for (const value of origins) { const u = new URL(value); if (!(u.protocol === 'https:' || (u.protocol === 'http:' && localHostname(u.hostname))) || u.origin !== value) throw new Error('Invalid APP_ORIGIN: HTTPS required (except localhost)'); } }
    db.exec(`CREATE TABLE IF NOT EXISTS admin_account(id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL,password_hash TEXT NOT NULL,credential_version INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(sid_hash TEXT PRIMARY KEY,credential_version INTEGER NOT NULL,csrf TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS login_failures(ip TEXT NOT NULL,at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS login_failure_time ON login_failures(at);
    CREATE TABLE IF NOT EXISTS external_api(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0,token_hash TEXT,token_hint TEXT,created_at INTEGER,last_used_at INTEGER,revision INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO external_api(id) VALUES(1);`);
    const account = () => db.prepare('SELECT * FROM admin_account WHERE id=1').get();
    const sign = id => crypto.createHmac('sha256', env.SESSION_SECRET).update(id).digest('hex');
    const cookieName = '__Host-vps_session';
    const cookie = (req, res, value, age) => res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}; Secure`);
    function session(req) {
        const raw = String(req.headers.cookie || '').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookieName+'='));
        if (raw.length !== 1) return null;
        const value = raw[0].slice(cookieName.length+1); const [id, signature] = value.split('.');
        if (!/^[a-f0-9]{64}$/.test(id || '') || value.split('.').length !== 2 || !equal(sign(id), signature)) return null;
        const row = db.prepare('SELECT * FROM sessions WHERE sid_hash=? AND expires_at>?').get(digest(id), Date.now());
        const a = account(); return row && a && row.credential_version === a.credential_version ? {...row, username:a.username} : null;
    }
    function csrf(req, authenticated = false) {
        const names = (req.rawHeaders || []).filter((_,i)=>i%2===0).map(x=>x.toLowerCase());
        if (names.filter(x=>x==='host').length !== 1 || !req.headers.host || /[\s,/@\\#?]/.test(req.headers.host)) fail(403,'Invalid host');
        const trust = req.app?.get('trust proxy fn');
        if (trust && trust(req.socket.remoteAddress, 0) && req.headers['x-forwarded-proto'] !== undefined && !['http','https'].includes(req.headers['x-forwarded-proto'])) fail(403,'Invalid proxy protocol');
        if (!['http','https'].includes(req.protocol)) fail(403,'Invalid protocol');
        let target; try { target = new URL(`${req.protocol}://${req.headers.host}`).origin; } catch { fail(403,'Invalid host'); }
        const incoming = req.headers.origin;
        if (incoming !== undefined) { let u; try { u = new URL(incoming); } catch { fail(403,'Invalid origin'); } if (u.origin !== incoming || !(origins || [target]).includes(u.origin)) fail(403,'Invalid origin'); }
        if (!['GET','HEAD'].includes(req.method)) {
            if (!incoming || req.headers['x-requested-with'] !== 'VPS' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(403,'CSRF validation failed');
        }
        if (authenticated && !equal(req.headers['x-csrf-token'] || '', req.auth.csrf)) fail(403,'CSRF validation failed');
    }
    function issue(req,res,version) {
        const id = crypto.randomBytes(32).toString('hex'), now = Date.now();
        db.transaction(()=>{ if(account()?.credential_version !== version) fail(401,'账号已修改，请重新登录'); db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?)').run(digest(id), version, crypto.randomBytes(32).toString('hex'), now, now+2592000000); }).immediate();
        cookie(req,res,`${id}.${sign(id)}`,2592000);
    }
    let active = 0;
    const activeIPs = new Map();
    function limit(req,res) {
      return db.transaction(()=>{
        const now = Date.now(); db.prepare('DELETE FROM login_failures WHERE at<?').run(now-900000);
        const ip = String(req.ip); const rows = db.prepare('SELECT ip,at FROM login_failures ORDER BY at').all();
        const own = rows.filter(r=>r.ip===ip);
        const until = own.length>=5 ? own[own.length-5].at+900000 : 0;
        if (until>now || (activeIPs.get(ip) || 0)>=2 || active>=8) { res.setHeader('Retry-After',String(Math.max(1,Math.ceil((until-now)/1000)))); fail(429,'请稍后重试'); }
        // Reserve a failure before expensive work, so concurrent attempts cannot bypass limits.
        db.prepare('INSERT INTO login_failures VALUES(?,?)').run(ip,now);
        db.prepare('DELETE FROM login_failures WHERE rowid NOT IN (SELECT rowid FROM login_failures ORDER BY at DESC LIMIT 1000)').run();
      }).immediate();
    }
    async function authRoute(req,res) {
        res.setHeader('Cache-Control','no-store');
        requireHttps(req);
        if (req.headers.authorization !== undefined) fail(403,'Bearer cannot manage accounts');
        const action = req.path;
        if (action === '/session' && req.method === 'GET') { csrf(req); const s=session(req); return res.json({mode:'vps',authenticated:!!s,registrationRequired:!account(),setupTokenRequired:!!env.SETUP_TOKEN,...(s?{username:s.username,csrfToken:s.csrf}:{})}); }
        if (req.method !== 'POST') fail(405,'Method not allowed');
        csrf(req);
        if (action === '/login' || action === '/register') {
            if (action==='/register' && account()) fail(409,'账号已注册');
            limit(req,res); active++; activeIPs.set(String(req.ip),(activeIPs.get(String(req.ip)) || 0)+1);
            try {
                const b=req.body || {}; const a=account();
                if (action==='/register') {
                    if (env.SETUP_TOKEN && !equal(b.setupToken || '',env.SETUP_TOKEN)) fail(401,'初始化码错误');
                    if (typeof b.username!=='string' || !/^[\p{L}\p{N}_@.\-]{1,64}$/u.test(b.username) || b.password!==b.confirmPassword) fail(400,'账号或确认密码无效');
                    const h=await hash(b.password);
                    db.transaction(()=> { if(account()) fail(409,'账号已注册'); const now=Date.now(); db.prepare('INSERT INTO admin_account VALUES(1,?,?,1,?,?)').run(b.username,h,now,now); }).immediate();
                } else {
                    const valid=await verify(b.password,a?.password_hash || 'scrypt:1:'+'0'.repeat(32)+':'+'0'.repeat(128));
                    if (!valid || !a || b.username!==a.username || account()?.credential_version!==a.credential_version) fail(401,'账号或密码错误');
                }
                db.prepare('DELETE FROM login_failures WHERE ip=?').run(String(req.ip)); issue(req,res,a ? a.credential_version : 1); return res.json({ok:true});
            } finally { active--; activeIPs.set(String(req.ip),activeIPs.get(String(req.ip))-1); if(!activeIPs.get(String(req.ip))) activeIPs.delete(String(req.ip)); }
        }
        req.auth=session(req);
        if(action==='/logout' && !req.auth) { cookie(req,res,'',0); return res.json({ok:true}); }
        if(!req.auth) fail(401,'请登录'); csrf(req,true);
        if(action==='/logout') { db.prepare('DELETE FROM sessions WHERE sid_hash=?').run(req.auth.sid_hash); cookie(req,res,'',0); return res.json({ok:true}); }
        if(action==='/change-password') {
            limit(req,res); active++; activeIPs.set(String(req.ip),(activeIPs.get(String(req.ip)) || 0)+1);
            try { const b=req.body || {}, a=account(); if(!await verify(b.oldPassword,a.password_hash)) fail(422,'旧密码错误'); if(b.password!==b.confirmPassword) fail(400,'确认密码不一致'); const h=await hash(b.password);
                db.transaction(()=>{const result=db.prepare('UPDATE admin_account SET password_hash=?,credential_version=credential_version+1,updated_at=? WHERE id=1 AND credential_version=?').run(h,Date.now(),a.credential_version); if(!result.changes) fail(409,'账号已修改'); db.prepare('DELETE FROM sessions').run(); db.prepare('DELETE FROM login_failures WHERE ip=?').run(String(req.ip));}).immediate(); cookie(req,res,'',0); return res.json({ok:true});
            } finally { active--; activeIPs.set(String(req.ip),activeIPs.get(String(req.ip))-1); if(!activeIPs.get(String(req.ip))) activeIPs.delete(String(req.ip)); }
        }
        fail(404,'Not found');
    }
    function protect(req,res,next) {
        try {
            res.setHeader('Cache-Control','no-store');
            requireHttps(req);
            const bearer=req.headers.authorization;
            if(bearer !== undefined) {
                const row=db.prepare('SELECT * FROM external_api WHERE id=1').get();
                if(!/^Bearer vps_[a-f0-9]{64}$/.test(bearer) || !row.enabled || !row.token_hash || !equal(digest(bearer.slice(7)),row.token_hash)) fail(401,'Invalid token');
                if(req.path!=='/domain-mail' || req.method!=='POST') fail(403,'Forbidden');
                req.scriptAuth=true; req.tokenRevision=row.revision; return next();
            }
            req.auth=session(req); if(!req.auth) fail(401,'请登录'); csrf(req,true); next();
        } catch(e) { next(e); }
    }
    function recheck(req,res,next) {
        try { if(req.scriptAuth) { const row=db.prepare('SELECT * FROM external_api WHERE id=1').get(); if(!row.enabled || !row.token_hash || row.revision!==req.tokenRevision) fail(401,'Invalid token'); } else { const current=session(req); if(!current || current.sid_hash!==req.auth.sid_hash) fail(401,'请登录'); } next(); } catch(e) { next(e); }
    }
    const cleanup=()=>{db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());db.prepare('DELETE FROM login_failures WHERE at<?').run(Date.now()-900000);}; cleanup(); const timer=setInterval(cleanup,3600000); timer.unref();
    return {authRoute,protect,recheck,account,csrf};
}
module.exports={create,hash,verify,digest,fail};
