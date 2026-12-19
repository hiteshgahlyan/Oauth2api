/* VPS lifecycle. Credentials and settings remain in memory only. */
window.vps = (() => {
  const nativeFetch = window.fetch.bind(window)
  let status, csrf = '', ready = false, generation = 0, pending = {}, inFlight = {}, values = {}, timer, queue = Promise.resolve(), lastCheck = 0, revisions = {}
  const controllers = new Set()
  const keys = {mailLimit:'mailLimit',mailImportGroup:'lastImportGroup',mailSidebarWidth:'sidebarWidth',mailTableColumnWidths:'tableColumns',mailTablePanelSize:'tableSize'}
  const sensitive = ['password','sendPassword','mailAccessUsername','mailAccessPassword','mailAccessGranted']
  const isVps = () => status?.mode === 'vps'
  function setAccessState(state, message) {
    if (typeof document === 'undefined') return
    document.body.dataset.accessState = state
    document.body.classList.toggle('access-locked', state !== 'ready')
    document.getElementById('access-gate').hidden = state !== 'login'
    document.getElementById('access-startup').hidden = !['unknown','error'].includes(state)
    document.getElementById('access-startup-message').textContent = message || '正在确认会话，请稍候…'
    const retry = document.getElementById('access-retry')
    retry.hidden = state !== 'error'
    retry.onclick = () => location.reload()
  }
  async function withTimeout(operation) {
    const controller = new AbortController()
    let timeout
    try {
      return await Promise.race([
        Promise.resolve().then(() => operation(controller.signal)),
        new Promise((_, reject) => { timeout = setTimeout(() => {
          reject(new Error('会话确认超时，请重试'))
          controller.abort()
        }, 10000) })
      ])
    } finally { clearTimeout(timeout) }
  }
  function expire() {
    if (!ready) return
    ready = false; generation++; clearTimeout(timer); pending = {}; csrf = ''
    controllers.forEach(c => c.abort()); controllers.clear()
    document.body.classList.add('access-locked')
    // A fresh document discards all application closures, credentials, timers and late responses.
    document.body.replaceChildren(document.createTextNode('会话已结束，正在返回登录…'))
    location.reload()
  }
  async function request(url, options = {}) {
    if (!isVps() || !new URL(url,location.href).pathname.startsWith('/api/')) return nativeFetch(url,options)
    if (!ready) throw new Error('请先登录')
    const epoch = generation, controller = new AbortController(); controllers.add(controller)
    try {
      const headers = new Headers(options.headers); headers.set('X-Requested-With','VPS'); headers.set('X-CSRF-Token',csrf)
      const r = await nativeFetch(url,{...options,headers,credentials:'same-origin',signal:controller.signal})
      if (epoch !== generation) throw new Error('会话已结束')
      if (r.status === 401) { expire(); throw new Error('会话已过期') }
      return r
    } finally { controllers.delete(controller) }
  }
  async function json(url,method='GET',body) {
    const r=await request(url,{method,headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})})
    const data=await r.json(); if(!r.ok) throw Object.assign(new Error(data.error || `请求失败 ${r.status}`),{status:r.status}); return data
  }
  function flush() {
    clearTimeout(timer)
    queue=queue.catch(()=>{}).then(async()=>{
      if (!ready || !Object.keys(pending).length) return
      const patch=pending; pending={}; inFlight=patch
      try { const data=await json('/api/settings','PATCH',{values:patch,revisions:Object.fromEntries(Object.keys(patch).map(k=>[k,revisions[k] || 0]))}); revisions=data.revisions; values={...data.values,...pending}; document.getElementById('vps-save-state').textContent='' }
      catch(e) {if(e.status===409) { pending={}; alert(e.message); location.reload(); throw e } pending={...patch,...pending,...(patch.tableColumns || pending.tableColumns ? {tableColumns:{...patch.tableColumns,...pending.tableColumns}} : {})}; document.getElementById('vps-save-state').textContent='设置未保存，点击重试'; throw e} finally {inFlight={}}
    }); queue.catch(()=>{}); return queue
  }
  const storage = {
    getItem(key) {
      if(!isVps()) return localStorage.getItem(key)
      if(sensitive.includes(key)) return null
      const field=keys[key]; if(!field) return null
      const v=values[field]; if(v===undefined) return null
      return typeof v==='object'?JSON.stringify(field==='tableColumns'?Object.keys(v).sort((a,b)=>a-b).map(k=>v[k]):v):String(v)
    },
    setItem(key,value) {
      if(!isVps()) return localStorage.setItem(key,value)
      const field=keys[key]; if(!field || !ready) return
      let v=value
      if(['mailLimit','sidebarWidth'].includes(field) && v!=='all') v=Number(v)
      if(['tableColumns','tableSize'].includes(field)) v=JSON.parse(v)
      if(field==='tableColumns') { const previous=values[field] || {}; v=Object.fromEntries(v.map((x,i)=>[String(i),x]).filter(([k,x])=>previous[k]!==x)); if(!Object.keys(v).length) return; pending[field]={...pending[field],...v}; values[field]={...previous,...v} }
      else { values[field]=v; pending[field]=v }
      clearTimeout(timer); timer=setTimeout(flush,500)
    },
    removeItem(key) { if(!isVps()) return localStorage.removeItem(key); const defaults={mailSidebarWidth:260,mailTableColumnWidths:'[54,68,140,120,100,130,220]',mailTablePanelSize:'{"width":1000,"height":600}'}; if(key in defaults) this.setItem(key,defaults[key]) }
  }
  function controls() {
    sensitive.forEach(k=>{localStorage.removeItem(k);sessionStorage.removeItem(k)})
    document.querySelectorAll('#toolbar-password,[name="sendPassword"]').forEach(el=>{el.value='';el.hidden=true; if(el.closest('label')) el.closest('label').hidden=true})
    const bar=document.createElement('div'); bar.id='vps-controls'
    const label=document.createElement('span'); label.textContent=status.username+' '; bar.append(label)
    const save=document.createElement('button');save.id='vps-save-state';save.onclick=flush;bar.append(save)
    const add=(text,fn)=>{const b=document.createElement('button');b.textContent=text;b.onclick=()=>Promise.resolve(fn()).catch(e=>alert(e.message));bar.append(b)}
    add('退出登录',async()=>{await flush();await json('/api/auth/logout','POST',{});expire()})
    add('修改密码',()=>{
      const dialog=document.createElement('dialog'), form=document.createElement('form'); form.innerHTML='<h3>修改密码</h3><input name="old" type="password" placeholder="旧密码" required><input name="next" type="password" placeholder="新密码（至少12字符）" required><input name="confirm" type="password" placeholder="确认新密码" required><button>保存</button><button type="button">取消</button><p></p>'
      form.querySelector('[type=button]').onclick=()=>dialog.remove()
      form.onsubmit=async e=>{e.preventDefault();try {await json('/api/auth/change-password','POST',{oldPassword:form.elements.old.value,password:form.elements.next.value,confirmPassword:form.elements.confirm.value});expire()}catch(err){form.querySelector('p').textContent=err.message}}
      dialog.append(form);document.body.append(dialog);dialog.showModal()
    })
    add('设置 → 对外 API',async()=>{
      const dialog=document.createElement('dialog'), info=document.createElement('pre'), secret=document.createElement('input'); secret.readOnly=true;secret.placeholder='完整 Token 仅本次显示';dialog.append(info,secret)
      const update=async()=>{info.textContent=JSON.stringify(await json('/api/settings/external-api'),null,2)}
      for(const [text,fn] of [
        ['启用',()=>json('/api/settings/external-api','PATCH',{enabled:true})],['关闭',()=>json('/api/settings/external-api','PATCH',{enabled:false})],
        ['生成 / 重新生成',async()=>{if(!confirm('生成新 Token？旧 Token 将立即失效。'))return;const d=await json('/api/settings/external-api/token','POST',{});secret.value=d.token}],
        ['撤销',async()=>{if(confirm('撤销 Token？')){await json('/api/settings/external-api/token','DELETE',{});secret.value=''}}],
        ['复制',async()=>{if(navigator.clipboard) {try {await navigator.clipboard.writeText(secret.value);return}catch{}} secret.focus();secret.select();if(!document.execCommand('copy'))throw new Error('复制失败，请手动复制')}]]) {
        const b=document.createElement('button');b.textContent=text;b.onclick=async()=>{try{await fn();await update()}catch(e){alert(e.message)}};dialog.append(b)
      }
      dialog.addEventListener('cancel',()=>{secret.value=''});const close=document.createElement('button');close.textContent='关闭窗口';close.onclick=()=>dialog.close();dialog.onclose=()=>{secret.value='';dialog.remove()};dialog.append(close);document.body.append(dialog);await update();dialog.showModal()
    })
    document.querySelector('.toolbar')?.prepend(bar)
    if(!bar.isConnected) document.body.append(bar)
    window.addEventListener('focus',async()=>{if(Date.now()-lastCheck<30000 || !ready)return;lastCheck=Date.now();try{await flush();const d=await json('/api/settings');if(Object.keys(pending).length || Object.keys(inFlight).length || Object.keys(revisions).some(k=>(d.revisions[k] || 0)<revisions[k]))return;revisions=d.revisions;values=d.values;window.dispatchEvent(new Event('vps-settings'))}catch{}})
  }
  async function bootstrap() {
    setAccessState('unknown')
    status=await withTimeout(async signal => {
      const r=await nativeFetch('/api/auth/session',{cache:'no-store',signal}); if(!r.ok) throw new Error('无法确认运行模式')
      return r.json()
    })
    if(!status || !['vps','browser'].includes(status.mode))throw new Error('未知运行模式')
    if(!isVps())return
    if(typeof status.authenticated !== 'boolean') throw new Error('无效的会话状态')
    if(!status.authenticated) await new Promise(()=>{
      const form=document.getElementById('access-form'), error=document.getElementById('access-error'), button=form.querySelector('button[type=submit]')
      button.textContent=status.registrationRequired?'注册管理员':'登录'
      if(status.registrationRequired) {
        const confirmInput=document.createElement('input');confirmInput.type='password';confirmInput.id='vps-confirm';confirmInput.placeholder='确认密码（至少12字符）';confirmInput.required=true;form.insertBefore(confirmInput,button)
        if(status.setupTokenRequired){const token=document.createElement('input');token.type='password';token.id='vps-setup';token.placeholder='初始化码 SETUP_TOKEN';token.required=true;form.insertBefore(token,button)}
      }
      form.onsubmit=async e=>{e.preventDefault();button.disabled=true;try{
        const response=await nativeFetch('/api/auth/'+(status.registrationRequired?'register':'login'),{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'VPS'},body:JSON.stringify({username:document.getElementById('access-username').value,password:document.getElementById('access-password').value,confirmPassword:document.getElementById('vps-confirm')?.value,setupToken:document.getElementById('vps-setup')?.value})})
        const data=await response.json();if(!response.ok)throw new Error(response.status===429?'请等待 '+response.headers.get('Retry-After')+' 秒后重试':data.error)
        form.reset();location.reload()
      }catch(err){error.textContent=err.message}finally{button.disabled=false}}
      setAccessState('login')
    })
    csrf=status.csrfToken;ready=true
    try {
      const data=await withTimeout(()=>json('/api/settings'));values=data.values;revisions=data.revisions;controls()
    } catch(e) {
      ready=false;csrf='';controllers.forEach(c=>c.abort());controllers.clear();throw e
    }
  }
  async function validateSession() {
    if(!isVps()) return true
    try { const d=await json('/api/auth/session'); if(!d.authenticated) {expire();return false} return true } catch(e) { if(ready) alert(e.message); return false }
  }
  function saveOnHide() {
    if(!ready || !Object.keys(pending).length && !Object.keys(inFlight).length)return
    // Synchronous unload flush also carries the CSRF header; revisions prevent late writes overwriting it.
    const patch={...inFlight,...pending,...(inFlight.tableColumns || pending.tableColumns ? {tableColumns:{...inFlight.tableColumns,...pending.tableColumns}} : {})}
    const xhr=new XMLHttpRequest()
    try {xhr.open('PATCH','/api/settings',false);xhr.setRequestHeader('Content-Type','application/json');xhr.setRequestHeader('X-Requested-With','VPS');xhr.setRequestHeader('X-CSRF-Token',csrf);xhr.send(JSON.stringify({values:patch,revisions:Object.fromEntries(Object.keys(patch).map(k=>[k,revisions[k] || 0]))}));if(xhr.status===200){const d=JSON.parse(xhr.responseText);revisions=d.revisions;pending={}}}catch{}
  }
  window.addEventListener?.('pagehide',saveOnHide)
  if(typeof document!=='undefined') document.addEventListener('visibilitychange',()=>{if(document.hidden)saveOnHide()})
  return {bootstrap,isVps,storage,request,validateSession,flushSettings:flush,setAccessState}
})()
