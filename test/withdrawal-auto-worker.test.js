import test from 'node:test';
import assert from 'node:assert/strict';
import { isWithdrawalEligibleForAutomaticProcessing } from '../withdrawal-auto-worker.js';

test('automatic worker processes only explicitly approved or on-chain pending withdrawals', () => {
  for (const status of ['approved', 'broadcasting', 'broadcast', 'confirming']) {
    assert.equal(isWithdrawalEligibleForAutomaticProcessing(status), true, status);
  }
});

test('automatic worker never auto-approves new or reviewing requests', () => {
  for (const status of ['requested', 'reviewing', 'rejected', 'cancelled', 'completed', 'failed']) {
    assert.equal(isWithdrawalEligibleForAutomaticProcessing(status), false, status);
  }
});
