import {timingSafeEqual} from 'node:crypto';
import shared from '../../domain-mail/query.js';
import normalization from '../../domain-mail/normalize.js';
import {createRepository} from './repository.mjs';
export async function api(request,env) {
 const headers={'Cache-Control':'no-store','Vary':'Origin'};
 const respond=(status,body)=>Response.json(body,{status,headers});
 try {
  if(new URL(request.url).pathname!=='/api/domain-mail') return respond(404,{error:'Not found'});
  const origins=String(env.ALLOWED_ORIGINS||'').split(',').filter(Boolean).map(s=>s.trim());
  if(!origins.length || origins.some(s=>{try{return new URL(s).origin!==s || !s.startsWith('https://');}catch{return true;}})) return respond(503,{error:'Origin configuration unavailable'});
  const origin=request.headers.get('Origin');
  if(origin && !origins.includes(origin)) return respond(403,{error:'Origin not allowed'});
  if(origin) headers['Access-Control-Allow-Origin']=origin;
  if(request.method==='OPTIONS') {
   if(!origin || request.headers.get('Access-Control-Request-Method')!=='POST' || String(request.headers.get('Access-Control-Request-Headers')||'').split(',').some(h=>h.trim()&&!['authorization','content-type'].includes(h.trim().toLowerCase()))) return respond(403,{error:'Preflight not allowed'});
   headers['Access-Control-Allow-Methods']='POST, OPTIONS';headers['Access-Control-Allow-Headers']='Authorization, Content-Type';
   return new Response(null,{status:204,headers});
  }
  if(request.method!=='POST') {headers.Allow='POST, OPTIONS';return respond(405,{error:'Method not allowed'});}
  if(!/^[a-f0-9]{64}$/i.test(env.DOMAIN_MAIL_API_TOKEN||'')) return respond(503,{error:'Token configuration unavailable'});
  const provided=Buffer.from(request.headers.get('Authorization')||''),expected=Buffer.from(`Bearer ${env.DOMAIN_MAIL_API_TOKEN}`);
  if(provided.length!==expected.length || !timingSafeEqual(provided,expected)) return respond(401,{error:'Unauthorized'});
  if(!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return respond(400,{error:'Expected JSON'});
  const reader=request.body?.getReader();let size=0;const chunks=[];
  if(reader) while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>16384){await reader.cancel();return respond(400,{error:'Request too large'});}chunks.push(Buffer.from(value));}
  let body;try{body=JSON.parse(Buffer.concat(chunks).toString());}catch{return respond(400,{error:'Invalid JSON'});}
  return respond(200,await shared.query(body,createRepository(env.DB),normalization.parseAllowedDomains(env.DOMAIN_MAIL_DOMAINS),true));
 }catch(e){const status=[400,401,403,404].includes(e.status)?e.status:503;return respond(status,{error:status===503?'Service unavailable':e.message});}
}
