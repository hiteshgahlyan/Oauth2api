'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('public/mail.js','utf8');
const part=(a,b)=>{const start=source.indexOf(a);assert.ok(start>=0,a);const end=source.indexOf(b,start+1);assert.ok(end>start,b);return source.slice(start,end)};
const account=email=>({email,clientId:'test-client',refreshToken:'test-token',group:'test'});
const message=(code,date='2026-12-19T12:00:00Z')=>({code,date,send:'Sender <sender@example.invalid>',subject:'Test',text:''});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function boot(fetchMail=async()=>[]) {
  const elements=new Map(), intervals=new Map(), saved=new Map(), notices=[], calls=[], listeners=new Map();
  let timer=0;
  function element(){const classes=new Set();return {textContent:'',innerHTML:'',disabled:false,hidden:false,value:'',children:[],style:{},attributes:{},setAttribute(k,v){this.attributes[k]=v},appendChild(child){this.children.push(child)},classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x),toggle(x,on){if(on)classes.add(x);else classes.delete(x)}},replaceChildren(...children){this.children=children},append(...children){this.children.push(...children)}}}
  const $=selector=>{if(!elements.has(selector))elements.set(selector,element());return elements.get(selector)};
  const context={AbortController,Date,Map,Set,document:{hidden:false,createElement:element,addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn)}},$,state:{mailData:[],currentMailAccount:null},CONFIG:{MAIL_LIMIT_KEY:'mailLimit'},localStorage:{getItem:()=>null},nativeStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)},
    fetchMail:async(params,signal)=>{calls.push({params,signal});return fetchMail(params,signal)},getPassword:()=>'',emailRecordKey:i=>i.email+'|'+i.group,
    renderMailTable(){},renderOtpRecords(){},openModal:id=>notices.push(id),formatDateTime:d=>d,notifyNewCode:box=>notices.push(box),showToast(){},copyText:async()=>{},openComposeModal(){},
    setInterval(fn,ms){intervals.set(++timer,{fn,ms});return timer},clearInterval:id=>intervals.delete(id)};
  vm.createContext(context);
  vm.runInContext(part('  let mailRequest =','  const fetchMail =')+
    part('  const loadMailList =','  const renderMailTable =')+
    part('  const viewMailDetail =','  const bindEvents =')+
    part('  function extractCode','  // ---- 接码台 ----')+
    part('  const otpJson=','  function setOtpStatus')+
    part('  async function fetchMicrosoftOtp','  async function pollOtp')+
    part("    $('#drawer-otp-refresh').onclick","    $('#domain-refresh').onclick")+
    ';globalThis.api={loadMailList,showAccountSection,refreshDrawerOtp,viewMailDetail,otpUsed,otpKey}',context);
  return {c:context,api:context.api,$,intervals,saved,notices,calls,keydown:key=>{for(const fn of listeners.get('keydown')||[])fn({key})}};
}

for(const action of ['close button','backdrop','Escape'])test(`${action} closes drawer, aborts requests and stops polling; reopening starts one timer`,async()=>{
  const pending=deferred(),b=boot(async()=>pending.promise);
  const loading=b.api.loadMailList(account('closing@example.invalid'),'INBOX');await flush();
  assert.equal(b.$('#mail-drawer-backdrop').hidden,false);
  assert.equal(b.intervals.size,1);
  const poll=[...b.intervals.values()][0];assert.equal(poll.ms,10000);
  b.keydown('Enter');assert.equal(b.$('#mail-section').classList.contains('active'),true);
  if(action==='Escape')b.keydown('Escape');
  else b.$(action==='close button'?'#mail-drawer-close':'#mail-drawer-backdrop').onclick();
  assert.equal(b.$('#mail-section').classList.contains('active'),false);
  assert.equal(b.$('#mail-drawer-backdrop').hidden,true);
  assert.equal(b.c.state.currentMailAccount,null);
  assert.equal(b.intervals.size,0);
  assert.ok(b.calls.every(call=>call.signal.aborted));
  const count=b.calls.length;
  poll.fn();await b.api.refreshDrawerOtp();assert.equal(b.calls.length,count);
  pending.resolve([message('888888')]);await loading;await flush();
  assert.equal(b.$('#mail-section').classList.contains('active'),false);
  assert.equal(b.$('#drawer-otp-code').textContent,'—');
  assert.equal(b.notices.length,0);
  b.keydown('Escape');assert.equal(b.intervals.size,0);
  await b.api.loadMailList(account('reopened@example.invalid'),'INBOX');await flush();
  assert.equal(b.$('#mail-drawer-backdrop').hidden,false);
  assert.equal(b.intervals.size,1);
  b.$('#mail-drawer-close').onclick();assert.equal(b.intervals.size,0);
});

test('drawer pins the account title beside close and retains a shared mail toolbar',()=>{
  const html=fs.readFileSync('public/mail.html','utf8'),css=fs.readFileSync('public/layout.css','utf8');
  const drawer=html.slice(html.indexOf('<section id="mail-section"'),html.indexOf('<div class="mobile-sheet"'));
  const topbar=drawer.slice(drawer.indexOf('<div class="mail-drawer-topbar">'),drawer.indexOf('<header class="mail-header">'));
  assert.match(topbar,/<h2 id="mail-title">/);
  assert.match(topbar,/<button[^>]*id="mail-drawer-close"[^>]*aria-label="关闭邮件抽屉"/);
  assert.ok(drawer.indexOf('id="mail-title"')<drawer.indexOf('id="mail-drawer-close"'));
  assert.match(drawer,/<div class="mail-drawer-chrome">/);
  assert.ok(drawer.indexOf('id="mail-drawer-close"')<drawer.indexOf('id="drawer-otp"'));
  assert.doesNotMatch(html+source,/back-btn/);
  assert.equal((html.match(/id="mail-drawer-close"/g)||[]).length,1);
  const toolbar=drawer.match(/<div class="mail-header-meta">([\s\S]*?)<\/div>/)[1];
  for(const id of ['mailbox-switch','mail-refresh-btn','drawer-compose','mail-count'])assert.ok(toolbar.includes(`id="${id}"`),id);
  assert.equal((html.match(/id="drawer-compose"/g)||[]).length,1);
  assert.equal((html.match(/id="mail-count"/g)||[]).length,1);
  assert.match(css,/#mail-drawer-close\{[^}]*width:44px;[^}]*height:44px/);
  assert.match(css,/#mail-section \.mail-header-meta\{[^}]*flex-direction:row;[^}]*flex-wrap:wrap/);
  assert.match(css,/#mail-section \.mail-drawer-topbar\{[^}]*position:sticky/);
});

test('opening queries only that account, both folders / 10, latest server code wins even under newer non-code mail',async()=>{
  const b=boot(async({mailbox,limit})=>limit!==10?[]:mailbox==='INBOX'?[message(''),message('001234','2026-12-19T10:00:00Z')]:[message('009876','2026-12-19T11:00:00Z')]);
  await b.api.loadMailList(account('one@example.invalid'),'INBOX');await flush();
  assert.equal(b.calls.filter(c=>c.params.limit===50).length,1);
  assert.deepEqual(b.calls.filter(c=>c.params.limit===10).map(c=>c.params.mailbox),['INBOX','Junk']);
  assert.ok(b.calls.every(c=>c.params.email==='one@example.invalid'));
  assert.equal(b.$('#drawer-otp-code').textContent,'009 876');
  assert.match(b.$('#drawer-otp-meta').textContent,/Sender.*11:00:00Z.*未用/);
  assert.equal(b.notices.length,1);
  const count=b.calls.length;
  await b.$('#drawer-otp-refresh').onclick();
  assert.equal(b.calls.length-count,2);
  assert.equal(b.notices.length,1,'same message must not alert again');
  await b.$('#drawer-otp-code').onclick();
  assert.match(b.$('#drawer-otp-meta').textContent,/已用/);
  assert.equal(JSON.parse(b.saved.get('otpUsedCodes')).length,1);
  const poll=[...b.intervals.values()][0];assert.equal(poll.ms,10000);
  b.c.document.hidden=true;poll.fn();assert.equal(b.calls.length,count+2);
  b.c.document.hidden=false;poll.fn();await flush();assert.equal(b.calls.length,count+4);
  b.api.showAccountSection();assert.equal(b.intervals.size,0);
  await b.api.refreshDrawerOtp();assert.equal(b.calls.length,count+4);
});

test('loading, no code, partial folder failure, total failure, retry and new-code notification',async()=>{
  let mode='loading';const pending=deferred();
  const b=boot(async({limit,mailbox})=>{
    if(limit!==10)return [];
    if(mode==='loading')return pending.promise;
    if(mode==='error'||(mode==='partial'&&mailbox==='Junk'))throw Error('test failure');
    return mode==='empty'?[]:[message(mode==='new'?'123456':'001234')];
  });
  await b.api.loadMailList(account('one@example.invalid'),'INBOX');
  assert.match(b.$('#drawer-otp-status').textContent,/正在查询/);
  assert.equal(b.$('#drawer-otp-refresh').disabled,true);
  mode='empty';pending.resolve([]);await flush();
  assert.match(b.$('#drawer-otp-status').textContent,/暂无验证码/);
  assert.equal(b.$('#drawer-otp-code').disabled,true);
  mode='partial';await b.api.refreshDrawerOtp();
  assert.equal(b.$('#drawer-otp-code').textContent,'001 234');
  assert.match(b.$('#drawer-otp-status').textContent,/仅部分.*垃圾箱.*test failure/);
  assert.equal(b.$('#drawer-otp-refresh').textContent,'重试验证码');
  mode='error';await b.api.refreshDrawerOtp();
  assert.match(b.$('#drawer-otp-status').textContent,/查询失败.*test failure.*上次结果/);
  mode='new';await b.$('#drawer-otp-refresh').onclick();
  assert.equal(b.$('#drawer-otp-code').textContent,'123 456');
  assert.equal(b.notices.length,2);
});

test('close and account switch abort pending requests; stale replies cannot reopen or overwrite drawer',async()=>{
  const old=deferred();const b=boot(async({email})=>email.startsWith('old')?old.promise:[]);
  const first=b.api.loadMailList(account('old@example.invalid'),'INBOX');await flush();
  await b.api.loadMailList(account('new@example.invalid'),'INBOX');await flush();
  assert.ok(b.calls.filter(c=>c.params.email.startsWith('old')).every(c=>c.signal.aborted));
  assert.equal(b.intervals.size,1);
  old.resolve([message('999999')]);await first;await flush();
  assert.equal(b.c.state.currentMailAccount.email,'new@example.invalid');
  assert.equal(b.$('#drawer-otp-code').textContent,'—');
  assert.equal(b.c.state.mailData.length,0);
  b.api.showAccountSection();await flush();
  assert.equal(b.$('#mail-section').classList.contains('active'),false);
  const pending=deferred(), closing=boot(async()=>pending.promise);
  const loading=closing.api.loadMailList(account('closing@example.invalid'),'INBOX');await flush();
  closing.api.showAccountSection();
  assert.ok(closing.calls.every(c=>c.signal.aborted));assert.equal(closing.intervals.size,0);
  pending.resolve([message('888888')]);await loading;await flush();
  assert.equal(closing.$('#mail-section').classList.contains('active'),false);
});

test('mailbox switching, 50 to 200 loading and full-message detail remain available',async()=>{
  const b=boot(async({limit})=>Array.from({length:limit},(_,i)=>message('',new Date(Date.UTC(2026,11,19,0,i)).toISOString())));
  await b.api.loadMailList(account('one@example.invalid'),'INBOX');await flush();
  assert.equal(b.c.state.mailData.length,50);assert.equal(b.$('#mail-load-more').hidden,false);
  for(const limit of [100,150,200]){
    await b.$('#mail-load-more').onclick();
    assert.equal(b.c.state.mailData.length,limit);
  }
  assert.equal(b.$('#mail-load-more').hidden,true);
  const otpCalls=b.calls.filter(c=>c.params.limit===10).length;
  await b.api.loadMailList(account('one@example.invalid'),'Junk');
  assert.equal(b.c.state.currentMailbox,'Junk');assert.equal(b.c.state.mailData.length,50);
  assert.equal(b.calls.filter(c=>c.params.limit===10).length,otpCalls,'folder switch must not restart OTP polling');
  assert.match(source,/if \(btn.dataset.action === 'view'\) viewMailDetail\(index\)/);
  b.c.state.mailData=[{...message(''),text:'Full message body',html:'<p>Full HTML body</p>'}];
  b.api.viewMailDetail(0);
  const content=b.$('#mail-modal-content');
  assert.equal(content.children[1].textContent,'Full message body');
  content.children[0].onclick();
  assert.equal(content.children[1].attributes.sandbox,'');
  assert.match(content.children[1].srcdoc,/Full HTML body/);
  assert.equal(b.notices.at(-1),'mail-modal');
});

test('missing credentials open actionable errors without making requests; failed clipboard does not mark code used',async()=>{
  const b=boot();await b.api.loadMailList({email:'empty@example.invalid'},'INBOX');await flush();
  assert.equal(b.calls.length,0);
  assert.match(b.$('#drawer-otp-status').textContent,/缺少 Client ID/);
  assert.equal(b.$('#drawer-otp-refresh').textContent,'重试验证码');
  const ready=boot(async()=>[message('001234')]);
  await ready.api.loadMailList(account('one@example.invalid'),'INBOX');await flush();
  ready.c.copyText=async()=>{throw Error('denied')};
  await ready.$('#drawer-otp-code').onclick();
  assert.equal(ready.saved.has('otpUsedCodes'),false);
});

test('list has two inbox entries, no OTP scheduler or list shortcut; listener page is retained',()=>{
  const html=fs.readFileSync('public/mail.html','utf8'),css=fs.readFileSync('public/layout.css','utf8');
  assert.equal(fs.existsSync('public/mail-inline-otp.js'),false);
  assert.doesNotMatch(source+html+css,/inlineOtp|inline-otp|mailInlineOtp/);
  const list=part('    tbody.innerHTML = pageData.map','  const updateSelectAllState');
  assert.equal((list.match(/data-action="inbox"/g)||[]).length,2);
  assert.doesNotMatch(list,/验证码|openOtp/);
  assert.match(html,/id="otp-section"/);assert.match(source,/function openOtp/);
});
