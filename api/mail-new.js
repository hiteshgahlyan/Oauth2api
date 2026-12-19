const list = require('./mail-all');
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
module.exports = async (req,res) => {
    if(req.method !== 'POST') return res.status(405).json({error:'Use POST'});
    const type=req.body?.response_type || 'json';
    if(!['json','html'].includes(type)) return res.status(400).json({error:'Invalid response_type'});
    const proxy=Object.create(res);
    let status=200;
    proxy.status=code=>{status=code;return proxy;};
    proxy.json=rows=>{
        if(status!==200)return res.status(status).json(rows);
        const mail=rows[0] || null;
        if(type==='json')return res.status(200).json(mail);
        return res.status(200).send('<!doctype html><meta charset="utf-8"><h1>'+escapeHtml(mail?.subject||'(无邮件)')+'</h1><pre>'+escapeHtml(mail?.text||'')+'</pre>');
    };
    return list({...req,body:{...req.body,limit:1}},proxy);
};
