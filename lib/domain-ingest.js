'use strict';
module.exports=async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(process.env.VERCEL) return res.status(501).json({error:'VPS database storage is not available on Vercel'});
    const {preflight,workerInput,sendError}=require('../domain-mail/http');
    try {
        if(!preflight(req,res,true)) return;
        if(!Buffer.isBuffer(req.body)) return res.status(400).json({error:'Invalid body'});
        if(!req.body.length) return res.status(422).json({error:'Invalid MIME message'});
        const receivedAt=Date.now();
        const auth=require('../domain-mail/auth'), input=workerInput(req);
        const envelope=auth.verifyWorkerRequest({...input,raw:req.body});
        const repository=req.domainRepository||require('../store-db').domainMail;
        const service=require('../domain-mail/ingest').createIngestService({repository,parseMime:req.domainParseMime});
        const result=await auth.processVerifiedRequest(repository,input,()=>service.ingestRawMail({channel:'cf-worker',raw:req.body,envelope,receivedAt}));
        return res.status(result.duplicate?200:201).json(result);
    } catch(err){return sendError(res,err);}
};
