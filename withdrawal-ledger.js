import { validateWithdrawalRequest, canTransitionWithdrawal, canBroadcastWithdrawal } from './withdrawal-policy.js';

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
 * Finalizes a withdrawal only after an external TRON watcher has verified
 * the transaction and required confirmations. This function never broadcasts.
 */
export async function completeWithdrawal(pool, {
  withdrawalId, txid, confirmations, requiredConfirmations = 20,
  confirmationVerified = false, actorId = 'tron-confirmation-worker'
}) {
  if (confirmationVerified !== true ||
      !Number.isSafeInteger(confirmations) ||
      !Number.isSafeInteger(requiredConfirmations) ||
      requiredConfirmations < 1 || confirmations < requiredConfirmations ||
      typeof txid !== 'string' || !/^[a-fA-F0-9]{64}$/.test(txid)) {
    throw new Error('WITHDRAWAL_CONFIRMATION_INVALID');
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
    if (request.status !== 'confirming') throw new Error('WITHDRAWAL_NOT_CONFIRMING');

    const total = String(request.total_debit);
    await client.query(
      'SELECT telegram_id FROM ex24_ledger_accounts WHERE telegram_id=$1 FOR UPDATE',
      [request.telegram_id]
    );
    await postLedger(client, {
      telegramId: request.telegram_id,
      reference: 'withdrawal:' + request.id + ':complete',
      kind: 'withdrawal_complete',
      availableDelta: '0',
      heldDelta: '-' + total,
      metadata: {
        withdrawal_id: String(request.id),
        txid: txid.toLowerCase(),
        confirmations,
        required_confirmations: requiredConfirmations
      }
    });

    const updated = await client.query(
      "UPDATE ex24_withdrawal_requests SET status='completed',txid=$2,completed_at=now(),updated_at=now() WHERE id=$1 AND status='confirming' RETURNING id,status,txid,completed_at",
      [request.id, txid.toLowerCase()]
    );
    if (!updated.rowCount) throw new Error('WITHDRAWAL_STATUS_RACE');
    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_completed',$2,$3::jsonb)",
      [String(actorId), String(request.id), JSON.stringify({ txid: txid.toLowerCase(), confirmations, required_confirmations: requiredConfirmations, total_debit: total })]
    );
    await client.query('COMMIT');
    return { request: updated.rows[0], completed: true };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


/**
 * Claims the single permitted broadcast attempt before any signer or RPC call.
 * The caller must only proceed when this transaction commits successfully.
 */
export async function beginWithdrawalBroadcast(pool, { withdrawalId, actorId = 'withdrawal-operator' }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT * FROM ex24_withdrawal_requests WHERE id=$1 FOR UPDATE',
      [withdrawalId]
    );
    if (!locked.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');
    const request = locked.rows[0];
    const eligible = request.network === 'TRON' && canBroadcastWithdrawal({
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
      "UPDATE ex24_withdrawal_requests SET status='broadcasting',broadcast_attempts=broadcast_attempts+1,broadcast_at=now(),updated_at=now() WHERE id=$1 AND status='approved' AND broadcast_attempts=0 RETURNING id,status,broadcast_attempts,broadcast_at",
      [request.id]
    );
    if (!updated.rowCount) throw new Error('WITHDRAWAL_BROADCAST_RACE');
    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_broadcast_claimed',$2,$3::jsonb)",
      [String(actorId), String(request.id), JSON.stringify({ network: 'TRON', address: request.address, amount: String(request.amount), service_fee: String(request.service_fee), attempt: 1 })]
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
