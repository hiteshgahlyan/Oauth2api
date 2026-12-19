'use strict';
const crypto=require('node:crypto');
const {digest,fail}=require('./vps-auth');
function create(db) {
    db.exec('CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value_json TEXT NOT NULL,updated_at INTEGER NOT NULL,revision INTEGER NOT NULL)');
    const defaults={mailLimit:2,lastImportGroup:'默认分组',sidebarWidth:260,tableColumns:{},tableSize:{width:1000,height:600}};
    function valid(key,v) {
        const range=(v,min,max)=>typeof v==='number' && Number.isFinite(v) && v>=min && v<=max;
        if(key==='mailLimit') return v==='all' || [1,2,5,10].includes(v);
        if(key==='lastImportGroup') return typeof v==='string' && !!db.prepare('SELECT name FROM groups WHERE name=?').get(v);
        if(key==='sidebarWidth') return range(v,160,1200);
        if(key==='tableColumns') return v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length<=20 && Object.entries(v).every(([k,x])=>/^\d{1,2}$/.test(k) && range(x,30,2000));
        if(key==='tableSize') return v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===2 && range(v.width,200,5000) && range(v.height,100,5000);
        return false;
    }
    function read() { const values={...defaults}, revisions={}; for(const row of db.prepare('SELECT * FROM settings').all()) {const v=JSON.parse(row.value_json); if(valid(row.key,v)) values[row.key]=v; revisions[row.key]=row.revision;} return {values,revisions}; }
    function external() { const row=db.prepare('SELECT enabled,token_hint,created_at,last_used_at,revision,token_hash IS NOT NULL AS configured FROM external_api WHERE id=1').get(); return {...row,enabled:!!row.enabled,configured:!!row.configured,scope:['domain-mail:list','domain-mail:latest','domain-mail:get','domain-mail:otp']}; }
    return function(req,res,next) { try {
        if(req.path==='/settings') {
            if(req.method==='GET') return res.json(read());
            if(!['PATCH','POST'].includes(req.method)) fail(405,'Method not allowed');
            const b=req.body?.values, revisions=req.body?.revisions; if(!b || Array.isArray(b) || typeof b!=='object' || Object.keys(b).length>10 || !Object.entries(b).every(([k,v])=>valid(k,v))) fail(400,'Invalid settings');
            db.transaction(()=>{const current=read().revisions; for(const k of Object.keys(b)) if(!Number.isInteger(revisions?.[k]) || revisions[k] !== (current[k] || 0)) fail(409,'设置已在其他页面修改，请刷新后重试'); for(let [k,v] of Object.entries(b)) { if(k==='tableColumns') v={...read().values.tableColumns,...v}; db.prepare('INSERT INTO settings VALUES(?,?,?,1) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,revision=settings.revision+1').run(k,JSON.stringify(v),Date.now()); }}).immediate(); return res.json(read());
        }
        if(req.path==='/settings/external-api') {
            if(req.method==='GET') return res.json(external());
            if(req.method!=='PATCH' || typeof req.body?.enabled!=='boolean' || Object.keys(req.body).length!==1) fail(400,'Invalid request');
            db.prepare('UPDATE external_api SET enabled=?,revision=revision+1 WHERE id=1').run(Number(req.body.enabled)); return res.json(external());
        }
        if(req.path==='/settings/external-api/token') {
            if(req.method==='POST') { const token='vps_'+crypto.randomBytes(32).toString('hex'); db.prepare('UPDATE external_api SET token_hash=?,token_hint=?,created_at=?,last_used_at=NULL,revision=revision+1 WHERE id=1').run(digest(token),token.slice(-4),Date.now()); return res.json({...external(),token}); }
            if(req.method==='DELETE') { db.prepare('UPDATE external_api SET token_hash=NULL,token_hint=NULL,created_at=NULL,last_used_at=NULL,revision=revision+1 WHERE id=1').run(); return res.json(external()); }
            fail(405,'Method not allowed');
        }
        next();
    } catch(e) {next(e);} };
}
module.exports={create};
