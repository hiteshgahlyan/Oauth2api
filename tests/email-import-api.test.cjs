const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function harness(currentRevision = 7) {
  const calls = [];
  const store = {
    checkRevision(expected) {
      calls.push(['checkRevision', expected]);
      if (!Number.isSafeInteger(expected) || expected !== currentRevision)
        throw Object.assign(new Error('数据已在其他页面修改，请刷新后重试'), {status: 409});
    },
    replaceEmails(emails, revision) { calls.push(['replace', emails, revision]); return {emails, revision: revision + 1}; },
    validateImportedEmails(emails) { calls.push(['validate', emails]); return emails; },
    importEmails(emails) { calls.push(['import', emails]); return {emails}; }
  };
  const context = {module: {exports: {}}, process: {env: {}}, require(name) {
    assert.equal(name, '../store-db');
    calls.push(['load']);
    return store;
  }};
  vm.runInNewContext(fs.readFileSync('api/store-emails.js', 'utf8'), context);
  return {handler: context.module.exports, calls};
}
const response = () => ({status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; }});

for (const [method, field] of [['PUT', 'emails'], ['POST', 'importedEmails']]) {
  test(`${method} rejects missing or non-array ${field} before accessing storage`, async () => {
    const {handler, calls} = harness();
    for (const body of [undefined, null, {}, {[field]:null}, {[field]:{}}, {[field]:''}, {[field]:0}, {[field]:false}]) {
      const res = response();
      await handler({method, body}, res);
      assert.equal(res.code, 400);
      assert.equal(res.body.error, `${field} must be an array`);
    }
    assert.deepEqual(calls, []);
  });

  test(`${method} accepts an explicit empty ${field} array`, async () => {
    const {handler, calls} = harness();
    const emails = [];
    const res = response();
    await handler({method, body: method === 'PUT' ? {emails, revision: 7} : {importedEmails: emails}}, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.emails, emails);
    assert.deepEqual(calls, method === 'PUT'
      ? [['load'], ['checkRevision', 7], ['replace', emails, 7]]
      : [['load'], ['validate', emails], ['import', emails]]);
  });
}

test('stale tab PUT is rejected with 409 and never reaches replace', async () => {
  for (const revision of [6, 8, undefined, null, '7', 7.5]) {
    const {handler, calls} = harness(7);
    await assert.rejects(
      () => handler({method: 'PUT', body: {emails: [], revision}}, response()),
      error => error.status === 409);
    assert.ok(!calls.some(([name]) => name === 'replace'), `revision ${revision} must not write`);
  }
});

test('backup validation rejects bad data before any restore write', () => {
  const {validateBackup, validateWorker} = require('../public/mail-validation');
  const good = () => ({version: 1, groups: ['默认分组'], settings: {}, worker: null,
    emails: [{email: 'a@example.com', password: 'x', clientId: '', refreshToken: '', group: '默认分组', note: '', status: '未用'}]});
  assert.equal(validateBackup(good()).emails.length, 1);
  const bad = [
    d => { d.emails[0].email = '  '; },
    d => { d.emails.push({...d.emails[0], email: 'A@example.com'}); },
    d => { d.emails[0].status = '随便'; },
    d => { d.emails[0].group = '不存在'; },
    d => { d.settings = {unknownKey: '1'}; },
    d => { d.settings = {mailLimit: '999'}; },
    d => { d.worker = {origin: 'https://w.example.com'}; },
    d => { d.worker = {token: 'only-token'}; },
    d => { d.version = 2; }
  ];
  for (const mutate of bad) { const d = good(); mutate(d); assert.throws(() => validateBackup(d), e => e.status === 400); }
  // Partial worker pairs never fall back to a local token; missing pair clears both.
  assert.deepEqual(validateBackup(good()).worker, {origin: '', token: ''});
  assert.throws(() => validateWorker({origin: 'http://w.example.com', token: 't'}));
});

test('MoeMail dedupe includes recipient and emailId', async () => {
  process.env.DOMAIN_MAIL_DOMAINS = 'example.com';
  const records = [];
  const {createIngestService} = require('../domain-mail/ingest');
  const service = createIngestService({repository: {insertMessage(r) { records.push(r); return {ok: true, id: records.length}; }}});
  const base = {messageId: 'same-id', emailId: 'e1', subject: 's', content: 'c', fromAddress: 'f@example.com'};
  await service.ingestMoeWebhook({...base, toAddress: 'one@example.com'});
  await service.ingestMoeWebhook({...base, toAddress: 'two@example.com'});
  await service.ingestMoeWebhook({...base, toAddress: 'one@example.com'});
  assert.notEqual(records[0].dedupe_key, records[1].dedupe_key);
  assert.equal(records[0].dedupe_key, records[2].dedupe_key);
});

test('multipart child without headers is legal; top level still needs headers', () => {
  const {splitRaw} = require('../domain-mail/dedupe');
  assert.deepEqual(splitRaw(Buffer.from('\r\nbody'), true).fields, {});
  assert.throws(() => splitRaw(Buffer.from('\r\nbody')), e => e.status === 422);
});

test('domain query rejects unknown or irrelevant parameters', async () => {
  const {query} = require('../domain-mail/query');
  const allowed = new Set(['example.com']);
  await assert.rejects(() => query({action: 'get', id: 1, limit: 5}, {}, allowed), e => e.status === 400);
  await assert.rejects(() => query({action: 'domains', domain: 'example.com'}, {}, allowed), e => e.status === 400);
  await assert.rejects(() => query({action: 'addresses', domain: 'example.com', from: 1}, {}, allowed), e => e.status === 400);
});

test('credential APIs refuse GET so tokens cannot enter URLs', async () => {
  for (const file of ['refresh-token', 'mail-all', 'mail-new']) {
    const handler = require(`../api/${file}.js`);
    const res = response(); res.setHeader = () => {};
    await handler({method: 'GET', query: {}, body: {}}, res);
    assert.equal(res.code, 405, file);
  }
  // send/process load nodemailer/node-imap at module scope, unavailable here; check the guard statically.
  for (const file of ['send-mail', 'process-inbox', 'process-junk'])
    assert.match(fs.readFileSync(`api/${file}.js`, 'utf8'), /req\.method !== 'POST'.*405/s, file);
});
