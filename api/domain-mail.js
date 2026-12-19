 'use strict';
const {query}=require('../domain-mail/query');
const {parseAllowedDomains}=require('../domain-mail/normalize');
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store'); res.setHeader('Pragma','no-cache');
 if(process.env.VERCEL) return res.status(501).json({error:'VPS database storage is not available on Vercel'});
 if(req.method!=='POST'){res.setHeader('Allow','POST');return res.status(405).json({error:'Method not allowed'});}
 if(!req.vpsAuthorized) return res.status(401).json({error:'Unauthorized'});
 try {
  if(req.scriptAuth && !['list','latest','get','otp'].includes(req.body?.action)) return res.status(403).json({error:'Forbidden'});
  return res.status(200).json(await query(req.body,req.domainRepository || require('../store-db').domainMail,parseAllowedDomains(process.env.DOMAIN_MAIL_DOMAINS),!req.scriptAuth));
 }catch(e){return require('../domain-mail/http').sendError(res,e);}
};
