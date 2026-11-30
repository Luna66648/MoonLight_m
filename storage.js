'use strict';

let pool = null;
let timer = null;
let pending = null;

const enabled = () => !!process.env.DATABASE_URL;

async function load() {
  if (!enabled()) return null;
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
  });
  await pool.query('CREATE TABLE IF NOT EXISTS moonlight_state (id integer, data jsonb)');
  const result = await pool.query('SELECT data FROM moonlight_state WHERE id = 1');
  if (!result.rows.length) return null;
  const data = result.rows[0].data;
  return typeof data === 'string' ? JSON.parse(data) : data;
}

async function flush() {
  timer = null;
  if (!pool || !pending) return;
  const data = pending;
  pending = null;
  try {
    const payload = JSON.stringify(data);
    const updated = await pool.query('UPDATE moonlight_state SET data = $1 WHERE id = 1', [payload]);
    if (!updated.rowCount) {
      await pool.query('INSERT INTO moonlight_state (id, data) VALUES (1, $1)', [payload]);
    }
  } catch (e) {
    console.error('DB save failed: ' + e.message);
  }
}

function save(data) {
  if (!pool) return;
  pending = data;
  if (timer) return;
  timer = setTimeout(flush, 250);
}

async function saveNow(data) {
  pending = data;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  await flush();
}

module.exports = { enabled, load, save, saveNow };
