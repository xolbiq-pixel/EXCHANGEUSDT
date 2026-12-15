export function safeNumber(value) {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim()
  // Wallet, P2P and price amounts use NUMERIC(...,6). Reject excess precision.
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error('INVALID_AMOUNT_PRECISION')
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) throw new Error('INVALID_AMOUNT')
  return n
}
