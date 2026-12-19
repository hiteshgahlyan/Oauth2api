const path = require('path');
const express = require('express');
require('dotenv').config();

const app = express();
const publicDir = path.join(__dirname, 'public');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

if (process.env.TRUST_PROXY) {
    const value = process.env.TRUST_PROXY.trim();
    app.set('trust proxy', /^\d+$/.test(value) ? Number(value) : value.split(',').map(x => x.trim()));
}
app.disable('x-powered-by');
app.use(require('./lib/vps-https').transport);
const store = require('./store-db');
const auth = require('./lib/vps-auth').create(store.db);
require('./domain-mail/http').mountIngestRoutes(app, express);
app.use('/api/auth', express.json({ limit: '8kb' }), (req,res,next) => Promise.resolve(auth.authRoute(req,res)).catch(next));
// Authenticate before parsing potentially large imports.
app.use('/api', auth.protect);
app.use(express.json({ limit: '20mb' }));
app.use('/api', auth.recheck);
app.use('/api', (req,res,next) => {
    if (req.scriptAuth) {
        if (!['list','latest','get','otp'].includes(req.body?.action)) return res.status(403).json({error:'Forbidden'});
        store.db.prepare('UPDATE external_api SET last_used_at=? WHERE id=1 AND revision=?').run(Date.now(),req.tokenRevision);
    }
    next();
});
app.use('/api', require('./lib/vps-settings').create(store.db));

app.get('/healthz', (req, res) => {
    res.json({ ok: true });
});

const routes = [
    'mail-all',
    'mail-new',
    'process-inbox',
    'process-junk',
    'refresh-token',
    'send-mail',
    'store-emails',
    'store-groups',
    'store-state',
    'domain-mail'
];

for (const route of routes) {
    const handler = require(path.join(__dirname, route === 'store-state' ? 'lib' : 'api', `${route}.js`));
    app.all(`/api/${route}`, (req, res, next) => {
        if (['process-inbox','process-junk','refresh-token','send-mail'].includes(route) && ['GET','HEAD'].includes(req.method)) return res.status(405).json({error:'Use POST'});
        req.vpsAuthorized = true;
        const originalStatus = res.status.bind(res);
        res.status = code => originalStatus(code === 401 ? 422 : code);
        if (route === 'refresh-token') req.store = require('./store-db');
        Promise.resolve(handler(req, res)).catch(next);
    });
}

app.use('/api', (req,res) => res.status(404).json({error:'Not found'}));

app.use('/assets', express.static(path.join(publicDir, 'assets'), {
    immutable: true,
    maxAge: '1y'
}));

app.get('/mail.html', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'mail.html'));
});

app.use(express.static(publicDir));

app.use((req, res) => {
    res.status(404).sendFile(path.join(publicDir, '404.html'));
});

app.use((err, req, res, next) => {
    console.error('Request failed:', err.status || 500);
    if (res.headersSent) {
        return next(err);
    }
    res.status(err.status || 500).json({ error: err.type ? 'Invalid request body' : err.status ? err.message : 'Internal Server Error' });
});

if (require.main === module) {
    app.listen(port, host, () => {
        require('./token-service').start();
        console.log(`MS OAuth2 API listening on http://${host}:${port}`);
    });
}

module.exports = app;
