import { createHash } from 'node:crypto';
import { isValidTronAddress } from './withdrawal-policy.js';
import { beginWithdrawalBroadcast, recordWithdrawalBroadcast } from './withdrawal-ledger.js';
import { signTronTransaction } from './turnkey-tron.js';
import { ensureTronSaveEnergy } from './tronsave-energy.js';

const TRON_GRID = 'https://api.trongrid.io';
const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const TRANSFER_SELECTOR = 'a9059cbb';
const MAX_WITHDRAWAL_ATOMIC = 1_000_000n * 1_000_000n;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function decodeBase58(address) {
  let n = 0n;
  for (const char of address) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) throw new Error('TRON_ADDRESS_INVALID');
    n = n * 58n + BigInt(digit);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let bytes = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeroes = 0;
  while (address[zeroes] === '1') zeroes++;
  bytes = Buffer.concat([Buffer.alloc(zeroes), bytes]);
  if (bytes.length !== 25) throw new Error('TRON_ADDRESS_INVALID');
  const payload = bytes.subarray(0, 21);
  if (payload[0] !== 0x41) throw new Error('TRON_ADDRESS_INVALID');
  return payload.toString('hex');
}

function toAtomic(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error('WITHDRAWAL_AMOUNT_INVALID');
  const [whole, fraction = ''] = raw.split('.');
  return (BigInt(whole) * 1000000n + BigInt((fraction + '000000').slice(0, 6))).toString();
}

function assertWithdrawalAmountLimit(amountAtomic) {
  if (!/^\d+$/.test(String(amountAtomic)) || BigInt(amountAtomic) <= 0n || BigInt(amountAtomic) > MAX_WITHDRAWAL_ATOMIC) {
    throw new Error('WITHDRAWAL_ABOVE_MAXIMUM');
  }
  return String(amountAtomic);
}

function encodeTransferParameter(destination, amountAtomic) {
  if (!isValidTronAddress(destination)) throw new Error('TRON_ADDRESS_INVALID');
  if (!/^\d+$/.test(String(amountAtomic)) || BigInt(amountAtomic) <= 0n || BigInt(amountAtomic) >= (1n << 256n)) {
    throw new Error('WITHDRAWAL_AMOUNT_INVALID');
  }
  const recipient = decodeBase58(destination).slice(2);
  return TRANSFER_SELECTOR + recipient.padStart(64, '0') + BigInt(amountAtomic).toString(16).padStart(64, '0');
}

async function tronPost(path, body, apiKey, fetchImpl) {
  const delays = [0, 1500, 3500, 7500];
  let lastError;
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt]) await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    try {
      const response = await fetchImpl(TRON_GRID + path, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          ...(apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {})
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) {
        let detail = '';
        try { detail = String(await response.text()).slice(0, 300); } catch {}
        const error = new Error('TRONGRID_HTTP_' + response.status + (detail ? ': ' + detail : ''));
        if (response.status === 429 || response.status >= 500) {
          lastError = error;
          if (attempt < delays.length - 1) {
            const retryAfter = response.headers?.get?.('retry-after');
            const retryMs = retryAfter && /^\\d+(?:\\.\\d+)?$/.test(retryAfter)
              ? Math.min(30000, Number(retryAfter) * 1000)
              : 0;
            if (retryMs > delays[attempt + 1]) {
              await new Promise(resolve => setTimeout(resolve, retryMs - delays[attempt + 1]));
            }
            continue;
          }
          break;
        }
        throw error;
      }
      const payload = await response.json();
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.Error) {
        throw new Error('TRONGRID_RESPONSE_INVALID');
      }
      return payload;
    } catch (error) {
      lastError = error;
      if (!/TRONGRID_HTTP_(?:429|5\\d\\d)|fetch failed|timeout/i.test(String(error?.message || error))) throw error;
    }
  }
  throw lastError || new Error('TRONGRID_REQUEST_FAILED');
}

function normalizeTronTransaction(transaction) {
  if (!transaction || typeof transaction !== 'object') throw new Error('TRON_UNSIGNED_TRANSACTION_INVALID');
  const rawDataHex = String(transaction.raw_data_hex || '').replace(/^0x/i, '').toLowerCase();
  if (!/^(?:[0-9a-f]{2})+$/.test(rawDataHex)) throw new Error('TRON_UNSIGNED_TRANSACTION_INVALID');
  const calculatedTxId = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex');
  const suppliedTxId = String(transaction.txID || '').replace(/^0x/i, '').toLowerCase();
  if (suppliedTxId && suppliedTxId !== calculatedTxId) throw new Error('TRON_TRANSACTION_HASH_MISMATCH');
  return { ...transaction, raw_data_hex: rawDataHex, txID: calculatedTxId };
}

function assertUnsignedTransfer(transaction, { fromAddress, toAddress, amountAtomic }) {
  if (!transaction || typeof transaction !== 'object' ||
      !/^[a-fA-F0-9]{64}$/.test(String(transaction.txID || '')) ||
      !/^[a-fA-F0-9]+$/.test(String(transaction.raw_data_hex || '')) ||
      !Array.isArray(transaction.raw_data?.contract) ||
      transaction.raw_data.contract.length !== 1) {
    throw new Error('TRON_UNSIGNED_TRANSACTION_INVALID');
  }
  const contract = transaction.raw_data.contract[0];
  const value = contract?.parameter?.value;
  const expectedContract = decodeBase58(USDT_CONTRACT).toLowerCase();
  const expectedOwner = decodeBase58(fromAddress).toLowerCase();
  const expectedRecipient = decodeBase58(toAddress).slice(2).toLowerCase();
  const expectedData = encodeTransferParameter(toAddress, amountAtomic);
  if (contract.type !== 'TriggerSmartContract' ||
      String(value?.owner_address || '').replace(/^0x/i, '').toLowerCase() !== expectedOwner ||
      String(value?.contract_address || '').replace(/^0x/i, '').toLowerCase() !== expectedContract ||
      String(value?.data || '').replace(/^0x/i, '').toLowerCase() !== expectedData ||
      String(value?.call_value ?? '0') !== '0') {
    throw new Error('TRON_UNSIGNED_TRANSACTION_INTENT_MISMATCH');
  }
  return transaction;
}

/**
 * Read-only mainnet treasury check. This never signs or broadcasts.
 * Queries native TRX, genuine TRC20 USDT and available account resources.
 */
export async function getTreasuryStatus({
  treasuryAddress = process.env.TREASURY_TRON_ADDRESS,
  apiKey = process.env.TRONGRID_API_KEY,
  fetchImpl = fetch
} = {}) {
  if (!treasuryAddress || !isValidTronAddress(treasuryAddress)) {
    throw new Error('TREASURY_ADDRESS_NOT_CONFIGURED');
  }
  if (typeof apiKey !== 'string' || apiKey.trim().length < 8) {
    throw new Error('TRONGRID_API_KEY_REQUIRED');
  }
  const ownerHex = decodeBase58(treasuryAddress);
  const contractHex = decodeBase58(USDT_CONTRACT);
  const balanceParameter = ownerHex.slice(2).padStart(64, '0');
  // Keep requests sequential: a three-request burst per address can exhaust shared TronGrid quotas.
  const account = await tronPost('/wallet/getaccount', { address: ownerHex, visible: false }, apiKey, fetchImpl);
  const token = await tronPost('/wallet/triggerconstantcontract', {
    owner_address: ownerHex,
    contract_address: contractHex,
    function_selector: 'balanceOf(address)',
    parameter: balanceParameter,
    visible: false
  }, apiKey, fetchImpl);
  const resources = await tronPost('/wallet/getaccountresource', { address: ownerHex, visible: false }, apiKey, fetchImpl);
  if (!token?.result?.result || !Array.isArray(token.constant_result) || !/^[0-9a-f]+$/i.test(String(token.constant_result[0] || ''))) {
    throw new Error('TREASURY_USDT_BALANCE_UNAVAILABLE');
  }
  const trxSun = BigInt(String(account?.balance ?? '0'));
  const usdtAtomic = BigInt('0x' + token.constant_result[0]);
  const energyLimit = BigInt(String(resources?.EnergyLimit ?? '0'));
  const energyUsed = BigInt(String(resources?.EnergyUsed ?? '0'));
  const netLimit = BigInt(String(resources?.NetLimit ?? '0'));
  const netUsed = BigInt(String(resources?.NetUsed ?? '0'));
  const freeNetLimit = BigInt(String(resources?.freeNetLimit ?? '0'));
  const freeNetUsed = BigInt(String(resources?.freeNetUsed ?? '0'));
  return {
    treasuryAddress,
    network: 'TRON_MAINNET',
    usdtContract: USDT_CONTRACT,
    usdt: (Number(usdtAtomic) / 1e6).toFixed(6),
    trx: (Number(trxSun) / 1e6).toFixed(6),
    energyAvailable: (energyLimit > energyUsed ? energyLimit - energyUsed : 0n).toString(),
    bandwidthAvailable: ((netLimit > netUsed ? netLimit - netUsed : 0n) + (freeNetLimit > freeNetUsed ? freeNetLimit - freeNetUsed : 0n)).toString(),
    accountActivated: Boolean(account?.address),
    readOnly: true
  };
}

/**
 * Non-broadcasting treasury preflight. Builds and signs a 1-USDT self-transfer
 * payload to prove the configured Turnkey key controls the configured address.
 * The signed payload is discarded and is never submitted to TRON.
 */
export async function preflightTreasurySigning({
  treasuryAddress = process.env.TREASURY_TRON_ADDRESS,
  apiKey = process.env.TRONGRID_API_KEY,
  feeLimitSun = process.env.EX24_TRON_FEE_LIMIT_SUN || '100000000',
  fetchImpl = fetch
} = {}) {
  if (!process.env.TURNKEY_WALLET_ID || !treasuryAddress || !isValidTronAddress(treasuryAddress)) {
    throw new Error('TREASURY_TURNKEY_NOT_CONFIGURED');
  }
  if (typeof apiKey !== 'string' || apiKey.trim().length < 8) throw new Error('TRONGRID_API_KEY_REQUIRED');
  if (!/^\d+$/.test(String(feeLimitSun)) || BigInt(feeLimitSun) < 1000000n || BigInt(feeLimitSun) > 1000000000n) {
    throw new Error('TRON_FEE_LIMIT_INVALID');
  }
  const amountAtomic = toAtomic('1');
  const built = await tronPost('/wallet/triggersmartcontract', {
    owner_address: decodeBase58(treasuryAddress),
    contract_address: decodeBase58(USDT_CONTRACT),
    function_selector: 'transfer(address,uint256)',
    parameter: encodeTransferParameter(treasuryAddress, amountAtomic).slice(8),
    fee_limit: Number(feeLimitSun),
    call_value: 0,
    visible: false
  }, apiKey, fetchImpl);
  if (built.result?.result !== true || !built.transaction) throw new Error('TRON_PREFLIGHT_BUILD_REJECTED');
  const unsigned = assertUnsignedTransfer(normalizeTronTransaction(built.transaction), {
    fromAddress: treasuryAddress,
    toAddress: treasuryAddress,
    amountAtomic
  });
  const signed = await signTronTransaction(unsigned, treasuryAddress);
  if (signed.txId !== unsigned.txID || !/^(?:[a-f0-9]{2})+$/i.test(signed.signedTransactionHex)) {
    throw new Error('TRON_PREFLIGHT_SIGNATURE_INVALID');
  }
  return { ready: true, treasuryAddress, txid: unsigned.txID, signed: true, broadcast: false };
}

function findChainParameter(payload, key) {
  const item = Array.isArray(payload?.chainParameter)
    ? payload.chainParameter.find((entry) => entry?.key === key)
    : null;
  if (!item || !/^\d+$/.test(String(item.value ?? ''))) throw new Error('TRON_NETWORK_FEE_PARAMETERS_UNAVAILABLE');
  return BigInt(String(item.value));
}

export function estimateTronTransferFee({
  energyUsed, energyAvailable, bandwidthBytes, bandwidthAvailable,
  energyFeeSun, bandwidthFeeSun, safetySun = '1000000'
}) {
  const energy = BigInt(String(energyUsed));
  const energyFree = BigInt(String(energyAvailable));
  const bandwidth = BigInt(String(bandwidthBytes));
  const bandwidthFree = BigInt(String(bandwidthAvailable));
  const energyPrice = BigInt(String(energyFeeSun));
  const bandwidthPrice = BigInt(String(bandwidthFeeSun));
  const safety = BigInt(String(safetySun));
  if (energy <= 0n || energyPrice <= 0n || bandwidthPrice <= 0n || safety < 0n) throw new Error('TRON_RESOURCE_ESTIMATE_INVALID');
  const energyDeficit = energy > energyFree ? energy - energyFree : 0n;
  const bandwidthDeficit = bandwidth > bandwidthFree ? bandwidth - bandwidthFree : 0n;
  const energyCostSun = energyDeficit * energyPrice;
  const bandwidthCostSun = bandwidthDeficit * bandwidthPrice;
  return {
    energyDeficit: energyDeficit.toString(),
    bandwidthDeficit: bandwidthDeficit.toString(),
    energyCostSun: energyCostSun.toString(),
    bandwidthCostSun: bandwidthCostSun.toString(),
    safetySun: safety.toString(),
    requiredTrxSun: (energyCostSun + bandwidthCostSun + safety).toString()
  };
}

/**
 * Read-only estimate for one representative 1-USDT TRC20 transfer from treasury.
 * Builds an unsigned simulation only; never signs, buys resources, or broadcasts.
 */
export async function estimateTreasuryTransferCosts({
  treasuryAddress = process.env.TREASURY_TRON_ADDRESS,
  apiKey = process.env.TRONGRID_API_KEY,
  fetchImpl = fetch
} = {}) {
  const status = await getTreasuryStatus({ treasuryAddress, apiKey, fetchImpl });
  const params = await tronPost('/wallet/getchainparameters', {}, apiKey, fetchImpl);
  const energyFeeSun = findChainParameter(params, 'getEnergyFee');
  const bandwidthFeeSun = findChainParameter(params, 'getTransactionFee');
  const amountAtomic = toAtomic('1');
  const simulation = await tronPost('/wallet/triggerconstantcontract', {
    owner_address: decodeBase58(treasuryAddress),
    contract_address: decodeBase58(USDT_CONTRACT),
    function_selector: 'transfer(address,uint256)',
    parameter: encodeTransferParameter(treasuryAddress, amountAtomic).slice(8),
    call_value: 0,
    visible: false
  }, apiKey, fetchImpl);
  if (simulation.result?.result !== true) {
    const code = String(simulation.result?.code || 'SIMULATION_FAILED');
    throw new Error('TRON_TRANSFER_SIMULATION_' + code);
  }
  const energyUsed = simulation.energy_used;
  if (!/^\d+$/.test(String(energyUsed ?? '')) || Number(energyUsed) <= 0) throw new Error('TRON_ENERGY_ESTIMATE_UNAVAILABLE');
  const bandwidthBytes = 300;
  const quote = estimateTronTransferFee({
    energyUsed, energyAvailable: status.energyAvailable,
    bandwidthBytes, bandwidthAvailable: status.bandwidthAvailable,
    energyFeeSun, bandwidthFeeSun,
    safetySun: process.env.EX24_TRON_FEE_SAFETY_SUN || '1000000'
  });
  return {
    ...status, sampleAmountUsdt: '1.000000', energyUsed: String(energyUsed), bandwidthBytes,
    energyFeeSun: energyFeeSun.toString(), bandwidthFeeSun: bandwidthFeeSun.toString(), ...quote,
    requiredTrx: (Number(quote.requiredTrxSun) / 1e6).toFixed(6),
    energyBurnTrx: (Number(quote.energyCostSun) / 1e6).toFixed(6),
    bandwidthBurnTrx: (Number(quote.bandwidthCostSun) / 1e6).toFixed(6)
  };
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function findWithdrawalFundingSource(pool, {
  amountAtomic, toAddress, apiKey, feeLimitSun, fetchImpl
}) {
  const treasuryAddress = process.env.TREASURY_TRON_ADDRESS;
  if (!treasuryAddress || !isValidTronAddress(treasuryAddress)) throw new Error('TREASURY_ADDRESS_NOT_CONFIGURED');
  // Customer deposit addresses are never eligible as withdrawal funding sources.
  // Until an explicit treasury-owned consolidation flow exists, withdrawals may
  // only be funded from the configured platform treasury address.
  const candidates = [treasuryAddress].filter(
    (address) => typeof address === 'string' && isValidTronAddress(address)
  );
  if (!candidates.length) throw new Error('WITHDRAWAL_SOURCE_NOT_CONFIGURED');

  const statuses = await mapWithConcurrency(candidates, 5, async (address) => {
    try { return await getTreasuryStatus({ treasuryAddress: address, apiKey, fetchImpl }); }
    catch (error) { return { treasuryAddress: address, error: String(error?.message || 'SOURCE_STATUS_UNAVAILABLE') }; }
  });
  const funded = statuses
    .filter((status) => !status.error && BigInt(toAtomic(status.usdt)) >= BigInt(amountAtomic))
    .sort((a, b) => BigInt(toAtomic(b.usdt)) > BigInt(toAtomic(a.usdt)) ? 1 : -1);
  if (!funded.length) throw new Error('WITHDRAWAL_SOURCE_USDT_INSUFFICIENT');

  const chainParameters = await tronPost('/wallet/getchainparameters', {}, apiKey, fetchImpl);
  const energyFeeSun = findChainParameter(chainParameters, 'getEnergyFee');
  const bandwidthFeeSun = findChainParameter(chainParameters, 'getTransactionFee');
  const safetySun = process.env.EX24_TRON_FEE_SAFETY_SUN || '1000000';
  if (!/^\d+$/.test(String(safetySun))) throw new Error('TRON_FEE_SAFETY_INVALID');

  let lastError = 'WITHDRAWAL_SOURCE_NETWORK_FEE_UNAVAILABLE';
  for (const status of funded) {
    const sourceAddress = status.treasuryAddress;
    try {
      const built = await tronPost('/wallet/triggersmartcontract', {
        owner_address: decodeBase58(sourceAddress),
        contract_address: decodeBase58(USDT_CONTRACT),
        function_selector: 'transfer(address,uint256)',
        parameter: encodeTransferParameter(toAddress, amountAtomic).slice(8),
        fee_limit: Number(feeLimitSun), call_value: 0, visible: false
      }, apiKey, fetchImpl);
      if (built.result?.result !== true || !built.transaction) { lastError = 'TRON_TRANSACTION_BUILD_REJECTED'; continue; }
      const unsigned = assertUnsignedTransfer(normalizeTronTransaction(built.transaction), {
        fromAddress: sourceAddress, toAddress, amountAtomic
      });
      const energyUsed = built.energy_used ?? built.energy_required;
      if (!/^\d+$/.test(String(energyUsed ?? ''))) { lastError = 'TRON_ENERGY_ESTIMATE_UNAVAILABLE'; continue; }
      const quote = estimateTronTransferFee({
        energyUsed, energyAvailable: status.energyAvailable,
        bandwidthBytes: String(Math.ceil(unsigned.raw_data_hex.length / 2) + 100),
        bandwidthAvailable: status.bandwidthAvailable,
        energyFeeSun, bandwidthFeeSun, safetySun
      });
      if (BigInt(quote.energyCostSun) > BigInt(feeLimitSun)) { lastError = 'TRON_FEE_LIMIT_TOO_LOW'; continue; }

      // Optional, explicitly gated TronSave purchase. Energy is delegated to the
      // platform treasury (never a customer deposit address). The order must be
      // fully fulfilled before rebuilding and signing the USDT transfer.
      if (BigInt(quote.energyDeficit) > 0n && process.env.EX24_TRONSAVE_ENERGY_ENABLED === 'true') {
        const requestedEnergy = (BigInt(quote.energyDeficit) * 102n + 99n) / 100n;
        if (requestedEnergy > 2000000n) { lastError = 'TRONSAVE_RESOURCE_AMOUNT_ABOVE_LIMIT'; continue; }
        await ensureTronSaveEnergy({
          receiver: sourceAddress,
          resourceAmount: Number(requestedEnergy),
          durationSec: Number(process.env.EX24_TRONSAVE_DURATION_SEC || '900')
        });

        const refreshed = await getTreasuryStatus({ treasuryAddress: sourceAddress, apiKey, fetchImpl });
        if (BigInt(refreshed.energyAvailable) < BigInt(energyUsed)) {
          lastError = 'TRONSAVE_ENERGY_NOT_VISIBLE_ON_TREASURY';
          continue;
        }
        const rebuilt = await tronPost('/wallet/triggersmartcontract', {
          owner_address: decodeBase58(sourceAddress),
          contract_address: decodeBase58(USDT_CONTRACT),
          function_selector: 'transfer(address,uint256)',
          parameter: encodeTransferParameter(toAddress, amountAtomic).slice(8),
          fee_limit: Number(feeLimitSun), call_value: 0, visible: false
        }, apiKey, fetchImpl);
        if (rebuilt.result?.result !== true || !rebuilt.transaction) { lastError = 'TRON_TRANSACTION_REBUILD_REJECTED'; continue; }
        const rebuiltUnsigned = assertUnsignedTransfer(normalizeTronTransaction(rebuilt.transaction), {
          fromAddress: sourceAddress, toAddress, amountAtomic
        });
        const rebuiltEnergy = rebuilt.energy_used ?? rebuilt.energy_required;
        if (!/^\d+$/.test(String(rebuiltEnergy ?? ''))) { lastError = 'TRON_ENERGY_ESTIMATE_UNAVAILABLE'; continue; }
        const rebuiltQuote = estimateTronTransferFee({
          energyUsed: rebuiltEnergy, energyAvailable: refreshed.energyAvailable,
          bandwidthBytes: String(Math.ceil(rebuiltUnsigned.raw_data_hex.length / 2) + 100),
          bandwidthAvailable: refreshed.bandwidthAvailable,
          energyFeeSun, bandwidthFeeSun, safetySun
        });
        if (BigInt(rebuiltQuote.energyDeficit) > 0n) { lastError = 'TRONSAVE_ENERGY_NOT_SUFFICIENT'; continue; }
        if (BigInt(toAtomic(refreshed.trx)) < BigInt(rebuiltQuote.requiredTrxSun)) {
          lastError = 'WITHDRAWAL_SOURCE_BANDWIDTH_TRX_INSUFFICIENT'; continue;
        }
        return { sourceAddress, unsigned: rebuiltUnsigned, quote: rebuiltQuote, sourceBalance: refreshed.usdt, sourceTrx: refreshed.trx, energyOrder: 'fulfilled' };
      }

      if (BigInt(toAtomic(status.trx)) < BigInt(quote.requiredTrxSun)) { lastError = 'WITHDRAWAL_SOURCE_NETWORK_FEE_UNAVAILABLE'; continue; }
      return { sourceAddress, unsigned, quote, sourceBalance: status.usdt, sourceTrx: status.trx };
    } catch (error) { lastError = String(error?.message || 'WITHDRAWAL_SOURCE_NOT_READY'); }
  }
  throw new Error(lastError);
}

/**
 * One-shot, owner-approved treasury withdrawal. A broadcast claim is persisted
 * after signing but before broadcast; uncertain outcomes are never retried automatically.
 */
export async function broadcastApprovedTreasuryWithdrawal(pool, {
  withdrawalId, actorId,
  treasuryAddress = process.env.TREASURY_TRON_ADDRESS,
  apiKey = process.env.TRONGRID_API_KEY,
  feeLimitSun = process.env.EX24_TRON_FEE_LIMIT_SUN || '100000000',
  fetchImpl = fetch
}) {
  if (process.env.EX24_TREASURY_BROADCAST_ENABLED !== 'true') throw new Error('TREASURY_BROADCAST_DISABLED');
  if (!process.env.TURNKEY_WALLET_ID || !treasuryAddress || !isValidTronAddress(treasuryAddress)) throw new Error('TREASURY_TURNKEY_NOT_CONFIGURED');
  if (typeof apiKey !== 'string' || apiKey.trim().length < 8) throw new Error('TRONGRID_API_KEY_REQUIRED');
  if (!/^\d+$/.test(String(feeLimitSun)) || BigInt(feeLimitSun) < 1000000n || BigInt(feeLimitSun) > 1000000000n) throw new Error('TRON_FEE_LIMIT_INVALID');

  const lockClient = await pool.connect();
  let locked = false;
  let claimed = false;
  try {
    const lock = await lockClient.query('SELECT pg_try_advisory_lock($1) AS locked', [824202616]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) throw new Error('WITHDRAWAL_BROADCAST_LOCKED');

    const snapshot = await pool.query(
      'SELECT id,network,asset,address,amount::text,service_fee::text,status FROM ex24_withdrawal_requests WHERE id=$1',
      [withdrawalId]
    );
    if (!snapshot.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
    const request = snapshot.rows[0];
    if (request.network !== 'TRON' || request.asset !== 'USDT' || request.status !== 'approved') throw new Error('WITHDRAWAL_BROADCAST_NOT_ALLOWED');
    const amountAtomic = assertWithdrawalAmountLimit(toAtomic(request.amount));
    const funding = await findWithdrawalFundingSource(pool, {
      amountAtomic, toAddress: request.address, apiKey, feeLimitSun, fetchImpl
    });
    const { sourceAddress, unsigned } = funding;
    const signed = await signTronTransaction(unsigned, sourceAddress);
    if (signed.txId !== unsigned.txID || !/^(?:[a-f0-9]{2})+$/i.test(signed.signedTransactionHex)) throw new Error('TRON_WITHDRAWAL_SIGNATURE_INVALID');

    const claim = await beginWithdrawalBroadcast(pool, {
      withdrawalId, txid: unsigned.txID, expectedAddress: request.address,
      expectedAmount: request.amount, sourceAddress, actorId
    });
    claimed = true;
    const broadcast = await tronPost('/wallet/broadcasthex', { transaction: signed.signedTransactionHex }, apiKey, fetchImpl);
    if (broadcast.result !== true || String(broadcast.txid || '').toLowerCase() !== String(unsigned.txID).toLowerCase()) {
      throw new Error('TRON_BROADCAST_OUTCOME_UNCERTAIN');
    }
    const recorded = await recordWithdrawalBroadcast(pool, {
      withdrawalId, txid: unsigned.txID, actorId: actorId || 'treasury-broadcaster'
    });
    return { ...recorded, claim, broadcastAccepted: true, txid: unsigned.txID, sourceAddress, feeQuote: funding.quote };
  } catch (error) {
    const code = String(error?.message || '');
    if (claimed || code === 'TRON_BROADCAST_OUTCOME_UNCERTAIN' ||
        code.startsWith('TRONGRID_HTTP_') || code === 'AbortError' ||
        code === 'TimeoutError' || code === 'TRON_BROADCAST_RESPONSE_INVALID') {
      throw new Error('WITHDRAWAL_BROADCAST_RECONCILIATION_REQUIRED');
    }
    throw error;
  } finally {
    if (locked) {
      try { await lockClient.query('SELECT pg_advisory_unlock($1)', [824202616]); } catch {}
    }
    lockClient.release();
  }
}

export const treasuryTransferInternals = Object.freeze({
  decodeBase58,
  encodeTransferParameter,
  toAtomic,
  assertWithdrawalAmountLimit,
  assertUnsignedTransfer,
  estimateTronTransferFee
});
