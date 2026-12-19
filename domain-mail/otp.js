'use strict';
const strong = ['验证码','驗證碼','校验码','校驗碼','动态码','動態碼','登录码','登入碼','安全码','安全碼','一次性密码','一次性密碼','短信码','确认码','確認碼','verification code','security code','authentication code','confirmation code','login code','sign-in code','sign in code','one-time password','one time password','one-time code','one time code','passcode','OTP','2FA code','安全代码','安全代碼','验证代码','驗證代碼','登录代码','动态密码','launch code','sign-in attempt'];
const weak = ['验证','驗證','校验','認證','认证','登录','登入','verify','verification','authenticate','authentication','code'];
const keywordLookback = 40 + Math.max(...strong.concat(weak).map(word => word.length));
function htmlText(value) {
    const pieces = [];
    // Each token stops at the next '<' or '>'; no candidate rescans a suffix.
    const tags = /<!--|<[^<>]*>/g;
    const hidden = [], rawClosing = { script: /<\/script\s*>/gi, style: /<\/style\s*>/gi };
    let cursor = 0, match;
    while (cursor < value.length) {
        const raw = rawClosing[hidden[hidden.length - 1]];
        if (raw) {
            // Raw text recognizes only its own closing tag, including inside strings.
            raw.lastIndex = cursor;
            if (!raw.exec(value)) break;
            hidden.pop();
            cursor = tags.lastIndex = raw.lastIndex;
            continue;
        }
        if (!(match = tags.exec(value))) break;
        const tag = match[0];
        if (!hidden.length) pieces.push(value.slice(cursor, match.index));
        if (tag === '<!--') {
            const end = value.indexOf('-->', tags.lastIndex);
            if (!hidden.length) pieces.push(' ');
            if (end < 0) return decodeEntities(pieces.join(''));
            tags.lastIndex = end + 3;
        } else {
            const opening = /^<(script|style|head)\b/i.exec(tag);
            if (opening) {
                const name = opening[1].toLowerCase();
                if (!hidden.length) pieces.push(' ');
                // Repeated head openings do not create nested HTML head elements.
                if (name !== 'head' || !hidden.length) hidden.push(name);
            } else if (/^<\/head\s*>$/i.test(tag)) hidden.pop();
            else if (!hidden.length && /^<\/?(?:br|p|div|tr|li|section|table|h[1-6])\b/i.test(tag)) pieces.push('\n');
        }
        cursor = tags.lastIndex;
    }
    if (!hidden.length) pieces.push(value.slice(cursor));
    return decodeEntities(pieces.join(''));
}
function decodeEntities(value) {
    return value
        .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (all, entity) => {
            const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
            if (entity[0] !== '#') return named[entity.toLowerCase()] || ' ';
            const n = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
            return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
        });
}
function clean(value, max) {
    return value.slice(0, max).normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').split(/-----Original Message-----|原始邮件|原始郵件/i)[0]
        .split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n').replace(/[^\S\r\n]+/g, ' ').slice(0, max)
        .replace(/(?:https?:\/\/|www\.|cid:)[^\s<>]+|[\w.+-]{1,64}@[\w.-]{1,253}/gi, value => ' '.repeat(value.length));
}
function extractOtp({ subject = '', text = '', html = '' } = {}) {
    const results = [];
    for (const [rank, source, raw] of [[0,'subject',subject],[1,'text',text],[2,'html',html]]) {
        const limit = rank === 0 ? 1000 : 100000;
        const value = clean(rank === 2 ? htmlText(raw.slice(0, limit)) : raw, limit);
        const keywords = [];
        for (const [words, strength] of [[strong,true],[weak,false]]) for (const word of words) {
            const re = new RegExp((/^[a-z0-9]/i.test(word) ? '\\b' : '') + word + (/^[a-z0-9]/i.test(word) ? '\\b' : ''), 'gi');
            for (const match of value.matchAll(re)) keywords.push({ start: match.index, end: match.index + match[0].length, word: match[0], strength });
        }
        keywords.sort((a,b) => a.start-b.start);
        let nearby = 0;
        for (const match of value.matchAll(/(?<![A-Za-z0-9])([0-9]{4,8})(?![A-Za-z0-9])/g)) {
            const code = match[1], start = match.index, end = start + code.length;
            if (code.length === 4 && +code >= 1900 && +code <= 2099) continue;
            const before = value.slice(Math.max(0,start-60),start), after = value.slice(end,end+30);
            if (/(?:订单号|订单编号|流水号|交易号|用户\s*ID|客户编号|账户尾号|order|invoice|tracking|reference|card ending|电话|電話|phone|tel)\s*[:：#-]?\s*$/i.test(before)) continue;
            if (/[¥￥$€£]\s*$|(?:USD|CNY|RMB|EUR)\s*$/i.test(before) || /^(?:\.\d|,\d{3}(?!\d)|\s*(?:元|美元|USD\b|CNY\b|RMB\b|EUR\b))/i.test(after)) continue;
            if (/\d[ /().+-]\s*$/.test(before) || /^\s*[\/()+-]\d/.test(after) || /^[.,]\d{3}(?!\d)/.test(after) || /^\.\d/.test(after) || /^\s*[年月日]/.test(after)) continue;
            let best = null;
            // Keywords are short and ordered; only inspect the local window.
            while (nearby < keywords.length && keywords[nearby].start < start-keywordLookback) nearby++;
            for (let i=nearby; i<keywords.length && keywords[i].start<=end+40; i++) {
                const key = keywords[i];
                const distance = key.end <= start ? start-key.end : end <= key.start ? key.start-end : 0;
                if (distance > (key.strength ? 40 : 16)) continue;
                const between = key.end <= start ? value.slice(key.end,start) : value.slice(end,key.start);
                if (/[。？！!?]|\.(?!\d)|\n\s*\n/.test(between)) continue;
                const score = (key.strength ? 80 : 45) + (distance<=8?25:distance<=16?15:5) + (rank===0?15:rank===1?10:0) + (code.length===6?10:5) + (key.end<=start?5:0);
                const item = { code, source, keyword: key.word, context: value.slice(Math.max(0,start-40),end+40), score, distance, rank };
                if (!best || score>best.score || (score===best.score && distance<best.distance)) best=item;
            }
            if (best && best.score>=80) results.push(best);
        }
    }
    results.sort((a,b)=>b.score-a.score || a.distance-b.distance || a.rank-b.rank);
    const best=results[0];
    if (!best || results.some(item=>item.code!==best.code && item.score===best.score && item.distance===best.distance && item.rank===best.rank)) return null;
    const {distance,rank,...output}=best;
    return output;
}
module.exports = { extractOtp };
