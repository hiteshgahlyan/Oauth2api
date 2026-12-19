const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let available = true;
try { require.resolve('better-sqlite3'); } catch { available = false; }
test('real store import isolates other accounts and ordinary saves protect rotated RT', {skip: !available}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'email-import-'));
  const old = {DATA_DIR:process.env.DATA_DIR,DB_PATH:process.env.DB_PATH};
  process.env.DATA_DIR = dir;
  process.env.DB_PATH = path.join(dir, 'mail.db');
  try {
    const store = require('../store-db');
    store.importEmails([{email:'a@example.com',password:'p1',clientId:'c1',refreshToken:'t1',group:'A'}, {email:'b@example.com',password:'p2',clientId:'c2',refreshToken:'t2'}]);
    const snapshot = store.getState().emails;
    store.recordRefresh(snapshot[1], {refreshToken:'rotated',lastRefreshAt:'2026-12-01',refreshStatus:'success',refreshError:null});
    store.replaceEmails(snapshot.map(x => ({...x,email:x.email.toUpperCase(),id:999})));
    const before = store.getState().emails.find(x => x.email.toLowerCase()==='b@example.com');
    assert.equal(before.refreshToken, 'rotated');
    const result = store.importEmails([{email:'a@example.com',password:'new',group:'discarded'}, {email:' A@example.com ',password:'last'}]);
    assert.equal(result.addedCount, 0);
    assert.equal(result.overwrittenCount, 1);
    assert.deepEqual(result.emails.find(x => x.id===before.id), before);
    const a = result.emails.find(x => x.email.toLowerCase()==='a@example.com');
    assert.equal(a.password, 'last');
    assert.equal(a.refreshToken, '');
    assert.equal(a.lastRefreshAt, null);
    assert.ok(result.groups.includes('A'));
    assert.ok(!result.groups.includes('discarded'));
  } finally {
    for (const [key,value] of Object.entries(old)) { if(value===undefined) delete process.env[key]; else process.env[key]=value; }
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
