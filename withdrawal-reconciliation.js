const ALLOWED_REASONS = new Set(['RPC_TIMEOUT', 'RPC_CONNECTION_LOST', 'RPC_RESPONSE_INVALID']);

export async function markWithdrawalBroadcastUncertain(pool, {
  withdrawalId, actorId = 'withdrawal-reconciler', reasonCode
}) {
  if (!ALLOWED_REASONS.has(reasonCode)) throw new Error('WITHDRAWAL_UNCERTAIN_REASON_INVALID');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT * FROM ex24_withdrawal_requests WHERE id=$1 FOR UPDATE',
      [withdrawalId]
    );
    if (!locked.rowCount) throw new Error('WITHDRAWAL_NOT_FOUND');

    const request = locked.rows[0];
    if (request.status !== 'broadcasting' || Number(request.broadcast_attempts) !== 1) {
      throw new Error('WITHDRAWAL_NOT_AWAITING_RECONCILIATION');
    }

    const updated = await client.query(
      "UPDATE ex24_withdrawal_requests SET failure_code=$2,updated_at=now() WHERE id=$1 AND status='broadcasting' AND broadcast_attempts=1 RETURNING id,status,broadcast_attempts,failure_code,updated_at",
      [request.id, reasonCode]
    );
    if (!updated.rowCount) throw new Error('WITHDRAWAL_RECONCILIATION_RACE');

    await client.query(
      "INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'withdrawal_broadcast_uncertain',$2,$3::jsonb)",
      [String(actorId), String(request.id), JSON.stringify({
        reason_code: reasonCode,
        status_remains: 'broadcasting',
        funds_remain_held: true,
        automatic_retry: false
      })]
    );
    await client.query('COMMIT');
    return {
      request: updated.rows[0],
      reconciliationRequired: true,
      fundsRemainHeld: true,
      automaticRetry: false
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
