import normalization from '../../domain-mail/normalize.js';
import dedupe from '../../domain-mail/dedupe.js';
import content from '../../domain-mail/content.js';
import otp from '../../domain-mail/otp.js';
import {createRepository} from './repository.mjs';
const bytes=s=>Buffer.byteLength(s);
export function truncate(value,max) {
 const b=Buffer.from(value);if(b.length<=max)return value;
 let end=max;while(end>0 && (b[end]&192)===128)end--;return b.subarray(0,end).toString();
}
// Scan MIME structure before invoking the parser, including nested message/rfc822.
export function validateMime(raw) {
 let count=0,headers=0;
 function scan(part,depth) {
  if(depth>12 || ++count>64)throw new Error('MIME complexity limit');
  const p=dedupe.splitRaw(part,depth>0);headers+=p.headers.length;if(headers>32768)throw new Error('MIME headers limit');
  const type=p.fields['content-type']||'text/plain';
  if(/^message\/rfc822/i.test(type)) {if(p.fields['content-transfer-encoding'] && !/^(7bit|8bit|binary)$/i.test(p.fields['content-transfer-encoding']))throw new Error('Encoded nested MIME unsupported');scan(p.body,depth+1);}
  if(/^multipart\//i.test(type)) {
   const boundary=/boundary\s*=\s*(?:"([^"\r\n]+)"|([^;\s]+))/i.exec(type);if(!boundary)throw new Error('Missing MIME boundary');
   const marker='--'+(boundary[1]||boundary[2]);if(marker.length>202)throw new Error('Invalid MIME boundary');
   const lines=p.body.toString('latin1').split(/\r?\n/);let chunk=null,closed=false;
   for(const line of lines){if(line.trimEnd()===marker || line.trimEnd()===marker+'--'){if(chunk!==null)scan(Buffer.from(chunk.join('\r\n'),'latin1'),depth+1);chunk=[];if(line.trimEnd()===marker+'--'){closed=true;break;}}else if(chunk!==null)chunk.push(line);}
   if(!closed)throw new Error('Unclosed MIME multipart');
  }
 }
 scan(raw,0);
}
export async function receive(message,env,{parseMime,repository}={}) {
 const allowed=normalization.parseAllowedDomains(env.DOMAIN_MAIL_DOMAINS);
 const limit=env.MAX_PARSE_BYTES===undefined?65536:Number(env.MAX_PARSE_BYTES);
 if(!Number.isSafeInteger(limit)||limit<1||limit>10485760)throw new Error('Invalid MAX_PARSE_BYTES');
 const backup=env.OVERSIZE_FORWARD_TO?normalization.normalizeAddress(env.OVERSIZE_FORWARD_TO):null;
 if(backup && allowed.has(backup.split('@')[1]))throw new Error('Backup must use independent domain');
 let envelope;
 try{envelope=normalization.normalizeEnvelope({from:message.from,to:message.to});if(!allowed.has(envelope.to.split('@')[1]))throw new Error();}catch{message.setReject('Envelope or domain not allowed');return;}
 if(!Number.isSafeInteger(message.rawSize)||message.rawSize<1){message.setReject('Invalid message size');return;}
 const oversize=async()=>{if(backup)await message.forward(backup);else message.setReject('Message exceeds MIME parsing limit');};
 if(message.rawSize>limit)return oversize();
 // Bounded stream read also protects against an inconsistent rawSize.
 const reader=message.raw.getReader();const chunks=[];let size=0;
 while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();message.setReject('Message exceeds MIME parsing limit');return;}chunks.push(Buffer.from(value));}
 const raw=Buffer.concat(chunks);let parts,key;
 try{validateMime(raw);parts=dedupe.splitRaw(raw);key=dedupe.buildRawDedupeKey({recipient:envelope.to,envelopeFrom:envelope.from,raw});}catch{message.setReject('Invalid or overly complex MIME');return;}
 const parser=parseMime || ((raw,options)=>import('postal-mime').then(({default:PostalMime})=>PostalMime.parse(raw,options)));
 let mail;try{mail=await parser(raw,{maxNestingDepth:12,maxPartCount:64,maxHeadersSize:32768,maxRfc822NestingDepth:12});}catch{message.setReject('Invalid MIME message');return;}
 const subject=mail.subject||'',text=content.safeHtml(mail.text||''),html=content.safeHtml(mail.html||'');
 const attachments=(mail.attachments||[]).map(a=>({filename:a.filename||null,contentType:a.mimeType||null,size:a.content?.byteLength??null,contentDisposition:a.disposition||null,contentId:a.contentId||null,checksum:null}));
 const found=otp.extractOtp({subject,text,html}),time=Date.now();
 const record={channel:'cf-worker',dedupe_key:key,recipient:envelope.to,domain:envelope.to.split('@')[1],envelope_to:envelope.to,envelope_from:envelope.from,
 header_from:parts.fields['from']||'',header_to:parts.fields['to']||'',message_id:parts.fields['message-id']||null,
 received_at:time,ingested_at:time,subject,body_text:truncate(text,262144),body_html:truncate(html,524288),attachments_json:JSON.stringify(attachments),attachment_count:attachments.length,
 raw_headers:null,raw_mime:null,raw_size:size,raw_sha256:dedupe.hash(raw),otp_json:found?JSON.stringify(found):null,body_truncated:Number(bytes(text)>262144||bytes(html)>524288)};
 if(bytes(record.attachments_json)>32768 || Object.values(record).reduce((n,v)=>n+bytes(String(v??'')),0)>1048576){message.setReject('Parsed message exceeds storage budget');return;}
 const result=await (repository||createRepository(env.DB)).insertMessage(record);
 if(result?.ok!==true || !Number.isSafeInteger(result.id)||result.id<1)throw new Error('D1 acknowledgement invalid');
}
