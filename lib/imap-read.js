'use strict';
const Imap = require('node-imap');
const {simpleParser} = require('mailparser');
function readMail({email, accessToken, mailbox, limit}, {ImapClient=Imap, parse=simpleParser}={}) {
    return new Promise((resolve, reject) => {
        const imap = new ImapClient({user:email, xoauth2:Buffer.from(`user=${email}\x01auth=Bearer ${accessToken}\x01\x01`).toString('base64'), host:'outlook.office365.com', port:993, tls:true, tlsOptions:{rejectUnauthorized:true}, connTimeout:30000, authTimeout:30000});
        let settled=false;
        const finish=(err,rows)=>{if(settled)return;settled=true;clearTimeout(timer);imap.end();err?reject(err):resolve(rows.sort((a,b)=>new Date(b.date)-new Date(a.date)));};
        const timer=setTimeout(()=>finish(new Error('IMAP read timeout')),60000);
        imap.once('error',err=>finish(err));
        imap.once('end',()=>{if(!settled)finish(new Error('IMAP connection ended before parsing completed'));});
        imap.once('ready',()=>imap.openBox(mailbox,true,(err,box)=>{
            if(err)return finish(err);
            const total=box.messages.total;
            if(!total)return finish(null,[]);
            const pending=[],rows=[];
            const f=imap.seq.fetch(`${limit?Math.max(1,total-limit+1):1}:${total}`,{bodies:''});
            f.on('message',msg=>{
                msg.once('error',err=>finish(err));
                msg.on('body',stream=>{
                    const task=Promise.resolve().then(()=>parse(stream)).then(mail=>{rows.push({send:mail.from?.text||'',subject:mail.subject||'',text:mail.text||'',html:typeof mail.html==='string'?mail.html:'',date:mail.date||null});});
                    // Attach rejection handling immediately; completion still awaits every parser.
                    task.catch(err=>finish(err));pending.push(task);
                });
            });
            f.once('error',err=>finish(err));
            f.once('end',()=>Promise.all(pending).then(()=>finish(null,rows),err=>finish(err)));
        }));
        imap.connect();
    });
}
module.exports={readMail};
