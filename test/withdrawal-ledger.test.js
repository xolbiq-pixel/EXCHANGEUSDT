import test from 'node:test';
import assert from 'node:assert/strict';
import { beginWithdrawalBroadcast, completeWithdrawal, releaseWithdrawal } from '../withdrawal-ledger.js';

function fakePool({ request, account = { telegram_id: '1001' } }) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      calls.push({ sql: q, params });
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rowCount: 0, rows: [] };
      if (q.includes('SELECT * FROM ex24_withdrawal_requests')) return { rowCount: 1, rows: [{ ...request }] };
      if (q.includes('SELECT telegram_id FROM ex24_ledger_accounts')) return { rowCount: 1, rows: [account] };
      if (q.includes('INSERT INTO ex24_ledger_entries')) return { rowCount: 1, rows: [{ id: 1 }] };
      if (q.includes('UPDATE ex24_ledger_accounts')) return { rowCount: 1, rows: [{ available: '10.000000', held: '0.000000' }] };
      if (q.includes("SET status='broadcasting'")) {
        return { rowCount: 1, rows: [{ id: request.id, status: 'broadcasting', broadcast_attempts: 1, broadcast_at: '2026-12-12T00:00:00Z' }] };
      }
      if (q.includes('UPDATE ex24_withdrawal_requests')) {
        return { rowCount: 1, rows: [{ id: request.id, status: 'completed', txid: params[1], completed_at: '2026-12-12T00:00:00Z' }] };
      }
      if (q.includes('INSERT INTO ex24_audit_log')) return { rowCount: 1, rows: [{ id: 1 }] };
      throw new Error('UNEXPECTED_SQL: ' + q);
    },
    release() {}
  };
  return { connect: async () => client, calls };
}

test('completion requires verified confirmations and a valid transaction id', async () => {
  let connected = false;
  const pool = { connect: async () => { connected = true; throw new Error('should_not_connect'); } };
  await assert.rejects(() => completeWithdrawal(pool, {
    withdrawalId: 7, txid: 'a'.repeat(64), confirmations: 20,
    requiredConfirmations: 20, confirmationVerified: false
  }), /WITHDRAWAL_CONFIRMATION_INVALID/);
  await assert.rejects(() => completeWithdrawal(pool, {
    withdrawalId: 7, txid: 'not-a-transaction', confirmations: 20,
    requiredConfirmations: 20, confirmationVerified: true
  }), /WITHDRAWAL_CONFIRMATION_INVALID/);
  assert.equal(connected, false);
});

test('confirmed withdrawal moves held funds out exactly once in one transaction', async () => {
  const pool = fakePool({
    request: {
      id: 7, telegram_id: '1001', status: 'confirming',
      amount: '12.000000', service_fee: '1.000000', total_debit: '13.000000'
    }
  });
  const result = await completeWithdrawal(pool, {
    withdrawalId: 7, txid: 'A'.repeat(64), confirmations: 20,
    requiredConfirmations: 20, confirmationVerified: true
  });
  assert.equal(result.completed, true);
  assert.equal(result.request.status, 'completed');
  const ledger = pool.calls.find(x => x.sql.includes('INSERT INTO ex24_ledger_entries'));
  assert.equal(ledger.params[2], 'withdrawal_complete');
  assert.equal(ledger.params[3], '0');
  assert.equal(ledger.params[4], '-13.000000');
  assert.ok(pool.calls.some(x => x.sql === 'COMMIT'));
});

test('pre-broadcast release rejects requests already in broadcasting state', async () => {
  const pool = fakePool({
    request: {
      id: 8, telegram_id: '1001', status: 'broadcasting',
      amount: '2.000000', service_fee: '0.100000', total_debit: '2.100000'
    }
  });
  await assert.rejects(() => releaseWithdrawal(pool, {
    withdrawalId: 8, targetStatus: 'cancelled'
  }), /WITHDRAWAL_RELEASE_NOT_ALLOWED/);
  assert.ok(pool.calls.some(x => x.sql === 'ROLLBACK'));
  assert.equal(pool.calls.some(x => x.sql.includes('INSERT INTO ex24_ledger_entries')), false);
});

test('broadcast claim increments the attempt before any external broadcast', async () => {
  const pool = fakePool({
    request: {
      id: 9, telegram_id: '1001', network: 'TRON', status: 'approved',
      broadcast_attempts: 0, idempotency_key: 'withdrawal-test-0009',
      address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
      amount: '2.000000', service_fee: '0.100000'
    }
  });
  const result = await beginWithdrawalBroadcast(pool, { withdrawalId: 9 });
  assert.equal(result.claimed, true);
  assert.equal(result.request.status, 'broadcasting');
  assert.equal(result.request.broadcast_attempts, 1);
  assert.ok(pool.calls.some(x => x.sql.includes("SET status='broadcasting'") && x.sql.includes('broadcast_attempts=0')));
  assert.ok(pool.calls.some(x => x.sql === 'COMMIT'));
});

test('broadcast claim rejects a second attempt or invalid TRON destination', async () => {
  const pool = fakePool({
    request: {
      id: 10, telegram_id: '1001', network: 'TRON', status: 'approved',
      broadcast_attempts: 1, idempotency_key: 'withdrawal-test-0010',
      address: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',
      amount: '2.000000', service_fee: '0.100000'
    }
  });
  await assert.rejects(() => beginWithdrawalBroadcast(pool, { withdrawalId: 10 }), /WITHDRAWAL_BROADCAST_NOT_ALLOWED/);
  assert.equal(pool.calls.some(x => x.sql.includes("SET status='broadcasting'")), false);
});
