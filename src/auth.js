const express = require('express');
const bcrypt  = require('bcrypt');
const path    = require('path');
const fs      = require('fs');
const db      = require('./database');

const router = express.Router();

const dataDir    = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const avatarsDir = path.join(dataDir, 'avatars');
if (!fs.existsSync(avatarsDir)) fs.mkdirSync(avatarsDir, { recursive: true });

function saveAvatarFile(userId, dataUrl) {
  const match = dataUrl.match(/^data:(image\/[\w+.-]+);base64,(.+)$/);
  if (!match) return dataUrl; // niet herkend, ongewijzigd teruggeven

  const mime = match[1].toLowerCase();
  // SVG kan JavaScript bevatten; weiger het
  if (mime.includes('svg')) return null;

  const ext  = mime.split('/')[1].replace('jpeg', 'jpg').replace('+xml', '');
  const data = Buffer.from(match[2], 'base64');
  // Max 2 MB
  if (data.length > 2 * 1024 * 1024) return 'TOO_LARGE';
  const newFile = path.join(avatarsDir, `${userId}.${ext}`);

  // Verwijder eventuele oude avatarbestanden met een andere extensie (#9)
  for (const candidate of ['jpg', 'jpeg', 'png', 'gif', 'webp']) {
    if (candidate === ext) continue;
    const old = path.join(avatarsDir, `${userId}.${candidate}`);
    try { fs.unlinkSync(old); } catch (_) {}
  }

  fs.writeFileSync(newFile, data);
  return `/avatars/${userId}.${ext}`;
}

function validatePassword(pw) {
  if (pw.length < 8)          return 'Wachtwoord moet minimaal 8 tekens zijn';
  if (!/[A-Z]/.test(pw))      return 'Wachtwoord moet minimaal 1 hoofdletter bevatten';
  if (!/[a-z]/.test(pw))      return 'Wachtwoord moet minimaal 1 kleine letter bevatten';
  if (!/[0-9]/.test(pw))      return 'Wachtwoord moet minimaal 1 cijfer bevatten';
  return null;
}

// Registreren
router.post('/register', async (req, res) => {
  const { username, display_name, password, level } = req.body;

  const trimmedName     = (display_name || '').trim();
  const trimmedUsername = (username || '').trim().toLowerCase();

  if (!trimmedUsername || !trimmedName || !password) {
    return res.status(400).json({ error: 'Vul alle velden in' });
  }
  if (trimmedName.length > 50)     return res.status(400).json({ error: 'Weergavenaam mag maximaal 50 tekens zijn' });
  if (trimmedUsername.length > 30) return res.status(400).json({ error: 'Gebruikersnaam mag maximaal 30 tekens zijn' });

  const pwError = validatePassword(password);
  if (pwError) return res.status(400).json({ error: pwError });

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(trimmedUsername);
  if (existing) {
    return res.status(409).json({ error: 'Gebruikersnaam is al in gebruik' });
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    const result = db.prepare(
      'INSERT INTO users (username, display_name, password_hash, level) VALUES (?, ?, ?, ?)'
    ).run(trimmedUsername, trimmedName, hash, null);

    req.session.userId = result.lastInsertRowid;
    req.session.displayName = trimmedName;
    req.session.username = trimmedUsername;
    req.session.level = null;

    res.json({ success: true, userId: result.lastInsertRowid, display_name: trimmedName, username: trimmedUsername, level: null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server fout bij registreren' });
  }
});

// Inloggen
router.post('/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Vul gebruikersnaam en wachtwoord in' });
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username.toLowerCase());
  if (!user) {
    return res.status(401).json({ error: 'Verkeerde gebruikersnaam of wachtwoord' });
  }

  try {
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Verkeerde gebruikersnaam of wachtwoord' });
    }

    req.session.userId = user.id;
    req.session.displayName = user.display_name;
    req.session.username = user.username;
    req.session.level = user.level;

    res.json({ success: true, userId: user.id, display_name: user.display_name, username: user.username, level: user.level });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server fout bij inloggen' });
  }
});

// Uitloggen
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

// Huidige gebruiker ophalen (altijd uit DB zodat sessie-stale data niet doorlekt)
router.get('/me', (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'Niet ingelogd' });
  }
  const user = db.prepare('SELECT display_name, username, level, avatar, is_admin FROM users WHERE id = ?').get(req.session.userId);
  if (!user) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'Niet ingelogd' });
  }
  res.json({
    userId:       req.session.userId,
    display_name: user.display_name,
    username:     user.username || null,
    level:        user.level || null,
    avatar:       user.avatar || null,
    is_admin:     !!user.is_admin,
  });
});

// Profiel bijwerken
router.put('/profile', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Niet ingelogd' });

  const { display_name, username, level, current_password, new_password, avatar } = req.body;
  const userId = req.session.userId;

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'Gebruiker niet gevonden' });

  // Wachtwoord wijzigen vereist huidig wachtwoord
  if (new_password) {
    if (!current_password) return res.status(400).json({ error: 'Voer je huidige wachtwoord in' });
    const match = await bcrypt.compare(current_password, user.password_hash);
    if (!match) return res.status(401).json({ error: 'Huidig wachtwoord is onjuist' });
    const pwError = validatePassword(new_password);
    if (pwError) return res.status(400).json({ error: pwError });
  }

  // Gebruikersnaam uniekheidscheck
  if (username && username.toLowerCase() !== user.username) {
    const existing = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(username.toLowerCase(), userId);
    if (existing) return res.status(409).json({ error: 'Gebruikersnaam is al in gebruik' });
  }

  const lvl = level ? parseInt(level, 10) : user.level;
  if (lvl && (lvl < 1 || lvl > 9)) return res.status(400).json({ error: 'Niveau moet tussen 1 en 9 zijn' });

  try {
    let hash = user.password_hash;
    if (new_password) hash = await bcrypt.hash(new_password, 12);

    // Sla base64-avatar op als bestand; bewaar alleen het pad in de DB
    let avatarValue = avatar !== undefined ? avatar : user.avatar;
    if (avatarValue && avatarValue.startsWith('data:image/')) {
      const saved = saveAvatarFile(userId, avatarValue);
      if (saved === null) return res.status(400).json({ error: 'SVG-bestanden zijn niet toegestaan als avatar' });
      if (saved === 'TOO_LARGE') return res.status(400).json({ error: 'Profielfoto mag maximaal 2 MB zijn' });
      avatarValue = saved;
    }

    db.prepare(`
      UPDATE users SET
        display_name  = ?,
        username      = ?,
        level         = ?,
        password_hash = ?,
        avatar        = ?
      WHERE id = ?
    `).run(
      display_name || user.display_name,
      username ? username.toLowerCase() : user.username,
      lvl || null,
      hash,
      avatarValue,
      userId
    );

    // Sessie bijwerken
    req.session.displayName = display_name || user.display_name;
    req.session.username = username ? username.toLowerCase() : user.username;
    req.session.level = lvl || null;

    res.json({
      success: true,
      display_name: req.session.displayName,
      username: username ? username.toLowerCase() : user.username,
      level: req.session.level,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server fout bij opslaan' });
  }
});

// Wachtwoord resetten is verplaatst naar /api/admin/users/:id/reset-password
router.post('/reset-password', (req, res) => {
  res.status(410).json({ error: 'Wachtwoord resetten is alleen mogelijk via een admin. Neem contact op met een beheerder.' });
});

// Alle gebruikers ophalen (voor Buddies tab), optioneel gefilterd op naam (#I)
router.get('/users', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Niet ingelogd' });
  const myId = req.session.userId;
  const q    = req.query.q?.trim();

  const params = [myId, myId];
  let extra = '';
  if (q) {
    extra = 'AND (u.display_name LIKE ? OR u.username LIKE ?)';
    params.push(`%${q}%`, `%${q}%`);
  }

  const users = db.prepare(`
    SELECT u.id, u.display_name, u.username, u.level, u.avatar,
           COUNT(DISTINCT b.id) AS games_together
    FROM users u
    LEFT JOIN participants p1 ON p1.user_id = u.id
    LEFT JOIN bookings b ON b.id = p1.booking_id
    LEFT JOIN participants p2 ON p2.booking_id = b.id AND p2.user_id = ?
    WHERE u.id != ? ${extra}
    GROUP BY u.id
    ORDER BY games_together DESC, u.display_name ASC
    ${q ? 'LIMIT 20' : 'LIMIT 100'}
  `).all(...params);

  res.json(users);
});

module.exports = router;
