"""Run SQL extracted from store-db.js with Python's standard SQLite driver."""
import pathlib
import re
import sqlite3
import unittest

SOURCE = pathlib.Path('store-db.js').read_text()

class ImportSQL(unittest.TestCase):
    def test_migration_import_and_rollback(self):
        db = sqlite3.connect(':memory:')
        schema = re.search(r'db.exec\(`(.*?)`\);', SOURCE, re.S)[1]
        db.executescript(schema)
        for field in ['last_refresh_at', 'refresh_status', 'refresh_error']:
            db.execute(f'ALTER TABLE emails ADD COLUMN {field} TEXT')
        for password, stamp in [('first', '2026-01-01'), ('latest', '2026-12-01'), ('tie winner', '2026-12-01')]:
            db.execute('INSERT INTO emails(email,password,updated_at) VALUES(?,?,?)', (' A@example.com ', password, stamp))
        db.execute("CREATE UNIQUE INDEX idx_emails_identity ON emails(lower(trim(email)),password,group_name)")
        db.commit()
        backup = sqlite3.connect(':memory:')
        db.backup(backup)
        migration = re.search(r'db.exec\(`(DELETE FROM emails WHERE id IN .*?)`\)', SOURCE, re.S)[1]
        with db:
            db.execute(migration)
            db.execute('DROP INDEX idx_emails_identity')
            db.execute('CREATE UNIQUE INDEX idx_emails_identity ON emails(lower(trim(email)))')
        self.assertEqual(db.execute('SELECT id,password FROM emails').fetchall(), [(3, 'tie winner')])
        self.assertEqual(backup.execute('SELECT COUNT(*) FROM emails').fetchone()[0], 3)
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("INSERT INTO emails(email) VALUES('a@example.com')")
        db.rollback()
        update = re.search(r'const update = db.prepare\(`(.*?)`\)', SOURCE, re.S)[1]
        db.execute("UPDATE emails SET refresh_token='rotated',last_refresh_at='2026',refresh_status='success'")
        db.commit()
        item = dict(id=3,email='a@example.com',password='new',clientId='',refreshToken='',note='',group='B')
        with db:
            db.execute(update, item)
        self.assertEqual(db.execute('SELECT id,password,client_id,refresh_token,last_refresh_at,refresh_status,refresh_error FROM emails').fetchone(), (3,'new','','',None,None,None))
        with self.assertRaises(sqlite3.IntegrityError):
            with db:
                db.execute(update, dict(item, password='rollback'))
                db.execute('INSERT INTO emails(email) VALUES(NULL)')
        self.assertEqual(db.execute('SELECT password FROM emails').fetchone()[0], 'new')

if __name__ == '__main__':
    unittest.main()
