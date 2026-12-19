'use strict';
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS domain_messages (
 id INTEGER PRIMARY KEY, channel TEXT NOT NULL, dedupe_key TEXT NOT NULL,
 recipient TEXT NOT NULL, domain TEXT NOT NULL, envelope_to TEXT, envelope_from TEXT,
 header_from TEXT, header_to TEXT, message_id TEXT, source_email_id TEXT, source_message_id TEXT,
 received_at INTEGER NOT NULL, ingested_at INTEGER NOT NULL, subject TEXT NOT NULL,
 body_text TEXT NOT NULL, body_html TEXT NOT NULL, attachments_json TEXT,
 raw_headers BLOB, raw_mime BLOB, raw_size INTEGER, raw_sha256 TEXT, otp_json TEXT, body_truncated INTEGER NOT NULL DEFAULT 0, attachment_count INTEGER NOT NULL DEFAULT 0,
 UNIQUE(channel, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_dm_recipient_time ON domain_messages(recipient, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_dm_domain_time ON domain_messages(domain, received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_dm_otp_time ON domain_messages(recipient, received_at DESC, id DESC) WHERE otp_json IS NOT NULL;
`;
const columns = 'channel dedupe_key recipient domain envelope_to envelope_from header_from header_to message_id source_email_id source_message_id received_at ingested_at subject body_text body_html attachments_json raw_headers raw_mime raw_size raw_sha256 otp_json body_truncated attachment_count'.split(' ');
const EXTRA_SQL = `
CREATE TABLE IF NOT EXISTS domain_addresses (
 recipient TEXT PRIMARY KEY, domain TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
 message_count INTEGER NOT NULL DEFAULT 0, last_received_at INTEGER, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_da_domain_time ON domain_addresses(domain,last_received_at DESC,recipient);
CREATE INDEX IF NOT EXISTS idx_dm_domain_otp ON domain_messages(domain,received_at DESC,id DESC) WHERE otp_json IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS dm_address_insert AFTER INSERT ON domain_messages BEGIN
 INSERT INTO domain_addresses(recipient,domain,message_count,last_received_at,updated_at)
 VALUES(NEW.recipient,NEW.domain,1,NEW.received_at,NEW.ingested_at)
 ON CONFLICT(recipient) DO UPDATE SET message_count=message_count+1,
 last_received_at=MAX(COALESCE(last_received_at,NEW.received_at),NEW.received_at);
END;
`;
function migrateDomainSchema(db) {
 db.transaction(()=>{
 const names=new Set(db.prepare('PRAGMA table_info(domain_messages)').all().map(r=>r.name));
 for(const name of ['body_truncated','attachment_count']) if(!names.has(name)) db.exec(`ALTER TABLE domain_messages ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
 db.exec(EXTRA_SQL);
 if(!names.has('attachment_count')) {
  for(const r of db.prepare('SELECT id,attachments_json FROM domain_messages').all()) db.prepare('UPDATE domain_messages SET attachment_count=? WHERE id=?').run(JSON.parse(r.attachments_json || '[]').length,r.id);
  db.exec(`INSERT INTO domain_addresses(recipient,domain,message_count,last_received_at,updated_at)
   SELECT recipient,domain,COUNT(*),MAX(received_at),MAX(ingested_at) FROM domain_messages GROUP BY recipient
   ON CONFLICT(recipient) DO UPDATE SET message_count=excluded.message_count,last_received_at=excluded.last_received_at;`);
 }
 }).immediate();
}
function createDomainRepository(db) {
    const insert = db.prepare(`INSERT INTO domain_messages (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')}) ON CONFLICT(channel, dedupe_key) DO NOTHING`);
    function filter(input) {
        const clauses = [input.recipient ? 'recipient = ?' : 'domain = ?'];
        const values = [input.recipient || input.domain];
        for (const [key, op] of [['from', '>='], ['to', '<']]) if (input[key] !== undefined) { clauses.push(`received_at ${op} ?`); values.push(input[key]); }
        return { sql: clauses.join(' AND '), values };
    }
    return {
        listAddresses(input) {
          const to=Date.now()+1,from=to-600000;
          return db.prepare(`SELECT a.*,
            (SELECT subject FROM domain_messages WHERE recipient=a.recipient ORDER BY received_at DESC,id DESC LIMIT 1) AS latest_subject,
            (SELECT otp_json FROM domain_messages WHERE recipient=a.recipient AND received_at>=? AND received_at<? AND otp_json IS NOT NULL ORDER BY received_at DESC,id DESC LIMIT 1) AS latest_otp_json
            FROM domain_addresses a WHERE domain=? ORDER BY last_received_at DESC,recipient LIMIT ? OFFSET ?`).all(from,to,input.domain,input.limit+1,input.offset);
        },
        setNote(input) {
          db.prepare(`INSERT INTO domain_addresses(recipient,domain,note,updated_at) VALUES(?,?,?,?) ON CONFLICT(recipient) DO UPDATE SET note=excluded.note,updated_at=excluded.updated_at`).run(input.recipient,input.domain,input.note,input.updatedAt);
          return db.prepare('SELECT * FROM domain_addresses WHERE recipient=?').get(input.recipient);
        },
        listOtps(input) {const f=filter(input); return db.prepare(`SELECT m.*,a.note FROM (SELECT id,recipient,channel,header_from,envelope_from,subject,received_at,otp_json FROM domain_messages WHERE ${f.sql} AND otp_json IS NOT NULL ORDER BY received_at DESC,id DESC LIMIT ? OFFSET ?) m LEFT JOIN domain_addresses a ON a.recipient=m.recipient ORDER BY m.received_at DESC,m.id DESC`).all(...f.values,input.limit+1,input.offset);},
        insertMessage(record) {
            const result = insert.run(...columns.map(key => (key === 'body_truncated' ? record[key] ?? 0 : key === 'attachment_count' ? record[key] ?? JSON.parse(record.attachments_json || '[]').length : record[key] ?? null)));
            const duplicate = Number(result.changes) === 0;
            const id = duplicate ? db.prepare('SELECT id FROM domain_messages WHERE channel = ? AND dedupe_key = ?').get(record.channel, record.dedupe_key).id : Number(result.lastInsertRowid);
            return { ok: true, id, duplicate };
        },
        listMessages(input) {
            const f = filter(input);
            return db.prepare(`SELECT id, channel, recipient, header_from, envelope_from, subject, received_at, attachment_count, body_truncated, raw_mime IS NOT NULL AS has_raw FROM domain_messages WHERE ${f.sql} ORDER BY received_at DESC, id DESC LIMIT ? OFFSET ?`).all(...f.values, input.limit + 1, input.offset);
        },
        getLatestMessage(input) {
            const f = filter(input);
            return db.prepare(`SELECT * FROM domain_messages WHERE ${f.sql} ORDER BY received_at DESC, id DESC LIMIT 1`).get(...f.values) || null;
        },
        getMessageById(id) { return db.prepare('SELECT * FROM domain_messages WHERE id = ?').get(id) || null; },
        getLatestOtp(input) {
            return db.prepare(`SELECT id, recipient, channel, header_from, envelope_from, subject, received_at, otp_json FROM domain_messages WHERE recipient = ? AND received_at >= ? AND received_at < ? AND otp_json IS NOT NULL ORDER BY received_at DESC, id DESC LIMIT 1`).get(input.recipient, input.from, input.to) || null;
        }
    };
}
module.exports = { SCHEMA_SQL, EXTRA_SQL, columns, migrateDomainSchema, createDomainRepository };
