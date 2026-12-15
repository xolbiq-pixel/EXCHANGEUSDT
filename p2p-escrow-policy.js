function decimalToAtomic6(value) {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim()
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error('AMOUNT_INVALID_PRECISION')
  const [whole, fraction = ''] = raw.split('.')
  return BigInt(whole) * 1000000n + BigInt((fraction + '000000').slice(0, 6))
}

export function ledgerEscrowMatchesOrder(order) {
  if (!order || order.escrow_provider !== 'ledger_v1') return false
  try {
    const escrow = decimalToAtomic6(order.escrow_amount)
    const amount = decimalToAtomic6(order.amount)
    return escrow > 0n && amount > 0n && escrow === amount
  } catch {
    return false
  }
}

export function escrowAmountPositive(order) {
  if (order?.escrow_provider === 'ledger_v1') {
    try { return decimalToAtomic6(order.escrow_amount) > 0n } catch { return false }
  }
  return Number(order?.escrow_amount || 0) > 0
}

export function escrowCoversOrder(order) {
  if (order?.escrow_provider === 'ledger_v1') return ledgerEscrowMatchesOrder(order)
  return Number(order?.escrow_amount || 0) >= Number(order?.amount || 0)
}

export function assertLedgerEscrowMatchesOrder(order) {
  if (!ledgerEscrowMatchesOrder(order)) throw new Error('LEDGER_ESCROW_AMOUNT_MISMATCH')
  return String(order.escrow_amount)
}
