import { createHash } from 'node:crypto';

const SCALE = 1_000_000n;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const TRANSITIONS = Object.freeze({
  requested: new Set(['reviewing', 'rejected', 'cancelled']),
  reviewing: new Set(['approved', 'rejected', 'cancelled']),
  approved: new Set(['broadcasting', 'cancelled']),
  broadcasting: new Set(['broadcast', 'failed']),
  broadcast: new Set(['confirming', 'failed']),
  confirming: new Set(['completed', 'failed']),
  completed: new Set(),
  rejected: new Set(),
  cancelled: new Set(),
  // A solidified on-chain failure has already released the reservation. It is terminal;
  // a fresh customer request must reserve funds again with a new idempotency key.
  failed: new Set(),
});

function toAtomic(value, field) {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error(field + '_INVALID_PRECISION');
  const [whole, fraction = ''] = raw.split('.');
  return BigInt(whole) * SCALE + BigInt((fraction + '000000').slice(0, 6));
}

function base58Decode(value) {
  if (typeof value !== 'string' || value.length < 26 || value.length > 40) throw new Error('TRON_ADDRESS_INVALID');
  let number = 0n;
  for (const char of value) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) throw new Error('TRON_ADDRESS_INVALID');
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let body = number === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let leadingZeroes = 0;
  while (value[leadingZeroes] === '1') leadingZeroes++;
  body = Buffer.concat([Buffer.alloc(leadingZeroes), body]);
  if (body.length !== 25) throw new Error('TRON_ADDRESS_INVALID');
  return body;
}

export function isValidTronAddress(address) {
  try {
    const decoded = base58Decode(address);
    const payload = decoded.subarray(0, 21);
    const checksum = decoded.subarray(21);
    const expected = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest().subarray(0, 4);
    return payload[0] === 0x41 && checksum.length === 4 && expected.equals(checksum);
  } catch {
    return false;
  }
}

/**
 * Pure validation only. This module never touches balances, databases, keys,
 * network RPCs or transaction signing/broadcasting.
 */
export function validateWithdrawalRequest(input, limits = {}) {
  if (!input || typeof input !== 'object') throw new Error('WITHDRAWAL_REQUEST_INVALID');
  if (input.network !== 'TRON') throw new Error('WITHDRAWAL_NETWORK_UNSUPPORTED');
  if (!isValidTronAddress(input.address)) throw new Error('TRON_ADDRESS_INVALID');

  const amount = toAtomic(input.amount, 'AMOUNT');
  const fee = toAtomic(input.networkFee, 'NETWORK_FEE');
  const available = toAtomic(input.availableBalance, 'AVAILABLE_BALANCE');
  const min = toAtomic(limits.minAmount ?? '0.000001', 'MIN_AMOUNT');
  const max = toAtomic(limits.maxAmount ?? '1000000', 'MAX_AMOUNT');
  if (amount < min) throw new Error('WITHDRAWAL_BELOW_MINIMUM');
  if (amount > max) throw new Error('WITHDRAWAL_ABOVE_MAXIMUM');
  if (amount + fee > available) throw new Error('INSUFFICIENT_AVAILABLE_BALANCE');

  const key = String(input.idempotencyKey ?? '');
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new Error('IDEMPOTENCY_KEY_INVALID');

  return Object.freeze({
    network: 'TRON',
    address: input.address,
    amountAtomic: amount.toString(),
    networkFeeAtomic: fee.toString(),
    totalDebitAtomic: (amount + fee).toString(),
    idempotencyKey: key,
  });
}

export function canTransitionWithdrawal(from, to) {
  return Boolean(TRANSITIONS[from]?.has(to));
}

export function canBroadcastWithdrawal(withdrawal) {
  if (!withdrawal || withdrawal.status !== 'approved' ||
      !Number.isSafeInteger(withdrawal.broadcastAttempts) || withdrawal.broadcastAttempts !== 0 ||
      typeof withdrawal.idempotencyKey !== 'string' ||
      !/^[A-Za-z0-9._:-]{16,128}$/.test(withdrawal.idempotencyKey) ||
      !isValidTronAddress(withdrawal.address)) return false;
  try {
    const amount = toAtomic(withdrawal.amount, 'AMOUNT');
    const fee = toAtomic(withdrawal.networkFee, 'NETWORK_FEE');
    return amount > 0n && fee >= 0n;
  } catch {
    return false;
  }
}
