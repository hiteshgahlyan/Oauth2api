'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('public/mail.js', 'utf8');
const html = fs.readFileSync('public/mail.html', 'utf8');
const css = fs.readFileSync('public/layout.css', 'utf8');
function part(a, b) {
  const start = source.indexOf(a), end = source.indexOf(b, start + 1);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
function boot() {
  const elements = new Map();
  const $ = key => {
    if (!elements.has(key)) elements.set(key, {innerHTML:'', value:'', textContent:''});
    return elements.get(key);
  };
  const ctx = {Date, $, CONFIG:{DEFAULT_GROUP:'默认分组'}, state:{emailData:[], groups:['默认分组','p1'], searchKeyword:'', groupFilter:'all', selectedItems:[], currentPage:1, itemsPerPage:20},
    getEmailData:() => ctx.state.emailData, getGroups:() => ctx.state.groups,
    escapeHtml:v => String(v || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),
    renderPagination(){}, updateSelectAllState(){}, updateBatchButtons(){}};
  vm.createContext(ctx);
  vm.runInContext(part('  const normalizeItem', '  // 分组内判重') +
    part('  const getFilteredData', '  const selectedVisibleIndexes') +
    part('  const renderTable', '  const renderPagination') +
    part('  const healthLabel', '  let domainRows') +
    part('  function renderSidebar()', '  function page(') +
    ';globalThis.app={normalizeItem,getFilteredData,renderTable,renderSidebar}', ctx);
  return {ctx, $, ...ctx.app};
}
test('desktop table and mobile cards have seven cells, no status control, and preserve stored status', () => {
  const b = boot();
  b.ctx.state.emailData = [{email:'test@example.invalid',group:'p1',status:'异常',note:'test note'}];
  const before = JSON.stringify(b.ctx.state.emailData);
  b.renderTable();
  const row = b.$('#email-table tbody').innerHTML;
  assert.equal((row.match(/<td\b/g) || []).length, 7);
  assert.match(row, /cell-note/);
  assert.doesNotMatch(row, /row-status|cell-status|异常/);
  assert.equal(JSON.stringify(b.ctx.state.emailData), before);
  for (const status of ['未用','已用','异常']) assert.equal(b.normalizeItem({status}).status, status);
  const columns = html.match(/<colgroup id="email-table-columns">([\s\S]*?)<\/colgroup>/)[1];
  assert.equal((columns.match(/<col>/g) || []).length, 7);
  assert.doesNotMatch(html + source + css, /row-status|cell-status|export-mark-used|<th>标记<\/th>/);
  b.ctx.state.searchKeyword = '异常';
  assert.equal(b.getFilteredData().length, 0);
  b.renderTable();
  assert.match(b.$('#email-table tbody').innerHTML, /colspan="7"/);
  b.ctx.state.searchKeyword = 'test note';
  assert.equal(b.getFilteredData().length, 1);
  b.ctx.state.emailData = [];
  b.renderTable();
  assert.match(b.$('#email-table tbody').innerHTML, /colspan="7"/);
});
test('export no longer writes status and retains the existing six-column CSV format', async () => {
  const elements = new Map(Object.entries({'#export-scope':{value:'all'},'#export-format':{value:'csv'},'#export-delimiter':{value:'----'}}));
  const row = {email:'test@example.invalid', password:'test', clientId:'c',refreshToken:'t',group:'p1',note:'a,b',status:'已用'};
  let exported, closed = false;
  const ctx = {window:{vps:{validateSession:async()=>true}}, $:key=>{assert.ok(elements.has(key),key);return elements.get(key)},
    state:{selectedItems:[],groupFilter:'all'}, getEmailData:()=>[row],
    downloadTxt:lines=>{exported=lines},closeAllModals:()=>{closed=true}, showToast(){}};
  vm.createContext(ctx);
  vm.runInContext(part('  const exportRows', '  const exportData') + part('  const confirmExport', '  const deleteByIndexes') + ';globalThis.run=confirmExport', ctx);
  await ctx.run();
  assert.equal(closed, true);
  assert.equal(row.status, '已用');
  assert.deepEqual(Array.from(exported), ['邮箱,密码,ClientID,RefreshToken,分组,备注','"test@example.invalid","test","c","t","p1","a,b"']);
});
test('sidebar counts use dedicated pills and desktop styling leaves mobile navigation isolated', () => {
  const b = boot();
  b.ctx.state.emailData = [{group:'p1'},{group:'p1'}];
  b.ctx.state.groupFilter = 'p1';
  b.renderSidebar();
  assert.match(b.$('#side-groups').innerHTML, /data-group="p1" class="active"><span class="group-name">p1<\/span><span class="group-count">2<\/span>/);
  assert.match(b.$('#side-groups').innerHTML, /全部邮箱<\/span><span class="group-count">2<\/span>/);
  const desktop = css.slice(css.indexOf('/* Side menu cards;'));
  assert.match(desktop, /@media\(min-width:769px\)/);
  assert.match(desktop, /#main-nav button:hover,#side-groups button:hover/);
  assert.match(desktop, /\.sidebar \.side-label\{[^}]*border-top:/);
  assert.match(desktop, /\.group-count\{[^}]*margin-left:auto[^}]*border-radius:99px/);
  assert.doesNotMatch(css, /group note status/);
  assert.match(css, /group note note/);
});
