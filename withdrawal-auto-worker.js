import { transitionWithdrawalForReview, reconcileWithdrawalFromTron } from './withdrawal-ledger.js';
import { broadcastApprovedTreasuryWithdrawal } from './tron-treasury-broadcaster.js';

const LOCK_ID = 824202615;
let running = false;

/**
 * Automatic TRON withdrawal worker.
 *
 * It is deliberately inert unless BOTH flags are explicitly enabled:
 * EX24_WITHDRAWAL_AUTO_ENABLED=true
 * EX24_TREASURY_BROADCAST_ENABLED=true
 *
 * It processes only the existing, reserved request ledger. Every transfer is
 * rebuilt from the stored request and checked against the exact recipient,
 * amount and USDT contract before Turnkey signs it. Uncertain broadcasts are
 * reconciled by TXID and are never blindly re-sent.
 */
export async function runAutomaticWithdrawalCycle(pool, {
  apiKey = process.env.TRONGRID_API_KEY,
  requiredConfirmations = 20,
  batchSize = 5
} = {}) {
  if (process.env.EX24_WITHDRAWAL_AUTO_ENABLED !== 'true' ||
      process.env.EX24_TREASURY_BROADCAST_ENABLED !== 'true') {
    return { enabled: false, processed: 0 };
  }
  if (!pool || process.env.EX24_TEST_MODE === 'true' ||
      process.env.EX24_LEDGER_WALLET_ENABLED !== 'true' ||
      process.env.EX24_P2P_LEDGER_ENABLED !== 'true') {
    return { enabled: true, skipped: 'LEDGER_NOT_READY', processed: 0 };
  }

  const lockClient = await pool.connect();
  let locked = false;
  let processed = 0;
  try {
    const lock = await lockClient.query('SELECT pg_try_advisory_lock($1) AS locked', [LOCK_ID]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) return { enabled: true, skipped: 'WORKER_LOCKED', processed: 0 };

    const schema = await lockClient.query(
      "SELECT to_regclass('public.ex24_withdrawal_requests') IS NOT NULL AS ready"
    );
    if (!schema.rows[0]?.ready) return { enabled: true, skipped: 'WITHDRAWAL_SCHEMA_NOT_INSTALLED', processed: 0 };

    const pending = await lockClient.query(
      "SELECT id,status FROM ex24_withdrawal_requests WHERE status IN ('requested','reviewing','approved','broadcasting','broadcast','confirming') ORDER BY requested_at,id LIMIT $1",
      [Math.max(1, Math.min(20, Number(batchSize) || 5))]
    );

    for (const item of pending.rows) {
      try {
        if (item.status === 'requested') {
          await transitionWithdrawalForReview(pool, {
            withdrawalId: item.id, actorId: 'automatic-withdrawal-worker', targetStatus: 'reviewing'
          });
        }
        // Recover requests left in the intermediate state by a process restart.
        if (item.status === 'requested' || item.status === 'reviewing') {
          await transitionWithdrawalForReview(pool, {
            withdrawalId: item.id, actorId: 'automatic-withdrawal-worker', targetStatus: 'approved'
          });
        }

        if (['requested','reviewing','approved'].includes(item.status)) {
          await broadcastApprovedTreasuryWithdrawal(pool, {
            withdrawalId: item.id, actorId: 'automatic-withdrawal-worker'
          });
          processed++;
        }

        const current = await pool.query(
          'SELECT status FROM ex24_withdrawal_requests WHERE id=$1',
          [item.id]
        );
        if (current.rows[0] && ['broadcasting','broadcast','confirming'].includes(current.rows[0].status)) {
          await reconcileWithdrawalFromTron(pool, {
            withdrawalId: item.id, apiKey, requiredConfirmations,
            actorId: 'automatic-withdrawal-worker'
          });
          processed++;
        }
      } catch (error) {
        console.error('EX24_AUTO_WITHDRAWAL_ITEM_FAILED', String(item.id), String(error?.message || 'UNKNOWN'));
      }
    }
    return { enabled: true, processed };
  } finally {
    if (locked) {
      try { await lockClient.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]); } catch {}
    }
    lockClient.release();
  }
}

export function startAutomaticWithdrawalWorker(pool, { intervalMs = 15000 } = {}) {
  if (!pool) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runAutomaticWithdrawalCycle(pool);
    } catch (error) {
      console.error('EX24_AUTO_WITHDRAWAL_WORKER_FAILED', String(error?.message || 'UNKNOWN'));
    } finally {
      running = false;
    }
  };
  setTimeout(() => { void tick(); }, 10000).unref?.();
  setInterval(() => { void tick(); }, Math.max(5000, intervalMs)).unref?.();
}
