import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyTronWithdrawalEvidence } from '../tron-withdrawal-verifier.js';

const TXID = 'a'.repeat(64);
const ADDRESS = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
const CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const AMOUNT = '12500000';

function evidence(overrides = {}) {
  return {
    expectedTxid: TXID,
    expectedAddress: ADDRESS,
    expectedAmountAtomic: AMOUNT,
    transactionInfo: { id: TXID, blockNumber: 100, receipt: { result: 'SUCCESS' } },
    transferEvents: [{
      event_name: 'Transfer', contract_address: CONTRACT, transaction_id: TXID,
      event_index: 3, _unconfirmed: false, result: { to: ADDRESS, value: AMOUNT }
    }],
    currentBlockNumber: 119,
    requiredConfirmations: 20,
    ...overrides
  };
}

test('verifies exact successful TRC20 transfer and required confirmations', () => {
  const result = verifyTronWithdrawalEvidence(evidence());
  assert.equal(result.verified, true);
  assert.equal(result.confirmations, 20);
  assert.equal(result.eventIndex, 3);
  assert.equal(result.amountAtomic, AMOUNT);
});

test('does not verify a pending receipt or insufficient confirmations', () => {
  assert.equal(verifyTronWithdrawalEvidence(evidence({
    transactionInfo: { id: TXID, blockNumber: 100, receipt: {} }
  })).code, 'TRON_TRANSACTION_NOT_FINAL');
  const pending = verifyTronWithdrawalEvidence(evidence({ currentBlockNumber: 118 }));
  assert.equal(pending.code, 'TRON_CONFIRMATIONS_PENDING');
  assert.equal(pending.confirmations, 19);
});

test('rejects mismatched txid, destination, amount, and contract', () => {
  assert.equal(verifyTronWithdrawalEvidence(evidence({
    transactionInfo: { id: 'b'.repeat(64), blockNumber: 100, receipt: { result: 'SUCCESS' } }
  })).code, 'TRON_TRANSACTION_ID_MISMATCH');
  for (const patch of [
    { result: { to: 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv9', value: AMOUNT } },
    { result: { to: ADDRESS, value: '12500001' } },
    { contract_address: 'TWrongContract' }
  ]) {
    const event = { ...evidence().transferEvents[0], ...patch };
    assert.equal(verifyTronWithdrawalEvidence(evidence({ transferEvents: [event] })).code,
      'TRON_TRANSFER_EVENT_NOT_MATCHED');
  }
});

test('failed receipt is terminal only after required confirmations', () => {
  const failedInfo = { id: TXID, blockNumber: 100, receipt: { result: 'REVERT' } };
  const pending = verifyTronWithdrawalEvidence(evidence({
    transactionInfo: failedInfo, currentBlockNumber: 118
  }));
  assert.equal(pending.code, 'TRON_FAILURE_CONFIRMATIONS_PENDING');
  assert.equal(pending.terminalFailure, undefined);
  const failed = verifyTronWithdrawalEvidence(evidence({ transactionInfo: failedInfo }));
  assert.equal(failed.code, 'TRON_TRANSACTION_FAILED');
  assert.equal(failed.terminalFailure, true);
});

test('rejects ambiguous duplicate transfer events, unconfirmed events, and malformed inputs', () => {
  const event = evidence().transferEvents[0];
  const duplicate = verifyTronWithdrawalEvidence(evidence({ transferEvents: [event, { ...event, event_index: 4 }] }));
  assert.equal(duplicate.code, 'TRON_TRANSFER_EVENT_AMBIGUOUS');
  assert.equal(verifyTronWithdrawalEvidence(evidence({
    transferEvents: [{ ...event, _unconfirmed: true }]
  })).code, 'TRON_TRANSFER_EVENT_NOT_MATCHED');
  assert.equal(verifyTronWithdrawalEvidence(evidence({ expectedAmountAtomic: '1.2' })).code,
    'WITHDRAWAL_EXPECTED_DATA_INVALID');
});
