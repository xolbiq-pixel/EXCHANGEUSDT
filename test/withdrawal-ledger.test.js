import test from 'node:test';
import assert from 'node:assert/strict';
import {
  beginWithdrawalBroadcast, recordWithdrawalBroadcast,
  reconcileWithdrawalFromTron, releaseWithdrawal, transitionWithdrawalForReview
} from '../withdrawal-ledger.js';

const TXID = 'a'.repeat(64);
const ADDRESS = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
const RECIPIENT_HEX = '5cbdd86a2fa8dc4bddd8a8f69dba48572eec07fb';
const CONTRACT_HEX = 'a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const AMOUNT_ATOMIC = '12000000';
function word(hex) { return hex.padStart(64, '0'); }

function providerFetch({ head = 119, failed = false } = {}) {
  return async url => ({
    ok: true,
    async json() {
      if (url.endsWith('/walletsolidity/getnowblock')) {
        return { block_header: { raw_data: { number: head } } };
      }
      return {
        id: TXID, blockNumber: 100, result: failed ? 'FAILED' : 'SUCCESS',
        receipt: { result: failed ? 'FAILED' : 'SUCCESS' },
        log: failed ? [] : [{
          address: CONTRACT_HEX,
          topics: [TOPIC, word('1'.repeat(40)), word(RECIPIENT_HEX)],
          data: BigInt(AMOUNT_ATOMIC).toString(16)
        }]
      };
    }
  });
}

function fakePool(request) {
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params, scope: 'pool' });
      return { rowCount: 1, rows: [{ ...request }] };
    },
    async connect() {
      const client = {
        async query(sql, params = []) {
          const q = sql.replace(/\s+/g, ' ').trim();
          calls.push({ sql: q, params, scope: 'client' });
          if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rowCount: 0, rows: [] };
          if (q.includes('SELECT * FROM ex24_withdrawal_requests')) return { rowCount: 1, rows: [{ ...request }] };
          if (q.startsWith('SELECT id,telegram_id,status') && q.includes('FROM ex24_withdrawal_requests')) return { rowCount: 1, rows: [{ ...request }] };
          if (q.includes('UPDATE ex24_withdrawal_requests SET status=$2')) return { rowCount: 1, rows: [{ id: request.id, telegram_id: request.telegram_id, status: params[1], amount: request.amount, service_fee: request.service_fee, total_debit: request.total_debit, reviewed_at: '2026-12-12T00:00:00Z' }] };
          if (q.startsWith('INSERT INTO ex24_ledger_accounts(telegram_id)')) return { rowCount: 1, rows: [] };
          if (q.includes('SELECT telegram_id FROM ex24_ledger_accounts')) return { rowCount: 1, rows: [{ telegram_id: request.telegram_id }] };
          if (q.includes('INSERT INTO ex24_ledger_entries')) return { rowCount: 1, rows: [{ id: 1 }] };
          if (q.includes('UPDATE ex24_ledger_accounts')) return { rowCount: 1, rows: [{ available: '10.000000', held: '0.000000' }] };
          if (q.includes("SET status='broadcasting'")) return { rowCount: 1, rows: [{ id: request.id, status: 'broadcasting', broadcast_attempts: 1 }] };
          if (q.includes("SET status='broadcast',txid=")) return { rowCount: 1, rows: [{ id: request.id, status: 'broadcast', txid: params[1] }] };
          if (q.includes("SET status='confirming'")) return { rowCount: 1, rows: [{ id: request.id, status: 'confirming' }] };
          if (q.includes("SET status='completed'")) return { rowCount: 1, rows: [{ id: request.id, status: 'completed', txid: request.txid, completed_at: '2026-12-12T00:00:00Z', confirmation_count: 20 }] };
          if (q.includes("SET status='failed'")) return { rowCount: 1, rows: [{ id: request.id, status: 'failed', txid: request.txid, failure_code: 'TRON_TRANSACTION_FAILED', confirmation_count: 20 }] };
          if (q.includes('INSERT INTO ex24_audit_log')) return { rowCount: 1, rows: [{ id: 1 }] };
          throw new Error('UNEXPECTED_SQL: ' + q);
        },
        release() {}
      };
      return client;
    }
  };
  return { pool, calls };
}

function withdrawal(overrides = {}) {
  return {
    id: 7, telegram_id: '1001', network: 'TRON', asset: 'USDT', status: 'broadcast',
    address: ADDRESS, amount: '12.000000', service_fee: '1.000000',
    total_debit: '13.000000', txid: TXID, broadcast_attempts: 1,
    ...overrides
  };
}

test('reconciliation completes only after exact solidified TRON receipt and 20 confirmations', async () => {
  const fake = fakePool(withdrawal({ status: 'broadcasting' }));
  const result = await reconcileWithdrawalFromTron(fake.pool, {
    withdrawalId: 7, apiKey: 'test-api-key-123', fetchImpl: providerFetch()
  });
  assert.equal(result.completed, true);
  assert.equal(result.verification.verified, true);
  assert.equal(result.request.status, 'completed');
  const ledger = fake.calls.find(x => x.sql.includes('INSERT INTO ex24_ledger_entries'));
  assert.equal(ledger.params[2], 'withdrawal_complete');
  assert.equal(ledger.params[3], '0');
  assert.equal(ledger.params[4], '-13.000000');
  assert.ok(fake.calls.some(x => x.sql.includes("SET status='confirming'")));
  assert.ok(fake.calls.some(x => x.sql.includes("SET status='completed'")));
  assert.ok(fake.calls.some(x => x.sql === 'COMMIT'));
});

test('pending confirmation leaves status and held funds unchanged', async () => {
  const fake = fakePool(withdrawal());
  let connects = 0;
  const originalConnect = fake.pool.connect;
  fake.pool.connect = async () => { connects++; return originalConnect.call(fake.pool); };
  const result = await reconcileWithdrawalFromTron(fake.pool, {
    withdrawalId: 7, apiKey: 'test-api-key-123', fetchImpl: providerFetch({ head: 118 })
  });
  assert.equal(result.completed, false);
  assert.equal(result.pending, true);
  assert.equal(result.code, 'TRON_CONFIRMATIONS_PENDING');
  assert.equal(connects, 0);
  assert.equal(fake.calls.some(x => x.sql.includes('ex24_ledger_entries')), false);
});

test('solidified failed transaction releases the reserved funds exactly once', async () => {
  const fake = fakePool(withdrawal());
  const result = await reconcileWithdrawalFromTron(fake.pool, {
    withdrawalId: 7, apiKey: 'test-api-key-123', fetchImpl: providerFetch({ failed: true })
  });
  assert.equal(result.failed, true);
  assert.equal(result.fundsReleased, true);
  assert.equal(result.request.status, 'failed');
  const release = fake.calls.find(x => x.sql.includes('INSERT INTO ex24_ledger_entries'));
  assert.ok(release);
  assert.equal(release.params[2], 'withdrawal_release');
  assert.equal(release.params[3], '13.000000');
  assert.equal(release.params[4], '-13.000000');
  assert.equal(fake.calls.filter(x => x.sql.includes('INSERT INTO ex24_ledger_entries')).length, 1);
  assert.ok(fake.calls.some(x => x.sql.includes("SET status='failed'")));
  assert.ok(fake.calls.some(x => x.sql === 'COMMIT'));
});

test('broadcast TXID is recorded once and never treated as chain confirmation', async () => {
  const fake = fakePool(withdrawal({ status: 'broadcasting', txid: null }));
  const result = await recordWithdrawalBroadcast(fake.pool, { withdrawalId: 7, txid: TXID });
  assert.equal(result.duplicate, false);
  assert.equal(result.request.status, 'broadcast');
  assert.equal(result.request.txid, TXID);
  assert.ok(fake.calls.some(x => x.sql.includes("SET status='broadcast',txid=")));
  assert.equal(fake.calls.some(x => x.sql.includes('ex24_ledger_entries')), false);
});

test('completion rejects unapproved pre-broadcast release after broadcast', async () => {
  const fake = fakePool(withdrawal({ status: 'broadcasting' }));
  await assert.rejects(() => releaseWithdrawal(fake.pool, {
    withdrawalId: 7, targetStatus: 'cancelled'
  }), /WITHDRAWAL_RELEASE_NOT_ALLOWED/);
  assert.ok(fake.calls.some(x => x.sql === 'ROLLBACK'));
  assert.equal(fake.calls.some(x => x.sql.includes('INSERT INTO ex24_ledger_entries')), false);
});

test('broadcast claim increments the attempt before any external broadcast', async () => {
  const fake = fakePool(withdrawal({
    status: 'approved', txid: null, broadcast_attempts: 0,
    idempotency_key: 'withdrawal-test-0009'
  }));
  const result = await beginWithdrawalBroadcast(fake.pool, { withdrawalId: 7, txid: TXID });
  assert.equal(result.claimed, true);
  assert.equal(result.request.status, 'broadcasting');
  assert.equal(result.request.broadcast_attempts, 1);
  assert.ok(fake.calls.some(x => x.sql.includes("SET status='broadcasting'") && x.sql.includes('broadcast_attempts=0')));
  assert.ok(fake.calls.some(x => x.sql === 'COMMIT'));
});

test('broadcast claim rejects a second attempt or invalid TRON destination', async () => {
  const fake = fakePool(withdrawal({ status: 'approved', broadcast_attempts: 1, idempotency_key: 'withdrawal-test-0010' }));
  await assert.rejects(() => beginWithdrawalBroadcast(fake.pool, { withdrawalId: 10, txid: TXID }), /WITHDRAWAL_BROADCAST_NOT_ALLOWED/);
  assert.equal(fake.calls.some(x => x.sql.includes("SET status='broadcasting'")), false);
});

test('withdrawal review transitions are explicit and audited', async () => {
  const review = fakePool(withdrawal({ status: 'requested' }));
  const reviewing = await transitionWithdrawalForReview(review.pool, {
    withdrawalId: 7, actorId: 'admin-1', targetStatus: 'reviewing'
  });
  assert.equal(reviewing.request.status, 'reviewing');
  assert.ok(review.calls.some(x => x.sql.includes('INSERT INTO ex24_audit_log') && x.params[1] === 'withdrawal_review_started'));
  assert.ok(review.calls.some(x => x.sql === 'COMMIT'));

  const approval = fakePool(withdrawal({ status: 'reviewing' }));
  const approved = await transitionWithdrawalForReview(approval.pool, {
    withdrawalId: 7, actorId: 'admin-1', targetStatus: 'approved'
  });
  assert.equal(approved.request.status, 'approved');
  assert.ok(approval.calls.some(x => x.sql.includes('INSERT INTO ex24_audit_log') && x.params[1] === 'withdrawal_approved'));
});

test('withdrawal approval cannot skip the review queue', async () => {
  const fake = fakePool(withdrawal({ status: 'requested' }));
  await assert.rejects(() => transitionWithdrawalForReview(fake.pool, {
    withdrawalId: 7, actorId: 'admin-1', targetStatus: 'approved'
  }), /WITHDRAWAL_REVIEW_TRANSITION_NOT_ALLOWED/);
  assert.ok(fake.calls.some(x => x.sql === 'ROLLBACK'));
  assert.equal(fake.calls.some(x => x.sql.includes('UPDATE ex24_withdrawal_requests SET status=$2')), false);
});


test('broadcast claim rejects a changed destination or amount snapshot', async () => {
  const destination = fakePool(withdrawal({ status: 'approved', broadcast_attempts: 0, idempotency_key: 'withdrawal-test-0011' }));
  await assert.rejects(() => beginWithdrawalBroadcast(destination.pool, {
    withdrawalId: 7, txid: TXID, expectedAddress: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', expectedAmount: '11.000000'
  }), /WITHDRAWAL_BROADCAST_NOT_ALLOWED/);
  assert.ok(destination.calls.some(x => x.sql === 'ROLLBACK'));
  assert.equal(destination.calls.some(x => x.sql.includes("SET status='broadcasting'")), false);

  const amount = fakePool(withdrawal({ status: 'approved', broadcast_attempts: 0, idempotency_key: 'withdrawal-test-0012' }));
  await assert.rejects(() => beginWithdrawalBroadcast(amount.pool, {
    withdrawalId: 7, txid: TXID, expectedAddress: ADDRESS, expectedAmount: '13.000000'
  }), /WITHDRAWAL_BROADCAST_NOT_ALLOWED/);
  assert.ok(amount.calls.some(x => x.sql === 'ROLLBACK'));
  assert.equal(amount.calls.some(x => x.sql.includes("SET status='broadcasting'")), false);
});
