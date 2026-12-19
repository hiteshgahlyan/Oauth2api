'use strict';

const loopback = address => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
const localHostname = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
const reject = message => { throw Object.assign(new Error(message), { status: 403 }); };

function requireHttps(req) {
    const trust = req.app?.get('trust proxy fn');
    if (trust && trust(req.socket.remoteAddress, 0) && req.headers['x-forwarded-proto'] !== undefined && !['http', 'https'].includes(req.headers['x-forwarded-proto'])) {
        reject('Invalid proxy protocol');
    }
    if (req.protocol === 'https') return;
    let hostname;
    try { hostname = new URL(`http://${req.headers.host}`).hostname; } catch {}
    if (req.protocol === 'http' && localHostname(hostname) && loopback(req.ip) && (!req.socket || loopback(req.socket.remoteAddress))) return;
    reject('必须使用 HTTPS；请通过 HTTPS 反向代理或 Cloudflare Tunnel 访问，并正确配置 TRUST_PROXY');
}

function transport(req, res, next) {
    try {
        requireHttps(req);
        if (req.protocol === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
        next();
    } catch (error) { res.setHeader('Cache-Control', 'no-store'); next(error); }
}

module.exports = { requireHttps, transport, localHostname };
