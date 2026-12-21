import test from 'node:test';
import assert from 'node:assert/strict';
import { treasuryTransferInternals } from '../tron-treasury-broadcaster.js';

const TREASURY = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
const CONTRACT_HEX = treasuryTransferInternals.decodeBase58('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');

test('encodes exact USDT TRC20 transfer destination and six-decimal amount', () => {
  const parameter = treasuryTransferInternals.encodeTransferParameter(RECIPIENT, '12500000');
  assert.equal(parameter.slice(0, 8), 'a9059cbb');
  assert.equal(parameter.length, 136);
  assert.equal(parameter.slice(8, 72), treasuryTransferInternals.decodeBase58(RECIPIENT).slice(2).padStart(64, '0'));
  assert.equal(BigInt('0x' + parameter.slice(72)).toString(), '12500000');
});

test('enforces the hard one-million USDT cap again at the broadcaster boundary', () => {
  assert.equal(treasuryTransferInternals.assertWithdrawalAmountLimit('1000000000000'), '1000000000000');
  assert.throws(() => treasuryTransferInternals.assertWithdrawalAmountLimit('1000000000001'), /WITHDRAWAL_ABOVE_MAXIMUM/);
  assert.throws(() => treasuryTransferInternals.assertWithdrawalAmountLimit('0'), /WITHDRAWAL_ABOVE_MAXIMUM/);
});

test('rejects invalid addresses, zero amounts and excess precision', () => {
  assert.throws(() => treasuryTransferInternals.encodeTransferParameter('not-an-address', '1'), /TRON_ADDRESS_INVALID/);
  assert.throws(() => treasuryTransferInternals.encodeTransferParameter(RECIPIENT, '0'), /WITHDRAWAL_AMOUNT_INVALID/);
  assert.throws(() => treasuryTransferInternals.toAtomic('1.0000001'), /WITHDRAWAL_AMOUNT_INVALID/);
});

test('accepts only a single exact USDT contract call from treasury to requested recipient', () => {
  const amountAtomic = '12500000';
  const data = treasuryTransferInternals.encodeTransferParameter(RECIPIENT, amountAtomic);
  const transaction = {
    txID: 'a'.repeat(64),
    raw_data_hex: 'ab'.repeat(32),
    raw_data: { contract: [{
      type: 'TriggerSmartContract',
      parameter: { value: {
        owner_address: treasuryTransferInternals.decodeBase58(TREASURY),
        contract_address: CONTRACT_HEX,
        data,
        call_value: 0
      }}
    }]}
  };
  assert.equal(treasuryTransferInternals.assertUnsignedTransfer(transaction, {
    fromAddress: TREASURY, toAddress: RECIPIENT, amountAtomic
  }), transaction);
  const altered = structuredClone(transaction);
  altered.raw_data.contract[0].parameter.value.data = treasuryTransferInternals.encodeTransferParameter(RECIPIENT, '12500001');
  assert.throws(() => treasuryTransferInternals.assertUnsignedTransfer(altered, {
    fromAddress: TREASURY, toAddress: RECIPIENT, amountAtomic
  }), /TRON_UNSIGNED_TRANSACTION_INTENT_MISMATCH/);
});
