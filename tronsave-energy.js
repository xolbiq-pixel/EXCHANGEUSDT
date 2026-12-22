const API_BASE = 'https://api.tronsave.io';
const DEFAULT_DURATION_SEC = 900;
const DEFAULT_UNIT_PRICE = 'MEDIUM';
const DEFAULT_MAX_PRICE_SUN = 99;
const MAX_WAIT_MS = 90000;
const POLL_INTERVAL_MS = 3000;

function assertAddress(value) {
  if (typeof value !== 'string' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)) {
    throw new Error('TRONSAVE_RECEIVER_INVALID');
  }
}

async function request(path, { apiKey, method = 'GET', body, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(API_BASE + path, {
    method,
    headers: {
      accept: 'application/json',
      ...(apiKey ? { apikey: apiKey } : {}),
      ...(body ? { 'content-type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(12000)
  });
  let payload;
  try { payload = await response.json(); } catch { throw new Error('TRONSAVE_RESPONSE_INVALID'); }
  if (!response.ok || !payload || payload.error === true || !payload.data) {
    const message = String(payload?.message || 'TRONSAVE_REQUEST_FAILED').slice(0, 120);
    throw new Error('TRONSAVE_' + message.replace(/[^A-Z0-9_:-]/gi, '_'));
  }
  return payload.data;
}

export async function estimateTronSaveEnergy({
  receiver,
  resourceAmount = 130285,
  durationSec = DEFAULT_DURATION_SEC,
  unitPrice = DEFAULT_UNIT_PRICE,
  fetchImpl = fetch
} = {}) {
  assertAddress(receiver);
  const amount = Number(resourceAmount);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 2_000_000) throw new Error('TRONSAVE_RESOURCE_AMOUNT_INVALID');
  if (!Number.isSafeInteger(durationSec) || durationSec < 900 || durationSec > 2592000) throw new Error('TRONSAVE_DURATION_INVALID');
  const data = await request('/v2/estimate-buy-resource', {
    method: 'POST',
    body: { receiver, resourceType: 'ENERGY', resourceAmount: amount, durationSec, unitPrice },
    fetchImpl
  });
  const estimateSun = BigInt(String(data.estimateTrx ?? '0'));
  const availableResource = Number(data.availableResource ?? 0);
  const quotedUnitPriceSun = Number(data.unitPrice);
  if (estimateSun <= 0n || !Number.isFinite(quotedUnitPriceSun) || quotedUnitPriceSun <= 0) {
    throw new Error('TRONSAVE_QUOTE_RESPONSE_INVALID');
  }
  return {
    receiver, resourceAmount: amount, durationSec,
    unitPriceSun: quotedUnitPriceSun,
    estimateTrx: (Number(estimateSun) / 1e6).toFixed(6),
    availableResource,
    sufficientLiquidity: availableResource >= amount
  };
}

export async function getTronSaveAccountInfo({
  apiKey = process.env.TRONSAVE_API_KEY,
  fetchImpl = fetch
} = {}) {
  if (typeof apiKey !== 'string' || apiKey.trim().length < 12) throw new Error('TRONSAVE_API_KEY_REQUIRED');
  const data = await request('/v2/user-info', { apiKey, fetchImpl });
  const balanceSun = BigInt(String(data.balance ?? '0'));
  return {
    balanceTrx: (Number(balanceSun) / 1e6).toFixed(6),
    depositAddress: typeof data.depositAddress === 'string' ? data.depositAddress : null
  };
}

/**
 * Buy energy only when explicitly enabled. Quotes first, applies a hard
 * maximum unit price, then waits for full delegation to the exact receiver.
 * No fallback to a partial order is allowed.
 */
export async function ensureTronSaveEnergy({
  receiver,
  resourceAmount,
  durationSec = DEFAULT_DURATION_SEC,
  maxPriceSun = Number(process.env.EX24_TRONSAVE_MAX_PRICE_SUN || DEFAULT_MAX_PRICE_SUN),
  apiKey = process.env.TRONSAVE_API_KEY,
  fetchImpl = fetch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
} = {}) {
  if (process.env.EX24_TRONSAVE_ENERGY_ENABLED !== 'true') throw new Error('TRONSAVE_ENERGY_AUTOMATION_DISABLED');
  assertAddress(receiver);
  const amount = Number(resourceAmount);
  if (!Number.isSafeInteger(amount) || amount < 1000 || amount > 2_000_000) throw new Error('TRONSAVE_RESOURCE_AMOUNT_INVALID');
  if (!Number.isSafeInteger(durationSec) || durationSec < 900 || durationSec > 2592000) throw new Error('TRONSAVE_DURATION_INVALID');
  if (!Number.isSafeInteger(maxPriceSun) || maxPriceSun < 1 || maxPriceSun > 100) throw new Error('TRONSAVE_MAX_PRICE_INVALID');
  if (typeof apiKey !== 'string' || apiKey.trim().length < 12) throw new Error('TRONSAVE_API_KEY_REQUIRED');

  const order = { receiver, resourceType: 'ENERGY', resourceAmount: amount, durationSec, unitPrice: DEFAULT_UNIT_PRICE };
  const estimate = await request('/v2/estimate-buy-resource', { method: 'POST', body: order, fetchImpl });
  const estimateSun = BigInt(String(estimate.estimateTrx ?? '0'));
  const available = Number(estimate.availableResource ?? 0);
  if (available < amount) throw new Error('TRONSAVE_MARKET_LIQUIDITY_INSUFFICIENT');
  if (estimateSun <= 0n || BigInt(String(estimate.unitPrice ?? '0')) > BigInt(maxPriceSun)) {
    throw new Error('TRONSAVE_QUOTED_PRICE_ABOVE_LIMIT');
  }
  const account = await getTronSaveAccountInfo({ apiKey, fetchImpl });
  if (BigInt(Math.round(Number(account.balanceTrx) * 1e6)) < estimateSun) {
    throw new Error('TRONSAVE_INTERNAL_BALANCE_INSUFFICIENT');
  }

  const created = await request('/v2/buy-resource', {
    apiKey, method: 'POST', fetchImpl,
    body: {
      ...order,
      options: {
        allowPartialFill: false,
        onlyCreateWhenFulfilled: true,
        preventDuplicateIncompleteOrders: true,
        maxPriceAccepted: maxPriceSun
      }
    }
  });
  const orderId = String(created.orderId || '');
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(orderId)) throw new Error('TRONSAVE_ORDER_ID_INVALID');

  const deadline = now() + MAX_WAIT_MS;
  let latest = null;
  while (now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    latest = await request('/v2/order/' + encodeURIComponent(orderId), { apiKey, fetchImpl });
    if (Number(latest.fulfilledPercent) === 100) {
      const delegates = Array.isArray(latest.delegates) ? latest.delegates : [];
      const delegated = delegates.reduce((sum, item) =>
        item?.receiver === receiver || item?.toAddress === receiver || item?.address === receiver
          ? sum + Number(item.amount || 0) : sum, 0);
      if (delegated < amount) {
        // Some API versions omit receiver in delegate rows; order detail itself
        // is bound to the requested receiver. Accept only the full fulfilled state.
        if (String(latest.receiver || '') !== receiver) throw new Error('TRONSAVE_DELEGATION_RECEIVER_UNVERIFIED');
      }
      return { orderId, receiver, resourceAmount: amount, fulfilledPercent: 100, estimateTrx: (Number(estimateSun) / 1e6).toFixed(6) };
    }
    if (Number(latest.fulfilledPercent) > 0 && Number(latest.fulfilledPercent) < 100) {
      throw new Error('TRONSAVE_PARTIAL_DELEGATION_REJECTED');
    }
  }
  throw new Error('TRONSAVE_ORDER_PENDING_RECONCILIATION');
}
