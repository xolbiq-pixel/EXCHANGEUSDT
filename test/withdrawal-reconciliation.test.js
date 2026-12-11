import test from 'node:test';
import assert from 'node:assert/strict';
import { markWithdrawalBroadcastUncertain } from '../withdrawal-reconciliation.js';

function fakePool(request) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      calls.push({ sql: q, params });
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rowCount: 0, rows: [] };
      if (q.includes('SELECT * FROM ex24_withdrawal_requests')) return { rowCount: 1, rows: [{ ...request }] };
      if (q.includes('SET failure_code=')) {
        return { rowCount: 1, rows: [{
          id: request.id, status: 'broadcasting', broadcast_attempts: 1,
          failure_code: params[1], updated_at: '2026-12-12T00:00:00Z'
        }] };
      }
      if (q.includes('INSERT INTO ex24_audit_log')) return { rowCount: 1, rows: [{ id: 1 }] };
      throw new Error('UNEXPECTED_SQL: ' + q);
    },
    release() {}
  };
  return { connect: async () => client, calls };
}

test('uncertain RPC result remains broadcasting and keeps funds held without retry', async () => {
  const pool = fakePool({ id: 21, status: 'broadcasting', broadcast_attempts: 1 });
  const result = await markWithdrawalBroadcastUncertain(pool, {
    withdrawalId: 21, reasonCode: 'RPC_TIMEOUT'
  });
  assert.equal(result.reconciliationRequired, true);
  assert.equal(result.fundsRemainHeld, true);
  assert.equal(result.automaticRetry, false);
  assert.equal(result.request.status, 'broadcasting');
  assert.equal(result.request.failure_code, 'RPC_TIMEOUT');
  assert.ok(pool.calls.some(x => x.sql === 'COMMIT'));
  assert.equal(pool.calls.some(x => x.sql.includes('ex24_ledger_entries')), false);
  assert.equal(pool.calls.some(x => x.sql.includes('UPDATE ex24_ledger_accounts')), false);
});

test('uncertain broadcast marker rejects invalid reason and non-broadcasting requests', async () => {
  let connected = false;
  const noConnectPool = { connect: async () => { connected = true; throw new Error('should_not_connect'); } };
  await assert.rejects(() => markWithdrawalBroadcastUncertain(noConnectPool, {
    withdrawalId: 22, reasonCode: 'free-form text'
  }), /WITHDRAWAL_UNCERTAIN_REASON_INVALID/);
  assert.equal(connected, false);

  const pool = fakePool({ id: 23, status: 'approved', broadcast_attempts: 0 });
  await assert.rejects(() => markWithdrawalBroadcastUncertain(pool, {
    withdrawalId: 23, reasonCode: 'RPC_TIMEOUT'
  }), /WITHDRAWAL_NOT_AWAITING_RECONCILIATION/);
  assert.ok(pool.calls.some(x => x.sql === 'ROLLBACK'));
  assert.equal(pool.calls.some(x => x.sql.includes('SET failure_code=')), false);
});
