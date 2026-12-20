'use strict';

require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yamljs');

const PORT = Number(process.env.PORT || 4000);
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS || 60000);
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 100);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
});

const app = express();
app.use(express.json({ limit: '100kb' }));

/* ------------------------------------------------------------------ helpers */
function sendError(res, status, code, message, details = []) {
  return res.status(status).json({ error: { code, message, details } });
}

function ah(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function isNonEmptyString(value, maxLength) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function isEmail(value) {
  return typeof value === 'string' && value.length <= 320 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isPassword(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128 &&
    /[A-Za-zА-Яа-я]/.test(value) && /\d/.test(value);
}

function isUuid(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function parseNonNegInt(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const num = Number(value);
    if (Number.isSafeInteger(num) && num >= 0) return num;
  }
  return null;
}

function parseDate(value) {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/* -------------------------------------------------------- 429 middleware */
const rateBuckets = new Map();

function rateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  let bucket = rateBuckets.get(key);

  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;

  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(RATE_LIMIT_MAX - bucket.count, 0)));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

  if (bucket.count > RATE_LIMIT_MAX) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return sendError(res, 429, 'TOO_MANY_REQUESTS', 'Превышен лимит частоты запросов', [
      { field: 'rateLimit', message: 'Повторите попытку через ' + retryAfter + ' с' },
    ]);
  }
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (now >= bucket.resetAt) rateBuckets.delete(key);
  }
}, RATE_LIMIT_WINDOW_MS).unref();

/* ------------------------------------------------ auth / 403 middleware */
async function getAccountById(id) {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query(
    `SELECT id, email, full_name, role, email_confirmed, is_logged_in, is_blocked
     FROM accounts WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

function authRequired(req, res, next) {
  const id = req.header('X-User-Id');
  if (!id) {
    return sendError(res, 401, 'UNAUTHORIZED', 'Не передан заголовок X-User-Id');
  }
  getAccountById(id)
    .then((user) => {
      if (!user || !user.is_logged_in) {
        return sendError(res, 401, 'UNAUTHORIZED', 'Требуется вход в систему');
      }
      if (user.is_blocked) {
        return sendError(res, 403, 'ACCOUNT_BLOCKED', 'Учётная запись заблокирована');
      }
      req.user = user;
      next();
    })
    .catch(next);
}

function guestOnly(req, res, next) {
  const id = req.header('X-User-Id');
  if (!id) return next();
  getAccountById(id)
    .then((user) => {
      if (user && user.is_logged_in) {
        return sendError(res, 403, 'ALREADY_AUTHENTICATED', 'Учётная запись уже вошла в систему');
      }
      next();
    })
    .catch(next);
}

/** Middleware №1: возвращает 403 FORBIDDEN, если роль не входит в список. */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return sendError(res, 401, 'UNAUTHORIZED', 'Требуется вход в систему');
    }
    if (!roles.includes(req.user.role)) {
      return sendError(res, 403, 'FORBIDDEN', 'Недостаточно прав для выполнения операции');
    }
    next();
  };
}

/* -------------------------------------------------------- Swagger UI */
const openapiPath = path.join(__dirname, '..', 'openapi.yaml');
const openapiDocument = YAML.load(openapiPath);

app.get('/', (req, res) => {
  res.json({
    name: 'Streamer Stats API',
    api: '/api/v1',
    docs: '/api-docs',
    openapi: '/api-docs.json',
  });
});
app.get('/api-docs.json', (req, res) => res.json(openapiDocument));
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openapiDocument));

/* Middleware №2: ограничение частоты запросов (429 TOO_MANY_REQUESTS). */
app.use(rateLimit);

/* ------------------------------------------------------------------ auth */
app.post('/api/v1/auth/register', guestOnly, ah(async (req, res) => {
  const b = req.body || {};
  const errors = [];
  if (!isEmail(b.email)) errors.push({ field: 'email', message: 'Некорректный формат email' });
  if (!isPassword(b.password)) {
    errors.push({ field: 'password', message: 'Пароль: от 8 до 128 символов, минимум одна буква и одна цифра' });
  }
  if (!isNonEmptyString(b.fullName, 200)) {
    errors.push({ field: 'fullName', message: 'ФИО: от 1 до 200 символов' });
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);

  const email = b.email.trim().toLowerCase();
  const exists = await pool.query('SELECT 1 FROM accounts WHERE email = $1', [email]);
  if (exists.rowCount) return sendError(res, 409, 'EMAIL_ALREADY_EXISTS', 'Email уже зарегистрирован');

  const hash = await bcrypt.hash(b.password, 10);
  const { rows } = await pool.query(
    `INSERT INTO accounts (email, password_hash, full_name, role, email_confirmed, is_logged_in, is_blocked)
     VALUES ($1, $2, $3, 'USER', false, false, false)
     RETURNING id, email`,
    [email, hash, b.fullName.trim()]
  );
  res.status(201).json({ data: { accountId: rows[0].id, email: rows[0].email, emailConfirmed: false } });
}));

app.post('/api/v1/auth/confirm-email', guestOnly, ah(async (req, res) => {
  const b = req.body || {};
  if (!isEmail(b.email)) {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку',
      [{ field: 'email', message: 'Некорректный формат email' }]);
  }
  const email = b.email.trim().toLowerCase();
  const { rows } = await pool.query('SELECT id, email_confirmed FROM accounts WHERE email = $1', [email]);
  const account = rows[0];
  if (!account) return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Учётная запись с таким email не найдена');
  if (account.email_confirmed) {
    return sendError(res, 409, 'EMAIL_ALREADY_CONFIRMED', 'Email уже подтверждён');
  }
  await pool.query('UPDATE accounts SET email_confirmed = true WHERE id = $1', [account.id]);
  res.json({ data: { emailConfirmed: true } });
}));

app.post('/api/v1/auth/login', guestOnly, ah(async (req, res) => {
  const b = req.body || {};
  const errors = [];
  if (!isNonEmptyString(b.email, 320)) errors.push({ field: 'email', message: 'Email обязателен' });
  if (typeof b.password !== 'string' || !b.password) errors.push({ field: 'password', message: 'Пароль обязателен' });
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);

  const email = b.email.trim().toLowerCase();
  const { rows } = await pool.query('SELECT * FROM accounts WHERE email = $1', [email]);
  const account = rows[0];
  if (!account || !(await bcrypt.compare(b.password, account.password_hash))) {
    return sendError(res, 401, 'INVALID_CREDENTIALS', 'Неверный email или пароль');
  }
  if (account.is_blocked) return sendError(res, 403, 'ACCOUNT_BLOCKED', 'Учётная запись заблокирована');
  if (!account.email_confirmed) return sendError(res, 403, 'EMAIL_NOT_CONFIRMED', 'Email ещё не подтверждён');

  await pool.query('UPDATE accounts SET is_logged_in = true WHERE id = $1', [account.id]);
  res.json({
    data: {
      id: account.id,
      email: account.email,
      fullName: account.full_name,
      role: account.role,
    },
  });
}));

app.post('/api/v1/auth/password-reset', guestOnly, ah(async (req, res) => {
  const b = req.body || {};
  const errors = [];
  if (!isEmail(b.email)) errors.push({ field: 'email', message: 'Некорректный формат email' });
  if (!isPassword(b.newPassword)) {
    errors.push({ field: 'newPassword', message: 'Пароль: от 8 до 128 символов, минимум одна буква и одна цифра' });
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);

  const email = b.email.trim().toLowerCase();
  const { rows } = await pool.query('SELECT id, email_confirmed FROM accounts WHERE email = $1', [email]);
  const account = rows[0];
  if (!account) return sendError(res, 404, 'ACCOUNT_NOT_FOUND', 'Учётная запись с таким email не найдена');
  if (!account.email_confirmed) return sendError(res, 403, 'EMAIL_NOT_CONFIRMED', 'Email ещё не подтверждён');

  const hash = await bcrypt.hash(b.newPassword, 10);
  await pool.query('UPDATE accounts SET password_hash = $1, is_logged_in = false WHERE id = $2', [hash, account.id]);
  res.json({ data: { passwordChanged: true } });
}));

app.post('/api/v1/auth/logout', authRequired, ah(async (req, res) => {
  await pool.query('UPDATE accounts SET is_logged_in = false WHERE id = $1', [req.user.id]);
  res.json({ data: { loggedOut: true } });
}));

app.get('/api/v1/account', authRequired, (req, res) => {
  res.json({
    data: {
      id: req.user.id,
      email: req.user.email,
      fullName: req.user.full_name,
      role: req.user.role,
      emailConfirmed: req.user.email_confirmed,
    },
  });
});

/* ------------------------------------------------------------- streamers */
const STREAMER_SELECT = `
  SELECT s.id, s.nickname, s.description, s.category_code, c.title AS category_title,
         s.status_code, st.title AS status_title, s.subscribers_count, s.average_online,
         s.rating, s.created_at, s.last_stream_at, s.updated_at
  FROM streamers s
  JOIN streamer_categories c ON c.code = s.category_code
  JOIN streamer_statuses st ON st.code = s.status_code`;

function streamerJson(r) {
  return {
    id: r.id,
    nickname: r.nickname,
    description: r.description,
    categoryCode: r.category_code,
    category: r.category_title,
    status: String(r.status_code).toUpperCase(),
    statusTitle: r.status_title,
    subscribersCount: Number(r.subscribers_count),
    averageOnline: r.average_online,
    rating: r.rating === null ? null : Number(r.rating),
    createdAt: r.created_at,
    lastStreamAt: r.last_stream_at,
    updatedAt: r.updated_at,
  };
}

function normalizeStreamerStatus(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase();
  return ['active', 'inactive', 'blocked'].includes(code) ? code : null;
}

async function resolveCategory(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const { rows } = await pool.query(
    'SELECT code FROM streamer_categories WHERE lower(code) = lower($1) OR lower(title) = lower($1)',
    [value.trim()]
  );
  return rows[0] ? rows[0].code : null;
}

async function getStreamer(id) {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query(STREAMER_SELECT + ' WHERE s.id = $1', [id]);
  return rows[0] || null;
}

app.get('/api/v1/streamers', ah(async (req, res) => {
  const { rows } = await pool.query(STREAMER_SELECT + ' ORDER BY s.created_at DESC, s.nickname');
  res.json({ data: rows.map(streamerJson) });
}));

app.get('/api/v1/streamers/:id', ah(async (req, res) => {
  const row = await getStreamer(req.params.id);
  if (!row) return sendError(res, 404, 'STREAMER_NOT_FOUND', 'Стример не найден');
  res.json({ data: streamerJson(row) });
}));

app.post('/api/v1/streamers', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  const b = req.body || {};
  const errors = [];
  const nickname = b.nickname !== undefined ? b.nickname : b.fullName;
  if (!isNonEmptyString(nickname, 100)) errors.push({ field: 'nickname', message: 'Никнейм: от 1 до 100 символов' });
  if (b.description !== undefined && b.description !== null &&
      (typeof b.description !== 'string' || b.description.length > 500)) {
    errors.push({ field: 'description', message: 'Описание: до 500 символов' });
  }
  const categoryCode = await resolveCategory(b.categoryCode !== undefined ? b.categoryCode : b.category);
  if (!categoryCode) errors.push({ field: 'category', message: 'Неизвестная категория' });
  const statusCode = normalizeStreamerStatus(b.statusCode !== undefined ? b.statusCode : b.status);
  if (!statusCode) errors.push({ field: 'status', message: 'Статус: ACTIVE, INACTIVE или BLOCKED' });
  const subscribersCount = b.subscribersCount === undefined ? 0 : parseNonNegInt(b.subscribersCount);
  if (subscribersCount === null) errors.push({ field: 'subscribersCount', message: 'Целое число не меньше 0' });
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);

  const dup = await pool.query('SELECT 1 FROM streamers WHERE lower(nickname) = lower($1)', [nickname.trim()]);
  if (dup.rowCount) return sendError(res, 409, 'STREAMER_ALREADY_EXISTS', 'Стример с таким никнеймом уже существует');

  const { rows } = await pool.query(
    `INSERT INTO streamers (nickname, description, category_code, status_code, subscribers_count)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [nickname.trim(), b.description === undefined ? null : b.description, categoryCode, statusCode, subscribersCount]
  );
  const row = await getStreamer(rows[0].id);
  res.status(201).json({ data: streamerJson(row) });
}));

app.patch('/api/v1/streamers/:id', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  const current = await getStreamer(req.params.id);
  if (!current) return sendError(res, 404, 'STREAMER_NOT_FOUND', 'Стример не найден');
  const b = req.body || {};
  const errors = [];
  const sets = [];
  const params = [];
  let n = 1;

  const nickname = b.nickname !== undefined ? b.nickname : b.fullName;
  if (nickname !== undefined) {
    if (!isNonEmptyString(nickname, 100)) errors.push({ field: 'nickname', message: 'Никнейм: от 1 до 100 символов' });
    else {
      const dup = await pool.query(
        'SELECT 1 FROM streamers WHERE lower(nickname) = lower($1) AND id <> $2',
        [nickname.trim(), req.params.id]
      );
      if (dup.rowCount) return sendError(res, 409, 'STREAMER_ALREADY_EXISTS', 'Стример с таким никнеймом уже существует');
      sets.push('nickname = $' + n); params.push(nickname.trim()); n += 1;
    }
  }
  if (b.description !== undefined) {
    if (b.description !== null && (typeof b.description !== 'string' || b.description.length > 500)) {
      errors.push({ field: 'description', message: 'Описание: до 500 символов' });
    } else { sets.push('description = $' + n); params.push(b.description); n += 1; }
  }
  if (b.categoryCode !== undefined || b.category !== undefined) {
    const categoryCode = await resolveCategory(b.categoryCode !== undefined ? b.categoryCode : b.category);
    if (!categoryCode) errors.push({ field: 'category', message: 'Неизвестная категория' });
    else { sets.push('category_code = $' + n); params.push(categoryCode); n += 1; }
  }
  if (b.statusCode !== undefined || b.status !== undefined) {
    const statusCode = normalizeStreamerStatus(b.statusCode !== undefined ? b.statusCode : b.status);
    if (!statusCode) errors.push({ field: 'status', message: 'Статус: ACTIVE, INACTIVE или BLOCKED' });
    else { sets.push('status_code = $' + n); params.push(statusCode); n += 1; }
  }
  if (b.subscribersCount !== undefined) {
    const subscribersCount = parseNonNegInt(b.subscribersCount);
    if (subscribersCount === null) errors.push({ field: 'subscribersCount', message: 'Целое число не меньше 0' });
    else { sets.push('subscribers_count = $' + n); params.push(subscribersCount); n += 1; }
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);
  if (!sets.length) return res.json({ data: streamerJson(current) });

  params.push(req.params.id);
  await pool.query(`UPDATE streamers SET ${sets.join(', ')} WHERE id = $${n}`, params);
  const row = await getStreamer(req.params.id);
  res.json({ data: streamerJson(row) });
}));

app.delete('/api/v1/streamers/:id', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  if (!isUuid(req.params.id)) return sendError(res, 404, 'STREAMER_NOT_FOUND', 'Стример не найден');
  const { rowCount } = await pool.query('DELETE FROM streamers WHERE id = $1', [req.params.id]);
  if (!rowCount) return sendError(res, 404, 'STREAMER_NOT_FOUND', 'Стример не найден');
  res.json({ data: { deleted: true } });
}));

/* ---------------------------------------------------------------- videos */
const VIDEO_SELECT = `
  SELECT v.id, v.streamer_id, s.nickname AS streamer_nickname, v.youtube_video_id, v.title,
         v.description, v.type, v.status, v.duration_seconds, v.published_at,
         v.created_at, v.updated_at
  FROM videos v
  JOIN streamers s ON s.id = v.streamer_id`;

function videoJson(r) {
  return {
    id: r.id,
    streamerId: r.streamer_id,
    streamerNickname: r.streamer_nickname,
    youtubeVideoId: r.youtube_video_id,
    title: r.title,
    description: r.description,
    type: r.type,
    status: r.status,
    durationSeconds: r.duration_seconds,
    publishedAt: r.published_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function normalizeVideoStatus(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toUpperCase();
  return ['PUBLISHED', 'DRAFT', 'ARCHIVED'].includes(s) ? s : null;
}

function normalizeVideoType(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim().toUpperCase();
  return ['VIDEO', 'STREAM'].includes(s) ? s : null;
}

async function getVideo(id) {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query(VIDEO_SELECT + ' WHERE v.id = $1', [id]);
  return rows[0] || null;
}

async function recalcLastStream(streamerId) {
  await pool.query(
    `UPDATE streamers
     SET last_stream_at = (SELECT MAX(published_at) FROM videos
                           WHERE streamer_id = $1 AND type = 'STREAM' AND published_at IS NOT NULL)
     WHERE id = $1`,
    [streamerId]
  );
}

app.get('/api/v1/videos', authRequired, requireRole('USER', 'OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const params = [];
  let sql = VIDEO_SELECT;
  if (req.query.streamerId !== undefined) {
    if (!isUuid(req.query.streamerId)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку',
        [{ field: 'streamerId', message: 'Некорректный идентификатор стримера' }]);
    }
    sql += ' WHERE v.streamer_id = $1';
    params.push(req.query.streamerId);
  }
  sql += ' ORDER BY v.created_at DESC';
  const { rows } = await pool.query(sql, params);
  res.json({ data: rows.map(videoJson) });
}));

app.get('/api/v1/videos/:id', authRequired, requireRole('USER', 'OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const row = await getVideo(req.params.id);
  if (!row) return sendError(res, 404, 'VIDEO_NOT_FOUND', 'Видео или трансляция не найдены');
  res.json({ data: videoJson(row) });
}));

app.post('/api/v1/videos', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const b = req.body || {};
  const errors = [];
  if (!isNonEmptyString(b.title, 300)) errors.push({ field: 'title', message: 'Название: от 1 до 300 символов' });
  if (b.description !== undefined && b.description !== null &&
      (typeof b.description !== 'string' || b.description.length > 1000)) {
    errors.push({ field: 'description', message: 'Описание: до 1000 символов' });
  }
  if (!isUuid(b.streamerId)) errors.push({ field: 'streamerId', message: 'Некорректный идентификатор стримера' });
  const type = b.type === undefined ? 'VIDEO' : normalizeVideoType(b.type);
  if (!type) errors.push({ field: 'type', message: 'Тип: VIDEO или STREAM' });
  const status = b.status === undefined ? 'DRAFT' : normalizeVideoStatus(b.status);
  if (!status) errors.push({ field: 'status', message: 'Статус: PUBLISHED, DRAFT или ARCHIVED' });
  const durationSeconds = b.durationSeconds === undefined ? 0 : parseNonNegInt(b.durationSeconds);
  if (durationSeconds === null) errors.push({ field: 'durationSeconds', message: 'Целое число секунд не меньше 0' });
  let publishedAt = null;
  if (b.publishedAt !== undefined && b.publishedAt !== null) {
    publishedAt = parseDate(b.publishedAt);
    if (!publishedAt) errors.push({ field: 'publishedAt', message: 'Некорректная дата' });
  }
  let youtubeVideoId = b.youtubeVideoId;
  if (youtubeVideoId !== undefined) {
    if (typeof youtubeVideoId !== 'string' || youtubeVideoId.trim().length === 0 || youtubeVideoId.length > 32) {
      errors.push({ field: 'youtubeVideoId', message: 'Строка до 32 символов' });
    }
  } else {
    youtubeVideoId = 'yt_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);

  const streamer = await pool.query('SELECT 1 FROM streamers WHERE id = $1', [b.streamerId]);
  if (!streamer.rowCount) return sendError(res, 404, 'STREAMER_NOT_FOUND', 'Стример не найден');
  const dup = await pool.query('SELECT 1 FROM videos WHERE youtube_video_id = $1', [youtubeVideoId.trim()]);
  if (dup.rowCount) return sendError(res, 409, 'VIDEO_ALREADY_EXISTS', 'Видео с таким youtubeVideoId уже существует');

  const { rows } = await pool.query(
    `INSERT INTO videos (streamer_id, youtube_video_id, title, description, type, status,
                         duration_seconds, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [b.streamerId, youtubeVideoId.trim(), b.title.trim(), b.description === undefined ? null : b.description,
     type, status, durationSeconds, publishedAt]
  );
  await recalcLastStream(b.streamerId);
  const row = await getVideo(rows[0].id);
  res.status(201).json({ data: videoJson(row) });
}));

app.patch('/api/v1/videos/:id', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const current = await getVideo(req.params.id);
  if (!current) return sendError(res, 404, 'VIDEO_NOT_FOUND', 'Видео или трансляция не найдены');
  const b = req.body || {};
  const errors = [];
  const sets = [];
  const params = [];
  let n = 1;

  if (b.title !== undefined) {
    if (!isNonEmptyString(b.title, 300)) errors.push({ field: 'title', message: 'Название: от 1 до 300 символов' });
    else { sets.push('title = $' + n); params.push(b.title.trim()); n += 1; }
  }
  if (b.description !== undefined) {
    if (b.description !== null && (typeof b.description !== 'string' || b.description.length > 1000)) {
      errors.push({ field: 'description', message: 'Описание: до 1000 символов' });
    } else { sets.push('description = $' + n); params.push(b.description); n += 1; }
  }
  if (b.type !== undefined) {
    const type = normalizeVideoType(b.type);
    if (!type) errors.push({ field: 'type', message: 'Тип: VIDEO или STREAM' });
    else { sets.push('type = $' + n); params.push(type); n += 1; }
  }
  if (b.status !== undefined) {
    const status = normalizeVideoStatus(b.status);
    if (!status) errors.push({ field: 'status', message: 'Статус: PUBLISHED, DRAFT или ARCHIVED' });
    else { sets.push('status = $' + n); params.push(status); n += 1; }
  }
  if (b.durationSeconds !== undefined) {
    const durationSeconds = parseNonNegInt(b.durationSeconds);
    if (durationSeconds === null) errors.push({ field: 'durationSeconds', message: 'Целое число секунд не меньше 0' });
    else { sets.push('duration_seconds = $' + n); params.push(durationSeconds); n += 1; }
  }
  if (b.publishedAt !== undefined) {
    if (b.publishedAt === null) { sets.push('published_at = $' + n); params.push(null); n += 1; }
    else {
      const publishedAt = parseDate(b.publishedAt);
      if (!publishedAt) errors.push({ field: 'publishedAt', message: 'Некорректная дата' });
      else { sets.push('published_at = $' + n); params.push(publishedAt); n += 1; }
    }
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);
  if (!sets.length) return res.json({ data: videoJson(current) });

  params.push(req.params.id);
  await pool.query(`UPDATE videos SET ${sets.join(', ')} WHERE id = $${n}`, params);
  await recalcLastStream(current.streamer_id);
  const row = await getVideo(req.params.id);
  res.json({ data: videoJson(row) });
}));

app.delete('/api/v1/videos/:id', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const current = await getVideo(req.params.id);
  if (!current) return sendError(res, 404, 'VIDEO_NOT_FOUND', 'Видео или трансляция не найдены');
  await pool.query('DELETE FROM videos WHERE id = $1', [current.id]);
  await recalcLastStream(current.streamer_id);
  await recalcStreamer(current.streamer_id);
  res.json({ data: { deleted: true } });
}));

/* ------------------------------------------------------------ statistics */
const STAT_SELECT = `
  SELECT s.id, s.video_id, v.streamer_id, v.title AS video_title, s.views, s.likes,
         s.comments, s.subscribers_count, s.average_online, s.recorded_at
  FROM statistics s
  JOIN videos v ON v.id = s.video_id`;

function statJson(r) {
  return {
    id: r.id,
    videoId: r.video_id,
    videoTitle: r.video_title,
    views: Number(r.views),
    likes: Number(r.likes),
    comments: Number(r.comments),
    subscribersCount: r.subscribers_count === null ? null : Number(r.subscribers_count),
    averageOnline: r.average_online,
    recordedAt: r.recorded_at,
  };
}

async function getStat(id) {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query(STAT_SELECT + ' WHERE s.id = $1', [id]);
  return rows[0] || null;
}

/**
 * Пересчёт показателей стримера по всем статистическим записям его видео:
 * average_online — округлённое среднее average_online;
 * subscribers_count — последнее заполненное значение subscribers_count;
 * rating = round(avgOnline*0.5 + subscribers/1000*0.6 + views/1000*0.2
 *                + likes/100*0.3 + comments/10*0.1, 2).
 * Если статистических записей нет, average_online и rating = NULL.
 */
async function recalcStreamer(streamerId) {
  const { rows: streamerRows } = await pool.query(
    'SELECT subscribers_count FROM streamers WHERE id = $1', [streamerId]
  );
  if (!streamerRows.length) return;

  const { rows: stats } = await pool.query(
    `SELECT s.views, s.likes, s.comments, s.subscribers_count, s.average_online, s.recorded_at
     FROM statistics s JOIN videos v ON v.id = s.video_id
     WHERE v.streamer_id = $1`,
    [streamerId]
  );

  if (!stats.length) {
    await pool.query('UPDATE streamers SET average_online = NULL, rating = NULL WHERE id = $1', [streamerId]);
    return;
  }

  const withSubs = stats.filter((r) => r.subscribers_count !== null)
    .sort((a, b) => new Date(b.recorded_at) - new Date(a.recorded_at));
  const subscribers = withSubs.length
    ? Number(withSubs[0].subscribers_count)
    : Number(streamerRows[0].subscribers_count);

  const onlineValues = stats.filter((r) => r.average_online !== null).map((r) => Number(r.average_online));
  const averageOnline = onlineValues.length
    ? Math.round(onlineValues.reduce((a, b) => a + b, 0) / onlineValues.length)
    : null;

  const views = stats.reduce((a, r) => a + Number(r.views), 0);
  const likes = stats.reduce((a, r) => a + Number(r.likes), 0);
  const comments = stats.reduce((a, r) => a + Number(r.comments), 0);

  const rating = Math.round((
    (averageOnline === null ? 0 : averageOnline) * 0.5 +
    subscribers / 1000 * 0.6 +
    views / 1000 * 0.2 +
    likes / 100 * 0.3 +
    comments / 10 * 0.1
  ) * 100) / 100;

  await pool.query(
    `UPDATE streamers
     SET subscribers_count = $2, average_online = $3, rating = $4
     WHERE id = $1`,
    [streamerId, subscribers, averageOnline, rating]
  );
}

app.get('/api/v1/statistics', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const params = [];
  let sql = STAT_SELECT;
  if (req.query.videoId !== undefined) {
    if (!isUuid(req.query.videoId)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку',
        [{ field: 'videoId', message: 'Некорректный идентификатор видео' }]);
    }
    sql += ' WHERE s.video_id = $1';
    params.push(req.query.videoId);
  }
  sql += ' ORDER BY s.recorded_at DESC';
  const { rows } = await pool.query(sql, params);
  res.json({ data: rows.map(statJson) });
}));

app.get('/api/v1/statistics/:id', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const row = await getStat(req.params.id);
  if (!row) return sendError(res, 404, 'STATISTICS_NOT_FOUND', 'Запись статистики не найдена');
  res.json({ data: statJson(row) });
}));

app.post('/api/v1/statistics', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const b = req.body || {};
  const errors = [];
  if (!isUuid(b.videoId)) errors.push({ field: 'videoId', message: 'Некорректный идентификатор видео' });
  const views = b.views === undefined ? 0 : parseNonNegInt(b.views);
  if (views === null) errors.push({ field: 'views', message: 'Целое число не меньше 0' });
  const likes = b.likes === undefined ? 0 : parseNonNegInt(b.likes);
  if (likes === null) errors.push({ field: 'likes', message: 'Целое число не меньше 0' });
  const comments = b.comments === undefined ? 0 : parseNonNegInt(b.comments);
  if (comments === null) errors.push({ field: 'comments', message: 'Целое число не меньше 0' });
  let subscribersCount = null;
  if (b.subscribersCount !== undefined && b.subscribersCount !== null) {
    subscribersCount = parseNonNegInt(b.subscribersCount);
    if (subscribersCount === null) errors.push({ field: 'subscribersCount', message: 'Целое число не меньше 0' });
  }
  let averageOnline = null;
  if (b.averageOnline !== undefined && b.averageOnline !== null) {
    averageOnline = parseNonNegInt(b.averageOnline);
    if (averageOnline === null) errors.push({ field: 'averageOnline', message: 'Целое число не меньше 0' });
  }
  let recordedAt = new Date().toISOString();
  if (b.recordedAt !== undefined && b.recordedAt !== null) {
    recordedAt = parseDate(b.recordedAt);
    if (!recordedAt) errors.push({ field: 'recordedAt', message: 'Некорректная дата' });
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);

  const video = await pool.query('SELECT streamer_id FROM videos WHERE id = $1', [b.videoId]);
  if (!video.rowCount) return sendError(res, 404, 'VIDEO_NOT_FOUND', 'Видео или трансляция не найдены');

  const { rows } = await pool.query(
    `INSERT INTO statistics (video_id, views, likes, comments, subscribers_count, average_online, recorded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [b.videoId, views, likes, comments, subscribersCount, averageOnline, recordedAt]
  );
  await recalcStreamer(video.rows[0].streamer_id);
  const row = await getStat(rows[0].id);
  res.status(201).json({ data: statJson(row) });
}));

app.patch('/api/v1/statistics/:id', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const current = await getStat(req.params.id);
  if (!current) return sendError(res, 404, 'STATISTICS_NOT_FOUND', 'Запись статистики не найдена');
  const b = req.body || {};
  const errors = [];
  const sets = [];
  const params = [];
  let n = 1;

  for (const field of ['views', 'likes', 'comments']) {
    if (b[field] !== undefined) {
      const value = parseNonNegInt(b[field]);
      if (value === null) errors.push({ field, message: 'Целое число не меньше 0' });
      else { sets.push(field + ' = $' + n); params.push(value); n += 1; }
    }
  }
  for (const field of ['subscribersCount', 'averageOnline']) {
    const col = field === 'subscribersCount' ? 'subscribers_count' : 'average_online';
    if (b[field] !== undefined) {
      if (b[field] === null) { sets.push(col + ' = $' + n); params.push(null); n += 1; }
      else {
        const value = parseNonNegInt(b[field]);
        if (value === null) errors.push({ field, message: 'Целое число не меньше 0' });
        else { sets.push(col + ' = $' + n); params.push(value); n += 1; }
      }
    }
  }
  if (b.recordedAt !== undefined) {
    const recordedAt = parseDate(b.recordedAt);
    if (!recordedAt) errors.push({ field: 'recordedAt', message: 'Некорректная дата' });
    else { sets.push('recorded_at = $' + n); params.push(recordedAt); n += 1; }
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);
  if (!sets.length) return res.json({ data: statJson(current) });

  params.push(req.params.id);
  await pool.query(`UPDATE statistics SET ${sets.join(', ')} WHERE id = $${n}`, params);
  await recalcStreamer(current.streamer_id);
  const row = await getStat(req.params.id);
  res.json({ data: statJson(row) });
}));

app.delete('/api/v1/statistics/:id', authRequired, requireRole('OPERATOR', 'ADMIN'), ah(async (req, res) => {
  const current = await getStat(req.params.id);
  if (!current) return sendError(res, 404, 'STATISTICS_NOT_FOUND', 'Запись статистики не найдена');
  await pool.query('DELETE FROM statistics WHERE id = $1', [current.id]);
  await recalcStreamer(current.streamer_id);
  res.json({ data: { deleted: true } });
}));

/* ------------------------------------------------------------- operators */
function operatorJson(r) {
  return {
    id: r.id,
    fullName: r.full_name,
    email: r.email,
    role: r.role,
    isBlocked: r.is_blocked,
    createdAt: r.created_at,
  };
}

async function getOperator(id) {
  if (!isUuid(id)) return null;
  const { rows } = await pool.query(
    `SELECT id, full_name, email, role, is_blocked, created_at
     FROM accounts WHERE id = $1 AND role = 'OPERATOR'`,
    [id]
  );
  return rows[0] || null;
}

app.get('/api/v1/operators', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, full_name, email, role, is_blocked, created_at
     FROM accounts WHERE role = 'OPERATOR' ORDER BY created_at`
  );
  res.json({ data: rows.map(operatorJson) });
}));

app.get('/api/v1/operators/:id', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  const row = await getOperator(req.params.id);
  if (!row) return sendError(res, 404, 'OPERATOR_NOT_FOUND', 'Оператор не найден');
  res.json({ data: operatorJson(row) });
}));

app.post('/api/v1/operators', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  const b = req.body || {};
  const errors = [];
  if (!isNonEmptyString(b.fullName, 200)) errors.push({ field: 'fullName', message: 'ФИО: от 1 до 200 символов' });
  if (!isEmail(b.email)) errors.push({ field: 'email', message: 'Некорректный формат email' });
  if (!isPassword(b.password)) {
    errors.push({ field: 'password', message: 'Пароль: от 8 до 128 символов, минимум одна буква и одна цифра' });
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);

  const email = b.email.trim().toLowerCase();
  const exists = await pool.query('SELECT 1 FROM accounts WHERE email = $1', [email]);
  if (exists.rowCount) return sendError(res, 409, 'EMAIL_ALREADY_EXISTS', 'Email уже зарегистрирован');

  const hash = await bcrypt.hash(b.password, 10);
  const { rows } = await pool.query(
    `INSERT INTO accounts (email, password_hash, full_name, role, email_confirmed, is_logged_in, is_blocked)
     VALUES ($1, $2, $3, 'OPERATOR', true, false, false) RETURNING id, email, full_name, role, is_blocked, created_at`,
    [email, hash, b.fullName.trim()]
  );
  res.status(201).json({ data: operatorJson(rows[0]) });
}));

app.patch('/api/v1/operators/:id', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  const current = await getOperator(req.params.id);
  if (!current) return sendError(res, 404, 'OPERATOR_NOT_FOUND', 'Оператор не найден');
  const b = req.body || {};
  const errors = [];
  const sets = [];
  const params = [];
  let n = 1;

  if (b.fullName !== undefined) {
    if (!isNonEmptyString(b.fullName, 200)) errors.push({ field: 'fullName', message: 'ФИО: от 1 до 200 символов' });
    else { sets.push('full_name = $' + n); params.push(b.fullName.trim()); n += 1; }
  }
  if (b.email !== undefined) {
    if (!isEmail(b.email)) errors.push({ field: 'email', message: 'Некорректный формат email' });
    else {
      const email = b.email.trim().toLowerCase();
      const dup = await pool.query('SELECT 1 FROM accounts WHERE email = $1 AND id <> $2', [email, current.id]);
      if (dup.rowCount) return sendError(res, 409, 'EMAIL_ALREADY_EXISTS', 'Email уже зарегистрирован');
      sets.push('email = $' + n); params.push(email); n += 1;
    }
  }
  if (b.password !== undefined) {
    if (!isPassword(b.password)) {
      errors.push({ field: 'password', message: 'Пароль: от 8 до 128 символов, минимум одна буква и одна цифра' });
    } else {
      const hash = await bcrypt.hash(b.password, 10);
      sets.push('password_hash = $' + n); params.push(hash); n += 1;
    }
  }
  if (errors.length) return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку', errors);
  if (!sets.length) return res.json({ data: operatorJson(current) });

  params.push(current.id);
  await pool.query(`UPDATE accounts SET ${sets.join(', ')} WHERE id = $${n}`, params);
  const row = await getOperator(current.id);
  res.json({ data: operatorJson(row) });
}));

app.post('/api/v1/operators/:id/block', authRequired, requireRole('ADMIN'), ah(async (req, res) => {
  const current = await getOperator(req.params.id);
  if (!current) return sendError(res, 404, 'OPERATOR_NOT_FOUND', 'Оператор не найден');
  const b = req.body || {};
  if (typeof b.blocked !== 'boolean') {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Переданные данные не прошли проверку',
      [{ field: 'blocked', message: 'Требуется логическое значение true или false' }]);
  }
  await pool.query(
    `UPDATE accounts
     SET is_blocked = $1, is_logged_in = CASE WHEN $1 THEN false ELSE is_logged_in END
     WHERE id = $2`,
    [b.blocked, current.id]
  );
  res.json({ data: { id: current.id, isBlocked: b.blocked } });
}));

/* -------------------------------------------------------------- errors */
app.use((req, res) => sendError(res, 404, 'NOT_FOUND', 'Метод не найден'));

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return sendError(res, 400, 'VALIDATION_ERROR', 'Тело запроса не является корректным JSON',
      [{ field: 'body', message: 'Проверьте синтаксис JSON' }]);
  }
  if (err.type === 'entity.too.large') {
    return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Тело запроса слишком большое',
      [{ field: 'body', message: 'Максимальный размер тела — 100 КБ' }]);
  }
  console.error('Unexpected error:', err);
  return sendError(res, 500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервера');
});

async function start() {
  try {
    await pool.query('SELECT 1');
    console.log('База данных: подключение установлено');
  } catch (err) {
    console.error('База данных: ошибка подключения: ' + err.message);
  }
  app.listen(PORT, '0.0.0.0', () => {
    console.log('API запущен: http://localhost:' + PORT + '/api/v1');
    console.log('Документация: http://localhost:' + PORT + '/api-docs');
  });
}

start();
