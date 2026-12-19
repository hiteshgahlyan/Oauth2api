'use strict';
const { normalizeAddress, normalizeDomain } = require('./normalize');
const C = require('./constants');
function invalid() { throw Object.assign(new Error('Invalid query'), { status: 400 }); }
function integer(value, min, max) { if (!Number.isSafeInteger(value) || value < min || value > max) invalid(); return value; }
const parse = value => value == null ? null : JSON.parse(value);
function details(row) {
    if (!row) return null;
    return { id: row.id, channel: row.channel, recipient: row.recipient, domain: row.domain,
        envelopeFrom: row.envelope_from, envelopeTo: row.envelope_to, headerFrom: row.header_from, headerTo: row.header_to,
        messageId: row.message_id, subject: row.subject, text: row.body_text, html: row.body_html,
        receivedAt: row.received_at, ingestedAt: row.ingested_at, attachments: parse(row.attachments_json),
        hasRaw: row.raw_mime != null, rawSize: row.raw_size, bodyTruncated: Boolean(row.body_truncated) };
}
async function query(b, repository, allowed, canWrite = false) {
 const check = domain => {if(!allowed.has(domain)) throw Object.assign(new Error('Domain not allowed'),{status:403});};
 const addressRow = r => ({address:r.recipient,domain:r.domain,note:r.note,messageCount:r.message_count,lastReceivedAt:r.last_received_at,updatedAt:r.updated_at,latestSubject:r.latest_subject||null,otp:parse(r.latest_otp_json)});
 const otpRow = row => {const otp=parse(row.otp_json); return {code:otp.code,messageId:row.id,recipient:row.recipient,channel:row.channel,from:row.header_from||row.envelope_from,subject:row.subject,receivedAt:row.received_at,source:otp.source,keyword:otp.keyword,context:otp.context};};
 const page = (rows,input,map) => ({items:rows.slice(0,input.limit).map(map),limit:input.limit,offset:input.offset,hasMore:rows.length>input.limit});
        if (!b || typeof b !== 'object' || Array.isArray(b)) invalid();
        const fields={domains:['action','password'],setNote:['action','address','note','password'],get:['action','id','password'],addresses:['action','domain','limit','offset','password'],otpList:['action','domain','limit','offset','from','to','password'],list:['action','address','domain','limit','offset','from','to','password'],latest:['action','address','domain','from','to','password'],otp:['action','address','from','to','password']};
        if (!fields[b.action] || Object.keys(b).some(k=>!fields[b.action].includes(k))) invalid();
        if(b.action==='domains') return {domains:[...allowed].sort()};
        if(b.action==='setNote') {
          if(!canWrite) throw Object.assign(new Error('Forbidden'),{status:403});
          const recipient=normalizeAddress(b.address),domain=recipient.split('@')[1]; check(domain);
          if(typeof b.note!=='string' || [...b.note].length>256 || /[\x00-\x1f\x7f]/.test(b.note)) invalid();
          const row=await repository.setNote({recipient,domain,note:b.note,updatedAt:Date.now()});
          return {address:row.recipient,note:row.note,updatedAt:row.updated_at};
        }
        if (!['addresses','otpList','list','latest','get','otp'].includes(b.action)) invalid();
        let input;
        if (b.action === 'get') integer(b.id, 1, Number.MAX_SAFE_INTEGER);
        else {
            if ((b.address !== undefined) === (b.domain !== undefined)) invalid();
            input = b.address !== undefined ? { recipient: normalizeAddress(b.address) } : { domain: normalizeDomain(b.domain) };
            for (const key of ['from', 'to']) if (b[key] !== undefined) input[key] = integer(b[key], Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
            if (input.from !== undefined && input.to !== undefined && input.from >= input.to) invalid();
            if (!['list','addresses','otpList'].includes(b.action) && (b.limit !== undefined || b.offset !== undefined)) invalid();
            if (['list','addresses','otpList'].includes(b.action)) {
                input.limit = b.limit === undefined ? C.DEFAULT_LIMIT : integer(b.limit, 1, C.MAX_LIMIT);
                input.offset = b.offset === undefined ? 0 : integer(b.offset, 0, C.MAX_OFFSET);
            }
            if (['otp','otpList'].includes(b.action)) {
                if (b.action==='otp' ? !input.recipient : !input.domain) invalid();
                input.to ??= Date.now() + 1;
                input.from ??= input.to - C.OTP_WINDOW;
                if (!Number.isSafeInteger(input.from) || input.from >= input.to || input.to - input.from > C.OTP_MAX_WINDOW) invalid();
            }
        }
        if(input) check(input.domain || input.recipient.split('@')[1]);
        if(b.action==='addresses') {if(!input.domain || b.from!==undefined || b.to!==undefined) invalid();return page(await repository.listAddresses(input),input,addressRow);}
        if(b.action==='otpList') return page(await repository.listOtps(input),input,r=>({...otpRow(r),note:r.note||''}));
        if (['list','addresses','otpList'].includes(b.action)) {
            const rows = await repository.listMessages(input);
            return ({ items: rows.slice(0,input.limit).map(row => ({
                id: row.id, channel: row.channel, recipient: row.recipient, from: row.header_from || row.envelope_from,
                subject: row.subject, receivedAt: row.received_at, attachmentCount: row.attachment_count ?? (row.attachments_json == null ? null : parse(row.attachments_json).length), bodyTruncated:Boolean(row.body_truncated),
                hasRaw: Boolean(row.has_raw)
            })), limit: input.limit, offset: input.offset, hasMore: rows.length > input.limit });
        }
        if (['otp','otpList'].includes(b.action)) {
            const row = await repository.getLatestOtp(input);
            if (!row) return ({code:null,messageId:null,context:null});
            const otp = parse(row.otp_json);
            return ({code:otp.code,messageId:row.id,recipient:row.recipient,channel:row.channel,from:row.header_from||row.envelope_from,subject:row.subject,receivedAt:row.received_at,source:otp.source,keyword:otp.keyword,context:otp.context});
        }
        const row = await (b.action === 'get' ? repository.getMessageById(b.id) : repository.getLatestMessage(input));
        if(row && !allowed.has(row.domain)) throw Object.assign(new Error('Message not found'),{status:404});
        if (!row && b.action === 'get') throw Object.assign(new Error('Message not found'),{status:404});
        return ({message:details(row)});
}
module.exports={query,details};
