'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const tables = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' ORDER BY table_name`
  );
  console.log('Таблицы:', tables.rows.map((r) => r.table_name).join(', '));

  for (const table of ['accounts', 'streamers', 'videos', 'statistics']) {
    const { rows } = await pool.query(`SELECT count(*)::int AS c FROM ${table}`);
    console.log(table + ':', rows[0].c);
  }

  const streamers = await pool.query(
    `SELECT nickname, status_code, subscribers_count, average_online, rating
     FROM streamers ORDER BY nickname`
  );
  console.log('\nСтримеры:');
  console.table(streamers.rows);

  const stats = await pool.query(
    `SELECT s.nickname, v.title, st.views, st.likes, st.average_online
     FROM statistics st
     JOIN videos v ON v.id = st.video_id
     JOIN streamers s ON s.id = v.streamer_id
     ORDER BY st.recorded_at`
  );
  console.log('\nСтатистика:');
  console.table(stats.rows);
  await pool.end();
}

main().catch((err) => {
  console.error('Ошибка БД:', err.message);
  process.exit(1);
});
