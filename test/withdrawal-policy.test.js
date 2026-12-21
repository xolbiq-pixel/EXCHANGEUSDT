import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidTronAddress, validateWithdrawalRequest, canTransitionWithdrawal, canBroadcastWithdrawal } from '../withdrawal-policy.js';

const VALID = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';

test('validates a TRON Base58Check mainnet address and rejects checksum changes', () => {
  assert.equal(isValidTronAddress(VALID), true);
  assert.equal(isValidTronAddress(VALID.slice(0, -1) + '9'), false);
  assert.equal(isValidTronAddress('0x' + '1'.repeat(40)), false);
  assert.equal(isValidTronAddress(''), false);
});

test('normalizes exact six-decimal amounts without floating point arithmetic', () => {
  const result = validateWithdrawalRequest({
    network: 'TRON', address: VALID, amount: '12.340001', networkFee: '1.000009',
    availableBalance: '13.340010', idempotencyKey: 'withdrawal-test-0001',
  }, { minAmount: '1', maxAmount: '100' });
  assert.equal(result.amountAtomic, '12340001');
  assert.equal(result.networkFeeAtomic, '1000009');
  assert.equal(result.totalDebitAtomic, '13340010');
});

test('rejects invalid address, unsupported network, precision and bad idempotency key', () => {
  const base = { network: 'TRON', address: VALID, amount: '1', networkFee: '0.1', availableBalance: '2', idempotencyKey: 'withdrawal-test-0001' };
  assert.throws(() => validateWithdrawalRequest({ ...base, address: 'T123' }), /TRON_ADDRESS_INVALID/);
  assert.throws(() => validateWithdrawalRequest({ ...base, network: 'ETH' }), /WITHDRAWAL_NETWORK_UNSUPPORTED/);
  assert.throws(() => validateWithdrawalRequest({ ...base, amount: '1.0000001' }), /AMOUNT_INVALID_PRECISION/);
  assert.throws(() => validateWithdrawalRequest({ ...base, idempotencyKey: 'short' }), /IDEMPOTENCY_KEY_INVALID/);
});

test('enforces minimum, maximum and total debit including network fee', () => {
  const base = { network: 'TRON', address: VALID, amount: '5', networkFee: '1', availableBalance: '5.999999', idempotencyKey: 'withdrawal-test-0002' };
  assert.throws(() => validateWithdrawalRequest(base), /INSUFFICIENT_AVAILABLE_BALANCE/);
  assert.throws(() => validateWithdrawalRequest({ ...base, amount: '0.5', availableBalance: '10' }, { minAmount: '1' }), /WITHDRAWAL_BELOW_MINIMUM/);
  assert.throws(() => validateWithdrawalRequest({ ...base, amount: '101', availableBalance: '200' }, { maxAmount: '100' }), /WITHDRAWAL_ABOVE_MAXIMUM/);
});

test('withdrawal state machine rejects illegal transitions', () => {
  assert.equal(canTransitionWithdrawal('requested', 'reviewing'), true);
  assert.equal(canTransitionWithdrawal('approved', 'broadcasting'), true);
  assert.equal(canTransitionWithdrawal('completed', 'broadcasting'), false);
  assert.equal(canTransitionWithdrawal('requested', 'completed'), false);
  assert.equal(canTransitionWithdrawal('failed', 'reviewing'), false);
});

test('broadcast is allowed once only after approval with an idempotency key', () => {
  const valid = { status: 'approved', broadcastAttempts: 0, idempotencyKey: 'withdrawal-test-0003', address: VALID, amount: '1', networkFee: '0.1' };
  assert.equal(canBroadcastWithdrawal(valid), true);
  assert.equal(canBroadcastWithdrawal({ ...valid, broadcastAttempts: 1 }), false);
  assert.equal(canBroadcastWithdrawal({ ...valid, status: 'broadcast' }), false);
});

test('requires explicit TRON network and validates all broadcast fields', () => {
  const valid = { status: 'approved', broadcastAttempts: 0, idempotencyKey: 'withdrawal-test-0004', address: VALID, amount: '1.000000', networkFee: '0.100000' };
  assert.equal(canBroadcastWithdrawal(valid), true);
  assert.equal(canBroadcastWithdrawal({ ...valid, address: 'T123' }), false);
  assert.equal(canBroadcastWithdrawal({ ...valid, amount: '-1' }), false);
  assert.equal(canBroadcastWithdrawal({ ...valid, networkFee: '1.0000001' }), false);
  assert.throws(() => validateWithdrawalRequest({ address: VALID, amount: '1', networkFee: '0', availableBalance: '2', idempotencyKey: 'withdrawal-test-0004' }), /WITHDRAWAL_NETWORK_UNSUPPORTED/);
});
