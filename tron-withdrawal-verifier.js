const USDT_TRC20_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';

function safePositiveInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * Validates read-only evidence collected from a trusted TRON provider.
 * This module performs no network calls, signing, broadcasting, or ledger writes.
 */
export function verifyTronWithdrawalEvidence({
  expectedTxid,
  expectedAddress,
  expectedAmountAtomic,
  transactionInfo,
  transferEvents,
  currentBlockNumber,
  requiredConfirmations = 20
}) {
  const txid = typeof expectedTxid === 'string' ? expectedTxid.toLowerCase() : '';
  if (!/^[a-f0-9]{64}$/.test(txid) ||
      typeof expectedAddress !== 'string' || !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(expectedAddress) ||
      !/^\d+$/.test(String(expectedAmountAtomic)) || BigInt(expectedAmountAtomic) <= 0n ||
      !Number.isSafeInteger(requiredConfirmations) || requiredConfirmations < 1) {
    return { verified: false, code: 'WITHDRAWAL_EXPECTED_DATA_INVALID' };
  }

  if (!transactionInfo || typeof transactionInfo !== 'object') {
    return { verified: false, code: 'TRON_TRANSACTION_NOT_FOUND' };
  }
  const observedTxid = String(transactionInfo.id || transactionInfo.txID || '').toLowerCase();
  if (observedTxid !== txid) {
    return { verified: false, code: 'TRON_TRANSACTION_ID_MISMATCH' };
  }

  const blockNumber = safePositiveInteger(transactionInfo.blockNumber);
  const head = safePositiveInteger(currentBlockNumber);
  if (!blockNumber || !head || head < blockNumber) {
    return { verified: false, code: 'TRON_BLOCK_DATA_INVALID' };
  }
  const confirmations = head - blockNumber + 1;
  const receiptResult = transactionInfo.receipt?.result;

  if (receiptResult && receiptResult !== 'SUCCESS') {
    if (confirmations < requiredConfirmations) {
      return {
        verified: false,
        code: 'TRON_FAILURE_CONFIRMATIONS_PENDING',
        confirmations,
        requiredConfirmations,
        txid
      };
    }
    return {
      verified: false,
      code: 'TRON_TRANSACTION_FAILED',
      terminalFailure: true,
      confirmations,
      requiredConfirmations,
      txid,
      blockNumber
    };
  }
  if (receiptResult !== 'SUCCESS') {
    return { verified: false, code: 'TRON_TRANSACTION_NOT_FINAL', confirmations };
  }

  const events = Array.isArray(transferEvents) ? transferEvents : [];
  const matches = events.filter(event =>
    event &&
    event.event_name === 'Transfer' &&
    event.contract_address === USDT_TRC20_CONTRACT &&
    event._unconfirmed !== true &&
    String(event.transaction_id || event.transactionId || '').toLowerCase() === txid &&
    event.result &&
    String(event.result.to || '') === expectedAddress &&
    /^\d+$/.test(String(event.result.value || '')) &&
    BigInt(String(event.result.value)) === BigInt(expectedAmountAtomic) &&
    Number.isSafeInteger(Number(event.event_index)) &&
    Number(event.event_index) >= 0
  );

  if (matches.length !== 1) {
    return {
      verified: false,
      code: matches.length ? 'TRON_TRANSFER_EVENT_AMBIGUOUS' : 'TRON_TRANSFER_EVENT_NOT_MATCHED'
    };
  }

  if (confirmations < requiredConfirmations) {
    return {
      verified: false,
      code: 'TRON_CONFIRMATIONS_PENDING',
      confirmations,
      requiredConfirmations,
      txid,
      eventIndex: Number(matches[0].event_index)
    };
  }

  return {
    verified: true,
    code: 'TRON_WITHDRAWAL_CONFIRMED',
    txid,
    blockNumber,
    confirmations,
    requiredConfirmations,
    eventIndex: Number(matches[0].event_index),
    contractAddress: USDT_TRC20_CONTRACT,
    destination: expectedAddress,
    amountAtomic: String(expectedAmountAtomic)
  };
}
