export function resolveWalletMode(env = process.env) {
  const testMode = env.EX24_TEST_MODE === 'true';
  const ledgerMode = env.EX24_LEDGER_WALLET_ENABLED === 'true'
    && env.EX24_P2P_LEDGER_ENABLED === 'true';

  return Object.freeze({
    testMode,
    ledgerMode,
    operationsEnabled: testMode || ledgerMode,
    legacyWalletEnabled: testMode && !ledgerMode,
    mainnetDepositsEnabled: !testMode && ledgerMode,
  });
}
