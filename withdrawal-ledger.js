import { validateWithdrawalRequest, canTransitionWithdrawal, canBroadcastWithdrawal, isValidTronAddress } from './withdrawal-policy.js';
import { verifyTronWithdrawalWithProvider } from './tron-withdrawal-provider.js';

function decimalFromAtomic(value) {
  const atomic = BigInt(value);
  return (atomic / 1000000n).toString() + '.' + String(atomic % 1000000n).padStart(6, '0');
}

function sameRequest(row, validated) {
  return row.network === validated.network &&
    row.address === validated.address &&
    BigInt(row.amount_atomic) === BigInt(validated.amountAtomic) &&
    BigInt(row.fee_atomic) === BigInt(validated.networkFeeAtomic);
}

async function postLedger(client, { telegramId, reference, kind, availableDelta, heldDelta, metadata }) {
  const inserted = await client.query(
    'INSERT INTO ex24_ledger_entries (telegram_id,reference,kind,available_delta,held_delta,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(reference) DO NOTHING RETURNING id',
    [String(telegramId), reference, kind, availableDelta, heldDelta, JSON.stringify(metadata)]
  );
  if (!inserted.rowCount) {
    const existing = await client.query(
      'SELECT telegram_id,kind,available_delta=$2::numeric AS available_match,held_delta=$3::numeric AS held_match,metadata=$4::jsonb AS metadata_match FROM ex24_ledger_entries WHERE reference=$1',
      [reference, availableDelta, heldDelta, JSON.stringify(metadata)]
    );
    const row = existing.rows[0];
    if (!row || row.telegram_id !== String(telegramId) || row.kind !== kind ||
        row.available_match !== true || row.held_match !== true || row.metadata_match !== true) {
      throw new Error('LEDGER_IDEMPOTENCY_CONFLICT');
    }
    return { duplicate: true };
  }
  const account = await client.query(
    'UPDATE ex24_ledger_accounts SET available=available+$2::numeric,held=held+$3::numeric,updated_at=now() WHERE telegram_id=$1 AND available+$2::numeric>=0 AND held+$3::numeric>=0 RETURNING available::text,held::text',
    [String(telegramId), availableDelta, heldDelta]
  );
  if (!account.rowCount) throw new Error('LEDGER_INSUFFICIENT_OR_INVALID_BALANCE');
  return { duplicate: false, account: account.rows[0] };
}

/**
 * Atomically creates a withdrawal request and moves amount + service fee
 * from available to held. This function never signs or broadcasts transactions.
 */
export async function reserveWithdrawal(pool, input) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query(
      'SELECT id,network,address,amount::text,service_fee::text,status,(amount*1000000)::bigint AS amount_atomic,(service_fee*1000000)::bigint AS fee_atomic FROM ex24_withdrawal_requests WHERE telegram_id=$1 AND idempotency_key=$2 FOR UPDATE',
      [String(input.telegramId), String(input.idempotencyKey)]
    );
    if (existing.rowCount) {
      const row = existing.rows[0];
      const validated = validateWithdrawalRequest({
        network: input.network, address: input.address, amount: input.amount,
        networkFee: input.serviceFee ?? '0', availableBalance: '999999999999.999999',
        idempotencyKey: input.idempotencyKey
      }, input.limits);
      if (!sameRequest(row, validated)) throw new Error('WITHDRAWAL_IDEMPOTENCY_CONFLICT');
      await client.query('COMMIT');
      return { request: row, duplicate: true };
    }

    await client.query('INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING', [String(input.telegramId)]);
    const account = await client.query(
      'SELECT available::text,held::text FROM ex24_ledger_accounts WHERE telegram_id=$1 FOR UPDATE',
      [String(input.telegramId)]
    );
    if (!account.rowCount) throw new Error('LEDGER_ACCOUNT_NOT_FOUND');

    // Re-check the idempotency key after taking the per-account row lock.
    // Concurrent identical requests serialize here instead of racing into a
    // unique-key error after one of them has already reserved funds.
    const raced = await client.query(
      'SELECT id,network,address,amount::text,service_fee::text,status,(amount*1000000)::bigint AS amount_atomic,(service_fee*1000000)::bigint AS fee_atomic FROM ex24_withdrawal_requests WHERE telegram_id=$1 AND idempotency_key=$2 FOR UPDATE',
      [String(input.telegramId), String(input.idempotencyKey)]
    );
    if (raced.rowCount) {
      const row = raced.rows[0];
      const retryValidation = validateWithdrawalRequest({
        network: input.network, address: input.address, amount: input.amount,
        networkFee: input.serviceFee ?? '0', availableBalance: '999999999999.999999',
        idempotencyKey: input.idempotencyKey
      }, input.limits);
      if (!sameRequest(row, retryValidation)) throw new Error('WITHDRAWAL_IDEMPOTENCY_CONFLICT');
      await client.query('COMMIT');
      return { request: row, duplicate: true };
    }

    const validated = validateWithdrawalRequest({
      network: input.network, address: input.address, amount: input.amount,
      networkFee: input.serviceFee ?? '0', availableBalance: account.rows[0].available,
      idempotencyKey: input.idempotencyKey
    }, input.limits);
    const amount = decimalFromAtomic(validated.amountAtomic);
    const fee = decimalFromAtomic(validated.networkFeeAtomic);
    const total = decimalFromAtomic(validated.totalDebitAtomic);

    const created = await client.query(
      "INSERT INTO ex24_withdrawal_requests (telegram_id,network,asset,address,amount,service_fee,idempotency_key,status) VALUES($1,'TRON','USDT',$2,$3,$4,$5,'requested') RETURNING id,telegram_id,network,asset,address,amount::text,service_fee::text,total_debit::text,status,idempotency_key,requested_at",
      [String(input.telegramId), validated.address, amount, fee, validated.idempotencyKey]
    );
    const request = created.rows[0];

    await postLedger(client, {
      telegramId: input.telegramId, reference: 'withdrawal:' + request.id + ':hold',
      kind: 'withdrawal_hold', availableDelta: '-' + total, heldDelta: total,
      metadata: { withdrawal_id: String(request.id), network: 'TRON', asset: 'USDT', address: validated.address }
    });
    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_reserved',$2,$3::jsonb)",
      [String(input.telegramId), String(request.id), JSON.stringify({ amount, service_fee: fee, total_debit: total, network: 'TRON' })]
    );
    await client.query('COMMIT');
    return { request, duplicate: false };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Releases only pre-broadcast reservations. Uncertain or failed broadcasts
 * are intentionally excluded and require reconciliation before any refund.
 */
export async function releaseWithdrawal(pool, { withdrawalId, actorId, reason, targetStatus = 'cancelled' }) {
  if (!['cancelled', 'rejected'].includes(targetStatus)) throw new Error('WITHDRAWAL_RELEASE_STATUS_INVALID');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query('SELECT * FROM ex24_withdrawal_requests WHERE id=$1 FOR UPDATE', [withdrawalId]);
    if (!locked.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
    const request = locked.rows[0];
    if (!canTransitionWithdrawal(request.status, targetStatus)) throw new Error('WITHDRAWAL_RELEASE_NOT_ALLOWED');

    const total = String(request.total_debit);
    const amount = String(request.amount);
    const fee = String(request.service_fee);
    await client.query('SELECT telegram_id FROM ex24_ledger_accounts WHERE telegram_id=$1 FOR UPDATE', [request.telegram_id]);
    await postLedger(client, {
      telegramId: request.telegram_id, reference: 'withdrawal:' + request.id + ':release',
      kind: 'withdrawal_release', availableDelta: total, heldDelta: '-' + total,
      metadata: { withdrawal_id: String(request.id), reason: String(reason || targetStatus) }
    });
    const updated = await client.query(
      'UPDATE ex24_withdrawal_requests SET status=$2,updated_at=now() WHERE id=$1 AND status=$3 RETURNING id,status,updated_at',
      [request.id, targetStatus, request.status]
    );
    if (!updated.rowCount) throw new Error('WITHDRAWAL_STATUS_RACE');
    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_released',$2,$3::jsonb)",
      [String(actorId || request.telegram_id), String(request.id), JSON.stringify({ amount, service_fee: fee, total_debit: total, status: targetStatus, reason: String(reason || '') })]
    );
    await client.query('COMMIT');
    return { request: updated.rows[0], released: true };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


/**
 * Moves a customer request into the manual review queue or approves it.
 * Approval does not sign, broadcast, or release funds.
 */
export async function transitionWithdrawalForReview(pool, {
  withdrawalId, actorId, targetStatus
}) {
  if (!['reviewing', 'approved'].includes(targetStatus)) {
    throw new Error('WITHDRAWAL_REVIEW_STATUS_INVALID');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT id,telegram_id,status,amount::text,service_fee::text,total_debit::text FROM ex24_withdrawal_requests WHERE id=$1 FOR UPDATE',
      [withdrawalId]
    );
    if (!locked.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
    const request = locked.rows[0];
    const expectedFrom = targetStatus === 'reviewing' ? 'requested' : 'reviewing';
    if (request.status !== expectedFrom || !canTransitionWithdrawal(request.status, targetStatus)) {
      throw new Error('WITHDRAWAL_REVIEW_TRANSITION_NOT_ALLOWED');
    }
    const updated = await client.query(
      'UPDATE ex24_withdrawal_requests SET status=$2,reviewed_at=CASE WHEN $2=\'approved\' THEN now() ELSE reviewed_at END,updated_at=now() WHERE id=$1 AND status=$3 RETURNING id,telegram_id,status,amount::text,service_fee::text,total_debit::text,reviewed_at',
      [request.id, targetStatus, expectedFrom]
    );
    if (!updated.rowCount) throw new Error('WITHDRAWAL_REVIEW_RACE');
    await client.query(
      'INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4::jsonb)',
      [String(actorId), targetStatus === 'reviewing' ? 'withdrawal_review_started' : 'withdrawal_approved',
       String(request.id), JSON.stringify({ previous_status: expectedFrom, status: targetStatus, total_debit: request.total_debit })]
    );
    await client.query('COMMIT');
    return { request: updated.rows[0] };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Finalizes a withdrawal only after an external TRON watcher has verified
 * the transaction and required confirmations. This function never broadcasts.
 */
function amountToAtomic(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error('WITHDRAWAL_AMOUNT_INVALID');
  const [whole, fraction = ''] = raw.split('.');
  return (BigInt(whole) * 1000000n + BigInt((fraction + '000000').slice(0, 6))).toString();
}

/**
 * Records the TXID returned by an external broadcaster. It does not claim
 * that the transaction succeeded; only the solidified receipt verifier can.
 */
export async function recordWithdrawalBroadcast(pool, { withdrawalId, txid, actorId = 'withdrawal-operator' }) {
  if (typeof txid !== 'string' || !/^[a-fA-F0-9]{64}$/.test(txid)) {
    throw new Error('WITHDRAWAL_TXID_INVALID');
  }
  const normalizedTxid = txid.toLowerCase();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT * FROM ex24_withdrawal_requests WHERE id=$1 FOR UPDATE',
      [withdrawalId]
    );
    if (!locked.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
    const request = locked.rows[0];
    if (request.status === 'broadcast' && String(request.txid || '').toLowerCase() === normalizedTxid) {
      await client.query('COMMIT');
      return { request, duplicate: true };
    }
    if (request.status !== 'broadcasting' || Number(request.broadcast_attempts) !== 1 ||
        (request.txid && String(request.txid).toLowerCase() !== normalizedTxid)) {
      throw new Error('WITHDRAWAL_BROADCAST_RESULT_NOT_ALLOWED');
    }
    const updated = await client.query(
      "UPDATE ex24_withdrawal_requests SET status='broadcast',txid=$2,updated_at=now() WHERE id=$1 AND status='broadcasting' AND broadcast_attempts=1 AND (txid IS NULL OR lower(txid)=lower($2)) RETURNING id,status,txid,updated_at",
      [request.id, normalizedTxid]
    );
    if (!updated.rowCount) throw new Error('WITHDRAWAL_BROADCAST_RESULT_RACE');
    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_txid_recorded',$2,$3::jsonb)",
      [String(actorId), String(request.id), JSON.stringify({ txid: normalizedTxid, status: 'broadcast', success_not_yet_verified: true })]
    );
    await client.query('COMMIT');
    return { request: updated.rows[0], duplicate: false };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Fetches evidence from TronGrid SolidityNode and finalizes only after exact
 * receipt/event verification. No caller-supplied "verified" boolean is used.
 */
export async function reconcileWithdrawalFromTron(pool, {
  withdrawalId, apiKey, fetchImpl = fetch, requiredConfirmations = 20,
  actorId = 'tron-confirmation-worker'
}) {
  const snapshotResult = await pool.query(
    'SELECT id,telegram_id,status,network,address,amount::text,service_fee::text,total_debit::text,txid,broadcast_attempts FROM ex24_withdrawal_requests WHERE id=$1',
    [withdrawalId]
  );
  if (!snapshotResult.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
  const snapshot = snapshotResult.rows[0];
  if (snapshot.status === 'completed') return { completed: true, duplicate: true, request: snapshot };
  if (!['broadcasting', 'broadcast', 'confirming'].includes(snapshot.status) ||
      snapshot.network !== 'TRON' || !/^[a-fA-F0-9]{64}$/.test(String(snapshot.txid || '')) ||
      Number(snapshot.broadcast_attempts) !== 1) {
    throw new Error('WITHDRAWAL_NOT_READY_FOR_RECONCILIATION');
  }

  const verification = await verifyTronWithdrawalWithProvider({
    txid: snapshot.txid,
    expectedAddress: snapshot.address,
    expectedAmountAtomic: amountToAtomic(snapshot.amount),
    apiKey,
    fetchImpl,
    requiredConfirmations
  });

  if (!verification.verified && verification.terminalFailure !== true) {
    return { completed: false, pending: true, code: verification.code, confirmations: verification.confirmations ?? null };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT * FROM ex24_withdrawal_requests WHERE id=$1 FOR UPDATE',
      [withdrawalId]
    );
    if (!locked.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
    const request = locked.rows[0];
    if (request.status === 'completed' && String(request.txid).toLowerCase() === String(snapshot.txid).toLowerCase()) {
      await client.query('COMMIT');
      return { completed: true, duplicate: true, request };
    }
    if (!['broadcasting', 'broadcast', 'confirming'].includes(request.status) ||
        String(request.txid || '').toLowerCase() !== String(snapshot.txid).toLowerCase() ||
        request.address !== snapshot.address ||
        amountToAtomic(request.amount) !== amountToAtomic(snapshot.amount)) {
      throw new Error('WITHDRAWAL_RECONCILIATION_SNAPSHOT_CONFLICT');
    }

    if (verification.terminalFailure === true) {
      // A solidified TRON receipt with a terminal FAILED result proves the
      // token transfer did not execute. Release the customer's reservation
      // exactly once in the same DB transaction as the failed status update.
      const total = String(request.total_debit);
      const account = await client.query(
        'SELECT telegram_id FROM ex24_ledger_accounts WHERE telegram_id=$1 FOR UPDATE',
        [request.telegram_id]
      );
      if (!account.rowCount) throw new Error('LEDGER_ACCOUNT_NOT_FOUND');
      await postLedger(client, {
        telegramId: request.telegram_id,
        reference: 'withdrawal:' + request.id + ':chain-failure-release',
        kind: 'withdrawal_release',
        availableDelta: total,
        heldDelta: '-' + total,
        metadata: {
          withdrawal_id: String(request.id),
          txid: String(snapshot.txid).toLowerCase(),
          reason: 'solidified_tron_transaction_failed',
          confirmations: verification.confirmations
        }
      });
      const failed = await client.query(
        "UPDATE ex24_withdrawal_requests SET status='failed',failure_code='TRON_TRANSACTION_FAILED',confirmed_block_number=$2,confirmation_count=$3,verification_source=$4,verified_at=now(),updated_at=now() WHERE id=$1 AND status IN ('broadcasting','broadcast','confirming') RETURNING id,status,txid,failure_code,confirmation_count",
        [request.id, verification.blockNumber, verification.confirmations, verification.source || 'TRONGRID_SOLIDITY']
      );
      if (!failed.rowCount) throw new Error('WITHDRAWAL_RECONCILIATION_RACE');
      await client.query(
        "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_chain_failure_confirmed',$2,$3::jsonb)",
        [String(actorId), String(request.id), JSON.stringify({ txid: snapshot.txid, block_number: verification.blockNumber, confirmations: verification.confirmations, funds_released: true, automatic_refund: true })]
      );
      await client.query('COMMIT');
      return { completed: false, failed: true, fundsReleased: true, request: failed.rows[0] };
    }

    if (request.status === 'broadcast' || request.status === 'broadcasting') {
      const confirming = await client.query(
        "UPDATE ex24_withdrawal_requests SET status='confirming',confirmed_block_number=$2,confirmation_count=$3,transfer_event_index=$4,verification_source=$5,verified_at=now(),updated_at=now() WHERE id=$1 AND status IN ('broadcasting','broadcast') RETURNING id,status",
        [request.id, verification.blockNumber, verification.confirmations, verification.eventIndex, verification.source || 'TRONGRID_SOLIDITY']
      );
      if (!confirming.rowCount) throw new Error('WITHDRAWAL_CONFIRMING_RACE');
    } else {
      await client.query(
        "UPDATE ex24_withdrawal_requests SET confirmed_block_number=$2,confirmation_count=$3,transfer_event_index=$4,verification_source=$5,verified_at=now(),updated_at=now() WHERE id=$1 AND status='confirming'",
        [request.id, verification.blockNumber, verification.confirmations, verification.eventIndex, verification.source || 'TRONGRID_SOLIDITY']
      );
    }

    const total = String(request.total_debit);
    const account = await client.query(
      'SELECT telegram_id FROM ex24_ledger_accounts WHERE telegram_id=$1 FOR UPDATE',
      [request.telegram_id]
    );
    if (!account.rowCount) throw new Error('LEDGER_ACCOUNT_NOT_FOUND');
    await postLedger(client, {
      telegramId: request.telegram_id,
      reference: 'withdrawal:' + request.id + ':complete',
      kind: 'withdrawal_complete',
      availableDelta: '0',
      heldDelta: '-' + total,
      metadata: {
        withdrawal_id: String(request.id),
        txid: String(snapshot.txid).toLowerCase(),
        confirmations: verification.confirmations,
        required_confirmations: verification.requiredConfirmations,
        block_number: verification.blockNumber,
        transfer_event_index: verification.eventIndex,
        contract_address: verification.contractAddress
      }
    });
    const completed = await client.query(
      "UPDATE ex24_withdrawal_requests SET status='completed',completed_at=now(),updated_at=now() WHERE id=$1 AND status='confirming' AND lower(txid)=lower($2) RETURNING id,status,txid,completed_at,confirmation_count",
      [request.id, snapshot.txid]
    );
    if (!completed.rowCount) throw new Error('WITHDRAWAL_STATUS_RACE');

    // The fixed platform withdrawal commission is credited to the owner only
    // after the TRON transfer is independently verified as successful.
    const ownerTelegramId = String(process.env.EX24_OWNER_TELEGRAM_ID || '8537353519');
    const withdrawalFee = String(request.service_fee || '0');
    if (BigInt(amountToAtomic(withdrawalFee)) > 0n) {
      await client.query(
        'INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',
        [ownerTelegramId]
      );
      await postLedger(client, {
        telegramId: ownerTelegramId,
        reference: 'withdrawal:' + request.id + ':fee',
        kind: 'withdrawal_fee',
        availableDelta: withdrawalFee,
        heldDelta: '0',
        metadata: {
          withdrawal_id: String(request.id),
          payer_telegram_id: String(request.telegram_id),
          txid: String(snapshot.txid).toLowerCase(),
          fee_type: 'platform_withdrawal_commission'
        }
      });
    }
    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_completed',$2,$3::jsonb)",
      [String(actorId), String(request.id), JSON.stringify({ txid: String(snapshot.txid).toLowerCase(), confirmations: verification.confirmations, required_confirmations: verification.requiredConfirmations, total_debit: total, source: verification.source })]
    );
    await client.query('COMMIT');
    return { completed: true, duplicate: false, request: completed.rows[0], verification };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Claims the single permitted broadcast attempt after signing and persists the
 * precomputed TXID before any network broadcast. The caller must only proceed
 * when this transaction commits successfully.
 */
export async function beginWithdrawalBroadcast(pool, { withdrawalId, txid, expectedAddress, expectedAmount, sourceAddress, actorId = 'withdrawal-operator' }) {
  if (typeof txid !== 'string' || !/^[a-fA-F0-9]{64}$/.test(txid)) throw new Error('WITHDRAWAL_TXID_INVALID');
  if (sourceAddress !== undefined && !isValidTronAddress(sourceAddress)) throw new Error('WITHDRAWAL_SOURCE_ADDRESS_INVALID');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT * FROM ex24_withdrawal_requests WHERE id=$1 FOR UPDATE',
      [withdrawalId]
    );
    if (!locked.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
    const request = locked.rows[0];
    const snapshotMatches = request.network === 'TRON' && request.asset === 'USDT' &&
      (expectedAddress === undefined || request.address === expectedAddress) &&
      (expectedAmount === undefined || String(request.amount) === String(expectedAmount));
    const eligible = snapshotMatches && !request.txid && canBroadcastWithdrawal({
      status: request.status,
      broadcastAttempts: Number(request.broadcast_attempts),
      idempotencyKey: request.idempotency_key,
      address: request.address,
      amount: request.amount,
      networkFee: request.service_fee
    });
    if (!eligible || !canTransitionWithdrawal(request.status, 'broadcasting')) {
      throw new Error('WITHDRAWAL_BROADCAST_NOT_ALLOWED');
    }

    const updated = await client.query(
      "UPDATE ex24_withdrawal_requests SET status='broadcasting',txid=$2,source_address=$3,broadcast_attempts=broadcast_attempts+1,broadcast_at=now(),updated_at=now() WHERE id=$1 AND status='approved' AND broadcast_attempts=0 AND txid IS NULL RETURNING id,status,txid,source_address,broadcast_attempts,broadcast_at",
      [request.id, txid.toLowerCase(), sourceAddress || null]
    );
    if (!updated.rowCount) throw new Error('WITHDRAWAL_BROADCAST_RACE');
    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_broadcast_claimed',$2,$3::jsonb)",
      [String(actorId), String(request.id), JSON.stringify({ network: 'TRON', source_address: sourceAddress || null, address: request.address, amount: String(request.amount), service_fee: String(request.service_fee), txid: txid.toLowerCase(), attempt: 1 })]
    );
    await client.query('COMMIT');
    return { request: updated.rows[0], claimed: true };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
