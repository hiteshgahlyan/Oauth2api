// Vercel explicitly uses browser storage; VPS mounts its own authentication routes.
module.exports = (req,res) => { res.setHeader('Cache-Control','no-store'); if(req.method!=='GET') return res.status(405).json({error:'Method not allowed'}); return res.json({mode:'browser',authenticated:false,registrationRequired:false}); };
