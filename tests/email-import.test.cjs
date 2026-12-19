const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('public/mail.js', 'utf8');
function harness(fetch) {
  const storage = new Map();
  const context = { fetch, console, localStorage: { setItem: (k, v) => storage.set(k, v) } };
  const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b));
  vm.createContext(context);
  vm.runInContext(`
    const CONFIG = { DEFAULT_GROUP: '默认分组', STORAGE_KEY: 'emailData', GROUP_KEY: 'emailGroups', STORE_EMAILS_API: '/api/store-emails' };
    const state = {storeMode: 'browser', emailData: [], groups: ['默认分组']};
    let toast;
    const showToast = message => { toast = message };
    const renderTable = () => {};
    const refreshGroupControls = () => {};
    const getEmailData = () => state.emailData;
    ${section('  let storeWriteQueue', '  const getPassword')}
    ${section('  const normalizeItem', '  const loadStoreState')}
    ${section('  const parseCsv', '  const importFromFile')}
    globalThis.app = {state, appendImportedItems, parseImportText, saveEmailsToStore, setEmailData, getToast: () => toast};
  `, context);
  return { ...context.app, storage };
}
test('browser import replaces complete record, keeps position/groups and counts unique emails', async () => {
  const app = harness();
  app.state.groups.push('old');
  app.state.emailData = [
    {email:'A@example.com', password:'old', group:'old', refreshToken:'old', lastRefreshAt:'2026-01-01'},
    {email:'b@example.com', password:'b'}, {email:' a@example.com ', password:'duplicate'}
  ];
  await app.appendImportedItems(app.parseImportText('a@example.com----p1----client----token----discarded----note\n A@example.com ----p2\nc@example.com----p3\nc@example.com----p4\na@example.com----', '----', 'new'));
  assert.equal(app.state.emailData.length, 3);
  const a = app.state.emailData[0];
  assert.equal(a.password, 'p2');
  for (const field of ['clientId', 'refreshToken', 'note']) assert.equal(a[field], '');
  for (const field of ['lastRefreshAt', 'refreshStatus', 'refreshError']) assert.equal(a[field], null);
  assert.ok(app.state.groups.includes('old'));
  assert.ok(!app.state.groups.includes('discarded'));
  assert.equal(app.getToast(), '读到 5 行，有效 4 条，文件内重复邮箱 2 条（保留最后一条），无效跳过 1 条（密码和 Token 都空 1）。新增 1 条，覆盖已有 1 条，库里共 3 条');
  assert.equal(JSON.parse(app.storage.get('emailData'))[2].password, 'p4');
  await app.appendImportedItems([{email:'a@example.com', password:'p5'}]);
  assert.match(app.getToast(), /新增 0 条，覆盖已有 1 条，库里共 3 条/);
  await app.appendImportedItems([]);
  assert.match(app.getToast(), /没有有效记录/);
});
test('format regression: CSV, swapped four fields, notes and original groups', () => {
  const app = harness();
  for (const [text, delimiter, expected] of [
    ['a@example.com----pw----client----token', '----', ['client','token','','chosen']],
    ['a@example.com----pw----token.with.dot----client', '----', ['client','token.with.dot','','chosen']],
    ['a@example.com----pw----client----token----note', '----', ['client','token','note','chosen']],
    ['a@example.com----pw----client----token----original----note', '----', ['client','token','note','original']],
    ['邮箱,密码,ClientID,RT,分组,备注\na@example.com,pw,client,token,original,"note,quoted"', ',', ['client','token','note,quoted','original']]
  ]) {
    const [row] = app.parseImportText(text, delimiter, 'chosen');
    assert.deepEqual([row.clientId,row.refreshToken,row.note,row.group], expected);
  }
});
test('server PUT finishes before POST; import only sends six fields and failure preserves state', async () => {
  let release;
  const calls = [];
  const app = harness(async (url, options) => {
    calls.push(options);
    if (options.method === 'PUT') await new Promise(resolve => { release = resolve; });
    return {ok:true, json:async () => ({emails:[{email:'a@example.com',password:'saved'}],groups:['默认分组'],addedCount:0,overwrittenCount:1})};
  });
  app.state.storeMode = 'server';
  const put = app.setEmailData([{email:'a@example.com',password:'old'}]);
  const post = app.appendImportedItems([{email:'a@example.com',password:'new',id:99,lastRefreshAt:'ignored'}]);
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  release();
  await Promise.all([put, post]);
  assert.deepEqual(calls.map(c => c.method), ['PUT','POST']);
  assert.deepEqual(Object.keys(JSON.parse(calls[1].body).importedEmails[0]).sort(), ['clientId','email','group','note','password','refreshToken']);
  assert.equal(app.state.emailData[0].password, 'saved');
  assert.equal(calls.length, 2);
  const failed = harness(async () => ({ok:false,status:500}));
  failed.state.storeMode = 'server';
  const original = failed.state.emailData;
  await failed.appendImportedItems([{email:'a@example.com', password:'pw'}]);
  assert.equal(failed.state.emailData, original);
  assert.equal(failed.getToast(), '导入失败，请重试');
});

test('server POST finishes before queued PUT takes its snapshot, preserving imported accounts', async () => {
  let release;
  const calls = [];
  let persisted = [{email:'a@example.com', password:'old'}];
  const app = harness(async (url, options) => {
    calls.push(options);
    if (options.method === 'POST') {
      await new Promise(resolve => { release = resolve; });
      persisted = [{email:'a@example.com', password:'new'}, {email:'b@example.com', password:'added'}];
    } else {
      persisted = JSON.parse(options.body).emails;
    }
    return {ok:true, json:async () => ({emails:persisted, groups:['默认分组'], addedCount:1, overwrittenCount:1})};
  });
  app.state.storeMode = 'server';
  app.state.emailData = persisted;
  const post = app.appendImportedItems([{email:'a@example.com', password:'new'}, {email:'b@example.com', password:'added'}]);
  await new Promise(setImmediate);
  const put = app.setEmailData(app.state.emailData);
  await new Promise(setImmediate);
  assert.deepEqual(calls.map(c => c.method), ['POST']);
  release();
  await Promise.all([post, put]);
  assert.deepEqual(calls.map(c => c.method), ['POST', 'PUT']);
  assert.deepEqual(persisted.map(x => [x.email, x.password]), [['a@example.com', 'new'], ['b@example.com', 'added']]);
  assert.equal(app.state.emailData.length, 2);
  assert.equal(app.state.emailData[0].password, 'new');
});
test('849 unique accounts survive mixed delimiters and empty passwords with tokens', async () => {
  const app = harness(); const rt = 'M.C' + 'x'.repeat(800);
  const lines = Array.from({length:849}, (_,i) => i%3===0 ? `u${i}@o.com----p${i}----cid----${rt}${i}` : i%3===1 ? `u${i}@o.com\t\tcid\t${rt}${i}` : `u${i}@o.com|p${i}|cid|${rt}${i}`);
  const items = app.parseImportText(lines.join('\r\n'), '----', '默认分组');
  assert.equal(items.length, 849); assert.equal(items.report.rows, 849);
  await app.appendImportedItems(items);
  assert.equal(app.state.emailData.length, 849);
  assert.equal(JSON.parse(app.storage.get('emailData')).length, 849);
});
