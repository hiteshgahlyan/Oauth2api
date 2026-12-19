import forward from './forward.mjs';
function mode(env) {
 if(!['forward','d1'].includes(env.MAIL_MODE)) throw new Error('MAIL_MODE must be forward or d1');
 return env.MAIL_MODE;
}
export default {
 async email(message,env,ctx) {
  if(mode(env)==='forward') return forward.email(message,env,ctx);
  return (await import('./receive.mjs')).receive(message,env);
 },
 async fetch(request,env) {
  try {
   if(mode(env)==='forward') return new Response('Not found',{status:404,headers:{'Cache-Control':'no-store'}});
   return await (await import('./api.mjs')).api(request,env);
  }catch {return Response.json({error:'Service unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});}
 }
};
