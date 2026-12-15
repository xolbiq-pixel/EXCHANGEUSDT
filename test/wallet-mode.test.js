import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveWalletMode } from '../wallet-mode.js'

test('wallet operations fail closed when neither test mode nor ledger is enabled', () => {
  assert.deepEqual(resolveWalletMode({}), {
    testMode: false,
    ledgerMode: false,
    operationsEnabled: false,
    legacyWalletEnabled: false,
    mainnetDepositsEnabled: false,
  })
})

test('test mode permits only the simulator and never mainnet deposits', () => {
  assert.deepEqual(resolveWalletMode({ EX24_TEST_MODE: 'true' }), {
    testMode: true,
    ledgerMode: false,
    operationsEnabled: true,
    legacyWalletEnabled: true,
    mainnetDepositsEnabled: false,
  })
})

test('ledger mode enables real wallet operations only outside test mode', () => {
  assert.deepEqual(resolveWalletMode({
    EX24_LEDGER_WALLET_ENABLED: 'true',
    EX24_P2P_LEDGER_ENABLED: 'true',
  }), {
    testMode: false,
    ledgerMode: true,
    operationsEnabled: true,
    legacyWalletEnabled: false,
    mainnetDepositsEnabled: true,
  })
})

test('test mode takes precedence over ledger flags for mainnet deposits', () => {
  assert.equal(resolveWalletMode({
    EX24_TEST_MODE: 'true',
    EX24_LEDGER_WALLET_ENABLED: 'true',
    EX24_P2P_LEDGER_ENABLED: 'true',
  }).mainnetDepositsEnabled, false)
  assert.equal(resolveWalletMode({
    EX24_TEST_MODE: 'true',
    EX24_LEDGER_WALLET_ENABLED: 'true',
    EX24_P2P_LEDGER_ENABLED: 'true',
  }).ledgerMode, false)
  assert.equal(resolveWalletMode({
    EX24_TEST_MODE: 'true',
    EX24_LEDGER_WALLET_ENABLED: 'true',
    EX24_P2P_LEDGER_ENABLED: 'true',
  }).legacyWalletEnabled, true)
})
