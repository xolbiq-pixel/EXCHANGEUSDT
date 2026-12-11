import { isValidTronAddress } from './withdrawal-policy.js';
import { verifyTronWithdrawalEvidence } from './tron-withdrawal-verifier.js';

const BASE_URL = 'https://api.trongrid.io';
const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TRANSFER_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function decodeBase58Check(address) {
  let number = 0n;
  for (const char of address) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) throw new Error('TRON_ADDRESS_INVALID');
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let body = number === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeroes = 0;
  while (address[zeroes] === '1') zeroes++;
  body = Buffer.concat([Buffer.alloc(zeroes), body]);
  if (body.length !== 25) throw new Error('TRON_ADDRESS_INVALID');
  return body;
}

function encodeBase58Check(payload) {
  const first = requireChecksum(payload);
  let number = BigInt('0x' + first.toString('hex'));
  let encoded = '';
  while (number > 0n) {
    const remainder = Number(number % 58n);
    encoded = BASE58[remainder] + encoded;
    number /= 58n;
  }
  let zeroes = 0;
  while (first[zeroes] === 0) zeroes++;
  return '1'.repeat(zeroes) + encoded;
}

function requireChecksum(payload) {
  return checksumPayload(payload);
}

import { createHash } from 'node:crypto';
function checksumPayload(payload) {
  const checksum = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
  return Buffer.concat([payload, checksum]);
}

function hexAddressToBase58(hex) {
  const clean = String(hex || '').replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(clean)) return '';
  return encodeBase58Check(Buffer.concat([Buffer.from([0x41]), Buffer.from(clean, 'hex')]));
}

function readBlockNumber(payload) {
  const value = Number(payload?.block_header?.raw_data?.number);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

async function postJson(path, body, { apiKey, fetchImpl, timeoutMs }) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
  const response = await fetchImpl(BASE_URL + path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error('TRONGRID_HTTP_' + response.status);
  const payload = await response.json();
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.Error) {
    throw new Error('TRONGRID_RESPONSE_INVALID');
  }
  return payload;
}

/**
 * Read-only mainnet evidence lookup. Uses SolidityNode endpoints so the
 * receipt and head are from the solidified chain. It never signs, broadcasts,
 * changes balances, or accepts a caller-supplied provider URL.
 */
export async function fetchTronWithdrawalEvidence({
  txid, expectedAddress, expectedAmountAtomic, apiKey,
  fetchImpl = fetch, timeoutMs = 8000
}) {
  if (typeof txid !== 'string' || !/^[a-fA-F0-9]{64}$/.test(txid) ||
      !isValidTronAddress(expectedAddress) ||
      !/^\d+$/.test(String(expectedAmountAtomic)) ||
      BigInt(expectedAmountAtomic) <= 0n ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) {
    return { ok: false, code: 'TRON_PROVIDER_INPUT_INVALID' };
  }
  if (typeof apiKey !== 'string' || apiKey.trim().length < 8) {
    return { ok: false, code: 'TRONGRID_API_KEY_REQUIRED' };
  }

  try {
    const [transactionInfo, headInfo] = await Promise.all([
      postJson('/walletsolidity/gettransactioninfobyid', { value: txid }, { apiKey, fetchImpl, timeoutMs }),
      postJson('/walletsolidity/getnowblock', {}, { apiKey, fetchImpl, timeoutMs })
    ]);
    const currentBlockNumber = readBlockNumber(headInfo);
    if (!currentBlockNumber) return { ok: false, code: 'TRON_SOLIDITY_HEAD_INVALID' };
    if (!transactionInfo.id) return { ok: false, code: 'TRON_SOLIDITY_RECEIPT_PENDING' };

    const contractPayload = decodeBase58Check(USDT_CONTRACT).subarray(1, 21).toString('hex');
    const expectedPayload = decodeBase58Check(expectedAddress).subarray(1, 21).toString('hex');
    const logs = Array.isArray(transactionInfo.log) ? transactionInfo.log : [];
    const transferEvents = [];
    logs.forEach((log, eventIndex) => {
      const topics = Array.isArray(log?.topics) ? log.topics.map(x => String(x).toLowerCase()) : [];
      if (topics[0] !== TRANSFER_TOPIC || topics.length < 3) return;
      const contractHex = String(log.address || '').replace(/^0x/i, '').toLowerCase();
      const recipientTopic = topics[2];
      const recipientHex = /^[0-9a-f]{64}$/.test(recipientTopic) ? recipientTopic.slice(-40) : '';
      const data = String(log.data || '').replace(/^0x/i, '');
      const amountValid = /^[0-9a-f]{1,64}$/i.test(data);
      transferEvents.push({
        event_name: 'Transfer',
        contract_address: contractHex === contractPayload ? USDT_CONTRACT : '0x' + contractHex,
        transaction_id: String(transactionInfo.id).toLowerCase(),
        event_index: eventIndex,
        _unconfirmed: false,
        result: {
          to: recipientHex === expectedPayload ? expectedAddress : hexAddressToBase58(recipientHex),
          value: amountValid ? BigInt('0x' + data).toString() : ''
        }
      });
    });

    const receiptResult = transactionInfo.result === 'FAILED'
      ? 'FAILED'
      : transactionInfo.receipt?.result;
    const normalizedInfo = {
      ...transactionInfo,
      receipt: { ...(transactionInfo.receipt || {}), result: receiptResult }
    };
    return {
      ok: true,
      transactionInfo: normalizedInfo,
      transferEvents,
      currentBlockNumber,
      source: 'TRONGRID_SOLIDITY',
      solidified: true
    };
  } catch (error) {
    const message = String(error?.message || '');
    const code = message.startsWith('TRONGRID_HTTP_') ? message
      : message === 'TimeoutError' || message.includes('timed out') ? 'TRONGRID_TIMEOUT'
      : 'TRONGRID_UNAVAILABLE';
    return { ok: false, code };
  }
}

export async function verifyTronWithdrawalWithProvider(input) {
  const evidence = await fetchTronWithdrawalEvidence(input);
  if (!evidence.ok) return { verified: false, code: evidence.code };
  const verification = verifyTronWithdrawalEvidence({
    expectedTxid: input.txid,
    expectedAddress: input.expectedAddress,
    expectedAmountAtomic: input.expectedAmountAtomic,
    transactionInfo: evidence.transactionInfo,
    transferEvents: evidence.transferEvents,
    currentBlockNumber: evidence.currentBlockNumber,
    requiredConfirmations: input.requiredConfirmations ?? 20
  });
  return { ...verification, source: evidence.source, solidified: evidence.solidified };
}
