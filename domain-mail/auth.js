'use strict';
const crypto = require('node:crypto');
const { normalizeEnvelope } = require('./normalize');
const { AUTH_WINDOW } = require('./constants');
const fail = status => { throw Object.assign(new Error(status === 503 ? 'Authentication unavailable' : 'Unauthorized'), { status }); };
function buildCanonicalString({ timestamp, encodedFrom, encodedTo, rawSha256Hex }) {
    return ['v1', 'POST', '/api/domain-ingest', timestamp, encodedFrom, encodedTo, rawSha256Hex].join('\n');
}
function precheck(input) {
    if (typeof input.secret !== 'string' || !/^[0-9a-f]{64}$/i.test(input.secret)) fail(503);
    const { timestamp, signature, encodedFrom, encodedTo } = input;
    if (input.duplicateHeaders || typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) || Math.abs((input.nowSeconds ?? Math.floor(Date.now() / 1000)) - Number(timestamp)) > AUTH_WINDOW || typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature) || typeof encodedFrom !== 'string' || typeof encodedTo !== 'string') fail(401);
}
function decode(value, empty) {
    if (empty && value === '-') return '';
    if (!/^[A-Za-z0-9_-]+$/.test(value) || value === '-') fail(401);
    const bytes = Buffer.from(value, 'base64url');
    const text = bytes.toString('utf8');
    if (bytes.toString('base64url') !== value || !Buffer.from(text).equals(bytes)) fail(401);
    return text;
}
function verifyWorkerRequest(input) {
    precheck(input);
    const rawSha256Hex = crypto.createHash('sha256').update(input.raw).digest('hex');
    const expected = crypto.createHmac('sha256', Buffer.from(input.secret, 'hex')).update(buildCanonicalString({ ...input, rawSha256Hex })).digest();
    if (!crypto.timingSafeEqual(expected, Buffer.from(input.signature, 'hex'))) fail(401);
    const envelope = { from: decode(input.encodedFrom, true), to: decode(input.encodedTo, false) };
    normalizeEnvelope(envelope);
    return envelope;
}
function verifyWebhookToken(actual, expected) {
    if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/i.test(expected)) fail(503);
    if (typeof actual !== 'string' || !/^[0-9a-f]{64}$/i.test(actual) || !crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))) fail(401);
    return true;
}
// Per-repository process cache. Failed work is never retained. Entries expire
// when the signed timestamp leaves the acceptance window; capacity is bounded.
const replayCaches = new WeakMap();
function processVerifiedRequest(repository, input, work, nowSeconds = Math.floor(Date.now()/1000)) {
    let cache = replayCaches.get(repository);
    if (!cache) { cache=new Map(); replayCaches.set(repository,cache); }
    for (const [key,entry] of cache) if (entry.expires < nowSeconds) cache.delete(key);
    const key=input.signature;
    if (cache.has(key)) return cache.get(key).promise;
    if (cache.size>=10000) fail(503);
    const entry={expires:Number(input.timestamp)+AUTH_WINDOW};
    entry.promise=Promise.resolve().then(work).catch(err=>{cache.delete(key);throw err;});
    cache.set(key,entry);
    return entry.promise;
}
module.exports = { buildCanonicalString, verifyWorkerRequest, verifyWebhookToken, precheck, processVerifiedRequest };
