'use strict';

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Client } = require('pg');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('Не задана переменная DATABASE_URL в .env');
  process.exit(1);
}

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

async function main() {
  const target = new URL(databaseUrl);
  const dbName = decodeURIComponent(target.pathname.replace(/^\//, ''));

  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = '/postgres';
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (!exists.rowCount) {
    await admin.query('CREATE DATABASE ' + quoteIdent(dbName));
    console.log('[db:deploy] Создана база ' + dbName);
  } else {
    console.log('[db:deploy] База ' + dbName + ' уже существует');
  }
  await admin.end();

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  for (const file of ['01_schema.sql', '02_seed.sql']) {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'sql', file), 'utf8');
    await client.query(sql);
    console.log('[db:deploy] Применён ' + file);
  }

  for (const table of ['accounts', 'streamers', 'videos', 'statistics']) {
    const { rows } = await client.query('SELECT count(*)::int AS c FROM ' + table);
    console.log('[db:deploy] ' + table + ': ' + rows[0].c);
  }
  await client.end();
  console.log('[db:deploy] Готово');
}

main().catch((err) => {
  console.error('[db:deploy] Ошибка: ' + err.message);
  process.exit(1);
});
