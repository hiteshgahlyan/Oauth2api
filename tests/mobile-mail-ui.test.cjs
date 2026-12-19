'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const css = fs.readFileSync('public/layout.css', 'utf8');
const baseCss = fs.readFileSync('public/mail.css', 'utf8');
const html = fs.readFileSync('public/mail.html', 'utf8');
const source = fs.readFileSync('public/mail.js', 'utf8');
const mobile = css.slice(css.indexOf('/* ===== 手机布局 v2'), css.indexOf('/* Mail drawer:'));
function part(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + 1);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
function rule(text, selector) {
  const start = text.indexOf(selector + '{');
  assert.ok(start >= 0, selector);
  return text.slice(start + selector.length + 1, text.indexOf('}', start));
}

test('toast resets both mobile positioning conflicts and bounds desktop text width', () => {
  const toast = rule(css, '  #toast');
  for (const declaration of ['top:auto', 'transform:none', 'width:fit-content', 'max-width:calc(100vw - 24px)', 'margin-inline:auto']) {
    assert.ok(toast.includes(declaration), declaration);
  }
  assert.match(toast, /bottom:calc\(84px \+ env\(safe-area-inset-bottom\)\)/);
  const desktop = baseCss.match(/\.toast\s*\{([^}]+)\}/)[1];
  assert.match(desktop, /max-width:\s*min\(560px, calc\(100vw - 32px\)\)/);
  assert.match(desktop, /overflow-wrap:\s*anywhere/);
  assert.match(desktop, /white-space:\s*normal/);
  assert.doesNotMatch(baseCss, /\.toast\s*\{[^}]*width:\s*calc\(100vw - 32px\)/);
});

test('toast shows the full summary, expires, closes on click and replaces previous timers', () => {
  const toast = {style:{}}, timers = new Map();
  let id = 0;
  const ctx = {$:selector => { assert.equal(selector, '#toast'); return toast; },
    setTimeout(fn, ms) { timers.set(++id, {fn, ms}); return id; },
    clearTimeout(key) { timers.delete(key); }};
  vm.createContext(ctx);
  vm.runInContext(part('  const showToast =', '  const isAccessGranted') + ';globalThis.show=showToast', ctx);
  ctx.show('导入完成');
  assert.equal(toast.style.display, 'block');
  assert.equal(timers.size, 1);
  const summary = '读到 100 行，有效 100 条，文件内同组重复 20 条。新增 80 条，库里共 80 条。'.repeat(4);
  ctx.show(summary);
  assert.equal(toast.textContent, summary);
  assert.equal(timers.size, 1);
  assert.equal(timers.has(1), false);
  assert.equal([...timers.values()][0].ms, 9000);
  toast.onclick();
  assert.equal(toast.style.display, 'none');
  assert.equal(timers.size, 0);
  ctx.show('再次提示');
  assert.equal(toast.style.display, 'block');
  [...timers.values()][0].fn();
  assert.equal(toast.style.display, 'none');
});

test('mobile checkbox has one label and shares an explicit grid row with group and count', () => {
  assert.match(html, /<label[^>]*id="mobile-select-all-slot"[^>]*for="select-all"[^>]*><span>全选<\/span><\/label>/);
  assert.equal((html.match(/id="select-all"/g) || []).length, 1);
  assert.match(css, /\.mobile-page-head,\.mobile-select-all,[^{]+\{display:none\}/);
  for (const selector of ['  .mobile-select-all', '  .topbar-controls .inline-field', '  .record-count']) {
    assert.match(rule(mobile, selector), /grid-row:3/);
  }
  assert.match(rule(mobile, '  .mobile-select-all'), /min-height:44px/);
  assert.match(rule(mobile, '  .mobile-select-all'), /grid-column:1;/);
  assert.match(rule(mobile, '  .topbar-controls .inline-field'), /grid-column:2\/4/);
  assert.match(rule(mobile, '  .record-count'), /grid-column:4/);
});

test('breakpoint changes move the original checkbox and restore its desktop placeholder', () => {
  class Node {
    constructor() { this.children = []; }
    append(node) {
      if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
      this.children.push(node); node.parent = this;
    }
    before(node) { this.parent.append(node); const list = this.parent.children; list.splice(list.indexOf(node), 1); list.splice(list.indexOf(this), 0, node); }
    after(node) { this.parent.append(node); const list = this.parent.children; list.splice(list.indexOf(node), 1); list.splice(list.indexOf(this) + 1, 0, node); }
  }
  const elements = new Map(), $ = key => { if (!elements.has(key)) elements.set(key, new Node()); return elements.get(key); };
  const checkbox = $('#select-all'), home = new Node();
  home.append(checkbox);
  const originalListener = () => {};
  checkbox.onchange = originalListener;
  for (const id of ['group-manage-btn', 'batch-refresh-token-btn', 'top-export-btn', 'clear-selected']) new Node().append($('#' + id));
  $('.sidebar').append($('.backup-tools'));
  const mq = {matches:true, addEventListener(type, fn) { assert.equal(type, 'change'); this.change = fn; }};
  const ctx = {$, matchMedia:() => mq, document:{createComment:() => new Node()}};
  vm.createContext(ctx);
  vm.runInContext(part("    const backupTools=$('.backup-tools')", "    $('#mobile-more').onclick"), ctx);
  assert.equal(checkbox.parent, $('#mobile-select-all-slot'));
  mq.matches = false; mq.change();
  assert.equal(checkbox.parent, home);
  assert.equal(home.children[1], checkbox);
  mq.matches = true; mq.change();
  assert.equal(checkbox.parent, $('#mobile-select-all-slot'));
  assert.equal(checkbox.onchange, originalListener);
});

test('bottom navigation only uses SVG and health pills share one mobile row without hidden scrolling', () => {
  assert.doesNotMatch(css, /#main-nav[^{}]*::before/);
  assert.equal((html.match(/class="nav-icon"/g) || []).length, 4);
  assert.match(rule(mobile, '  .health-bar'), /display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  const button = rule(mobile, '  .health-bar button');
  for (const declaration of ['min-width:0', 'flex-wrap:wrap', 'min-height:40px', 'padding:4px 2px', 'font-size:11px']) {
    assert.ok(button.includes(declaration), declaration);
  }
  assert.match(rule(mobile, '  .health-bar .health-label'), /white-space:nowrap/);
  assert.match(rule(mobile, '  .health-bar button b'), /max-width:100%;overflow-wrap:anywhere/);
  assert.doesNotMatch(mobile.slice(mobile.indexOf('  .health-bar{'), mobile.indexOf('  /* --- 批量操作')), /overflow:hidden|text-overflow:ellipsis/);
  assert.doesNotMatch(mobile, /overflow-x:auto|scrollbar-width:none|health-bar::-webkit-scrollbar/);
});

test('health pills keep full labels and exact large counts in independent wrapping elements', () => {
  const bar = {}, root = {};
  let rows = [];
  const ctx = {$:selector => selector === '#health-bar' ? bar : root,
    state:{groupFilter:'all', healthFilter:''}, getGroups:() => [], escapeHtml:s => s,
    getEmailData:() => rows};
  vm.createContext(ctx);
  vm.runInContext(part('  const healthLabel', '  let domainRows') +
    part('  function renderSidebar()', '  function page(name)') + ';globalThis.render=renderSidebar', ctx);
  for (const count of [1, 849, 1234]) {
    rows = Array.from({length:count}, () => ({lastRefreshAt:null}));
    ctx.render();
    assert.equal((bar.innerHTML.match(/<button /g) || []).length, 4);
    assert.match(bar.innerHTML, /<span class="health-label">全部<\/span>/);
    assert.match(bar.innerHTML, /<span class="health-label"><span class="status-dot failed">●<\/span> 刷新失败<\/span> <b>0<\/b>/);
    assert.ok(bar.innerHTML.includes(`<span class="health-label"><span class="status-dot stale">●</span> 长期未刷</span> <b>${count}</b>`));
    assert.equal((bar.innerHTML.match(new RegExp(`<b>${count}</b>`, 'g')) || []).length, 2);
  }
});

test('email gets the entire card width after the checkbox, wraps and retains a fixed copy button', () => {
  for (const selector of ['  #email-table tr', '  #email-table tr:has(details[open])']) {
    assert.match(rule(mobile, selector), /"check email email email" "health note note note"/);
  }
  assert.match(rule(mobile, '  #email-table tr'), /32px minmax\(0,1fr\) minmax\(0,1fr\) auto/);
  const email = rule(mobile, '  #email-table .cell-email .email-open');
  for (const declaration of ['flex:1 1 0', 'min-width:0', 'white-space:normal', 'overflow:visible', 'text-overflow:clip', 'overflow-wrap:anywhere']) {
    assert.ok(email.includes(declaration), declaration);
  }
  assert.match(source, /class="email-open"[^>]*>\$\{escapeHtml\(item.email\)\}<\/button>\s*<button class="copy-btn" data-action="copy-email"/);
  assert.match(baseCss, /\.copy-btn\s*\{\s*flex:\s*0 0 auto/);
  assert.doesNotMatch(mobile, /\.cell-email \.copy-cell span/);
});

test('mobile group badge sits on the upper left border and long names cannot grow the card', () => {
  assert.match(rule(mobile, '  #email-table tr'), /position:relative/);
  const cell = rule(mobile, '  #email-table td.tag-cell');
  for (const declaration of ['position:absolute', 'grid-area:auto', 'top:-9px', 'left:12px', 'max-width:calc(100% - 24px)', 'overflow:visible']) {
    assert.ok(cell.includes(declaration), declaration);
  }
  const tag = rule(mobile, '  #email-table .tag');
  for (const declaration of ['height:18px', 'box-sizing:border-box', 'white-space:nowrap', 'overflow:hidden', 'text-overflow:ellipsis', 'background:var(--primary-soft)']) {
    assert.ok(tag.includes(declaration), declaration);
  }
  assert.match(rule(mobile, '  #email-table tbody'), /gap:14px;padding-top:9px/);
  assert.doesNotMatch(rule(mobile, '  #email-table tr'), /\bgroup\b/);
  assert.match(rule(mobile, '  #email-table tr:has(.note-empty)'), /"check email email email" "health password password actions"/);
  assert.match(rule(mobile, '  #email-table tr:has(.note-empty) .cell-note'), /display:none/);
  // Match the specificity of td[data-label], which otherwise forces columns 1–3.
  assert.match(rule(mobile, '  #email-table td.cell-note'), /grid-area:note/);
  assert.match(rule(mobile, '  #email-table td.cell-password'), /grid-area:password/);
  assert.match(rule(mobile, '  #email-table tr:has(.note-empty):has(details[open])'), /"health password password password" ". actions actions actions"/);
});

test('mobile card overrides desktop cell stripes and hover backgrounds, and selects the whole card', () => {
  assert.match(baseCss, /\.table tr:nth-child\(even\) td\s*\{\s*background:/);
  assert.match(baseCss, /\.table tr:hover td\s*\{\s*background:/);
  // The ID selector wins over both desktop rules, including hover on touch devices.
  assert.equal(rule(mobile, '  #email-table tr td'), 'background:transparent');
  assert.equal(rule(mobile, '  #email-table tr:has(.check-col input:checked)'), 'background:var(--primary-selected)');
  const start = css.indexOf('  #email-table tr td{');
  assert.ok(css.lastIndexOf('@media(max-width:768px){', start) > css.indexOf('/* ===== 手机布局 v2'));
});

test('expanded card keeps inbox beside summary and gives all four secondary actions equal columns', () => {
  const actions = part('        <td class="cell-actions">', '      </tr>');
  assert.match(actions, /<details><summary>更多<\/summary><div class="more-actions">/);
  const secondary = actions.match(/<div class="more-actions">([\s\S]*?)<\/div><\/details>/)[1];
  assert.deepEqual([...secondary.matchAll(/data-action="([^"]+)"/g)].map(match => match[1]), ['note', 'compose', 'move', 'delete']);
  assert.match(secondary, /class="link-btn danger" data-action="delete"/);
  const expanded = rule(mobile, '  #email-table .actions:has(details[open])');
  assert.match(expanded, /display:grid;grid-template-columns:minmax\(0,2fr\) minmax\(0,1fr\)/);
  assert.match(expanded, /align-items:start/);
  assert.match(rule(mobile, '  #email-table .actions:has(details[open]) > .link-btn'), /grid-area:1\/1/);
  // The details box shares row one with inbox; only its summary reserves the right third.
  const details = rule(mobile, '  #email-table .actions details[open]');
  assert.match(details, /position:static;grid-area:1\/1\/auto\/-1/);
  assert.match(details, /z-index:auto/);
  assert.match(rule(mobile, '  #email-table .actions details[open] summary'), /margin-left:calc\(\(100% - 6px\) \* 2 \/ 3 \+ 6px\)/);
  const grid = rule(mobile, '  #email-table .actions details[open] .more-actions');
  assert.match(grid, /display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
  const button = rule(mobile, '  #email-table .actions details[open] .link-btn');
  for (const declaration of ['min-height:40px', 'min-width:0', 'width:100%', 'margin:0', 'padding:0 4px', 'font-size:13px', 'justify-content:center', 'white-space:nowrap']) {
    assert.ok(button.includes(declaration), declaration);
  }
  assert.doesNotMatch(mobile, /flex:1 1 100%|margin:6px 6px 0 0/);
  assert.match(baseCss, /\.link-btn\.danger\s*\{\s*color: var\(--danger\)/);
  const start = css.indexOf('  #email-table .actions:has(details[open]){');
  assert.ok(css.lastIndexOf('@media(max-width:768px){', start) > css.indexOf('/* ===== 手机布局 v2'));
});
