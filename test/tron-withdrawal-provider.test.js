import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchTronWithdrawalEvidence, verifyTronWithdrawalWithProvider } from '../tron-withdrawal-provider.js';

const TXID = 'a'.repeat(64);
const ADDRESS = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8';
const RECIPIENT_HEX = '5cbdd86a2fa8dc4bddd8a8f69dba48572eec07fb';
const CONTRACT_HEX = 'a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const AMOUNT = '12500000';
const TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

function word(hex) { return hex.padStart(64, '0'); }
function mockFetch({ receipt, head = 119, status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    if (url.endsWith('/walletsolidity/gettransactioninfobyid')) {
      return { ok: true, json: async () => receipt ?? {
        id: TXID, blockNumber: 100, result: 'SUCCESS',
        receipt: { result: 'SUCCESS' },
        log: [{ address: CONTRACT_HEX, topics: [TOPIC, word('1'.repeat(40)), word(RECIPIENT_HEX)], data: BigInt(AMOUNT).toString(16) }]
      } };
    }
    if (url.endsWith('/walletsolidity/getnowblock')) {
      return { ok: true, json: async () => ({ block_header: { raw_data: { number: head } } }) };
    }
    throw new Error('UNEXPECTED_URL');
  };
  return { fetchImpl, calls };
}

test('reads solidified transaction receipt and head only from fixed SolidityNode endpoints', async () => {
  const mock = mockFetch();
  const result = await verifyTronWithdrawalWithProvider({
    txid: TXID, expectedAddress: ADDRESS, expectedAmountAtomic: AMOUNT,
    apiKey: 'test-api-key-123', fetchImpl: mock.fetchImpl
  });
  assert.equal(result.verified, true);
  assert.equal(result.confirmations, 20);
  assert.equal(result.source, 'TRONGRID_SOLIDITY');
  assert.equal(result.solidified, true);
  assert.equal(mock.calls.length, 2);
  assert.ok(mock.calls.every(call => call.url.startsWith('https://api.trongrid.io/')));
  assert.ok(mock.calls.every(call => call.options.headers['TRON-PRO-API-KEY'] === 'test-api-key-123'));
});

test('returns pending when SolidityNode has no receipt; never interprets empty response as failure', async () => {
  const mock = mockFetch({ receipt: {} });
  const result = await fetchTronWithdrawalEvidence({
    txid: TXID, expectedAddress: ADDRESS, expectedAmountAtomic: AMOUNT,
    apiKey: 'test-api-key-123', fetchImpl: mock.fetchImpl
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'TRON_SOLIDITY_RECEIPT_PENDING');
});

test('does not verify a transfer until the solidified head reaches the confirmation threshold', async () => {
  const mock = mockFetch({ head: 118 });
  const result = await verifyTronWithdrawalWithProvider({
    txid: TXID, expectedAddress: ADDRESS, expectedAmountAtomic: AMOUNT,
    apiKey: 'test-api-key-123', fetchImpl: mock.fetchImpl
  });
  assert.equal(result.verified, false);
  assert.equal(result.code, 'TRON_CONFIRMATIONS_PENDING');
  assert.equal(result.confirmations, 19);
});

test('rejects invalid input and missing provider key without network calls', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error('must_not_call'); };
  const noKey = await fetchTronWithdrawalEvidence({
    txid: TXID, expectedAddress: ADDRESS, expectedAmountAtomic: AMOUNT,
    fetchImpl
  });
  assert.equal(noKey.code, 'TRONGRID_API_KEY_REQUIRED');
  const invalid = await fetchTronWithdrawalEvidence({
    txid: 'bad', expectedAddress: ADDRESS, expectedAmountAtomic: AMOUNT,
    apiKey: 'test-api-key-123', fetchImpl
  });
  assert.equal(invalid.code, 'TRON_PROVIDER_INPUT_INVALID');
  assert.equal(calls, 0);
});

test('fails closed on HTTP errors and malformed solidity head', async () => {
  const http = mockFetch({ status: 429 });
  const limited = await fetchTronWithdrawalEvidence({
    txid: TXID, expectedAddress: ADDRESS, expectedAmountAtomic: AMOUNT,
    apiKey: 'test-api-key-123', fetchImpl: http.fetchImpl
  });
  assert.equal(limited.code, 'TRONGRID_HTTP_429');

  const malformed = {
    async fetch(url) {
      return { ok: true, json: async () => url.endsWith('getnowblock') ? {} : {
        id: TXID, blockNumber: 100, receipt: { result: 'SUCCESS' }, log: []
      } };
    }
  };
  const badHead = await fetchTronWithdrawalEvidence({
    txid: TXID, expectedAddress: ADDRESS, expectedAmountAtomic: AMOUNT,
    apiKey: 'test-api-key-123', fetchImpl: malformed.fetch.bind(malformed)
  });
  assert.equal(badHead.code, 'TRON_SOLIDITY_HEAD_INVALID');
});
