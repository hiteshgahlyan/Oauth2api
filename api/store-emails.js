module.exports = async (req, res) => {
    if (process.env.VERCEL) {
        return res.status(501).json({ error: 'VPS database storage is not available on Vercel' });
    }

    if (req.method !== 'PUT' && req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const field = req.method === 'POST' ? 'importedEmails' : 'emails';
    if (!Array.isArray(req.body?.[field])) {
        return res.status(400).json({ error: `${field} must be an array` });
    }

    const store = require('../store-db');
    if (req.method === 'POST') {
        return res.status(200).json(store.importEmails(store.validateImportedEmails(req.body.importedEmails)));
    }
    store.checkRevision(req.body.revision);
    return res.status(200).json(store.replaceEmails(req.body.emails, req.body.revision));
};
