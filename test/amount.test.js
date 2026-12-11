import test from 'node:test'
import assert from 'node:assert/strict'
import { safeNumber } from '../amount.js'

test('accepts positive integer and decimal amounts up to six places', () => {
  assert.equal(safeNumber('12'), 12)
  assert.equal(safeNumber(12.5), 12.5)
  assert.equal(safeNumber('0.000001'), 0.000001)
  assert.equal(safeNumber('00012.340000'), 12.34)
})

test('rejects invalid formats and precision above six decimals', () => {
  for (const value of ['abc', '', '1,5', '-1', '+1', '1e3', '1.0000001', '  ']) {
    assert.throws(() => safeNumber(value))
  }
})

test('rejects zero and non-finite numeric values', () => {
  for (const value of ['0', '0.000000', 0, NaN, Infinity, -Infinity]) {
    assert.throws(() => safeNumber(value))
  }
})
