-- ZENVEX staging-only withdrawal request schema.
-- Review and apply only after the withdrawal ledger module and tests are approved.
-- This file is intentionally NOT executed automatically by the API.

CREATE TABLE IF NOT EXISTS ex24_withdrawal_requests (
  id BIGSERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE RESTRICT,
  network TEXT NOT NULL CHECK (network = 'TRON'),
  asset TEXT NOT NULL DEFAULT 'USDT' CHECK (asset = 'USDT'),
  address TEXT NOT NULL,
  amount NUMERIC(24,6) NOT NULL CHECK (amount > 0),
  service_fee NUMERIC(24,6) NOT NULL DEFAULT 0 CHECK (service_fee >= 0),
  total_debit NUMERIC(24,6) GENERATED ALWAYS AS (amount + service_fee) STORED,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','reviewing','approved','broadcasting','broadcast','confirming','completed','failed','rejected','cancelled')),
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 128),
  txid TEXT UNIQUE CHECK (txid IS NULL OR txid ~ '^[A-Fa-f0-9]{64}$'),
  broadcast_attempts INTEGER NOT NULL DEFAULT 0 CHECK (broadcast_attempts BETWEEN 0 AND 1),
  failure_code TEXT,
  confirmed_block_number BIGINT,
  confirmation_count INTEGER,
  transfer_event_index INTEGER,
  verification_source TEXT CHECK (verification_source IS NULL OR verification_source = 'TRONGRID_SOLIDITY'),
  verified_at TIMESTAMPTZ,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,
  broadcast_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (telegram_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS ex24_withdrawal_user_history_idx
  ON ex24_withdrawal_requests(telegram_id, requested_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS ex24_withdrawal_review_queue_idx
  ON ex24_withdrawal_requests(status, requested_at, id)
  WHERE status IN ('requested','reviewing');
