import { Turnkey } from '@turnkey/sdk-server';

const required = [
  'TURNKEY_API_PUBLIC_KEY',
  'TURNKEY_API_PRIVATE_KEY',
  'TURNKEY_ORGANIZATION_ID',
];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`Missing required GitHub Actions secrets: ${missing.join(', ')}`);
  process.exit(1);
}

const organizationId = process.env.TURNKEY_ORGANIZATION_ID;
const turnkey = new Turnkey({
  apiBaseUrl: process.env.TURNKEY_API_BASE_URL || 'https://api.turnkey.com',
  apiPublicKey: process.env.TURNKEY_API_PUBLIC_KEY,
  apiPrivateKey: process.env.TURNKEY_API_PRIVATE_KEY,
  defaultOrganizationId: organizationId,
});
const client = turnkey.apiClient();

// Mandatory duplicate guard: never create if ANY wallet already exists.
const inventory = await client.getWallets({ organizationId });
const wallets = Array.isArray(inventory?.wallets) ? inventory.wallets : [];
if (wallets.length > 0) {
  console.error(`STOP: Turnkey organization already contains ${wallets.length} wallet(s). No wallet was created.`);
  for (const wallet of wallets) {
    console.error(`Existing wallet: ${wallet.walletName || '(unnamed)'} | ${wallet.walletId}`);
  }
  process.exit(2);
}

const response = await client.createWallet({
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

const activity = response?.activity;
if (activity?.status && activity.status !== 'ACTIVITY_STATUS_COMPLETED') {
  throw new Error(`Turnkey activity did not complete: ${activity.status}`);
}
const result = activity?.result?.activity?.result?.createWalletResult
  || activity?.result?.createWalletResult
  || response?.result?.createWalletResult
  || response;
const walletId = result?.walletId;
const address = result?.addresses?.[0];
if (typeof walletId !== 'string' || typeof address !== 'string'
  || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) {
  throw new Error('Turnkey returned an invalid wallet ID or TRON address. Check the Turnkey dashboard before retrying.');
}

console.log('ZENVEX wallet created successfully.');
console.log(`TURNKEY_WALLET_ID=${walletId}`);
console.log(`TREASURY_TRON_ADDRESS=${address}`);
console.log('Save TURNKEY_WALLET_ID as a Render backend environment variable. Do not run this workflow again.');
