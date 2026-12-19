'use strict';
const { domainToASCII } = require('node:url');
function invalid() { throw Object.assign(new Error('Invalid address'), { status: 400 }); }
function normalizeDomain(value) {
    if (typeof value !== 'string') return invalid();
    const input = value.trim().toLowerCase();
    if (!input || /[\s\x00-\x1f\x7f-\x9f/@:<>]/u.test(input)) return invalid();
    if (/[?#\\/%]/.test(input)) return invalid();
    const domain = domainToASCII(input);
    if (!domain || domain.length > 253 || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return invalid();
    return domain;
}
function normalizeAddress(value) {
    if (typeof value !== 'string' || /[\x00-\x1f\x7f-\x9f]/.test(value)) return invalid();
    const input = value.trim().toLowerCase();
    const parts = input.split('@');
    if (parts.length !== 2 || !/^[a-z0-9!#$%&'*+\-/=?^_`{|}~.]+$/i.test(parts[0]) || /^\.|\.$|\.\./.test(parts[0]) || Buffer.byteLength(parts[0]) > 64) return invalid();
    const result = `${parts[0]}@${normalizeDomain(parts[1])}`;
    if (Buffer.byteLength(result) > 254) return invalid();
    return result;
}
function parseAllowedDomains(value) {
    if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error('Domains unavailable'), { status: 503 });
    try { return new Set(value.split(',').map(normalizeDomain)); }
    catch { throw Object.assign(new Error('Domains unavailable'), { status: 503 }); }
}
function normalizeEnvelope({ from, to }) {
    return { from: from === '' ? '' : normalizeAddress(from), to: normalizeAddress(to) };
}
module.exports = { normalizeAddress, normalizeDomain, parseAllowedDomains, normalizeEnvelope };
