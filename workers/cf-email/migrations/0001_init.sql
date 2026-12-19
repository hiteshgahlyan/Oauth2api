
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
