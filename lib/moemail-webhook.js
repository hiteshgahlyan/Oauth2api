'use strict';
module.exports=async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(process.env.VERCEL) return res.status(501).json({error:'VPS database storage is not available on Vercel'});
    const {preflight,sendError}=require('../domain-mail/http');
    try {
        if(!preflight(req,res,false)) return;
        const repository=req.domainRepository||require('../store-db').domainMail;
        const result=await require('../domain-mail/ingest').createIngestService({repository}).ingestMoeWebhook(req.body);
        return res.status(result.duplicate?200:201).json(result);
    } catch(err){return sendError(res,err);}
};
