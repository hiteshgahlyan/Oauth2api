'use strict';
const {extractOtp} = require('../domain-mail/otp');
// 未指定 limit（查看全部）时的上限：正文全量回传，Vercel 响应有大小限制，
// 无上限分页既慢又容易被平台截断。前端默认传 50。
const ALL_CAP = 200;

class MailError extends Error {
    constructor(code, message, status=502) { super(message); this.code=code; this.status=status; }
}

// 微软 token 错误分类：invalid_grant = RT 真失效；scope/consent 类 = 这个 RT 没 Graph 权限，
// 应该回落 IMAP，而不是整条链路 500。原始响应不回传前端（可能带账号信息），只留 AADSTS 码。
function classifyTokenError(status, text) {
    let data={}; try { data=JSON.parse(text); } catch {}
    const aad = (String(data.error_description||text).match(/AADSTS\d+/)||[])[0] || '';
    const suffix = aad ? `（${aad}）` : '';
    if (data.error === 'invalid_grant') return new MailError('token_invalid', `Refresh Token 已失效或被撤销${suffix}，请重新取 RT 后再试`, 401);
    if (/invalid_scope|consent|interaction_required/.test(data.error||'') || /AADSTS(65001|70011|50001|50194)/.test(aad))
        return new MailError('scope_missing', `该 RT 没有 Graph 邮件权限${suffix}`);
    if (data.error === 'invalid_client') return new MailError('client_invalid', `Client ID 不对或与 RT 不匹配${suffix}`, 401);
    return new MailError('token_failed', `微软换 token 失败：HTTP ${status}${suffix}`);
}

async function tokenRequest(refresh_token, client_id, scope) {
    let response;
    try {
        response = await fetch('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
            method: 'POST',
            headers: {'Content-Type': 'application/x-www-form-urlencoded'},
            body: new URLSearchParams({client_id, grant_type:'refresh_token', refresh_token, ...(scope?{scope}:{})}).toString(),
            signal: AbortSignal.timeout(20000),
        });
    } catch (e) { throw new MailError('network', '连不上微软登录服务，请稍后重试'); }
    const text = await response.text();
    if (!response.ok) throw classifyTokenError(response.status, text);
    try { return JSON.parse(text); } catch { throw new MailError('token_failed', '微软 token 响应无法解析'); }
}

async function get_emails(access_token, mailbox, limit) {
    const rows=[];
    const want = limit || ALL_CAP;
    let url=`https://graph.microsoft.com/v1.0/me/mailFolders/${mailbox}/messages?$top=${Math.min(want,100)}&$orderby=receivedDateTime desc&$select=from,subject,body,bodyPreview,receivedDateTime,createdDateTime`;
    while (url && rows.length < want) {
        let response;
        try { response=await fetch(url,{headers:{Authorization:`Bearer ${access_token}`},signal:AbortSignal.timeout(30000)}); }
        catch { throw new MailError('network','连不上微软 Graph 邮件服务，请稍后重试'); }
        if(!response.ok) throw new MailError(response.status===401||response.status===403?'scope_missing':'graph_failed', `Graph 取信失败：HTTP ${response.status}`);
        const data=await response.json();
        rows.push(...(data.value||[]).map(item=>({send:item.from?.emailAddress?.address||'',subject:item.subject||'',text:item.body?.contentType==='text'?item.body.content:item.bodyPreview||'',html:item.body?.contentType==='html'?item.body.content:'',date:item.receivedDateTime||item.createdDateTime})));
        url=data['@odata.nextLink'] || null;
    }
    return rows.slice(0,want);
}

const withCode = rows => rows.map(row => ({...row, code: extractOtp({subject:row.subject||'', text:row.text||'', html:row.html||''})?.code || ''}));

module.exports = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({error:'Use POST', code:'method'});
    const { password } = req.body || {};
    const expectedPassword = process.env.PASSWORD;
    // PASSWORD 未设置时不设防（线上现状）；设了就必须对上。前端凭 401+code 提示去填接口密码。
    if (!req.vpsAuthorized && expectedPassword && password !== expectedPassword) {
        return res.status(401).json({error:'接口密码不对：服务端设了 PASSWORD，请在设置页「接口密码」里填同一个值', code:'password'});
    }
    let { refresh_token, client_id, email, mailbox, limit } = req.body || {};
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)) return res.status(400).json({error:'limit must be an integer from 1 to 1000', code:'params'});
    if (!refresh_token || !client_id || !email || !mailbox) {
        return res.status(400).json({ error: '缺少 refresh_token / client_id / email / mailbox', code:'params' });
    }
    if (!['INBOX','Junk'].includes(mailbox)) return res.status(400).json({ error: 'Invalid mailbox. Allowed: INBOX, Junk', code:'params' });
    try {
        // 先试 Graph；RT 没 Graph 权限/Graph 取信被拒时回落 IMAP（发信能通说明基础 RT 往往是好的）。
        // RT 真失效、Client ID 不对则直接报，回落也没用。
        let graphError=null;
        try {
            const data = await tokenRequest(refresh_token, client_id, 'https://graph.microsoft.com/.default');
            if ((data.scope||'').includes('https://graph.microsoft.com/Mail.Read')) {
                const rows = await get_emails(data.access_token, mailbox==='Junk'?'junkemail':'inbox', limit);
                return res.status(200).json(withCode(rows));
            }
            graphError = new MailError('scope_missing','该 RT 没有 Graph 邮件权限');
        } catch (e) {
            if (['token_invalid','client_invalid'].includes(e.code)) throw e;
            graphError = e;
        }
        try {
            const data = await tokenRequest(refresh_token, client_id);
            const rows = await require('../lib/imap-read').readMail({email, accessToken:data.access_token, mailbox, limit: limit || ALL_CAP});
            return res.status(200).json(withCode(rows));
        } catch (e) {
            if (e instanceof MailError) throw e;
            const msg=String(e.message||e);
            if (/AUTHENTICATE|LOGIN|auth/i.test(msg)) throw new MailError('imap_auth', `IMAP 登录被拒（Graph 也不行：${graphError?.message||'无权限'}）。多半是 RT 权限不足或账号要验证，请重新取 RT`, 401);
            if (/timeout/i.test(msg)) throw new MailError('timeout','IMAP 取信超时，邮件多时先调小获取数量再试', 504);
            throw new MailError('imap_failed', `IMAP 取信失败：${msg.slice(0,160)}`);
        }
    } catch (error) {
        console.error('mail-all:', error.code||'', error.message);
        return res.status(error.status||500).json({error:error.message, code:error.code||'unknown'});
    }
};
module.exports._test = {classifyTokenError, withCode, ALL_CAP};
