const RAW_LIMIT = 10485760;
const TIMEOUT = 15000;
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const encode = value => {
    const bytes = new TextEncoder().encode(value);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export default {
    async email(message, env, ctx) {
        let url;
        try { url = new URL(env.INGEST_URL); } catch { throw new Error('Invalid ingest configuration'); }
        if (url.protocol !== 'https:' || url.pathname !== '/api/domain-ingest' || url.username || url.password || url.search || url.hash || /[?#]/.test(env.INGEST_URL)) throw new Error('Invalid ingest configuration');
        if (typeof env.DOMAIN_MAIL_SECRET !== 'string' || !/^[0-9a-f]{64}$/i.test(env.DOMAIN_MAIL_SECRET)) throw new Error('Invalid signing configuration');
        if (message.rawSize > RAW_LIMIT) { message.setReject('Message too large'); return; }
        const raw = await new Response(message.raw).arrayBuffer();
        if (raw.byteLength > RAW_LIMIT) { message.setReject('Message too large'); return; }
        const timestamp = String(Math.floor(Date.now() / 1000));
        const encodedFrom = message.from === '' ? '-' : encode(message.from);
        const encodedTo = encode(message.to);
        const digest = hex(await crypto.subtle.digest('SHA-256', raw));
        const canonical = ['v1', 'POST', '/api/domain-ingest', timestamp, encodedFrom, encodedTo, digest].join('\n');
        const key = await crypto.subtle.importKey('raw', Uint8Array.from(env.DOMAIN_MAIL_SECRET.match(/../g), v => parseInt(v, 16)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        const signature = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(canonical)));
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), TIMEOUT);
        try {
            const response = await fetch(url.href, { method: 'POST', headers: {
                'Content-Type': 'message/rfc822', 'X-Mail-Timestamp': timestamp, 'X-Mail-From': encodedFrom,
                'X-Mail-To': encodedTo, 'X-Mail-Signature': signature
            }, body: raw, redirect: 'manual', signal: controller.signal });
            if (response.status === 413) { message.setReject('Message too large'); return; }
            if (response.status === 422) { message.setReject('Invalid MIME message'); return; }
            if (![200, 201].includes(response.status)) throw new Error('Ingest temporarily unavailable');
            let ack;
            try { ack = await response.json(); } catch { throw new Error('Invalid ingest acknowledgement'); }
            if (ack?.ok !== true || !Number.isSafeInteger(ack.id) || ack.id < 1 || (response.status === 200 && ack.duplicate !== true)) throw new Error('Invalid ingest acknowledgement');
        } catch { throw new Error('Mail forwarding failed'); }
        finally { clearTimeout(timeout); }
    }
};
