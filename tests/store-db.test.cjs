const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');

const root = path.join(__dirname, '..');

function runStore(code, dir, dbPath) {
  const result = spawnSync(process.execPath, ['-e', code], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DATA_DIR: dir, DB_PATH: dbPath }
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('VPS storage deduplicates emails globally, keeps the latest complete record and a backup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-dedupe-'));
  const dbPath = path.join(dir, 'mail.db');
  try {
    const seed = new Database(dbPath);
    seed.exec(`
      CREATE TABLE emails (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL,
        password TEXT NOT NULL DEFAULT '',
        client_id TEXT NOT NULL DEFAULT '',
        refresh_token TEXT NOT NULL DEFAULT '',
        group_name TEXT NOT NULL DEFAULT '默认分组',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const insert = seed.prepare('INSERT INTO emails (email, password, group_name, note) VALUES (?, ?, ?, ?)');
    insert.run('Alice@Example.com', 'Secret', 'A', 'first');
    insert.run(' alice@example.com ', 'Secret', 'A', 'duplicate');
    insert.run('alice@example.com', 'Other', 'A', 'different password');
    insert.run('alice@example.com', 'Secret', 'B', 'different group');
    insert.run('alice@example.com', 'secret', 'A', 'password case differs');
    const latest = seed.prepare('SELECT * FROM emails ORDER BY id DESC LIMIT 1').get();
    seed.close();

    runStore(`const assert = require('node:assert/strict');
      const store = require('./store-db');
      assert.equal(store.getState().emails.length, 1);`, dir, dbPath);

    const backupPath = fs.readdirSync(dir).find(name => name.includes('.pre-dedupe-') && name.endsWith('.db'));
    assert.ok(backupPath, 'a consistent backup is required before deletion');
    const backup = new Database(path.join(dir, backupPath), { readonly: true });
    assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM emails').get().count, 5);
    backup.close();

    const migrated = new Database(dbPath);
    assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM emails').get().count, 1);
    assert.deepEqual(migrated.prepare('SELECT * FROM emails').get(), {
      ...latest, last_refresh_at: null, refresh_status: null, refresh_error: null, status: '未用'
    });
    assert.throws(() => insertInto(migrated, 'ALICE@example.com', 'Secret', 'A'));
    migrated.close();

    runStore(`const assert = require('node:assert/strict');
      const store = require('./store-db');
      const records = [
        { email: 'user@example.com', password: 'pw', group: 'A' },
        { email: 'USER@example.com', password: 'pw', group: 'A' },
        { email: 'user@example.com', password: 'pw2', group: 'A' },
        { email: 'user@example.com', password: 'pw', group: 'B' }
      ];
      const saved = store.replaceEmails(records).emails;
      assert.equal(saved.length, 1);
      assert.equal(saved[0].password, 'pw');
      assert.equal(saved[0].group, 'B');`, dir, dbPath);

    const finalDb = new Database(dbPath, { readonly: true });
    assert.equal(finalDb.prepare('SELECT COUNT(*) AS count FROM emails').get().count, 1);
    assert.deepEqual(finalDb.prepare('SELECT password, group_name FROM emails').get(), { password: 'pw', group_name: 'B' });
    finalDb.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function insertInto(db, email, password, group) {
  db.prepare('INSERT INTO emails (email, password, group_name) VALUES (?, ?, ?)').run(email, password, group);
}

test('migration replaces a non-unique identity index even without existing duplicates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-index-'));
  const dbPath = path.join(dir, 'mail.db');
  try {
    runStore("require('./store-db')", dir, dbPath);
    const seed = new Database(dbPath);
    seed.exec('DROP INDEX idx_emails_identity; CREATE INDEX idx_emails_identity ON emails(lower(trim(email)))');
    insertInto(seed, 'Alice@Example.com', 'pw', 'A');
    seed.close();

    runStore("require('./store-db')", dir, dbPath);
    const migrated = new Database(dbPath);
    try {
      const index = migrated.prepare('PRAGMA index_list(emails)').all().find(row => row.name === 'idx_emails_identity');
      assert.equal(index.unique, 1);
      assert.equal(migrated.prepare('SELECT COUNT(*) AS count FROM emails').get().count, 1);
      assert.throws(() => insertInto(migrated, ' alice@example.com ', 'other', 'B'));
    } finally {
      migrated.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
