'use strict';
const {precheck,verifyWebhookToken}=require('./auth');
const {parseAllowedDomains}=require('./normalize');
const {RAW_LIMIT,JSON_LIMIT,RAW_CONCURRENCY}=require('./constants');
let activeRawRequests=0;
function header(req,name) { return req.headers?.[name]; }
function workerInput(req) {
    const names=(req.rawHeaders||[]).filter((_,i)=>i%2===0).map(x=>x.toLowerCase());
    return {secret:process.env.DOMAIN_MAIL_SECRET,timestamp:header(req,'x-mail-timestamp'),signature:header(req,'x-mail-signature'),encodedFrom:header(req,'x-mail-from'),encodedTo:header(req,'x-mail-to'),duplicateHeaders:['x-mail-signature','x-mail-timestamp','x-mail-from','x-mail-to'].some(n=>names.filter(x=>x===n).length>1)};
}
function sendError(res,err) {
    const status=err.type==='entity.too.large'?413:err.type==='entity.parse.failed'?400:err.type==='encoding.unsupported'?415:/^SQLITE_(BUSY|LOCKED)/.test(err.code||'')?503:(Number.isInteger(err.status)&&err.status>=400&&err.status<=599?err.status:500);
    return res.status(status).json({error:status===401?'Unauthorized':status===500?'Internal Server Error':status===503?'Service unavailable':status===422?'Invalid MIME message':status===413?'Message too large':'Invalid request'});
}
function preflight(req,res,raw) {
    res.setHeader('Cache-Control','no-store');
    if(req.method!=='POST') {res.setHeader('Allow','POST');res.status(405).json({error:'Method not allowed'});return false;}
    if(process.env.VERCEL) {res.status(501).json({error:'VPS database storage is not available on Vercel'});return false;}
    parseAllowedDomains(process.env.DOMAIN_MAIL_DOMAINS);
    if(raw) precheck(workerInput(req));
    else {
        verifyWebhookToken(req.query?.token,process.env.MOEMAIL_WEBHOOK_TOKEN);
        if(header(req,'x-webhook-event')!=='new_message') throw Object.assign(new Error(),{status:400});
    }
    return true;
}
function mountIngestRoutes(app,express) {
    for(const [path,raw] of [['domain-ingest',true],['moemail-webhook',false]]) {
        const parser=raw?express.raw({type:'message/rfc822',limit:RAW_LIMIT,inflate:false}):express.json({type:'application/json',limit:JSON_LIMIT,strict:true,inflate:false});
        app.all(`/api/${path}`,(req,res)=>{
            try {
                if(!preflight(req,res,raw)) return;
                const type=String(header(req,'content-type')||'').split(';')[0].trim().toLowerCase();
                if(type!==(raw?'message/rfc822':'application/json') || ![undefined,'identity'].includes(header(req,'content-encoding'))) throw Object.assign(new Error(),{status:415});
                const length=header(req,'content-length');
                if(length!==undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) throw Object.assign(new Error(),{status:400});
                if(Number(length)>(raw?RAW_LIMIT:JSON_LIMIT)) throw Object.assign(new Error(),{status:413});
                if(raw) {
                    if(activeRawRequests>=RAW_CONCURRENCY) throw Object.assign(new Error(),{status:503});
                    activeRawRequests++;
                    let released=false;
                    const release=()=>{if(!released){released=true;activeRawRequests--;}};
                    res.once('finish',release);res.once('close',release);
                }
                parser(req,res,err=>{
                    if(err) return sendError(res,err);
                    Promise.resolve(require(`../lib/${path}`)(req,res)).catch(err=>sendError(res,err));
                });
            } catch(err) {sendError(res,err);}
        });
    }
}
module.exports={mountIngestRoutes,workerInput,preflight,sendError};
