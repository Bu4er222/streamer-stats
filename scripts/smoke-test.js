'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Pool } = require('pg');

const BASE = process.env.API_BASE || 'http://localhost:4000/api/v1';
let passed = 0;
let failed = 0;

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log('  OK  ' + name);
  } else {
    failed += 1;
    console.log('  FAIL ' + name + (extra ? ' :: ' + extra : ''));
  }
}

async function req(method, url, { body, headers = {} } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  return { status: res.status, data };
}

async function main() {
  const ts = Date.now();
  const email = 'test.' + ts + '@example.com';
  const password = 'Test12345';

  // 1. Публичные данные
  const list = await req('GET', '/streamers');
  check('GET /streamers — 200 и список', list.status === 200 && Array.isArray(list.data?.data));

  const pixel = await req('GET', '/streamers/10000000-0000-4000-8000-000000000001');
  check('GET /streamers/{id} — PixelMaster', pixel.status === 200 && pixel.data?.data?.nickname === 'PixelMaster');

  // 2. Регистрация и подтверждение email
  const reg = await req('POST', '/auth/register', {
    body: { email, password, fullName: 'Тестовый Пользователь' },
  });
  check('POST /auth/register — 201', reg.status === 201, JSON.stringify(reg.data));

  const loginBefore = await req('POST', '/auth/login', { body: { email, password } });
  check('Вход до подтверждения — 403 EMAIL_NOT_CONFIRMED',
    loginBefore.status === 403 && loginBefore.data?.error?.code === 'EMAIL_NOT_CONFIRMED');

  const confirm = await req('POST', '/auth/confirm-email', { body: { email } });
  check('POST /auth/confirm-email — 200', confirm.status === 200);

  const login = await req('POST', '/auth/login', { body: { email, password } });
  const userId = login.data?.data?.id;
  check('Вход после подтверждения — 200 USER', login.status === 200 && login.data?.data?.role === 'USER');

  const account = await req('GET', '/account', { headers: { 'X-User-Id': userId } });
  check('GET /account — 200', account.status === 200 && account.data?.data?.id === userId);

  // 3. 403 FORBIDDEN: пользователь не создаёт стримера
  const forbidden = await req('POST', '/streamers', {
    headers: { 'X-User-Id': userId },
    body: { nickname: 'ForbiddenTest' + ts, category: 'gaming', status: 'ACTIVE' },
  });
  check('USER создаёт стримера — 403 FORBIDDEN',
    forbidden.status === 403 && forbidden.data?.error?.code === 'FORBIDDEN');

  // 4. Создание данных администратором и оператором
  const adminLogin = await req('POST', '/auth/login', {
    body: { email: 'admin@example.com', password: 'Vania228' },
  });
  const adminId = adminLogin.data?.data?.id;
  check('Вход администратора — ADMIN', adminLogin.status === 200 && adminLogin.data?.data?.role === 'ADMIN');

  const nickname = 'TestStreamer' + ts;
  const streamer = await req('POST', '/streamers', {
    headers: { 'X-User-Id': adminId },
    body: { nickname, description: 'Тестовый стример', category: 'gaming', status: 'ACTIVE', subscribersCount: 1000 },
  });
  const streamerId = streamer.data?.data?.id;
  check('ADMIN создаёт стримера — 201', streamer.status === 201, JSON.stringify(streamer.data));

  const opLogin = await req('POST', '/auth/login', {
    body: { email: 'operator@example.com', password: 'ALEX6767' },
  });
  const operatorId = opLogin.data?.data?.id;
  check('Вход оператора — OPERATOR', opLogin.status === 200 && opLogin.data?.data?.role === 'OPERATOR');

  const video = await req('POST', '/videos', {
    headers: { 'X-User-Id': operatorId },
    body: { title: 'Тестовое видео', streamerId, type: 'STREAM', status: 'PUBLISHED', durationSeconds: 60 },
  });
  const videoId = video.data?.data?.id;
  check('OPERATOR создаёт видео — 201', video.status === 201, JSON.stringify(video.data));

  const statistic = await req('POST', '/statistics', {
    headers: { 'X-User-Id': operatorId },
    body: { videoId, views: 1000, likes: 50, comments: 5, subscribersCount: 2000, averageOnline: 300 },
  });
  check('OPERATOR создаёт статистику — 201', statistic.status === 201, JSON.stringify(statistic.data));

  const updated = await req('GET', '/streamers/' + streamerId);
  const sd = updated.data?.data;
  check('Пересчёт averageOnline и subscribersCount',
    updated.status === 200 && sd?.averageOnline === 300 && sd?.subscribersCount === 2000,
    JSON.stringify(sd));

  const removed = await req('DELETE', '/streamers/' + streamerId, {
    headers: { 'X-User-Id': adminId },
  });
  check('ADMIN удаляет стримера — 200', removed.status === 200);

  const gone = await req('GET', '/streamers/' + streamerId);
  check('Удалённый стример — 404', gone.status === 404);

  // 5. Удаляем тестовую учётную запись из БД
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query('DELETE FROM accounts WHERE email = $1', [email]);
  await pool.end();

  console.log('\nИтог: тестов ' + (passed + failed) + ', пройдено ' + passed + ', ошибок ' + failed);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('Ошибка теста: ' + err.message);
  process.exit(1);
});
