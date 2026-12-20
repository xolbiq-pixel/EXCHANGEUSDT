import { createHash } from 'node:crypto';
import { Turnkey } from '@turnkey/sdk-server';

const REQUIRED_ENV = [
  'TURNKEY_API_PUBLIC_KEY',
  'TURNKEY_API_PRIVATE_KEY',
  'TURNKEY_ORGANIZATION_ID',
];

let client;

function getTurnkeyClient() {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
  if (missing.length) {
    const error = new Error('TURNKEY_NOT_CONFIGURED');
    error.missing = missing;
    throw error;
  }

  if (!client) {
    client = new Turnkey({
      apiBaseUrl: process.env.TURNKEY_API_BASE_URL || 'https://api.turnkey.com',
      apiPublicKey: process.env.TURNKEY_API_PUBLIC_KEY,
      apiPrivateKey: process.env.TURNKEY_API_PRIVATE_KEY,
      defaultOrganizationId: process.env.TURNKEY_ORGANIZATION_ID,
    });
  }
  return client;
}

function unwrapActivity(response, resultKey) {
  const candidates = [
    response?.activity?.result?.activity?.result?.[resultKey],
    response?.activity?.result?.[resultKey],
    response?.result?.[resultKey],
  ];
  return candidates.find(Boolean);
}

/**
 * Derive a persistent TRON-mainnet address from the shared ZENVEX HD wallet.
 * The caller must allocate a unique, monotonically increasing index in Postgres
 * under a transaction/advisory lock before calling this function.
 */
export async function createZenvexTronWallet() {
  const response = await getTurnkeyClient().apiClient().createWallet({
    walletName: 'ZENVEX TRON Mainnet',
    accounts: [{
      curve: 'CURVE_SECP256K1',
      pathFormat: 'PATH_FORMAT_BIP32',
      path: "m/44'/195'/0'/0/0",
      addressFormat: 'ADDRESS_FORMAT_TRON',
      name: 'ZENVEX treasury / reserved account',
    }],
    mnemonicLength: 24,
  });
  const result = unwrapActivity(response, 'createWalletResult');
  const walletId = result?.walletId;
  const address = result?.addresses?.[0];
  if (typeof walletId !== 'string' || typeof address !== 'string' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
    throw new Error('TURNKEY_WALLET_CREATE_RESULT_INVALID');
  }
  return { walletId, treasuryAddress: address };
}

export async function createTronDepositAccount(index, uid) {
  if (!process.env.TURNKEY_WALLET_ID) throw new Error('TURNKEY_WALLET_ID_NOT_CONFIGURED');
  if (!Number.isSafeInteger(index) || index < 0 || index >= 0x7fffffff) {
    throw new Error('INVALID_TRON_DERIVATION_INDEX');
  }

  const response = await getTurnkeyClient().apiClient().createWalletAccounts({
    walletId: process.env.TURNKEY_WALLET_ID,
    accounts: [{
      curve: 'CURVE_SECP256K1',
      pathFormat: 'PATH_FORMAT_BIP32',
      path: `m/44'/195'/0'/0/${index}`,
      addressFormat: 'ADDRESS_FORMAT_TRON',
      name: `ZENVEX UID ${String(uid)}`,
    }],
    persist: true,
  });

  const result = unwrapActivity(response, 'createWalletAccountsResult');
  const address = result?.addresses?.[0];
  if (typeof address !== 'string' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
    throw new Error('TURNKEY_DID_NOT_RETURN_VALID_TRON_ADDRESS');
  }
  return { address, derivationIndex: index };
}

/**
 * Sign an already-constructed TRON transaction with Turnkey.
 * TRON txID is SHA-256(raw_data_hex); Turnkey receives that digest unchanged.
 * This is raw-payload signing (not Turnkey's chain-aware sign-transaction API).
 */
export async function signTronTransaction(unsignedTransaction, signWith) {
  if (!unsignedTransaction || typeof unsignedTransaction !== 'object') {
    throw new Error('INVALID_TRON_TRANSACTION');
  }
  const rawDataHex = String(unsignedTransaction.raw_data_hex || '').replace(/^0x/i, '').toLowerCase();
  if (!/^(?:[0-9a-f]{2})+$/.test(rawDataHex)) {
    throw new Error('TRON_RAW_DATA_HEX_INVALID');
  }

  // TRON txID is the SHA-256 digest of raw_data_hex. Derive it locally
  // instead of trusting an optional or differently-cased provider txID.
  const calculatedTxId = createHash('sha256').update(Buffer.from(rawDataHex, 'hex')).digest('hex');
  const suppliedTxId = String(unsignedTransaction.txID || '').replace(/^0x/i, '').toLowerCase();
  if (suppliedTxId && !/^[0-9a-f]{64}$/.test(suppliedTxId)) {
    throw new Error('TRON_PROVIDER_TXID_FORMAT_INVALID');
  }
  if (suppliedTxId && suppliedTxId !== calculatedTxId) {
    throw new Error('TRON_TRANSACTION_HASH_MISMATCH');
  }
  const txId = calculatedTxId;

  const response = await getTurnkeyClient().apiClient().signRawPayload({
    signWith,
    payload: txId,
    encoding: 'PAYLOAD_ENCODING_HEXADECIMAL',
    hashFunction: 'HASH_FUNCTION_NO_OP',
  });

  const result = unwrapActivity(response, 'signRawPayloadResult');
  if (!result?.r || !result?.s || result?.v === undefined) {
    throw new Error('TURNKEY_SIGNING_RESULT_MISSING');
  }

  const r = String(result.r).replace(/^0x/i, '').toLowerCase().padStart(64, '0');
  const s = String(result.s).replace(/^0x/i, '').toLowerCase().padStart(64, '0');
  const rawV = String(result.v).replace(/^0x/i, '');
  let recovery = /^\d+$/.test(rawV) ? Number(rawV) : Number.parseInt(rawV, 16);
  if (recovery === 27 || recovery === 28) recovery -= 27;
  if (!/^[0-9a-f]{64}$/.test(r) || !/^[0-9a-f]{64}$/.test(s) || (recovery !== 0 && recovery !== 1)) {
    throw new Error('TURNKEY_SIGNATURE_FORMAT_UNSUPPORTED');
  }

  const signature = r + s + (recovery + 27).toString(16).padStart(2, '0');
  return {
    ...unsignedTransaction,
    signature: [...(Array.isArray(unsignedTransaction.signature) ? unsignedTransaction.signature : []), signature],
  };
}
