'use strict';
const {createHash}=require('node:crypto');
const {normalizeAddress}=require('./normalize');
function error(status, message) { return Object.assign(new Error(message), { status }); }
const hash = value => createHash('sha256').update(value).digest('hex');
function splitRaw(raw, allowEmptyHeaders = false) {
    // A MIME child can start with a single blank line: its header section is empty.
    if (allowEmptyHeaders && (raw[0] === 10 || raw[0] === 13 && raw[1] === 10)) {
        const width=raw[0] === 13 ? 2 : 1;
        return {headers:raw.subarray(0,0),body:raw.subarray(width),fields:{}};
    }
    let at=raw.indexOf('\r\n\r\n'), width=4;
    const lf=raw.indexOf('\n\n');
    if (at<0 || (lf>=0 && lf<at)) { at=lf; width=2; }
    if (at<0) { at=raw.length; width=0; }
    const headers=raw.subarray(0,at);
    const fields={};
    for (const line of headers.toString('latin1').replace(/\r?\n[ \t]+/g,' ').split(/\r?\n/).filter(Boolean)) {
        const match=/^([!-9;-~]+):[ \t]*(.*)$/.exec(line);
        if (!match) throw error(422,'Invalid MIME message');
        const key=match[1].toLowerCase();
        if (fields[key]===undefined) fields[key]=match[2].trim();
    }
    if (!allowEmptyHeaders && !Object.keys(fields).length) throw error(422,'Invalid MIME message');
    return { headers, body: raw.subarray(at+width), fields };
}
function buildRawDedupeKey({recipient,envelopeFrom,messageId,raw}) {
    const {body,fields}=splitRaw(raw);
    const id=String(messageId || fields['message-id'] || '').trim().replace(/^<([^<>]*)>$/, '$1');
    const sender=envelopeFrom === '' ? '' : normalizeAddress(envelopeFrom);
    const values=id ? ['mime-v1',recipient,sender,id,hash(body)] : ['mime-no-id-v1',recipient,sender,fields.from||'',fields.subject||'',fields.date||'',fields['content-type']||'',hash(body)];
    return hash(JSON.stringify(values));
}

module.exports={hash,splitRaw,buildRawDedupeKey};
