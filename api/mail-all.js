
async function get_access_token(refresh_token, client_id) {
    const response = await fetch('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
            'client_id': client_id,
            'grant_type': 'refresh_token',
            'refresh_token': refresh_token
        }).toString()
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error! status: ${response.status}, response: ${errorText}`);
    }

    const responseText = await response.text();

    try {
        const data = JSON.parse(responseText);
        return data.access_token;
    } catch (parseError) {
        throw new Error(`Failed to parse JSON: ${parseError.message}, response: ${responseText}`);
    }
}

async function graph_api(refresh_token, client_id) {
    const response = await fetch('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: new URLSearchParams({
            'client_id': client_id,
            'grant_type': 'refresh_token',
            'refresh_token': refresh_token,
            'scope': 'https://graph.microsoft.com/.default'
        }).toString()
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`HTTP error! status: ${response.status}, response: ${errorText}`);
    }

    const responseText = await response.text();

    try {
        const data = JSON.parse(responseText);

        if ((data.scope || '').indexOf('https://graph.microsoft.com/Mail.Read') != -1) {
            return {
                access_token: data.access_token,
                status: true
            }
        }

        return {
            access_token: data.access_token,
            status: false
        }
    } catch (parseError) {
        throw new Error(`Failed to parse JSON: ${parseError.message}, response: ${responseText}`);
    }
}

async function get_emails(access_token, mailbox, limit) {
    const rows=[];
    let url=`https://graph.microsoft.com/v1.0/me/mailFolders/${mailbox}/messages?$top=${limit || 1000}&$orderby=receivedDateTime desc`;
    while (url) {
        const response=await fetch(url,{headers:{Authorization:`Bearer ${access_token}`},signal:AbortSignal.timeout(30000)});
        if(!response.ok) throw new Error(`Graph mail request failed: ${response.status}`);
        const data=await response.json();
        rows.push(...data.value.map(item=>({send:item.from?.emailAddress?.address||'',subject:item.subject||'',text:item.body?.contentType==='text'?item.body.content:item.bodyPreview||'',html:item.body?.contentType==='html'?item.body.content:'',date:item.receivedDateTime||item.createdDateTime})));
        url=limit?null:data['@odata.nextLink'];
    }
    return limit?rows.slice(0,limit):rows;
}

module.exports = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({error:'Use POST'});

    const { password } = req.body || {};

    const expectedPassword = process.env.PASSWORD;

    if (!req.vpsAuthorized && password !== expectedPassword && expectedPassword) {
        return res.status(401).json({
            error: '密码验证失败'
        });
    }

    // 根据请求方法从 query 或 body 中获取参数
    let { refresh_token, client_id, email, mailbox, limit } = req.body || {};
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)) return res.status(400).json({error:'limit must be an integer from 1 to 1000'});

    // 检查是否缺少必要的参数
    if (!refresh_token || !client_id || !email || !mailbox) {
        return res.status(400).json({ error: 'Missing required parameters: refresh_token, client_id, email, or mailbox' });
    }

    // mailbox 白名单校验:防止 attacker 通过任意 IMAP 文件夹名越权访问
    const ALLOWED_MAILBOXES = ['INBOX', 'Junk'];
    if (!ALLOWED_MAILBOXES.includes(mailbox)) {
        return res.status(400).json({ error: 'Invalid mailbox. Allowed: INBOX, Junk' });
    }

    try {

        console.log("判断是否graph_api");
        const graph_api_result = await graph_api(refresh_token, client_id)

        if (graph_api_result.status) {

            console.log("是graph_api");

            if (mailbox != "INBOX" && mailbox != "Junk") {
                mailbox = "inbox";
            }

            if (mailbox == 'INBOX') {
                mailbox = 'inbox';
            }

            if (mailbox == 'Junk') {
                mailbox = 'junkemail';
            }

            const result = await get_emails(graph_api_result.access_token, mailbox, limit);

            res.status(200).json(result);

            return
        }

        const access_token = await get_access_token(refresh_token, client_id);
        const rows=await require('../lib/imap-read').readMail({email,accessToken:access_token,mailbox,limit});
        return res.status(200).json(rows);

    } catch (error) {
        console.error('Error:', error);
        res.status(500).json({ error: error.message });
    }
};
