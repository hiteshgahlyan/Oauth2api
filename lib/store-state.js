module.exports = async (req, res) => {
    if (process.env.VERCEL) {
        return res.status(501).json({ error: 'VPS database storage is not available on Vercel' });
    }

    if (!['GET','PUT'].includes(req.method)) {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const store = require('../store-db');
    if (req.method === 'PUT') {
        const {emails, groups, revision} = req.body || {};
        require('../public/mail-validation').validateInventory({emails, groups});
        return res.status(200).json(store.replaceInventory(emails, groups, revision));
    }
    return res.status(200).json(store.getState());
};
