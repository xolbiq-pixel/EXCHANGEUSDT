import test from 'node:test'
import assert from 'node:assert/strict'
import { assertLedgerEscrowMatchesOrder, escrowAmountPositive, escrowCoversOrder, ledgerEscrowMatchesOrder } from '../p2p-escrow-policy.js'

const valid = { escrow_provider: 'ledger_v1', amount: '125.340001', escrow_amount: '125.340001' }

test('accepts only exact positive six-decimal Ledger escrow matches', () => {
  assert.equal(ledgerEscrowMatchesOrder(valid), true)
  assert.equal(escrowAmountPositive(valid), true)
  assert.equal(escrowCoversOrder(valid), true)
  assert.equal(assertLedgerEscrowMatchesOrder(valid), '125.340001')
})

test('rejects Ledger escrow underfunding, overfunding, zero and precision mismatch', () => {
  for (const change of [
    { escrow_amount: '125.340000' },
    { escrow_amount: '125.340002' },
    { escrow_amount: '0' },
    { escrow_amount: '125.3400011' },
    { amount: '0' },
    { amount: '125.340002' },
  ]) {
    const order = { ...valid, ...change }
    assert.equal(ledgerEscrowMatchesOrder(order), false)
    assert.equal(escrowCoversOrder(order), false)
    assert.throws(() => assertLedgerEscrowMatchesOrder(order), /LEDGER_ESCROW_AMOUNT_MISMATCH/)
  }
})

test('does not apply Ledger equality semantics to legacy test escrow', () => {
  const legacy = { escrow_provider: 'legacy_test', amount: '10', escrow_amount: '11' }
  assert.equal(ledgerEscrowMatchesOrder(legacy), false)
  assert.equal(escrowAmountPositive(legacy), true)
  assert.equal(escrowCoversOrder(legacy), true)
})
