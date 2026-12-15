import pg from 'pg';
import { reconcileWithdrawalFromTron } from '../withdrawal-ledger.js';

const { Pool } = pg;

if (process.env.ZENVEX_ENVIRONMENT !== 'staging') {
  throw new Error('WITHDRAWAL_RECONCILER_STAGING_ONLY');
}
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL_REQUIRED');
if (!process.env.TRONGRID_API_KEY) throw new Error('TRONGRID_API_KEY_REQUIRED');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('render.com') ? { rejectUnauthorized: false } : undefined,
  max: 2,
  connectionTimeoutMillis: 8000,
  idleTimeoutMillis: 10000
});

try {
  const pending = await pool.query(
    "SELECT id FROM ex24_withdrawal_requests WHERE status IN ('broadcast','confirming') ORDER BY updated_at ASC,id ASC LIMIT 25"
  );
  let completed = 0;
  let pendingCount = 0;
  let failed = 0;
  for (const row of pending.rows) {
    try {
      const result = await reconcileWithdrawalFromTron(pool, {
        withdrawalId: row.id,
        apiKey: process.env.TRONGRID_API_KEY,
        requiredConfirmations: 20,
        actorId: 'staging-tron-reconciliation-worker'
      });
      if (result.completed) completed++;
      else if (result.failed) failed++;
      else pendingCount++;
      console.log(JSON.stringify({
        withdrawal_id: String(row.id),
        completed: Boolean(result.completed),
        failed: Boolean(result.failed),
        pending: Boolean(result.pending),
        code: result.code || result.verification?.code || null
      }));
    } catch (error) {
      console.error(JSON.stringify({
        withdrawal_id: String(row.id),
        error: String(error?.message || 'RECONCILIATION_ERROR').slice(0, 120)
      }));
    }
  }
  console.log(JSON.stringify({
    checked: pending.rowCount,
    completed,
    pending: pendingCount,
    failed,
    mode: 'STAGING_READ_ONLY_TRON_PROVIDER'
  }));
} finally {
  await pool.end();
}
