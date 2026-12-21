import test from 'node:test';
import assert from 'node:assert/strict';
import { treasuryTransferInternals, estimateTronTransferFee } from '../tron-treasury-broadcaster.js';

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

test('reads treasury balances from TRON without signing or broadcasting', async () => {
  const calls = [];
  const responses = {
    account: { balance: 1234567, address: treasuryTransferInternals.decodeBase58(TREASURY) },
    token: { result: { result: true }, constant_result: ['2dc6c0'] },
    resources: { EnergyLimit: 1000, EnergyUsed: 250, NetLimit: 500, NetUsed: 100, freeNetLimit: 300, freeNetUsed: 50 }
  };
  const status = await (await import('../tron-treasury-broadcaster.js')).getTreasuryStatus({
    treasuryAddress: TREASURY,
    apiKey: 'test-api-key',
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      const response = url.endsWith('/wallet/getaccount') ? responses.account : url.endsWith('/wallet/triggerconstantcontract') ? responses.token : responses.resources;
      return { ok: true, json: async () => response };
    }
  });
  assert.equal(status.usdt, '3.000000');
  assert.equal(status.trx, '1.234567');
  assert.equal(status.energyAvailable, '750');
  assert.equal(status.bandwidthAvailable, '650');
  assert.equal(status.readOnly, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => !call.url.includes('broadcast')));
});

test('quotes TRON Energy, Bandwidth and safety reserve from live network fee parameters', () => {
  const quote = estimateTronTransferFee({
    energyUsed: '100000',
    energyAvailable: '60000',
    bandwidthBytes: '300',
    bandwidthAvailable: '200',
    energyFeeSun: '420',
    bandwidthFeeSun: '1000',
    safetySun: '1000000'
  });
  assert.equal(quote.energyDeficit, '40000');
  assert.equal(quote.bandwidthDeficit, '100');
  assert.equal(quote.energyCostSun, '16800000');
  assert.equal(quote.bandwidthCostSun, '100000');
  assert.equal(quote.requiredTrxSun, '17900000');
});

test('rejects missing or invalid TRON resource estimates', () => {
  assert.throws(() => estimateTronTransferFee({
    energyUsed: '0', energyAvailable: '0', bandwidthBytes: '200',
    bandwidthAvailable: '0', energyFeeSun: '420', bandwidthFeeSun: '1000'
  }), /TRON_RESOURCE_ESTIMATE_INVALID/);
});
