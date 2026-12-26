const Database = require('better-sqlite3');
const path = require('path');

// DATA_DIR env var voor cloud deployments (bijv. Railway persistent volume)
const fs = require('fs');
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_PATH = path.join(dataDir, 'padel.db');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(DB_PATH);

// WAL mode voor betere performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Schema aanmaken
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    location TEXT NOT NULL,
    date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    notes TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS participants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    is_extra INTEGER NOT NULL DEFAULT 0,
    joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(booking_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS buddies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    buddy_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, buddy_id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    read_at DATETIME
  );

  CREATE TABLE IF NOT EXISTS booking_guests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    guest_name TEXT NOT NULL,
    added_by INTEGER REFERENCES users(id),
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS availability (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    start_time TEXT,
    end_time TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, date)
  );

  CREATE TABLE IF NOT EXISTS booking_payment_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    payment_url TEXT NOT NULL,
    target_user_ids TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Migraties: ALTER TABLE heeft try/catch nodig (mislukt als kolom al bestaat)
// CREATE TABLE IF NOT EXISTS zit hierboven in db.exec – geen try/catch nodig
const migrate = (sql) => { try { db.exec(sql); } catch (_) {} };
migrate('ALTER TABLE users ADD COLUMN level INTEGER');
migrate('ALTER TABLE users ADD COLUMN avatar TEXT');
migrate('ALTER TABLE users ADD COLUMN is_admin INTEGER DEFAULT 0');
migrate('ALTER TABLE bookings ADD COLUMN payment_url TEXT');
migrate('ALTER TABLE participants ADD COLUMN paid_at DATETIME');
migrate('ALTER TABLE bookings ADD COLUMN is_private INTEGER DEFAULT 0');
migrate('ALTER TABLE bookings ADD COLUMN invite_token TEXT');
migrate('ALTER TABLE bookings ADD COLUMN payment_target_users TEXT');
migrate('ALTER TABLE booking_payment_links ADD COLUMN added_by INTEGER REFERENCES users(id)');
migrate('ALTER TABLE bookings ADD COLUMN series_id TEXT');
migrate('ALTER TABLE users ADD COLUMN ical_token TEXT');
migrate('ALTER TABLE communities ADD COLUMN max_players INTEGER NOT NULL DEFAULT 4');

// Indexes voor performance (veilig met IF NOT EXISTS)
migrate('CREATE INDEX IF NOT EXISTS idx_participants_booking  ON participants(booking_id)');
migrate('CREATE INDEX IF NOT EXISTS idx_participants_user     ON participants(user_id)');
migrate('CREATE INDEX IF NOT EXISTS idx_members_user         ON community_members(user_id)');
migrate('CREATE INDEX IF NOT EXISTS idx_bookings_date        ON bookings(date)');
migrate('CREATE INDEX IF NOT EXISTS idx_bookings_community   ON bookings(community_id)');
migrate('CREATE INDEX IF NOT EXISTS idx_bookings_created_by  ON bookings(created_by)');
migrate('CREATE INDEX IF NOT EXISTS idx_bookings_series      ON bookings(series_id)');
migrate('CREATE INDEX IF NOT EXISTS idx_notifications_user   ON notifications(user_id)');
migrate('CREATE INDEX IF NOT EXISTS idx_messages_receiver    ON messages(receiver_id)');

// Speelgroepen (communities) tabellen
db.exec(`
  CREATE TABLE IF NOT EXISTS communities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS community_members (
    community_id INTEGER NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (community_id, user_id)
  );
`);

migrate('ALTER TABLE bookings ADD COLUMN community_id INTEGER REFERENCES communities(id)');

// Maak 'Los Padeloos' aan en migreer bestaande data
{
  let losRow = db.prepare("SELECT id FROM communities WHERE name = 'Los Padeloos'").get();
  if (!losRow) {
    const r = db.prepare("INSERT INTO communities (name) VALUES ('Los Padeloos')").run();
    losRow = { id: r.lastInsertRowid };
    console.log(`[database] community 'Los Padeloos' aangemaakt (id ${losRow.id})`);
  }
  const losId = losRow.id;
  // Alleen gebruikers zonder énige speelgroep toevoegen aan Los Padeloos (eenmalige migratie)
  const addedMembers = db.prepare(
    "INSERT OR IGNORE INTO community_members (community_id, user_id) SELECT ?, id FROM users WHERE id NOT IN (SELECT DISTINCT user_id FROM community_members)"
  ).run(losId).changes;
  const updatedBookings = db.prepare(
    "UPDATE bookings SET community_id = ? WHERE community_id IS NULL"
  ).run(losId).changes;
  if (addedMembers > 0) console.log(`[database] ${addedMembers} gebruiker(s) toegevoegd aan Los Padeloos`);
  if (updatedBookings > 0) console.log(`[database] ${updatedBookings} potje(s) gemigreerd naar Los Padeloos`);
}

// Groepschat tabellen
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS group_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id  INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS group_message_reads (
    group_id     INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, user_id)
  );
`);

// Buddy-verzoeken (#G) en in-app notificaties (#H)
db.exec(`
  CREATE TABLE IF NOT EXISTS buddy_requests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    from_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status       TEXT NOT NULL DEFAULT 'pending',
    created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(from_user_id, to_user_id)
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type       TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT,
    url        TEXT,
    read_at    DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Migreer bestaande betaallinks naar nieuwe tabel
{
  const toMigrate = db.prepare(
    "SELECT id, payment_url, payment_target_users FROM bookings WHERE payment_url IS NOT NULL"
  ).all();
  let migrated = 0;
  for (const row of toMigrate) {
    const exists = db.prepare("SELECT 1 FROM booking_payment_links WHERE booking_id = ?").get(row.id);
    if (!exists) {
      let targetCsv = null;
      if (row.payment_target_users) {
        try {
          const arr = JSON.parse(row.payment_target_users);
          if (Array.isArray(arr) && arr.length) targetCsv = arr.join(',');
        } catch (_) {}
      }
      db.prepare("INSERT INTO booking_payment_links (booking_id, payment_url, target_user_ids) VALUES (?, ?, ?)")
        .run(row.id, row.payment_url, targetCsv);
      migrated++;
    }
    db.prepare("UPDATE bookings SET payment_url = NULL, payment_target_users = NULL WHERE id = ?").run(row.id);
  }
  if (migrated) console.log(`[database] ${migrated} betaallink(s) gemigreerd naar booking_payment_links`);
}

// Stel standaard admin in via env var (#15 – geen hardcoded gebruikersnaam)
const adminUser = process.env.ADMIN_USERNAME || 'joosts';
migrate(`UPDATE users SET is_admin = 1 WHERE username = '${adminUser.replace(/'/g, "''")}'`);

// Stel admin-gebruiker in als created_by voor Los Padeloos als dat nog null is
{
  const admin = db.prepare("SELECT id FROM users WHERE username = ?").get(adminUser);
  if (admin) {
    const changed = db.prepare(
      "UPDATE communities SET created_by = ? WHERE name = 'Los Padeloos' AND created_by IS NULL"
    ).run(admin.id).changes;
    if (changed > 0) console.log(`[database] ${adminUser} ingesteld als aanmaker van Los Padeloos`);
  }
}

// Herstel messages tabel als het schema incorrect is (legacy safeguard)
{
  const cols = db.prepare('PRAGMA table_info(messages)').all().map(c => c.name);
  if (cols.length > 0 && !cols.includes('sender_id')) {
    console.log('[database] messages tabel heeft verkeerd schema, opnieuw aanmaken. Kolommen:', cols);
    db.exec('DROP TABLE messages');
    db.exec(`CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      read_at DATETIME
    )`);
    console.log('[database] messages tabel opnieuw aangemaakt');
  }
}

// Log welke tabellen aanwezig zijn bij opstarten
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
console.log('[database] tabellen bij opstarten:', tables.map(t => t.name).join(', '));

module.exports = db;
