'use strict';
require('dotenv').config();
const readline=require('node:readline');
const {hash}=require('../lib/vps-auth');
const {db}=require('../store-db');
async function main() {
    const account=db.prepare('SELECT username FROM admin_account WHERE id=1').get();
    if(!account) throw new Error('尚未注册账号');
    if(!process.stdin.isTTY) throw new Error('请在交互终端执行');
    console.log(`重置账号：${account.username}`);
    const rl=readline.createInterface({input:process.stdin,output:process.stdout,terminal:true});
    let muted=false;
    rl._writeToOutput=function(value) { if(!muted) process.stdout.write(value); };
    const ask=label=>new Promise(resolve=>{process.stdout.write(label);muted=true;rl.question('',answer=>{muted=false;process.stdout.write('\n');resolve(answer);});});
    try { const password=await ask('新密码：'), confirm=await ask('确认新密码：'); if(password!==confirm) throw new Error('密码不一致'); const h=await hash(password);
        db.transaction(()=>{db.prepare('UPDATE admin_account SET password_hash=?,credential_version=credential_version+1,updated_at=? WHERE id=1').run(h,Date.now());db.prepare('DELETE FROM sessions').run();}).immediate(); console.log('密码已重置，全部会话已撤销');
    } finally {rl.close();db.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
