;(function () {
  'use strict'

  const localStorage = window.vps.storage
  const fetch = window.vps.request

  const CONFIG = {
    ACCESS_GATE_ENABLED: false,
    STORAGE_KEY: 'emailData',
    IMPORT_GROUP_KEY: 'mailImportGroup',
    GROUP_KEY: 'emailGroups',
    PASSWORD_KEY: 'password',
    SEND_PASSWORD_KEY: 'sendPassword',
    MAIL_LIMIT_KEY: 'mailLimit',
    ACCESS_SESSION_KEY: 'mailAccessGranted',
    ACCESS_SESSION_VERSION: '2',
    ACCESS_USERNAME_KEY: 'mailAccessUsername',
    ACCESS_PASSWORD_KEY: 'mailAccessPassword',
    ACCESS_DEFAULT_USERNAME: 'admin',
    ACCESS_DEFAULT_PASSWORD: 'admin123',
    DEFAULT_GROUP: '默认分组',
    MAIL_ITEMS_PER_PAGE: 10,
    SEND_MAIL_API: '/api/send-mail',
    API_BASE: '/api/mail-all',
    REFRESH_TOKEN_API: '/api/refresh-token',
    STORE_STATE_API: '/api/store-state',
    STORE_EMAILS_API: '/api/store-emails',
    STORE_GROUPS_API: '/api/store-groups'
  }

  const AUTH_ERROR_MESSAGE = '密码验证失败，请输入正确访问密码'

  const state = {
    currentPage: 1,
    currentMailPage: 1,
    itemsPerPage: 20,
    selectedItems: [],
    searchKeyword: '',
    groupFilter: 'all',
    storeMode: 'browser',
    revision: null,
    storeWriteFailed: false,
    groups: [],
    emailData: [],
    mailData: [],
    activeNoteIndex: null,
    activeMoveIndexes: [],
    deleteMode: 'selected',
    activeRenameGroup: null,
    activeRefreshIndexes: [],
    currentMailAccount: null,
    currentMailbox: 'INBOX'
  }

  const $ = (sel, ctx = document) => ctx.querySelector(sel)
  const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel))

  const showLoading = () => { $('#loading-overlay').style.display = 'flex' }
  const hideLoading = () => { $('#loading-overlay').style.display = 'none' }

  const openModal = (id) => { closeAllModals(); $(`#${id}`).style.display = 'flex' }
  const closeAllModals = () => $$('.modal-overlay').forEach(el => { el.style.display = 'none' })

  const getEmailData = () => state.emailData || []

  let storeWriteQueue = Promise.resolve()
  const enqueueStoreWrite = operation => {
    const result = storeWriteQueue.then(() => state.storeWriteFailed ? false : operation())
    storeWriteQueue = result.catch(() => {})
    return result
  }

  const saveEmailsToStore = () => {
    if (state.storeMode !== 'server') return
    return enqueueStoreWrite(() => {
      // Earlier imports may replace the state while this save is queued.
      const emails = state.emailData
      return fetch(CONFIG.STORE_EMAILS_API, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails, revision: state.revision })
      }).then(async response => {
        if (!response.ok) throw new Error(`store api ${response.status}`)
        const saved = await response.json()
        state.revision = saved.revision
        if (state.emailData !== emails) return
        state.emailData = deduplicateEmailItems(saved.emails.map(normalizeItem))
        renderTable()
      }).catch(err => {
        console.error('Save emails failed:', err)
        state.storeWriteFailed = true
        alert('邮箱保存失败或数据已更新，已停止后续写入，请刷新核对'); location.reload()
        return false
      })
    })
  }

  const saveGroupsToStore = (groups) => {
    if (state.storeMode !== 'server') return
    return enqueueStoreWrite(() => fetch(CONFIG.STORE_GROUPS_API, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groups, revision: state.revision })
    }).then(async response => {
      if (!response.ok) throw new Error(`store api ${response.status}`)
      state.revision = (await response.json()).revision
    }).catch(err => {
      console.error('Save groups failed:', err)
      state.storeWriteFailed = true
      alert('分组保存失败或数据已更新，已停止后续写入，请刷新核对'); location.reload()
      return false
    }))
  }

  const setEmailData = (data) => {
    state.selectedItems = []
    state.emailData = deduplicateEmailItems((data || []).map(normalizeItem))
    if (state.storeMode === 'server') {
      return saveEmailsToStore()
    } else {
      localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(state.emailData))
    }
  }

  const getGroups = () => {
    const groups = state.groups || []
    return groups.includes(CONFIG.DEFAULT_GROUP) ? groups : [CONFIG.DEFAULT_GROUP, ...groups]
  }

  const setGroups = (groups) => {
    const next = [CONFIG.DEFAULT_GROUP, ...(groups || []).filter(g => g && g !== CONFIG.DEFAULT_GROUP)]
    state.groups = [...new Set(next)]
    if (state.storeMode === 'server') {
      return saveGroupsToStore(state.groups)
    } else {
      localStorage.setItem(CONFIG.GROUP_KEY, JSON.stringify(state.groups))
    }
  }
  const getPassword = () => localStorage.getItem(CONFIG.PASSWORD_KEY) || ''
  const setPassword = (pwd) => localStorage.setItem(CONFIG.PASSWORD_KEY, pwd)
  const getAccessUsername = () => localStorage.getItem(CONFIG.ACCESS_USERNAME_KEY) || CONFIG.ACCESS_DEFAULT_USERNAME
  const getAccessPassword = () => localStorage.getItem(CONFIG.ACCESS_PASSWORD_KEY) || CONFIG.ACCESS_DEFAULT_PASSWORD
  const migrateLegacyAccessCredentials = () => {
    const username = localStorage.getItem(CONFIG.ACCESS_USERNAME_KEY)
    const password = localStorage.getItem(CONFIG.ACCESS_PASSWORD_KEY)

    if (username === 'adinm' && password === 'adinm123') {
      localStorage.removeItem(CONFIG.ACCESS_USERNAME_KEY)
      localStorage.removeItem(CONFIG.ACCESS_PASSWORD_KEY)
      sessionStorage.removeItem(CONFIG.ACCESS_SESSION_KEY)
    }
  }
  const setAccessCredentials = (username, password) => {
    localStorage.setItem(CONFIG.ACCESS_USERNAME_KEY, username || CONFIG.ACCESS_DEFAULT_USERNAME)
    if (password) localStorage.setItem(CONFIG.ACCESS_PASSWORD_KEY, password)
  }

  const showToast = (message) => {
    const toast = $('#toast')
    toast.textContent = message
    toast.style.display = 'block'
    clearTimeout(showToast.timer)
    showToast.timer = setTimeout(() => { toast.style.display = 'none' }, Math.min(9000, 2200 + String(message).length * 60))
  }

  const isAccessGranted = () => sessionStorage.getItem(CONFIG.ACCESS_SESSION_KEY) === CONFIG.ACCESS_SESSION_VERSION

  const unlockAccess = () => {
    sessionStorage.setItem(CONFIG.ACCESS_SESSION_KEY, CONFIG.ACCESS_SESSION_VERSION)
    document.body.classList.remove('access-locked')
  }

  const initAccessGate = () => {
    if (!CONFIG.ACCESS_GATE_ENABLED || window.vps.isVps()) {
      document.body.classList.remove('access-locked')
      return
    }

    if (isAccessGranted()) {
      document.body.classList.remove('access-locked')
      return
    }

    const form = $('#access-form')
    const username = $('#access-username')
    const password = $('#access-password')
    const error = $('#access-error')

    form.addEventListener('submit', e => {
      e.preventDefault()
      if (username.value.trim() === getAccessUsername() && password.value === getAccessPassword()) {
        error.textContent = ''
        unlockAccess()
        return
      }

      error.textContent = '账号或密码错误'
      password.value = ''
      password.focus()
    })

    username.value = ''
    password.value = ''
    username.focus()
  }

  const openAccessSettingsModal = () => {
    if (!CONFIG.ACCESS_GATE_ENABLED) return showToast('登录密码已关闭')

    $('#access-settings-username').value = getAccessUsername()
    $('#access-settings-password').value = ''
    $('#access-settings-password-confirm').value = ''
    openModal('access-settings-modal')
    $('#access-settings-username').focus()
  }

  const saveAccessSettings = () => {
    const username = $('#access-settings-username').value.trim()
    const password = $('#access-settings-password').value
    const confirmPassword = $('#access-settings-password-confirm').value

    if (!username) return showToast('请输入登录用户名')
    if (password || confirmPassword) {
      if (password.length < 3) return showToast('新密码至少 3 位')
      if (password !== confirmPassword) return showToast('两次输入的新密码不一致')
    }

    setAccessCredentials(username, password)
    closeAllModals()
    showToast('登录设置已保存')
  }

  const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')

  const formatDateTime = (value) => {
    if (!value) return '-'
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return String(value)

    const pad = number => String(number).padStart(2, '0')
    return [
      date.getFullYear(),
      pad(date.getMonth() + 1),
      pad(date.getDate())
    ].join('-') + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  }

  const copyText = async (value, label = '内容') => {
    const text = String(value || '')
    if (!text) return showToast(`没有可复制的${label}`)

    try {
      await navigator.clipboard.writeText(text)
    } catch (err) {
      const input = document.createElement('textarea')
      input.value = text
      input.style.position = 'fixed'
      input.style.left = '-9999px'
      document.body.appendChild(input)
      input.select()
      document.execCommand('copy')
      input.remove()
    }

    showToast(`${label}已复制`)
  }

  const normalizeItem = (item) => ({
    id: item.id ?? null,
    lastRefreshAt: item.lastRefreshAt || null,
    refreshStatus: item.refreshStatus || null,
    refreshError: item.refreshError || null,
    email: item.email || '',
    password: item.password || '',
    clientId: item.clientId || '',
    refreshToken: item.refreshToken || '',
    group: item.group || CONFIG.DEFAULT_GROUP,
    status: ['未用','已用','异常'].includes(item.status) ? item.status : '未用',
    note: item.note || ''
  })

  // 分组内判重：同邮箱在不同分组各留一份，键是（分组，规范化邮箱）
  const emailRecordKey = item => JSON.stringify([item.group || CONFIG.DEFAULT_GROUP, item.email.trim().toLowerCase()])

  const deduplicateEmailItems = items => {
    const unique = new Map()
    for (const item of items) {
      const key = emailRecordKey(item)
      if (item.email.trim()) unique.set(key, item)
    }
    return [...unique.values()]
  }

  function backupLegacyStorage() {
    const storage = window.localStorage
    const key = 'mailPreMigrationBackupV1'
    if (storage.getItem(key) || !storage.getItem(CONFIG.STORAGE_KEY)) return
    const backup = JSON.stringify({createdAt:new Date().toISOString(),emailData:storage.getItem(CONFIG.STORAGE_KEY),emailGroups:storage.getItem(CONFIG.GROUP_KEY)})
    storage.setItem(key, backup)
    if (storage.getItem(key) !== backup) throw new Error('迁移前备份失败，已停止升级')
    alert('升级前的原始邮箱和分组已备份到 localStorage：'+key+'。邮箱将按分组和地址去重，请核对并及时导出加密备份。')
  }

  const loadStoreState = async () => {
    if (!window.vps.isVps()) {
      state.storeMode = 'browser'
      backupLegacyStorage()
      state.emailData = JSON.parse(localStorage.getItem(CONFIG.STORAGE_KEY) || '[]').map(normalizeItem)
      state.groups = JSON.parse(localStorage.getItem(CONFIG.GROUP_KEY) || '[]')
      return
    }
    try {
      const response = await fetch(CONFIG.STORE_STATE_API, { cache: 'no-store' })
      if (!response.ok) throw new Error(`store api ${response.status}`)

      const data = await response.json()
      state.revision = data.revision
      state.storeMode = 'server'
      state.emailData = Array.isArray(data.emails) ? data.emails.map(normalizeItem) : []
      state.groups = Array.isArray(data.groups) && data.groups.length ? data.groups : [CONFIG.DEFAULT_GROUP]

      return
    } catch (err) {
      throw err
    }
  }

  const normalizeStorage = () => {
    const data = getEmailData().map(normalizeItem)
    const groups = new Set(getGroups())
    data.forEach(item => groups.add(item.group || CONFIG.DEFAULT_GROUP))
    if (state.storeMode === 'server') {
      state.emailData = data
      state.groups = [...groups]
      return
    }
    setEmailData(deduplicateEmailItems(data))
    setGroups([...groups])
  }

  const fillSelect = (select, groups, options = {}) => {
    const { includeAll = false, value } = options
    select.innerHTML = [
      includeAll ? '<option value="all">全部分组</option>' : '',
      ...groups.map(group => `<option value="${escapeHtml(group)}">${escapeHtml(group)}</option>`)
    ].join('')
    if (value) select.value = value
  }

  const syncImportGroup = group => {
    $('#import-group').value = group
    $('#paste-import-group').value = group
    localStorage.setItem(CONFIG.IMPORT_GROUP_KEY, group)
  }

  const refreshGroupControls = (preferred = $('#import-group').value) => {
    const groups = getGroups()
    const group = preferred || localStorage.getItem(CONFIG.IMPORT_GROUP_KEY)
    fillSelect($('#import-group'), groups)
    fillSelect($('#paste-import-group'), groups)
    syncImportGroup(groups.includes(group) ? group : CONFIG.DEFAULT_GROUP)
    const target = $('#merge-target')
    fillSelect(target, groups, { value: groups.includes(target.value) ? target.value : CONFIG.DEFAULT_GROUP })
    fillSelect($('#group-filter'), groups, { includeAll: true, value: state.groupFilter })
    fillSelect($('#move-target-group'), groups, { value: CONFIG.DEFAULT_GROUP })
  }

  const getFilteredData = () => {
    const kw = state.searchKeyword.toLowerCase()
    return getEmailData()
      .map((item, index) => ({ ...normalizeItem(item), index }))
      .filter(item => state.groupFilter === 'all' || item.group === state.groupFilter)
      .filter(item => !kw || [item.email,item.note,item.status].some(v => v.toLowerCase().includes(kw)))
      .filter(item => !state.healthFilter || health(item) === state.healthFilter)
  }

  const selectedVisibleIndexes = () => {
    const visible = new Set(getFilteredData().map(item => String(item.index)))
    return state.selectedItems.filter(index => visible.has(index))
  }

  const updateBatchButtons = () => {
    $('#clear-selected').disabled = !state.selectedItems.length
    $('#clear-selected').textContent = `已勾选 ${state.selectedItems.length} · 清空`
    const count = selectedVisibleIndexes().length
    $('#batch-move-btn').disabled = count === 0
    $('#batch-delete-btn').disabled = count === 0
    // 手机端：没勾选时批量条完全不占位，勾选后才浮出来（CSS 看这个 class）
    document.body.classList.toggle('has-selection', count > 0)
    const batchCount = $('#batch-count'); if (batchCount) batchCount.textContent = `已选 ${count}`
  }

  const renderTable = () => {
    renderSidebar()
    const tbody = $('#email-table tbody')
    const filtered = getFilteredData()
    state.currentPage = Math.min(state.currentPage, Math.max(1, Math.ceil(filtered.length / state.itemsPerPage)))
    const start = (state.currentPage - 1) * state.itemsPerPage
    const pageData = filtered.slice(start, start + state.itemsPerPage)

    $('#record-count').textContent = `${filtered.length} 条`

    if (pageData.length === 0) {
      tbody.innerHTML = getEmailData().length
        ? '<tr><td colspan="8" class="empty"><div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><p>没有符合条件的邮箱</p><button class="btn" data-action="clear-filters">清除筛选</button></div></td></tr>'
        : '<tr><td colspan="8" class="empty"><div class="empty-state"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg><p>还没有邮箱，导入后就能在这里接码</p><button class="btn btn-primary" data-action="empty-import">导入邮箱</button></div></td></tr>'
      renderPagination()
      updateSelectAllState()
      updateBatchButtons()
      return
    }

    tbody.innerHTML = pageData.map((item, i) => `
      <tr data-index="${item.index}">
        <td class="check-col"><input type="checkbox" data-index="${item.index}" ${state.selectedItems.includes(String(item.index)) ? 'checked' : ''}></td>
        <td class="seq-cell"><span class="status-dot ${health(item)}" title="${healthLabel[health(item)]}">●</span></td>
        <td class="cell-email" title="${escapeHtml(item.email)}">
          <div class="copy-cell">
            <button type="button" class="email-open" data-action="inbox" title="查看此账号的所有邮件">${escapeHtml(item.email)}</button>
            <button class="copy-btn" data-action="copy-email" title="复制邮箱">▣</button>
          </div>
          <small class="refresh-state ${item.refreshStatus === 'failed' ? 'failed' : ''}" title="${escapeHtml(item.refreshError)}">
            ${item.lastRefreshAt ? (item.refreshStatus === 'failed' ? '刷新失败' : '刷新成功') + ' · ' + new Date(item.lastRefreshAt).toLocaleString() : '尚未刷新'}
          </small>
        </td>
        <td class="cell-password" data-label="密码">
          <div class="copy-cell">
            <span class="masked-password">••••••••</span><button class="copy-btn" data-action="eye" aria-label="显示或隐藏密码">◉</button>
            <button class="copy-btn" data-action="copy-password" title="复制密码">▣</button>
          </div>
        </td>
        <td class="tag-cell" data-label="分组"><span class="tag">${escapeHtml(item.group)}</span></td>
        <td class="cell-status" data-label="标记"><select class="row-status" aria-label="标记">${['未用','已用','异常'].map(v => `<option ${v === item.status ? 'selected' : ''}>${v}</option>`).join('')}</select></td><td class="cell-note" data-label="备注" title="${escapeHtml(item.note)}">${item.note ? escapeHtml(item.note) : '<span class="note-empty">暂无备注</span>'}</td>
        <td class="cell-actions">
          <div class="actions">
            <button class="link-btn" data-action="inbox">查看邮件</button>
            <details><summary>更多</summary><button class="link-btn" data-action="note">备注</button>
            <button class="link-btn" data-action="compose">写邮件</button>
            <button class="link-btn" data-action="move">移动</button>
            <button class="link-btn danger" data-action="delete">删除</button></details>
          </div>
        </td>
      </tr>
    `).join('')

    renderPagination()
    updateSelectAllState()
    updateBatchButtons()
  }

  const updateSelectAllState = () => {
    const selectAll = $('#select-all')
    const indexes = getFilteredData().map(item => String(item.index))
    const selected = indexes.filter(index => state.selectedItems.includes(index))
    selectAll.checked = indexes.length > 0 && selected.length === indexes.length
    selectAll.indeterminate = selected.length > 0 && selected.length < indexes.length
  }

  const renderPageButtons = (container, currentPage, totalPages) => {
    if (totalPages <= 1) {
      container.innerHTML = ''
      return
    }

    const pageButton = page => `<button type="button" class="${page === currentPage ? 'active' : ''}" data-page="${page}" aria-label="第 ${page} 页" ${page === currentPage ? 'aria-current="page"' : ''}>${page}</button>`
    const visiblePages = new Set([1, totalPages])
    for (let page = Math.max(1, currentPage - 1); page <= Math.min(totalPages, currentPage + 1); page++) {
      visiblePages.add(page)
    }

    let html = `<button type="button" ${currentPage === 1 ? 'disabled' : ''} data-page="${currentPage - 1}" aria-label="上一页">‹</button>`
    let previousPage = 0
    for (const page of [...visiblePages].sort((a, b) => a - b)) {
      if (previousPage && page - previousPage === 2) html += pageButton(previousPage + 1)
      else if (previousPage && page - previousPage > 2) html += '<span class="pagination-ellipsis" aria-hidden="true">…</span>'
      html += pageButton(page)
      previousPage = page
    }
    html += `<button type="button" ${currentPage === totalPages ? 'disabled' : ''} data-page="${currentPage + 1}" aria-label="下一页">›</button>`
    container.innerHTML = html
  }

  const renderPagination = () => {
    const total = getFilteredData().length
    const totalPages = Math.max(1, Math.ceil(total / state.itemsPerPage))
    $('#pagination-info').textContent = `共 ${total} 条`
    renderPageButtons($('#pagination-btns'), state.currentPage, totalPages)
  }

  const parseCsv = text => {
    const rows = []
    let row = []
    let field = ''
    let quoted = false
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (quoted && ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"' && (quoted || !field)) {
        quoted = !quoted
      } else if (!quoted && (ch === ',' || ch === '\r' || ch === '\n')) {
        row.push(field)
        field = ''
        if (ch !== ',') {
          rows.push(row)
          row = []
          if (ch === '\r' && text[i + 1] === '\n') i++
        }
      } else {
        field += ch
      }
    }
    if (quoted) return []
    rows.push([...row, field])
    if (rows[0][0] === '邮箱' && rows[0][1] === '密码') rows.shift()
    return rows
  }

  const parseImportText = (text, delimiter, group, mode = 'original', csv = false) => {
    const looksLikeRefreshToken = (value) => { const token = String(value || '').trim(); return !!token && (token.length > 80 || token.includes('.') || token.includes('!')) }
    text = String(text).replace(/^\uFEFF/, '')
    const isCsv = csv || delimiter === ',' || /^"?邮箱"?,\s*"?密码"?,/.test(text)
    let rows
    if (isCsv) rows = parseCsv(text)
    else rows = text.split(/\r\n|\r|\n/).map(line => {
      let fields = line.split(delimiter)
      // 卖家文件常混用分隔符：本行没有设定分隔符时，按行探测常见分隔符，别整行丢掉
      if (fields.length < 2 && line.includes('@')) for (const d of ['\t','----','|','---',';']) { if (d !== delimiter && line.includes(d)) { fields = line.split(d); break } }
      return fields
    })
    const report = { rows: 0, valid: 0, blank: 0, tooFew: 0, missingEmail: 0, missingCredential: 0 }
    const items = []
    for (let fields of rows) {
      if (!fields.some(v => String(v).trim())) { report.blank++; continue }
      report.rows++
      if (!isCsv) fields = fields.map((v,i) => i >= 5 ? v : v.trim())
      if (fields.length < 2) { report.tooFew++; continue }
      const [email, password, third = '', fourth = '', fifth = ''] = fields
      if (!email) { report.missingEmail++; continue }
      const grouped = fields.length >= 6, original = grouped && fifth.trim()
      const note = grouped ? fields.slice(5).join(isCsv ? ',' : delimiter) : fifth
      let clientId = third, refreshToken = fourth
      if (!grouped && fields.length >= 4 && looksLikeRefreshToken(third) && !looksLikeRefreshToken(fourth)) { refreshToken = third; clientId = fourth }
      // 有 RT/ClientId 的记录即使密码为空也是可用记录，以前直接丢
      if (!password && !refreshToken && !clientId) { report.missingCredential++; continue }
      items.push({ email, password, clientId, refreshToken, note, group: mode === 'original' && original ? original : group })
    }
    report.valid = items.length
    items.report = report
    return items
  }

  const appendImportedItems = async (items) => {
    const report = items.report || { rows: items.length, valid: items.length, blank: 0, tooFew: 0, missingEmail: 0, missingCredential: 0 }
    const validCount = items.filter(i => i.email?.trim() && (i.password?.trim() || i.refreshToken || i.clientId)).length
    const importedEmails = deduplicateEmailItems(items
      .filter(item => typeof item.email === 'string' && item.email.trim() && (item.password?.trim() || item.refreshToken || item.clientId))
      .map(item => ({
        email: item.email.trim(), password: item.password,
        clientId: item.clientId || '', refreshToken: item.refreshToken || '',
        note: item.note || '', group: item.group || CONFIG.DEFAULT_GROUP
      })))
    if (!importedEmails.length) return showToast(`读到 ${report.rows} 行，没有有效记录：字段不足/分隔符不对 ${report.tooFew}，缺邮箱 ${report.missingEmail}，密码和 Token 都空 ${report.missingCredential}`)
    try {
      let addedCount = 0
      let overwrittenCount = 0
      if (state.storeMode === 'server') {
        await enqueueStoreWrite(async () => {
          const response = await fetch(CONFIG.STORE_EMAILS_API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ importedEmails })
          })
          if (!response.ok) throw new Error(`store api ${response.status}`)
          const saved = await response.json()
          if (!Array.isArray(saved.emails) || !Array.isArray(saved.groups)) throw new Error('无效的导入响应')
          state.emailData = deduplicateEmailItems(saved.emails.map(normalizeItem))
          state.groups = saved.groups
          state.revision = saved.revision
          addedCount = saved.addedCount
          overwrittenCount = saved.overwrittenCount
        })
      } else {
        const data = new Map(deduplicateEmailItems(getEmailData().map(normalizeItem)).map(item => [emailRecordKey(item), item]))
        for (const item of importedEmails) {
          const key = emailRecordKey(item)
          if (data.has(key)) overwrittenCount++
          else addedCount++
          data.set(key, normalizeItem(item))
        }
        setEmailData([...data.values()])
        setGroups([...getGroups(), ...importedEmails.map(item => item.group)])
      }
      state.selectedItems = []
      // 导入后清筛选：记录数是筛选后数字，留着旧分组/健康/搜索筛选会让用户以为没导全
      state.groupFilter = 'all'; state.healthFilter = ''; state.searchKeyword = ''
      if (typeof document !== 'undefined') { const q = $('#search-input'); if (q) q.value = '' }
      refreshGroupControls()
      state.currentPage = 1
      renderTable()
      const dupes = validCount - importedEmails.length
      const bad = []
      if (report.tooFew) bad.push(`字段不足/分隔符不对 ${report.tooFew}`)
      if (report.missingEmail) bad.push(`缺邮箱 ${report.missingEmail}`)
      if (report.missingCredential) bad.push(`密码和 Token 都空 ${report.missingCredential}`)
      const summary = `读到 ${report.rows} 行，有效 ${validCount} 条` + (dupes ? `，文件内同组重复 ${dupes} 条（保留最后一条，跨组同邮箱各留一份）` : '') + (bad.length ? `，无效跳过 ${report.rows - validCount} 条（${bad.join('、')}）` : '') + `。新增 ${addedCount} 条，覆盖已有 ${overwrittenCount} 条，库里共 ${getEmailData().length} 条`
      if (typeof alert !== 'undefined' && (dupes || bad.length)) alert('导入对账\n\n' + summary)
      showToast(summary)
    } catch (err) {
      console.error('Import emails failed:', err)
      showToast(/quota|QuotaExceeded/i.test(err.name + err.message) ? '浏览器存储空间不足，导入没保存。请先导出备份，再分批导入或改用 VPS' : '导入失败，请重试')
    }
  }

  const importFromFile = (file) => {
    const delimiter = $('#import-delimiter').value.trim()
    const group = $('#import-group').value || CONFIG.DEFAULT_GROUP
    const csv = /\.csv$/i.test(file.name)
    const mode = $('#import-mode').value
    if (!csv && !delimiter) return showToast('请输入分隔符')

    const reader = new FileReader()
    reader.onload = (e) => appendImportedItems(parseImportText(e.target.result, delimiter, group, mode, csv))
    reader.readAsText(file)
  }

  const downloadTxt = (lines, fileName) => {
    const csv = fileName.endsWith('.csv')
    const blob = new Blob([lines.join(csv ? '\r\n' : '\n')], { type: csv ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const getFilterEmailStats = (text) => {
    const matches = String(text || '').match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []
    const normalized = matches.map(email => email.toLowerCase())
    const emails = [...new Set(normalized)]
    return { emails, total: normalized.length, duplicateCount: normalized.length - emails.length }
  }

  const parseFilterEmails = text => getFilterEmailStats(text).emails

  const matchFilteredEmails = (requestedEmails) => {
    const dataByEmail = new Map()
    getEmailData().forEach(item => {
      const normalized = normalizeItem(item)
      const key = normalized.email.trim().toLowerCase()
      // 同邮箱可能在多个分组各有一份，筛选导出要全带上
      if (key) dataByEmail.set(key, [...(dataByEmail.get(key) || []), normalized])
    })

    const matched = []
    const missingEmails = []
    requestedEmails.forEach(email => {
      const items = dataByEmail.get(email)
      if (items) matched.push(...items)
      else missingEmails.push(email)
    })
    return { matched, missingEmails }
  }

  const updateFilterExportSummary = () => {
    const stats = getFilterEmailStats($('#filter-export-emails').value)
    const { matched, missingEmails } = matchFilteredEmails(stats.emails)
    $('#filter-export-summary').textContent = `已识别 ${stats.emails.length} 个邮箱，可导出 ${matched.length} 条，未找到 ${missingEmails.length} 个${stats.duplicateCount ? `，去重 ${stats.duplicateCount} 个` : ''}`
  }

  const openFilterExportModal = () => {
    if (!getEmailData().length) return showToast('暂无可筛选的邮箱数据')
    $('#filter-export-emails').value = ''
    updateFilterExportSummary()
    openModal('filter-export-modal')
    $('#filter-export-emails').focus()
  }

  const exportFilteredEmails = async () => {
    if (!await window.vps.validateSession()) return
    const requestedEmails = parseFilterEmails($('#filter-export-emails').value)
    if (!requestedEmails.length) return showToast('请输入要筛选的邮箱地址')

    const { matched, missingEmails } = matchFilteredEmails(requestedEmails)

    const lines = matched.map(item => [
      item.email,
      item.password,
      item.clientId,
      item.refreshToken
    ].join('----'))
    if (missingEmails.length) {
      if (lines.length) lines.push('', '-------------------')
      lines.push(`未找到 ${missingEmails.length} 个邮箱：`, ...missingEmails)
    }
    const missingLabel = missingEmails.length ? `-未找到${missingEmails.length}个` : ''
    if (!warnTxtExport(matched, '----')) return
    downloadTxt(lines, `filtered-emails-${matched.length}条${missingLabel}-${new Date().toISOString().slice(0, 10)}.txt`)
    closeAllModals()
    showToast(missingEmails.length
      ? `已导出 ${matched.length} 条，${missingEmails.length} 个未找到的邮箱已附在 TXT 末尾`
      : `已导出 ${matched.length} 条邮箱数据`)
  }

  const warnTxtExport = (rows, delimiter, count = 6) => {
    const unsafe = rows.some(item => [item.email,item.password,item.clientId,item.refreshToken,item.group,item.note].slice(0,count).some(v => String(v).includes(delimiter) || /[\r\n]/.test(String(v))))
    return !unsafe || confirm('检测到字段含分隔符或换行，TXT 再导入会错位或丢失数据。建议取消并选择 CSV 导出。仍导出 TXT？')
  }

  const exportRows = (items, selected, group, scope, format, delimiter) => {
    const checked = new Set(selected)
    const rows = items.filter((item, index) => {
      if (scope === 'selected') return checked.has(String(index))
      return scope === 'all' || item.group === group
    })
    const csv = format === 'csv'
    const lines = rows.map(item => {
      const fields = [item.email, item.password, item.clientId, item.refreshToken, item.group, item.note]
      if (!csv) return fields.slice(0, Number(format)).join(delimiter)
      return fields.map(value => '"' + value.replace(/"/g, '""') + '"').join(',')
    })
    if (csv && lines.length) lines.unshift('邮箱,密码,ClientID,RefreshToken,分组,备注')
    return lines
  }

  const exportData = () => {
    const count = state.selectedItems.length
    const group = state.groupFilter
    $('#scope-selected').textContent = `已勾选（${count}）`
    $('#scope-selected').disabled = !count
    $('#scope-group').disabled = group === 'all'
    $('#scope-group').textContent = group === 'all' ? '当前分组（请先选择分组）' : `当前分组（${group}）`
    $('#export-mark-used').checked = false
    $('#export-scope').value = count ? 'selected' : group === 'all' ? 'all' : 'group'
    openModal('export-modal')
  }

  const confirmExport = async () => {
    if (!await window.vps.validateSession()) return
    const scope = $('#export-scope').value
    const format = $('#export-format').value
    const delimiter = $('#export-delimiter').value
    const csv = format === 'csv'
    if (!csv && !delimiter) return showToast('请输入分隔符')
    const lines = exportRows(getEmailData(), state.selectedItems, state.groupFilter, scope, format, delimiter)
    if (!lines.length) return showToast('暂无可导出的邮箱')
    if (!csv && !warnTxtExport(getEmailData().filter((item,index) => scope==='all' || scope==='group' && item.group===state.groupFilter || scope==='selected' && state.selectedItems.includes(String(index))), delimiter, Number(format))) return
    const label = scope === 'group' ? '分组-' + state.groupFilter.replace(/[\\/:*?"<>|]/g, '_') : scope === 'all' ? '全部' : '已勾选'
    downloadTxt(lines, `emails-${label}-${new Date().toISOString().slice(0, 10)}.${csv ? 'csv' : 'txt'}`)
    if ($('#export-mark-used').checked) { const selected=new Set(state.selectedItems); const saved = await setEmailData(getEmailData().map((item,index) => (scope==='all' || scope==='group' && item.group===state.groupFilter || scope==='selected' && selected.has(String(index))) ? {...item,status:'已用'} : item)); if (saved === false) return showToast('文件已导出，标记保存失败，请刷新核对'); renderTable() }
    closeAllModals()
    showToast(`已导出 ${lines.length - Number(csv)} 条邮箱数据`)
  }

  const deleteByIndexes = async (indexes) => {
    const selected = new Set(indexes.map(Number))
    const data = getEmailData().filter((_, index) => !selected.has(index))
    if (await setEmailData(data) === false) return false
    state.selectedItems = []
    renderTable()
  }

  const getRefreshTargetIndexes = () => {
    const selected = selectedVisibleIndexes()
    if (selected.length) return selected.map(Number)
    return getFilteredData().map(item => item.index)
  }

  const openRefreshTokenModal = () => {
    const indexes = getRefreshTargetIndexes()
    if (!indexes.length) return showToast('当前没有可刷新的邮箱')
    state.activeRefreshIndexes = indexes
    $('#refresh-token-count').textContent = indexes.length
    openModal('refresh-token-modal')
  }

  const refreshOneToken = async (mail) => {
    if (!mail.clientId || !mail.refreshToken) {
      throw new Error('缺少 Client ID 或 Refresh Token')
    }

    const response = await fetch(CONFIG.REFRESH_TOKEN_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: mail.id,
        email: mail.email,
        client_id: mail.clientId,
        refresh_token: mail.refreshToken,
        password: getPassword()
      })
    })

    if (!response.ok) {
      const err = await response.json().catch(() => ({}))
      const error = new Error(err.error || `刷新失败: ${response.status}`)
      error.status = err.refreshStatus ? 502 : response.status
      error.lastRefreshAt = err.lastRefreshAt
      throw error
    }

    const data = await response.json()
    mail.lastRefreshAt = data.lastRefreshAt || new Date().toISOString()
    mail.refreshStatus = 'success'
    mail.refreshError = ''
    return data.refresh_token || mail.refreshToken
  }

  const executeBatchRefreshTokens = async () => {
    const indexes = state.activeRefreshIndexes.map(Number)
    if (!indexes.length) return closeAllModals()

    closeAllModals()
    showLoading()

    const data = getEmailData().map(normalizeItem)
    let success = 0
    let failed = 0
    let authFailed = false
    let conflict = false

    for (const index of indexes) {
      const item = data[index]
      if (!item) continue

      try {
        const oldToken = item.refreshToken
        item.refreshToken = await refreshOneToken(item)
        // 微软刷新会轮换 RT：跨组副本若凭据完全相同，不同步就会拿旧 RT 刷失败。
        // 只同步同邮箱+同 ClientId+同旧 RT 的副本，标记/备注等仍各管各的。
        for (const copy of data) if (copy !== item && copy.email.trim().toLowerCase() === item.email.trim().toLowerCase()
          && copy.clientId === item.clientId && copy.refreshToken === oldToken) {
          copy.refreshToken = item.refreshToken
          copy.lastRefreshAt = item.lastRefreshAt
          copy.refreshStatus = item.refreshStatus
          copy.refreshError = item.refreshError
        }
        success++
      } catch (err) {
        if (err.status === 401) {
          authFailed = true
          break
        }
        if (err.status === 409) conflict = true
        else {
          item.lastRefreshAt = err.lastRefreshAt || new Date().toISOString()
          item.refreshStatus = 'failed'
          item.refreshError = err.message
        }
        failed++
        console.error(`刷新 ${item.email} Token 失败:`, err)
      }
    }

    if (state.storeMode === 'server') state.emailData = data
    else setEmailData(data)
    state.selectedItems = []
    state.activeRefreshIndexes = []
    renderTable()
    hideLoading()

    if (authFailed) {
      showToast(AUTH_ERROR_MESSAGE)
    } else if (conflict) {
      showToast(`成功 ${success} 个，失败 ${failed} 个。存在并发刷新或凭据变更，请重新加载页面`)
    } else if (failed > 0) {
      showToast(`刷新完成：成功 ${success} 个，失败 ${failed} 个`)
    } else {
      showToast(`刷新成功：共 ${success} 个`)
    }
  }

  let composeAccount = null

  const openComposeModal = (item) => {
    const missing = ['email', 'clientId', 'refreshToken'].filter(key => !item[key].trim())
    if (missing.length) return showToast(`无法发信，账号缺少 ${missing.join('、')}`)

    composeAccount = item
    const form = $('#compose-form')
    form.reset()
    form.elements.sender.value = item.email
    form.elements.sendPassword.value = localStorage.getItem(CONFIG.SEND_PASSWORD_KEY) || ''
    $('#compose-error').textContent = ''
    openModal('compose-modal')
    form.elements.to.focus()
  }

  const sendMail = async (event) => {
    event.preventDefault()
    const button = $('#compose-send')
    if (button.disabled || !composeAccount) return

    const form = event.currentTarget
    const { to, cc, subject, body, format, sendPassword } = form.elements
    const error = $('#compose-error')
    const invalid = (field, message) => {
      error.textContent = message
      field.focus()
    }
    for (const [field, label] of [[to, '收件人'], [cc, '抄送']]) {
      field.value = field.value.replace(/[，；;]/g, ',')
      if (!field.value && field === cc) continue
      if (!field.checkValidity() || field.value.split(',').some(addr => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr.trim()))) {
        return invalid(field, `请填写有效的${label}邮箱地址，多个地址用逗号分隔`)
      }
    }
    if (!subject.value.trim()) return invalid(subject, '请填写主题')
    if (!body.value.trim()) return invalid(body, '请填写正文')

    const payload = {
      email: composeAccount.email,
      client_id: composeAccount.clientId,
      refresh_token: composeAccount.refreshToken,
      to: to.value,
      cc: cc.value || undefined,
      subject: subject.value.trim(),
      [format.value]: body.value,
      send_password: sendPassword.value || undefined
    }

    error.textContent = ''
    button.disabled = true
    button.textContent = '发送中…'
    form.querySelector('fieldset').disabled = true
    try {
      localStorage.setItem(CONFIG.SEND_PASSWORD_KEY, sendPassword.value)
      const response = await fetch(CONFIG.SEND_MAIL_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
      const data = await response.json()
      if (!response.ok || data.error) {
        throw new Error([data.error, data.details].filter(Boolean).join('：') || `HTTP ${response.status}`)
      }
      closeAllModals()
      form.reset()
      composeAccount = null
      showToast('邮件发送成功')
    } catch (err) {
      error.textContent = `发送失败：${err.message}`
    } finally {
      button.disabled = false
      button.textContent = '发送'
      form.querySelector('fieldset').disabled = false
    }
  }

  const refreshRank = item => {
    if (!item.refreshToken) return -Infinity
    return item.refreshStatus === 'success' && Date.parse(item.lastRefreshAt) || 0
  }

  // 移动/删组把记录搬进已有同邮箱的分组时，同组只能留一份：
  // 保留刷新更新的那份，打平保留目标组原有的，丢掉的条数要告诉用户，不能静默吞。
  const resolveGroupCollisions = (items, movedIndexes) => {
    const moved = new Set(movedIndexes)
    const result = []
    const at = new Map()
    let dropped = 0
    items.forEach((item, index) => {
      const key = emailRecordKey(item)
      if (!item.email.trim() || !at.has(key)) { at.set(key, result.length); result.push({item, moved: moved.has(index)}); return }
      dropped++
      const current = result[at.get(key)]
      const incomingWins = refreshRank(item) > refreshRank(current.item)
        || (refreshRank(item) === refreshRank(current.item) && current.moved && !moved.has(index))
      if (incomingWins) result[at.get(key)] = {item, moved: moved.has(index)}
    })
    return {data: result.map(entry => entry.item), dropped}
  }

  const openMoveModal = (indexes) => {
    state.activeMoveIndexes = indexes.map(String)
    $('#move-count').textContent = `将移动 ${state.activeMoveIndexes.length} 个邮箱`
    openModal('move-modal')
  }

  const moveActiveItems = () => {
    const target = $('#move-target-group').value
    const selected = new Set(state.activeMoveIndexes.map(Number))
    const items = getEmailData().map((item, index) => selected.has(index) ? { ...normalizeItem(item), group: target } : normalizeItem(item))
    const {data, dropped} = resolveGroupCollisions(items, selected)
    setEmailData(data)
    state.selectedItems = []
    closeAllModals()
    renderTable()
    showToast(dropped ? `移动成功，目标组已有同邮箱 ${dropped} 条，已保留刷新更新的一份` : '移动成功')
  }

  const mergeGroups = async source => {
    const target = $('#merge-target').value
    const groups = getGroups()
    if (source === target) return showToast('请选择其他合并目标')
    if (groups.length < 2) return showToast('没有其他分组可合并')
    const involved = new Set(source ? [source, target] : groups)
    const result = []
    const indexes = new Map()
    let count = 0
    let moved = 0
    for (const item of getEmailData()) {
      if (!involved.has(item.group)) {
        result.push(item)
        continue
      }
      count++
      if (item.group !== target) moved++
      const next = { ...item, group: target }
      const key = emailRecordKey(next)
      if (!indexes.has(key)) {
        indexes.set(key, result.length)
        result.push(next)
      } else {
        const index = indexes.get(key)
        if (refreshRank(next) > refreshRank(result[index])) result[index] = next
      }
    }

    const summary = `${involved.size} 个分组共 ${count} 条（含目标组），迁入 ${moved} 条，同邮箱去重 ${count - indexes.size} 条，目标组保留 ${indexes.size} 条`
    const from = source ? `「${source}」` : '全部分组'
    if (!window.confirm(`确认将${from}合并到「${target}」？\n${summary}。\n源分组将删除，默认分组始终保留。此操作无法撤销。`)) return

    if (await saveInventory(result, groups.filter(group => !involved.has(group) || group === target)) === false) return showToast('合并保存失败，源分组未删除，请刷新核对')
    if (involved.has(state.groupFilter)) state.groupFilter = target
    refreshGroupControls()
    renderGroupList()
    renderTable()
    showToast(`合并完成：${summary}`)
  }

  const renderGroupList = () => {
    const groups = getGroups()
    const counts = getEmailData().reduce((acc, item) => {
      const group = normalizeItem(item).group
      acc[group] = (acc[group] || 0) + 1
      return acc
    }, {})

    $('#group-total-count').textContent = groups.length
    $('#group-list').innerHTML = groups.map(group => `
      <div class="group-row" data-group="${escapeHtml(group)}">
        <div class="group-folder">▱</div>
        <div class="group-main">
          <strong>${escapeHtml(group)}${group === CONFIG.DEFAULT_GROUP ? '<span class="default-badge">默认</span>' : ''}</strong>
          <small>${counts[group] || 0} 条邮箱记录</small>
        </div>
        <div class="group-actions">
          <button class="link-btn" data-action="merge-group" title="合并到上方所选分组">合并到所选组</button>
          <button class="group-icon-btn" data-action="rename-group" title="编辑分组">⌑</button>
          ${group === CONFIG.DEFAULT_GROUP ? '' : '<button class="group-icon-btn danger" data-action="delete-group" title="删除分组">⌫</button>'}
        </div>
      </div>
    `).join('')
  }

  const addGroup = () => {
    const input = $('#new-group-name')
    const name = input.value.trim()
    if (!name) return showToast('请输入分组名称')
    if (getGroups().includes(name)) return showToast('分组已存在')
    setGroups([...getGroups(), name])
    input.value = ''
    $('#group-create').classList.add('collapsed')
    refreshGroupControls()
    renderGroupList()
    showToast('分组已新增')
  }

  const renameGroup = async () => {
    const oldName = state.activeRenameGroup
    const newName = $('#rename-group-name').value.trim()
    if (!oldName || !newName) return showToast('请输入分组名称')
    if (newName !== oldName && getGroups().includes(newName)) return showToast('分组已存在')

    const data = getEmailData().map(item => {
      const normalized = normalizeItem(item)
      return normalized.group === oldName ? { ...normalized, group: newName } : normalized
    })
    const groups = getGroups().map(group => group === oldName ? newName : group)

    if (await setEmailData(data) === false) return false
    if (await setGroups(groups) === false) return
    if (state.groupFilter === oldName) state.groupFilter = newName
    refreshGroupControls($('#import-group').value === oldName ? newName : undefined)
    renderGroupList()
    renderTable()
    closeAllModals()
    showToast('分组已更新')
  }

  const deleteGroup = async (group) => {
    const moved = new Set()
    const items = getEmailData().map((item, index) => {
      const normalized = normalizeItem(item)
      if (normalized.group !== group) return normalized
      moved.add(index)
      return { ...normalized, group: CONFIG.DEFAULT_GROUP }
    })
    const {data, dropped} = resolveGroupCollisions(items, moved)
    if (await setEmailData(data) === false) return false
    if (await setGroups(getGroups().filter(item => item !== group)) === false) return
    if (state.groupFilter === group) state.groupFilter = 'all'
    refreshGroupControls()
    renderGroupList()
    renderTable()
    showToast(dropped ? `分组已删除，邮箱已移动到默认分组，其中 ${dropped} 条与默认组同邮箱，已保留刷新更新的一份` : '分组已删除，邮箱已移动到默认分组')
  }

  let mailRequest = null, drawerMailLimit = 50
  const showMailSection = () => $('#mail-section').classList.add('active')

  const showAccountSection = () => {
    $('#mail-section').classList.remove('active')
    mailRequest?.abort()
    mailRequest = null
    stopDrawerOtp()
    state.currentMailAccount = null
    state.currentMailPage = 1
    state.mailData = []
  }

  const mailLimitSetting = () => { const v=localStorage.getItem(CONFIG.MAIL_LIMIT_KEY); return ['10','50','100','all'].includes(v)?v:'50' }
  const fetchMail = async (params, signal) => {
    let r
    try { r = await fetch(CONFIG.API_BASE, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(params), cache:'no-store', signal }) }
    catch (error) { if (signal?.aborted) throw error; throw new Error('网络请求没发出去，请检查连接后重试') }
    const text = await r.text()
    let d; try { d = JSON.parse(text) } catch {
      throw new Error(r.status===504||/timeout|timed out/i.test(text) ? '服务端取信超时，邮件多时先在设置里调小获取数量' : `服务端返回了非 JSON（HTTP ${r.status}），函数可能崩了或被平台截断`)
    }
    if (!r.ok) throw Object.assign(new Error(d.error || `请求失败: ${r.status}`), { code: d.code })
    return d
  }

  const loadMailList = (mail, mailbox, notify = false, limit = Math.min(200, Number(mailLimitSetting()) || 200)) => {
    // Open even when credentials are missing so the drawer can explain the failure.
    const opening = !$('#mail-section').classList.contains('active') || !state.currentMailAccount || emailRecordKey(state.currentMailAccount) !== emailRecordKey(mail)
    mailRequest?.abort()
    const request = new AbortController()
    mailRequest = request
    drawerMailLimit = Math.max(10, Math.min(200, limit))
    const refreshButton = $('#mail-refresh-btn')
    refreshButton.disabled = true
    refreshButton.classList.add('is-loading')
    $('#mail-load-more').hidden = true
    $('#mail-count').textContent = '正在取信…'
    state.currentMailAccount = mail
    state.currentMailbox = mailbox
    state.currentMailPage = 1
    state.mailData = []
    $('#mail-title').textContent = `${mail.email} 的邮件`
    $('#mail-subtitle').textContent = mailbox === 'Junk' ? '垃圾邮箱' : '收件箱'
    $('#mailbox-switch').value = mailbox
    showMailSection()
    if (opening) { $('#mail-section').scrollTop = 0; startDrawerOtp(mail) }
    $('#mail-pagination-btns').innerHTML = ''
    $('#mail-table tbody').innerHTML = '<tr><td colspan="4" class="empty">正在取信…</td></tr>'

    const params = {
      refresh_token: mail.refreshToken, client_id: mail.clientId, email: mail.email,
      mailbox, response_type: 'json', limit: drawerMailLimit, password: getPassword()
    }
    return Promise.resolve().then(() => {
      request.signal.throwIfAborted()
      if (!mail.refreshToken || !mail.clientId) throw new Error('该邮箱缺少 Client ID 或 Refresh Token')
      return fetchMail(params, request.signal)
    }).then(d => {
      if (request.signal.aborted || mailRequest !== request) return
      if (!Array.isArray(d)) throw new Error('邮件数据格式异常')
      state.mailData = [...d].sort((a,b)=>new Date(b.date)-new Date(a.date)).slice(0, drawerMailLimit)
      renderMailTable()
      $('#mail-count').textContent = `已加载 ${state.mailData.length} 封（最多 200 封）`
      $('#mail-load-more').hidden = state.mailData.length < drawerMailLimit || drawerMailLimit >= 200
      $('#mail-load-more').textContent = `加载更多（最多 ${Math.min(200, drawerMailLimit + 50)} 封）`
      if (notify) showToast(`刷新完成，共获取 ${state.mailData.length} 封邮件`)
    }).catch(err => {
      if (request.signal.aborted || mailRequest !== request) return
      state.mailData = []
      $('#mail-count').textContent = '取信失败，可点击刷新重试'
      $('#mail-pagination-btns').innerHTML = ''
      const td = document.createElement('td'); td.colSpan = 4; td.className = 'empty'
      td.textContent = '取信失败：' + (err.message || '未知错误') + '（点刷新重试）'
      const tr = document.createElement('tr'); tr.append(td); $('#mail-table tbody').replaceChildren(tr)
    }).finally(() => {
      if (mailRequest !== request) return
      refreshButton.disabled = false
      refreshButton.classList.remove('is-loading')
    })
  }

  const renderMailTable = () => {
    const tbody = $('#mail-table tbody')
    state.currentMailPage = Math.min(state.currentMailPage, Math.max(1, Math.ceil(state.mailData.length / CONFIG.MAIL_ITEMS_PER_PAGE)))
    const start = (state.currentMailPage - 1) * CONFIG.MAIL_ITEMS_PER_PAGE
    const pageData = state.mailData.slice(start, start + CONFIG.MAIL_ITEMS_PER_PAGE)

    if (!pageData.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty">暂无邮件</td></tr>'
      $('#mail-pagination-btns').innerHTML = ''
      return
    }

    tbody.innerHTML = pageData.map((item, i) => `
      <tr data-index="${start + i}">
        <td class="cell-from" data-label="发件人" title="${escapeHtml(item.send)}">${escapeHtml(item.send)}</td>
        <td class="cell-subject" title="${escapeHtml(item.subject)}">${escapeHtml(item.subject || '(无主题)')}</td>
        <td class="cell-date" data-label="日期" title="${escapeHtml(item.date)}">${escapeHtml(formatDateTime(item.date))}</td>
        <td>
          <div class="actions">
            <button class="link-btn" data-action="view">查看</button>
          </div>
        </td>
      </tr>
    `).join('')

    renderMailPagination()
  }

  const renderMailPagination = () => {
    const totalPages = Math.ceil(state.mailData.length / CONFIG.MAIL_ITEMS_PER_PAGE)
    renderPageButtons($('#mail-pagination-btns'), state.currentMailPage, totalPages)
  }

  const viewMailDetail = (index) => {
    const item = state.mailData[index]
    if (!item) return
    $('#mail-modal-title').textContent = item.subject || '(无主题)'
    $('#mail-modal-sender').textContent = item.send || '-'
    $('#mail-modal-date').textContent = formatDateTime(item.date)
    const content = $('#mail-modal-content')
    content.replaceChildren()
    const toggle = document.createElement('button')
    toggle.className = 'btn'
    toggle.textContent = '查看 HTML'
    let showHtml = false
    const renderBody = () => {
    content.replaceChildren()
    if (typeof item.html === 'string' && item.html) content.appendChild(toggle)
    if (showHtml && typeof item.html === 'string' && item.html) {
      const iframe = document.createElement('iframe')
      iframe.setAttribute('sandbox', '')
      iframe.setAttribute('referrerpolicy', 'no-referrer')
      iframe.srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' + item.html
      content.appendChild(iframe)
    } else {
      const pre = document.createElement('pre')
      pre.textContent = item.text || (typeof item.html === 'string' ? item.html.replace(/<[^>]*>/g, ' ') : '')
      pre.style.cssText = 'white-space:pre-wrap;word-wrap:break-word;margin:0;'
      content.appendChild(pre)
    }
    }
    toggle.onclick = () => { showHtml = !showHtml; toggle.textContent = showHtml ? '查看纯文本' : '查看 HTML'; renderBody() }
    renderBody()
    openModal('mail-modal')
  }

  const bindEvents = () => {
    $('#search-input').addEventListener('input', e => {
      state.searchKeyword = e.target.value.trim()
      state.currentPage = 1
      renderTable()
    })

    $('#group-filter').addEventListener('change', e => {
      state.groupFilter = e.target.value
      state.currentPage = 1
      state.selectedItems = []
      renderTable()
    })

    $('#per-page').addEventListener('change', e => {
      state.itemsPerPage = Number(e.target.value)
      state.currentPage = 1
      renderTable()
    })

    $('#mail-limit').addEventListener('change', e => {
      localStorage.setItem(CONFIG.MAIL_LIMIT_KEY, e.target.value)
    })

    $('#toolbar-password').addEventListener('input', e => setPassword(e.target.value.trim()))

    $('#select-all').addEventListener('change', e => {
      const indexes = getFilteredData().map(item => String(item.index))
      state.selectedItems = e.target.checked ? [...new Set([...state.selectedItems, ...indexes])] : state.selectedItems.filter(index => !indexes.includes(index))
      renderTable()
    })

    $('#email-table tbody').addEventListener('change', e => {
      if (e.target.classList.contains('row-status')) { const data=getEmailData().map(normalizeItem); data[Number(e.target.closest('tr').dataset.index)].status=e.target.value; Promise.resolve(setEmailData(data)).then(renderTable).catch(err=>showToast(err.message)); return }
      if (e.target.type !== 'checkbox') return
      const index = e.target.dataset.index
      state.selectedItems = e.target.checked ? [...new Set([...state.selectedItems, index])] : state.selectedItems.filter(item => item !== index)
      updateSelectAllState()
      updateBatchButtons()
    })

    $('#email-table tbody').addEventListener('click', e => {
      const btn = e.target.closest('button[data-action]')
      if (!btn) return
      if (btn.dataset.action === 'empty-import') return openModal('import-modal')
      if (btn.dataset.action === 'clear-filters') { state.searchKeyword=''; state.healthFilter=''; state.groupFilter='all'; state.selectedItems=[]; state.currentPage=1; $('#search-input').value=''; $('#group-filter').value='all'; return renderTable() }
      const index = Number(btn.closest('tr').dataset.index)
      const item = normalizeItem(getEmailData()[index])
      switch (btn.dataset.action) {
        case 'eye': { const el=btn.parentElement.querySelector('.masked-password'); el.textContent=el.textContent === '••••••••' ? item.password : '••••••••'; break }
        case 'copy-email':
          copyText(item.email, '邮箱')
          break
        case 'copy-password':
          copyText(item.password, '密码')
          break
        case 'note':
          state.activeNoteIndex = index
          $('#note-text').value = item.note || ''
          openModal('note-modal')
          break
        case 'compose':
          openComposeModal(item)
          break
        case 'inbox':
          loadMailList(item, 'INBOX')
          break
        case 'move':
          openMoveModal([index])
          break
        case 'delete':
          $('#delete-confirm-count').textContent = 1
          state.deleteIndex = index
          state.deleteMode = 'single'
          openModal('delete-confirm-modal')
          break
      }
    })

    $('#pagination-btns').addEventListener('click', e => {
      const btn = e.target.closest('button[data-page]')
      if (!btn || btn.disabled) return
      state.currentPage = Number(btn.dataset.page)
      renderTable()
    })

    $('#batch-delete-btn').addEventListener('click', () => {
      const indexes = selectedVisibleIndexes()
      if (!indexes.length) return showToast('请先选择邮箱')
      $('#delete-confirm-count').textContent = indexes.length
      state.deleteMode = 'selected'
      openModal('delete-confirm-modal')
    })

    $('#delete-confirm-submit').addEventListener('click', async () => {
      if (state.deleteMode === 'all') {
        if (await setEmailData([]) === false) return
        state.selectedItems = []
        state.currentPage = 1
        renderTable()
      } else {
        if (await deleteByIndexes(state.deleteMode === 'single' ? [state.deleteIndex] : selectedVisibleIndexes()) === false) return
      }
      closeAllModals()
      showToast('删除成功')
    })

    $('#batch-move-btn').addEventListener('click', () => {
      const indexes = selectedVisibleIndexes()
      if (!indexes.length) return showToast('请先选择邮箱')
      openMoveModal(indexes)
    })

    $('#move-confirm').addEventListener('click', moveActiveItems)
    $('#batch-refresh-token-btn').addEventListener('click', openRefreshTokenModal)
    $('#refresh-token-confirm').addEventListener('click', executeBatchRefreshTokens)

    $('#note-confirm').addEventListener('click', async () => {
      const data = getEmailData().map(normalizeItem)
      if (data[state.activeNoteIndex]) data[state.activeNoteIndex].note = $('#note-text').value.trim()
      if (await setEmailData(data) === false) return false
      closeAllModals()
      renderTable()
      showToast('备注已保存')
    })

    for (const prefix of ['', 'paste-']) {
      $(`#${prefix}import-group`).addEventListener('change', e => syncImportGroup(e.target.value))
      $(`#${prefix}import-mode`).addEventListener('change', e => {
        $('#import-mode').value = $('#paste-import-mode').value = e.target.value
      })
    }
    $('#paste-import-btn').addEventListener('click', () => openModal('paste-import-modal'))
    $('#paste-import-confirm').addEventListener('click', () => {
      const delimiter = $('#import-delimiter').value.trim()
      const group = $('#import-group').value || CONFIG.DEFAULT_GROUP
      if (!delimiter) return showToast('请输入分隔符')
      const items = parseImportText($('#paste-import-text').value, delimiter, group, $('#import-mode').value)
      appendImportedItems(items)
      if (!items.length) return
      $('#paste-import-text').value = ''
      closeAllModals()
    })

    $('#filter-export-btn').addEventListener('click', openFilterExportModal)
    $('#filter-export-emails').addEventListener('input', updateFilterExportSummary)
    $('#filter-export-confirm').addEventListener('click', exportFilteredEmails)

    $('#clear-all-btn').addEventListener('click', () => {
      const total = getEmailData().length
      if (!total) return showToast('暂无可清空邮箱')
      state.deleteMode = 'all'
      $('#delete-confirm-count').textContent = total
      openModal('delete-confirm-modal')
    })

    $('#clear-selected').addEventListener('click', () => {
      state.selectedItems = []
      renderTable()
    })
    $('#export-format').addEventListener('change', e => {
      $('#export-delimiter').disabled = e.target.value === 'csv'
    })
    $('#export-confirm').addEventListener('click', confirmExport)
    $('#export-btn').addEventListener('click', exportData)
    $('#top-export-btn').addEventListener('click', exportData)
    $('#access-settings-btn').addEventListener('click', openAccessSettingsModal)
    $('#access-settings-save').addEventListener('click', saveAccessSettings)
    $('#group-manage-btn').addEventListener('click', () => {
      $('#group-create').classList.add('collapsed')
      $('#merge-target').value = CONFIG.DEFAULT_GROUP
      renderGroupList()
      openModal('group-modal')
    })
    $('#show-add-group-btn').addEventListener('click', () => {
      $('#group-create').classList.toggle('collapsed')
      $('#new-group-name').focus()
    })
    $('#add-group-btn').addEventListener('click', addGroup)
    $('#rename-group-confirm').addEventListener('click', renameGroup)
    $('#merge-all').addEventListener('click', () => mergeGroups())
    $('#group-list').addEventListener('click', e => {
      const btn = e.target.closest('button[data-action]')
      if (!btn) return
      const group = btn.closest('.group-row').dataset.group
      if (btn.dataset.action === 'merge-group') mergeGroups(group)
      if (btn.dataset.action === 'delete-group') {
        deleteGroup(group)
      }
      if (btn.dataset.action === 'rename-group') {
        state.activeRenameGroup = group
        $('#rename-group-name').value = group
        openModal('rename-group-modal')
      }
    })

    $('#back-btn').addEventListener('click', showAccountSection)
    $('#mailbox-switch').addEventListener('change', e => {
      if (!state.currentMailAccount) return
      loadMailList(state.currentMailAccount, e.target.value)
    })
    $('#mail-refresh-btn').addEventListener('click', () => {
      if (!state.currentMailAccount) return showToast('请先选择邮箱')
      loadMailList(state.currentMailAccount, $('#mailbox-switch').value, true, drawerMailLimit)
    })
    $('#mail-table tbody').addEventListener('click', e => {
      const btn = e.target.closest('button[data-action]')
      if (!btn) return
      const index = Number(btn.closest('tr').dataset.index)
      if (btn.dataset.action === 'view') viewMailDetail(index)
    })
    $('#mail-pagination-btns').addEventListener('click', e => {
      const btn = e.target.closest('button[data-page]')
      if (!btn || btn.disabled) return
      state.currentMailPage = Number(btn.dataset.page)
      renderMailTable()
    })

    $('#compose-form').addEventListener('submit', sendMail)

    $$('.modal-overlay').forEach(overlay => {
      overlay.addEventListener('click', e => {
        if (overlay.id === 'compose-modal' && $('#compose-send').disabled) return
        if (e.target === overlay || e.target.hasAttribute('data-close')) closeAllModals()
      })
    })

    const uploadBox = $('#upload-box')
    const fileInput = $('#import-file')
    uploadBox.addEventListener('click', () => fileInput.click())
    fileInput.addEventListener('change', () => {
      if (fileInput.files[0]) importFromFile(fileInput.files[0])
      fileInput.value = ''
    })
    uploadBox.addEventListener('dragover', e => {
      e.preventDefault()
      uploadBox.classList.add('dragover')
    })
    uploadBox.addEventListener('dragleave', () => uploadBox.classList.remove('dragover'))
    uploadBox.addEventListener('drop', e => {
      e.preventDefault()
      uploadBox.classList.remove('dragover')
      if (e.dataTransfer.files[0]) importFromFile(e.dataTransfer.files[0])
    })
  }

  const healthLabel = {ok:'正常',failed:'刷新失败',stale:'长期未刷'}
  const health = item => item.refreshStatus === 'failed' ? 'failed' : !item.lastRefreshAt || Date.now()-new Date(item.lastRefreshAt).getTime()>7*86400000 ? 'stale' : 'ok'
  let domainRows=[], domainOffset=0, domainMore=false, otpTimer, otpEpoch=0, otpBusy=false, otpCode='', otpHistory=[]
  const nativeStorage = window.localStorage
  const safeRun = fn => async (...args) => {try {await fn(...args)} catch(e) {showToast(e.message); $('#domain-error').textContent=e.message}}
  function renderSidebar() {
    const root=$('#side-groups'); if(!root)return
    root.innerHTML=['all',...getGroups()].map(g=>`<button data-group="${escapeHtml(g)}" class="${state.groupFilter===g?'active':''}">${escapeHtml(g==='all'?'全部邮箱':g)} <span>${getEmailData().filter(i=>g==='all'||i.group===g).length}</span></button>`).join('')
    $('#health-bar').innerHTML=`<button data-health="" class="${!state.healthFilter?'active':''}">全部 <b>${getEmailData().length}</b></button>`+Object.entries(healthLabel).map(([k,v])=>`<button data-health="${k}" class="${state.healthFilter===k?'active':''}"><span class="status-dot ${k}">●</span> ${v} <b>${getEmailData().filter(i=>health(i)===k).length}</b></button>`).join('')
  }
  function page(name) {
    showAccountSection()
    stopOtp()
    $$('.section').forEach(el=>el.classList.remove('active')); $(`#${name}-section`).classList.add('active')
    $$('#main-nav button').forEach(b=>b.classList.toggle('active',b.dataset.page===name))
    document.body.classList.remove('nav-open')
    if(name==='domain') safeRun(loadDomains)()
    if(name==='otp') { fillOtpAddresses(); renderOtpRecords(); loadOtpDomainAddresses() }
  }
  async function domainApi(body, connection) {
    let url='/api/domain-mail',headers={'Content-Type':'application/json'}
    if(!window.vps.isVps()) {
      const origin=connection?.origin ?? nativeStorage.getItem('domainWorkerOrigin'); const token=connection?.token ?? nativeStorage.getItem('domainWorkerToken')
      if(!origin||!token)throw new Error('请先在设置中配置 Worker 连接')
      const u=new URL(origin); if(u.protocol!=='https:'||u.origin!==origin)throw new Error('Worker 必须是无路径的 HTTPS Origin')
      url=origin+url;headers.Authorization='Bearer '+token
    }
    const r=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),cache:'no-store',credentials:window.vps.isVps()?'same-origin':'omit'})
    const d=await r.json();if(!r.ok)throw new Error(d.error||'域名查询失败');return d
  }
  async function loadDomains() {
    const d=await domainApi({action:'domains'}), select=$('#domain-select'), prev=select.value
    select.replaceChildren(...d.domains.map(v=>new Option(v,v))); if(d.domains.includes(prev))select.value=prev
    await loadAddresses(false)
  }
  async function loadAddresses(more=false) {
    const domain=$('#domain-select').value;if(!domain){domainRows=[];$('#domain-addresses').replaceChildren();$('#domain-next').hidden=true;return}
    const offset=more?domainOffset+20:0
    const d=await domainApi({action:'addresses',domain,limit:20,offset}); domainOffset=offset;domainMore=d.hasMore
    domainRows=more?[...domainRows,...d.items]:d.items
    const root=$('#domain-addresses');root.replaceChildren()
    for(const item of domainRows) {
      const card=document.createElement('div');card.className='address-row'
      const title=document.createElement('strong'); title.textContent=item.address
      const note=document.createElement('span');note.textContent=`${item.note||'无备注'} · ${item.messageCount} 封 · ${item.lastReceivedAt?formatDateTime(item.lastReceivedAt):'尚未收信'}`
      card.append(title,note)
      const recent=document.createElement('small');recent.textContent=`最近邮件：${item.latestSubject||'暂无'} · 验证码：${item.otp?.code||'暂无'}`;card.append(recent)
      const add=(text,fn)=>{const b=document.createElement('button');b.className='btn';b.textContent=text;b.onclick=safeRun(fn);card.append(b)}
      add('复制',()=>copyText(item.address));add('看信',()=>domainDrawer(item.address));add('验证码',()=>openOtp('domain:'+item.address));add('备注',async()=>{const note=prompt('用途备注',item.note||'');if(note!==null){await domainApi({action:'setNote',address:item.address,note});await loadAddresses()}})
      root.append(card)
    }
    $('#domain-next').hidden=!domainMore;$('#domain-error').textContent=''
  }
  async function domainDrawer(address) {
    const [list,otp]=await Promise.all([domainApi({action:'list',address,limit:100}),domainApi({action:'otp',address})])
    const dialog=document.createElement('dialog');dialog.className='domain-drawer'
    const close=document.createElement('button');close.className='btn';close.textContent='关闭';close.onclick=()=>dialog.close()
    const title=document.createElement('h2');title.textContent=address
    const code=document.createElement('button');code.className='big-code full';code.textContent=otp.code||'暂无验证码';code.onclick=()=>otp.code&&copyText(otp.code)
    dialog.append(close,title,code)
    for(const mail of list.items) {
      const b=document.createElement('button');b.className='address-row full';b.textContent=`${mail.subject||'(无主题)'} · ${mail.from||''} · ${formatDateTime(mail.receivedAt)}`
      b.onclick=safeRun(async()=>{const {message}=await domainApi({action:'get',id:mail.id});const pre=document.createElement('pre');pre.textContent=message.text||message.textBody||message.html||'(无正文)';b.after(pre);b.disabled=true});dialog.append(b)
    }
    if(list.hasMore){const p=document.createElement('p');p.textContent='仅展示最近 100 封邮件';dialog.append(p)}
    dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal()
  }
  function extractCode(mail) {
    if(!mail)return ''
    if(mail.code)return mail.code
    const text=[mail.subject,mail.text,typeof mail.html==='string'?mail.html.replace(/<[^>]*>/g,' '):''].filter(Boolean).join(' ')
    return text.match(/(?:验证码|校验码|安全代码|动态码|verification\s*code|security\s*code|launch\s*code|one.time\s*(?:password|code)|\bcode\b|OTP)[\s:：\-]*(?:is\s*)?[^\d]{0,16}(\d{4,8})(?!\d)/i)?.[1]
      || text.match(/(\d{4,8})[^\d]{0,16}(?:is your|是您的|是你的)/i)?.[1] || ''
  }
  const newestCodeMail = rows => [...rows].sort((a,b)=>new Date(b.date)-new Date(a.date)).map(mail=>({mail,code:extractCode(mail)})).find(x=>x.code) || null
  let drawerOtpTimer = null, drawerOtpRequest = null, drawerOtpAccount = null
  let drawerOtpRecord = null, drawerOtpStatus = '', drawerOtpFailed = false
  function updateDrawerOtp() {
    const record = drawerOtpRecord
    const used = record && otpUsed().has(otpKey(record))
    const button = $('#drawer-otp-code')
    button.textContent = record ? groupCode(record.code) : '—'
    button.disabled = !record
    button.classList.toggle('used', !!used)
    $('#drawer-otp-status').textContent = drawerOtpStatus
    $('#drawer-otp-meta').textContent = record ? `${senderName(record.from)} · ${record.receivedAt ? formatDateTime(record.receivedAt) : '时间未知'} · ${used ? '已用' : '未用'}` : ''
    $('#drawer-otp-subject').textContent = record?.subject || ''
    $('#drawer-otp-refresh').textContent = drawerOtpFailed ? '重试验证码' : '刷新验证码'
    $('#drawer-otp-refresh').disabled = !!drawerOtpRequest
  }
  function stopDrawerOtp() {
    clearInterval(drawerOtpTimer)
    drawerOtpTimer = null
    drawerOtpRequest?.abort()
    drawerOtpRequest = null
    drawerOtpAccount = null
    drawerOtpRecord = null
  }
  function startDrawerOtp(mail) {
    stopDrawerOtp()
    drawerOtpAccount = mail
    refreshDrawerOtp()
    drawerOtpTimer = setInterval(() => { if (!document.hidden) refreshDrawerOtp() }, 10000)
  }
  async function refreshDrawerOtp() {
    if (!drawerOtpAccount || drawerOtpRequest || !$('#mail-section').classList.contains('active')) return
    const request = new AbortController(), mail = drawerOtpAccount
    drawerOtpRequest = request
    drawerOtpFailed = false
    drawerOtpStatus = '正在查询收件箱和垃圾箱最近各 10 封…' + (drawerOtpRecord ? '（显示上次结果）' : '')
    updateDrawerOtp()
    try {
      const result = await fetchMicrosoftOtp(mail, request.signal)
      if (request.signal.aborted || drawerOtpRequest !== request) return
      const isNew = result.record && (!drawerOtpRecord || otpKey(result.record) !== otpKey(drawerOtpRecord))
      drawerOtpRecord = result.record
      drawerOtpFailed = !!result.error
      drawerOtpStatus = result.error ? `${result.warning}：${result.error}（可重试）` : result.record ? '已提取最新验证码 · 点击码复制并标已用' : '暂无验证码 · 已查收件箱和垃圾箱最近各 10 封'
      if (result.record) { otpRemember(result.record); renderOtpRecords() }
      updateDrawerOtp()
      if (isNew) notifyNewCode($('#drawer-otp'))
    } catch (error) {
      if (request.signal.aborted || drawerOtpRequest !== request) return
      drawerOtpFailed = true
      drawerOtpStatus = '查询失败：' + error.message + (drawerOtpRecord ? '（显示上次结果）' : '') + ' · 请重试'
    } finally {
      if (drawerOtpRequest === request) { drawerOtpRequest = null; updateDrawerOtp() }
    }
  }
  // ---- 接码台 ----
  // 域名邮箱历史走后端 otpList（单次窗口上限 24h，见 domain-mail/constants.js），
  // 监听走 otp；微软邮箱后端没有历史接口，监听到的码累积在 localStorage。
  let otpDomains=[], otpDomainRecords=[], otpConnected=null, otpNextAt=0, otpTick=null, otpLastCheck=0, otpAudio=null, otpCurrent=null, otpNote=''
  const otpJson=(key,fallback)=>{try{return JSON.parse(nativeStorage.getItem(key))??fallback}catch{return fallback}}
  const otpLocalHistory=()=>otpJson('otpLocalHistory',[])
  const otpUsed=()=>new Set(otpJson('otpUsedCodes',[]))
  const otpKey=r=>(r.recordKey ? r.recordKey + '|' : '')+(r.messageId?`m:${r.messageId}`:`${r.address}|${r.code}|${r.receivedAt||''}`)
  function otpMarkUsed(record){if(!record)return;const used=otpUsed();used.add(otpKey(record));nativeStorage.setItem('otpUsedCodes',JSON.stringify([...used].slice(-500)));renderOtpRecords();updateDrawerOtp()}
  function otpRemember(record){
    if(!record?.code)return
    const list=otpLocalHistory().filter(r=>otpKey(r)!==otpKey(record))
    list.unshift(record)
    nativeStorage.setItem('otpLocalHistory',JSON.stringify(list.slice(0,100)))
  }
  const groupCode=code=>/^\d{6}$/.test(code)?`${code.slice(0,3)} ${code.slice(3)}`:/^\d{8}$/.test(code)?`${code.slice(0,4)} ${code.slice(4)}`:code
  const senderName=from=>String(from||'未知发件人').replace(/<[^>]*>/g,'').replace(/^"|"$/g,'').trim()||String(from||'未知发件人')
  function agoText(value){
    const t=new Date(value).getTime();if(!t)return ''
    const s=Math.max(0,Math.round((Date.now()-t)/1000))
    if(s<60)return '刚刚'
    if(s<3600)return `${Math.floor(s/60)} 分钟前`
    if(s<86400)return `${Math.floor(s/3600)} 小时前`
    return formatDateTime(value)
  }
  function setOtpStatus(state,text){
    $('#otp-status-dot').className='otp-status-dot '+state
    $('#otp-status-text').textContent=text
    $('#otp-goto-settings').hidden=state!=='bad'
  }
  function updateOtpControls(){
    const has=!!$('#otp-address').value, listening=!!otpTimer
    $('#otp-start').disabled=!has||listening
    $('#otp-stop').disabled=!listening
    $('#otp-copy-address').disabled=!has
    $('#otp-copy').disabled=!otpCode
    $('#otp-new-address').disabled=!otpDomains.length
    $('#otp-domain-pick').hidden=otpDomains.length<2
    $('#otp-empty').hidden=has
    $('#otp-main').hidden=!has
  }
  async function loadOtpDomainAddresses() {
    // 连接失败不弹 toast 挡路，状态写进顶部状态条，微软邮箱仍可接码。
    try {
      const {domains}=await domainApi({action:'domains'})
      otpDomains=domains;otpConnected=true
      setOtpStatus('ok',window.vps.isVps()?'域名邮箱已连接（同源服务）':'Worker 已连接')
      const pick=$('#otp-domain'),prev=pick.value
      pick.replaceChildren(...domains.map(v=>new Option(v,v)));if(domains.includes(prev))pick.value=prev
      const pages=await Promise.all(domains.map(async domain=>{
        const items=[]
        for(let offset=0;;offset+=100) {const p=await domainApi({action:'addresses',domain,limit:100,offset});items.push(...p.items);if(!p.hasMore)break}
        return items
      }))
      const select=$('#otp-address'),known=new Set([...select.options].map(o=>o.value))
      for(const items of pages)for(const item of items){const value='domain:'+item.address;if(!known.has(value)){select.add(new Option(item.address,value));known.add(value)}}
      await loadOtpRecords(domains)
    } catch(e) {
      otpDomains=[];otpConnected=false;otpDomainRecords=[]
      setOtpStatus('bad',/配置 Worker/.test(e.message)?'Worker 未配置，域名邮箱暂不可用':'域名邮箱连接失败：'+e.message)
      renderOtpRecords()
    }
    updateOtpControls()
  }
  async function loadOtpRecords(domains) {
    const to=Date.now()+1, from=to-86399999
    const pages=await Promise.all(domains.map(domain=>domainApi({action:'otpList',domain,limit:50,offset:0,from,to}).then(p=>p.items).catch(()=>[])))
    otpDomainRecords=pages.flat().map(i=>({code:i.code,address:i.recipient,from:i.from,subject:i.subject,receivedAt:i.receivedAt,messageId:i.messageId,kind:'domain'}))
    renderOtpRecords()
  }
  function renderOtpRecords() {
    const root=$('#otp-records');if(!root)return
    const seen=new Set(), used=otpUsed()
    const records=[...otpDomainRecords,...otpLocalHistory()]
      .filter(r=>r.code&&!seen.has(otpKey(r))&&seen.add(otpKey(r)))
      .sort((a,b)=>new Date(b.receivedAt||0)-new Date(a.receivedAt||0)).slice(0,50)
    root.replaceChildren()
    if(!records.length){const p=document.createElement('p');p.className='otp-records-empty';p.textContent='还没有收到验证码。选好地址点「开始监听」，码到了会出现在这里。';root.append(p);return}
    for(const r of records){
      const isUsed=used.has(otpKey(r))
      const b=document.createElement('button');b.type='button';b.className='otp-record'+(isUsed?' used':'')
      const code=document.createElement('span');code.className='otp-record-code';code.textContent=groupCode(r.code)
      const meta=document.createElement('span');meta.className='otp-record-meta'
      meta.textContent=`${senderName(r.from)} · ${agoText(r.receivedAt)}`
      const addr=document.createElement('span');addr.className='otp-record-addr';addr.textContent=r.address||''
      const tag=document.createElement('span');tag.className='otp-record-tag';tag.textContent=isUsed?'已用':'未用'
      b.append(code,meta,addr,tag)
      b.title='点击复制并标记已用'
      b.onclick=async()=>{await copyText(r.code,'验证码');otpMarkUsed(r)}
      root.append(b)
    }
  }
  function fillOtpAddresses() {
    const selected=$('#otp-address').value
    $('#otp-address').replaceChildren(...getEmailData().map(i=>new Option(`${i.email} · ${i.group}`,'ms:'+emailRecordKey(i))),...domainRows.map(i=>new Option(i.address,'domain:'+i.address)))
    if([...$('#otp-address').options].some(o=>o.value===selected))$('#otp-address').value=selected
    updateOtpControls()
  }
  function openOtp(value) {page('otp');if(![...$('#otp-address').options].some(o=>o.value===value))$('#otp-address').add(new Option(value.slice(value.indexOf(':')+1),value));$('#otp-address').value=value;updateOtpControls();startOtp()}
  function otpIntervalMs(){return Number($('#otp-interval').value||5)*1000}
  function renderOtpState(extra){
    const el=$('#otp-state');if(!el)return
    if(!otpTimer){el.textContent=extra||'未开始监听';return}
    const left=Math.max(0,Math.ceil((otpNextAt-Date.now())/1000))
    el.textContent=`监听中 · ${otpLastCheck?'上次检查 '+new Date(otpLastCheck).toLocaleTimeString():'首次检查中'} · ${left} 秒后刷新`+((extra??otpNote)?` · ${extra??otpNote}`:'')
  }
  function stopOtp(message){
    clearInterval(otpTimer);clearInterval(otpTick);otpTimer=null;otpTick=null;otpEpoch++;otpBusy=false
    if($('#otp-state')){renderOtpState(typeof message==='string'?message:'已停止');updateOtpControls()}
  }
  function startOtp(){
    if(!$('#otp-address').value)return
    stopOtp();const epoch=otpEpoch;otpLastCheck=0
    if($('#otp-sound').checked){try{otpAudio??=new (window.AudioContext||window.webkitAudioContext)();otpAudio.resume()}catch{}}
    const run=()=>{otpNextAt=Date.now()+otpIntervalMs();pollOtp(epoch)}
    run();otpTimer=setInterval(run,otpIntervalMs());otpTick=setInterval(()=>renderOtpState(),250)
    updateOtpControls();renderOtpState()
  }
  function notifyNewCode(box=$('#otp-code-box')){
    box.classList.remove('otp-flash');void box.offsetWidth;box.classList.add('otp-flash')
    navigator.vibrate?.([120,60,120])
    if($('#otp-sound').checked&&otpAudio){
      const t=otpAudio.currentTime
      for(const [i,f] of [880,1318].entries()){
        const o=otpAudio.createOscillator(),g=otpAudio.createGain()
        o.frequency.value=f;g.gain.setValueAtTime(.12,t+i*.14);g.gain.exponentialRampToValueAtTime(.001,t+i*.14+.22)
        o.connect(g).connect(otpAudio.destination);o.start(t+i*.14);o.stop(t+i*.14+.25)
      }
    }
  }
  function showOtpCode(record){
    otpCurrent=record;otpCode=record?.code||''
    $('#otp-code').textContent=record?groupCode(record.code):'—'
    $('#otp-code-meta').textContent=record?`${senderName(record.from)} · ${agoText(record.receivedAt)}${record.receivedAt?'（'+formatDateTime(record.receivedAt)+'）':''}`:'等待验证码，到了会自动显示'
    $('#otp-code-subject').textContent=record?.subject||''
    updateOtpControls()
  }
  // The drawer and listener share the same mailbox window and extraction.
  async function fetchMicrosoftOtp(item, signal) {
    if (!item.clientId || !item.refreshToken) throw new Error('缺少 Client ID 或 Refresh Token')
    const rows = [], errors = []
    for (const mailbox of ['INBOX', 'Junk']) {
      signal?.throwIfAborted()
      try {
        const result = await fetchMail({ email: item.email, client_id: item.clientId, refresh_token: item.refreshToken, mailbox, limit: 10, response_type: 'json', password: getPassword() }, signal)
        if (!Array.isArray(result)) throw new Error('邮件数据格式异常')
        rows.push(...result)
      } catch (error) {
        if (signal?.aborted || error.code === 'token_invalid') throw error
        errors.push(`${mailbox === 'INBOX' ? '收件箱' : '垃圾箱'}：${error.message}`)
      }
    }
    if (errors.length === 2) throw new Error(errors.join('；'))
    const found = newestCodeMail(rows)
    return {
      record: found ? { code: found.code, address: item.email, recordKey: emailRecordKey(item), from: found.mail.send || found.mail.from, subject: found.mail.subject, receivedAt: found.mail.date, kind: 'ms' } : null,
      error: errors.join('；'),
      warning: errors.length ? '仅部分文件夹查询成功，结果可能不完整' : ''
    }
  }
  async function pollOtp(epoch) {
    if(otpBusy)return;otpBusy=true
    try {
      const value=$('#otp-address').value;let record=null
      if(value.startsWith('domain:')){
        const d=await domainApi({action:'otp',address:value.slice(7)})
        if(d.code)record={code:d.code,address:d.recipient||value.slice(7),from:d.from,subject:d.subject,receivedAt:d.receivedAt,messageId:d.messageId,kind:'domain'}
      } else {
        const item=getEmailData().find(i=>'ms:'+emailRecordKey(i)===value);if(!item)throw new Error('请选择地址')
        const result=await fetchMicrosoftOtp(item)
        record=result.record
        otpNote=result.error || (record ? '' : '已查收件箱和垃圾箱最近各 10 封，暂无验证码')
      }
      if(epoch!==otpEpoch)return
      otpLastCheck=Date.now()
      const isNew=record&&(!otpCurrent||otpKey(record)!==otpKey(otpCurrent))
      showOtpCode(record)
      if(record){otpRemember(record);renderOtpRecords()}
      if(isNew)notifyNewCode()
      renderOtpState()
    }catch(e){if(epoch===otpEpoch){otpNote='取信失败：'+e.message;otpLastCheck=Date.now();renderOtpState()}}finally{if(epoch===otpEpoch)otpBusy=false}
  }
  async function createDomainAddress({domain,prefix='',length=8,note=''}) {
    if(!domain)throw new Error('请选择域名')
    prefix=String(prefix).trim().toLowerCase()
    if(prefix&&!/^[a-z0-9][a-z0-9._+-]*$/.test(prefix))throw new Error('前缀仅支持英文、数字和 . _ + -')
    const n=Number(length);if(!Number.isInteger(n)||n<4||n>24)throw new Error('随机长度为 4–24')
    const random=Array.from(crypto.getRandomValues(new Uint8Array(n)),v=>'abcdefghijklmnopqrstuvwxyz0123456789'[v%36]).join('')
    const address=(prefix?prefix+'-':'')+random+'@'+domain
    await domainApi({action:'setNote',address,note})
    return address
  }
  async function backupKey(password,salt,usage) {
    const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveKey'])
    return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},key,{name:'AES-GCM',length:256},false,[usage])
  }
  const b64=bytes=>btoa(Array.from(new Uint8Array(bytes),b=>String.fromCharCode(b)).join(''))
  const unb64=text=>Uint8Array.from(atob(text),c=>c.charCodeAt(0))
  async function exportBackup() {
    if(!await window.vps.validateSession())return
    const password=prompt('备份口令（至少 12 字符，请妥善保存）');if(password===null)return;if(password.length<12)throw new Error('口令至少 12 字符')
    if(prompt('再次输入备份口令')!==password)throw new Error('两次口令不一致')
    const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12))
    const settings=Object.fromEntries([CONFIG.MAIL_LIMIT_KEY,CONFIG.IMPORT_GROUP_KEY,CONFIG.PASSWORD_KEY,CONFIG.SEND_PASSWORD_KEY].map(k=>[k,localStorage.getItem(k)]))
    const data={version:1,emails:getEmailData(),groups:getGroups(),settings,worker:{origin:nativeStorage.getItem('domainWorkerOrigin'),token:nativeStorage.getItem('domainWorkerToken')}}
    window.mailValidation.validateBackup(data)
    const plain=new TextEncoder().encode(JSON.stringify(data))
    if(plain.byteLength>window.mailValidation.MAX_BACKUP_BYTES*0.74)throw new Error('备份过大，导出上限为 20 MiB（含加密封装），请分批使用 CSV')
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},await backupKey(password,salt,'encrypt'),plain)
    const output=JSON.stringify({version:1,kdf:'PBKDF2-SHA256',iterations:600000,salt:b64(salt),iv:b64(iv),data:b64(encrypted)})
    if(new Blob([output]).size>window.mailValidation.MAX_BACKUP_BYTES)throw new Error('备份超过 20 MiB，请分批使用 CSV')
    downloadTxt([output],'mail-backup.json')
    nativeStorage.setItem('mailLastBackup',new Date().toISOString());updateBackupReminder()
  }
  async function restoreBackup(file) {
    if(!file)return;if(file.size>window.mailValidation.MAX_BACKUP_BYTES)throw new Error('备份超过 20 MiB')
    const wrapper=JSON.parse(await file.text());if(wrapper.version!==1||wrapper.iterations!==600000||wrapper.kdf!=='PBKDF2-SHA256')throw new Error('不支持的备份格式')
    const password=prompt('输入备份口令');if(password===null)return
    let data;try{data=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(wrapper.iv)},await backupKey(password,unb64(wrapper.salt),'decrypt'),unb64(wrapper.data))))}catch{throw new Error('口令错误或备份已损坏')}
    window.mailValidation.validateBackup(data)
    if(!confirm(`恢复 ${data.emails.length} 个邮箱及分组、标记和界面设置？将覆盖当前微软邮箱数据。Worker 连接将成对替换或清除。域名邮件正文不在此备份内。`))return
    if(!await window.vps.validateSession())return
    if(!window.vps.isVps() && data.worker.origin) await domainApi({action:'domains'},data.worker)
    if(await saveInventory(data.emails,data.groups) === false)throw new Error('恢复失败，已停止后续写入，请刷新核对')
    for(const k of window.mailValidation.settingKeys) {
      if (['mailSidebarWidth','mailTableColumnWidths','mailTablePanelSize'].includes(k)) continue
      if(data.settings[k]!=null)localStorage.setItem(k,data.settings[k]);else localStorage.removeItem(k)
    }
    if(!window.vps.isVps()) {
      nativeStorage.setItem('domainWorkerOrigin',data.worker.origin)
      nativeStorage.setItem('domainWorkerToken',data.worker.token)
    }
    await window.vps.flushSettings?.()
    refreshGroupControls(data.settings[CONFIG.IMPORT_GROUP_KEY] || CONFIG.DEFAULT_GROUP)
    $('#toolbar-password').value=getPassword()
    $('#mail-limit').value=mailLimitSetting()
    $('#worker-origin').value=nativeStorage.getItem('domainWorkerOrigin')||''
    $('#worker-token').value=nativeStorage.getItem('domainWorkerToken')||''
    renderTable();showToast('恢复完成')
  }
  async function saveInventory(emails,groups) {
    if(state.storeMode==='server') return enqueueStoreWrite(async()=>{
      try {
        const r=await fetch(CONFIG.STORE_STATE_API,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({emails,groups,revision:state.revision})})
        if(!r.ok)throw new Error(`保存失败 (${r.status})，请刷新后重试`)
        const saved=await r.json();state.emailData=saved.emails.map(normalizeItem);state.groups=saved.groups;state.revision=saved.revision;state.selectedItems=[]
        return true
      }catch(e){state.storeWriteFailed=true;showToast(e.message);return false}
    })
    // Keep the previous browser inventory recoverable if storage fills midway.
    const oldEmails=localStorage.getItem(CONFIG.STORAGE_KEY),oldGroups=localStorage.getItem(CONFIG.GROUP_KEY)
    try {
      localStorage.setItem(CONFIG.STORAGE_KEY,JSON.stringify(emails));localStorage.setItem(CONFIG.GROUP_KEY,JSON.stringify(groups))
    }catch(e){
      try {if(oldEmails===null)localStorage.removeItem(CONFIG.STORAGE_KEY);else localStorage.setItem(CONFIG.STORAGE_KEY,oldEmails);if(oldGroups===null)localStorage.removeItem(CONFIG.GROUP_KEY);else localStorage.setItem(CONFIG.GROUP_KEY,oldGroups)}catch{}
      throw e
    }
    state.emailData=emails.map(normalizeItem);state.groups=groups;state.selectedItems=[];return true
  }
  function updateBackupReminder(){const date=nativeStorage.getItem('mailLastBackup');$('#backup-reminder').textContent=date?'上次备份 '+new Date(date).toLocaleDateString():'尚未备份 · 建议定期导出'}
  function initLayout() {
    $('#main-nav').onclick=e=>{const b=e.target.closest('[data-page]');if(b)page(b.dataset.page)}
    $('#mobile-nav').onclick=()=>document.body.classList.toggle('nav-open')
    $('#side-groups').onclick=e=>{const b=e.target.closest('[data-group]');if(!b)return;page('account');$('#group-filter').value=b.dataset.group;$('#group-filter').dispatchEvent(new Event('change'))}
    $('#health-bar').onclick=e=>{const b=e.target.closest('[data-health]');if(!b)return;state.healthFilter=b.dataset.health;state.currentPage=1;renderTable()}
    $('#import-open').onclick=()=>openModal('import-modal')
    $('#drawer-otp-refresh').onclick=()=>refreshDrawerOtp()
    $('#drawer-otp-code').onclick=async()=>{
      const record=drawerOtpRecord
      if(!record)return
      try { await copyText(record.code,'验证码'); otpMarkUsed(record) }
      catch(error) { showToast('复制失败：'+error.message) }
    }
    $('#mail-load-more').onclick=()=>{if(state.currentMailAccount)return loadMailList(state.currentMailAccount,state.currentMailbox,false,Math.min(200,drawerMailLimit+50))}
    $('#drawer-compose').onclick=()=>state.currentMailAccount&&openComposeModal(state.currentMailAccount)
    $('#domain-refresh').onclick=safeRun(loadDomains);$('#domain-select').onchange=safeRun(()=>loadAddresses());$('#domain-next').onclick=safeRun(()=>loadAddresses(true))
    $('#domain-create').onclick=safeRun(async()=>{const address=await createDomainAddress({domain:$('#domain-select').value,prefix:$('#domain-prefix').value,length:$('#domain-length').value,note:$('#domain-note').value});await copyText(address,'地址');await loadAddresses()})
    $('#otp-start').onclick=startOtp;$('#otp-stop').onclick=()=>stopOtp()
    $('#otp-address').onchange=()=>{stopOtp('已停止，点开始监听接这个地址的码');showOtpCode(null);$('#otp-code-meta').textContent='验证码会显示在这里'}
    $('#otp-interval').onchange=()=>{if(otpTimer)startOtp()}
    $('#otp-copy').onclick=async()=>{if(!otpCode)return;await copyText(otpCode,'验证码');otpMarkUsed(otpCurrent)}
    $('#otp-copy-address').onclick=()=>{const v=$('#otp-address').value;if(v)copyText(v.slice(v.indexOf(':')+1),'地址')}
    $('#otp-goto-settings').onclick=()=>page('settings');$('#otp-empty-settings').onclick=()=>page('settings')
    $('#otp-empty-import').onclick=()=>{page('account');openModal('import-modal')}
    $('#otp-history-refresh').onclick=()=>loadOtpDomainAddresses()
    $('#otp-new-address').onclick=safeRun(async()=>{
      const address=await createDomainAddress({domain:$('#otp-domain').value||otpDomains[0]})
      const value='domain:'+address
      if(![...$('#otp-address').options].some(o=>o.value===value))$('#otp-address').add(new Option(address,value))
      $('#otp-address').value=value;showOtpCode(null)
      await copyText(address,'新地址');updateOtpControls();startOtp()
    })
    // 手机上侧栏收起后，备份入口搬到设置页；桌面恢复原位
    const backupTools=$('.backup-tools'),sidebar=$('.sidebar'),mobileMq=matchMedia('(max-width:768px)')
    // 手机布局只搬节点不复制逻辑：低频操作进「⋯」抽屉、全选框挪到筛选行，
    // 每个节点留一个注释占位，回到桌面宽度原样塞回去，id 和已绑事件都不动。
    const sheet=$('#mobile-more-sheet')
    const movers=[...['group-manage-btn','batch-refresh-token-btn','top-export-btn','clear-selected'].map(id=>({el:$('#'+id),to:$('#mobile-more-items')})),{el:$('#select-all'),to:$('#mobile-select-all-slot')}]
    movers.forEach(m=>{m.home=document.createComment('desktop-home');m.el.before(m.home)})
    const closeSheet=()=>{sheet.hidden=true}
    const placeMobile=()=>{
      if(mobileMq.matches){$('#settings-content').append(backupTools);movers.forEach(m=>m.to.append(m.el))}
      else{sidebar.append(backupTools);movers.forEach(m=>m.home.after(m.el));closeSheet()}
    }
    mobileMq.addEventListener?.('change',placeMobile);placeMobile()
    $('#mobile-more').onclick=()=>{sheet.hidden=false}
    sheet.addEventListener('click',e=>{if(e.target.closest('[data-sheet-close]')||e.target.closest('#mobile-more-items button'))closeSheet()})
    document.addEventListener('keydown',e=>{if(e.key==='Escape')closeSheet()})
    $('#batch-clear').onclick=()=>$('#clear-selected').click()
    $('#worker-settings').hidden=window.vps.isVps();$('#worker-origin').value=nativeStorage.getItem('domainWorkerOrigin')||'';$('#worker-token').value=nativeStorage.getItem('domainWorkerToken')||''
    $('#worker-save').onclick=safeRun(async()=>{const connection=window.mailValidation.validateWorker({origin:$('#worker-origin').value.trim(),token:$('#worker-token').value.trim()});if(!connection.origin)throw new Error('请填写 Worker 地址和 Token');await domainApi({action:'domains'},connection);nativeStorage.setItem('domainWorkerOrigin',connection.origin);nativeStorage.setItem('domainWorkerToken',connection.token);showToast('连接验证成功，已保存');loadOtpDomainAddresses()})
    if($('#vps-controls'))$('#settings-content').append($('#vps-controls'))
    const login=document.createElement('button');login.className='btn';login.textContent='登录设置';login.onclick=openAccessSettingsModal;if(!window.vps.isVps())$('#settings-content').append(login)
    $('#backup-out').onclick=safeRun(exportBackup);$('#backup-in').onclick=()=>$('#backup-file').click();$('#backup-file').onchange=safeRun(async e=>{await restoreBackup(e.target.files[0]);e.target.value=''})
    document.addEventListener('keydown',e=>{if(e.key==='Escape')showAccountSection()});document.addEventListener('visibilitychange',()=>{if(document.hidden)stopOtp()});updateBackupReminder();renderSidebar()
  }

  const init = async () => {
    await window.vps.bootstrap()
    if (CONFIG.ACCESS_GATE_ENABLED && !window.vps.isVps()) migrateLegacyAccessCredentials()
    initAccessGate()
    await loadStoreState()
    window.addEventListener('vps-settings', () => { $('#mail-limit').value = mailLimitSetting(); window.dispatchEvent(new Event('resize')) })
    normalizeStorage()
    refreshGroupControls()
    $('#toolbar-password').value = getPassword()
    $('#mail-limit').value = mailLimitSetting()
    $('#per-page').value = String(state.itemsPerPage)
    renderTable()
    bindEvents()
    initLayout()
    window.mailApp = { closeModal: closeAllModals }
  }

  document.addEventListener('DOMContentLoaded', () => {
    init().catch(err => {
      console.error('Init failed:', err)
      document.body.classList.add('access-locked')
      $('#access-error').textContent = '连接或初始化失败，请刷新重试'
      $('#access-form').onsubmit = e => { e.preventDefault(); location.reload() }
    })
  })
})()
