const active = new Set();

async function refresh(item, store) {
    const key = JSON.stringify([item.clientId, item.refreshToken]);
    const account = typeof item.email === 'string' && item.email.trim().toLowerCase();
    if (active.has(key) || (account && active.has(account))) {
        return { status: 409, error: '正在刷新，请稍后重试' };
    }
    active.add(key);
    if (account) active.add(account);
    try {
        let refreshToken = item.refreshToken;
        let status = 200;
        let error = null;
        try {
            const response = await fetch('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                signal: AbortSignal.timeout(30000),
                body: new URLSearchParams({
                    client_id: item.clientId,
                    grant_type: 'refresh_token',
                    refresh_token: item.refreshToken
                }).toString()
            });
            if (!response.ok) {
                status = response.status;
                error = `微软刷新失败 (HTTP ${status})`;
            } else {
                const data = await response.json();
                refreshToken = data.refresh_token || refreshToken;
            }
        } catch {
            status = 502;
            error = '刷新请求超时或响应异常';
        }
        const result = {
            refreshToken, lastRefreshAt: new Date().toISOString(),
            refreshStatus: error ? 'failed' : 'success', refreshError: error
        };
        if (store && store.recordRefresh(item, result) !== 1) return {status:409,error:'邮箱凭据已变更，刷新结果未保存'};
        return { ...result, status, error };
    } finally {
        active.delete(key);
        if (account) active.delete(account);
    }
}

function createSweep(store, days, delay = 1000) {
    let running = false;
    return async () => {
        if (running) return;
        running = true;
        try {
            const cutoff = Date.now() - days * 86400000;
            const due = item => item.clientId.trim() && item.refreshToken.trim()
                && !(Date.parse(item.lastRefreshAt) > cutoff);
            const queue = store.getState().emails.filter(due);
            for (const item of queue) {
                try {
                    const current = store.getEmail(item.id);
                    if (current && due(current)) await refresh(current, store);
                } catch {
                    console.error('刷新写入或读取失败，邮箱 ID', item.id);
                }
                if (delay) await new Promise(resolve => setTimeout(resolve, delay));
            }
        } finally {
            running = false;
        }
    };
}

function start() {
    if (process.env.VERCEL || /^(false|0|off|no)$/i.test(process.env.AUTO_REFRESH_ENABLED || '')) return;
    const days = Number(process.env.AUTO_REFRESH_INTERVAL_DAYS);
    const sweep = createSweep(require('./store-db'), Number.isFinite(days) && days > 0 ? days : 7);
    const run = () => sweep().catch(() => console.error('自动刷新扫描失败'));
    run();
    setInterval(run, 3600000).unref();
}

module.exports = { refresh, createSweep, start };
