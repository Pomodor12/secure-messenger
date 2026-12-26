require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const path = require('path');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const webpush = require('web-push');
const {validSubscription} = require('./push-policy.cjs');

// --- Security: JWT Secret ---
const {resolveSecrets, FIELDS}=require('./deploy-secrets.cjs');
const persistentSecrets=resolveSecrets(process.env);
for (const name of FIELDS) if (persistentSecrets[name]) process.env[name]=persistentSecrets[name];
if (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'default_secret_change_me_in_production') {
  process.env.JWT_SECRET = crypto.randomBytes(64).toString('hex');
  console.warn('WARNING: JWT_SECRET was not set. Generated random secret. Set JWT_SECRET env var for persistence!');
}

const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');

// --- Web Push (VAPID) ---
let VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY;
let VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
  const vapidKeys = webpush.generateVAPIDKeys();
  VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  console.warn('WARNING: VAPID keys generated randomly. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY env vars for persistence!');
}
webpush.setVapidDetails('mailto:admin@pigeon-messenger.app', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

// --- Security: CORS ---
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim())
  : ['http://localhost:3000', 'http://localhost:3001'];

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) return callback(null, true);
    if (process.env.NODE_ENV !== 'production') {
      try {
        const { hostname } = require('url').parse(origin);
        if (hostname === 'localhost' || hostname === '127.0.0.1') return callback(null, true);
      } catch (e) {}
    }
    callback(null, false);
  },
  credentials: true,
};

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const io = new Server(server, {
  cors: corsOptions,
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (process.env.NODE_ENV !== 'production' || !origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(null, false);
  },
});

// --- Security: Helmet ---
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'", ...allowedOrigins.map(origin => origin.replace(/^http/, 'ws'))],
      fontSrc: ["'self'", "data:"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
      workerSrc: ["'self'", "blob:"],
    },
  },
  crossOriginEmbedderPolicy: false,
}));

app.use(cors(corsOptions));

// --- Security: Rate Limiting ---
// Bound total pre-auth work, including distributed abuse through many IPs.
const authGlobalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 240, keyGenerator: () => 'auth',
  message: { error: 'Слишком много попыток. Попробуйте позже.' },
  standardHeaders: true, legacyHeaders: false,
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Слишком много попыток. Попробуйте через 15 минут.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 100,
  message: { error: 'Слишком много запросов.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const messageLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 60,
  message: { error: 'Слишком много сообщений.' },
});

app.use(express.json({ limit: '1mb' }));

// --- Security: Additional Headers ---
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// --- Utilities ---
function sanitize(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/[<>&"'\/\\]/g, '').trim().slice(0, 300);
}

function encryptServer(text) {
  try {
    const iv = crypto.randomBytes(16);
    const key = Buffer.from(ENCRYPTION_KEY, 'hex');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const tag = cipher.getAuthTag().toString('hex');
    return { encrypted, iv: iv.toString('hex'), tag };
  } catch (e) {
    return null;
  }
}

function decryptServer(encrypted, ivHex, tagHex) {
  try {
    const key = Buffer.from(ENCRYPTION_KEY, 'hex');
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (e) {
    return null;
  }
}

// --- Database (PostgreSQL) ---
app.get('/health', (req, res) => res.json({ status: 'ok' }));

const { databaseConfig } = require('./database-config.cjs');
const pool = new Pool(databaseConfig(process.env));

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      emoji TEXT DEFAULT NULL,
      public_key TEXT DEFAULT NULL,
      status TEXT DEFAULT 'Общаюсь в FROGy',
      status_frame TEXT DEFAULT 'solid',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chats (
      id SERIAL PRIMARY KEY,
      name TEXT,
      is_group INTEGER DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_members (
      chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      joined_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (chat_id, user_id)
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id),
      content TEXT,
      content_encrypted TEXT,
      content_iv TEXT,
      content_tag TEXT,
      encrypted_content TEXT,
      iv TEXT,
      message_type TEXT DEFAULT 'text',
      reply_to INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      reactions TEXT DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Migration: add reply_to and reactions if missing
  try {
    const colCheck = await pool.query(`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'messages' AND column_name IN ('reply_to', 'reactions')
    `);
    const existingCols = colCheck.rows.map(r => r.column_name);

    if (!existingCols.includes('reply_to')) {
      await pool.query(`ALTER TABLE messages ADD COLUMN reply_to INTEGER REFERENCES messages(id) ON DELETE SET NULL`);
      console.log('Migration: added reply_to column');
    }
    if (!existingCols.includes('reactions')) {
      await pool.query(`ALTER TABLE messages ADD COLUMN reactions TEXT DEFAULT '{}'`);
      console.log('Migration: added reactions column');
    }
  } catch (e) {
    console.error('Migration error:', e.message);
  }

  await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS reaction_revision INTEGER NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_message_id UUID');
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS messages_client_id ON messages(chat_id, user_id, client_message_id)');
  await pool.query('CREATE INDEX IF NOT EXISTS messages_chat_created ON messages(chat_id, created_at DESC, id DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members(user_id, chat_id)');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(user_id, endpoint)
    )
  `);

  console.log('Database initialized');
}

const onlineUsers = new Map();
const userRoom = id => `user_${id}`;
const positiveId = value => {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (!/^\d+$/.test(String(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? id : null;
};
const MAX_CHAT_MEMBERS = 51; // creator + up to 50 invited accounts
function memberIdList(values) {
  if (!Array.isArray(values) || !values.length || values.length > 50) return null;
  const ids = values.map(positiveId);
  return ids.every(Boolean) ? [...new Set(ids)] : null;
}
async function inTransaction(work) {
  const db = await pool.connect();
  let releaseError;
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally { db.release(releaseError); }
}
async function chatMemberIds(chatId) {
  const { rows } = await pool.query('SELECT user_id FROM chat_members WHERE chat_id = $1', [chatId]);
  return rows.map(row => row.user_id);
}
function emitToUsers(ids, event, data) {
  const rooms = [...new Set(ids)].map(userRoom);
  if (rooms.length) io.to(rooms).emit(event, data);
}
async function emitToMembers(chatId, event, data, extraIds = []) {
  emitToUsers([...(await chatMemberIds(chatId)), ...extraIds], event, data);
}
async function isMember(chatId, userId) {
  const {rows} = await pool.query('SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2', [chatId,userId]);
  return rows.length > 0;
}
// bcrypt runs on this process: avoid an unbounded queue on a small host.
// Use a real same-cost dummy hash for an absent account, never an invalid hash.
const dummyHash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 12);
let authInFlight = 0;
const validUsername = value => typeof value === 'string' && /^[a-zA-Z0-9_]{3,30}$/.test(value);
const validPassword = value => typeof value === 'string' && value.length >= 8 && Buffer.byteLength(value, 'utf8') <= 72;
function authCapacity(req, res, next) {
  if (authInFlight >= 4) {
    res.setHeader('Retry-After', '3');
    return res.status(429).json({error: 'Сервер занят. Попробуйте через несколько секунд.'});
  }
  authInFlight++;
  // Release only when the handler finishes, not when a client disconnects.
  next();
}


// --- Auth Middleware ---
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.sendStatus(401);
  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) return res.sendStatus(403);
    req.user = user;
    next();
  });
}

async function requireGroupCreator(req, res, next) {
  try {
    const { rows } = await pool.query('SELECT is_group, created_by FROM chats WHERE id = $1', [req.params.chatId]);
    const chat = rows[0];
    if (!chat) return res.status(404).json({ error: 'Чат не найден' });
    if (!chat.is_group) return res.status(400).json({ error: 'Нельзя редактировать личный чат' });
    if (chat.created_by !== req.user.id) return res.status(403).json({ error: 'Нет прав' });
    req.chat = chat;
    next();
  } catch (err) {
    return res.status(500).json({ error: 'Database error' });
  }
}

async function requireChatMember(req, res, next) {
  try {
    const chatId = req.params.chatId || req.params.id;
    const { rows } = await pool.query('SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2',
      [chatId, req.user.id]);
    if (rows.length === 0) return res.status(403).json({ error: 'Вы не участник этого чата' });
    next();
  } catch (err) {
    return res.status(500).json({ error: 'Database error' });
  }
}

// --- Auth Endpoints ---
app.post('/api/auth/register', authGlobalLimiter, authLimiter, authCapacity, async (req, res) => {
  try {
    const {username, password} = req.body || {};
    if (!validUsername(username)) {
      return res.status(400).json({ error: 'Имя: 3-30 символов, только буквы, цифры и _' });
    }
    if (!validPassword(password)) {
      return res.status(400).json({ error: 'Пароль: минимум 8 символов, максимум 72 байта UTF-8' });
    }
    const hashedPassword = await bcrypt.hash(password, 12);
    const { rows } = await pool.query(
      "INSERT INTO users (username, password, status) VALUES ($1, $2, 'Общаюсь в FROGy') RETURNING id",
      [username, hashedPassword]
    );
    const userId = rows[0].id;
    const token = jwt.sign({ id: userId, username }, process.env.JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { id: userId, username } });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(400).json({ error: 'Пользователь уже существует' });
    }
    res.status(500).json({ error: 'Ошибка сервера' });
  } finally { authInFlight--; }
});

app.post('/api/auth/login', authGlobalLimiter, authLimiter, authCapacity, async (req, res) => {
  try {
    const {login, password} = req.body || {};
    const invalid = () => res.status(400).json({ error: 'Неверное имя пользователя или пароль' });
    if (!validUsername(login) || !validPassword(password)) return invalid();
    const { rows } = await pool.query('SELECT id, username, password, emoji, status FROM users WHERE username = $1', [login]);
    const user = rows[0];
    const valid = await bcrypt.compare(password, user ? user.password : dummyHash);
    if (!user || !valid) return invalid();
    const token = jwt.sign({ id: user.id, username: user.username }, process.env.JWT_SECRET, { expiresIn: '30d' });
    res.json({
      token,
      user: { id: user.id, username: user.username, emoji: user.emoji, status: user.status }
    });
  } catch (error) {
    res.status(500).json({ error: 'Ошибка сервера' });
  } finally { authInFlight--; }
});

app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, username, emoji, status FROM users WHERE id = $1', [req.user.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Пользователь не найден' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.put('/api/auth/profile', authenticateToken, async (req, res) => {
  const { status } = req.body;
  const safeStatus = status ? sanitize(status).slice(0, 200) : null;
  try {
    await pool.query('UPDATE users SET status = COALESCE($1, status) WHERE id = $2', [safeStatus, req.user.id]);
    res.json({ message: 'Профиль обновлён' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.put('/api/auth/emoji', authenticateToken, async (req, res) => {
  const { emoji } = req.body;
  if (!emoji || typeof emoji !== 'string' || emoji.length > 10) {
    return res.status(400).json({ error: 'Неверный эмодзи' });
  }
  try {
    await pool.query('UPDATE users SET emoji = $1 WHERE id = $2', [emoji, req.user.id]);
    io.emit('emoji_changed', { userId: req.user.id, emoji });
    res.json({ message: 'Эмодзи обновлён', emoji });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.put('/api/auth/status-frame', authenticateToken, async (req, res) => {
  const { statusFrame } = req.body;
  const allowed = ['solid', 'dashed', 'double', 'rounded', 'cloud'];
  const frame = allowed.includes(statusFrame) ? statusFrame : 'solid';
  try {
    await pool.query('UPDATE users SET status_frame = $1 WHERE id = $2', [frame, req.user.id]);
    io.emit('status_frame_changed', { userId: req.user.id, statusFrame: frame });
    res.json({ message: 'Рамка статуса обновлена', statusFrame: frame });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.put('/api/auth/public-key', authenticateToken, async (req, res) => {
  const { publicKey } = req.body;
  if (!publicKey || typeof publicKey !== 'string') {
    return res.status(400).json({ error: 'Публичный ключ обязателен' });
  }
  try {
    await pool.query('UPDATE users SET public_key = $1 WHERE id = $2', [publicKey, req.user.id]);
    res.json({ message: 'Ключ обновлён' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// --- Push Notifications ---
app.get('/api/push/vapid-key', authenticateToken, (req, res) => {
  res.json({ publicKey: VAPID_PUBLIC_KEY });
});

app.post('/api/push/subscribe', authenticateToken, async (req, res) => {
  const { endpoint, p256dh, auth } = req.body;
  if (!validSubscription({endpoint, p256dh, auth})) {
    return res.status(400).json({ error: 'Неверная подписка' });
  }
  let db;
  try {
    db=await pool.connect(); await db.query('BEGIN');
    // Bind one browser endpoint to the current account, serialised per endpoint.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[endpoint]);
    await db.query('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id<>$2',[endpoint,req.user.id]);
    await db.query(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, endpoint) DO UPDATE SET p256dh=$3, auth=$4`,[req.user.id,endpoint,p256dh,auth]);
    await db.query('COMMIT');
    res.json({message:'Подписка сохранена'});
  } catch (err) {
    await db?.query('ROLLBACK').catch(()=>{});
    console.error('Push subscribe error:',err.code||'unknown');
    res.status(500).json({error:'Ошибка сервера'});
  } finally {db?.release();}
});

app.delete('/api/push/subscribe', authenticateToken, async (req, res) => {
  try {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== 'string' || endpoint.length > 2048) return res.status(400).json({error:'Укажите endpoint'});
    await pool.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [req.user.id,endpoint]);
    res.json({ message: 'Подписки удалены' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

async function sendPushNotification(userId, title, body, url) {
  try {
    const { rows } = await pool.query(
      'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1',
      [userId]
    );
    const payload = JSON.stringify({ title, body, url });
    for (const sub of rows) {
      try {
        if (!validSubscription(sub)) continue;
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload
        );
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [sub.endpoint, userId]);
        }
      }
    }
  } catch (err) {
    console.error('sendPushNotification error:', err.code || 'unknown');
  }
}

// --- User Endpoints ---
app.get('/api/users', authenticateToken, apiLimiter, async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, username, emoji, status, status_frame FROM users WHERE id != $1 LIMIT 100', [req.user.id]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.get('/api/users/search', authenticateToken, apiLimiter, async (req, res) => {
  const { q } = req.query;
  if (!q || q.length < 1) return res.json([]);
  try {
    const { rows } = await pool.query(
      'SELECT id, username, emoji, status FROM users WHERE username LIKE $1 AND id != $2 LIMIT 20',
      [`%${sanitize(q)}%`, req.user.id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.get('/api/users/:id', authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id);
  if (!id || id < 1) return res.status(400).json({ error: 'Неверный ID' });
  try {
    const { rows } = await pool.query('SELECT id, username, emoji, status FROM users WHERE id = $1', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Пользователь не найден' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.get('/api/users/:id/public-key', authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id);
  if (!id || id < 1) return res.status(400).json({ error: 'Неверный ID' });
  try {
    const { rows } = await pool.query('SELECT public_key FROM users WHERE id = $1', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Пользователь не найден' });
    res.json({ publicKey: rows[0].public_key });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// --- Chat Endpoints ---
app.get('/api/chats', authenticateToken, apiLimiter, async (req, res) => {
  try {
    const { rows: chats } = await pool.query(`
      SELECT c.*,
        (SELECT content_encrypted FROM messages WHERE chat_id = c.id ORDER BY created_at DESC LIMIT 1) as last_msg_enc,
        (SELECT content_iv FROM messages WHERE chat_id = c.id ORDER BY created_at DESC LIMIT 1) as last_msg_iv,
        (SELECT content_tag FROM messages WHERE chat_id = c.id ORDER BY created_at DESC LIMIT 1) as last_msg_tag,
        (SELECT content FROM messages WHERE chat_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message,
        (SELECT created_at FROM messages WHERE chat_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message_at,
        (SELECT username FROM users WHERE id = (SELECT user_id FROM messages WHERE chat_id = c.id ORDER BY created_at DESC LIMIT 1)) as last_message_by,
        (SELECT STRING_AGG(u.username, ',') FROM users u
          JOIN chat_members cm ON u.id = cm.user_id
          WHERE cm.chat_id = c.id AND cm.user_id != $1) as members,
        (SELECT u.emoji FROM users u
          JOIN chat_members cm ON u.id = cm.user_id
          WHERE cm.chat_id = c.id AND cm.user_id != $1 LIMIT 1) as member_emoji,
        (SELECT u.id FROM users u
          JOIN chat_members cm ON u.id = cm.user_id
          WHERE cm.chat_id = c.id AND cm.user_id != $1 LIMIT 1) as member_id,
        (SELECT u.status FROM users u
          JOIN chat_members cm ON u.id = cm.user_id
          WHERE cm.chat_id = c.id AND cm.user_id != $1 LIMIT 1) as member_status,
        (SELECT u.status_frame FROM users u
          JOIN chat_members cm ON u.id = cm.user_id
          WHERE cm.chat_id = c.id AND cm.user_id != $1 LIMIT 1) as member_frame
      FROM chats c
      JOIN chat_members cm ON c.id = cm.chat_id
      WHERE cm.user_id = $1
      ORDER BY last_message_at DESC
    `, [req.user.id]);

    const decrypted = chats.map(chat => {
      let last_message = chat.last_message;
      if (chat.last_msg_enc && chat.last_msg_iv && chat.last_msg_tag) {
        const dec = decryptServer(chat.last_msg_enc, chat.last_msg_iv, chat.last_msg_tag);
        if (dec) last_message = dec;
      }
      return { ...chat, last_message, last_msg_enc: undefined, last_msg_iv: undefined, last_msg_tag: undefined };
    });
    res.json(decrypted);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.post('/api/chats', authenticateToken, apiLimiter, async (req, res) => {
  const { name, isGroup = false, memberIds } = req.body || {};
  const ids = memberIdList(memberIds);
  if (!ids || typeof isGroup !== 'boolean') return res.status(400).json({error: 'Укажите корректных участников (до 50)'});
  const allMembers = [...new Set([req.user.id, ...ids])];
  if ((!isGroup && allMembers.length !== 2) || allMembers.length < 2) {
    return res.status(400).json({error: 'Некорректное число участников'});
  }
  if (name != null && typeof name !== 'string') return res.status(400).json({error:'Неверное название'});
  const safeName = isGroup ? (sanitize(name).slice(0,100) || null) : null;
  try {
    const result = await inTransaction(async db => {
      const {rows} = await db.query('SELECT id FROM users WHERE id = ANY($1::int[])', [allMembers]);
      if (rows.length !== allMembers.length) return null;
      const {rows:[chat]} = await db.query(
        'INSERT INTO chats(name,is_group,created_by) VALUES($1,$2,$3) RETURNING id,name,is_group,created_by',
        [safeName,isGroup?1:0,req.user.id]);
      await db.query('INSERT INTO chat_members(chat_id,user_id) SELECT $1,unnest($2::int[])',[chat.id,allMembers]);
      return chat;
    });
    if (!result) return res.status(400).json({error:'Некоторые участники не найдены'});
    res.json(result);
  } catch (err) {
    if (err.code === '23503') return res.status(400).json({error:'Некоторые участники не найдены'});
    res.status(500).json({error:'Ошибка сервера'});
  }
});

app.get('/api/chats/:chatId/members', authenticateToken, requireChatMember, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT u.id, u.username, u.emoji, u.status
      FROM users u
      JOIN chat_members cm ON u.id = cm.user_id
      WHERE cm.chat_id = $1
    `, [req.params.chatId]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.post('/api/chats/:chatId/members', authenticateToken, apiLimiter, async (req, res) => {
  const chatId = positiveId(req.params.chatId);
  const ids = memberIdList(req.body?.userIds);
  if (!chatId || !ids) return res.status(400).json({error:'Неверный формат'});
  try {
    const result = await inTransaction(async db => {
      // Serialize invites; authorization and capacity are evaluated on a locked chat.
      const {rows:[chat]}=await db.query('SELECT is_group,created_by FROM chats WHERE id=$1 FOR UPDATE',[chatId]);
      if (!chat) return [404,'Чат не найден'];
      if (!chat.is_group) return [400,'Нельзя редактировать личный чат'];
      if (chat.created_by !== req.user.id) return [403,'Нет прав'];
      const {rows}=await db.query('SELECT id FROM users WHERE id=ANY($1::int[])',[ids]);
      if (rows.length !== ids.length) return [400,'Некоторые участники не найдены'];
      const current=await db.query('SELECT user_id FROM chat_members WHERE chat_id=$1',[chatId]);
      if (new Set([...current.rows.map(r=>r.user_id),...ids]).size > MAX_CHAT_MEMBERS)
        return [400,'Превышен лимит участников'];
      await db.query('INSERT INTO chat_members(chat_id,user_id) SELECT $1,unnest($2::int[]) ON CONFLICT DO NOTHING',[chatId,ids]);
      return [200,'Участники добавлены'];
    });
    const [status,message]=result;
    res.status(status).json(status===200?{message}:{error:message});
  } catch (err) {
    if (err.code === '23503') return res.status(400).json({error:'Некоторые участники не найдены'});
    res.status(500).json({error:'Ошибка сервера'});
  }
});

app.delete('/api/chats/:chatId/members/:userId', authenticateToken, async (req, res) => {
  try {
    const { rows: chatRows } = await pool.query('SELECT is_group, created_by FROM chats WHERE id = $1', [req.params.chatId]);
    const chat = chatRows[0];
    if (!chat) return res.status(404).json({ error: 'Чат не найден' });
    if (!chat.is_group) return res.status(400).json({ error: 'Нельзя удалять из личного чата' });

    const targetUserId = positiveId(req.params.userId);
    if (!targetUserId) return res.status(400).json({error: 'Неверный ID'});
    if (!await isMember(req.params.chatId, req.user.id)) return res.status(403).json({error: 'Вы не участник этого чата'});
    const isLeaving = targetUserId === req.user.id;

    if (!isLeaving && chat.created_by !== req.user.id) {
      return res.status(403).json({ error: 'Только создатель может удалять участников' });
    }
    if (chat.created_by === targetUserId) {
      return res.status(403).json({ error: 'Нельзя удалить создателя' });
    }

    await pool.query('DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2', [req.params.chatId, targetUserId]);
    await emitToMembers(req.params.chatId, 'member_removed', { chatId: parseInt(req.params.chatId), userId: targetUserId }, [targetUserId]);
    res.json({ message: isLeaving ? 'Вы вышли из группы' : 'Участник удалён' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.post('/api/chats/:chatId/leave', authenticateToken, requireChatMember, async (req, res) => {
  try {
    const { rows: chatRows } = await pool.query('SELECT is_group, created_by FROM chats WHERE id = $1', [req.params.chatId]);
    const chat = chatRows[0];
    if (!chat) return res.status(404).json({ error: 'Чат не найден' });
    if (!chat.is_group) return res.status(400).json({ error: 'Нельзя покинуть личный чат' });
    if (chat.created_by === req.user.id) {
      return res.status(400).json({ error: 'Создатель не может выйти. Удалите группу.' });
    }
    await pool.query('DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2', [req.params.chatId, req.user.id]);
    await emitToMembers(req.params.chatId, 'member_removed', { chatId: parseInt(req.params.chatId), userId: req.user.id }, [req.user.id]);
    res.json({ message: 'Вы вышли из группы' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.put('/api/chats/:chatId', authenticateToken, requireGroupCreator, async (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Укажите название' });
  const safeName = sanitize(name.trim()).slice(0, 100);
  try {
    await pool.query('UPDATE chats SET name = $1 WHERE id = $2', [safeName, req.params.chatId]);
    await emitToMembers(req.params.chatId, 'chat_renamed', { chatId: parseInt(req.params.chatId), name: safeName });
    res.json({ message: 'Группа переименована' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.delete('/api/chats/:chatId', authenticateToken, async (req, res) => {
  try {
    const { rows: chatRows } = await pool.query('SELECT created_by, is_group FROM chats WHERE id = $1', [req.params.chatId]);
    const chat = chatRows[0];
    if (!chat) return res.status(404).json({ error: 'Чат не найден' });

    if (chat.is_group && chat.created_by !== req.user.id) {
      return res.status(403).json({ error: 'Только создатель может удалить группу' });
    }
    if (!chat.is_group) {
      const { rows: memberRows } = await pool.query(
        'SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2',
        [req.params.chatId, req.user.id]
      );
      if (memberRows.length === 0) return res.status(403).json({ error: 'Вы не участник этого чата' });
    }

    const recipients = await chatMemberIds(req.params.chatId);
    // Foreign keys cascade messages and memberships atomically.
    await pool.query('DELETE FROM chats WHERE id = $1', [req.params.chatId]);
    emitToUsers(recipients, 'chat_deleted', { chatId: parseInt(req.params.chatId) });
    res.json({ message: 'Чат удалён' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// --- Message Endpoints ---
app.get('/api/chats/:chatId/messages', authenticateToken, requireChatMember, async (req, res) => {
  const { chatId } = req.params;
  const { before, limit = 50 } = req.query;
  const parsedLimit = Math.max(1, Math.min(parseInt(limit) || 50, 100));
  try {
    let query = `
      SELECT m.id, m.chat_id, m.user_id, m.content, m.content_encrypted, m.content_iv, m.content_tag,
             m.encrypted_content, m.iv, m.message_type, m.reply_to, m.reactions, m.reaction_revision, m.created_at,
             u.username, u.emoji,
             rm.content AS reply_content, ru.username AS reply_username
      FROM messages m
      JOIN users u ON m.user_id = u.id
      LEFT JOIN messages rm ON m.reply_to = rm.id AND rm.chat_id = m.chat_id
      LEFT JOIN users ru ON rm.user_id = ru.id
      WHERE m.chat_id = $1
    `;
    const params = [chatId];
    let paramIdx = 2;
    if (before) {
      query += ` AND m.id < $${paramIdx}`;
      params.push(parseInt(before));
      paramIdx++;
    }
    query += ` ORDER BY m.created_at DESC LIMIT $${paramIdx}`;
    params.push(parsedLimit);

    const { rows: messages } = await pool.query(query, params);
    const decrypted = messages.map(msg => {
      let content = msg.content;
      if (msg.content_encrypted && msg.content_iv && msg.content_tag) {
        const dec = decryptServer(msg.content_encrypted, msg.content_iv, msg.content_tag);
        if (dec) content = dec;
      }
      return { ...msg, content, content_encrypted: undefined, content_iv: undefined, content_tag: undefined };
    });
    res.json(decrypted.reverse());
  } catch (err) {
    console.error('Messages query error, trying fallback:', err.message);
    // Fallback: query without reply_to/joins in case columns don't exist yet
    try {
      const fallbackQuery = `
        SELECT m.id, m.chat_id, m.user_id, m.content, m.content_encrypted, m.content_iv, m.content_tag,
               m.encrypted_content, m.iv, m.message_type, m.created_at, u.username, u.emoji
        FROM messages m
        JOIN users u ON m.user_id = u.id
        WHERE m.chat_id = $1
        ORDER BY m.created_at DESC LIMIT $2
      `;
      const { rows } = await pool.query(fallbackQuery, [chatId, parsedLimit]);
      const decrypted = rows.map(msg => {
        let content = msg.content;
        if (msg.content_encrypted && msg.content_iv && msg.content_tag) {
          const dec = decryptServer(msg.content_encrypted, msg.content_iv, msg.content_tag);
          if (dec) content = dec;
        }
        return { ...msg, content, content_encrypted: undefined, content_iv: undefined, content_tag: undefined };
      });
      res.json(decrypted.reverse());
    } catch (fallbackErr) {
      console.error(fallbackErr);
      res.status(500).json({ error: 'Ошибка сервера' });
    }
  }
});

app.delete('/api/chats/:chatId/messages/:messageId', authenticateToken, requireChatMember, async (req, res) => {
  const messageId = parseInt(req.params.messageId);
  if (!messageId) return res.status(400).json({ error: 'Неверный ID' });

  try {
    const { rows } = await pool.query('SELECT user_id FROM messages WHERE id = $1 AND chat_id = $2', [messageId, req.params.chatId]);
    const msg = rows[0];
    if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
    if (msg.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Можно удалять только свои сообщения' });
    }
    await pool.query('DELETE FROM messages WHERE id = $1', [messageId]);
    await emitToMembers(req.params.chatId, 'message_deleted', { chatId: parseInt(req.params.chatId), messageId });
    res.json({ message: 'Сообщение удалено' });
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

app.post('/api/chats/:chatId/messages/:messageId/reactions', authenticateToken, apiLimiter, async (req, res) => {
  const messageId = positiveId(req.params.messageId);
  const chatId = positiveId(req.params.chatId);
  const { emoji } = req.body || {};
  if (!messageId || !chatId || !['👍','❤️','😂','😮','😢','🔥'].includes(emoji)) return res.status(400).json({ error: 'Неверные данные' });

  try {
    const result=await inTransaction(async db=>{
      // Lock membership and message during the write; concurrent toggles cannot
      // overwrite each other, and removal waits for an in-flight authorized write.
      const member=await db.query('SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2 FOR KEY SHARE',[chatId,req.user.id]);
      if (!member.rowCount) return {status:403,error:'Вы не участник этого чата'};
      const {rows:[message]}=await db.query('SELECT reactions FROM messages WHERE id=$1 AND chat_id=$2 FOR UPDATE',[messageId,chatId]);
      if (!message) return {status:404,error:'Сообщение не найдено'};
      let reactions=JSON.parse(message.reactions || '{}');
      if (!reactions || typeof reactions !== 'object' || Array.isArray(reactions)) throw Error('Invalid reaction storage');
      const userId=String(req.user.id);
      const old=Array.isArray(reactions[emoji])?reactions[emoji].map(String):[];
      const next=old.includes(userId)?old.filter(id=>id!==userId):[...old,userId];
      if (next.length) reactions[emoji]=next; else delete reactions[emoji];
      const {rows:[updated]} = await db.query('UPDATE messages SET reactions=$1, reaction_revision=reaction_revision+1 WHERE id=$2 AND chat_id=$3 RETURNING reaction_revision',[JSON.stringify(reactions),messageId,chatId]);
      return {status:200,reactions,reaction_revision:updated.reaction_revision};
    });
    if (result.status!==200) return res.status(result.status).json({error:result.error});
    await emitToMembers(chatId,'reaction_updated',{chatId,messageId,reactions:result.reactions,reaction_revision:result.reaction_revision});
    res.json({reactions:result.reactions,reaction_revision:result.reaction_revision});
  } catch (err) {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// --- Socket.IO Security ---
io.use((socket, next) => {
  const token = socket.handshake.auth.token;
  if (!token) return next(new Error('Authentication error'));
  jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
    if (err) return next(new Error('Authentication error'));
    socket.user = decoded;
    next();
  });
});

io.on('connection', (socket) => {
  socket.join(userRoom(socket.user.id)); // authenticated room, never client-selectable
  const wasOnline = onlineUsers.has(socket.user.id);
  const ownSockets = onlineUsers.get(socket.user.id) || new Set();
  ownSockets.add(socket.id);
  onlineUsers.set(socket.user.id, ownSockets);
  if (!wasOnline) io.emit('user_online', { userId: socket.user.id, online: true });
  for (const id of onlineUsers.keys()) socket.emit('user_online', {userId:id, online:true});

  // Legacy client events are intentionally no-ops; broadcasts are scoped by
  // current DB membership on every delivery, not by previously joined rooms.
  socket.on('join_chat', () => {});
  socket.on('leave_chat', () => {});
  let windowStart = Date.now(), eventCount = 0;
  socket.use((packet,next)=>{
    const now = Date.now();
    if (now - windowStart >= 10000) { windowStart = now; eventCount = 0; }
    if (++eventCount > 300) return next(new Error('Rate limited'));
    next();
  });

  socket.on('send_message', async (data, cb) => {
    const ack = value => { if (typeof cb === 'function') cb(value); };
    if (!data || typeof data !== 'object') return ack({ok:false, error:'Неверные данные'});
    const { content, messageType = 'text', replyTo } = data;
    const chatId = positiveId(data.chatId);
    const clientId = data.clientMessageId ?? null;
    if (clientId !== null && (typeof clientId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientId))) {
      return ack({ok:false,error:'Неверный ID отправки'});
    }
    if (!chatId || typeof content !== 'string' || !content.trim() ||
        content.length > (messageType === 'image' ? 500000 : 10000) ||
        !['text','image'].includes(messageType) ||
        (messageType === 'image' && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(content))) {
      return ack({ok:false,error:'Неверное или слишком большое сообщение'});
    }

    try {
      const { rows: memberRows } = await pool.query(
        'SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2',
        [chatId, socket.user.id]
      );
      if (memberRows.length === 0) return ack({ok:false,error:'Нет доступа к чату'});

      const encrypted = encryptServer(content);
      if (!encrypted) return ack({ok:false,error:'Не удалось сохранить сообщение'});
      let safeReplyTo = null;
      if (replyTo) {
        const candidate = Number(replyTo);
        if (!positiveId(candidate)) return ack({ok:false,error:'Неверное сообщение для ответа'});
        const { rows } = await pool.query('SELECT id FROM messages WHERE id = $1 AND chat_id = $2', [candidate, chatId]);
        if (!rows.length) return ack({ok:false,error:'Сообщение для ответа не найдено'});
        safeReplyTo = candidate;
      }

      const { rows: msgRows } = await pool.query(
        `INSERT INTO messages (chat_id, user_id, content, content_encrypted, content_iv, content_tag, encrypted_content, iv, message_type, reply_to, client_message_id)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11 WHERE EXISTS (SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2)
         ON CONFLICT (chat_id,user_id,client_message_id) DO NOTHING RETURNING *`,
        [
          chatId,
          socket.user.id,
          null,
          encrypted?.encrypted || null,
          encrypted?.iv || null,
          encrypted?.tag || null,
          null,
          null,
          messageType,
          safeReplyTo,
          clientId
        ]
      );
      const message = msgRows[0];
      if (!message) {
        if (clientId && await isMember(chatId,socket.user.id)) {
          const {rows:[existing]} = await pool.query('SELECT id,content_encrypted,content_iv,content_tag,message_type,reply_to FROM messages WHERE chat_id=$1 AND user_id=$2 AND client_message_id=$3',
            [chatId,socket.user.id,clientId]);
          if (existing && existing.message_type === messageType && existing.reply_to === safeReplyTo &&
            decryptServer(existing.content_encrypted,existing.content_iv,existing.content_tag) === content) {
            return ack({ok:true,id:existing.id,duplicate:true});
          }
        }
        return ack({ok:false,error:'Нет доступа или ID отправки уже использован'});
      }

      const { rows: userRows } = await pool.query('SELECT username, emoji FROM users WHERE id = $1', [socket.user.id]);
      const user = userRows[0];

      let replyData = null;
      if (safeReplyTo) {
        const { rows: replyRows } = await pool.query(
          'SELECT m.id, m.content, m.content_encrypted, m.content_iv, m.content_tag, u.username FROM messages m JOIN users u ON m.user_id = u.id WHERE m.id = $1 AND m.chat_id = $2',
          [safeReplyTo, chatId]
        );
        if (replyRows.length > 0) {
          const rm = replyRows[0];
          let replyContent = rm.content;
          if (rm.content_encrypted && rm.content_iv && rm.content_tag) {
            const dec = decryptServer(rm.content_encrypted, rm.content_iv, rm.content_tag);
            if (dec) replyContent = dec;
          }
          replyData = { id: rm.id, content: replyContent, username: rm.username };
        }
      }

      const recipients = await chatMemberIds(chatId);
      emitToUsers(recipients, 'new_message', {
        id: message.id, chat_id: message.chat_id, user_id: message.user_id,
        message_type: message.message_type, reply_to: message.reply_to,
        reactions: message.reactions, reaction_revision: message.reaction_revision, created_at: message.created_at,
        content,
        username: user.username,
        emoji: user.emoji,
        reply_to_data: replyData
      });

      ack({ok:true,id:message.id});
      for (const id of recipients.filter(id => id !== socket.user.id)) {
        sendPushNotification(id, 'FROGy', 'Новое сообщение', `/chat/${chatId}`);
      }
    } catch (err) {
      console.error('Message save failed:', err.code || 'unknown');
      ack({ok:false,error:'Не удалось отправить сообщение'});
    }
  });

  async function relayTyping(data, event) {
    const chatId = positiveId(data?.chatId);
    if (!chatId) return;
    try {
      const members = await chatMemberIds(chatId);
      if (!members.includes(socket.user.id)) return;
      emitToUsers(members.filter(id => id !== socket.user.id), event,
        {userId:socket.user.id, username:socket.user.username, chatId});
    } catch (err) { /* membership lookup failure must fail closed */ }
  }
  socket.on('typing', data => relayTyping(data,'user_typing'));
  socket.on('stop_typing', data => relayTyping(data,'user_stop_typing'));

  socket.on('disconnect', () => {
    const ownSockets = onlineUsers.get(socket.user.id);
    ownSockets?.delete(socket.id);
    if (!ownSockets?.size) {
      onlineUsers.delete(socket.user.id);
      io.emit('user_online', { userId: socket.user.id, online: false });
    }
  });
});

// --- Serve Client ---
const fs = require('fs');
const clientBuildPath = path.join(__dirname, '..', 'client', 'build');
const hasClientBuild = fs.existsSync(clientBuildPath);

if (hasClientBuild) {
  app.use(express.static(clientBuildPath));
  app.get('*', (req, res) => {
    res.sendFile(path.join(clientBuildPath, 'index.html'));
  });
} else {
  app.get('*', (req, res) => {
    res.json({ message: 'API is running. Client build not found.' });
  });
}

// --- Start ---
const PORT = process.env.PORT || 3001;

initDB().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
  });
}).catch(err => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

process.on('unhandledRejection', (err) => {
  console.error('Unhandled Rejection:', err);
});
