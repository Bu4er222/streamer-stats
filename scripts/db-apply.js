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

async function main() {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  for (const file of ['01_schema.sql', '02_seed.sql']) {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'sql', file), 'utf8');
    await client.query(sql);
    console.log('[db:apply] Применён ' + file);
  }
  for (const table of ['accounts', 'streamers', 'videos', 'statistics']) {
    const { rows } = await client.query('SELECT count(*)::int AS c FROM ' + table);
    console.log('[db:apply] ' + table + ': ' + rows[0].c);
  }
  await client.end();
  console.log('[db:apply] Готово');
}

main().catch((err) => {
  console.error('[db:apply] Ошибка: ' + err.message);
  process.exit(1);
});
