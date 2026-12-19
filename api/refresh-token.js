module.exports = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({error:'Use POST; credentials must not be in the URL'});
    const params = req.body || {};
    const { refresh_token, client_id, password } = params;
    const expectedPassword = process.env.PASSWORD;

    if (!req.vpsAuthorized && password !== expectedPassword && expectedPassword) {
        return res.status(401).json({ error: '密码验证失败' });
    }

    if (!refresh_token || !client_id) {
        return res.status(400).json({ error: 'Missing required parameters: refresh_token or client_id' });
    }

    const stored = req.store && params.id ? req.store.getEmail(params.id) : null;
    if (stored && (stored.clientId !== client_id || stored.refreshToken !== refresh_token)) {
        return res.status(409).json({ error: '凭据已更新，请重新加载页面' });
    }
    const result = await require('../token-service').refresh(stored || {
        clientId: client_id, refreshToken: refresh_token, email: params.email
    }, req.store);
    const { status, error, refreshToken, ...metadata } = result;
    return res.status(status).json(error ? { error, ...metadata } : { refresh_token: refreshToken, ...metadata });
};
