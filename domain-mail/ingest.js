'use strict';
const { createHash } = require('node:crypto');
const { normalizeAddress, normalizeEnvelope, parseAllowedDomains } = require('./normalize');
const { RAW_LIMIT } = require('./constants');
const { extractOtp } = require('./otp');
const {hash,splitRaw,buildRawDedupeKey}=require('./dedupe');
const {safeHtml,hasDataUri}=require('./content');
function error(status,message){return Object.assign(new Error(message),{status});}
function createIngestService({ repository, parseMime, now = Date.now } = {}) {
    function recipient(value) {
        const allowed=parseAllowedDomains(process.env.DOMAIN_MAIL_DOMAINS);
        const address=normalizeAddress(value), domain=address.split('@')[1];
        if (!allowed.has(domain)) throw error(403,'Domain not allowed');
        return {recipient:address,domain};
    }
    async function ingestRawMail({channel,raw,envelope,receivedAt}) {
        if (!['cf-worker','smtp'].includes(channel)) throw error(400,'Invalid channel');
        if (!Buffer.isBuffer(raw) || !raw.length) throw error(400,'Empty message');
        if (raw.length>RAW_LIMIT) throw error(413,'Message too large');
        const normalized=normalizeEnvelope(envelope);
        const target=recipient(normalized.to);
        const parts=splitRaw(raw);
        // Loading failures remain internal errors rather than malformed MIME errors.
        const parser=parseMime || require('mailparser').simpleParser;
        let mail;
        try { mail=await parser(raw,{skipImageLinks:true,skipTextToHtml:true,skipHtmlToText:false,checksumAlgo:'sha256'}); }
        catch (cause) {
            if (cause.code === 'EINVALIDMIME' || cause.code === 'EMIME') throw error(422,'Invalid MIME message');
            throw cause;
        }
        const attachments=(mail.attachments||[]).map(a=>({filename:a.filename||null,contentType:a.contentType||null,size:a.size??null,contentDisposition:a.contentDisposition||null,contentId:a.contentId||null,checksum:a.checksum||null}));
        const originalHtml=typeof mail.html==='string'?mail.html:'';
        const containsData=hasDataUri(originalHtml) || hasDataUri(mail.text||'') || hasDataUri(parts.body.toString('latin1'));
        const subject=mail.subject||'', text=safeHtml(mail.text||''), html=safeHtml(originalHtml);
        const time=now();
        const otp=extractOtp({subject,text,html});
        return repository.insertMessage({channel,...target,dedupe_key:buildRawDedupeKey({recipient:target.recipient,envelopeFrom:normalized.from,raw}),
            envelope_from:normalized.from,envelope_to:normalized.to,header_from:parts.fields['from']||'',header_to:parts.fields['to']||'',message_id:parts.fields['message-id']||null,
            received_at:Number.isSafeInteger(receivedAt)?receivedAt:time,ingested_at:time,subject,body_text:text,body_html:html,
            attachments_json:JSON.stringify(attachments),raw_headers:parts.headers,raw_mime:attachments.length || containsData?null:raw,raw_size:raw.length,raw_sha256:hash(raw),otp_json:otp?JSON.stringify(otp):null});
    }
    function id(value,required) {
        if (value===undefined || value===null) { if (!required) return null; throw error(400,'Missing identifier'); }
        if ((typeof value!=='string' && !Number.isSafeInteger(value)) || !String(value).trim() || String(value).length>256) throw error(400,'Invalid identifier');
        return String(value);
    }
    function str(value) { if(value==null) return ''; if(typeof value!=='string') throw error(400,'Invalid field'); return value; }
    async function ingestMoeWebhook(body) {
        if (!body || typeof body!=='object' || Array.isArray(body)) throw error(400,'Invalid webhook');
        const target=recipient(body.toAddress), messageId=id(body.messageId,true), emailId=id(body.emailId,false);
        const subject=str(body.subject),text=safeHtml(str(body.content)),html=safeHtml(str(body.html)),from=str(body.fromAddress),time=now();
        let received=body.receivedAt;
        if ((typeof received==='string' && /^\d{10}(?:\d{3})?$/.test(received)) || typeof received==='number') {
            received=Number(received); if(Number.isSafeInteger(received) && String(received).length===10) received*=1000;
        } else if (typeof received==='string' && /^\d{4}-\d\d-\d\dT/.test(received)) received=Date.parse(received);
        else received=NaN;
        if (!Number.isSafeInteger(received) || received>time+300000) received=time;
        const otp=extractOtp({subject,text,html});
        return repository.insertMessage({channel:'moemail-webhook',...target,dedupe_key:hash(JSON.stringify(['moemail-v2',target.recipient,emailId,messageId])),source_email_id:emailId,source_message_id:messageId,
            envelope_from:null,envelope_to:null,header_to:null,message_id:null,raw_headers:null,raw_mime:null,raw_size:null,raw_sha256:null,attachments_json:null,
            header_from:from,subject,body_text:text,body_html:html,received_at:received,ingested_at:time,otp_json:otp?JSON.stringify(otp):null});
    }
    return {ingestRawMail,ingestMoeWebhook};
}
module.exports={createIngestService,buildRawDedupeKey};
