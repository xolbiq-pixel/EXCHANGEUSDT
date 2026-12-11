export function resolveWalletMode(env = process.env) {
  const testMode = env.EX24_TEST_MODE === 'true';
  const ledgerConfigured = env.EX24_LEDGER_WALLET_ENABLED === 'true'
    && env.EX24_P2P_LEDGER_ENABLED === 'true';
  // Test mode always wins: never expose the real ledger or TRON mainnet in simulator mode.
  const ledgerMode = !testMode && ledgerConfigured;

  return Object.freeze({
    testMode,
    ledgerMode,
    operationsEnabled: testMode || ledgerMode,
    legacyWalletEnabled: testMode,
    mainnetDepositsEnabled: ledgerMode,
  });
}
