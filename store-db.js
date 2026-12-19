const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const dbPath = process.env.DB_PATH || path.join(dataDir, 'mail.db');

fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS groups (
    name TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    password TEXT NOT NULL DEFAULT '',
    client_id TEXT NOT NULL DEFAULT '',
    refresh_token TEXT NOT NULL DEFAULT '',
    group_name TEXT NOT NULL DEFAULT '默认分组',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_emails_group_name ON emails(group_name);
  CREATE INDEX IF NOT EXISTS idx_emails_email ON emails(email);
`);

db.transaction(() => {
    const columns = new Set(db.prepare('PRAGMA table_info(emails)').all().map(row => row.name));
    for (const name of ['last_refresh_at', 'refresh_status', 'refresh_error']) {
        if (!columns.has(name)) db.exec(`ALTER TABLE emails ADD COLUMN ${name} TEXT`);
    }
}).immediate();

if (!db.prepare('PRAGMA table_info(emails)').all().some(c => c.name === 'status')) db.exec("ALTER TABLE emails ADD COLUMN status TEXT NOT NULL DEFAULT '未用'");

db.prepare('INSERT OR IGNORE INTO groups (name) VALUES (?)').run('默认分组');

const duplicateSql = `SELECT COALESCE(SUM(total - 1), 0) AS count FROM (
    SELECT COUNT(*) AS total FROM emails GROUP BY lower(trim(email)) HAVING total > 1
)`;
const indexSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_emails_identity'").get()?.sql || '';
const identityIndex = db.prepare('PRAGMA index_list(emails)').all().find(row => row.name === 'idx_emails_identity');
const emailOnlyIndex = identityIndex?.unique === 1 && /ON\s+emails\s*\(\s*lower\s*\(\s*trim\s*\(\s*email\s*\)\s*\)\s*\)\s*$/i.test(indexSql);
const duplicateCount = db.prepare(duplicateSql).get().count;
if (!emailOnlyIndex || duplicateCount) {
    const backupPath = `${dbPath}.pre-dedupe-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.db`;
    db.prepare('VACUUM INTO ?').run(backupPath);
    db.transaction(() => {
        db.exec(`DELETE FROM emails WHERE id IN (
            SELECT older.id FROM emails older JOIN emails newer
            ON lower(trim(older.email)) = lower(trim(newer.email))
            WHERE COALESCE(newer.updated_at, '') > COALESCE(older.updated_at, '')
               OR (COALESCE(newer.updated_at, '') = COALESCE(older.updated_at, '') AND newer.id > older.id)
        )`);
        db.exec('DROP INDEX IF EXISTS idx_emails_identity');
        db.exec('CREATE UNIQUE INDEX idx_emails_identity ON emails(lower(trim(email)))');
        if (db.prepare(duplicateSql).get().count) throw new Error('Email migration left duplicates');
    }).immediate();
}

const { SCHEMA_SQL, migrateDomainSchema, createDomainRepository } = require('./domain-mail/repository');
db.exec(SCHEMA_SQL);
migrateDomainSchema(db);
const domainMail = createDomainRepository(db);

// Every inventory mutation advances the revision, including token rotation and imports.
db.exec(`CREATE TABLE IF NOT EXISTS inventory_revision(id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL);
INSERT OR IGNORE INTO inventory_revision VALUES(1,0);`);
for (const table of ['emails', 'groups']) for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS revision_${table}_${event} AFTER ${event} ON ${table}
      BEGIN UPDATE inventory_revision SET value=value+1 WHERE id=1; END;`);
}
const revision = () => db.prepare('SELECT value FROM inventory_revision WHERE id=1').get().value;
function checkRevision(expected) {
    if (!Number.isSafeInteger(expected) || expected !== revision())
        throw Object.assign(new Error('数据已在其他页面修改，请刷新后重试'), {status:409});
}

const normalizeItem = (item = {}) => ({
    id: item.id ?? null,
    email: item.email || '',
    password: item.password || '',
    clientId: item.clientId || item.client_id || '',
    refreshToken: item.refreshToken || item.refresh_token || '',
    group: item.group || item.group_name || '默认分组',
    status: ['未用', '已用', '异常'].includes(item.status) ? item.status : '未用',
    note: item.note || ''
});

const rowToItem = (row) => ({
    id: row.id,
    email: row.email,
    password: row.password,
    clientId: row.client_id,
    refreshToken: row.refresh_token,
    group: row.group_name,
    lastRefreshAt: row.last_refresh_at,
    refreshStatus: row.refresh_status,
    refreshError: row.refresh_error,
    status: row.status,
    note: row.note
});

function getState() {
    const groups = db.prepare('SELECT name FROM groups ORDER BY CASE WHEN name = ? THEN 0 ELSE 1 END, created_at, name')
        .all('默认分组')
        .map(row => row.name);
    const emails = db.prepare('SELECT * FROM emails ORDER BY id ASC').all().map(rowToItem);
    return { groups, emails, revision: revision() };
}

const replaceEmailsTx = db.transaction((items) => {
    const identity = item => item.email.trim().toLowerCase();
    const previous = getState().emails;
    const byKey = new Map(previous.map(item => [identity(item), item]));
    const used = new Set();
    db.prepare('DELETE FROM emails').run();
    const insertEmail = db.prepare(`
      INSERT INTO emails (id, last_refresh_at, refresh_status, refresh_error, email, password, client_id, refresh_token, group_name, note, status, updated_at)
      VALUES (@id, @lastRefreshAt, @refreshStatus, @refreshError, @email, @password, @clientId, @refreshToken, @group, @note, @status, CURRENT_TIMESTAMP)
    `);
    const insertGroup = db.prepare('INSERT OR IGNORE INTO groups (name) VALUES (?)');
    const unique = new Map();
    for (const raw of items || []) {
        const item = normalizeItem(raw);
        if (item.email.trim()) unique.set(identity(item), raw);
    }
    for (const raw of unique.values()) {
        const item = normalizeItem(raw);
        if (!item.email) continue;
        const key = identity(item);
        insertGroup.run(item.group);
        const old = byKey.get(key);
        const same = old && identity(old) === key && old.clientId === item.clientId;
        item.id = same && !used.has(old.id) ? old.id : null;
        used.add(item.id);
        // Refresh operations persist directly. An older browser snapshot must not undo rotation.

        insertEmail.run({
            ...item,
            lastRefreshAt: raw.lastRefreshAt || null,
            refreshStatus: raw.refreshStatus || null,
            refreshError: raw.refreshError || null
        });
    }
});

// Import accepts only explicit business fields; absent optional values clear old data.
function validateImportedEmails(items) {
    if (!Array.isArray(items)) throw new TypeError('importedEmails must be an array');
    const unique = new Map();
    for (const raw of items) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const fields = ['email', 'password', 'clientId', 'refreshToken', 'note', 'group'];
        if (fields.some(key => raw[key] !== undefined && typeof raw[key] !== 'string')) continue;
        if (typeof raw.email !== 'string' || !raw.email.trim() || typeof raw.password !== 'string' || !raw.password.trim()) continue;
        const item = Object.fromEntries(fields.map(key => [key, raw[key] ?? '']));
        item.email = item.email.trim();
        item.group = item.group || '默认分组';
        unique.set(item.email.toLowerCase(), item);
    }
    return [...unique.values()];
}

const importEmailsTx = db.transaction((items) => {
    const unique = validateImportedEmails(items);
    let addedCount = 0;
    let overwrittenCount = 0;
    const find = db.prepare('SELECT id FROM emails WHERE lower(trim(email)) = lower(trim(?))');
    const insert = db.prepare(`INSERT INTO emails (email, password, client_id, refresh_token, note, group_name)
        VALUES (@email, @password, @clientId, @refreshToken, @note, @group)`);
    const update = db.prepare(`UPDATE emails SET email=@email, password=@password, client_id=@clientId,
        refresh_token=@refreshToken, note=@note, group_name=@group, last_refresh_at=NULL,
        refresh_status=NULL, refresh_error=NULL, status='未用', updated_at=CURRENT_TIMESTAMP WHERE id=@id`);
    const group = db.prepare('INSERT OR IGNORE INTO groups (name) VALUES (?)');
    for (const item of unique) {
        const old = find.get(item.email);
        group.run(item.group);
        if (old) { update.run({ ...item, id: old.id }); overwrittenCount++; }
        else { insert.run(item); addedCount++; }
    }
    return { ...getState(), addedCount, overwrittenCount };
});

const replaceGroupsTx = db.transaction((groups) => {
    const next = [...new Set(['默认分组', ...(groups || []).filter(Boolean)])];
    const existing = new Set(next);
    const insertGroup = db.prepare('INSERT OR IGNORE INTO groups (name) VALUES (?)');
    for (const group of next) insertGroup.run(group);
    for (const row of db.prepare('SELECT name FROM groups').all()) {
        if (row.name !== '默认分组' && !existing.has(row.name)) {
            db.prepare('UPDATE emails SET group_name = ?, updated_at = CURRENT_TIMESTAMP WHERE group_name = ?')
                .run('默认分组', row.name);
            db.prepare('DELETE FROM groups WHERE name = ?').run(row.name);
        }
    }
});

function replaceInventory(emails, groups, expected) {
    return db.transaction(() => {
        checkRevision(expected);
        if (emails !== undefined) replaceEmailsTx(emails);
        if (groups !== undefined) replaceGroupsTx(groups);
        return getState();
    }).immediate();
}
function replaceEmails(items, expected) {
    if (expected !== undefined) return replaceInventory(items, undefined, expected);
    return db.transaction(() => { replaceEmailsTx(items); return getState(); }).immediate();
}
function replaceGroups(groups, expected) {
    if (expected !== undefined) return replaceInventory(undefined, groups, expected);
    return db.transaction(() => { replaceGroupsTx(groups); return getState(); }).immediate();
}

function recordRefresh(item, result) {
    return db.prepare(`
        UPDATE emails SET refresh_token = ?, last_refresh_at = ?, refresh_status = ?,
            refresh_error = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND client_id = ? AND refresh_token = ?
    `).run(result.refreshToken, result.lastRefreshAt, result.refreshStatus,
        result.refreshError, item.id, item.clientId, item.refreshToken).changes;
}

module.exports = {
    db,
    domainMail,
    recordRefresh,
    getEmail(id) {
        const row = db.prepare('SELECT * FROM emails WHERE id = ?').get(id);
        return row && rowToItem(row);
    },
    dbPath,
    getState,
    replaceEmails,
    replaceInventory,
    checkRevision,
    validateImportedEmails,
    importEmails: items => importEmailsTx.immediate(items),
    replaceGroups
};
