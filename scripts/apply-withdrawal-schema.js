import pg from 'pg';
import { readFile } from 'node:fs/promises';

const { Pool } = pg;
if (process.env.ZENVEX_ENVIRONMENT !== 'staging') {
  throw new Error('WITHDRAWAL_SCHEMA_STAGING_ONLY');
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL_REQUIRED');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('render.com') ? { rejectUnauthorized: false } : undefined,
  max: 1,
  connectionTimeoutMillis: 8000
});

try {
  const identity = await pool.query('SELECT current_database() AS database, current_user AS database_user');
  if (identity.rows[0]?.database !== 'zenvex_staging_db') {
    throw new Error('WITHDRAWAL_SCHEMA_DATABASE_NOT_STAGING');
  }
  const schema = await readFile(new URL('../withdrawal-schema.sql', import.meta.url), 'utf8');
  await pool.query('BEGIN');
  try {
    await pool.query(schema);
    await pool.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_schema_applied','staging',$2::jsonb)",
      ['staging-schema-migration', JSON.stringify({ database: identity.rows[0].database, migration: 'withdrawal-schema.sql' })]
    );
    await pool.query('COMMIT');
  } catch (error) {
    await pool.query('ROLLBACK');
    throw error;
  }
  const check = await pool.query(
    "SELECT to_regclass('public.ex24_withdrawal_requests') IS NOT NULL AS installed"
  );
  if (!check.rows[0]?.installed) throw new Error('WITHDRAWAL_SCHEMA_VERIFY_FAILED');
  process.stdout.write('Withdrawal schema applied and verified on staging.\n');
} finally {
  await pool.end();
}
