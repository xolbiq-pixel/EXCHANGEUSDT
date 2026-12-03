import { createZenvexTronWallet } from '../turnkey-tron.js';

try {
  const result = await createZenvexTronWallet();
  console.log('Turnkey wallet created successfully.');
  console.log(JSON.stringify(result, null, 2));
  console.log('Set TURNKEY_WALLET_ID in Render to the walletId above.');
} catch (error) {
  console.error('Turnkey wallet bootstrap failed:', error.message);
  process.exitCode = 1;
}
