/* Shared validation runs before any restore writes, in the browser and on VPS. */
;(function (root) {
  'use strict'
  const MAX_BACKUP_BYTES = 20 * 1024 * 1024
  const fail = () => { throw Object.assign(new Error('备份数据格式无效'), {status:400}) }
  const object = v => v && typeof v === 'object' && !Array.isArray(v)
  const settingKeys = ['mailLimit','mailImportGroup','password','sendPassword','mailSidebarWidth','mailTableColumnWidths','mailTablePanelSize']
  function validateInventory(data) {
    if (!object(data) || !Array.isArray(data.emails) || !Array.isArray(data.groups)) fail()
    if (data.groups.some(g => typeof g !== 'string' || !g.trim()) || new Set(data.groups).size !== data.groups.length || !data.groups.includes('默认分组')) fail()
    const seen = new Set()
    const seenIds = new Set()
    for (const i of data.emails) {
      if (!object(i) || ['email','password','clientId','refreshToken','group','note'].some(k => typeof i[k] !== 'string')) fail()
      const email = i.email.trim().toLowerCase()
      // 分组内判重：同邮箱跨组各留一份，只拒同组重复
      const key = JSON.stringify([i.group, email])
      if (!email || !/^[^\s@]+@[^\s@]+$/.test(email) || seen.has(key) || !data.groups.includes(i.group) || !['未用','已用','异常'].includes(i.status)) fail()
      seen.add(key)
      if (i.id != null && (!Number.isSafeInteger(i.id) || i.id < 1 || seenIds.has(i.id))) fail()
      if (i.id != null) seenIds.add(i.id)
      if (i.lastRefreshAt != null && (typeof i.lastRefreshAt !== 'string' || !Number.isFinite(Date.parse(i.lastRefreshAt)))) fail()
      if (i.refreshStatus != null && !['success','failed'].includes(i.refreshStatus)) fail()
      if (i.refreshError != null && typeof i.refreshError !== 'string') fail()
    }
    return data
  }
  function validateWorker(worker) {
    if (!object(worker) || Object.keys(worker).some(k => !['origin','token'].includes(k))) fail()
    if (!worker.origin && !worker.token) return {origin:'',token:''}
    if (typeof worker.origin !== 'string' || typeof worker.token !== 'string' || !worker.token.trim() || worker.token !== worker.token.trim() || /[\r\n]/.test(worker.token)) fail()
    let u; try { u = new URL(worker.origin) } catch { fail() }
    if (u.protocol !== 'https:' || u.origin !== worker.origin || u.username || u.password) fail()
    return {origin:worker.origin,token:worker.token}
  }
  function validateBackup(data) {
    validateInventory(data)
    if (data.version !== 1 || !object(data.settings)) fail()
    if (Object.keys(data.settings).some(k => !settingKeys.includes(k))) fail()
    for (const [key,value] of Object.entries(data.settings)) {
      if (value == null) continue
      if (typeof value !== 'string') fail()
      if (key === 'mailLimit' && !['1','2','5','10','all'].includes(value)) fail()
      if (key === 'mailImportGroup' && !data.groups.includes(value)) fail()
      if (key === 'mailSidebarWidth' && (!Number.isFinite(Number(value)) || Number(value)<160 || Number(value)>1200)) fail()
      if (key === 'mailTableColumnWidths' || key === 'mailTablePanelSize') {
        let v; try { v=JSON.parse(value) } catch { fail() }
        const range = n => typeof n === 'number' && Number.isFinite(n) && n>=30 && n<=5000
        if (key === 'mailTableColumnWidths' ? !Array.isArray(v) || v.length>20 || !v.every(range) : !object(v) || Object.keys(v).length!==2 || !range(v.width) || !range(v.height)) fail()
      }
    }
    // Missing configuration clears both fields; partial pairs must never reuse a local token.
    data.worker = data.worker == null ? {origin:'',token:''} : validateWorker(data.worker)
    return data
  }
  const api = {MAX_BACKUP_BYTES,settingKeys,validateInventory,validateWorker,validateBackup}
  if (typeof module === 'object') module.exports = api
  else root.mailValidation = api
})(typeof window === 'object' ? window : globalThis)
