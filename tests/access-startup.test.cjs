'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const sessionSource = fs.readFileSync('public/vps-session.js', 'utf8');
const mailSource = fs.readFileSync('public/mail.js', 'utf8');
const html = fs.readFileSync('public/mail.html', 'utf8');
const css = fs.readFileSync('public/mail.css', 'utf8');
const response = data => ({ok:true, json:async()=>data});
const deferred = () => { let resolve; const promise = new Promise(r=>{resolve=r}); return {promise,resolve}; };
const tick = () => new Promise(resolve=>setImmediate(resolve));
function boot(fetch, timers = {}) {
  const elements = new Map();
  const node = () => ({hidden:false, value:'fixture', textContent:'', isConnected:true,
    append(){}, prepend(){}, insertBefore(child){elements.set(child.id,child)},
    querySelector(){return get('submit')}, reset(){this.wasReset=true}});
  function get(id) { if(!elements.has(id)) elements.set(id,node()); return elements.get(id); }
  get('access-gate').hidden=true;
  get('access-retry').hidden=true;
  const classes = new Set(['access-locked']);
  const callbacks = {};
  const document = {
    body:{dataset:{accessState:'unknown'}, classList:{toggle(k,v){v?classes.add(k):classes.delete(k)},remove(k){classes.delete(k)}},
      append(){}},
    getElementById:get, querySelector:()=>get('toolbar'), querySelectorAll:()=>[],
    createElement:node, addEventListener:(name,fn)=>{callbacks[name]=fn}
  };
  const storage = {getItem:()=>null, setItem(){}, removeItem(){}};
  const c = {document, localStorage:storage, sessionStorage:storage, URL, Headers, AbortController,
    setTimeout,clearTimeout,...timers,console:{error(){}},
    location:{href:'https://example.invalid/mail.html',reload(){c.reloads++}}, reloads:0,
    window:{fetch,addEventListener(){}}};
  vm.createContext(c);
  vm.runInContext(sessionSource,c);
  // Run the real application init and its DOMContentLoaded failure handler with inert app operations.
  c.$ = selector=>get(selector.slice(1));
  c.CONFIG={ACCESS_GATE_ENABLED:false};
  c.migrateLegacyAccessCredentials=()=>{};
  vm.runInContext(mailSource.slice(mailSource.indexOf('  const initAccessGate = () => {'),mailSource.indexOf('  const openAccessSettingsModal')),c);
  c.loadStoreState=async()=>{c.loads++};c.loads=0;
  for(const name of ['normalizeStorage','refreshGroupControls','renderTable','bindEvents','initLayout','closeAllModals']) c[name]=()=>{};
  c.getPassword=()=>'';c.mailLimitSetting=()=>20;c.state={itemsPerPage:20};
  vm.runInContext(mailSource.slice(mailSource.indexOf('  const init = async () => {'),mailSource.lastIndexOf('})()')),c);
  return {c,get,classes,start:()=>callbacks.DOMContentLoaded()};
}
function state(b,expected) {
  assert.equal(b.c.document.body.dataset.accessState,expected);
  assert.equal(b.get('access-gate').hidden,expected!=='login');
  assert.equal(b.get('access-startup').hidden,!['unknown','error'].includes(expected));
  assert.equal(b.classes.has('access-locked'),expected!=='ready');
}

test('first paint defaults to neutral loading with login hidden and app locked',()=>{
  assert.match(html,/<body class="access-locked" data-access-state="unknown">/);
  assert.match(html,/<div class="access-gate" id="access-gate" hidden>/);
  assert.match(html,/id="access-startup" role="status"/);
  assert.match(css,/body\.access-locked \.app-shell\s*\{\s*display: none/);
  assert.doesNotMatch(css,/body\.access-locked \.access-gate\s*\{/);
  assert.match(css,/body\[data-access-state="login"\] \.access-gate:not\(\[hidden\]\)/);
});

test('browser stays unknown during delayed session and app load, then enters app without login',async()=>{
  const session=deferred(), store=deferred();
  const b=boot(()=>session.promise);
  b.c.loadStoreState=()=>store.promise;
  b.start();state(b,'unknown');
  session.resolve(response({mode:'browser'}));await tick();state(b,'unknown');
  store.resolve();await tick();state(b,'ready');
});

test('authenticated VPS waits for settings before entering app and never shows login',async()=>{
  const settings=deferred();const calls=[];
  const b=boot(async(url,options)=>{calls.push({url,options});return url==='/api/auth/session'?response({mode:'vps',authenticated:true,username:'fixture',csrfToken:'test-csrf'}):settings.promise});
  b.start();await tick();state(b,'unknown');assert.equal(b.c.loads,0);
  settings.resolve(response({values:{},revisions:{}}));await tick();state(b,'ready');
  assert.equal(calls[1].options.headers.get('X-CSRF-Token'),'test-csrf');
});

for(const registration of [false,true]) for(const setupTokenRequired of registration?[false,true]:[false]) {
  test(`VPS unauthenticated shows ${registration?'registration':'login'} (setup token ${setupTokenRequired}) and submits existing contract`,async()=>{
    const calls=[];
    const b=boot(async(url,options)=>{calls.push({url,options});return response(url==='/api/auth/session'?{mode:'vps',authenticated:false,registrationRequired:registration,setupTokenRequired}:{ok:true})});
    b.start();await tick();state(b,'login');assert.equal(b.c.loads,0);
    assert.equal(b.get('submit').textContent,registration?'注册管理员':'登录');
    if(registration) assert.equal(b.get('vps-confirm').required,true);
    if(setupTokenRequired) assert.equal(b.get('vps-setup').required,true);
    await b.get('access-form').onsubmit({preventDefault(){}});
    assert.equal(calls[1].url,'/api/auth/'+(registration?'register':'login'));
    const data=JSON.parse(calls[1].options.body);
    assert.equal(data.username,'fixture');assert.equal(data.password,'fixture');
    if(registration) assert.equal(data.confirmPassword,'fixture');
    if(setupTokenRequired) assert.equal(data.setupToken,'fixture');
    assert.equal(b.c.reloads,1);assert.equal(b.get('access-form').wasReset,true);
  });
}

test('VPS invalid credentials retain login with useful error and allow another attempt',async()=>{
  let attempts=0;
  const b=boot(async url=>url==='/api/auth/session'?response({mode:'vps',authenticated:false}):(++attempts===1?{ok:false,json:async()=>({error:'账号或密码错误'})}:response({ok:true})));
  b.start();await tick();
  await b.get('access-form').onsubmit({preventDefault(){}});
  state(b,'login');assert.equal(b.get('access-error').textContent,'账号或密码错误');
  assert.equal(b.get('submit').disabled,false);assert.equal(b.c.reloads,0);
  await b.get('access-form').onsubmit({preventDefault(){}});assert.equal(b.c.reloads,1);
});

for(const [name,fetch] of [
  ['network',async()=>{throw new Error('offline')}],
  ['HTTP',async()=>({ok:false})],
  ['invalid JSON',async()=>({ok:true,json:async()=>{throw new Error('invalid JSON')}})],
  ['unknown mode',async()=>response({mode:'unexpected'})],
  ['invalid VPS authentication',async()=>response({mode:'vps'})],
  ['settings error',async url=>{if(url==='/api/auth/session')return response({mode:'vps',authenticated:true});throw new Error('settings offline')}]
]) test(`${name} fails closed with error and functional retry button`,async()=>{
  const b=boot(fetch);b.start();await tick();state(b,'error');
  assert.equal(b.c.loads,0);assert.equal(b.get('access-retry').hidden,false);
  assert.match(b.get('access-startup-message').textContent,/失败.*重试/);
  b.get('access-retry').onclick();assert.equal(b.c.reloads,1);
});

for(const stallAt of ['session','body','settings']) test(`${stallAt} timeout fails closed even if response arrives late`,async()=>{
  const pending=deferred();let timeout,signal;
  const b=boot(async(url,options)=>{
    if(stallAt==='settings' && url==='/api/auth/session') return response({mode:'vps',authenticated:true});
    signal=options.signal;
    return stallAt==='body'?{ok:true,json:()=>pending.promise}:pending.promise;
  },{setTimeout(fn,delay){assert.equal(delay,10000);timeout=fn;return 1},clearTimeout(){}});
  b.start();await tick();state(b,'unknown');timeout();await tick();state(b,'error');
  assert.equal(signal.aborted,true);
  assert.match(b.get('access-startup-message').textContent,/超时/);
  pending.resolve(stallAt==='body'?{mode:'browser'}:response({mode:'browser'}));await tick();state(b,'error');
  assert.equal(b.c.loads,0);
});
