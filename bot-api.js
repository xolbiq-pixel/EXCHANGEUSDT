import http from 'node:http'
import { createHmac, timingSafeEqual, createHash } from 'node:crypto'
import pg from 'pg'
import nodemailer from 'nodemailer'
import { createTronDepositAccount } from './turnkey-tron.js'
import { safeNumber } from './amount.js'
import { resolveWalletMode } from './wallet-mode.js'
import { reserveWithdrawal, releaseWithdrawal, transitionWithdrawalForReview, reconcileWithdrawalFromTron } from './withdrawal-ledger.js'
import { broadcastApprovedTreasuryWithdrawal } from './tron-treasury-broadcaster.js'
import { escrowAmountPositive, escrowCoversOrder, assertLedgerEscrowMatchesOrder } from './p2p-escrow-policy.js'

const { Pool } = pg
const TOKEN = process.env.TELEGRAM_BOT_TOKEN
const APP_URL = process.env.MINI_APP_URL || 'https://exchangeusdt-demo.onrender.com'
const PORT = Number(process.env.PORT || 10000)
const API = TOKEN ? `https://api.telegram.org/bot${TOKEN}` : ''
const BYBIT_API_KEY = process.env.BYBIT_API_KEY || ''
const BYBIT_API_SECRET = process.env.BYBIT_API_SECRET || ''
const BYBIT_API_BASE_URL = (process.env.BYBIT_API_BASE_URL || 'https://api.bybit.eu').replace(/\/$/, '')
const BYBIT_RECV_WINDOW = '5000'
let bybitP2PCache = { at: 0, value: null }
let telegramBotUsernameCache = null
const OWNER_ID = process.env.EX24_OWNER_TELEGRAM_ID || '8537353519'
const OWNER_ONLY = process.env.EX24_OWNER_ONLY === 'true'
const ALLOWED_TELEGRAM_IDS = new Set([OWNER_ID, ...(process.env.EX24_ALLOWED_TELEGRAM_IDS || '').split(',').map(id => id.trim()).filter(Boolean)])
const WALLET_MODE = resolveWalletMode()
const TEST_MODE = WALLET_MODE.testMode
const LEDGER_MODE = WALLET_MODE.ledgerMode
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'support@zenvex.exchange'
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.hostinger.com'
const SMTP_PORT = Number(process.env.SMTP_PORT || 465)
const SMTP_USER = process.env.SMTP_USER || SUPPORT_EMAIL
const SMTP_PASS = process.env.SMTP_PASS || ''
let supportMailTransporter = null
const ALLOWED_ORIGINS = new Set([new URL(APP_URL).origin, 'https://exchangeusdt-demo.onrender.com', 'https://zenvex-staging-web.onrender.com'])
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes('render.com') ? { rejectUnauthorized: false } : undefined, max: 5 }) : null

if (!TOKEN) {
  console.error('Missing TELEGRAM_BOT_TOKEN environment variable')
  process.exit(1)
}

const schema = `
CREATE TABLE IF NOT EXISTS ex24_users (
  telegram_id TEXT PRIMARY KEY, first_name TEXT NOT NULL DEFAULT '', username TEXT,
  phone TEXT, phone_shared_at TIMESTAMPTZ, level_override TEXT CHECK (level_override IN ('Новичок','Опытный','Эксперт','VIP')), verified_maker_override BOOLEAN NOT NULL DEFAULT FALSE, role TEXT NOT NULL DEFAULT 'user'
    CHECK (role IN ('user','operator','admin','superadmin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS uid BIGINT;
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS avatar_key TEXT NOT NULL DEFAULT 'coin-lightning' CHECK (avatar_key IN ('coin-lightning','crypto-chain','coin-stack','shield-diamond','premium-coin'));
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS avatar_image TEXT;
CREATE OR REPLACE FUNCTION ex24_generate_uid() RETURNS BIGINT LANGUAGE plpgsql AS $uidfn$
DECLARE candidate BIGINT;
BEGIN
  PERFORM pg_advisory_xact_lock(824202612);
  LOOP
    candidate := 11 + floor(random() * 999999989)::BIGINT;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM ex24_users WHERE uid=candidate);
  END LOOP;
  RETURN candidate;
END;
$uidfn$;
UPDATE ex24_users SET uid=1 WHERE telegram_id='${OWNER_ID}';
WITH reserved_admins AS (
  SELECT telegram_id, ROW_NUMBER() OVER (ORDER BY created_at,telegram_id) AS slot
  FROM ex24_users WHERE role='admin' AND telegram_id<>'${OWNER_ID}' AND uid IS NULL
  ORDER BY created_at,telegram_id LIMIT 9
)
UPDATE ex24_users u SET uid=reserved_admins.slot+1
FROM reserved_admins WHERE u.telegram_id=reserved_admins.telegram_id;
DO $uiddo$
DECLARE pending_user RECORD;
BEGIN
  FOR pending_user IN SELECT telegram_id FROM ex24_users WHERE uid IS NULL ORDER BY created_at,telegram_id LOOP
    UPDATE ex24_users SET uid=ex24_generate_uid() WHERE telegram_id=pending_user.telegram_id;
  END LOOP;
END;
$uiddo$;
ALTER TABLE ex24_users ALTER COLUMN uid SET DEFAULT ex24_generate_uid();
ALTER TABLE ex24_users ALTER COLUMN uid SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ex24_users_uid_unique ON ex24_users(uid);
CREATE TABLE IF NOT EXISTS ex24_wallet_recipients (
  id BIGSERIAL PRIMARY KEY,
  owner_telegram_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  recipient_uid BIGINT NOT NULL,
  label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(owner_telegram_id,recipient_uid),
  CHECK (recipient_uid > 0),
  CHECK (length(label) BETWEEN 1 AND 40)
);
CREATE INDEX IF NOT EXISTS ex24_wallet_recipients_owner_idx ON ex24_wallet_recipients(owner_telegram_id,created_at DESC);

CREATE TABLE IF NOT EXISTS ex24_offers (
  id BIGSERIAL PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES ex24_users(telegram_id),
  side TEXT NOT NULL CHECK (side IN ('buy','sell')), asset TEXT NOT NULL DEFAULT 'USDT',
  fiat TEXT NOT NULL DEFAULT 'RUB', price NUMERIC(18,6) NOT NULL CHECK (price > 0),
  min_amount NUMERIC(18,6) NOT NULL CHECK (min_amount > 0),
  max_amount NUMERIC(18,6) NOT NULL CHECK (max_amount >= min_amount),
  available_amount NUMERIC(18,6) NOT NULL CHECK (available_amount >= 0),
  payment_methods TEXT[] NOT NULL DEFAULT '{}', terms TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS verified_maker_override BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS community_badge_override BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS elite_badge_override BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ex24_offers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE ex24_offers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE ex24_offers ADD COLUMN IF NOT EXISTS auto_closed_by_reserve BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS ex24_orders (
  id BIGSERIAL PRIMARY KEY, offer_id BIGINT NOT NULL REFERENCES ex24_offers(id),
  buyer_id TEXT NOT NULL REFERENCES ex24_users(telegram_id),
  seller_id TEXT NOT NULL REFERENCES ex24_users(telegram_id),
  amount NUMERIC(18,6) NOT NULL CHECK (amount > 0), price NUMERIC(18,6) NOT NULL,
  status TEXT NOT NULL DEFAULT 'created',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ex24_orders DROP CONSTRAINT IF EXISTS ex24_orders_status_check;
ALTER TABLE ex24_orders ADD CONSTRAINT ex24_orders_status_check CHECK (status IN ('created','accepted','paid','completed','cancelled','disputed'));
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS fee_rate NUMERIC(8,6) NOT NULL DEFAULT 0.002;
ALTER TABLE ex24_orders ALTER COLUMN fee_rate SET DEFAULT 0.002;
UPDATE ex24_orders SET fee_rate=0.002 WHERE status NOT IN ('completed','cancelled');
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS fee_amount NUMERIC(18,6) NOT NULL DEFAULT 0;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS escrow_amount NUMERIC(18,6) NOT NULL DEFAULT 0;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS escrow_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS escrow_provider TEXT NOT NULL DEFAULT 'legacy_test';
ALTER TABLE ex24_orders DROP CONSTRAINT IF EXISTS ex24_orders_escrow_provider_check;
ALTER TABLE ex24_orders ADD CONSTRAINT ex24_orders_escrow_provider_check CHECK (escrow_provider IN ('legacy_test','ledger_v1'));
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS cancel_requested_by TEXT;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS cancel_request_expires_at TIMESTAMPTZ;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS appeal_previous_status TEXT;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS appeal_opened_by TEXT;
ALTER TABLE ex24_orders ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
UPDATE ex24_orders SET completed_at=updated_at WHERE status='completed' AND completed_at IS NULL;
CREATE INDEX IF NOT EXISTS ex24_orders_cancel_request_idx ON ex24_orders(status,cancel_request_expires_at);
UPDATE ex24_orders SET expires_at=created_at + interval '45 minutes' WHERE expires_at IS NULL AND status IN ('created','accepted');
CREATE INDEX IF NOT EXISTS ex24_orders_expiry_idx ON ex24_orders(status,expires_at);
CREATE TABLE IF NOT EXISTS ex24_p2p_fees (id BIGSERIAL PRIMARY KEY, order_id BIGINT NOT NULL UNIQUE REFERENCES ex24_orders(id), amount NUMERIC(18,6) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ex24_order_messages (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES ex24_orders(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES ex24_users(telegram_id),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ex24_order_messages_order_idx ON ex24_order_messages(order_id,id);
CREATE TABLE IF NOT EXISTS ex24_order_evidence (
 id BIGSERIAL PRIMARY KEY,
 order_id BIGINT NOT NULL REFERENCES ex24_orders(id) ON DELETE CASCADE,
 sender_id TEXT NOT NULL REFERENCES ex24_users(telegram_id),
 description TEXT NOT NULL CHECK (char_length(description) BETWEEN 3 AND 1500),
 evidence_url TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK (evidence_url IS NULL OR evidence_url ~ '^https://')
);
CREATE INDEX IF NOT EXISTS ex24_order_evidence_order_idx ON ex24_order_evidence(order_id,id);

CREATE TABLE IF NOT EXISTS ex24_support_messages (
  id BIGSERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL REFERENCES ex24_users(telegram_id),
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ex24_support_user_idx ON ex24_support_messages(telegram_id,created_at DESC);
CREATE TABLE IF NOT EXISTS ex24_ledger_accounts (
  telegram_id TEXT PRIMARY KEY REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  available NUMERIC(24,6) NOT NULL DEFAULT 0 CHECK (available >= 0),
  held NUMERIC(24,6) NOT NULL DEFAULT 0 CHECK (held >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ex24_ledger_entries (
  id BIGSERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  reference TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('deposit','deposit_credit','withdrawal_hold','withdrawal_release','withdrawal_complete','internal_transfer_in','internal_transfer_out','p2p_reserve','p2p_release','p2p_refund','p2p_fee','admin_adjustment')),
  available_delta NUMERIC(24,6) NOT NULL DEFAULT 0,
  held_delta NUMERIC(24,6) NOT NULL DEFAULT 0,
  asset TEXT NOT NULL DEFAULT 'USDT' CHECK (asset='USDT'),
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (available_delta <> 0 OR held_delta <> 0)
);
CREATE INDEX IF NOT EXISTS ex24_ledger_entries_user_idx ON ex24_ledger_entries(telegram_id,created_at DESC,id DESC);
ALTER TABLE ex24_ledger_entries DROP CONSTRAINT IF EXISTS ex24_ledger_entries_kind_check;
ALTER TABLE ex24_ledger_entries ADD CONSTRAINT ex24_ledger_entries_kind_check CHECK (kind IN ('deposit','deposit_credit','withdrawal_hold','withdrawal_release','withdrawal_complete','internal_transfer_in','internal_transfer_out','p2p_reserve','p2p_release','p2p_refund','p2p_fee','admin_adjustment'));
CREATE TABLE IF NOT EXISTS ex24_wallet_accounts (
  telegram_id TEXT PRIMARY KEY REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  test_balance NUMERIC(24,6) NOT NULL DEFAULT 0 CHECK (test_balance >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ex24_wallet_transactions (
  id BIGSERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('test_credit','test_withdraw','transfer_in','transfer_out')),
  amount NUMERIC(24,6) NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','rejected')),
  destination TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ex24_wallet_transactions DROP CONSTRAINT IF EXISTS ex24_wallet_transactions_kind_check;
ALTER TABLE ex24_wallet_transactions ADD CONSTRAINT ex24_wallet_transactions_kind_check CHECK (kind IN ('test_credit','test_withdraw','transfer_in','transfer_out','p2p_fee','p2p_sell','p2p_buy'));
CREATE INDEX IF NOT EXISTS ex24_wallet_tx_user_idx ON ex24_wallet_transactions(telegram_id,created_at DESC);
-- Keep both sides of completed legacy P2P trades visible in wallet history.
INSERT INTO ex24_wallet_transactions(telegram_id,kind,amount,note,created_at)
SELECT o.seller_id,'p2p_sell',o.amount,'Продажа USDT · ордер №'||o.id,o.completed_at
FROM ex24_orders o
WHERE o.status='completed' AND o.escrow_provider='legacy_test'
AND NOT EXISTS (SELECT 1 FROM ex24_wallet_transactions t WHERE t.telegram_id=o.seller_id AND t.kind='p2p_sell' AND t.note='Продажа USDT · ордер №'||o.id);
INSERT INTO ex24_wallet_transactions(telegram_id,kind,amount,note,created_at)
SELECT o.buyer_id,'p2p_buy',GREATEST(o.amount-COALESCE(o.fee_amount,0),0),'Покупка USDT · ордер №'||o.id,o.completed_at
FROM ex24_orders o
WHERE o.status='completed' AND o.escrow_provider='legacy_test'
AND NOT EXISTS (SELECT 1 FROM ex24_wallet_transactions t WHERE t.telegram_id=o.buyer_id AND t.kind='p2p_buy' AND t.note='Покупка USDT · ордер №'||o.id);

CREATE UNIQUE INDEX IF NOT EXISTS ex24_wallet_p2p_fee_history_unique_idx
  ON ex24_wallet_transactions(telegram_id,note) WHERE kind='p2p_fee';
-- Backfill missing history rows only; the already-credited wallet balance is not changed.
INSERT INTO ex24_wallet_transactions(telegram_id,kind,amount,note,created_at)
SELECT '${OWNER_ID}','p2p_fee',f.amount,'Комиссия биржи за ордер №'||f.order_id,f.created_at
FROM ex24_p2p_fees f
WHERE f.amount>0
  AND NOT EXISTS (
    SELECT 1 FROM ex24_wallet_transactions t
    WHERE t.telegram_id='${OWNER_ID}'
      AND t.kind='p2p_fee'
      AND t.note='Комиссия биржи за ордер №'||f.order_id
  )
ON CONFLICT (telegram_id,note) WHERE kind='p2p_fee' DO NOTHING;
CREATE TABLE IF NOT EXISTS ex24_wallet_transfer_requests (
  sender_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  amount NUMERIC(24,6) NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(sender_id,request_id)
);
CREATE TABLE IF NOT EXISTS ex24_wallet_contacts (
  owner_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,contact_id),
  CHECK(owner_id <> contact_id)
);
CREATE TABLE IF NOT EXISTS ex24_tron_deposit_addresses (
  id BIGSERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL UNIQUE REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  address TEXT NOT NULL UNIQUE,
  network TEXT NOT NULL DEFAULT 'TRON_MAINNET' CHECK (network='TRON_MAINNET'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_scanned_at TIMESTAMPTZ
);
ALTER TABLE ex24_tron_deposit_addresses ADD COLUMN IF NOT EXISTS derivation_index BIGINT;
ALTER TABLE ex24_tron_deposit_addresses ADD COLUMN IF NOT EXISTS custody_provider TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ex24_tron_deposit_derivation_idx ON ex24_tron_deposit_addresses(derivation_index) WHERE derivation_index IS NOT NULL;
CREATE SEQUENCE IF NOT EXISTS ex24_tron_derivation_index_seq START WITH 1 MINVALUE 1;
-- Reconcile the allocator with persisted addresses while preserving consumed indexes.
SELECT setval(
  'ex24_tron_derivation_index_seq',
  GREATEST(
    COALESCE((SELECT MAX(derivation_index) FROM ex24_tron_deposit_addresses), 0),
    (SELECT last_value FROM ex24_tron_derivation_index_seq)
  ),
  COALESCE((SELECT MAX(derivation_index) FROM ex24_tron_deposit_addresses), 0) > 0
    OR (SELECT is_called FROM ex24_tron_derivation_index_seq)
);
CREATE TABLE IF NOT EXISTS ex24_tron_deposits (
  id BIGSERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  txid TEXT NOT NULL UNIQUE,
  from_address TEXT NOT NULL,
  amount NUMERIC(24,6) NOT NULL CHECK (amount > 0),
  block_timestamp BIGINT,
  status TEXT NOT NULL DEFAULT 'detected_uncredited' CHECK (status IN ('detected_uncredited','credited','ignored')),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ex24_tron_deposits DROP CONSTRAINT IF EXISTS ex24_tron_deposits_txid_key;
ALTER TABLE ex24_tron_deposits ADD COLUMN IF NOT EXISTS transfer_key TEXT;
ALTER TABLE ex24_tron_deposits ADD COLUMN IF NOT EXISTS event_index INTEGER;
UPDATE ex24_tron_deposits SET transfer_key='legacy:'||txid WHERE transfer_key IS NULL;
ALTER TABLE ex24_tron_deposits ALTER COLUMN transfer_key SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ex24_tron_deposits_transfer_key_idx ON ex24_tron_deposits(transfer_key);
CREATE INDEX IF NOT EXISTS ex24_tron_deposits_user_idx ON ex24_tron_deposits(telegram_id,detected_at DESC);
CREATE TABLE IF NOT EXISTS ex24_notifications (id BIGSERIAL PRIMARY KEY, telegram_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE, type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', reference TEXT, read_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS ex24_favorite_makers (owner_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE, maker_id TEXT NOT NULL REFERENCES ex24_users(telegram_id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(owner_id,maker_id), CHECK(owner_id<>maker_id));
CREATE INDEX IF NOT EXISTS ex24_favorite_makers_owner_idx ON ex24_favorite_makers(owner_id,created_at DESC);
CREATE INDEX IF NOT EXISTS ex24_notifications_user_idx ON ex24_notifications(telegram_id,id DESC);
CREATE TABLE IF NOT EXISTS ex24_audit_log (
  id BIGSERIAL PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
  target_id TEXT, details JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
UPDATE ex24_orders o SET appeal_opened_by=COALESCE(
  (SELECT a.actor_id FROM ex24_audit_log a WHERE a.target_id=o.id::text AND a.action='order_action' AND a.details->>'action'='appeal' ORDER BY a.created_at DESC LIMIT 1),
  (SELECT a.actor_id FROM ex24_audit_log a WHERE a.target_id=o.id::text AND a.action='order_status_changed' AND a.details->>'status'='disputed' ORDER BY a.created_at DESC LIMIT 1)
) WHERE o.status='disputed' AND o.appeal_opened_by IS NULL;
CREATE INDEX IF NOT EXISTS ex24_offers_feed_idx ON ex24_offers(status, side, created_at DESC);
CREATE INDEX IF NOT EXISTS ex24_orders_user_idx ON ex24_orders(buyer_id, seller_id, created_at DESC);
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS referral_code TEXT;
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS level_override TEXT CHECK (level_override IN ('Новичок','Опытный','Эксперт','VIP'));
CREATE TABLE IF NOT EXISTS ex24_order_ratings (
  id BIGSERIAL PRIMARY KEY, order_id BIGINT NOT NULL REFERENCES ex24_orders(id) ON DELETE CASCADE,
  rater_id TEXT NOT NULL REFERENCES ex24_users(telegram_id), rated_user_id TEXT NOT NULL REFERENCES ex24_users(telegram_id),
  score SMALLINT NOT NULL CHECK (score BETWEEN 1 AND 5), comment TEXT NOT NULL DEFAULT '', is_anonymous BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(order_id,rater_id), CHECK (rater_id <> rated_user_id)
);
ALTER TABLE ex24_order_ratings ADD COLUMN IF NOT EXISTS is_anonymous BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE ex24_order_ratings ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS ex24_order_ratings_user_live_idx ON ex24_order_ratings(rated_user_id,created_at DESC) WHERE deleted_at IS NULL;
ALTER TABLE ex24_users ADD COLUMN IF NOT EXISTS referred_by TEXT REFERENCES ex24_users(telegram_id);
CREATE UNIQUE INDEX IF NOT EXISTS ex24_users_referral_code_idx ON ex24_users(referral_code) WHERE referral_code IS NOT NULL;
UPDATE ex24_users SET referral_code='ZVX'||right(telegram_id,6) WHERE referral_code IS NULL OR referral_code LIKE 'EX24%';

CREATE TABLE IF NOT EXISTS ex24_market_history (
  id BIGSERIAL PRIMARY KEY,
  pair TEXT NOT NULL DEFAULT 'USDT/RUB',
  price NUMERIC(18,6) NOT NULL CHECK (price > 0),
  best_buy NUMERIC(18,6),
  best_sell NUMERIC(18,6),
  source TEXT NOT NULL DEFAULT 'RAPIRA_ABCEX',
  sampled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ex24_market_history_pair_time_idx
  ON ex24_market_history(pair, sampled_at DESC);

-- Idempotent production schema for USDT withdrawal requests.
-- Request approval remains manual; this does not enable treasury broadcasting.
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
`
async function postLedgerEntry(client,{telegramId,reference,kind,availableDelta='0',heldDelta='0',metadata={}}) {
  if(!telegramId||!reference||!kind) throw new Error('INVALID_LEDGER_ENTRY');
  const inserted=await client.query(
    `INSERT INTO ex24_ledger_entries(telegram_id,reference,kind,available_delta,held_delta,metadata)
     VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(reference) DO NOTHING RETURNING id`,
    [String(telegramId),String(reference),kind,String(availableDelta),String(heldDelta),JSON.stringify(metadata)]
  );
  if(!inserted.rowCount) {
    const existing=await client.query(
      'SELECT telegram_id,kind,available_delta=$2::numeric AS available_match,held_delta=$3::numeric AS held_match,metadata=$4::jsonb AS metadata_match FROM ex24_ledger_entries WHERE reference=$1',
      [String(reference),String(availableDelta),String(heldDelta),JSON.stringify(metadata||{})]
    );
    const row=existing.rows[0];
    const same=row && row.telegram_id===String(telegramId) && row.kind===kind &&
      row.available_match===true && row.held_match===true && row.metadata_match===true;
    if(!same) throw new Error('LEDGER_IDEMPOTENCY_CONFLICT');
    return {posted:false,duplicate:true};
  }
  const updated=await client.query(
    `INSERT INTO ex24_ledger_accounts(telegram_id,available,held)
     VALUES($1,$2,$3)
     ON CONFLICT(telegram_id) DO UPDATE SET
       available=ex24_ledger_accounts.available+EXCLUDED.available,
       held=ex24_ledger_accounts.held+EXCLUDED.held,
       updated_at=now()
     WHERE ex24_ledger_accounts.available+EXCLUDED.available>=0
       AND ex24_ledger_accounts.held+EXCLUDED.held>=0
     RETURNING available::text,held::text`,
    [String(telegramId),String(availableDelta),String(heldDelta)]
  );
  if(!updated.rowCount) throw new Error('LEDGER_INSUFFICIENT_OR_INVALID_BALANCE');
  return {posted:true,account:updated.rows[0]};
}


async function creditConfirmedTronDeposits(telegramId=null,limit=100) {
  if(!LEDGER_MODE) return {credited:0,skipped:0,checked:0,disabled:true};
  const candidates=await pool.query(
    `SELECT d.id FROM ex24_tron_deposits d
     JOIN ex24_tron_deposit_addresses a ON a.telegram_id=d.telegram_id AND a.address=d.address
     WHERE d.status='detected_uncredited' AND d.event_index IS NOT NULL
       AND d.transfer_key=d.txid||':'||d.event_index::text
       AND a.custody_provider='turnkey'
       AND ($1::text IS NULL OR d.telegram_id=$1)
     ORDER BY d.detected_at,d.id LIMIT $2`,
    [telegramId===null?null:String(telegramId),limit]
  );
  let credited=0,skipped=0;
  for(const candidate of candidates.rows) {
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const locked=await client.query(
        `SELECT d.*,a.custody_provider FROM ex24_tron_deposits d
         JOIN ex24_tron_deposit_addresses a ON a.telegram_id=d.telegram_id AND a.address=d.address
         WHERE d.id=$1 FOR UPDATE OF d`,
        [candidate.id]
      );
      if(!locked.rowCount) { await client.query('ROLLBACK'); skipped++; continue; }
      const deposit=locked.rows[0];
      if(deposit.status!=='detected_uncredited'||deposit.custody_provider!=='turnkey'||
         deposit.event_index===null||deposit.transfer_key!==deposit.txid+':'+String(deposit.event_index)) {
        await client.query('ROLLBACK'); skipped++; continue;
      }
      const reference='deposit:'+deposit.txid+':'+String(deposit.event_index);
      const posted=await postLedgerEntry(client,{
        telegramId:deposit.telegram_id,
        reference,
        kind:'deposit_credit',
        availableDelta:String(deposit.amount),
        heldDelta:'0',
        metadata:{
          network:'TRON_MAINNET',asset:'USDT',token_standard:'TRC20',
          contract_address:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          txid:deposit.txid,event_index:deposit.event_index,
          from_address:deposit.from_address,to_address:deposit.address,
          block_timestamp:deposit.block_timestamp
        }
      });
      const updated=await client.query(
        "UPDATE ex24_tron_deposits SET status='credited' WHERE id=$1 AND status='detected_uncredited' RETURNING id",
        [deposit.id]
      );
      if(!updated.rowCount) throw new Error('DEPOSIT_STATUS_RACE');
      await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'deposit','Депозит зачислен',$2,$3)",[deposit.telegram_id,Number(deposit.amount).toFixed(6)+' USDT зачислено после подтверждения TRC20.',deposit.txid]);
      await client.query('COMMIT');
      credited++;
      try {
        await telegram('sendMessage',{chat_id:deposit.telegram_id,
          text:'✅ ZENVEX · ДЕПОЗИТ ЗАЧИСЛЕН\n\n+'+Number(deposit.amount).toFixed(6)+' USDT\nСеть: TRON · TRC20\nТранзакция: '+deposit.txid.slice(0,12)+'…',
          reply_markup:{inline_keyboard:[[{text:'Открыть кошелёк',web_app:{url:APP_URL}}]]}});
      } catch(error) { console.warn('DEPOSIT_TELEGRAM_NOTIFY_FAILED',deposit.telegram_id,error.message); }
      if(posted.duplicate) console.warn('TRON_DEPOSIT_LEDGER_DUPLICATE_RECONCILED',reference);
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>{});
      console.error('TRON_DEPOSIT_CREDIT_FAILED',candidate.id,error.message);
    } finally { client.release(); }
  }
  return {credited,skipped,checked:candidates.rowCount};
}


async function settleLedgerP2POrder(client,order) {
  assertLedgerEscrowMatchesOrder(order);
  const amount=String(order.escrow_amount);
  const feeResult=await client.query(
    'SELECT round($1::numeric*$2::numeric,6)::text AS fee,round($1::numeric*$2::numeric,6)>0 AS fee_positive,($1::numeric>0 AND $2::numeric>=0 AND round($1::numeric*$2::numeric,6)<=$1::numeric) AS is_valid',
    [String(order.amount),(order.buyer_id===OWNER_ID||order.seller_id===OWNER_ID)?'0':String(order.fee_rate||'0.002')]
  );
  if(!feeResult.rows[0]?.is_valid) throw new Error('INVALID_P2P_FEE');
  const fee=feeResult.rows[0].fee;
  const buyerCreditResult=await client.query(
    'SELECT ($1::numeric-$2::numeric)::text AS credit,($1::numeric-$2::numeric)>=0 AS is_valid',
    [amount,fee]
  );
  if(!buyerCreditResult.rows[0]?.is_valid) throw new Error('INVALID_P2P_FEE');
  const buyerCredit=buyerCreditResult.rows[0].credit;
  await client.query("INSERT INTO ex24_users(telegram_id,first_name,role) VALUES($1,'Владелец ZENVEX','superadmin') ON CONFLICT(telegram_id) DO UPDATE SET role='superadmin'",[OWNER_ID]);
  await client.query('INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1),($2) ON CONFLICT(telegram_id) DO NOTHING',[order.buyer_id,OWNER_ID]);
  const feeRecord=await client.query('INSERT INTO ex24_p2p_fees(order_id,amount) VALUES($1,$2) ON CONFLICT(order_id) DO NOTHING RETURNING id',[order.id,fee]);
  if(!feeRecord.rowCount) throw new Error('ORDER_FEE_ALREADY_POSTED');
  await postLedgerEntry(client,{telegramId:order.seller_id,reference:'p2p:'+order.id+':settle-seller',kind:'p2p_release',heldDelta:'-'+amount,metadata:{order_id:String(order.id),role:'seller_release'}});
  await postLedgerEntry(client,{telegramId:order.buyer_id,reference:'p2p:'+order.id+':settle-buyer',kind:'p2p_release',availableDelta:buyerCredit,metadata:{order_id:String(order.id),role:'buyer_credit'}});
  if(feeResult.rows[0].fee_positive) await postLedgerEntry(client,{telegramId:OWNER_ID,reference:'p2p:'+order.id+':fee',kind:'p2p_fee',availableDelta:fee,metadata:{order_id:String(order.id),role:'platform_fee'}});
  return fee;
}
async function refundLedgerP2POrder(client,order) {
  assertLedgerEscrowMatchesOrder(order);
  const amount=String(order.escrow_amount);
  await postLedgerEntry(client,{telegramId:order.seller_id,reference:'p2p:'+order.id+':refund',kind:'p2p_refund',availableDelta:amount,heldDelta:'-'+amount,metadata:{order_id:String(order.id),reason:'order_cancelled'}});
}
async function getBybitP2PAds(side) {
  const timestamp = String(Date.now())
  const body = { tokenId: 'USDT', currencyId: 'RUB', side, page: '1', size: '20' }
  const payload = JSON.stringify(body)
  const signature = createHmac('sha256', BYBIT_API_SECRET).update(timestamp + BYBIT_API_KEY + BYBIT_RECV_WINDOW + payload).digest('hex')
  const response = await fetch(BYBIT_API_BASE_URL + '/v5/p2p/item/online', { method:'POST', headers:{'Content-Type':'application/json','X-BAPI-API-KEY':BYBIT_API_KEY,'X-BAPI-TIMESTAMP':timestamp,'X-BAPI-RECV-WINDOW':BYBIT_RECV_WINDOW,'X-BAPI-SIGN-TYPE':'2','X-BAPI-SIGN':signature}, body:payload, signal:AbortSignal.timeout(12000) })
  const data = await response.json()
  if (!response.ok || data.retCode !== 0) throw new Error('BYBIT_P2P_' + (data.retCode || response.status))
  return Array.isArray(data.result?.items) ? data.result.items : []
}
async function loadBybitP2PQuote() {
  if (bybitP2PCache.value && Date.now()-bybitP2PCache.at<10000) return bybitP2PCache.value
  let value = null
  // Prefer the two-venue Rapira + ABCEX aggregate only while its freshness window is valid.
  try {
    const response=await fetch('https://satoshkin.com/api/public/rates/v1/usdt-rub',{headers:{'Accept':'application/json'},signal:AbortSignal.timeout(7000)})
    if(response.ok) {
      const data=await response.json()
      const price=Number(data.rate)
      const calculatedAt=Date.parse(data.calculated_at||data.server_time||'')
      const freshUntil=Date.parse(data.fresh_until||'')
      const timeFresh=!Number.isFinite(calculatedAt)||Date.now()-calculatedAt<120000
      const windowFresh=!Number.isFinite(freshUntil)||freshUntil>Date.now()
      const sources=Array.isArray(data.sources)?data.sources:[]
      const bids=sources.map(x=>Number(x.bid)).filter(x=>Number.isFinite(x)&&x>0)
      const asks=sources.map(x=>Number(x.ask)).filter(x=>Number.isFinite(x)&&x>0)
      const bestBuy=bids.length?bids.reduce((a,b)=>a+b,0)/bids.length:null
      const bestSell=asks.length?asks.reduce((a,b)=>a+b,0)/asks.length:null
      if(Number.isFinite(price)&&price>0&&data.status!=='unavailable'&&data.status!=='stale'&&timeFresh&&windowFresh) {
        value={configured:true,source:'Rapira + ABCEX',pair:'USDT/RUB',price,best_buy:bestBuy,best_sell:bestSell,stale:false,status:'fresh',source_count:Number(data.source_count||sources.length),sampled_at:data.calculated_at||data.server_time||new Date().toISOString()}
      }
    }
  } catch(error) {
    console.warn('Aggregated USDT/RUB quote unavailable; trying Rapira fallback:',error.message)
  }
  // Direct public Rapira market data is the fallback; never reuse an expired aggregate as LIVE.
  if(!value) {
    const response=await fetch('https://api.rapira.net/open/market/rates',{headers:{'Accept':'application/json'},signal:AbortSignal.timeout(8000)})
    if(!response.ok) throw new Error('RAPIRA_MARKET_HTTP_'+response.status)
    const payload=await response.json()
    const market=(Array.isArray(payload.data)?payload.data:[]).find(item=>item.symbol==='USDT/RUB')
    if(!market) throw new Error('RAPIRA_USDT_RUB_PAIR_MISSING')
    const bid=Number(market.bidPrice),ask=Number(market.askPrice),close=Number(market.close)
    const price=bid>0&&ask>0?(bid+ask)/2:close
    if(!Number.isFinite(price)||price<=0) throw new Error('RAPIRA_USDT_RUB_INVALID_PRICE')
    value={configured:true,source:'Rapira · публичный рынок',pair:'USDT/RUB',price,best_buy:bid>0?bid:null,best_sell:ask>0?ask:null,stale:false,status:'fresh',source_count:1,sampled_at:new Date().toISOString()}
  }
  bybitP2PCache={at:Date.now(),value}
  if(pool&&!value.stale) await pool.query("INSERT INTO ex24_market_history(pair,price,best_buy,best_sell,source) SELECT 'USDT/RUB',$1,$2,$3,$4 WHERE NOT EXISTS (SELECT 1 FROM ex24_market_history WHERE pair='USDT/RUB' AND sampled_at>now()-interval '15 seconds')",[value.price,value.best_buy,value.best_sell,value.source])
  return value
}

async function telegram(method, body = {}) {
  let lastError
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(`${API}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(35000)
      })
      const data = await response.json()
      if (!data.ok) throw new Error(data.description || `Telegram API error: ${method}`)
      return data.result
    } catch (error) {
      lastError = error
      const isNetworkFailure = error instanceof TypeError || error.name === 'AbortError' || error.name === 'TimeoutError'
      if (!isNetworkFailure || attempt === 2) throw error
      await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)))
    }
  }
  throw lastError
}

async function notifySupportEmail({ id, user, message, source }) {
  if (!SMTP_PASS) {
    console.warn('SUPPORT_EMAIL_NOT_CONFIGURED; email notification skipped')
    return false
  }
  try {
    if (!supportMailTransporter) {
      supportMailTransporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      })
    }
    const username = user.username ? '@' + user.username : 'нет username'
    await supportMailTransporter.sendMail({
      from: 'ZENVEX Support <' + SMTP_USER + '>',
      to: SUPPORT_EMAIL,
      subject: 'Новое обращение ZENVEX #' + id,
      text: [
        'Новое обращение в поддержку ZENVEX',
        'Номер: #' + id,
        'Источник: ' + source,
        'Пользователь: ' + (user.first_name || 'Без имени') + ' (' + username + ')',
        'Telegram ID: ' + user.id,
        '',
        'Сообщение:',
        message
      ].join('\n')
    })
    return true
  } catch (error) {
    console.error('SUPPORT_EMAIL_SEND_FAILED:', error.message)
    return false
  }
}

function validateTelegramInitData(initData) {
  if (typeof initData !== 'string' || !initData) throw new Error('Missing Telegram initData')
  const params = new URLSearchParams(initData)
  const receivedHash = params.get('hash')
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) throw new Error('Invalid Telegram signature')
  params.delete('hash')
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + '=' + value).join('\n')
  const secretKey = createHmac('sha256', 'WebAppData').update(TOKEN).digest()
  const calculatedHash = createHmac('sha256', secretKey).update(dataCheckString).digest()
  const received = Buffer.from(receivedHash, 'hex')
  if (received.length !== calculatedHash.length || !timingSafeEqual(received, calculatedHash)) throw new Error('Invalid Telegram signature')
  const authDate = Number(params.get('auth_date'))
  const now = Math.floor(Date.now() / 1000)
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > 86400) throw new Error('Telegram session expired')
  const userRaw = params.get('user')
  if (!userRaw) throw new Error('Telegram user is missing')
  const user = JSON.parse(userRaw)
  if (!Number.isSafeInteger(user.id)) throw new Error('Invalid Telegram user')
  return { id: String(user.id), first_name: String(user.first_name || ''), username: user.username || null, photo_url: user.photo_url || null, auth_date: authDate }
}

async function readBody(req, maxBytes = 30000) {
  let raw = ''
  for await (const chunk of req) { raw += chunk; if (raw.length > maxBytes) throw new Error('Request too large') }
  return JSON.parse(raw || '{}')
}
function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data))
}
function decimalToAtomic6(value, field = 'AMOUNT') {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim()
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error(field + '_INVALID_PRECISION')
  const [whole, fraction = ''] = raw.split('.')
  return BigInt(whole) * 1000000n + BigInt((fraction + '000000').slice(0, 6))
}
function atomic6ToNumber(value) {
  const atomic = BigInt(value)
  const whole = atomic / 1000000n
  const fraction = String(atomic % 1000000n).padStart(6, '0')
  return Number(whole.toString() + '.' + fraction)
}
async function assertSellOfferCapacity(client, telegramId, available, excludeOfferId = null) {
  const ledgerMode = LEDGER_MODE
  let balanceAtomic = 0n
  if (ledgerMode) {
    await client.query('INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[telegramId])
    const account = await client.query('SELECT available::text AS balance FROM ex24_ledger_accounts WHERE telegram_id=$1 FOR UPDATE',[telegramId])
    balanceAtomic = decimalToAtomic6(account.rows[0]?.balance || '0')
  } else {
    await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[telegramId])
    const account = await client.query('SELECT test_balance::text AS balance FROM ex24_wallet_accounts WHERE telegram_id=$1 FOR UPDATE',[telegramId])
    balanceAtomic = decimalToAtomic6(account.rows[0]?.balance || '0')
  }
  const params = [telegramId]
  let exclusion = ''
  if (excludeOfferId !== null) { params.push(excludeOfferId); exclusion = ' AND id<>$2' }
  const commitments = await client.query(
    `SELECT COALESCE(SUM(available_amount),0)::text AS amount FROM ex24_offers
     WHERE owner_id=$1 AND side='sell' AND status='active' AND deleted_at IS NULL${exclusion}`, params
  )
  const advertisedAtomic = decimalToAtomic6(commitments.rows[0]?.amount || '0')
  const requestedAtomic = decimalToAtomic6(available)
  const maxAtomic = balanceAtomic > advertisedAtomic ? balanceAtomic - advertisedAtomic : 0n
  if (requestedAtomic > maxAtomic) {
    const error = new Error('INSUFFICIENT_OFFER_BALANCE')
    error.availableBalance = atomic6ToNumber(balanceAtomic)
    error.alreadyAdvertised = atomic6ToNumber(advertisedAtomic)
    error.maxOffer = atomic6ToNumber(maxAtomic)
    throw error
  }
}
async function authenticate(req) {
  const initData = req.headers['x-telegram-init-data']
  const user = validateTelegramInitData(initData)
  if (OWNER_ONLY && !ALLOWED_TELEGRAM_IDS.has(String(user.id))) throw new Error('OWNER_ONLY_ACCESS')
  if (!pool) return { ...user, role: user.id === OWNER_ID ? 'superadmin' : 'user', phone: null, databaseReady: false }
  const result = await pool.query(
    `INSERT INTO ex24_users (telegram_id, first_name, username, role, referral_code, uid)
     VALUES ($1,$2,$3,$4,$5,CASE WHEN $1=$6 THEN 1 ELSE ex24_generate_uid() END)
     ON CONFLICT (telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name, username=EXCLUDED.username,
       referral_code=COALESCE(ex24_users.referral_code,EXCLUDED.referral_code),
       uid=CASE WHEN ex24_users.telegram_id=$1 AND $1=$6 THEN 1 ELSE ex24_users.uid END,
       role=CASE WHEN ex24_users.telegram_id=$1 AND $4='superadmin' THEN 'superadmin' ELSE ex24_users.role END,
       updated_at=now()
     RETURNING telegram_id, uid, first_name, username, phone, role, referral_code, verified_maker_override, avatar_key, avatar_image`,
    [user.id, user.first_name, user.username, user.id === OWNER_ID ? 'superadmin' : 'user', 'ZVX' + user.id.slice(-6), OWNER_ID]
  )
  if (user.id === OWNER_ID) await pool.query('UPDATE ex24_users SET verified_maker_override=TRUE, level_override=NULL WHERE telegram_id=$1',[user.id])
  const saved = result.rows[0]
  if (user.id === OWNER_ID) saved.verified_maker_override = true
  return { ...user, ...saved, id: saved.telegram_id, databaseReady: true }
}
async function handleUpdate(update) {
  const message = update.message
  if (!message?.chat?.id) return
  // EX24 does not collect or require phone numbers. Ignore shared contacts.
  if (!message.text) return
  const text = message.text.trim()
  if (text === '/admin' || text.startsWith('/admin ' ) || text.startsWith('/admin@')) {
    console.log('ZENVEX_ADMIN_COMMAND_RECEIVED', JSON.stringify({
      owner: String(message.from?.id) === OWNER_ID,
      ownerOnly: OWNER_ONLY,
      allowed: ALLOWED_TELEGRAM_IDS.has(String(message.from?.id)),
      database: Boolean(pool)
    }))
  }
  if (text === '/id') {
    await telegram('sendMessage', { chat_id: message.chat.id, text: 'Твой Telegram ID: ' + String(message.from.id) + '\nПередай его владельцу для добавления в тестовый доступ.' })
    return
  }
  if (OWNER_ONLY && !ALLOWED_TELEGRAM_IDS.has(String(message.from?.id))) {
    await telegram('sendMessage', { chat_id: message.chat.id, text: 'Тестовый бот ZENVEX доступен только разрешённым тестовым аккаунтам.' })
    return
  }
  if (text.startsWith('/admin')) {
    if (String(message.from.id) !== OWNER_ID) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Панель доступна только главному администратору.' })
      return
    }
    if (!pool) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'База данных сейчас недоступна.' })
      return
    }
    const parts = text.split(/\s+/)
    const action = parts[1] || 'menu'
    const keyboard = { keyboard: [[{text:'/admin stats'},{text:'/admin users'}],[{text:'/admin reviews'},{text:'/admin close'}]], resize_keyboard:true, is_persistent:true }
    if (action === 'menu') {
      await telegram('sendMessage', { chat_id:message.chat.id, text:'🛡 ZENVEX · ПАНЕЛЬ ВЛАДЕЛЬЦА\n\nВыберите действие:\n📊 Статистика — /admin stats\n👥 Пользователи и роли — /admin users\n⭐ Отзывы — /admin reviews\n\nНазначить администратора: /grantadmin TELEGRAM_ID\nГалочка и уровень: /admin verify UID on|off · /admin level UID уровень|auto', reply_markup:keyboard })
      return
    }
    if (action === 'close') {
      await telegram('sendMessage', { chat_id:message.chat.id, text:'Панель администратора скрыта.', reply_markup:{remove_keyboard:true} })
      return
    }
    if (action === 'stats') {
      const [users,offers,orders,completed] = await Promise.all([
        pool.query('SELECT COUNT(*)::int AS n FROM ex24_users'),
        pool.query("SELECT COUNT(*)::int AS n FROM ex24_offers WHERE status='active' AND deleted_at IS NULL"),
        pool.query('SELECT COUNT(*)::int AS n FROM ex24_orders'),
        pool.query("SELECT COUNT(*)::int AS n,COALESCE(SUM(amount*price),0)::numeric(24,2) AS turnover FROM ex24_orders WHERE status='completed'")
      ])
      await telegram('sendMessage',{chat_id:message.chat.id,text:'📊 ZENVEX · СТАТИСТИКА\n\nПользователей: '+users.rows[0].n+'\nАктивных объявлений: '+offers.rows[0].n+'\nВсего ордеров: '+orders.rows[0].n+'\nЗавершённых сделок: '+completed.rows[0].n+'\nЗавершённый оборот: '+Number(completed.rows[0].turnover||0).toLocaleString('ru-RU')+' ₽',reply_markup:keyboard})
      return
    }
    if (action === 'users') {
      const result = await pool.query("SELECT uid,telegram_id,first_name,role,verified_maker_override FROM ex24_users ORDER BY created_at DESC LIMIT 12")
      const lines = result.rows.map(u=>'UID '+u.uid+' · '+(u.first_name||'Пользователь')+' · '+u.role+' · '+(u.verified_maker_override?'галочка вручную':'авто/нет')+'\nTG: '+u.telegram_id)
      await telegram('sendMessage',{chat_id:message.chat.id,text:'👥 ПОСЛЕДНИЕ ПОЛЬЗОВАТЕЛИ\n\n'+(lines.join('\n\n')||'Пользователей пока нет.'),reply_markup:keyboard})
      return
    }
    if (action === 'reviews') {
      const targetUid=parts[2]&&/^\d{1,20}$/.test(parts[2])?Number(parts[2]):null
      const target=targetUid?await pool.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid]):null
      if(targetUid&&!target?.rowCount){await telegram('sendMessage',{chat_id:message.chat.id,text:'Пользователь с таким UID не найден.',reply_markup:keyboard});return}
      const result=await pool.query(`SELECT r.id,r.score,r.comment,r.order_id,r.created_at,u.uid AS rated_uid,u.first_name AS rated_name,
        CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(a.first_name,a.username,'Участник') END AS author
        FROM ex24_order_ratings r
        JOIN ex24_users u ON u.telegram_id=r.rated_user_id
        JOIN ex24_users a ON a.telegram_id=r.rater_id
        WHERE r.deleted_at IS NULL AND ($1::text IS NULL OR r.rated_user_id=$1)
        ORDER BY r.created_at DESC LIMIT 15`,[target?.rows[0]?.telegram_id||null])
      const lines=result.rows.map(r=>'#'+r.id+' · '+r.score+'/5 · UID '+r.rated_uid+' '+(r.rated_name||'Пользователь')+'\nАвтор: '+r.author+' · ордер #'+r.order_id+'\n'+(String(r.comment||'').trim()||'Без комментария')+'\nУдалить: /admin review_delete '+r.id)
      await telegram('sendMessage',{chat_id:message.chat.id,text:'⭐ ZENVEX · ОТЗЫВЫ'+(target?' · UID '+targetUid:'')+'\n\n'+(lines.join('\n\n')||'Отзывов пока нет.'),reply_markup:keyboard})
      return
    }
    if (action === 'review_delete') {
      const reviewId=parts[2]
      if(!/^\d+$/.test(reviewId||'')){await telegram('sendMessage',{chat_id:message.chat.id,text:'Формат: /admin review_delete ID\nСначала откройте /admin reviews.',reply_markup:keyboard});return}
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_order_ratings WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[reviewId])
        if(!found.rowCount){await client.query('ROLLBACK');await telegram('sendMessage',{chat_id:message.chat.id,text:'Отзыв не найден или уже удалён.',reply_markup:keyboard});return}
        const review=found.rows[0]
        await client.query('UPDATE ex24_order_ratings SET deleted_at=now() WHERE id=$1',[review.id])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'review_deleted',String(review.id),JSON.stringify({rated_user_id:review.rated_user_id,rater_id:review.rater_id,order_id:review.order_id,score:review.score,comment:review.comment,source:'telegram_admin'})])
        const summary=await client.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS rating_average,COUNT(*)::int AS rating_count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[review.rated_user_id])
        const target=await client.query('SELECT uid,first_name FROM ex24_users WHERE telegram_id=$1',[review.rated_user_id])
        await client.query('COMMIT')
        await telegram('sendMessage',{chat_id:message.chat.id,text:'✅ Отзыв #'+review.id+' удалён.\nПользователь: '+(target.rows[0]?.first_name||'Пользователь')+' · UID '+(target.rows[0]?.uid||'—')+'\nНовый рейтинг: '+Number(summary.rows[0]?.rating_average||0).toFixed(2)+' · отзывов: '+Number(summary.rows[0]?.rating_count||0),reply_markup:keyboard})
      } catch(error) {await client.query('ROLLBACK');throw error} finally {client.release()}
      return
    }
    if (action === 'verify' || action === 'level' || action === 'role') {
      const target = parts[2], value = parts.slice(3).join(' ').trim()
      if (!target || !/^\d{1,20}$/.test(target) || !value) {
        const usage = action==='verify' ? '/admin verify UID on|off' : action==='level' ? '/admin level UID Новичок|Опытный|Эксперт|VIP|auto' : '/admin role UID user|operator'
        await telegram('sendMessage',{chat_id:message.chat.id,text:'Формат: '+usage+'\nUID или Telegram ID можно посмотреть в разделе пользователей.',reply_markup:keyboard})
        return
      }
      const found = await pool.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 OR telegram_id=$2 LIMIT 1',[Number(target),target])
      if (!found.rowCount) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Пользователь с таким UID/Telegram ID не найден.',reply_markup:keyboard}); return }
      const targetId = found.rows[0].telegram_id
      if (action === 'verify') {
        if (!['on','off'].includes(value.toLowerCase())) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Используйте on или off.',reply_markup:keyboard}); return }
        const enabled = value.toLowerCase()==='on'
        if (targetId===OWNER_ID && !enabled) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Галочку владельца нельзя отключить.',reply_markup:keyboard}); return }
        await pool.query('UPDATE ex24_users SET verified_maker_override=$1,updated_at=now() WHERE telegram_id=$2',[enabled,targetId])
        await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'verified_maker_changed',targetId,JSON.stringify({verified_maker:enabled,source:'telegram_admin'})])
        await telegram('sendMessage',{chat_id:message.chat.id,text:(enabled?'☑️ Галочка выдана':'Галочка вручную снята')+'\n'+found.rows[0].first_name+' · UID '+found.rows[0].uid+'\nАвтоматическая галочка за 25 активных приглашённых сохраняет приоритет.',reply_markup:keyboard})
        return
      }
      if (action === 'level') {
        const level = value.toLowerCase()==='auto' ? null : value
        if (level!==null && !['Новичок','Опытный','Эксперт','VIP'].includes(level)) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Допустимо: Новичок, Опытный, Эксперт, VIP или auto.',reply_markup:keyboard}); return }
        await pool.query('UPDATE ex24_users SET level_override=$1,updated_at=now() WHERE telegram_id=$2',[level,targetId])
        await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'level_changed',targetId,JSON.stringify({level,source:'telegram_admin'})])
        await telegram('sendMessage',{chat_id:message.chat.id,text:level?'Уровень назначен: '+level:'Возвращён автоматический уровень.',reply_markup:keyboard})
        return
      }
      if (!['user','operator'].includes(value)) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Через эту команду доступны роли user или operator. Для администратора используйте /grantadmin TELEGRAM_ID.',reply_markup:keyboard}); return }
      if (targetId===OWNER_ID) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Роль владельца изменить нельзя.',reply_markup:keyboard}); return }
      await pool.query('UPDATE ex24_users SET role=$1,updated_at=now() WHERE telegram_id=$2',[value,targetId])
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'role_changed',targetId,JSON.stringify({role:value,source:'telegram_admin'})])
      await telegram('sendMessage',{chat_id:message.chat.id,text:'Роль пользователя обновлена: '+value,reply_markup:keyboard})
      return
    }
    await telegram('sendMessage',{chat_id:message.chat.id,text:'Неизвестный раздел. Отправьте /admin для меню.',reply_markup:keyboard})
    return
  }
  if (text.startsWith('/grantadmin')) {
    if (String(message.from.id) !== OWNER_ID) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Команда доступна только владельцу проекта.' })
      return
    }
    const targetId = text.split(/\s+/)[1]
    if (!/^\d{5,20}$/.test(targetId || '')) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Формат: /grantadmin TELEGRAM_ID' })
      return
    }
    if (targetId === OWNER_ID) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Нельзя менять постоянную роль владельца.' })
      return
    }
    const changed = await pool.query("UPDATE ex24_users u SET role='admin', uid=COALESCE((SELECT n FROM generate_series(2,10) n WHERE NOT EXISTS (SELECT 1 FROM ex24_users x WHERE x.uid=n AND x.telegram_id<>u.telegram_id) ORDER BY n LIMIT 1),ex24_generate_uid()), updated_at=now() WHERE telegram_id=$1 RETURNING telegram_id, first_name, uid", [targetId])
    await telegram('sendMessage', { chat_id: message.chat.id, text: changed.rowCount ? 'Права администратора выданы: ' + changed.rows[0].first_name + ' (' + targetId + ')' : 'Пользователь не найден. Пусть сначала запустит бота командой /start.' })
    return
  }
  if (text.startsWith('/reply')) {
    if (String(message.from.id)!==OWNER_ID) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Команда доступна только поддержке.'}); return }
    const match=text.match(/^\/reply\s+(\S+)\s+([\s\S]+)$/)
    if(!match){await telegram('sendMessage',{chat_id:message.chat.id,text:'Формат: /reply TELEGRAM_ID_ИЛИ_@USERNAME текст ответа'});return}
    const target=match[1].replace(/^@/,'')
    const found=await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1 OR lower(username)=lower($2) LIMIT 1',[/^\d{5,20}$/.test(target)?target:'',target])
    if(!found.rows.length){await telegram('sendMessage',{chat_id:message.chat.id,text:'Пользователь не найден. Он должен хотя бы раз запустить бота.'});return}
    const recipient=found.rows[0], reply=match[2].trim()
    await telegram('sendMessage',{chat_id:recipient.telegram_id,text:'💬 Поддержка ZENVEX:\n\n'+reply})
    await pool.query("INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,'out',$2)",[recipient.telegram_id,reply])
    await telegram('sendMessage',{chat_id:message.chat.id,text:'Ответ отправлен: '+recipient.first_name+' ('+recipient.telegram_id+')'})
    return
  }
  if (text.startsWith('/start')) {
    if (pool && message.from?.id) {
      const referralCode = text.split(' ')[1]?.slice(0,40) || null
      const telegramId = String(message.from.id)
      await pool.query(
        `INSERT INTO ex24_users (telegram_id,first_name,username,referral_code,referred_by)
         VALUES ($1,$2,$3,$4,(SELECT telegram_id FROM ex24_users WHERE referral_code=$5 AND telegram_id<>$1 LIMIT 1))
         ON CONFLICT (telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name, username=EXCLUDED.username,
         referred_by=COALESCE(ex24_users.referred_by,EXCLUDED.referred_by), updated_at=now()`,
        [telegramId,String(message.from.first_name||''),message.from.username||null,'ZVX'+telegramId.slice(-6),referralCode]
      )
    }
    await telegram('sendMessage', {
      chat_id: message.chat.id,
      text: '🔷 ZVX P2P — биржа цифровых активов\n\nДобро пожаловать на ZVX P2P!\n\nZVX P2P — полноценная мини-биржа цифровых активов с собственным P2P-маркетплейсом. Покупайте и продавайте USDT за RUB, создавайте объявления, управляйте сделками и ордерами, взаимодействуйте с другими участниками и используйте инструменты платформы в одном удобном приложении.\n\nПочему выбирают нас:\n\n🔹 Анонимность и конфиденциальность\n🔹 Без обязательного KYC\n🔹 Полноценная P2P-платформа\n🔹 Удобный интерфейс и быстрый доступ к сделкам\n🔹 Рейтинг и отзывы участников\n🔹 Система ордеров и сопровождение сделок\n\n🤝 Всё необходимое для P2P-обмена — в одном месте\n\n📝 Зарегистрируйтесь на платформе, чтобы получить доступ ко всем возможностям ZVX P2P',
      reply_markup: { inline_keyboard: [[{ text: 'Открыть ZENVEX', web_app: { url: APP_URL } }]] }
    })
    return
  }
  if (pool && String(message.from.id)!==OWNER_ID) {
    const telegramId=String(message.from.id)
    const saved=await pool.query(`INSERT INTO ex24_users (telegram_id,first_name,username,referral_code)
      VALUES ($1,$2,$3,$4) ON CONFLICT (telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name,username=EXCLUDED.username,updated_at=now()
      RETURNING telegram_id`,[telegramId,String(message.from.first_name||''),message.from.username||null,'ZVX'+telegramId.slice(-6)])
    const inserted=await pool.query("INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,'in',$2) RETURNING id",[telegramId,text.slice(0,3000)])
    await notifySupportEmail({ id: inserted.rows[0].id, user: { id: telegramId, first_name: String(message.from.first_name || ''), username: message.from.username || null }, message: text.slice(0,3000), source: 'Telegram bot' })
    await telegram('sendMessage',{chat_id:OWNER_ID,text:'Сообщение в поддержку ZENVEX #'+inserted.rows[0].id+'\nОт: '+String(message.from.first_name||'')+' ('+(message.from.username?'@'+message.from.username:'нет username')+')\nTelegram ID: '+telegramId+'\n\n'+text.slice(0,3000)+'\n\nОтвет: /reply '+telegramId+' текст'})
  }
}

async function route(req, res) {
  const origin = req.headers.origin
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { ok: false, code: 'ORIGIN_NOT_ALLOWED' })
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Telegram-Init-Data')
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true, service: 'ex24-telegram-api', database: pool ? 'configured' : 'missing' })
  if (req.method === 'POST' && req.url === '/api/auth') {
    try {
      const body = await readBody(req)
      const user = validateTelegramInitData(body.initData)
      const saved = pool ? await authenticate({ headers: { 'x-telegram-init-data': body.initData } }) : { ...user, role: user.id === OWNER_ID ? 'superadmin' : 'user', phone: null, databaseReady: false }
      return send(res, 200, { ok: true, user: saved })
    } catch (error) {
      const message = String(error?.message || '')
      const code = message.includes('signature') ? 'INVALID_SIGNATURE' : message.includes('expired') ? 'SESSION_EXPIRED' : message.includes('DATABASE') ? 'DATABASE_NOT_CONFIGURED' : 'AUTH_REQUEST_INVALID'
      return send(res, 401, { ok: false, code })
    }
  }
  if (req.method === 'GET' && req.url === '/api/network/shasta') {
    try {
      const response = await fetch('https://api.shasta.trongrid.io/wallet/getnowblock', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        signal: AbortSignal.timeout(8000)
      })
      if (!response.ok) throw new Error('TRONGRID_HTTP_' + response.status)
      const block = await response.json()
      const number = Number(block?.block_header?.raw_data?.number)
      const timestamp = Number(block?.block_header?.raw_data?.timestamp)
      if (!Number.isSafeInteger(number) || number < 1) throw new Error('INVALID_SHASTA_BLOCK')
      return send(res, 200, { ok: true, network: 'TRON_SHASTA', chain: 'Shasta testnet', explorer: 'https://shasta.tronscan.org', block_number: number, block_timestamp: Number.isFinite(timestamp) ? timestamp : null, checked_at: new Date().toISOString(), mode: 'READ_ONLY' })
    } catch (error) {
      console.error('SHASTA_STATUS_ERROR', error.message)
      return send(res, 503, { ok: false, network: 'TRON_SHASTA', code: 'SHASTA_UNAVAILABLE' })
    }
  }
  if (!req.url.startsWith('/api/')) return send(res, 404, { ok: false, error: 'Not found' })
  if (!pool) return send(res, 503, { ok: false, code: 'DATABASE_NOT_CONFIGURED' })
  try {
    const user = await authenticate(req)
    if (req.method === 'GET' && req.url === '/api/me') return send(res, 200, { ok: true, user })
    if (req.method === 'POST' && req.url === '/api/profile/avatar') {
      const body=await readBody(req,900000), avatarImage=body.avatar_image;
      if (avatarImage !== null && (typeof avatarImage !== 'string' || avatarImage.length > 850000 || !(avatarImage.startsWith('data:image/jpeg;base64,') && /^[A-Za-z0-9+/]+=*$/.test(avatarImage.slice(23))))) return send(res,400,{ok:false,code:'INVALID_AVATAR_IMAGE',message:'Изображение слишком большое или имеет неподдерживаемый формат'});
      const saved=await pool.query('UPDATE ex24_users SET avatar_image=$2,updated_at=now() WHERE telegram_id=$1 RETURNING avatar_image',[user.id,avatarImage]);
      return send(res,200,{ok:true,avatar_image:saved.rows[0].avatar_image});
    }
    
    const publicUidProfileMatch = req.url.match(/^\/api\/users\/uid\/(\d+)$/)
    if (req.method === 'GET' && publicUidProfileMatch) {
      const target = await pool.query('SELECT telegram_id,uid,first_name,username,created_at,verified_maker_override,community_badge_override,elite_badge_override,avatar_key,avatar_image FROM ex24_users WHERE uid=$1 LIMIT 1',[publicUidProfileMatch[1]])
      if (!target.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND',message:'Пользователь не найден'})
      const telegramId=target.rows[0].telegram_id
      const [activity,rating,offers,referrals,reviews]=await Promise.all([
        pool.query("SELECT COUNT(*)::int AS total_orders,COUNT(*) FILTER (WHERE status='completed')::int AS completed_orders FROM ex24_orders WHERE buyer_id=$1 OR seller_id=$1",[telegramId]),
        pool.query("SELECT COALESCE(AVG(score),0)::numeric(3,2) AS rating_average,COUNT(*)::int AS rating_count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL",[telegramId]),
        pool.query("SELECT COUNT(*)::int AS active_offers FROM ex24_offers WHERE owner_id=$1 AND status='active' AND deleted_at IS NULL",[telegramId]),
        pool.query("SELECT COUNT(*)::int AS active_referrals FROM ex24_users ref WHERE ref.referred_by=$1 AND EXISTS(SELECT 1 FROM ex24_offers ro WHERE ro.owner_id=ref.telegram_id AND ro.deleted_at IS NULL) AND EXISTS(SELECT 1 FROM ex24_orders rr WHERE rr.status='completed' AND (rr.buyer_id=ref.telegram_id OR rr.seller_id=ref.telegram_id) AND rr.amount*rr.price>0)",[telegramId]),
        pool.query("SELECT r.id,r.score,r.comment,r.created_at,r.order_id,CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(u.first_name,u.username,'Участник') END AS rater_name,CASE WHEN r.is_anonymous THEN NULL ELSE u.username END AS rater_username,r.is_anonymous FROM ex24_order_ratings r JOIN ex24_users u ON u.telegram_id=r.rater_id WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC LIMIT 100",[telegramId])
      ])
      const total=Number(activity.rows[0]?.total_orders||0),completed=Number(activity.rows[0]?.completed_orders||0)
      const activeReferrals=Number(referrals.rows[0]?.active_referrals||0)
      return send(res,200,{ok:true,profile:{
        uid:Number(target.rows[0].uid),first_name:target.rows[0].first_name,username:target.rows[0].username,avatar_key:target.rows[0].avatar_key,avatar_image:target.rows[0].avatar_image,
        created_at:target.rows[0].created_at,verified_maker:false,community_badge:!!target.rows[0].community_badge_override||activeReferrals>=25,elite_badge:!!target.rows[0].elite_badge_override,
        total_orders:total,completed_orders:completed,completion_rate:total?Math.round(completed*1000/total)/10:0,
        rating_average:Number(rating.rows[0]?.rating_average||0),rating_count:Number(rating.rows[0]?.rating_count||0),
        active_offers:Number(offers.rows[0]?.active_offers||0),reviews:reviews.rows
      }})
    }
    if(req.method==='GET'&&req.url==='/api/favorites') {
      const result=await pool.query("SELECT u.uid,u.telegram_id,u.first_name,u.username,u.verified_maker_override,u.role,f.created_at,COALESCE(s.rating_average,0)::numeric(3,2) AS rating_average,COALESCE(s.rating_count,0)::int AS rating_count,COALESCE(s.completed_orders,0)::int AS completed_orders FROM ex24_favorite_makers f JOIN ex24_users u ON u.telegram_id=f.maker_id LEFT JOIN LATERAL (SELECT AVG(score) AS rating_average,COUNT(*) AS rating_count,(SELECT COUNT(*) FROM ex24_orders eo WHERE eo.status='completed' AND (eo.buyer_id=u.telegram_id OR eo.seller_id=u.telegram_id)) AS completed_orders FROM ex24_order_ratings WHERE rated_user_id=u.telegram_id AND deleted_at IS NULL) s ON true WHERE f.owner_id=$1 ORDER BY f.created_at DESC",[user.id]);
      return send(res,200,{ok:true,favorites:result.rows});
    }
    if(req.method==='POST'&&req.url==='/api/favorites') {
      const body=await readBody(req),uid=Number(body.uid),favorite=body.favorite!==false;
      if(!Number.isSafeInteger(uid)||uid<1)return send(res,400,{ok:false,code:'INVALID_UID'});
      const target=await pool.query('SELECT telegram_id,uid FROM ex24_users WHERE uid=$1 LIMIT 1',[uid]);
      if(!target.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'});
      if(target.rows[0].telegram_id===user.id)return send(res,400,{ok:false,code:'CANNOT_FAVORITE_SELF'});
      if(favorite) await pool.query('INSERT INTO ex24_favorite_makers(owner_id,maker_id) VALUES($1,$2) ON CONFLICT(owner_id,maker_id) DO NOTHING',[user.id,target.rows[0].telegram_id]);
      else await pool.query('DELETE FROM ex24_favorite_makers WHERE owner_id=$1 AND maker_id=$2',[user.id,target.rows[0].telegram_id]);
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,favorite?'maker_favorited':'maker_unfavorited',target.rows[0].telegram_id,JSON.stringify({uid})]);
      return send(res,200,{ok:true,favorite,uid});
    }
    if (req.method === 'GET' && req.url.startsWith('/api/notifications')) {
      const url=new URL(req.url,'http://localhost'), limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')||60)));
      const [items,unread]=await Promise.all([
        pool.query('SELECT id,type,title,body,reference,read_at,created_at FROM ex24_notifications WHERE telegram_id=$1 ORDER BY id DESC LIMIT $2',[user.id,limit]),
        pool.query('SELECT COUNT(*)::int AS count FROM ex24_notifications WHERE telegram_id=$1 AND read_at IS NULL',[user.id])
      ]);
      return send(res,200,{ok:true,notifications:items.rows,unread_count:unread.rows[0].count});
    }
    if (req.method === 'POST' && req.url === '/api/notifications/read') {
      const body=await readBody(req), ids=Array.isArray(body.ids)?body.ids.map(Number).filter(x=>Number.isSafeInteger(x)&&x>0):[];
      if(ids.length) await pool.query('UPDATE ex24_notifications SET read_at=COALESCE(read_at,now()) WHERE telegram_id=$1 AND id=ANY($2::bigint[])',[user.id,ids]);
      else await pool.query('UPDATE ex24_notifications SET read_at=COALESCE(read_at,now()) WHERE telegram_id=$1',[user.id]);
      const unread=await pool.query('SELECT COUNT(*)::int AS count FROM ex24_notifications WHERE telegram_id=$1 AND read_at IS NULL',[user.id]);
      return send(res,200,{ok:true,unread_count:unread.rows[0].count});
    }

    if (req.method === 'GET' && req.url === '/api/wallet') {
      const ledgerMode=LEDGER_MODE;
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED',message:'Кошелёк временно недоступен: защищённый реестр ещё не включён.'});
      if(ledgerMode) {
        const [account,escrow,profile,history]=await Promise.all([
          pool.query('SELECT available::text,held::text FROM ex24_ledger_accounts WHERE telegram_id=$1',[user.id]),
          pool.query("SELECT COALESCE(SUM(escrow_amount),0)::text AS in_orders FROM ex24_orders WHERE seller_id=$1 AND escrow_status='held' AND escrow_provider='ledger_v1'",[user.id]),
          pool.query('SELECT uid FROM ex24_users WHERE telegram_id=$1',[user.id]),
          pool.query("SELECT id,kind,abs(available_delta)::text AS amount,CASE WHEN kind='p2p_fee' THEN 'Комиссия биржи · ордер №'||COALESCE(metadata->>'order_id','') WHEN kind IN ('deposit','deposit_credit') THEN 'Пополнение USDT' WHEN kind LIKE 'withdrawal%' THEN 'Вывод USDT' WHEN kind LIKE 'internal_transfer%' THEN 'Внутренний перевод' WHEN kind='p2p_release' THEN 'Зачисление по P2P-ордеру' WHEN kind='p2p_refund' THEN 'Возврат по P2P-ордеру' ELSE 'Операция кошелька' END AS note,created_at FROM ex24_ledger_entries WHERE telegram_id=$1 AND available_delta<>0 ORDER BY created_at DESC,id DESC LIMIT 50",[user.id])
        ]);
        const available=account.rows[0]?.available||'0.000000';
        const held=account.rows[0]?.held||'0.000000';
        const inOrders=escrow.rows[0]?.in_orders||'0.000000';
        return send(res,200,{ok:true,ledger_mode:true,network:'TRON_MAINNET',asset:'USDT',uid:profile.rows[0]?.uid,balance:available,available_balance:available,in_orders:inOrders,held_balance:held,total_balance:(Number(available)+Number(held)).toFixed(6),transactions:history.rows});
      }
      await pool.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[user.id])
      const [account, history, escrow] = await Promise.all([
        pool.query('SELECT w.test_balance::text AS test_balance,u.uid FROM ex24_wallet_accounts w JOIN ex24_users u ON u.telegram_id=w.telegram_id WHERE w.telegram_id=$1',[user.id]),
        pool.query('SELECT id,kind,amount::text AS amount,status,destination,note,created_at FROM ex24_wallet_transactions WHERE telegram_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50',[user.id]),
        pool.query("SELECT COALESCE(SUM(escrow_amount),0)::text AS in_orders FROM ex24_orders WHERE seller_id=$1 AND escrow_status='held' AND escrow_provider='legacy_test'",[user.id])
      ])
      const available = Number(account.rows[0]?.test_balance||0)
      const inOrders = Number(escrow.rows[0]?.in_orders||0)
      return send(res,200,{ok:true,ledger_mode:false,network:'SIMULATOR',asset:'TEST USDT',uid:account.rows[0]?.uid,balance:available.toFixed(6),available_balance:available.toFixed(6),in_orders:inOrders.toFixed(6),total_balance:(available+inOrders).toFixed(6),transactions:history.rows})
    }
    const withdrawalSchemaReady = async () => {
      const result = await pool.query("SELECT to_regclass('public.ex24_withdrawal_requests') IS NOT NULL AS ready")
      return result.rows[0]?.ready === true
    }
    const withdrawalsPath = new URL(req.url,'http://localhost').pathname
    if (req.method === 'GET' && req.url === '/api/wallet/withdrawals') {
      if (!LEDGER_MODE || TEST_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if (!await withdrawalSchemaReady()) return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const result = await pool.query(
        'SELECT id,network,asset,address,amount::text,service_fee::text,total_debit::text,status,txid,failure_code,requested_at,reviewed_at,broadcast_at,completed_at,confirmation_count FROM ex24_withdrawal_requests WHERE telegram_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 50',
        [user.id]
      )
      return send(res,200,{ok:true,withdrawals:result.rows})
    }
    if (req.method === 'POST' && req.url === '/api/wallet/withdrawals') {
      if (!LEDGER_MODE || TEST_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if (!await withdrawalSchemaReady()) return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const b = await readBody(req)
      const idempotencyKey = String(b.idempotency_key || '')
      if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) return send(res,400,{ok:false,code:'IDEMPOTENCY_KEY_INVALID'})
      const serviceFee = process.env.EX24_WITHDRAWAL_SERVICE_FEE_USDT || '0'
      try {
        const result = await reserveWithdrawal(pool,{
          telegramId:user.id,
          network:'TRON',
          address:String(b.address || '').trim(),
          amount:String(b.amount ?? ''),
          serviceFee,
          idempotencyKey,
          limits:{
            minAmount:process.env.EX24_WITHDRAWAL_MIN_USDT || '1',
            maxAmount:process.env.EX24_WITHDRAWAL_MAX_USDT || '100000'
          }
        })
        return send(res,result.duplicate?200:201,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_REQUEST_FAILED')
        const status=code==='INSUFFICIENT_AVAILABLE_BALANCE'?409:
          code.includes('INVALID')||code.includes('PRECISION')||code.includes('UNSUPPORTED')||code.includes('MINIMUM')||code.includes('MAXIMUM')?400:409
        return send(res,status,{ok:false,code})
      }
    }
    const cancelWithdrawalMatch=withdrawalsPath.match(new RegExp('^/api/wallet/withdrawals/(\\d+)/cancel$'))
    if(req.method==='POST'&&cancelWithdrawalMatch) {
      if(!LEDGER_MODE||TEST_MODE)return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const owned=await pool.query('SELECT id FROM ex24_withdrawal_requests WHERE id=$1 AND telegram_id=$2',[cancelWithdrawalMatch[1],user.id])
      if(!owned.rowCount)return send(res,404,{ok:false,code:'WITHDRAWAL_NOT_FOUND'})
      try {
        const result=await releaseWithdrawal(pool,{withdrawalId:cancelWithdrawalMatch[1],actorId:user.id,reason:'user_cancelled',targetStatus:'cancelled'})
        return send(res,200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_CANCEL_FAILED')
        return send(res,409,{ok:false,code})
      }
    }
    if(req.method==='GET'&&req.url==='/api/admin/withdrawals') {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const result=await pool.query(
        'SELECT w.id,w.telegram_id,u.uid,u.first_name,w.network,w.asset,w.address,w.amount::text,w.service_fee::text,w.total_debit::text,w.status,w.txid,w.failure_code,w.requested_at,w.reviewed_at,w.broadcast_at,w.confirmation_count FROM ex24_withdrawal_requests w JOIN ex24_users u ON u.telegram_id=w.telegram_id ORDER BY CASE w.status WHEN \'requested\' THEN 0 WHEN \'reviewing\' THEN 1 WHEN \'approved\' THEN 2 ELSE 3 END,w.requested_at ASC LIMIT 200'
      )
      return send(res,200,{ok:true,withdrawals:result.rows})
    }
    const adminWithdrawalReviewMatch=withdrawalsPath.match(new RegExp('^/api/admin/withdrawals/(\\d+)/(review|approve|reject)$'))
    if(req.method==='POST'&&adminWithdrawalReviewMatch) {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const [,withdrawalId,action]=adminWithdrawalReviewMatch
      try {
        if(action==='reject') {
          const result=await releaseWithdrawal(pool,{withdrawalId,actorId:user.id,reason:'admin_rejected',targetStatus:'rejected'})
          return send(res,200,{ok:true,...result})
        }
        const result=await transitionWithdrawalForReview(pool,{withdrawalId,actorId:user.id,targetStatus:action==='review'?'reviewing':'approved'})
        return send(res,200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_REVIEW_FAILED')
        return send(res,409,{ok:false,code})
      }
    }
    const adminWithdrawalBroadcastMatch=withdrawalsPath.match(/^\/api\/admin\/withdrawals\/(\d+)\/broadcast$/)
    if(req.method==='POST'&&adminWithdrawalBroadcastMatch) {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!LEDGER_MODE||TEST_MODE)return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      try {
        const result=await broadcastApprovedTreasuryWithdrawal(pool,{
          withdrawalId:adminWithdrawalBroadcastMatch[1],
          actorId:user.id
        })
        return send(res,200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'TREASURY_BROADCAST_FAILED')
        const uncertain=code==='WITHDRAWAL_BROADCAST_RECONCILIATION_REQUIRED'
        console.error('TREASURY_WITHDRAWAL_BROADCAST_FAILED',adminWithdrawalBroadcastMatch[1],code)
        return send(res,uncertain?202:409,{ok:false,code,reconciliation_required:uncertain})
      }
    }
    const adminWithdrawalReconcileMatch=withdrawalsPath.match(/^\/api\/admin\/withdrawals\/(\d+)\/reconcile$/)
    if(req.method==='POST'&&adminWithdrawalReconcileMatch) {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!LEDGER_MODE||TEST_MODE)return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      try {
        const result=await reconcileWithdrawalFromTron(pool,{
          withdrawalId:adminWithdrawalReconcileMatch[1],
          apiKey:process.env.TRONGRID_API_KEY,
          requiredConfirmations:20,
          actorId:user.id
        })
        return send(res,result.pending?202:200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_RECONCILIATION_FAILED')
        console.error('TREASURY_WITHDRAWAL_RECONCILIATION_FAILED',adminWithdrawalReconcileMatch[1],code)
        return send(res,409,{ok:false,code})
      }
    }
    if (req.method === 'GET' && req.url === '/api/wallet/ledger') {
      if(!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'});
      const [account,entries]=await Promise.all([
        pool.query('SELECT available::text,held::text,updated_at FROM ex24_ledger_accounts WHERE telegram_id=$1',[user.id]),
        pool.query('SELECT id,reference,kind,available_delta::text AS available_delta,held_delta::text AS held_delta,metadata,created_at FROM ex24_ledger_entries WHERE telegram_id=$1 ORDER BY id DESC LIMIT 100',[user.id])
      ]);
      return send(res,200,{
        ok:true,asset:'USDT',ledger_version:1,
        available_balance:account.rows[0]?.available||'0.000000',
        held_balance:account.rows[0]?.held||'0.000000',
        updated_at:account.rows[0]?.updated_at||null,
        entries:entries.rows
      });
    }
    if (req.method === 'GET' && req.url === '/api/wallet/deposit-address') {
      const address = await pool.query('SELECT address,network,created_at,custody_provider,derivation_index FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
      const deposits = await pool.query("SELECT txid,from_address,amount::text AS amount,block_timestamp,status,detected_at FROM ex24_tron_deposits WHERE telegram_id=$1 ORDER BY detected_at DESC LIMIT 50",[user.id])
      return send(res,200,{ok:true,network:TEST_MODE?'SIMULATOR':LEDGER_MODE?'TRON_MAINNET':'UNAVAILABLE',asset:TEST_MODE?'TEST USDT':'USDT',address:WALLET_MODE.mainnetDepositsEnabled&&address.rows[0]?.custody_provider==='turnkey'?address.rows[0]:null,legacy_address_present:!!address.rows[0]&&address.rows[0].custody_provider!=='turnkey',deposits:TEST_MODE?[]:deposits.rows,automatic_credit:!TEST_MODE&&LEDGER_MODE})
    }
    if (req.method === 'POST' && req.url === '/api/wallet/deposit-address') {
      if (TEST_MODE) return send(res, 409, { ok:false, code:'TESTNET_DEPOSIT_DISABLED', message:'Создание блокчейн-адресов отключено в тестовом режиме. Сначала подключается отдельная тестовая инфраструктура TRON.' })
      if (!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED',message:'Пополнение будет доступно после включения защищённого реестра.'});
      const client=await pool.connect()
      let lockAcquired=false
      try {
        // Serialize only requests for this UID. Never hold a DB transaction open
        // while waiting for Turnkey's network API.
        await client.query('SELECT pg_advisory_lock(hashtextextended($1,824202615))',[String(user.id)])
        lockAcquired=true
        const existing=await client.query('SELECT address,network,created_at,custody_provider,derivation_index FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
        if(existing.rowCount) {
          const saved=existing.rows[0]
          if(saved.custody_provider!=='turnkey'||saved.derivation_index===null) {
            return send(res,409,{ok:false,code:'LEGACY_DEPOSIT_ADDRESS',message:'Для этого UID уже сохранён старый адрес. Нельзя автоматически заменить его: сначала нужна безопасная миграция.'})
          }
          return send(res,200,{ok:true,address:saved,unchanged:true,automatic_credit:LEDGER_MODE})
        }

        // PostgreSQL sequences are atomic; gaps after failed Turnkey requests are safe.
        const indexResult=await client.query("SELECT nextval('ex24_tron_derivation_index_seq') AS derivation_index")
        const derivationIndex=Number(indexResult.rows[0].derivation_index)
        const generated=await createTronDepositAccount(derivationIndex,user.uid)
        const saved=await client.query(
          "INSERT INTO ex24_tron_deposit_addresses(telegram_id,address,network,custody_provider,derivation_index) VALUES($1,$2,'TRON_MAINNET','turnkey',$3) ON CONFLICT(telegram_id) DO NOTHING RETURNING address,network,created_at,custody_provider,derivation_index",
          [user.id,generated.address,generated.derivationIndex]
        )
        if(!saved.rowCount) {
          const raced=await client.query('SELECT address,network,created_at,custody_provider,derivation_index FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
          if(!raced.rowCount) throw new Error('DEPOSIT_ADDRESS_SAVE_FAILED')
          return send(res,200,{ok:true,address:raced.rows[0],unchanged:true,automatic_credit:LEDGER_MODE})
        }
        return send(res,201,{ok:true,address:saved.rows[0],automatic_credit:LEDGER_MODE})
      } catch(error) {
        if(error.message==='TURNKEY_NOT_CONFIGURED'||error.message==='TURNKEY_WALLET_ID_NOT_CONFIGURED') {
          console.error('TURNKEY_NOT_CONFIGURED',error.missing||['TURNKEY_WALLET_ID'])
          return send(res,503,{ok:false,code:error.message,message:'Сервис защищённого хранения ещё не настроен.'})
        }
        console.error('TURNKEY_ADDRESS_CREATE_FAILED',error.message)
        throw error
      } finally {
        if(lockAcquired) {
          try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1,824202615))',[String(user.id)]) } catch {}
        }
        client.release()
      }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/deposit-address/scan') {
      if (TEST_MODE) return send(res, 409, { ok:false, code:'TESTNET_SCAN_DISABLED', message:'Сканирование mainnet отключено в тестовом режиме.' })
      if (!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED',message:'Проверка депозитов будет доступна после включения защищённого реестра.'});
      const saved=await pool.query('SELECT address,last_scanned_at,custody_provider FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
      if(!saved.rowCount) return send(res,404,{ok:false,code:'DEPOSIT_ADDRESS_NOT_SET'})
      if(saved.rows[0].custody_provider!=='turnkey') return send(res,409,{ok:false,code:'LEGACY_DEPOSIT_ADDRESS',message:'Сканирование старого адреса отключено до безопасной миграции.'})
      if(saved.rows[0].last_scanned_at && Date.now()-new Date(saved.rows[0].last_scanned_at).getTime()<15000) return send(res,429,{ok:false,code:'SCAN_TOO_SOON',message:'Повторная проверка доступна через 15 секунд.'})
      const scanResult=await scanTronAddress(user.id,saved.rows[0].address)
      if(!scanResult.ok) return send(res,502,{ok:false,code:'TRONGRID_UNAVAILABLE',message:'Не удалось получить историю TRON. Попробуйте позже.'})
      const deposits=await pool.query("SELECT txid,from_address,amount::text AS amount,block_timestamp,status,detected_at FROM ex24_tron_deposits WHERE telegram_id=$1 ORDER BY detected_at DESC LIMIT 50",[user.id])
      return send(res,200,{ok:true,network:'TRON_MAINNET',confirmed_only:true,detected_new:scanResult.inserted,identity_unresolved:scanResult.identityUnresolved||0,pages_scanned:scanResult.pagesScanned,pagination_truncated:scanResult.paginationTruncated,automatic_credit:LEDGER_MODE,credited:scanResult.credited||0,deposits:deposits.rows})
    }
    if (req.method === 'GET' && req.url === '/api/wallet/contacts') {
      const contacts = await pool.query('SELECT u.uid,u.first_name,c.created_at FROM ex24_wallet_contacts c JOIN ex24_users u ON u.telegram_id=c.contact_id WHERE c.owner_id=$1 ORDER BY lower(u.first_name),u.uid',[user.id])
      return send(res,200,{ok:true,contacts:contacts.rows})
    }
    if (req.method === 'POST' && req.url === '/api/wallet/contacts') {
      const b=await readBody(req), targetUid=Number(b.uid)
      if(!Number.isSafeInteger(targetUid)||targetUid<1) return send(res,400,{ok:false,code:'INVALID_UID'})
      const recipient=await pool.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid])
      if(!recipient.rowCount) return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND',message:'Пользователь с таким UID не найден'})
      if(recipient.rows[0].telegram_id===user.id) return send(res,400,{ok:false,code:'SELF_CONTACT',message:'Нельзя добавить собственный UID'})
      await pool.query('INSERT INTO ex24_wallet_contacts(owner_id,contact_id) VALUES($1,$2) ON CONFLICT(owner_id,contact_id) DO NOTHING',[user.id,recipient.rows[0].telegram_id])
      return send(res,200,{ok:true,contact:{uid:recipient.rows[0].uid,first_name:recipient.rows[0].first_name}})
    }
    const contactDelete=req.url.match(/^\/api\/wallet\/contacts\/(\d+)$/)
    if(req.method==='DELETE'&&contactDelete){
      const targetUid=Number(contactDelete[1])
      const removed=await pool.query('DELETE FROM ex24_wallet_contacts c USING ex24_users u WHERE c.contact_id=u.telegram_id AND c.owner_id=$1 AND u.uid=$2 RETURNING u.uid',[user.id,targetUid])
      return send(res,200,{ok:true,deleted:!!removed.rowCount})
    }
    if (req.method === 'POST' && req.url === '/api/admin/test-credit-pair') {
      if (!TEST_MODE || user.id !== OWNER_ID) return send(res,403,{ok:false,code:'TEST_OWNER_ONLY'});
      if (LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      const client=await pool.connect();
      const grants=[1,340096025].map(uid=>Number(uid));
      try {
        await client.query('BEGIN');
        const targets=await client.query('SELECT telegram_id,uid FROM ex24_users WHERE uid=ANY($1::bigint[]) ORDER BY uid FOR UPDATE',[grants]);
        if(targets.rowCount!==2){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'TEST_USERS_NOT_FOUND',found:targets.rows.map(x=>Number(x.uid))});}
        const results=[];
        for(const target of targets.rows){
          const note='TEST_ADMIN_GRANT_2026_12_PAIR_100_UID_'+String(target.uid);
          const prior=await client.query("SELECT id FROM ex24_wallet_transactions WHERE telegram_id=$1 AND kind='test_credit' AND note=$2 LIMIT 1",[target.telegram_id,note]);
          if(prior.rowCount){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'TEST_GRANT_ALREADY_APPLIED',uid:Number(target.uid)});}
          await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[target.telegram_id]);
          await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+100,updated_at=now() WHERE telegram_id=$1',[target.telegram_id]);
          const tx=await client.query("INSERT INTO ex24_wallet_transactions(telegram_id,kind,amount,note) VALUES($1,'test_credit',100,$2) RETURNING id",[target.telegram_id,note]);
          const balance=await client.query('SELECT test_balance::text AS balance FROM ex24_wallet_accounts WHERE telegram_id=$1',[target.telegram_id]);
          results.push({uid:Number(target.uid),balance:balance.rows[0].balance,transaction_id:tx.rows[0].id});
        }
        await client.query('COMMIT');
        return send(res,200,{ok:true,test_mode:true,grants:results});
      } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    }
    if (req.method === 'GET' && req.url === '/api/wallet/recipients') {
      const result=await pool.query(
        'SELECT r.recipient_uid AS uid,r.label,u.first_name FROM ex24_wallet_recipients r JOIN ex24_users u ON u.uid=r.recipient_uid WHERE r.owner_telegram_id=$1 ORDER BY r.label COLLATE "C",r.created_at DESC',
        [user.id]
      );
      return send(res,200,{ok:true,recipients:result.rows});
    }
    if (req.method === 'POST' && req.url === '/api/wallet/recipients') {
      const b=await readBody(req), recipientUid=Number(b.uid), label=String(b.label||'').trim();
      if(!Number.isSafeInteger(recipientUid)||recipientUid<1||label.length<1||label.length>40)
        return send(res,400,{ok:false,code:'INVALID_RECIPIENT'});
      if(recipientUid===Number(user.uid)) return send(res,400,{ok:false,code:'SELF_RECIPIENT'});
      const recipient=await pool.query('SELECT uid FROM ex24_users WHERE uid=$1 LIMIT 1',[recipientUid]);
      if(!recipient.rowCount) return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND'});
      const saved=await pool.query(
        'INSERT INTO ex24_wallet_recipients(owner_telegram_id,recipient_uid,label) VALUES($1,$2,$3) ON CONFLICT(owner_telegram_id,recipient_uid) DO UPDATE SET label=EXCLUDED.label,updated_at=now() RETURNING recipient_uid AS uid,label',
        [user.id,recipientUid,label]
      );
      return send(res,200,{ok:true,recipient:saved.rows[0]});
    }
    const recipientDeleteMatch=req.url.match(/^\/api\/wallet\/recipients\/(\d+)$/);
    if(req.method==='DELETE'&&recipientDeleteMatch){
      const removed=await pool.query('DELETE FROM ex24_wallet_recipients WHERE owner_telegram_id=$1 AND recipient_uid=$2 RETURNING recipient_uid',[user.id,Number(recipientDeleteMatch[1])]);
      if(!removed.rowCount)return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND'});
      return send(res,200,{ok:true});
    }
    if (req.method === 'POST' && req.url === '/api/wallet/test-credit') {
      if(!TEST_MODE) return send(res,404,{ok:false,code:'TEST_MODE_ONLY'});
      if(LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      const b=await readBody(req), amount=safeNumber(b.amount)
      if(amount>50000) return send(res,400,{ok:false,code:'TEST_CREDIT_LIMIT',message:'Максимум 50 000 тестовых USDT за одно пополнение'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[user.id])
        await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[user.id,amount])
        const tx=await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'test_credit',$2,'Тестовое пополнение симулятора') RETURNING id,created_at",[user.id,amount])
        const bal=await client.query('SELECT test_balance::text FROM ex24_wallet_accounts WHERE telegram_id=$1',[user.id])
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'deposit','Тестовый баланс пополнен',$2,$3)",[user.id,Number(amount).toFixed(2)+' USDT зачислено в тестовом режиме. Реального блокчейн-перевода не было.',String(tx.rows[0].id)])
        await client.query('COMMIT')
        try { await telegram('sendMessage',{chat_id:user.id,text:'✅ ZENVEX · ДЕПОЗИТ\n\n+'+Number(amount).toFixed(2)+' USDT зачислено на баланс.\nТестовый режим.',reply_markup:{inline_keyboard:[[{text:'Открыть кошелёк',web_app:{url:APP_URL}}]]}}) } catch(error) { console.warn('DEPOSIT_TELEGRAM_NOTIFY_FAILED',user.id,error.message) }
        return send(res,200,{ok:true,balance:bal.rows[0].test_balance,transaction:tx.rows[0]})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/test-withdraw') {
      if(!TEST_MODE) return send(res,404,{ok:false,code:'TEST_MODE_ONLY'});
      if(LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      const b=await readBody(req), amount=safeNumber(b.amount), destination=String(b.destination||'').trim()
      if(amount>100000 || destination.length<8 || destination.length>128) return send(res,400,{ok:false,code:'INVALID_TEST_WITHDRAWAL'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[user.id])
        const debit=await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance-$2,updated_at=now() WHERE telegram_id=$1 AND test_balance >= $2 RETURNING test_balance::text',[user.id,amount])
        if(!debit.rowCount){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'INSUFFICIENT_TEST_BALANCE'})}
        const tx=await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,destination,note) VALUES ($1,'test_withdraw',$2,$3,'Тестовый вывод симулятора — без блокчейн-перевода') RETURNING id,created_at",[user.id,amount,destination])
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'withdrawal','Тестовый вывод выполнен',$2,$3)",[user.id,Number(amount).toFixed(2)+' USDT списано в симуляторе. Реального блокчейн-перевода не было.',String(tx.rows[0].id)])
        await client.query('COMMIT')
        try { await telegram('sendMessage',{chat_id:user.id,text:'↗️ ZENVEX · ВЫВОД\n\n−'+Number(amount).toFixed(2)+' USDT\nСтатус: тестовая операция, без блокчейн-перевода.',reply_markup:{inline_keyboard:[[{text:'Открыть кошелёк',web_app:{url:APP_URL}}]]}}) } catch(error) { console.warn('WITHDRAW_TELEGRAM_NOTIFY_FAILED',user.id,error.message) }
        return send(res,200,{ok:true,balance:debit.rows[0].test_balance,transaction:tx.rows[0]})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/ledger/transfer') {
      if(!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'});
      const b=await readBody(req);
      const rawAmount=String(b.amount??'').trim().replace(/\s/g,'').replace(',','.');
      const targetUid=Number(b.uid), transferId=String(b.transfer_id||'');
      if(!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/.test(rawAmount) || Number(rawAmount)<=0 ||
         !Number.isSafeInteger(targetUid)||targetUid<1||Number(rawAmount)>100000||!/^[A-Za-z0-9_-]{16,80}$/.test(transferId)) {
        return send(res,400,{ok:false,code:'INVALID_LEDGER_TRANSFER'});
      }
      const amount=rawAmount.includes('.')?rawAmount.replace(/0+$/,'').replace(/\.$/,''):rawAmount;
      const client=await pool.connect();
      try {
        await client.query('BEGIN');
        const recipient=await client.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid]);
        if(!recipient.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND'});}
        const recipientId=recipient.rows[0].telegram_id;
        if(recipientId===user.id){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'SELF_TRANSFER'});}
        await client.query(
          'INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1),($2) ON CONFLICT(telegram_id) DO NOTHING',
          [user.id,recipientId]
        );
        await client.query(
          'SELECT telegram_id FROM ex24_ledger_accounts WHERE telegram_id=ANY($1::text[]) ORDER BY telegram_id FOR UPDATE',
          [[user.id,recipientId]]
        );
        const out=await postLedgerEntry(client,{
          telegramId:user.id,reference:'uid-transfer:'+transferId+':out',kind:'internal_transfer_out',
          availableDelta:'-'+amount,metadata:{to_uid:targetUid,transfer_id:transferId}
        });
        const incoming=await postLedgerEntry(client,{
          telegramId:recipientId,reference:'uid-transfer:'+transferId+':in',kind:'internal_transfer_in',
          availableDelta:amount,metadata:{from_uid:user.uid,transfer_id:transferId}
        });
        const balances=await client.query(
          'SELECT telegram_id,available::text FROM ex24_ledger_accounts WHERE telegram_id=ANY($1::text[])',
          [[user.id,recipientId]]
        );
        await client.query('COMMIT');
        const senderBalance=balances.rows.find(x=>x.telegram_id===user.id)?.available||'0';
        return send(res,200,{ok:true,duplicate:!out.posted&&!incoming.posted,balance:senderBalance,recipient_uid:targetUid,amount});
      } catch(error) {
        await client.query('ROLLBACK');
        if(error.message==='LEDGER_INSUFFICIENT_OR_INVALID_BALANCE') return send(res,400,{ok:false,code:'INSUFFICIENT_AVAILABLE_BALANCE'});
        if(error.message==='LEDGER_IDEMPOTENCY_CONFLICT') return send(res,409,{ok:false,code:'TRANSFER_IDEMPOTENCY_CONFLICT'});
        throw error;
      } finally { client.release(); }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/transfer') {
      if(LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      if(!TEST_MODE) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b=await readBody(req), targetUid=Number(b.uid), requestId=String(b.transfer_id||'')
      let amount
      try { amount=safeNumber(b.amount) } catch { return send(res,400,{ok:false,code:'INVALID_TRANSFER'}) }
      if(amount>100000||!Number.isSafeInteger(targetUid)||targetUid<1||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) return send(res,400,{ok:false,code:'INVALID_TRANSFER'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const recipient=await client.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid])
        if(!recipient.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND',message:'Пользователь с таким UID не найден'})}
        const recipientId=recipient.rows[0].telegram_id
        if(recipientId===user.id){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'SELF_TRANSFER',message:'Нельзя переводить самому себе'})}
        const request=await client.query(
          'INSERT INTO ex24_wallet_transfer_requests(sender_id,request_id,recipient_id,amount) VALUES($1,$2,$3,$4) ON CONFLICT(sender_id,request_id) DO NOTHING RETURNING request_id',
          [user.id,requestId,recipientId,amount]
        )
        if(!request.rowCount){
          const prior=await client.query('SELECT recipient_id,amount::numeric(24,6)::text AS amount FROM ex24_wallet_transfer_requests WHERE sender_id=$1 AND request_id=$2',[user.id,requestId])
          if(!prior.rowCount||prior.rows[0].recipient_id!==recipientId||Number(prior.rows[0].amount)!==amount){
            await client.query('ROLLBACK');return send(res,409,{ok:false,code:'TRANSFER_IDEMPOTENCY_CONFLICT'})
          }
          const balance=await client.query('SELECT test_balance::text FROM ex24_wallet_accounts WHERE telegram_id=$1',[user.id])
          await client.query('COMMIT')
          return send(res,200,{ok:true,duplicate:true,balance:balance.rows[0]?.test_balance||'0',recipient_uid:targetUid,amount:amount.toFixed(6)})
        }
        await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1),($2) ON CONFLICT (telegram_id) DO NOTHING',[user.id,recipientId])
        await client.query('SELECT telegram_id FROM ex24_wallet_accounts WHERE telegram_id=ANY($1::text[]) ORDER BY telegram_id FOR UPDATE',[[user.id,recipientId]])
        const debit=await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance-$2,updated_at=now() WHERE telegram_id=$1 AND test_balance >= $2 RETURNING test_balance::text',[user.id,amount])
        if(!debit.rowCount){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'INSUFFICIENT_TEST_BALANCE',message:'Недостаточно доступных USDT для перевода'})}
        await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[recipientId,amount])
        await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,destination,note) VALUES ($1,'transfer_out',$2,$3,$4)",[user.id,amount,String(targetUid),'Перевод пользователю UID '+targetUid+' · без комиссии'])
        await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,destination,note) VALUES ($1,'transfer_in',$2,$3,$4)",[recipientId,amount,String(user.uid),'Внутренний перевод от UID '+String(user.uid)+' · без комиссии'])
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'transfer_out','Перевод выполнен',$2,$3),($4,'transfer_in','Входящий перевод',$5,$3)",[user.id,Number(amount.toFixed(6)).toString()+' USDT отправлено на UID '+targetUid+'.',String(targetUid),recipientId,Number(amount.toFixed(6)).toString()+' USDT от UID '+String(user.uid)+'.'])
        await client.query('COMMIT')
        return send(res,200,{ok:true,balance:debit.rows[0].test_balance,recipient_uid:targetUid,amount:amount.toFixed(6)})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    if (req.method === 'GET' && req.url === '/api/support') {
      const result = await pool.query('SELECT id,direction,message,created_at FROM ex24_support_messages WHERE telegram_id=$1 ORDER BY created_at ASC,id ASC LIMIT 300',[user.id])
      return send(res,200,{ok:true,messages:result.rows,email:SUPPORT_EMAIL})
    }
    if (req.method === 'POST' && req.url === '/api/support') {
      const b = await readBody(req), message = String(b.message || '').trim()
      if (message.length < 5 || message.length > 3000) return send(res,400,{ok:false,code:'INVALID_MESSAGE'})
      const saved = await pool.query('INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,\'in\',$2) RETURNING id',[user.id,message])
      try {
        await notifySupportEmail({ id: saved.rows[0].id, user: { id: user.id, first_name: user.first_name, username: user.username }, message, source: 'ZENVEX Mini App' })
      } catch(error) { console.warn('SUPPORT_EMAIL_NOTIFY_FAILED',saved.rows[0].id,error.message) }
      const username = user.username ? '@'+user.username : 'нет username'
      try {
        await telegram('sendMessage',{chat_id:OWNER_ID,text:'Новое обращение ZENVEX #'+saved.rows[0].id+'\nОт: '+user.first_name+' ('+username+')\nTelegram ID: '+user.id+'\n\n'+message+'\n\nОтвет: /reply '+user.id+' текст ответа'})
      } catch(error) { console.warn('SUPPORT_TELEGRAM_NOTIFY_FAILED',saved.rows[0].id,error.message) }
      return send(res,200,{ok:true,message_id:saved.rows[0].id})
    }
    if (req.method === 'GET' && req.url.startsWith('/api/admin/support')) {
      if (!['operator','admin','superadmin'].includes(user.role)) return send(res,403,{ok:false,code:'STAFF_REQUIRED'})
      const url = new URL(req.url,'http://localhost'), search = (url.searchParams.get('search')||'').trim().replace(/^@/,'')
      const targetId = url.searchParams.get('user_id')
      if (targetId) {
        const person = await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1 LIMIT 1',[targetId])
        if (!person.rows.length) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
        const messages = await pool.query('SELECT id,direction,message,created_at FROM ex24_support_messages WHERE telegram_id=$1 ORDER BY created_at ASC,id ASC LIMIT 300',[targetId])
        return send(res,200,{ok:true,user:person.rows[0],messages:messages.rows})
      }
      const result = await pool.query(`
        SELECT u.telegram_id,u.first_name,u.username,
          m.id AS last_message_id,m.direction AS last_direction,m.message AS last_message,m.created_at AS last_at,
          (SELECT COUNT(*)::int FROM ex24_support_messages x WHERE x.telegram_id=u.telegram_id) AS message_count
        FROM ex24_users u
        JOIN LATERAL (SELECT * FROM ex24_support_messages WHERE telegram_id=u.telegram_id ORDER BY created_at DESC,id DESC LIMIT 1) m ON true
        WHERE ($1='' OR u.telegram_id ILIKE '%'||$1||'%' OR COALESCE(u.username,'') ILIKE '%'||$1||'%' OR u.first_name ILIKE '%'||$1||'%')
        ORDER BY m.created_at DESC LIMIT 100`,[search])
      return send(res,200,{ok:true,conversations:result.rows})
    }
    if (req.method === 'POST' && req.url === '/api/admin/support/reply') {
      if (!['operator','admin','superadmin'].includes(user.role)) return send(res,403,{ok:false,code:'STAFF_REQUIRED'})
      const b = await readBody(req), target = String(b.target||'').trim().replace(/^@/,'')
      const message = String(b.message||'').trim()
      if (!target || message.length<1 || message.length>3000) return send(res,400,{ok:false,code:'INVALID_REPLY'})
      const found = await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1 OR lower(username)=lower($2) LIMIT 1',[/^\d{5,20}$/.test(target)?target:'',target])
      if (!found.rows.length) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const recipient = found.rows[0]
      await telegram('sendMessage',{chat_id:recipient.telegram_id,text:'💬 Поддержка ZENVEX:\n\n'+message})
      await pool.query('INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,\'out\',$2)',[recipient.telegram_id,message])
      return send(res,200,{ok:true,recipient:{telegram_id:recipient.telegram_id,username:recipient.username,first_name:recipient.first_name}})
    }
    if (req.method === 'GET' && req.url === '/api/market/usdt-rub') {
      try {
        const quote=await loadBybitP2PQuote()
        if(!quote.configured) return send(res,200,{ok:true,...quote,history:[]})
        const history=pool?await pool.query("SELECT price,best_buy,best_sell,sampled_at FROM ex24_market_history WHERE pair='USDT/RUB' AND sampled_at>now()-interval '24 hours' ORDER BY sampled_at DESC LIMIT 180"): {rows:[]}
        return send(res,200,{ok:true,...quote,history:history.rows.reverse()})
      } catch(error) { console.error('USDT_RUB_MARKET_ERROR',error.message); return send(res,503,{ok:false,code:'USDT_RUB_MARKET_UNAVAILABLE'}) }
    }
    if(req.method==='GET'&&req.url==='/api/profile/reviews') {
      const [reviews,summary]=await Promise.all([
        pool.query(`SELECT r.id,r.score,r.comment,r.created_at,r.order_id,r.is_anonymous,
          CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(u.first_name,u.username,'Участник') END AS rater_name,
          CASE WHEN r.is_anonymous THEN NULL ELSE u.username END AS rater_username
          FROM ex24_order_ratings r JOIN ex24_users u ON u.telegram_id=r.rater_id
          WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC,id DESC LIMIT 200`,[user.id]),
        pool.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS average,COUNT(*)::int AS count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[user.id])
      ])
      return send(res,200,{ok:true,reviews:reviews.rows,rating_average:Number(summary.rows[0]?.average||0),rating_count:Number(summary.rows[0]?.count||0)})
    }
    const adminUserReviewsMatch=req.url.match(/^\/api\/admin\/users\/(\d+)\/reviews$/)
    if(req.method==='GET'&&adminUserReviewsMatch) {
      if(user.id!==OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const target=await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1',[adminUserReviewsMatch[1]])
      if(!target.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const reviews=await pool.query(`SELECT r.id,r.order_id,r.score,r.comment,r.created_at,r.is_anonymous,r.rater_id,
        CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(ru.first_name,ru.username,'Участник') END AS rater_name,
        CASE WHEN r.is_anonymous THEN NULL ELSE ru.username END AS rater_username
        FROM ex24_order_ratings r JOIN ex24_users ru ON ru.telegram_id=r.rater_id
        WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC,r.id DESC LIMIT 300`,[adminUserReviewsMatch[1]])
      return send(res,200,{ok:true,user:target.rows[0],reviews:reviews.rows})
    }
    const adminDeleteReviewMatch=req.url.match(/^\/api\/admin\/reviews\/(\d+)$/)
    if(req.method==='DELETE'&&adminDeleteReviewMatch) {
      if(user.id!==OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_order_ratings WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[adminDeleteReviewMatch[1]])
        if(!found.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'REVIEW_NOT_FOUND'})}
        const review=found.rows[0]
        await client.query('UPDATE ex24_order_ratings SET deleted_at=now() WHERE id=$1',[review.id])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'review_deleted',String(review.id),JSON.stringify({rated_user_id:review.rated_user_id,rater_id:review.rater_id,order_id:review.order_id,score:review.score,comment:review.comment})])
        const summary=await client.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS rating_average,COUNT(*)::int AS rating_count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[review.rated_user_id])
        await client.query('COMMIT')
        return send(res,200,{ok:true,deleted_review_id:Number(review.id),rated_user_id:review.rated_user_id,rating_average:Number(summary.rows[0]?.rating_average||0),rating_count:Number(summary.rows[0]?.rating_count||0)})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    const publicUidTurnoverMatch=new URL(req.url,'http://localhost').pathname.match(/^\/api\/users\/uid\/(\d+)\/turnover$/)
    if(req.method==='GET'&&publicUidTurnoverMatch) {
      const url=new URL(req.url,'http://localhost'),days=Math.min(30,Math.max(1,Number(url.searchParams.get('days')||7)))
      const target=await pool.query('SELECT telegram_id FROM ex24_users WHERE uid=$1 LIMIT 1',[publicUidTurnoverMatch[1]])
      if(!target.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const history=await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS date,to_char(day,'DD.MM') AS label,
        COALESCE(SUM(o.amount),0)::numeric(24,4) AS turnover_usdt,
        COALESCE(SUM(o.amount*o.price),0)::numeric(24,2) AS turnover_rub
        FROM generate_series(current_date-($2::int-1),current_date,interval '1 day') day
        LEFT JOIN ex24_orders o ON o.status='completed' AND (o.buyer_id=$1 OR o.seller_id=$1)
          AND COALESCE(o.completed_at,o.updated_at,o.created_at)>=day AND COALESCE(o.completed_at,o.updated_at,o.created_at)<day+interval '1 day'
        GROUP BY day ORDER BY day ASC`,[target.rows[0].telegram_id,days])
      return send(res,200,{ok:true,days,points:history.rows})
    }
    const publicTurnoverPath=new URL(req.url,'http://localhost').pathname
    const publicTurnoverUidMatch=publicTurnoverPath.match(/^\/api\/users\/uid\/(\d+)\/turnover$/)
    const publicTurnoverMatch=publicTurnoverPath.match(/^\/api\/users\/(\d+)\/turnover$/)
    if(req.method==='GET'&&(publicTurnoverMatch||publicTurnoverUidMatch)) {
      const url=new URL(req.url,'http://localhost'),days=Math.min(30,Math.max(1,Number(url.searchParams.get('days')||7)))
      const target=publicTurnoverUidMatch?await pool.query('SELECT telegram_id FROM ex24_users WHERE uid=$1',[Number(publicTurnoverUidMatch[1])]):await pool.query('SELECT telegram_id FROM ex24_users WHERE telegram_id=$1',[publicTurnoverMatch[1]])
      if(!target.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const targetId=target.rows[0].telegram_id
      const history=await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS date,to_char(day,'DD.MM') AS label,
        COALESCE(SUM(o.amount*o.price),0)::numeric(24,2) AS turnover_rub,
        COALESCE(SUM(o.amount),0)::numeric(24,4) AS turnover_usdt
        FROM generate_series(current_date-($2::int-1),current_date,interval '1 day') day
        LEFT JOIN ex24_orders o ON o.status='completed' AND (o.buyer_id=$1 OR o.seller_id=$1)
          AND o.created_at>=day AND o.created_at<day+interval '1 day'
        GROUP BY day ORDER BY day ASC`,[targetId,days])
      return send(res,200,{ok:true,days,points:history.rows})
    }
    const publicProfilePath=new URL(req.url,'http://localhost').pathname
    const publicProfileUidMatch=publicProfilePath.match(/^\/api\/users\/uid\/(\d+)\/profile$/)
    const publicProfileMatch=publicProfilePath.match(/^\/api\/users\/(\d+)\/profile$/)
    if(req.method==='GET'&&(publicProfileMatch||publicProfileUidMatch)) {
      const isUid=!!publicProfileUidMatch,identifier=isUid?Number(publicProfileUidMatch[1]):publicProfileMatch[1]
      const result=await pool.query("SELECT u.telegram_id,u.uid,u.first_name,u.username,u.role,u.level_override,u.verified_maker_override,u.community_badge_override,u.elite_badge_override,u.avatar_image,u.created_at,COALESCE(s.turnover_rub,0)::numeric(24,2) AS turnover_rub,COALESCE(s.turnover_usdt,0)::numeric(24,4) AS turnover_usdt,COALESCE(s.completed_orders,0)::int AS completed_orders,COALESCE(rt.rating_average,0)::numeric(3,2) AS rating_average,COALESCE(rt.rating_count,0)::int AS rating_count,COALESCE(ref.active_referrals,0)::int AS active_referrals FROM ex24_users u LEFT JOIN LATERAL (SELECT SUM(amount*price) AS turnover_rub,SUM(amount) AS turnover_usdt,COUNT(*) AS completed_orders FROM ex24_orders WHERE status='completed' AND (buyer_id=u.telegram_id OR seller_id=u.telegram_id)) s ON true LEFT JOIN LATERAL (SELECT AVG(score) AS rating_average,COUNT(*) AS rating_count FROM ex24_order_ratings WHERE rated_user_id=u.telegram_id AND deleted_at IS NULL) rt ON true LEFT JOIN LATERAL (SELECT COUNT(*) AS active_referrals FROM ex24_users r WHERE r.referred_by=u.telegram_id AND EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=r.telegram_id AND o.deleted_at IS NULL) AND EXISTS(SELECT 1 FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=r.telegram_id OR ord.seller_id=r.telegram_id) AND ord.amount*ord.price>0)) ref ON true WHERE "+(isUid?"u.uid=$1":"u.telegram_id=$1"),[identifier])
      if(!result.rows.length)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const p=result.rows[0],turnover=Number(p.turnover_rub||0)
      const [reviews,monthly]=await Promise.all([
        pool.query("SELECT r.score,r.comment,r.created_at,r.order_id,CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(u.first_name,u.username,'Участник') END AS rater_name,CASE WHEN r.is_anonymous THEN NULL ELSE u.username END AS rater_username,r.is_anonymous FROM ex24_order_ratings r JOIN ex24_users u ON u.telegram_id=r.rater_id WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC LIMIT 100",[p.telegram_id]),
        pool.query("SELECT COALESCE(SUM(amount*price),0)::numeric(24,2) AS monthly_turnover_rub FROM ex24_orders WHERE status='completed' AND (buyer_id=$1 OR seller_id=$1) AND COALESCE(completed_at,updated_at,created_at)>=date_trunc('month',now())",[p.telegram_id])
      ])
      const monthlyTurnover=Number(monthly.rows[0]?.monthly_turnover_rub||0),activeReferrals=Number(p.active_referrals||0)
      return send(res,200,{ok:true,profile:{...p,reviews:reviews.rows,level:p.level_override||(turnover>10000000?'VIP':turnover>=5000000?'Эксперт':turnover>=1000000?'Опытный':'Новичок'),verified_maker:false,community_badge:!!p.community_badge_override||activeReferrals>=25,elite_badge:!!p.elite_badge_override||monthlyTurnover>=5000000,monthly_turnover_rub:monthlyTurnover}})
    }
    const ownTurnoverMatch=new URL(req.url,'http://localhost').pathname.match(/^\/api\/profile\/turnover$/)
    if(req.method==='GET'&&ownTurnoverMatch) {
      const url=new URL(req.url,'http://localhost'),days=Math.min(30,Math.max(1,Number(url.searchParams.get('days')||7)))
      const history=await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS date,to_char(day,'DD.MM') AS label,
        COALESCE(SUM(o.amount),0)::numeric(24,4) AS turnover_usdt,
        COALESCE(SUM(o.amount*o.price),0)::numeric(24,2) AS turnover_rub
        FROM generate_series(current_date-($2::int-1),current_date,interval '1 day') day
        LEFT JOIN ex24_orders o ON o.status='completed' AND (o.buyer_id=$1 OR o.seller_id=$1)
          AND COALESCE(o.completed_at,o.updated_at,o.created_at)>=day AND COALESCE(o.completed_at,o.updated_at,o.created_at)<day+interval '1 day'
        GROUP BY day ORDER BY day ASC`,[user.id,days])
      return send(res,200,{ok:true,days,points:history.rows})
    }
    if (req.method === 'GET' && req.url === '/api/profile/stats') {
      const result = await pool.query(
        `SELECT COALESCE(SUM(amount*price) FILTER (WHERE status='completed'),0)::numeric(24,2) AS turnover_rub,
                COALESCE(SUM(amount) FILTER (WHERE status='completed'),0)::numeric(24,4) AS turnover_usdt,
                COUNT(*) FILTER (WHERE status='completed')::int AS completed_orders,
                COUNT(*)::int AS total_orders
         FROM ex24_orders WHERE buyer_id=$1 OR seller_id=$1`,
        [user.id]
      )
      const referrals = await pool.query("SELECT COUNT(*)::int AS invited,COUNT(*) FILTER (WHERE activity.has_offer AND activity.turnover_rub>0)::int AS active FROM ex24_users u LEFT JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=u.telegram_id AND o.deleted_at IS NULL) AS has_offer,COALESCE((SELECT SUM(ord.amount*ord.price) FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=u.telegram_id OR ord.seller_id=u.telegram_id)),0)::numeric(24,2) AS turnover_rub) activity ON true WHERE u.referred_by=$1",[user.id])
      const turnover = Number(result.rows[0]?.turnover_rub || 0)
      const levelResult = await pool.query('SELECT level_override,role,verified_maker_override,community_badge_override,elite_badge_override FROM ex24_users WHERE telegram_id=$1',[user.id])
      const level = levelResult.rows[0]?.level_override || (turnover > 10000000 ? 'VIP' : turnover >= 5000000 ? 'Эксперт' : turnover >= 1000000 ? 'Опытный' : 'Новичок')
      const [rating,monthly] = await Promise.all([
        pool.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS average, COUNT(*)::int AS count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[user.id]),
        pool.query("SELECT COALESCE(SUM(amount*price),0)::numeric(24,2) AS monthly_turnover_rub FROM ex24_orders WHERE status='completed' AND (buyer_id=$1 OR seller_id=$1) AND COALESCE(completed_at,updated_at,created_at)>=date_trunc('month',now())",[user.id])
      ])
      const activeReferrals=Number(referrals.rows[0]?.active||0),monthlyTurnover=Number(monthly.rows[0]?.monthly_turnover_rub||0)
      const completedOrders=Number(result.rows[0]?.completed_orders||0), totalOrders=Number(result.rows[0]?.total_orders||0)
      return send(res,200,{ok:true,turnover_rub:turnover,turnover_usdt:Number(result.rows[0]?.turnover_usdt||0),monthly_turnover_rub:monthlyTurnover,community_badge:!!levelResult.rows[0]?.community_badge_override||activeReferrals>=25,elite_badge:!!levelResult.rows[0]?.elite_badge_override||monthlyTurnover>=5000000,completed_orders:completedOrders,total_orders:totalOrders,completion_rate:totalOrders?Math.round(completedOrders*1000/totalOrders)/10:0,referrals:Number(referrals.rows[0]?.invited||0),active_referrals:activeReferrals,level,role:levelResult.rows[0]?.role||user.role,verified_maker:!!levelResult.rows[0]?.verified_maker_override,rating_average:Number(rating.rows[0]?.average||0),rating_count:Number(rating.rows[0]?.count||0)})
    }
    if (req.method === 'GET' && req.url === '/api/referrals') {
      const result = await pool.query(
        `SELECT COUNT(*)::int AS invited,
           COUNT(*) FILTER (WHERE activity.has_offer)::int AS published,
           COUNT(*) FILTER (WHERE activity.has_offer AND activity.turnover_rub > 0)::int AS active,
           COALESCE(SUM(activity.turnover_rub),0)::numeric(24,2) AS referred_turnover_rub
         FROM ex24_users u
         LEFT JOIN LATERAL (
           SELECT EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=u.telegram_id AND o.deleted_at IS NULL) AS has_offer,
             COALESCE((SELECT SUM(ord.amount*ord.price) FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=u.telegram_id OR ord.seller_id=u.telegram_id)),0)::numeric(24,2) AS turnover_rub
         ) activity ON true
         WHERE u.referred_by=$1`, [user.id])
      const people = await pool.query(
        `SELECT u.first_name,u.username,u.created_at,activity.has_offer AS published_offer,activity.turnover_rub,
           (activity.has_offer AND activity.turnover_rub > 0) AS is_active
         FROM ex24_users u
         LEFT JOIN LATERAL (
           SELECT EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=u.telegram_id AND o.deleted_at IS NULL) AS has_offer,
             COALESCE((SELECT SUM(ord.amount*ord.price) FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=u.telegram_id OR ord.seller_id=u.telegram_id)),0)::numeric(24,2) AS turnover_rub
         ) activity ON true
         WHERE u.referred_by=$1 ORDER BY u.created_at DESC LIMIT 100`, [user.id])
      const stats = result.rows[0] || {}, active = Number(stats.active || 0)
      return send(res,200,{ok:true,invited:Number(stats.invited||0),published:Number(stats.published||0),active,
        referred_turnover_rub:Number(stats.referred_turnover_rub||0),verified_maker:!!user.verified_maker_override,community_badge:active>=25,goal:25,people:people.rows,
        code:user.referral_code||('ZVX'+user.id.slice(-6)),referral_url:await (async()=>{try{if(!telegramBotUsernameCache){const bot=await telegram('getMe');telegramBotUsernameCache=bot.username||null}return telegramBotUsernameCache?'https://t.me/'+telegramBotUsernameCache+'?start='+(user.referral_code||('ZVX'+user.id.slice(-6))):null}catch(error){console.warn('REFERRAL_LINK_BUILD_FAILED',error.message);return null}})()})
    }
    const adminAppealDetailMatch=req.url.match(/^\/api\/admin\/appeals\/(\d+)$/)
    if(req.method==='GET'&&adminAppealDetailMatch) {
      if(user.id!==OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const [order,evidence,messages]=await Promise.all([
        pool.query(`SELECT o.*,b.uid AS buyer_uid,b.first_name AS buyer_name,b.username AS buyer_username,s.uid AS seller_uid,s.first_name AS seller_name,s.username AS seller_username
          FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id
          WHERE o.id=$1 AND o.status='disputed'`,[adminAppealDetailMatch[1]]),
        pool.query('SELECT e.id,e.sender_id,u.uid,u.first_name,u.username,e.description,e.evidence_url,e.created_at FROM ex24_order_evidence e JOIN ex24_users u ON u.telegram_id=e.sender_id WHERE e.order_id=$1 ORDER BY e.id',[adminAppealDetailMatch[1]]),
        pool.query('SELECT m.id,m.sender_id,u.first_name,u.username,m.message,m.created_at FROM ex24_order_messages m JOIN ex24_users u ON u.telegram_id=m.sender_id WHERE m.order_id=$1 ORDER BY m.id',[adminAppealDetailMatch[1]])
      ])
      if(!order.rowCount) return send(res,404,{ok:false,code:'APPEAL_NOT_FOUND'})
      return send(res,200,{ok:true,order:order.rows[0],evidence:evidence.rows,messages:messages.rows})
    }
    if (req.method === 'GET' && req.url.startsWith('/api/admin/audit')) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const url=new URL(req.url,'http://localhost'),limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')||50)))
      const result=await pool.query(`SELECT a.id,a.actor_id,a.action,a.target_id,a.details,a.created_at,u.uid AS actor_uid,u.first_name AS actor_name,u.username AS actor_username
        FROM ex24_audit_log a LEFT JOIN ex24_users u ON u.telegram_id=a.actor_id
        ORDER BY a.created_at DESC,a.id DESC LIMIT $1`,[limit])
      return send(res,200,{ok:true,events:result.rows})
    }
    if (req.method === 'GET' && req.url === '/api/admin/appeals') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const result=await pool.query(`SELECT o.id,o.offer_id,o.buyer_id,o.seller_id,o.amount::text,o.price::text,o.status,o.appeal_previous_status,o.appeal_opened_by,o.created_at,o.updated_at,o.completed_at,
        b.uid AS buyer_uid,b.first_name AS buyer_name,b.username AS buyer_username,
        s.uid AS seller_uid,s.first_name AS seller_name,s.username AS seller_username,
        (SELECT COUNT(*)::int FROM ex24_order_evidence e WHERE e.order_id=o.id) AS evidence_count,
        (SELECT COUNT(*)::int FROM ex24_order_messages m WHERE m.order_id=o.id) AS message_count
        FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id
        WHERE o.status='disputed' ORDER BY o.updated_at ASC LIMIT 100`)
      return send(res,200,{ok:true,appeals:result.rows})
    }
    if (req.method === 'GET' && req.url === '/api/admin/analytics') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const [users,offers,orders,turnover,fees,activity] = await Promise.all([
        pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE created_at>=now()-interval '7 days')::int AS new_7d FROM ex24_users"),
        pool.query("SELECT COUNT(*) FILTER (WHERE status='active' AND deleted_at IS NULL)::int AS active,COUNT(*) FILTER (WHERE created_at>=now()-interval '7 days' AND deleted_at IS NULL)::int AS created_7d FROM ex24_offers"),
        pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE status='completed')::int AS completed,COUNT(*) FILTER (WHERE status='disputed')::int AS disputed,COUNT(*) FILTER (WHERE status IN ('created','accepted','paid','disputed'))::int AS open FROM ex24_orders"),
        pool.query("SELECT COALESCE(SUM(amount*price),0)::numeric(24,2) AS total,COALESCE(SUM(amount*price) FILTER (WHERE COALESCE(completed_at,updated_at,created_at)>=now()-interval '30 days'),0)::numeric(24,2) AS last_30d FROM ex24_orders WHERE status='completed'"),
        pool.query("SELECT COALESCE(SUM(amount),0)::numeric(24,6) AS total,COALESCE(SUM(amount) FILTER (WHERE created_at>=now()-interval '30 days'),0)::numeric(24,6) AS last_30d FROM ex24_p2p_fees"),
        pool.query("SELECT COUNT(DISTINCT telegram_id)::int AS active_30d FROM (SELECT buyer_id AS telegram_id FROM ex24_orders WHERE created_at>=now()-interval '30 days' UNION SELECT seller_id FROM ex24_orders WHERE created_at>=now()-interval '30 days' UNION SELECT owner_id FROM ex24_offers WHERE created_at>=now()-interval '30 days') x")
      ])
      return send(res,200,{ok:true,users:users.rows[0],offers:offers.rows[0],orders:orders.rows[0],turnover:turnover.rows[0],fees:fees.rows[0],activity:activity.rows[0],generated_at:new Date().toISOString()})
    }
    if (req.method === 'GET' && req.url === '/api/admin/users') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const result = await pool.query(`
        SELECT u.telegram_id,u.uid,u.first_name,u.username,u.avatar_image,u.role,u.level_override,COALESCE(u.level_override,CASE WHEN COALESCE(s.turnover_rub,0)>10000000 THEN 'VIP' WHEN COALESCE(s.turnover_rub,0)>=5000000 THEN 'Эксперт' WHEN COALESCE(s.turnover_rub,0)>=1000000 THEN 'Опытный' ELSE 'Новичок' END) AS effective_level,u.verified_maker_override,u.community_badge_override,u.elite_badge_override,u.created_at,
          COALESCE(s.turnover_rub,0)::numeric(24,2) AS turnover_rub,
          
          COALESCE(s.completed_orders,0)::int AS completed_orders,
          COALESCE(r.invited,0)::int AS referrals,
          COALESCE(ar.active_referrals,0)::int AS active_referrals,
          COALESCE(mt.monthly_turnover_rub,0)::numeric(24,2) AS monthly_turnover_rub,
          COALESCE(u.verified_maker_override,FALSE) AS effective_verified_maker,
          COALESCE(rt.rating_average,0)::numeric(3,2) AS rating_average,
          COALESCE(rt.rating_count,0)::int AS rating_count
        FROM ex24_users u
        LEFT JOIN LATERAL (SELECT SUM(amount*price) AS turnover_rub,COUNT(*) AS completed_orders FROM ex24_orders WHERE status='completed' AND (buyer_id=u.telegram_id OR seller_id=u.telegram_id)) s ON true
        LEFT JOIN LATERAL (SELECT COUNT(*) AS invited FROM ex24_users WHERE referred_by=u.telegram_id) r ON true
        LEFT JOIN LATERAL (SELECT COUNT(*) AS active_referrals FROM ex24_users ref WHERE ref.referred_by=u.telegram_id AND EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=ref.telegram_id AND o.deleted_at IS NULL) AND EXISTS(SELECT 1 FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=ref.telegram_id OR ord.seller_id=ref.telegram_id) AND ord.amount*ord.price>0)) ar ON true
        LEFT JOIN LATERAL (SELECT AVG(score) AS rating_average,COUNT(*) AS rating_count FROM ex24_order_ratings WHERE rated_user_id=u.telegram_id AND deleted_at IS NULL) rt ON true
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(amount*price),0) AS monthly_turnover_rub FROM ex24_orders WHERE status='completed' AND (buyer_id=u.telegram_id OR seller_id=u.telegram_id) AND COALESCE(completed_at,updated_at,created_at)>=date_trunc('month',now())) mt ON true
         ORDER BY u.created_at DESC LIMIT 200`)
      for(const u of result.rows){u.community_badge=!!u.community_badge_override||Number(u.active_referrals||0)>=25;u.elite_badge=!!u.elite_badge_override||Number(u.monthly_turnover_rub||0)>=5000000}
       return send(res,200,{ok:true,users:result.rows})
    }
    if (req.method === 'GET' && req.url === '/api/admin/orders') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const result = await pool.query(`SELECT o.*, b.first_name AS buyer_name, s.first_name AS seller_name FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id ORDER BY o.created_at DESC LIMIT 200`)
      return send(res,200,{ok:true,orders:result.rows})
    }
    const adminUidMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/admin-uid$/)
    if (req.method === 'POST' && adminUidMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req)
      if (typeof b.assigned !== 'boolean') return send(res,400,{ok:false,code:'INVALID_ADMIN_UID_ACTION'})
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SELECT pg_advisory_xact_lock(824202612)')
        const target = await client.query('SELECT telegram_id,uid FROM ex24_users WHERE telegram_id=$1 FOR UPDATE',[adminUidMatch[1]])
        if (!target.rowCount) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'USER_NOT_FOUND'}) }
        if (target.rows[0].telegram_id === OWNER_ID) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'OWNER_UID_LOCKED'}) }
        let nextUid = Number(target.rows[0].uid)
        if (b.assigned) {
          const slot = await client.query('SELECT slot AS uid FROM generate_series(2,10) AS slots(slot) WHERE NOT EXISTS (SELECT 1 FROM ex24_users WHERE uid=slot) ORDER BY slot LIMIT 1')
          if (!slot.rowCount) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ADMIN_UID_POOL_FULL'}) }
          nextUid = Number(slot.rows[0].uid)
        } else if (nextUid >= 2 && nextUid <= 10) {
          const generated = await client.query('SELECT ex24_generate_uid() AS uid')
          nextUid = Number(generated.rows[0].uid)
        }
        await client.query('UPDATE ex24_users SET uid=$1,updated_at=now() WHERE telegram_id=$2',[nextUid,adminUidMatch[1]])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'admin_uid_changed',adminUidMatch[1],JSON.stringify({assigned:b.assigned,uid:nextUid,previous_uid:Number(target.rows[0].uid)})])
        await client.query('COMMIT')
        return send(res,200,{ok:true,uid:nextUid,assigned:nextUid>=2&&nextUid<=10})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const appealResolveMatch = req.url.match(/^\/api\/admin\/orders\/(\d+)\/resolve$/)
    if (req.method === 'POST' && appealResolveMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req), winner = String(b.winner||''), reason = String(b.reason||'').trim()
      if (!['buyer','seller'].includes(winner)) return send(res,400,{ok:false,code:'INVALID_APPEAL_WINNER'})
      if (reason.length < 10 || reason.length > 1000) return send(res,400,{ok:false,code:'INVALID_APPEAL_REASON',message:'Укажите причину решения (от 10 до 1000 символов).'})
      const client = await pool.connect()
      let recipients = []
      try {
        await client.query('BEGIN')
        const found = await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[appealResolveMatch[1]])
        if (!found.rowCount) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'}) }
        const order = found.rows[0]
        if((order.escrow_provider==='legacy_test'&&!WALLET_MODE.legacyWalletEnabled)||(order.escrow_provider==='ledger_v1'&&!LEDGER_MODE)){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ESCROW_WALLET_MODE_DISABLED'});}
        if (order.status !== 'disputed') { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ORDER_NOT_ON_APPEAL'}) }
        const postCompletionAppeal=order.appeal_previous_status==='completed'
        if (!postCompletionAppeal && (order.escrow_status !== 'held' || !escrowCoversOrder(order) || !escrowAmountPositive(order))) {
          await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'})
        }
        const amount = order.escrow_provider === 'ledger_v1' ? String(order.escrow_amount) : Number(order.escrow_amount)
        let fee = 0, finalStatus = postCompletionAppeal?'completed':'cancelled', message = ''
        if(postCompletionAppeal) {
          message='Апелляция по уже завершённой сделке рассмотрена главным администратором в пользу '+(winner==='buyer'?'покупателя':'продавца')+'. Средства были распределены при завершении сделки и автоматически не перемещались повторно; решение и материалы сохранены в истории ордера.\nПричина решения: '+reason
        } else if (winner === 'buyer') {
          if(order.escrow_provider==='ledger_v1') {
            fee=await settleLedgerP2POrder(client,order);
          } else {
            const feeRate = order.buyer_id===OWNER_ID||order.seller_id===OWNER_ID ? 0 : Number(order.fee_rate || 0.002)
            fee = Number((Number(order.amount)*feeRate).toFixed(6))
            const buyerCredit = Number((amount-fee).toFixed(6))
            if (buyerCredit < 0) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'INVALID_APPEAL_AMOUNT'}) }
            await client.query("INSERT INTO ex24_users (telegram_id,first_name,role) VALUES ($1,'Владелец ZENVEX','superadmin') ON CONFLICT (telegram_id) DO UPDATE SET role='superadmin'",[OWNER_ID])
            await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1),($2) ON CONFLICT(telegram_id) DO NOTHING',[order.buyer_id,OWNER_ID])
            const feeRecord = await client.query('INSERT INTO ex24_p2p_fees(order_id,amount) VALUES($1,$2) ON CONFLICT(order_id) DO NOTHING RETURNING id',[order.id,fee])
            if (!feeRecord.rowCount) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ORDER_FEE_ALREADY_POSTED'}) }
            await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.buyer_id,buyerCredit])
            if (fee>0) { await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[OWNER_ID,fee]); await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_fee',$2,$3)",[OWNER_ID,fee,'Комиссия биржи за ордер №'+order.id]) }
  
          }
          finalStatus = 'completed'
          message = 'Апелляция рассмотрена главным администратором в пользу покупателя. Зарезервированные USDT перечислены покупателю за вычетом комиссии биржи.\nПричина решения: '+reason
        } else {
          if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
          else {
            await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[order.seller_id])
            await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,amount])
          }
          await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
          message = 'Апелляция рассмотрена главным администратором в пользу продавца. Зарезервированные USDT возвращены в доступный остаток объявления. Его текущий статус сохранён.\nПричина решения: '+reason
        }
        await client.query("UPDATE ex24_orders SET status=$2,escrow_status=CASE WHEN $5 THEN escrow_status ELSE $3 END,fee_amount=CASE WHEN $5 THEN fee_amount ELSE $4 END,appeal_previous_status=NULL,appeal_opened_by=NULL,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1",[order.id,finalStatus,winner==='buyer'?'released':'refunded',fee,postCompletionAppeal])
        await client.query('INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)',[order.id,user.id,message])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'appeal_resolved',String(order.id),JSON.stringify({winner,reason,amount,fee,status:finalStatus,buyer_id:order.buyer_id,seller_id:order.seller_id})])
        await client.query('COMMIT')
        recipients = postCompletionAppeal ? [
          {id:order.buyer_id,text:'Апелляция по завершённому ордеру №'+order.id+' рассмотрена в пользу '+(winner==='buyer'?'покупателя':'продавца')+'. Статус сделки сохранён, повторного движения средств не было.'},
          {id:order.seller_id,text:'Апелляция по завершённому ордеру №'+order.id+' рассмотрена в пользу '+(winner==='buyer'?'покупателя':'продавца')+'. Статус сделки сохранён, повторного движения средств не было.'}
        ] : [
          {id:order.buyer_id,text:winner==='buyer'?'✅ Апелляция по ордеру №'+order.id+' решена в вашу пользу. Средства зачислены на ваш баланс.':'Апелляция по ордеру №'+order.id+' решена в пользу продавца. Зарезервированные средства возвращены продавцу.'},
          {id:order.seller_id,text:winner==='seller'?'✅ Апелляция по ордеру №'+order.id+' решена в вашу пользу. Зарезервированные USDT возвращены на ваш баланс.':'Апелляция по ордеру №'+order.id+' решена в пользу покупателя. Средства перечислены покупателю.'}
        ]
        for (const recipient of recipients) {
          try { await telegram('sendMessage',{chat_id:recipient.id,text:recipient.text+'\n\nОткрой чат ордера для подробностей.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}}) }
          catch(error) { console.warn('APPEAL_RESOLUTION_NOTIFY_FAILED',recipient.id,error.message) }
        }
        return send(res,200,{ok:true,order_id:order.id,winner,status:finalStatus,fee})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const appealResumeMatch = req.url.match(/^\/api\/admin\/orders\/(\d+)\/resume$/)
    if (req.method === 'POST' && appealResumeMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const resumeBody=await readBody(req), resumeReason=String(resumeBody.reason||'').trim()
      if(resumeReason.length<10||resumeReason.length>1000)return send(res,400,{ok:false,code:'INVALID_APPEAL_REASON',message:'Укажите причину решения (от 10 до 1000 символов).'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[appealResumeMatch[1]])
        if(!found.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})}
        const order=found.rows[0]
        if(order.status!=='disputed'){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ORDER_NOT_ON_APPEAL'})}
        const postCompletionAppeal=order.appeal_previous_status==='completed'
        if(!postCompletionAppeal&&(order.escrow_status!=='held'||!escrowCoversOrder(order)||!escrowAmountPositive(order))){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'})}
        const restoredStatus=postCompletionAppeal?'completed':(['created','accepted','paid'].includes(order.appeal_previous_status)?order.appeal_previous_status:'accepted')
        const updated=await client.query("UPDATE ex24_orders SET status=$2,appeal_previous_status=NULL,appeal_opened_by=NULL,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,restoredStatus])
        const resumeMessage=(postCompletionAppeal?'Главный администратор закрыл рассмотрение апелляции по завершённой сделке. Статус завершения и распределение средств сохранены.':'Главный администратор вернул ордер в работу после рассмотрения апелляции. Резерв USDT остаётся замороженным.')+'\nПричина решения: '+resumeReason
        await client.query('INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)',[order.id,user.id,resumeMessage])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'appeal_resumed',String(order.id),JSON.stringify({reason:resumeReason,escrow_status:order.escrow_status,escrow_amount:order.escrow_amount,restored_status:restoredStatus})])
        await client.query('COMMIT')
        for(const recipientId of [order.buyer_id,order.seller_id]){try{await telegram('sendMessage',{chat_id:recipientId,text:'↩️ Ордер №'+order.id+' возвращён главным администратором в работу. Открой чат сделки для продолжения.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}})}catch(error){console.warn('APPEAL_RESUME_NOTIFY_FAILED',recipientId,error.message)}}
        return send(res,200,{ok:true,order:updated.rows[0]})
      }catch(error){await client.query('ROLLBACK');throw error}
      finally{client.release()}
    }
    const achievementBadgeMatch=req.url.match(/^\/api\/admin\/users\/(\d+)\/badges$/)
    if(req.method==='POST'&&achievementBadgeMatch){
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b=await readBody(req)
      if(!['community','elite'].includes(b.badge)||typeof b.enabled!=='boolean')return send(res,400,{ok:false,code:'INVALID_BADGE'})
      const column=b.badge==='community'?'community_badge_override':'elite_badge_override'
      const changed=await pool.query(`UPDATE ex24_users SET ${column}=$1,updated_at=now() WHERE telegram_id=$2 RETURNING telegram_id`,[b.enabled,achievementBadgeMatch[1]])
      if(!changed.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'achievement_badge_override_changed',achievementBadgeMatch[1],JSON.stringify({badge:b.badge,enabled:b.enabled})])
      return send(res,200,{ok:true,badge:b.badge,enabled:b.enabled})
    }
    const verifiedMakerMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/verified-maker$/)
    if (req.method === 'POST' && verifiedMakerMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req)
      if (typeof b.verified_maker !== 'boolean') return send(res,400,{ok:false,code:'INVALID_VERIFIED_MAKER'})
      if (verifiedMakerMatch[1] === OWNER_ID && b.verified_maker !== true) return send(res,409,{ok:false,code:'OWNER_VERIFIED_MAKER_LOCKED'})
      const changed = await pool.query('UPDATE ex24_users SET verified_maker_override=$1,updated_at=now() WHERE telegram_id=$2 RETURNING telegram_id',[b.verified_maker,verifiedMakerMatch[1]])
      if (!changed.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'verified_maker_changed',verifiedMakerMatch[1],JSON.stringify({verified_maker:b.verified_maker})])
      return send(res,200,{ok:true,verified_maker:b.verified_maker})
    }
    const levelMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/level$/)
    if (req.method === 'POST' && levelMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req)
      if (!['Новичок','Опытный','Эксперт','VIP',null].includes(b.level)) return send(res,400,{ok:false,code:'INVALID_LEVEL'})
      await pool.query('UPDATE ex24_users SET level_override=$1,updated_at=now() WHERE telegram_id=$2',[b.level,levelMatch[1]])
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'level_changed',levelMatch[1],JSON.stringify({level:b.level})])
      return send(res,200,{ok:true})
    }
    if (req.method === 'GET' && req.url.startsWith('/api/offers')) {
      const url = new URL(req.url, 'http://localhost')
      const mine = url.searchParams.get('mine') === '1'
      if (mine && !user.id) return send(res,403,{ok:false,code:'AUTH_REQUIRED'})
      const ownerSelect = `SELECT o.*, u.uid AS owner_uid, u.first_name AS owner_name, u.username AS owner_username, u.role AS owner_role, u.verified_maker_override, u.community_badge_override AS owner_community_badge_override, u.elite_badge_override AS owner_elite_badge_override, u.avatar_image AS owner_avatar_image,
          CASE WHEN o.side='sell' THEN LEAST(o.available_amount, COALESCE(${LEDGER_MODE ? "(SELECT available FROM ex24_ledger_accounts WHERE telegram_id=u.telegram_id)" : "(SELECT test_balance FROM ex24_wallet_accounts WHERE telegram_id=u.telegram_id)"},0)) ELSE o.available_amount END::text AS balance_available_amount,
          (SELECT COUNT(*) FROM ex24_orders eo WHERE eo.buyer_id=u.telegram_id OR eo.seller_id=u.telegram_id)::int AS owner_total_orders,
          (SELECT COUNT(*) FROM ex24_orders ec WHERE ec.status='completed' AND (ec.buyer_id=u.telegram_id OR ec.seller_id=u.telegram_id))::int AS owner_completed_orders,
          COALESCE((SELECT ROUND(AVG(er.score)::numeric,1) FROM ex24_order_ratings er WHERE er.rated_user_id=u.telegram_id AND er.deleted_at IS NULL),0) AS owner_rating,
          (SELECT COUNT(*) FROM ex24_users ref
            WHERE ref.referred_by=u.telegram_id
              AND EXISTS(SELECT 1 FROM ex24_offers ro WHERE ro.owner_id=ref.telegram_id AND ro.deleted_at IS NULL)
              AND EXISTS(SELECT 1 FROM ex24_orders rr WHERE rr.status='completed' AND (rr.buyer_id=ref.telegram_id OR rr.seller_id=ref.telegram_id) AND rr.amount*rr.price>0)
          )::int AS active_referrals,
          COALESCE((SELECT SUM(em.amount*em.price) FROM ex24_orders em WHERE em.status='completed' AND (em.buyer_id=u.telegram_id OR em.seller_id=u.telegram_id) AND COALESCE(em.completed_at,em.updated_at,em.created_at)>=date_trunc('month',now())),0)::numeric(24,2) AS monthly_turnover_rub
        FROM ex24_offers o JOIN ex24_users u ON u.telegram_id=o.owner_id`
      const result = mine
        ? await pool.query(ownerSelect+` WHERE o.owner_id=$1 AND o.deleted_at IS NULL ORDER BY o.created_at DESC LIMIT 100`,[user.id])
        : await pool.query(ownerSelect+` WHERE o.status='active' AND o.deleted_at IS NULL AND o.owner_id<>$1 ORDER BY o.created_at DESC LIMIT 100`,[user.id])
      for (const offer of result.rows) { offer.verified_maker = false; offer.community_badge = !!offer.owner_community_badge_override || Number(offer.active_referrals||0) >= 25; offer.elite_badge = !!offer.owner_elite_badge_override || Number(offer.monthly_turnover_rub||0) >= 5000000; offer.owner_completion_rate = Number(offer.owner_total_orders||0) ? Math.round(Number(offer.owner_completed_orders||0)*100/Number(offer.owner_total_orders)) : 0 }
      return send(res, 200, { ok: true, offers: result.rows })
    }
    const offerUpdateMatch = req.url.match(/^\/api\/offers\/(\d+)$/)
    if (req.method === 'PUT' && offerUpdateMatch) {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req)
      const side = b.side === 'buy' ? 'buy' : b.side === 'sell' ? 'sell' : null
      const price = safeNumber(b.price), min = safeNumber(b.min_amount), max = safeNumber(b.max_amount), available = safeNumber(b.available_amount)
      if (!side || price <= 0 || min <= 0 || max < min || available < max || available > 100000000) return send(res,400,{ok:false,code:'INVALID_OFFER_DATA',message:'Максимальный лимит сделки не может превышать общий объём объявления.'})
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const current = await client.query("SELECT id,side,status FROM ex24_offers WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL FOR UPDATE",[offerUpdateMatch[1],user.id])
        if (!current.rowCount) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'OFFER_NOT_FOUND_OR_NOT_EDITABLE'}) }
        const openOrders = await client.query("SELECT COUNT(*)::int AS count FROM ex24_orders WHERE offer_id=$1 AND status IN ('created','accepted','paid','disputed')",[offerUpdateMatch[1]])
        if (Number(openOrders.rows[0]?.count||0)>0) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'OFFER_HAS_ACTIVE_ORDERS',message:'Нельзя менять параметры объявления, пока по нему есть незавершённые ордера. Дождитесь завершения или отмены всех сделок.'}) }
        if (['active','paused'].includes(current.rows[0].status) && current.rows[0].side !== side) {
          const sideCount=await client.query("SELECT COUNT(*)::int AS count FROM ex24_offers WHERE owner_id=$1 AND side=$2 AND status IN ('active','paused') AND deleted_at IS NULL AND id<>$3",[user.id,side,offerUpdateMatch[1]])
          if(Number(sideCount.rows[0]?.count||0)>=2){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'OFFER_SIDE_LIMIT_REACHED',side,limit:2,message:'Можно иметь не более двух активных или приостановленных объявлений на каждую сторону.'})}
        }
        if (side === 'sell') await assertSellOfferCapacity(client,user.id,available,offerUpdateMatch[1])
        const methods = Array.isArray(b.payment_methods) ? b.payment_methods.filter(x => typeof x === 'string').slice(0,8) : []
        const updated = await client.query(
          "UPDATE ex24_offers SET side=$1,price=$2,min_amount=$3,max_amount=$4,available_amount=$5,payment_methods=$6,terms=$7,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$8 AND owner_id=$9 AND deleted_at IS NULL RETURNING *",
          [side,price,min,max,available,methods,String(b.terms||'').slice(0,1000),offerUpdateMatch[1],user.id]
        )
        await client.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'offer_updated',offerUpdateMatch[1],JSON.stringify({side,price,min,max,available})])
        await client.query('COMMIT')
        return send(res,200,{ok:true,offer:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.message === 'INSUFFICIENT_OFFER_BALANCE') return send(res,409,{ok:false,code:error.message,message:'Недостаточно USDT для такого объёма. Баланс: '+Number(error.availableBalance||0).toLocaleString('ru-RU')+' USDT; уже размещено в активных объявлениях: '+Number(error.alreadyAdvertised||0).toLocaleString('ru-RU')+' USDT; сейчас можно указать максимум '+Number(error.maxOffer||0).toLocaleString('ru-RU')+' USDT.',available_balance:error.availableBalance,already_advertised:error.alreadyAdvertised,max_offer:error.maxOffer})
        throw error
      } finally { client.release() }
    }
    const offerDeleteMatch = req.url.match(/^\/api\/offers\/(\d+)$/)
    if (req.method === 'DELETE' && offerDeleteMatch) {
      const removed = await pool.query("UPDATE ex24_offers SET status='closed',auto_closed_by_reserve=FALSE,deleted_at=now() WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL RETURNING id",[offerDeleteMatch[1],user.id])
      if (!removed.rows.length) return send(res,404,{ok:false,code:'OFFER_NOT_FOUND_OR_NOT_OWNED'})
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'offer_deleted',offerDeleteMatch[1],JSON.stringify({soft_delete:true})])
      return send(res,200,{ok:true,deleted:true})
    }
    const offerStatusMatch = req.url.match(/^\/api\/offers\/(\d+)\/status$/)
    if (req.method === 'POST' && offerStatusMatch) {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req)
      if (!['active','paused','closed'].includes(b.status)) return send(res,400,{ok:false,code:'INVALID_STATUS'})
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const found = await client.query('SELECT id,side,available_amount,min_amount,deleted_at FROM ex24_offers WHERE id=$1 AND owner_id=$2 FOR UPDATE',[offerStatusMatch[1],user.id])
        if (!found.rowCount || found.rows[0].deleted_at) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'OFFER_NOT_FOUND_OR_NOT_OWNED'}) }
        if (b.status === 'active' && (Number(found.rows[0].available_amount)<=0 || Number(found.rows[0].available_amount)<Number(found.rows[0].min_amount))) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'OFFER_BALANCE_BELOW_MINIMUM',message:'Нельзя активировать объявление: доступный объём меньше минимальной суммы сделки.'}) }
        if (b.status === 'active' && found.rows[0].side === 'sell') await assertSellOfferCapacity(client,user.id,String(found.rows[0].available_amount),offerStatusMatch[1])
        const updated = await client.query('UPDATE ex24_offers SET status=$1,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2 AND owner_id=$3 RETURNING *',[b.status,offerStatusMatch[1],user.id])
        await client.query('COMMIT')
        return send(res,200,{ok:true,offer:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.message === 'INSUFFICIENT_OFFER_BALANCE') return send(res,409,{ok:false,code:error.message,message:'Нельзя активировать объявление: доступного баланса USDT недостаточно с учётом других активных объявлений.',available_balance:error.availableBalance,already_advertised:error.alreadyAdvertised,max_offer:error.maxOffer})
        throw error
      } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/offers') {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req)
      const side = b.side === 'buy' ? 'buy' : b.side === 'sell' ? 'sell' : null
      if (!side) return send(res, 400, { ok: false, code: 'INVALID_SIDE' })
      const price = safeNumber(b.price), min = safeNumber(b.min_amount), max = safeNumber(b.max_amount), available = safeNumber(b.available_amount)
      if (price <= 0 || min <= 0 || max < min || available < max || available > 100000000) return send(res, 400, { ok: false, code: 'INVALID_LIMITS', message: 'Максимальный лимит сделки не может превышать общий объём объявления.' })
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        // Per-user transaction lock prevents concurrent requests bypassing the 2+2 offer cap.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(user.id)])
        const sideCount=await client.query("SELECT COUNT(*)::int AS count FROM ex24_offers WHERE owner_id=$1 AND side=$2 AND status IN ('active','paused') AND deleted_at IS NULL",[user.id,side])
        if(Number(sideCount.rows[0]?.count||0)>=2){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'OFFER_SIDE_LIMIT_REACHED',side,limit:2,message:side==='buy'?'Можно иметь не более двух активных или приостановленных объявлений на покупку.':'Можно иметь не более двух активных или приостановленных объявлений на продажу.'})}
        if (side === 'sell') await assertSellOfferCapacity(client,user.id,available)
        const methods = Array.isArray(b.payment_methods) ? b.payment_methods.filter(x => typeof x === 'string').slice(0,8) : []
        const result = await client.query(
          `INSERT INTO ex24_offers (owner_id,side,price,min_amount,max_amount,available_amount,payment_methods,terms)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [user.id,side,price,min,max,available,methods,String(b.terms || '').slice(0,1000)]
        )
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'offer_created','Объявление опубликовано',$2,$3)",[user.id,'Ваше P2P-объявление №'+result.rows[0].id+' опубликовано.',String(result.rows[0].id)])
        await client.query('COMMIT')
        return send(res, 201, { ok: true, offer: result.rows[0] })
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.message === 'INSUFFICIENT_OFFER_BALANCE') return send(res,409,{ok:false,code:error.message,message:'Объём объявления превышает доступный баланс USDT с учётом других активных объявлений.',available_balance:error.availableBalance,already_advertised:error.alreadyAdvertised,max_offer:error.maxOffer})
        throw error
      } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/orders') {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req), offerId = Number(b.offer_id), amount = safeNumber(b.amount)
      if (!Number.isSafeInteger(offerId) || amount <= 0) return send(res, 400, { ok: false, code: 'INVALID_ORDER' })
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await client.query("SELECT * FROM ex24_offers WHERE id=$1 AND status='active' AND deleted_at IS NULL FOR UPDATE", [offerId])
        if (!result.rows.length) { await client.query('ROLLBACK'); return send(res, 404, { ok: false, code: 'OFFER_NOT_FOUND' }) }
        const offer = result.rows[0]
        if (offer.owner_id === user.id) { await client.query('ROLLBACK'); return send(res, 400, { ok: false, code: 'OWN_OFFER' }) }
        if (amount < Number(offer.min_amount) || amount > Number(offer.max_amount) || amount > Number(offer.available_amount)) { await client.query('ROLLBACK'); return send(res, 400, { ok: false, code: 'AMOUNT_OUT_OF_RANGE' }) }
        const buyer = offer.side === 'sell' ? user.id : offer.owner_id
        const seller = offer.side === 'sell' ? offer.owner_id : user.id
        // Prevent the same buyer from opening parallel active orders with this seller.
        // The advisory transaction lock makes the check safe under concurrent requests.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[buyer,seller])
        const existingPairOrder=await client.query("SELECT id FROM ex24_orders WHERE buyer_id=$1 AND seller_id=$2 AND status IN ('created','accepted','paid','disputed') LIMIT 1",[buyer,seller])
        if(existingPairOrder.rowCount){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ACTIVE_ORDER_WITH_SELLER',message:'У вас уже есть открытый ордер с этим продавцом. Завершите или отмените его, прежде чем создавать новый.'})}
        const useLedgerEscrow=LEDGER_MODE;
        let created;
        if(useLedgerEscrow) {
          created=await client.query("INSERT INTO ex24_orders (offer_id,buyer_id,seller_id,amount,price,status,expires_at,fee_rate,escrow_amount,escrow_status,escrow_provider) VALUES ($1,$2,$3,$4,$5,'accepted',now()+interval '45 minutes',CASE WHEN $2=$6 OR $3=$6 THEN 0 ELSE 0.002 END,$4,'held','ledger_v1') RETURNING *",[offerId,buyer,seller,amount,offer.price,OWNER_ID]);
          await client.query('INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[seller]);
          const amountText=amount.toFixed(6);
          await postLedgerEntry(client,{telegramId:seller,reference:'p2p:'+created.rows[0].id+':reserve',kind:'p2p_reserve',availableDelta:'-'+amountText,heldDelta:amountText,metadata:{order_id:String(created.rows[0].id),offer_id:String(offerId)}});
        } else {
          await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[seller]);
          const reserved=await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance-$2,updated_at=now() WHERE telegram_id=$1 AND test_balance >= $2 RETURNING test_balance::text',[seller,amount]);
          if(!reserved.rowCount){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'INSUFFICIENT_SELLER_BALANCE',message:'У продавца недостаточно USDT на тестовом балансе для резерва ордера.'})}
          created=await client.query("INSERT INTO ex24_orders (offer_id,buyer_id,seller_id,amount,price,status,expires_at,fee_rate,escrow_amount,escrow_status,escrow_provider) VALUES ($1,$2,$3,$4,$5,'accepted',now()+interval '45 minutes',CASE WHEN $2=$6 OR $3=$6 THEN 0 ELSE 0.002 END,$4,'held','legacy_test') RETURNING *",[offerId,buyer,seller,amount,offer.price,OWNER_ID]);
        }
        await client.query("UPDATE ex24_offers SET available_amount=available_amount-$1, status=CASE WHEN available_amount-$1=0 THEN 'closed' ELSE status END, auto_closed_by_reserve=CASE WHEN available_amount-$1=0 THEN TRUE ELSE auto_closed_by_reserve END WHERE id=$2", [amount,offerId])
        await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[created.rows[0].id,user.id,useLedgerEscrow?'Ордер автоматически открыт. USDT зарезервированы в защищённом внутреннем реестре до завершения или отмены сделки.':'Ордер автоматически открыт. USDT списаны с доступного тестового баланса и зарезервированы до завершения или отмены ордера.'])
        const sellerWallet = seller===user.id ? (useLedgerEscrow ? await client.query('SELECT available::text AS available_balance,held::text AS in_orders FROM ex24_ledger_accounts WHERE telegram_id=$1',[seller]) : await client.query(`SELECT w.test_balance::text AS available_balance,COALESCE((SELECT SUM(escrow_amount) FROM ex24_orders WHERE seller_id=$1 AND escrow_status='held' AND escrow_provider='legacy_test'),0)::text AS in_orders FROM ex24_wallet_accounts w WHERE w.telegram_id=$1`,[seller])) : null
        const orderId=created.rows[0].id
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_new','Новый ордер по объявлению',$2,$3),($4,'order_created','Ордер создан',$5,$3)",[seller,'По вашему объявлению открыт ордер №'+orderId+'.',String(orderId),buyer,'Ваш ордер №'+orderId+' открыт.'])
        await client.query('COMMIT')
        const noticeMarkup={inline_keyboard:[[{text:'Перейти к ордеру',web_app:{url:APP_URL+'?order_id='+orderId}}]]}
        for (const recipient of [{id:seller,text:'🟦 ZENVEX · НОВЫЙ ОРДЕР\n\nПо вашему объявлению создан ордер №'+orderId+'. USDT зарезервированы на время сделки.'},{id:buyer,text:'🟦 ZENVEX · ОРДЕР СОЗДАН\n\nВаш ордер №'+orderId+' открыт. Перейдите в чат сделки для продолжения.'}]) {
          try { await telegram('sendMessage',{chat_id:recipient.id,text:recipient.text,reply_markup:noticeMarkup}) }
          catch(error) { console.warn('NEW_ORDER_NOTIFY_FAILED',recipient.id,error.message) }
        }
        return send(res, 201, { ok: true, order: created.rows[0], wallet: sellerWallet?.rows?.[0] ? {available_balance:sellerWallet.rows[0].available_balance,in_orders:sellerWallet.rows[0].in_orders,total_balance:(Number(sellerWallet.rows[0].available_balance)+Number(sellerWallet.rows[0].in_orders)).toFixed(6)} : null, notice: useLedgerEscrow ? 'USDT зарезервированы во внутреннем реестре. Внешние переводы USDT пока не подключены.' : 'Тестовые USDT списаны с доступного баланса продавца и зарезервированы в ордере. RUB переводятся напрямую между участниками; реальные USDT-переводы не подключены.' })
      } catch (error) { await client.query('ROLLBACK'); if(error.message==='LEDGER_INSUFFICIENT_OR_INVALID_BALANCE') return send(res,409,{ok:false,code:'INSUFFICIENT_SELLER_LEDGER_BALANCE',message:'У продавца недостаточно доступных USDT для резерва ордера.'}); throw error } finally { client.release() }
    }
    const orderEvidenceMatch = req.url.match(/^\/api\/orders\/(\d+)\/evidence$/)
    if (orderEvidenceMatch && ['GET','POST'].includes(req.method)) {
      const found = await pool.query('SELECT id,buyer_id,seller_id,status FROM ex24_orders WHERE id=$1',[orderEvidenceMatch[1]])
      if (!found.rowCount) return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})
      const order=found.rows[0]
      const isOrderParticipant=[order.buyer_id,order.seller_id].includes(user.id)
      if(!isOrderParticipant && user.id!==OWNER_ID) return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'})
      if(req.method==='POST' && !isOrderParticipant) return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT',message:'Добавлять доказательства могут только участники ордера.'})
      if(req.method==='GET'){
        const items=await pool.query('SELECT e.id,e.sender_id,u.username AS sender_username,e.description,e.evidence_url,e.created_at FROM ex24_order_evidence e JOIN ex24_users u ON u.telegram_id=e.sender_id WHERE e.order_id=$1 ORDER BY e.id ASC LIMIT 100',[order.id])
        return send(res,200,{ok:true,evidence:items.rows})
      }
      if(order.status!=='disputed') return send(res,409,{ok:false,code:'APPEAL_REQUIRED',message:'Доказательства можно добавлять только во время открытой апелляции.'})
      const b=await readBody(req),description=String(b.description||'').trim(),evidenceUrl=String(b.url||'').trim()
      if(description.length<3||description.length>1500) return send(res,400,{ok:false,code:'INVALID_EVIDENCE_DESCRIPTION'})
      if(evidenceUrl && (!/^https:\/\//i.test(evidenceUrl)||evidenceUrl.length>1500)) return send(res,400,{ok:false,code:'INVALID_EVIDENCE_URL'})
      const [count,recent]=await Promise.all([
        pool.query('SELECT COUNT(*)::int AS count FROM ex24_order_evidence WHERE order_id=$1',[order.id]),
        pool.query("SELECT COUNT(*)::int AS count FROM ex24_order_evidence WHERE sender_id=$1 AND created_at>=now()-interval '10 minutes'",[user.id])
      ])
      if(count.rows[0].count>=20) return send(res,429,{ok:false,code:'EVIDENCE_LIMIT_REACHED',message:'Для одного ордера можно добавить не более 20 доказательств.'})
      if(recent.rows[0].count>=10) return send(res,429,{ok:false,code:'EVIDENCE_RATE_LIMIT',message:'Слишком много вложений. Попробуйте позже.'})
      const saved=await pool.query('INSERT INTO ex24_order_evidence(order_id,sender_id,description,evidence_url) VALUES($1,$2,$3,$4) RETURNING id,sender_id,description,evidence_url,created_at',[order.id,user.id,description,evidenceUrl||null])
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'appeal_evidence_added',String(order.id),JSON.stringify({evidence_id:saved.rows[0].id,has_url:!!evidenceUrl})])
      return send(res,201,{ok:true,evidence:{...saved.rows[0],sender_username:user.username||null}})
    }
    const orderMessagesMatch = req.url.match(/^\/api\/orders\/(\d+)\/messages$/)
    if (orderMessagesMatch && ['GET','POST'].includes(req.method)) {
      const orderResult = await pool.query('SELECT id,buyer_id,seller_id FROM ex24_orders WHERE id=$1',[orderMessagesMatch[1]])
      if (!orderResult.rows.length) return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})
      const order = orderResult.rows[0]
      if (![order.buyer_id,order.seller_id].includes(user.id)) return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'})
      if (req.method === 'GET') {
        const messages = await pool.query(`SELECT m.id,m.sender_id,u.username AS sender_username,m.message,m.created_at
          FROM ex24_order_messages m JOIN ex24_users u ON u.telegram_id=m.sender_id
          WHERE m.order_id=$1 ORDER BY m.id ASC LIMIT 300`,[order.id])
        return send(res,200,{ok:true,messages:messages.rows})
      }
      const b = await readBody(req), message = String(b.message || '').trim()
      if (!message || message.length > 2000) return send(res,400,{ok:false,code:'INVALID_MESSAGE'})
      const recentMessages=await pool.query("SELECT COUNT(*)::int AS count FROM ex24_order_messages WHERE sender_id=$1 AND created_at>=now()-interval '1 minute'",[user.id])
      if(recentMessages.rows[0].count>=20) { await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'chat_rate_limited',String(order.id),JSON.stringify({window_seconds:60,limit:20})]); return send(res,429,{ok:false,code:'MESSAGE_RATE_LIMIT',message:'Слишком много сообщений. Подождите минуту и попробуйте снова.'}) }
      const saved = await pool.query('INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3) RETURNING id,sender_id,message,created_at',[order.id,user.id,message])
      return send(res,201,{ok:true,message:{...saved.rows[0],sender_username:user.username||null}})
    }
    const orderActionMatch = req.url.match(/^\/api\/orders\/(\d+)\/action$/)
    if (req.method === 'POST' && orderActionMatch) {
      const b = await readBody(req), action = String(b.action || '')
      const client = await pool.connect()
      let notify = null
      let botEvent = null
      try {
        await client.query('BEGIN')
        const found = await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[orderActionMatch[1]])
        if (!found.rows.length) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'}) }
        const order = found.rows[0]
        if (![order.buyer_id,order.seller_id].includes(user.id)) { await client.query('ROLLBACK'); return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'}) }
        if((order.escrow_provider==='legacy_test'&&!WALLET_MODE.legacyWalletEnabled)||(order.escrow_provider==='ledger_v1'&&!LEDGER_MODE)){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ESCROW_WALLET_MODE_DISABLED'});}
        const otherId = user.id===order.buyer_id ? order.seller_id : order.buyer_id
        let updated
        if (action === 'accept' && user.id === order.seller_id && order.status === 'created') {
          updated = await client.query("UPDATE ex24_orders SET status='accepted',updated_at=now() WHERE id=$1 RETURNING *",[order.id])
        } else if (action === 'mark_paid' && user.id === order.buyer_id && order.status === 'accepted' && !order.cancel_requested_at) {
          updated = await client.query("UPDATE ex24_orders SET status='paid',updated_at=now() WHERE id=$1 RETURNING *",[order.id])
        } else if (action === 'complete' && user.id === order.seller_id && order.status === 'paid' && !order.cancel_requested_at) {
          if (order.escrow_status !== 'held' || !escrowCoversOrder(order)) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'}) }
          let fee
          if(order.escrow_provider==='ledger_v1') {
            fee=await settleLedgerP2POrder(client,order);
          } else {
            const feeRate = order.buyer_id===OWNER_ID||order.seller_id===OWNER_ID ? 0 : Number(order.fee_rate || 0.002)
            fee = Number((Number(order.amount)*feeRate).toFixed(6))
            const buyerCredit = Number((Number(order.amount)-fee).toFixed(6))
            // The platform fee belongs only to the configured project owner, never to all staff accounts.
            await client.query("INSERT INTO ex24_users (telegram_id,first_name,role) VALUES ($1,'Владелец ZENVEX','superadmin') ON CONFLICT (telegram_id) DO UPDATE SET role='superadmin'",[OWNER_ID])
            await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1),($2) ON CONFLICT (telegram_id) DO NOTHING',[order.buyer_id,OWNER_ID])
            const feeRecord = await client.query('INSERT INTO ex24_p2p_fees(order_id,amount) VALUES($1,$2) ON CONFLICT (order_id) DO NOTHING RETURNING id',[order.id,fee])
            if (!feeRecord.rowCount) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ORDER_FEE_ALREADY_POSTED'}) }
            await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.buyer_id,buyerCredit])
            if (fee > 0) { await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[OWNER_ID,fee]); await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_fee',$2,$3)",[OWNER_ID,fee,'Комиссия биржи за ордер №'+order.id]) }
            await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_sell',$2,$3)",[order.seller_id,order.amount,'Продажа USDT · ордер №'+order.id])
            await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_buy',$2,$3)",[order.buyer_id,buyerCredit,'Покупка USDT · ордер №'+order.id])
  
          }
          await client.query("UPDATE ex24_orders SET escrow_status='released',fee_amount=$2 WHERE id=$1",[order.id,fee])
          updated = await client.query("UPDATE ex24_orders SET status='completed',completed_at=now(),updated_at=now() WHERE id=$1 RETURNING *",[order.id])
        } else if (action === 'cancel' && user.id === order.buyer_id && ['created','accepted'].includes(order.status) && !order.cancel_requested_at) {
          if (order.escrow_status==='held' && escrowAmountPositive(order)) {
            if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
            else {
              await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[order.seller_id])
              await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,order.escrow_amount])
            }
          }
          await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
          await client.query("UPDATE ex24_orders SET escrow_status=CASE WHEN escrow_status='held' THEN 'refunded' ELSE escrow_status END WHERE id=$1",[order.id])
          updated = await client.query("UPDATE ex24_orders SET status='cancelled',cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id])
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,'Ордер отменён участником до отметки об оплате.'])
        } else if (action === 'cancel_request' && user.id === order.seller_id && ['accepted','paid'].includes(order.status) && !order.cancel_requested_at) {
          const paidOrder=order.status==='paid'
          updated = await client.query("UPDATE ex24_orders SET cancel_requested_by=$2,cancel_requested_at=now(),cancel_request_expires_at=CASE WHEN $3 THEN NULL ELSE now()+interval '24 hours' END,updated_at=now() WHERE id=$1 RETURNING *",[order.id,user.id,paidOrder])
          const who = user.username ? '@'+user.username : user.first_name
          const requestMessage=paidOrder?'Продавец '+who+' предложил отменить ордер после отметки оплаты. Покупатель должен подтвердить или отклонить предложение, либо участники могут открыть апелляцию. До решения резерв не перемещается.':'Продавец '+who+' предложил отменить ордер. Покупатель должен подтвердить или отклонить предложение в карточке сделки. До решения сделка остаётся активной.'
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,requestMessage])
          notify={to:otherId,text:paidOrder?'⚠️ ZENVEX · ПРЕДЛОЖЕНИЕ ОТМЕНЫ ПОСЛЕ ОПЛАТЫ\nПродавец предложил отменить сделку. Открой ордер и подтверди или отклони предложение. Резерв остаётся без изменений.':'⚠️ ZENVEX · Предложение отмены ордера №'+order.id+'\nПродавец предложил отменить сделку. Открой ордер в мини-приложении и подтверди или отклони предложение.'}
        } else if (action === 'cancel_approve' && [order.buyer_id,order.seller_id].includes(user.id) && user.id !== order.cancel_requested_by && ['accepted','paid'].includes(order.status) && order.cancel_requested_at) {
          if (order.escrow_status==='held' && escrowAmountPositive(order)) {
            if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
            else {
              await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[order.seller_id])
              await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,order.escrow_amount])
            }
          }
          await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
          await client.query("UPDATE ex24_orders SET escrow_status=CASE WHEN escrow_status='held' THEN 'refunded' ELSE escrow_status END WHERE id=$1",[order.id])
          updated = await client.query("UPDATE ex24_orders SET status='cancelled',cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id])
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,'Запрос отмены подтверждён. Ордер отменён, резерв возвращён в объявление.'])
          notify={to:otherId,text:'✅ Запрос отмены ордера №'+order.id+' подтверждён. Сделка отменена.'}
        } else if (action === 'cancel_reject' && [order.buyer_id,order.seller_id].includes(user.id) && user.id !== order.cancel_requested_by && ['accepted','paid'].includes(order.status) && order.cancel_requested_at) {
          updated = await client.query("UPDATE ex24_orders SET cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id])
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,'Запрос отмены отклонён. Ордер продолжается; после отметки оплаты 45-минутный срок не действует.'])
          notify={to:otherId,text:'↩️ Запрос отмены ордера №'+order.id+' отклонён. Сделка продолжается.'}
        } else if (action === 'appeal_close' && order.status === 'disputed' && order.appeal_opened_by === user.id) {
          const postCompletionAppeal=order.appeal_previous_status==='completed'
          if (!postCompletionAppeal && (order.escrow_status !== 'held' || !escrowCoversOrder(order) || !escrowAmountPositive(order))) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'}) }
          const restoredStatus=postCompletionAppeal?'completed':(['created','accepted','paid'].includes(order.appeal_previous_status)?order.appeal_previous_status:'accepted')
          updated = await client.query("UPDATE ex24_orders SET status=$2,appeal_previous_status=NULL,appeal_opened_by=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,restoredStatus])
          const closeMessage=postCompletionAppeal?'Участник закрыл апелляцию по завершённой сделке. Статус завершения сохранён; ранее распределённые средства не изменялись.':'Участник, открывший апелляцию, закрыл её. Ордер возвращён к предыдущему этапу, резерв USDT сохранён.'
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,closeMessage])
          notify={to:otherId,text:'↩️ Апелляция по ордеру №'+order.id+' закрыта инициатором. Открой ордер, чтобы посмотреть обновление.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}}
        } else if (action === 'appeal' && (['created','accepted','paid'].includes(order.status) || (order.status==='completed' && order.completed_at && new Date(order.completed_at).getTime()>=Date.now()-7*24*60*60*1000))) {
          updated = await client.query("UPDATE ex24_orders SET status='disputed',appeal_previous_status=$2,appeal_opened_by=$3,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,order.status,user.id])
        } else {
          await client.query('ROLLBACK')
          return send(res,409,{ok:false,code:'ACTION_NOT_ALLOWED'})
        }
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'order_action',String(order.id),JSON.stringify({action,from:order.status,to:updated.rows[0].status})])
        if(updated.rows[0].status==='completed') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_completed','Ордер завершён',$2,$3),($4,'order_completed','Ордер завершён',$5,$3)",[order.buyer_id,'Сделка №'+order.id+' успешно завершена. USDT зачислены на баланс.',String(order.id),order.seller_id,'Сделка №'+order.id+' успешно завершена.'])
          botEvent={text:'✅ ZENVEX · СДЕЛКА ЗАВЕРШЕНА\n\nОрдер №'+order.id+' успешно завершён. Средства распределены согласно условиям сделки.'}
        } else if(updated.rows[0].status==='cancelled') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_cancelled','Ордер отменён',$2,$3),($4,'order_cancelled','Ордер отменён',$5,$3)",[order.buyer_id,'Сделка №'+order.id+' отменена.',String(order.id),order.seller_id,'Сделка №'+order.id+' отменена.'])
          botEvent={text:'❌ ZENVEX · ОРДЕР ОТМЕНЁН\n\nОрдер №'+order.id+' отменён. Резерв по сделке обработан.'}
        } else if(updated.rows[0].status==='paid') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_paid','Покупатель отметил оплату',$2,$3),($4,'order_paid','Оплата отмечена',$5,$3)",[order.seller_id,'Покупатель отметил отправку оплаты по ордеру №'+order.id+'.',String(order.id),order.buyer_id,'Вы отметили отправку оплаты по ордеру №'+order.id+'.'])
          botEvent={text:'💳 ZENVEX · ОПЛАТА ОТМЕЧЕНА\n\nПокупатель отметил отправку оплаты по ордеру №'+order.id+'. Проверьте статус сделки в Mini App.'}
        } else if(updated.rows[0].status==='disputed') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_appeal','Открыта апелляция',$2,$3),($4,'order_appeal','Открыта апелляция',$5,$3)",[order.buyer_id,'По ордеру №'+order.id+' открыта апелляция.',String(order.id),order.seller_id,'По ордеру №'+order.id+' открыта апелляция.'])
          botEvent={text:'⚠️ ZENVEX · ОТКРЫТА АПЕЛЛЯЦИЯ\n\nПо ордеру №'+order.id+' открыта апелляция. Ожидайте решения поддержки.'}
        } else if(action==='accept') {
          botEvent={text:'🟦 ZENVEX · ОРДЕР ПРИНЯТ\n\nПродавец принял ордер №'+order.id+'. Покупатель может перейти к оплате.'}
        } else if(action==='appeal_close') {
          botEvent={text:'↩️ ZENVEX · АПЕЛЛЯЦИЯ ЗАКРЫТА\n\nАпелляция по ордеру №'+order.id+' закрыта. Сделка возвращена к прежнему этапу.'}
        }
        await client.query('COMMIT')
        const orderMarkup={inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}
        if(botEvent) {
          for(const recipientId of [order.buyer_id,order.seller_id]) {
            try { await telegram('sendMessage',{chat_id:recipientId,text:botEvent.text,reply_markup:orderMarkup}) }
            catch(error) { console.warn('ORDER_STATUS_NOTIFY_FAILED',recipientId,error.message) }
          }
        } else if(notify) {
          try { await telegram('sendMessage',{chat_id:notify.to,text:notify.text,...(notify.reply_markup?{reply_markup:notify.reply_markup}:{reply_markup:orderMarkup})}) }
          catch(error) { console.warn('ORDER_CANCEL_NOTIFY_FAILED',error.message) }
        }
        return send(res,200,{ok:true,order:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const orderStatusMatch = req.url.match(/^\/api\/orders\/(\d+)\/status$/)
    if (req.method === 'POST' && orderStatusMatch) {
      if (!['operator','admin','superadmin'].includes(user.role)) return send(res,403,{ok:false,code:'STAFF_REQUIRED'})
      const b = await readBody(req)
      if (b.status !== 'disputed') return send(res,400,{ok:false,code:'USE_ORDER_ACTION_FOR_SETTLEMENT'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[orderStatusMatch[1]])
        if(!found.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})}
        const order=found.rows[0]
        if(!['created','accepted','paid'].includes(order.status)){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ORDER_NOT_ELIGIBLE_FOR_APPEAL'})}
        const updated=await client.query("UPDATE ex24_orders SET status='disputed',appeal_previous_status=$2,appeal_opened_by=$3,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,order.status,user.id])
        await client.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'order_status_changed',String(order.id),JSON.stringify({status:'disputed',previous_status:order.status,source:'staff'})])
        const appealBody='По ордеру №'+order.id+' сотрудником поддержки открыта апелляция. Ожидайте решения и при необходимости добавьте доказательства в карточке ордера.'
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_appeal','Открыта апелляция',$2,$3),($4,'order_appeal','Открыта апелляция',$5,$3)",[order.buyer_id,appealBody,String(order.id),order.seller_id,appealBody])
        await client.query('COMMIT')
        const appealMarkup={inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}
        for(const recipientId of [order.buyer_id,order.seller_id]) {
          try { await telegram('sendMessage',{chat_id:recipientId,text:'⚠️ ZENVEX · ОТКРЫТА АПЕЛЛЯЦИЯ\n\nПо ордеру №'+order.id+' сотрудником поддержки открыта апелляция. Откройте карточку сделки, чтобы посмотреть детали и добавить доказательства.',reply_markup:appealMarkup}) }
          catch(error) { console.warn('STAFF_APPEAL_NOTIFY_FAILED',recipientId,error.message) }
        }
        return send(res,200,{ok:true,order:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const ratingMatch = req.url.match(/^\/api\/orders\/(\d+)\/rating$/)
    if (req.method === 'POST' && ratingMatch) {
      const b = await readBody(req), score = Number(b.score), comment = String(b.comment || '').trim().slice(0,500), isAnonymous = b.anonymous === true
      if (!Number.isInteger(score) || score < 1 || score > 5) return send(res,400,{ok:false,code:'INVALID_RATING'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const orderResult = await client.query("SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE",[ratingMatch[1]])
        if (!orderResult.rows.length) { await client.query('ROLLBACK'); return send(res,400,{ok:false,code:'ORDER_NOT_COMPLETED'}) }
        const order = orderResult.rows[0]
        if (![order.buyer_id,order.seller_id].includes(user.id)) { await client.query('ROLLBACK'); return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'}) }
        if (order.status!=='completed') { await client.query('ROLLBACK'); return send(res,400,{ok:false,code:'ORDER_NOT_COMPLETED'}) }
        const ratedUser = order.buyer_id === user.id ? order.seller_id : order.buyer_id
        const saved = await client.query('INSERT INTO ex24_order_ratings (order_id,rater_id,rated_user_id,score,comment,is_anonymous) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,score,comment,created_at,is_anonymous',[order.id,user.id,ratedUser,score,comment,isAnonymous])
        await client.query('COMMIT')
        return send(res,201,{ok:true,rating:saved.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.code === '23505') return send(res,409,{ok:false,code:'ALREADY_RATED'})
        throw error
      } finally { client.release() }
    }
    const singleOrderMatch=req.url.match(/^\/api\/orders\/(\d+)$/)
    if (req.method === 'GET' && singleOrderMatch) {
      const result=await pool.query(`SELECT o.*, b.first_name AS buyer_name,b.username AS buyer_username,b.role AS buyer_role,b.verified_maker_override AS buyer_verified_maker,s.first_name AS seller_name,s.username AS seller_username,s.role AS seller_role,s.verified_maker_override AS seller_verified_maker, CASE WHEN o.buyer_id=$1 THEN s.telegram_id ELSE b.telegram_id END AS counterparty_id, CASE WHEN o.buyer_id=$1 THEN s.uid ELSE b.uid END AS counterparty_uid, CASE WHEN o.buyer_id=$1 THEN s.first_name ELSE b.first_name END AS counterparty_name, CASE WHEN o.buyer_id=$1 THEN s.role ELSE b.role END AS counterparty_role, CASE WHEN o.buyer_id=$1 THEN s.verified_maker_override ELSE b.verified_maker_override END AS counterparty_verified_maker, EXISTS(SELECT 1 FROM ex24_order_ratings r WHERE r.order_id=o.id AND r.rater_id=$1) AS rated_by_me FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id WHERE o.id=$2 AND (o.buyer_id=$1 OR o.seller_id=$1) LIMIT 1`,[user.id,Number(singleOrderMatch[1])])
      if(!result.rows.length)return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})
      return send(res,200,{ok:true,order:result.rows[0]})
    }
    if (req.method === 'GET' && req.url === '/api/orders') {
      const result = await pool.query(`SELECT o.*, b.first_name AS buyer_name,b.username AS buyer_username,b.role AS buyer_role,b.verified_maker_override AS buyer_verified_maker,s.first_name AS seller_name,s.username AS seller_username,s.role AS seller_role,s.verified_maker_override AS seller_verified_maker, CASE WHEN o.buyer_id=$1 THEN s.telegram_id ELSE b.telegram_id END AS counterparty_id, CASE WHEN o.buyer_id=$1 THEN s.uid ELSE b.uid END AS counterparty_uid, CASE WHEN o.buyer_id=$1 THEN s.first_name ELSE b.first_name END AS counterparty_name, CASE WHEN o.buyer_id=$1 THEN s.role ELSE b.role END AS counterparty_role, CASE WHEN o.buyer_id=$1 THEN s.verified_maker_override ELSE b.verified_maker_override END AS counterparty_verified_maker, EXISTS(SELECT 1 FROM ex24_order_ratings r WHERE r.order_id=o.id AND r.rater_id=$1) AS rated_by_me FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id WHERE o.buyer_id=$1 OR o.seller_id=$1 ORDER BY o.created_at DESC LIMIT 100`, [user.id])
      return send(res, 200, { ok: true, orders: result.rows })
    }
    const roleMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/role$/)
    if (req.method === 'POST' && roleMatch) {
      if (user.id !== OWNER_ID) return send(res, 403, { ok: false, code: 'SUPERADMIN_REQUIRED' })
      const b = await readBody(req)
      if (!['user','operator','admin'].includes(b.role)) return send(res, 400, { ok: false, code: 'INVALID_ROLE' })
      if (roleMatch[1] === OWNER_ID) return send(res,409,{ok:false,code:'OWNER_ROLE_LOCKED'})
      const changed = await pool.query('UPDATE ex24_users SET role=$1, updated_at=now() WHERE telegram_id=$2 RETURNING telegram_id', [b.role,roleMatch[1]])
      if (!changed.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)', [user.id,'role_changed',roleMatch[1],JSON.stringify({role:b.role})])
      return send(res, 200, { ok: true })
    }
    return send(res, 404, { ok: false, error: 'Not found' })
  } catch (error) {
    console.error('API_ERROR', error.message)
    return send(res, 500, { ok: false, code: 'INTERNAL_ERROR' })
  }
}

async function fetchTronTransferEvents(txid,headers,base,contract) {
  const response=await fetch(base+'/v1/transactions/'+encodeURIComponent(txid)+'/events?only_confirmed=true',{headers,signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw new Error('TRON_EVENT_LOOKUP_HTTP_'+response.status);
  const payload=await response.json();
  if(payload.success===false) throw new Error('TRON_EVENT_LOOKUP_FAILED');
  return (Array.isArray(payload.data)?payload.data:[]).filter(event=>
    event.event_name==='Transfer' &&
    event.contract_address===contract &&
    Number.isSafeInteger(Number(event.event_index)) &&
    event._unconfirmed!==true
  );
}
function tronTransferMatchKey(from,to,value) {
  return [String(from||''),String(to||''),String(value||'')].join('|');
}
async function scanTronAddress(telegramId,address) {
  const base=(process.env.TRONGRID_API_BASE_URL||'https://api.trongrid.io').replace(/\/$/,'');
  const contract='TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const params=new URLSearchParams({only_confirmed:'true',only_to:'true',limit:'200',contract_address:contract});
  const headers={accept:'application/json'};
  if(process.env.TRONGRID_API_KEY) headers['TRON-PRO-API-KEY']=process.env.TRONGRID_API_KEY;
  let fingerprint=null,pagesScanned=0,inserted=0,paginationTruncated=false,identityUnresolved=0;
  const maxPages=10;
  const eventCache=new Map();
  while(pagesScanned<maxPages) {
    const pageParams=new URLSearchParams(params);
    if(fingerprint) pageParams.set('fingerprint',fingerprint);
    const response=await fetch(base+'/v1/accounts/'+encodeURIComponent(address)+'/transactions/trc20?'+pageParams.toString(),{headers,signal:AbortSignal.timeout(12000)});
    if(!response.ok) {
      console.warn('TRON_DEPOSIT_SCAN_FAILED',response.status);
      return {ok:false,inserted,pagesScanned,paginationTruncated,identityUnresolved};
    }
    const payload=await response.json();
    const transfers=Array.isArray(payload.data)?payload.data:[];
    pagesScanned++;
    for(const item of transfers) {
      if(item.type!=='Transfer'||item.to!==address||item.token_info?.address!==contract||item.success===false) continue;
      const rawValue=String(item.value||'');
      const txid=String(item.transaction_id||'').toLowerCase();
      const fromAddress=String(item.from||'');
      const blockTimestamp=Number(item.block_timestamp)||null;
      if(!/^[0-9]+$/.test(rawValue)||!/^([0-9a-f]{64})$/.test(txid)) continue;
      if(Number(item.token_info?.decimals)!==6||!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(fromAddress)) continue;
      const whole=rawValue.length>6?rawValue.slice(0,-6):'0';
      const fraction=rawValue.padStart(7,'0').slice(-6);
      const amount=(whole+'.'+fraction).replace(/^0+(?=\d)/,'');
      if(!/[1-9]/.test(rawValue)) continue;

      // Resolve the canonical event log index for this exact TRC-20 Transfer.
      // Account history omits event_index; never invent an identity from amount/time.
      if(!eventCache.has(txid)) {
        try {
          const events=await fetchTronTransferEvents(txid,headers,base,contract);
          const grouped=new Map();
          for(const event of events) {
            const result=event.result||{};
            const key=tronTransferMatchKey(result.from,result.to,result.value);
            if(!grouped.has(key)) grouped.set(key,[]);
            grouped.get(key).push(Number(event.event_index));
          }
          eventCache.set(txid,grouped);
        } catch(error) {
          console.warn('TRON_EVENT_IDENTITY_LOOKUP_FAILED',txid,error.message);
          eventCache.set(txid,null);
        }
      }
      const grouped=eventCache.get(txid);
      if(!grouped) { identityUnresolved++; continue; }
      const matchKey=tronTransferMatchKey(fromAddress,address,rawValue);
      const indexes=grouped.get(matchKey);
      if(!indexes||!indexes.length) { identityUnresolved++; continue; }
      const eventIndex=indexes.shift();
      const transferKey=txid+':'+String(eventIndex);
      const result=await pool.query(
        "INSERT INTO ex24_tron_deposits(telegram_id,address,txid,transfer_key,event_index,from_address,amount,block_timestamp) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(transfer_key) DO NOTHING RETURNING id",
        [telegramId,address,txid,transferKey,eventIndex,fromAddress,amount,blockTimestamp]
      );
      inserted+=result.rowCount;
    }
    fingerprint=payload.meta?.fingerprint||null;
    if(!fingerprint||transfers.length===0) break;
    if(pagesScanned===maxPages) paginationTruncated=true;
  }
  const creditResult=await creditConfirmedTronDeposits(String(telegramId),100);
  await pool.query('UPDATE ex24_tron_deposit_addresses SET last_scanned_at=now() WHERE telegram_id=$1',[telegramId]);
  return {ok:true,inserted,pagesScanned,paginationTruncated,identityUnresolved,credited:creditResult.credited};
}

let tronAutoScanRunning=false
async function runTronAutoScan() {
  if(!pool||!WALLET_MODE.mainnetDepositsEnabled||tronAutoScanRunning) return
  tronAutoScanRunning=true
  let lockClient=null
  try {
    lockClient=await pool.connect()
    const lock=await lockClient.query('SELECT pg_try_advisory_lock($1) AS locked',[824202614])
    if(!lock.rows[0]?.locked) return
    const addresses=await pool.query("SELECT telegram_id,address FROM ex24_tron_deposit_addresses WHERE custody_provider='turnkey' ORDER BY id")
    for(const entry of addresses.rows) {
      try {
        const result=await scanTronAddress(entry.telegram_id,entry.address)
        if(result.ok) console.log('TRON_AUTO_SCAN_OK',JSON.stringify({telegramId:entry.telegram_id,pages:result.pagesScanned,newDeposits:result.inserted,credited:result.credited||0,truncated:result.paginationTruncated}))
        else console.warn('TRON_AUTO_SCAN_FAILED',entry.telegram_id)
      } catch(error) { console.error('TRON_AUTO_SCAN_ERROR',entry.telegram_id,error.message) }
    }
  } catch(error) { console.error('TRON_AUTO_SCAN_LOOP_ERROR',error.message) }
  finally {
    if(lockClient) {
      try { await lockClient.query('SELECT pg_advisory_unlock($1)',[824202614]) } catch {}
      lockClient.release()
    }
    tronAutoScanRunning=false
  }
}
function startTronAutoScanner() {
  if(!pool||!WALLET_MODE.mainnetDepositsEnabled) return
  setInterval(()=>{void runTronAutoScan()},60000).unref?.()
  setTimeout(()=>{void runTronAutoScan()},5000).unref?.()
}

async function expireP2POrders() {
  if (!pool) return
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const expired = await client.query("SELECT * FROM ex24_orders WHERE status IN ('created','accepted') AND ((cancel_requested_at IS NULL AND expires_at IS NOT NULL AND expires_at<=now()) OR (status='accepted' AND cancel_requested_at IS NOT NULL AND cancel_request_expires_at IS NOT NULL AND cancel_request_expires_at<=now())) AND ((escrow_provider='legacy_test' AND $1::boolean) OR (escrow_provider='ledger_v1' AND $2::boolean)) ORDER BY COALESCE(cancel_request_expires_at,expires_at),id LIMIT 50 FOR UPDATE SKIP LOCKED",[WALLET_MODE.legacyWalletEnabled,LEDGER_MODE])
    for (const order of expired.rows) {
      if (order.escrow_status === 'held' && escrowAmountPositive(order)) {
        if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
        else {
          await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[order.seller_id])
          await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,order.escrow_amount])
        }
      }
      await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
      const cancelRequestExpired = order.status==='accepted' && order.cancel_request_expires_at && new Date(order.cancel_request_expires_at).getTime() <= Date.now()
      await client.query("UPDATE ex24_orders SET status='cancelled',escrow_status=CASE WHEN escrow_status='held' THEN 'refunded' ELSE escrow_status END,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1",[order.id])
      const expiryMessage = cancelRequestExpired ? 'Срок ответа на запрос отмены истёк. Ордер автоматически отменён через 24 часа.' : (order.escrow_provider==='ledger_v1' ? 'Время оплаты истекло. Ордер автоматически отменён, резерв USDT возвращён во внутренний реестр продавца.' : 'Время оплаты истекло. Ордер автоматически отменён, резерв тестовых USDT возвращён продавцу.')
      await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,order.seller_id,expiryMessage])
      await client.query("INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'order_auto_expired',$2,$3)",[order.seller_id,String(order.id),JSON.stringify({reason:cancelRequestExpired?'cancel_request_24_hour_timeout':'45_minute_timeout'})])
      await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_cancelled','Ордер отменён автоматически',$2,$3),($4,'order_cancelled','Ордер отменён автоматически',$5,$3)",[order.buyer_id,expiryMessage,String(order.id),order.seller_id,expiryMessage])
    }
    await client.query('COMMIT')
    for(const order of expired.rows) {
      for(const recipientId of [order.buyer_id,order.seller_id]) {
        try { await telegram('sendMessage',{chat_id:recipientId,text:'⌛ ZENVEX · ОРДЕР ОТМЕНЁН АВТОМАТИЧЕСКИ\n\nОрдер №'+order.id+' отменён по истечении срока. Резерв обработан согласно правилам сделки.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}}) }
        catch(error) { console.warn('ORDER_EXPIRY_NOTIFY_FAILED',recipientId,error.message) }
      }
    }
  } catch (error) { await client.query('ROLLBACK'); console.error('P2P_ORDER_EXPIRY_FAILED:',error.message) } finally { client.release() }
}

setInterval(() => { void expireP2POrders() }, 30000).unref?.()

const server = http.createServer((req,res) => { void route(req,res) })
server.listen(PORT, '0.0.0.0', async () => {
  console.log(`EX24 Telegram API listening on ${PORT}`)
  if (pool) {
    try { await pool.query(schema); if (TEST_MODE) { const repaired = await pool.query("UPDATE ex24_offers SET max_amount=CASE WHEN available_amount>=min_amount AND max_amount>available_amount THEN available_amount ELSE max_amount END,status=CASE WHEN available_amount<min_amount THEN 'closed' ELSE status END,updated_at=now() WHERE side='sell' AND status='active' AND deleted_at IS NULL AND (max_amount>available_amount OR available_amount<min_amount) RETURNING id"); if (repaired.rowCount) console.log('TEST_MODE_OFFER_LIMITS_REPAIRED',repaired.rowCount) } console.log('EX24_DATABASE_READY'); startTronAutoScanner() }
    catch (error) { console.error('EX24_DATABASE_INIT_FAILED', error.message) }
  } else console.warn('DATABASE_URL missing; persistent API routes disabled')
  try {
    await telegram('deleteWebhook', { drop_pending_updates: false })
    await telegram('setChatMenuButton', { menu_button: { type: 'web_app', text: 'ZENVEX', web_app: { url: APP_URL } } })
    await telegram('setMyDescription', { description: 'ZENVEX — полноценная мини-биржа для обмена USDT и RUB.\n\nПокупайте и продавайте USDT напрямую с другими пользователями.\n\n• Сделки через ордера с фиксацией условий и резервированием средств.\n• Удобный выбор предложений и способов оплаты.\n• Рейтинг и отзывы участников для оценки контрагентов.\n• История операций, уведомления и поддержка.\n\nОткройте мини-приложение ZENVEX и управляйте сделками в одном месте.' })
    await telegram('setMyShortDescription', { short_description: "Наша биржа предлагает:\n• Анонимность\n• Не требует КУС\n• Полноценная биржа\n• Без ограничений\n• Нет Т1\nИ многое другое 🤝" })
    await telegram('setMyCommands', { commands: [{ command: 'start', description: 'Открыть ZENVEX' }] })
    await telegram('setMyCommands', { scope: { type: 'chat', chat_id: Number(OWNER_ID) }, commands: [
      { command: 'start', description: 'Открыть ZENVEX' },
      { command: 'admin', description: 'Панель владельца' },
      { command: 'id', description: 'Мой Telegram ID' },
      { command: 'grantadmin', description: 'Назначить администратора' },
      { command: 'reply', description: 'Ответить пользователю' }
    ] })
    console.log('Telegram Mini App menu button and bot profile configured')
  } catch (error) { console.error('Could not configure Telegram menu button:', error.message) }
  void poll()
})
let offset = 0, stopping = false, pollingClient = null
const POLLING_LOCK_ID = 240024
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function acquirePollingLock() {
  if (!pool) return true
  while (!stopping && !pollingClient) {
    const client = await pool.connect()
    try {
      const result = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [POLLING_LOCK_ID])
      if (result.rows[0]?.locked) {
        pollingClient = client
        console.log('TELEGRAM_POLLING_LOCK_ACQUIRED')
        return true
      }
      client.release()
      console.log('Telegram polling already active on another instance; waiting for lock')
    } catch (error) {
      client.release()
      console.error('Could not acquire Telegram polling lock:', error.message)
    }
    await sleep(5000)
  }
  return Boolean(pollingClient) || !pool
}
async function poll() {
  if (!(await acquirePollingLock())) return
  while (!stopping) {
    try {
      const updates = await telegram('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] })
      for (const update of updates) {
        offset = update.update_id + 1
        try { await handleUpdate(update) } catch (error) {
          console.error('Update handling failed:', error.message)
          if (update.message?.text?.trim().startsWith('/admin')) {
            try { await telegram('sendMessage', { chat_id:update.message.chat.id, text:'Не удалось выполнить команду из-за временной ошибки связи с Telegram. Повторите /admin через несколько секунд.' }) }
            catch (replyError) { console.error('Admin error reply failed:', replyError.message) }
          }
        }
      }
    } catch (error) {
      console.error('Telegram polling error:', error.message)
      if (String(error.message).includes('Conflict')) {
        console.error('Polling conflict detected; stopping this poller to avoid duplicate updates')
        break
      }
      await sleep(3000)
    }
  }
}
process.on('SIGTERM', () => {
  stopping = true
  server.close(() => {
    try { pollingClient?.release() } catch {}
    void pool?.end()
    process.exit(0)
  })
})
),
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
`

async function postLedgerEntry(client,{telegramId,reference,kind,availableDelta='0',heldDelta='0',metadata={}}) {
  if(!telegramId||!reference||!kind) throw new Error('INVALID_LEDGER_ENTRY');
  const inserted=await client.query(
    `INSERT INTO ex24_ledger_entries(telegram_id,reference,kind,available_delta,held_delta,metadata)
     VALUES($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(reference) DO NOTHING RETURNING id`,
    [String(telegramId),String(reference),kind,String(availableDelta),String(heldDelta),JSON.stringify(metadata)]
  );
  if(!inserted.rowCount) {
    const existing=await client.query(
      'SELECT telegram_id,kind,available_delta=$2::numeric AS available_match,held_delta=$3::numeric AS held_match,metadata=$4::jsonb AS metadata_match FROM ex24_ledger_entries WHERE reference=$1',
      [String(reference),String(availableDelta),String(heldDelta),JSON.stringify(metadata||{})]
    );
    const row=existing.rows[0];
    const same=row && row.telegram_id===String(telegramId) && row.kind===kind &&
      row.available_match===true && row.held_match===true && row.metadata_match===true;
    if(!same) throw new Error('LEDGER_IDEMPOTENCY_CONFLICT');
    return {posted:false,duplicate:true};
  }
  const updated=await client.query(
    `INSERT INTO ex24_ledger_accounts(telegram_id,available,held)
     VALUES($1,$2,$3)
     ON CONFLICT(telegram_id) DO UPDATE SET
       available=ex24_ledger_accounts.available+EXCLUDED.available,
       held=ex24_ledger_accounts.held+EXCLUDED.held,
       updated_at=now()
     WHERE ex24_ledger_accounts.available+EXCLUDED.available>=0
       AND ex24_ledger_accounts.held+EXCLUDED.held>=0
     RETURNING available::text,held::text`,
    [String(telegramId),String(availableDelta),String(heldDelta)]
  );
  if(!updated.rowCount) throw new Error('LEDGER_INSUFFICIENT_OR_INVALID_BALANCE');
  return {posted:true,account:updated.rows[0]};
}


async function creditConfirmedTronDeposits(telegramId=null,limit=100) {
  if(!LEDGER_MODE) return {credited:0,skipped:0,checked:0,disabled:true};
  const candidates=await pool.query(
    `SELECT d.id FROM ex24_tron_deposits d
     JOIN ex24_tron_deposit_addresses a ON a.telegram_id=d.telegram_id AND a.address=d.address
     WHERE d.status='detected_uncredited' AND d.event_index IS NOT NULL
       AND d.transfer_key=d.txid||':'||d.event_index::text
       AND a.custody_provider='turnkey'
       AND ($1::text IS NULL OR d.telegram_id=$1)
     ORDER BY d.detected_at,d.id LIMIT $2`,
    [telegramId===null?null:String(telegramId),limit]
  );
  let credited=0,skipped=0;
  for(const candidate of candidates.rows) {
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const locked=await client.query(
        `SELECT d.*,a.custody_provider FROM ex24_tron_deposits d
         JOIN ex24_tron_deposit_addresses a ON a.telegram_id=d.telegram_id AND a.address=d.address
         WHERE d.id=$1 FOR UPDATE OF d`,
        [candidate.id]
      );
      if(!locked.rowCount) { await client.query('ROLLBACK'); skipped++; continue; }
      const deposit=locked.rows[0];
      if(deposit.status!=='detected_uncredited'||deposit.custody_provider!=='turnkey'||
         deposit.event_index===null||deposit.transfer_key!==deposit.txid+':'+String(deposit.event_index)) {
        await client.query('ROLLBACK'); skipped++; continue;
      }
      const reference='deposit:'+deposit.txid+':'+String(deposit.event_index);
      const posted=await postLedgerEntry(client,{
        telegramId:deposit.telegram_id,
        reference,
        kind:'deposit_credit',
        availableDelta:String(deposit.amount),
        heldDelta:'0',
        metadata:{
          network:'TRON_MAINNET',asset:'USDT',token_standard:'TRC20',
          contract_address:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          txid:deposit.txid,event_index:deposit.event_index,
          from_address:deposit.from_address,to_address:deposit.address,
          block_timestamp:deposit.block_timestamp
        }
      });
      const updated=await client.query(
        "UPDATE ex24_tron_deposits SET status='credited' WHERE id=$1 AND status='detected_uncredited' RETURNING id",
        [deposit.id]
      );
      if(!updated.rowCount) throw new Error('DEPOSIT_STATUS_RACE');
      await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'deposit','Депозит зачислен',$2,$3)",[deposit.telegram_id,Number(deposit.amount).toFixed(6)+' USDT зачислено после подтверждения TRC20.',deposit.txid]);
      await client.query('COMMIT');
      credited++;
      try {
        await telegram('sendMessage',{chat_id:deposit.telegram_id,
          text:'✅ ZENVEX · ДЕПОЗИТ ЗАЧИСЛЕН\n\n+'+Number(deposit.amount).toFixed(6)+' USDT\nСеть: TRON · TRC20\nТранзакция: '+deposit.txid.slice(0,12)+'…',
          reply_markup:{inline_keyboard:[[{text:'Открыть кошелёк',web_app:{url:APP_URL}}]]}});
      } catch(error) { console.warn('DEPOSIT_TELEGRAM_NOTIFY_FAILED',deposit.telegram_id,error.message); }
      if(posted.duplicate) console.warn('TRON_DEPOSIT_LEDGER_DUPLICATE_RECONCILED',reference);
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>{});
      console.error('TRON_DEPOSIT_CREDIT_FAILED',candidate.id,error.message);
    } finally { client.release(); }
  }
  return {credited,skipped,checked:candidates.rowCount};
}


async function settleLedgerP2POrder(client,order) {
  assertLedgerEscrowMatchesOrder(order);
  const amount=String(order.escrow_amount);
  const feeResult=await client.query(
    'SELECT round($1::numeric*$2::numeric,6)::text AS fee,round($1::numeric*$2::numeric,6)>0 AS fee_positive,($1::numeric>0 AND $2::numeric>=0 AND round($1::numeric*$2::numeric,6)<=$1::numeric) AS is_valid',
    [String(order.amount),(order.buyer_id===OWNER_ID||order.seller_id===OWNER_ID)?'0':String(order.fee_rate||'0.002')]
  );
  if(!feeResult.rows[0]?.is_valid) throw new Error('INVALID_P2P_FEE');
  const fee=feeResult.rows[0].fee;
  const buyerCreditResult=await client.query(
    'SELECT ($1::numeric-$2::numeric)::text AS credit,($1::numeric-$2::numeric)>=0 AS is_valid',
    [amount,fee]
  );
  if(!buyerCreditResult.rows[0]?.is_valid) throw new Error('INVALID_P2P_FEE');
  const buyerCredit=buyerCreditResult.rows[0].credit;
  await client.query("INSERT INTO ex24_users(telegram_id,first_name,role) VALUES($1,'Владелец ZENVEX','superadmin') ON CONFLICT(telegram_id) DO UPDATE SET role='superadmin'",[OWNER_ID]);
  await client.query('INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1),($2) ON CONFLICT(telegram_id) DO NOTHING',[order.buyer_id,OWNER_ID]);
  const feeRecord=await client.query('INSERT INTO ex24_p2p_fees(order_id,amount) VALUES($1,$2) ON CONFLICT(order_id) DO NOTHING RETURNING id',[order.id,fee]);
  if(!feeRecord.rowCount) throw new Error('ORDER_FEE_ALREADY_POSTED');
  await postLedgerEntry(client,{telegramId:order.seller_id,reference:'p2p:'+order.id+':settle-seller',kind:'p2p_release',heldDelta:'-'+amount,metadata:{order_id:String(order.id),role:'seller_release'}});
  await postLedgerEntry(client,{telegramId:order.buyer_id,reference:'p2p:'+order.id+':settle-buyer',kind:'p2p_release',availableDelta:buyerCredit,metadata:{order_id:String(order.id),role:'buyer_credit'}});
  if(feeResult.rows[0].fee_positive) await postLedgerEntry(client,{telegramId:OWNER_ID,reference:'p2p:'+order.id+':fee',kind:'p2p_fee',availableDelta:fee,metadata:{order_id:String(order.id),role:'platform_fee'}});
  return fee;
}
async function refundLedgerP2POrder(client,order) {
  assertLedgerEscrowMatchesOrder(order);
  const amount=String(order.escrow_amount);
  await postLedgerEntry(client,{telegramId:order.seller_id,reference:'p2p:'+order.id+':refund',kind:'p2p_refund',availableDelta:amount,heldDelta:'-'+amount,metadata:{order_id:String(order.id),reason:'order_cancelled'}});
}
async function getBybitP2PAds(side) {
  const timestamp = String(Date.now())
  const body = { tokenId: 'USDT', currencyId: 'RUB', side, page: '1', size: '20' }
  const payload = JSON.stringify(body)
  const signature = createHmac('sha256', BYBIT_API_SECRET).update(timestamp + BYBIT_API_KEY + BYBIT_RECV_WINDOW + payload).digest('hex')
  const response = await fetch(BYBIT_API_BASE_URL + '/v5/p2p/item/online', { method:'POST', headers:{'Content-Type':'application/json','X-BAPI-API-KEY':BYBIT_API_KEY,'X-BAPI-TIMESTAMP':timestamp,'X-BAPI-RECV-WINDOW':BYBIT_RECV_WINDOW,'X-BAPI-SIGN-TYPE':'2','X-BAPI-SIGN':signature}, body:payload, signal:AbortSignal.timeout(12000) })
  const data = await response.json()
  if (!response.ok || data.retCode !== 0) throw new Error('BYBIT_P2P_' + (data.retCode || response.status))
  return Array.isArray(data.result?.items) ? data.result.items : []
}
async function loadBybitP2PQuote() {
  if (bybitP2PCache.value && Date.now()-bybitP2PCache.at<10000) return bybitP2PCache.value
  let value = null
  // Prefer the two-venue Rapira + ABCEX aggregate only while its freshness window is valid.
  try {
    const response=await fetch('https://satoshkin.com/api/public/rates/v1/usdt-rub',{headers:{'Accept':'application/json'},signal:AbortSignal.timeout(7000)})
    if(response.ok) {
      const data=await response.json()
      const price=Number(data.rate)
      const calculatedAt=Date.parse(data.calculated_at||data.server_time||'')
      const freshUntil=Date.parse(data.fresh_until||'')
      const timeFresh=!Number.isFinite(calculatedAt)||Date.now()-calculatedAt<120000
      const windowFresh=!Number.isFinite(freshUntil)||freshUntil>Date.now()
      const sources=Array.isArray(data.sources)?data.sources:[]
      const bids=sources.map(x=>Number(x.bid)).filter(x=>Number.isFinite(x)&&x>0)
      const asks=sources.map(x=>Number(x.ask)).filter(x=>Number.isFinite(x)&&x>0)
      const bestBuy=bids.length?bids.reduce((a,b)=>a+b,0)/bids.length:null
      const bestSell=asks.length?asks.reduce((a,b)=>a+b,0)/asks.length:null
      if(Number.isFinite(price)&&price>0&&data.status!=='unavailable'&&data.status!=='stale'&&timeFresh&&windowFresh) {
        value={configured:true,source:'Rapira + ABCEX',pair:'USDT/RUB',price,best_buy:bestBuy,best_sell:bestSell,stale:false,status:'fresh',source_count:Number(data.source_count||sources.length),sampled_at:data.calculated_at||data.server_time||new Date().toISOString()}
      }
    }
  } catch(error) {
    console.warn('Aggregated USDT/RUB quote unavailable; trying Rapira fallback:',error.message)
  }
  // Direct public Rapira market data is the fallback; never reuse an expired aggregate as LIVE.
  if(!value) {
    const response=await fetch('https://api.rapira.net/open/market/rates',{headers:{'Accept':'application/json'},signal:AbortSignal.timeout(8000)})
    if(!response.ok) throw new Error('RAPIRA_MARKET_HTTP_'+response.status)
    const payload=await response.json()
    const market=(Array.isArray(payload.data)?payload.data:[]).find(item=>item.symbol==='USDT/RUB')
    if(!market) throw new Error('RAPIRA_USDT_RUB_PAIR_MISSING')
    const bid=Number(market.bidPrice),ask=Number(market.askPrice),close=Number(market.close)
    const price=bid>0&&ask>0?(bid+ask)/2:close
    if(!Number.isFinite(price)||price<=0) throw new Error('RAPIRA_USDT_RUB_INVALID_PRICE')
    value={configured:true,source:'Rapira · публичный рынок',pair:'USDT/RUB',price,best_buy:bid>0?bid:null,best_sell:ask>0?ask:null,stale:false,status:'fresh',source_count:1,sampled_at:new Date().toISOString()}
  }
  bybitP2PCache={at:Date.now(),value}
  if(pool&&!value.stale) await pool.query("INSERT INTO ex24_market_history(pair,price,best_buy,best_sell,source) SELECT 'USDT/RUB',$1,$2,$3,$4 WHERE NOT EXISTS (SELECT 1 FROM ex24_market_history WHERE pair='USDT/RUB' AND sampled_at>now()-interval '15 seconds')",[value.price,value.best_buy,value.best_sell,value.source])
  return value
}

async function telegram(method, body = {}) {
  let lastError
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(`${API}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(35000)
      })
      const data = await response.json()
      if (!data.ok) throw new Error(data.description || `Telegram API error: ${method}`)
      return data.result
    } catch (error) {
      lastError = error
      const isNetworkFailure = error instanceof TypeError || error.name === 'AbortError' || error.name === 'TimeoutError'
      if (!isNetworkFailure || attempt === 2) throw error
      await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)))
    }
  }
  throw lastError
}

async function notifySupportEmail({ id, user, message, source }) {
  if (!SMTP_PASS) {
    console.warn('SUPPORT_EMAIL_NOT_CONFIGURED; email notification skipped')
    return false
  }
  try {
    if (!supportMailTransporter) {
      supportMailTransporter = nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: { user: SMTP_USER, pass: SMTP_PASS },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
      })
    }
    const username = user.username ? '@' + user.username : 'нет username'
    await supportMailTransporter.sendMail({
      from: 'ZENVEX Support <' + SMTP_USER + '>',
      to: SUPPORT_EMAIL,
      subject: 'Новое обращение ZENVEX #' + id,
      text: [
        'Новое обращение в поддержку ZENVEX',
        'Номер: #' + id,
        'Источник: ' + source,
        'Пользователь: ' + (user.first_name || 'Без имени') + ' (' + username + ')',
        'Telegram ID: ' + user.id,
        '',
        'Сообщение:',
        message
      ].join('\n')
    })
    return true
  } catch (error) {
    console.error('SUPPORT_EMAIL_SEND_FAILED:', error.message)
    return false
  }
}

function validateTelegramInitData(initData) {
  if (typeof initData !== 'string' || !initData) throw new Error('Missing Telegram initData')
  const params = new URLSearchParams(initData)
  const receivedHash = params.get('hash')
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) throw new Error('Invalid Telegram signature')
  params.delete('hash')
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + '=' + value).join('\n')
  const secretKey = createHmac('sha256', 'WebAppData').update(TOKEN).digest()
  const calculatedHash = createHmac('sha256', secretKey).update(dataCheckString).digest()
  const received = Buffer.from(receivedHash, 'hex')
  if (received.length !== calculatedHash.length || !timingSafeEqual(received, calculatedHash)) throw new Error('Invalid Telegram signature')
  const authDate = Number(params.get('auth_date'))
  const now = Math.floor(Date.now() / 1000)
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > 86400) throw new Error('Telegram session expired')
  const userRaw = params.get('user')
  if (!userRaw) throw new Error('Telegram user is missing')
  const user = JSON.parse(userRaw)
  if (!Number.isSafeInteger(user.id)) throw new Error('Invalid Telegram user')
  return { id: String(user.id), first_name: String(user.first_name || ''), username: user.username || null, photo_url: user.photo_url || null, auth_date: authDate }
}

async function readBody(req, maxBytes = 30000) {
  let raw = ''
  for await (const chunk of req) { raw += chunk; if (raw.length > maxBytes) throw new Error('Request too large') }
  return JSON.parse(raw || '{}')
}
function send(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data))
}
function decimalToAtomic6(value, field = 'AMOUNT') {
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim()
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) throw new Error(field + '_INVALID_PRECISION')
  const [whole, fraction = ''] = raw.split('.')
  return BigInt(whole) * 1000000n + BigInt((fraction + '000000').slice(0, 6))
}
function atomic6ToNumber(value) {
  const atomic = BigInt(value)
  const whole = atomic / 1000000n
  const fraction = String(atomic % 1000000n).padStart(6, '0')
  return Number(whole.toString() + '.' + fraction)
}
async function assertSellOfferCapacity(client, telegramId, available, excludeOfferId = null) {
  const ledgerMode = LEDGER_MODE
  let balanceAtomic = 0n
  if (ledgerMode) {
    await client.query('INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[telegramId])
    const account = await client.query('SELECT available::text AS balance FROM ex24_ledger_accounts WHERE telegram_id=$1 FOR UPDATE',[telegramId])
    balanceAtomic = decimalToAtomic6(account.rows[0]?.balance || '0')
  } else {
    await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[telegramId])
    const account = await client.query('SELECT test_balance::text AS balance FROM ex24_wallet_accounts WHERE telegram_id=$1 FOR UPDATE',[telegramId])
    balanceAtomic = decimalToAtomic6(account.rows[0]?.balance || '0')
  }
  const params = [telegramId]
  let exclusion = ''
  if (excludeOfferId !== null) { params.push(excludeOfferId); exclusion = ' AND id<>$2' }
  const commitments = await client.query(
    `SELECT COALESCE(SUM(available_amount),0)::text AS amount FROM ex24_offers
     WHERE owner_id=$1 AND side='sell' AND status='active' AND deleted_at IS NULL${exclusion}`, params
  )
  const advertisedAtomic = decimalToAtomic6(commitments.rows[0]?.amount || '0')
  const requestedAtomic = decimalToAtomic6(available)
  const maxAtomic = balanceAtomic > advertisedAtomic ? balanceAtomic - advertisedAtomic : 0n
  if (requestedAtomic > maxAtomic) {
    const error = new Error('INSUFFICIENT_OFFER_BALANCE')
    error.availableBalance = atomic6ToNumber(balanceAtomic)
    error.alreadyAdvertised = atomic6ToNumber(advertisedAtomic)
    error.maxOffer = atomic6ToNumber(maxAtomic)
    throw error
  }
}
async function authenticate(req) {
  const initData = req.headers['x-telegram-init-data']
  const user = validateTelegramInitData(initData)
  if (OWNER_ONLY && !ALLOWED_TELEGRAM_IDS.has(String(user.id))) throw new Error('OWNER_ONLY_ACCESS')
  if (!pool) return { ...user, role: user.id === OWNER_ID ? 'superadmin' : 'user', phone: null, databaseReady: false }
  const result = await pool.query(
    `INSERT INTO ex24_users (telegram_id, first_name, username, role, referral_code, uid)
     VALUES ($1,$2,$3,$4,$5,CASE WHEN $1=$6 THEN 1 ELSE ex24_generate_uid() END)
     ON CONFLICT (telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name, username=EXCLUDED.username,
       referral_code=COALESCE(ex24_users.referral_code,EXCLUDED.referral_code),
       uid=CASE WHEN ex24_users.telegram_id=$1 AND $1=$6 THEN 1 ELSE ex24_users.uid END,
       role=CASE WHEN ex24_users.telegram_id=$1 AND $4='superadmin' THEN 'superadmin' ELSE ex24_users.role END,
       updated_at=now()
     RETURNING telegram_id, uid, first_name, username, phone, role, referral_code, verified_maker_override, avatar_key, avatar_image`,
    [user.id, user.first_name, user.username, user.id === OWNER_ID ? 'superadmin' : 'user', 'ZVX' + user.id.slice(-6), OWNER_ID]
  )
  if (user.id === OWNER_ID) await pool.query('UPDATE ex24_users SET verified_maker_override=TRUE, level_override=NULL WHERE telegram_id=$1',[user.id])
  const saved = result.rows[0]
  if (user.id === OWNER_ID) saved.verified_maker_override = true
  return { ...user, ...saved, id: saved.telegram_id, databaseReady: true }
}
async function handleUpdate(update) {
  const message = update.message
  if (!message?.chat?.id) return
  // EX24 does not collect or require phone numbers. Ignore shared contacts.
  if (!message.text) return
  const text = message.text.trim()
  if (text === '/admin' || text.startsWith('/admin ' ) || text.startsWith('/admin@')) {
    console.log('ZENVEX_ADMIN_COMMAND_RECEIVED', JSON.stringify({
      owner: String(message.from?.id) === OWNER_ID,
      ownerOnly: OWNER_ONLY,
      allowed: ALLOWED_TELEGRAM_IDS.has(String(message.from?.id)),
      database: Boolean(pool)
    }))
  }
  if (text === '/id') {
    await telegram('sendMessage', { chat_id: message.chat.id, text: 'Твой Telegram ID: ' + String(message.from.id) + '\nПередай его владельцу для добавления в тестовый доступ.' })
    return
  }
  if (OWNER_ONLY && !ALLOWED_TELEGRAM_IDS.has(String(message.from?.id))) {
    await telegram('sendMessage', { chat_id: message.chat.id, text: 'Тестовый бот ZENVEX доступен только разрешённым тестовым аккаунтам.' })
    return
  }
  if (text.startsWith('/admin')) {
    if (String(message.from.id) !== OWNER_ID) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Панель доступна только главному администратору.' })
      return
    }
    if (!pool) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'База данных сейчас недоступна.' })
      return
    }
    const parts = text.split(/\s+/)
    const action = parts[1] || 'menu'
    const keyboard = { keyboard: [[{text:'/admin stats'},{text:'/admin users'}],[{text:'/admin reviews'},{text:'/admin close'}]], resize_keyboard:true, is_persistent:true }
    if (action === 'menu') {
      await telegram('sendMessage', { chat_id:message.chat.id, text:'🛡 ZENVEX · ПАНЕЛЬ ВЛАДЕЛЬЦА\n\nВыберите действие:\n📊 Статистика — /admin stats\n👥 Пользователи и роли — /admin users\n⭐ Отзывы — /admin reviews\n\nНазначить администратора: /grantadmin TELEGRAM_ID\nГалочка и уровень: /admin verify UID on|off · /admin level UID уровень|auto', reply_markup:keyboard })
      return
    }
    if (action === 'close') {
      await telegram('sendMessage', { chat_id:message.chat.id, text:'Панель администратора скрыта.', reply_markup:{remove_keyboard:true} })
      return
    }
    if (action === 'stats') {
      const [users,offers,orders,completed] = await Promise.all([
        pool.query('SELECT COUNT(*)::int AS n FROM ex24_users'),
        pool.query("SELECT COUNT(*)::int AS n FROM ex24_offers WHERE status='active' AND deleted_at IS NULL"),
        pool.query('SELECT COUNT(*)::int AS n FROM ex24_orders'),
        pool.query("SELECT COUNT(*)::int AS n,COALESCE(SUM(amount*price),0)::numeric(24,2) AS turnover FROM ex24_orders WHERE status='completed'")
      ])
      await telegram('sendMessage',{chat_id:message.chat.id,text:'📊 ZENVEX · СТАТИСТИКА\n\nПользователей: '+users.rows[0].n+'\nАктивных объявлений: '+offers.rows[0].n+'\nВсего ордеров: '+orders.rows[0].n+'\nЗавершённых сделок: '+completed.rows[0].n+'\nЗавершённый оборот: '+Number(completed.rows[0].turnover||0).toLocaleString('ru-RU')+' ₽',reply_markup:keyboard})
      return
    }
    if (action === 'users') {
      const result = await pool.query("SELECT uid,telegram_id,first_name,role,verified_maker_override FROM ex24_users ORDER BY created_at DESC LIMIT 12")
      const lines = result.rows.map(u=>'UID '+u.uid+' · '+(u.first_name||'Пользователь')+' · '+u.role+' · '+(u.verified_maker_override?'галочка вручную':'авто/нет')+'\nTG: '+u.telegram_id)
      await telegram('sendMessage',{chat_id:message.chat.id,text:'👥 ПОСЛЕДНИЕ ПОЛЬЗОВАТЕЛИ\n\n'+(lines.join('\n\n')||'Пользователей пока нет.'),reply_markup:keyboard})
      return
    }
    if (action === 'reviews') {
      const targetUid=parts[2]&&/^\d{1,20}$/.test(parts[2])?Number(parts[2]):null
      const target=targetUid?await pool.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid]):null
      if(targetUid&&!target?.rowCount){await telegram('sendMessage',{chat_id:message.chat.id,text:'Пользователь с таким UID не найден.',reply_markup:keyboard});return}
      const result=await pool.query(`SELECT r.id,r.score,r.comment,r.order_id,r.created_at,u.uid AS rated_uid,u.first_name AS rated_name,
        CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(a.first_name,a.username,'Участник') END AS author
        FROM ex24_order_ratings r
        JOIN ex24_users u ON u.telegram_id=r.rated_user_id
        JOIN ex24_users a ON a.telegram_id=r.rater_id
        WHERE r.deleted_at IS NULL AND ($1::text IS NULL OR r.rated_user_id=$1)
        ORDER BY r.created_at DESC LIMIT 15`,[target?.rows[0]?.telegram_id||null])
      const lines=result.rows.map(r=>'#'+r.id+' · '+r.score+'/5 · UID '+r.rated_uid+' '+(r.rated_name||'Пользователь')+'\nАвтор: '+r.author+' · ордер #'+r.order_id+'\n'+(String(r.comment||'').trim()||'Без комментария')+'\nУдалить: /admin review_delete '+r.id)
      await telegram('sendMessage',{chat_id:message.chat.id,text:'⭐ ZENVEX · ОТЗЫВЫ'+(target?' · UID '+targetUid:'')+'\n\n'+(lines.join('\n\n')||'Отзывов пока нет.'),reply_markup:keyboard})
      return
    }
    if (action === 'review_delete') {
      const reviewId=parts[2]
      if(!/^\d+$/.test(reviewId||'')){await telegram('sendMessage',{chat_id:message.chat.id,text:'Формат: /admin review_delete ID\nСначала откройте /admin reviews.',reply_markup:keyboard});return}
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_order_ratings WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[reviewId])
        if(!found.rowCount){await client.query('ROLLBACK');await telegram('sendMessage',{chat_id:message.chat.id,text:'Отзыв не найден или уже удалён.',reply_markup:keyboard});return}
        const review=found.rows[0]
        await client.query('UPDATE ex24_order_ratings SET deleted_at=now() WHERE id=$1',[review.id])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'review_deleted',String(review.id),JSON.stringify({rated_user_id:review.rated_user_id,rater_id:review.rater_id,order_id:review.order_id,score:review.score,comment:review.comment,source:'telegram_admin'})])
        const summary=await client.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS rating_average,COUNT(*)::int AS rating_count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[review.rated_user_id])
        const target=await client.query('SELECT uid,first_name FROM ex24_users WHERE telegram_id=$1',[review.rated_user_id])
        await client.query('COMMIT')
        await telegram('sendMessage',{chat_id:message.chat.id,text:'✅ Отзыв #'+review.id+' удалён.\nПользователь: '+(target.rows[0]?.first_name||'Пользователь')+' · UID '+(target.rows[0]?.uid||'—')+'\nНовый рейтинг: '+Number(summary.rows[0]?.rating_average||0).toFixed(2)+' · отзывов: '+Number(summary.rows[0]?.rating_count||0),reply_markup:keyboard})
      } catch(error) {await client.query('ROLLBACK');throw error} finally {client.release()}
      return
    }
    if (action === 'verify' || action === 'level' || action === 'role') {
      const target = parts[2], value = parts.slice(3).join(' ').trim()
      if (!target || !/^\d{1,20}$/.test(target) || !value) {
        const usage = action==='verify' ? '/admin verify UID on|off' : action==='level' ? '/admin level UID Новичок|Опытный|Эксперт|VIP|auto' : '/admin role UID user|operator'
        await telegram('sendMessage',{chat_id:message.chat.id,text:'Формат: '+usage+'\nUID или Telegram ID можно посмотреть в разделе пользователей.',reply_markup:keyboard})
        return
      }
      const found = await pool.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 OR telegram_id=$2 LIMIT 1',[Number(target),target])
      if (!found.rowCount) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Пользователь с таким UID/Telegram ID не найден.',reply_markup:keyboard}); return }
      const targetId = found.rows[0].telegram_id
      if (action === 'verify') {
        if (!['on','off'].includes(value.toLowerCase())) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Используйте on или off.',reply_markup:keyboard}); return }
        const enabled = value.toLowerCase()==='on'
        if (targetId===OWNER_ID && !enabled) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Галочку владельца нельзя отключить.',reply_markup:keyboard}); return }
        await pool.query('UPDATE ex24_users SET verified_maker_override=$1,updated_at=now() WHERE telegram_id=$2',[enabled,targetId])
        await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'verified_maker_changed',targetId,JSON.stringify({verified_maker:enabled,source:'telegram_admin'})])
        await telegram('sendMessage',{chat_id:message.chat.id,text:(enabled?'☑️ Галочка выдана':'Галочка вручную снята')+'\n'+found.rows[0].first_name+' · UID '+found.rows[0].uid+'\nАвтоматическая галочка за 25 активных приглашённых сохраняет приоритет.',reply_markup:keyboard})
        return
      }
      if (action === 'level') {
        const level = value.toLowerCase()==='auto' ? null : value
        if (level!==null && !['Новичок','Опытный','Эксперт','VIP'].includes(level)) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Допустимо: Новичок, Опытный, Эксперт, VIP или auto.',reply_markup:keyboard}); return }
        await pool.query('UPDATE ex24_users SET level_override=$1,updated_at=now() WHERE telegram_id=$2',[level,targetId])
        await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'level_changed',targetId,JSON.stringify({level,source:'telegram_admin'})])
        await telegram('sendMessage',{chat_id:message.chat.id,text:level?'Уровень назначен: '+level:'Возвращён автоматический уровень.',reply_markup:keyboard})
        return
      }
      if (!['user','operator'].includes(value)) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Через эту команду доступны роли user или operator. Для администратора используйте /grantadmin TELEGRAM_ID.',reply_markup:keyboard}); return }
      if (targetId===OWNER_ID) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Роль владельца изменить нельзя.',reply_markup:keyboard}); return }
      await pool.query('UPDATE ex24_users SET role=$1,updated_at=now() WHERE telegram_id=$2',[value,targetId])
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[OWNER_ID,'role_changed',targetId,JSON.stringify({role:value,source:'telegram_admin'})])
      await telegram('sendMessage',{chat_id:message.chat.id,text:'Роль пользователя обновлена: '+value,reply_markup:keyboard})
      return
    }
    await telegram('sendMessage',{chat_id:message.chat.id,text:'Неизвестный раздел. Отправьте /admin для меню.',reply_markup:keyboard})
    return
  }
  if (text.startsWith('/grantadmin')) {
    if (String(message.from.id) !== OWNER_ID) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Команда доступна только владельцу проекта.' })
      return
    }
    const targetId = text.split(/\s+/)[1]
    if (!/^\d{5,20}$/.test(targetId || '')) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Формат: /grantadmin TELEGRAM_ID' })
      return
    }
    if (targetId === OWNER_ID) {
      await telegram('sendMessage', { chat_id: message.chat.id, text: 'Нельзя менять постоянную роль владельца.' })
      return
    }
    const changed = await pool.query("UPDATE ex24_users u SET role='admin', uid=COALESCE((SELECT n FROM generate_series(2,10) n WHERE NOT EXISTS (SELECT 1 FROM ex24_users x WHERE x.uid=n AND x.telegram_id<>u.telegram_id) ORDER BY n LIMIT 1),ex24_generate_uid()), updated_at=now() WHERE telegram_id=$1 RETURNING telegram_id, first_name, uid", [targetId])
    await telegram('sendMessage', { chat_id: message.chat.id, text: changed.rowCount ? 'Права администратора выданы: ' + changed.rows[0].first_name + ' (' + targetId + ')' : 'Пользователь не найден. Пусть сначала запустит бота командой /start.' })
    return
  }
  if (text.startsWith('/reply')) {
    if (String(message.from.id)!==OWNER_ID) { await telegram('sendMessage',{chat_id:message.chat.id,text:'Команда доступна только поддержке.'}); return }
    const match=text.match(/^\/reply\s+(\S+)\s+([\s\S]+)$/)
    if(!match){await telegram('sendMessage',{chat_id:message.chat.id,text:'Формат: /reply TELEGRAM_ID_ИЛИ_@USERNAME текст ответа'});return}
    const target=match[1].replace(/^@/,'')
    const found=await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1 OR lower(username)=lower($2) LIMIT 1',[/^\d{5,20}$/.test(target)?target:'',target])
    if(!found.rows.length){await telegram('sendMessage',{chat_id:message.chat.id,text:'Пользователь не найден. Он должен хотя бы раз запустить бота.'});return}
    const recipient=found.rows[0], reply=match[2].trim()
    await telegram('sendMessage',{chat_id:recipient.telegram_id,text:'💬 Поддержка ZENVEX:\n\n'+reply})
    await pool.query("INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,'out',$2)",[recipient.telegram_id,reply])
    await telegram('sendMessage',{chat_id:message.chat.id,text:'Ответ отправлен: '+recipient.first_name+' ('+recipient.telegram_id+')'})
    return
  }
  if (text.startsWith('/start')) {
    if (pool && message.from?.id) {
      const referralCode = text.split(' ')[1]?.slice(0,40) || null
      const telegramId = String(message.from.id)
      await pool.query(
        `INSERT INTO ex24_users (telegram_id,first_name,username,referral_code,referred_by)
         VALUES ($1,$2,$3,$4,(SELECT telegram_id FROM ex24_users WHERE referral_code=$5 AND telegram_id<>$1 LIMIT 1))
         ON CONFLICT (telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name, username=EXCLUDED.username,
         referred_by=COALESCE(ex24_users.referred_by,EXCLUDED.referred_by), updated_at=now()`,
        [telegramId,String(message.from.first_name||''),message.from.username||null,'ZVX'+telegramId.slice(-6),referralCode]
      )
    }
    await telegram('sendMessage', {
      chat_id: message.chat.id,
      text: '🔷 ZVX P2P — биржа цифровых активов\n\nДобро пожаловать на ZVX P2P!\n\nZVX P2P — полноценная мини-биржа цифровых активов с собственным P2P-маркетплейсом. Покупайте и продавайте USDT за RUB, создавайте объявления, управляйте сделками и ордерами, взаимодействуйте с другими участниками и используйте инструменты платформы в одном удобном приложении.\n\nПочему выбирают нас:\n\n🔹 Анонимность и конфиденциальность\n🔹 Без обязательного KYC\n🔹 Полноценная P2P-платформа\n🔹 Удобный интерфейс и быстрый доступ к сделкам\n🔹 Рейтинг и отзывы участников\n🔹 Система ордеров и сопровождение сделок\n\n🤝 Всё необходимое для P2P-обмена — в одном месте\n\n📝 Зарегистрируйтесь на платформе, чтобы получить доступ ко всем возможностям ZVX P2P',
      reply_markup: { inline_keyboard: [[{ text: 'Открыть ZENVEX', web_app: { url: APP_URL } }]] }
    })
    return
  }
  if (pool && String(message.from.id)!==OWNER_ID) {
    const telegramId=String(message.from.id)
    const saved=await pool.query(`INSERT INTO ex24_users (telegram_id,first_name,username,referral_code)
      VALUES ($1,$2,$3,$4) ON CONFLICT (telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name,username=EXCLUDED.username,updated_at=now()
      RETURNING telegram_id`,[telegramId,String(message.from.first_name||''),message.from.username||null,'ZVX'+telegramId.slice(-6)])
    const inserted=await pool.query("INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,'in',$2) RETURNING id",[telegramId,text.slice(0,3000)])
    await notifySupportEmail({ id: inserted.rows[0].id, user: { id: telegramId, first_name: String(message.from.first_name || ''), username: message.from.username || null }, message: text.slice(0,3000), source: 'Telegram bot' })
    await telegram('sendMessage',{chat_id:OWNER_ID,text:'Сообщение в поддержку ZENVEX #'+inserted.rows[0].id+'\nОт: '+String(message.from.first_name||'')+' ('+(message.from.username?'@'+message.from.username:'нет username')+')\nTelegram ID: '+telegramId+'\n\n'+text.slice(0,3000)+'\n\nОтвет: /reply '+telegramId+' текст'})
  }
}

async function route(req, res) {
  const origin = req.headers.origin
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { ok: false, code: 'ORIGIN_NOT_ALLOWED' })
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Telegram-Init-Data')
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true, service: 'ex24-telegram-api', database: pool ? 'configured' : 'missing' })
  if (req.method === 'POST' && req.url === '/api/auth') {
    try {
      const body = await readBody(req)
      const user = validateTelegramInitData(body.initData)
      const saved = pool ? await authenticate({ headers: { 'x-telegram-init-data': body.initData } }) : { ...user, role: user.id === OWNER_ID ? 'superadmin' : 'user', phone: null, databaseReady: false }
      return send(res, 200, { ok: true, user: saved })
    } catch (error) {
      const message = String(error?.message || '')
      const code = message.includes('signature') ? 'INVALID_SIGNATURE' : message.includes('expired') ? 'SESSION_EXPIRED' : message.includes('DATABASE') ? 'DATABASE_NOT_CONFIGURED' : 'AUTH_REQUEST_INVALID'
      return send(res, 401, { ok: false, code })
    }
  }
  if (req.method === 'GET' && req.url === '/api/network/shasta') {
    try {
      const response = await fetch('https://api.shasta.trongrid.io/wallet/getnowblock', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        signal: AbortSignal.timeout(8000)
      })
      if (!response.ok) throw new Error('TRONGRID_HTTP_' + response.status)
      const block = await response.json()
      const number = Number(block?.block_header?.raw_data?.number)
      const timestamp = Number(block?.block_header?.raw_data?.timestamp)
      if (!Number.isSafeInteger(number) || number < 1) throw new Error('INVALID_SHASTA_BLOCK')
      return send(res, 200, { ok: true, network: 'TRON_SHASTA', chain: 'Shasta testnet', explorer: 'https://shasta.tronscan.org', block_number: number, block_timestamp: Number.isFinite(timestamp) ? timestamp : null, checked_at: new Date().toISOString(), mode: 'READ_ONLY' })
    } catch (error) {
      console.error('SHASTA_STATUS_ERROR', error.message)
      return send(res, 503, { ok: false, network: 'TRON_SHASTA', code: 'SHASTA_UNAVAILABLE' })
    }
  }
  if (!req.url.startsWith('/api/')) return send(res, 404, { ok: false, error: 'Not found' })
  if (!pool) return send(res, 503, { ok: false, code: 'DATABASE_NOT_CONFIGURED' })
  try {
    const user = await authenticate(req)
    if (req.method === 'GET' && req.url === '/api/me') return send(res, 200, { ok: true, user })
    if (req.method === 'POST' && req.url === '/api/profile/avatar') {
      const body=await readBody(req,900000), avatarImage=body.avatar_image;
      if (avatarImage !== null && (typeof avatarImage !== 'string' || avatarImage.length > 850000 || !(avatarImage.startsWith('data:image/jpeg;base64,') && /^[A-Za-z0-9+/]+=*$/.test(avatarImage.slice(23))))) return send(res,400,{ok:false,code:'INVALID_AVATAR_IMAGE',message:'Изображение слишком большое или имеет неподдерживаемый формат'});
      const saved=await pool.query('UPDATE ex24_users SET avatar_image=$2,updated_at=now() WHERE telegram_id=$1 RETURNING avatar_image',[user.id,avatarImage]);
      return send(res,200,{ok:true,avatar_image:saved.rows[0].avatar_image});
    }
    
    const publicUidProfileMatch = req.url.match(/^\/api\/users\/uid\/(\d+)$/)
    if (req.method === 'GET' && publicUidProfileMatch) {
      const target = await pool.query('SELECT telegram_id,uid,first_name,username,created_at,verified_maker_override,community_badge_override,elite_badge_override,avatar_key,avatar_image FROM ex24_users WHERE uid=$1 LIMIT 1',[publicUidProfileMatch[1]])
      if (!target.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND',message:'Пользователь не найден'})
      const telegramId=target.rows[0].telegram_id
      const [activity,rating,offers,referrals,reviews]=await Promise.all([
        pool.query("SELECT COUNT(*)::int AS total_orders,COUNT(*) FILTER (WHERE status='completed')::int AS completed_orders FROM ex24_orders WHERE buyer_id=$1 OR seller_id=$1",[telegramId]),
        pool.query("SELECT COALESCE(AVG(score),0)::numeric(3,2) AS rating_average,COUNT(*)::int AS rating_count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL",[telegramId]),
        pool.query("SELECT COUNT(*)::int AS active_offers FROM ex24_offers WHERE owner_id=$1 AND status='active' AND deleted_at IS NULL",[telegramId]),
        pool.query("SELECT COUNT(*)::int AS active_referrals FROM ex24_users ref WHERE ref.referred_by=$1 AND EXISTS(SELECT 1 FROM ex24_offers ro WHERE ro.owner_id=ref.telegram_id AND ro.deleted_at IS NULL) AND EXISTS(SELECT 1 FROM ex24_orders rr WHERE rr.status='completed' AND (rr.buyer_id=ref.telegram_id OR rr.seller_id=ref.telegram_id) AND rr.amount*rr.price>0)",[telegramId]),
        pool.query("SELECT r.id,r.score,r.comment,r.created_at,r.order_id,CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(u.first_name,u.username,'Участник') END AS rater_name,CASE WHEN r.is_anonymous THEN NULL ELSE u.username END AS rater_username,r.is_anonymous FROM ex24_order_ratings r JOIN ex24_users u ON u.telegram_id=r.rater_id WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC LIMIT 100",[telegramId])
      ])
      const total=Number(activity.rows[0]?.total_orders||0),completed=Number(activity.rows[0]?.completed_orders||0)
      const activeReferrals=Number(referrals.rows[0]?.active_referrals||0)
      return send(res,200,{ok:true,profile:{
        uid:Number(target.rows[0].uid),first_name:target.rows[0].first_name,username:target.rows[0].username,avatar_key:target.rows[0].avatar_key,avatar_image:target.rows[0].avatar_image,
        created_at:target.rows[0].created_at,verified_maker:false,community_badge:!!target.rows[0].community_badge_override||activeReferrals>=25,elite_badge:!!target.rows[0].elite_badge_override,
        total_orders:total,completed_orders:completed,completion_rate:total?Math.round(completed*1000/total)/10:0,
        rating_average:Number(rating.rows[0]?.rating_average||0),rating_count:Number(rating.rows[0]?.rating_count||0),
        active_offers:Number(offers.rows[0]?.active_offers||0),reviews:reviews.rows
      }})
    }
    if(req.method==='GET'&&req.url==='/api/favorites') {
      const result=await pool.query("SELECT u.uid,u.telegram_id,u.first_name,u.username,u.verified_maker_override,u.role,f.created_at,COALESCE(s.rating_average,0)::numeric(3,2) AS rating_average,COALESCE(s.rating_count,0)::int AS rating_count,COALESCE(s.completed_orders,0)::int AS completed_orders FROM ex24_favorite_makers f JOIN ex24_users u ON u.telegram_id=f.maker_id LEFT JOIN LATERAL (SELECT AVG(score) AS rating_average,COUNT(*) AS rating_count,(SELECT COUNT(*) FROM ex24_orders eo WHERE eo.status='completed' AND (eo.buyer_id=u.telegram_id OR eo.seller_id=u.telegram_id)) AS completed_orders FROM ex24_order_ratings WHERE rated_user_id=u.telegram_id AND deleted_at IS NULL) s ON true WHERE f.owner_id=$1 ORDER BY f.created_at DESC",[user.id]);
      return send(res,200,{ok:true,favorites:result.rows});
    }
    if(req.method==='POST'&&req.url==='/api/favorites') {
      const body=await readBody(req),uid=Number(body.uid),favorite=body.favorite!==false;
      if(!Number.isSafeInteger(uid)||uid<1)return send(res,400,{ok:false,code:'INVALID_UID'});
      const target=await pool.query('SELECT telegram_id,uid FROM ex24_users WHERE uid=$1 LIMIT 1',[uid]);
      if(!target.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'});
      if(target.rows[0].telegram_id===user.id)return send(res,400,{ok:false,code:'CANNOT_FAVORITE_SELF'});
      if(favorite) await pool.query('INSERT INTO ex24_favorite_makers(owner_id,maker_id) VALUES($1,$2) ON CONFLICT(owner_id,maker_id) DO NOTHING',[user.id,target.rows[0].telegram_id]);
      else await pool.query('DELETE FROM ex24_favorite_makers WHERE owner_id=$1 AND maker_id=$2',[user.id,target.rows[0].telegram_id]);
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,favorite?'maker_favorited':'maker_unfavorited',target.rows[0].telegram_id,JSON.stringify({uid})]);
      return send(res,200,{ok:true,favorite,uid});
    }
    if (req.method === 'GET' && req.url.startsWith('/api/notifications')) {
      const url=new URL(req.url,'http://localhost'), limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')||60)));
      const [items,unread]=await Promise.all([
        pool.query('SELECT id,type,title,body,reference,read_at,created_at FROM ex24_notifications WHERE telegram_id=$1 ORDER BY id DESC LIMIT $2',[user.id,limit]),
        pool.query('SELECT COUNT(*)::int AS count FROM ex24_notifications WHERE telegram_id=$1 AND read_at IS NULL',[user.id])
      ]);
      return send(res,200,{ok:true,notifications:items.rows,unread_count:unread.rows[0].count});
    }
    if (req.method === 'POST' && req.url === '/api/notifications/read') {
      const body=await readBody(req), ids=Array.isArray(body.ids)?body.ids.map(Number).filter(x=>Number.isSafeInteger(x)&&x>0):[];
      if(ids.length) await pool.query('UPDATE ex24_notifications SET read_at=COALESCE(read_at,now()) WHERE telegram_id=$1 AND id=ANY($2::bigint[])',[user.id,ids]);
      else await pool.query('UPDATE ex24_notifications SET read_at=COALESCE(read_at,now()) WHERE telegram_id=$1',[user.id]);
      const unread=await pool.query('SELECT COUNT(*)::int AS count FROM ex24_notifications WHERE telegram_id=$1 AND read_at IS NULL',[user.id]);
      return send(res,200,{ok:true,unread_count:unread.rows[0].count});
    }

    if (req.method === 'GET' && req.url === '/api/wallet') {
      const ledgerMode=LEDGER_MODE;
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED',message:'Кошелёк временно недоступен: защищённый реестр ещё не включён.'});
      if(ledgerMode) {
        const [account,escrow,profile,history]=await Promise.all([
          pool.query('SELECT available::text,held::text FROM ex24_ledger_accounts WHERE telegram_id=$1',[user.id]),
          pool.query("SELECT COALESCE(SUM(escrow_amount),0)::text AS in_orders FROM ex24_orders WHERE seller_id=$1 AND escrow_status='held' AND escrow_provider='ledger_v1'",[user.id]),
          pool.query('SELECT uid FROM ex24_users WHERE telegram_id=$1',[user.id]),
          pool.query("SELECT id,kind,abs(available_delta)::text AS amount,CASE WHEN kind='p2p_fee' THEN 'Комиссия биржи · ордер №'||COALESCE(metadata->>'order_id','') WHEN kind IN ('deposit','deposit_credit') THEN 'Пополнение USDT' WHEN kind LIKE 'withdrawal%' THEN 'Вывод USDT' WHEN kind LIKE 'internal_transfer%' THEN 'Внутренний перевод' WHEN kind='p2p_release' THEN 'Зачисление по P2P-ордеру' WHEN kind='p2p_refund' THEN 'Возврат по P2P-ордеру' ELSE 'Операция кошелька' END AS note,created_at FROM ex24_ledger_entries WHERE telegram_id=$1 AND available_delta<>0 ORDER BY created_at DESC,id DESC LIMIT 50",[user.id])
        ]);
        const available=account.rows[0]?.available||'0.000000';
        const held=account.rows[0]?.held||'0.000000';
        const inOrders=escrow.rows[0]?.in_orders||'0.000000';
        return send(res,200,{ok:true,ledger_mode:true,network:'TRON_MAINNET',asset:'USDT',uid:profile.rows[0]?.uid,balance:available,available_balance:available,in_orders:inOrders,held_balance:held,total_balance:(Number(available)+Number(held)).toFixed(6),transactions:history.rows});
      }
      await pool.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[user.id])
      const [account, history, escrow] = await Promise.all([
        pool.query('SELECT w.test_balance::text AS test_balance,u.uid FROM ex24_wallet_accounts w JOIN ex24_users u ON u.telegram_id=w.telegram_id WHERE w.telegram_id=$1',[user.id]),
        pool.query('SELECT id,kind,amount::text AS amount,status,destination,note,created_at FROM ex24_wallet_transactions WHERE telegram_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50',[user.id]),
        pool.query("SELECT COALESCE(SUM(escrow_amount),0)::text AS in_orders FROM ex24_orders WHERE seller_id=$1 AND escrow_status='held' AND escrow_provider='legacy_test'",[user.id])
      ])
      const available = Number(account.rows[0]?.test_balance||0)
      const inOrders = Number(escrow.rows[0]?.in_orders||0)
      return send(res,200,{ok:true,ledger_mode:false,network:'SIMULATOR',asset:'TEST USDT',uid:account.rows[0]?.uid,balance:available.toFixed(6),available_balance:available.toFixed(6),in_orders:inOrders.toFixed(6),total_balance:(available+inOrders).toFixed(6),transactions:history.rows})
    }
    const withdrawalSchemaReady = async () => {
      const result = await pool.query("SELECT to_regclass('public.ex24_withdrawal_requests') IS NOT NULL AS ready")
      return result.rows[0]?.ready === true
    }
    const withdrawalsPath = new URL(req.url,'http://localhost').pathname
    if (req.method === 'GET' && req.url === '/api/wallet/withdrawals') {
      if (!LEDGER_MODE || TEST_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if (!await withdrawalSchemaReady()) return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const result = await pool.query(
        'SELECT id,network,asset,address,amount::text,service_fee::text,total_debit::text,status,txid,failure_code,requested_at,reviewed_at,broadcast_at,completed_at,confirmation_count FROM ex24_withdrawal_requests WHERE telegram_id=$1 ORDER BY requested_at DESC,id DESC LIMIT 50',
        [user.id]
      )
      return send(res,200,{ok:true,withdrawals:result.rows})
    }
    if (req.method === 'POST' && req.url === '/api/wallet/withdrawals') {
      if (!LEDGER_MODE || TEST_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if (!await withdrawalSchemaReady()) return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const b = await readBody(req)
      const idempotencyKey = String(b.idempotency_key || '')
      if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) return send(res,400,{ok:false,code:'IDEMPOTENCY_KEY_INVALID'})
      const serviceFee = process.env.EX24_WITHDRAWAL_SERVICE_FEE_USDT || '0'
      try {
        const result = await reserveWithdrawal(pool,{
          telegramId:user.id,
          network:'TRON',
          address:String(b.address || '').trim(),
          amount:String(b.amount ?? ''),
          serviceFee,
          idempotencyKey,
          limits:{
            minAmount:process.env.EX24_WITHDRAWAL_MIN_USDT || '1',
            maxAmount:process.env.EX24_WITHDRAWAL_MAX_USDT || '100000'
          }
        })
        return send(res,result.duplicate?200:201,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_REQUEST_FAILED')
        const status=code==='INSUFFICIENT_AVAILABLE_BALANCE'?409:
          code.includes('INVALID')||code.includes('PRECISION')||code.includes('UNSUPPORTED')||code.includes('MINIMUM')||code.includes('MAXIMUM')?400:409
        return send(res,status,{ok:false,code})
      }
    }
    const cancelWithdrawalMatch=withdrawalsPath.match(new RegExp('^/api/wallet/withdrawals/(\\d+)/cancel$'))
    if(req.method==='POST'&&cancelWithdrawalMatch) {
      if(!LEDGER_MODE||TEST_MODE)return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const owned=await pool.query('SELECT id FROM ex24_withdrawal_requests WHERE id=$1 AND telegram_id=$2',[cancelWithdrawalMatch[1],user.id])
      if(!owned.rowCount)return send(res,404,{ok:false,code:'WITHDRAWAL_NOT_FOUND'})
      try {
        const result=await releaseWithdrawal(pool,{withdrawalId:cancelWithdrawalMatch[1],actorId:user.id,reason:'user_cancelled',targetStatus:'cancelled'})
        return send(res,200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_CANCEL_FAILED')
        return send(res,409,{ok:false,code})
      }
    }
    if(req.method==='GET'&&req.url==='/api/admin/withdrawals') {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const result=await pool.query(
        'SELECT w.id,w.telegram_id,u.uid,u.first_name,w.network,w.asset,w.address,w.amount::text,w.service_fee::text,w.total_debit::text,w.status,w.txid,w.failure_code,w.requested_at,w.reviewed_at,w.broadcast_at,w.confirmation_count FROM ex24_withdrawal_requests w JOIN ex24_users u ON u.telegram_id=w.telegram_id ORDER BY CASE w.status WHEN \'requested\' THEN 0 WHEN \'reviewing\' THEN 1 WHEN \'approved\' THEN 2 ELSE 3 END,w.requested_at ASC LIMIT 200'
      )
      return send(res,200,{ok:true,withdrawals:result.rows})
    }
    const adminWithdrawalReviewMatch=withdrawalsPath.match(new RegExp('^/api/admin/withdrawals/(\\d+)/(review|approve|reject)$'))
    if(req.method==='POST'&&adminWithdrawalReviewMatch) {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      const [,withdrawalId,action]=adminWithdrawalReviewMatch
      try {
        if(action==='reject') {
          const result=await releaseWithdrawal(pool,{withdrawalId,actorId:user.id,reason:'admin_rejected',targetStatus:'rejected'})
          return send(res,200,{ok:true,...result})
        }
        const result=await transitionWithdrawalForReview(pool,{withdrawalId,actorId:user.id,targetStatus:action==='review'?'reviewing':'approved'})
        return send(res,200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_REVIEW_FAILED')
        return send(res,409,{ok:false,code})
      }
    }
    const adminWithdrawalBroadcastMatch=withdrawalsPath.match(/^\/api\/admin\/withdrawals\/(\d+)\/broadcast$/)
    if(req.method==='POST'&&adminWithdrawalBroadcastMatch) {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!LEDGER_MODE||TEST_MODE)return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      try {
        const result=await broadcastApprovedTreasuryWithdrawal(pool,{
          withdrawalId:adminWithdrawalBroadcastMatch[1],
          actorId:user.id
        })
        return send(res,200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'TREASURY_BROADCAST_FAILED')
        const uncertain=code==='WITHDRAWAL_BROADCAST_RECONCILIATION_REQUIRED'
        console.error('TREASURY_WITHDRAWAL_BROADCAST_FAILED',adminWithdrawalBroadcastMatch[1],code)
        return send(res,uncertain?202:409,{ok:false,code,reconciliation_required:uncertain})
      }
    }
    const adminWithdrawalReconcileMatch=withdrawalsPath.match(/^\/api\/admin\/withdrawals\/(\d+)\/reconcile$/)
    if(req.method==='POST'&&adminWithdrawalReconcileMatch) {
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      if(!LEDGER_MODE||TEST_MODE)return send(res,503,{ok:false,code:'LEDGER_DISABLED'})
      if(!await withdrawalSchemaReady())return send(res,503,{ok:false,code:'WITHDRAWAL_SCHEMA_NOT_INSTALLED'})
      try {
        const result=await reconcileWithdrawalFromTron(pool,{
          withdrawalId:adminWithdrawalReconcileMatch[1],
          apiKey:process.env.TRONGRID_API_KEY,
          requiredConfirmations:20,
          actorId:user.id
        })
        return send(res,result.pending?202:200,{ok:true,...result})
      } catch(error) {
        const code=String(error?.message||'WITHDRAWAL_RECONCILIATION_FAILED')
        console.error('TREASURY_WITHDRAWAL_RECONCILIATION_FAILED',adminWithdrawalReconcileMatch[1],code)
        return send(res,409,{ok:false,code})
      }
    }
    if (req.method === 'GET' && req.url === '/api/wallet/ledger') {
      if(!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'});
      const [account,entries]=await Promise.all([
        pool.query('SELECT available::text,held::text,updated_at FROM ex24_ledger_accounts WHERE telegram_id=$1',[user.id]),
        pool.query('SELECT id,reference,kind,available_delta::text AS available_delta,held_delta::text AS held_delta,metadata,created_at FROM ex24_ledger_entries WHERE telegram_id=$1 ORDER BY id DESC LIMIT 100',[user.id])
      ]);
      return send(res,200,{
        ok:true,asset:'USDT',ledger_version:1,
        available_balance:account.rows[0]?.available||'0.000000',
        held_balance:account.rows[0]?.held||'0.000000',
        updated_at:account.rows[0]?.updated_at||null,
        entries:entries.rows
      });
    }
    if (req.method === 'GET' && req.url === '/api/wallet/deposit-address') {
      const address = await pool.query('SELECT address,network,created_at,custody_provider,derivation_index FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
      const deposits = await pool.query("SELECT txid,from_address,amount::text AS amount,block_timestamp,status,detected_at FROM ex24_tron_deposits WHERE telegram_id=$1 ORDER BY detected_at DESC LIMIT 50",[user.id])
      return send(res,200,{ok:true,network:TEST_MODE?'SIMULATOR':LEDGER_MODE?'TRON_MAINNET':'UNAVAILABLE',asset:TEST_MODE?'TEST USDT':'USDT',address:WALLET_MODE.mainnetDepositsEnabled&&address.rows[0]?.custody_provider==='turnkey'?address.rows[0]:null,legacy_address_present:!!address.rows[0]&&address.rows[0].custody_provider!=='turnkey',deposits:TEST_MODE?[]:deposits.rows,automatic_credit:!TEST_MODE&&LEDGER_MODE})
    }
    if (req.method === 'POST' && req.url === '/api/wallet/deposit-address') {
      if (TEST_MODE) return send(res, 409, { ok:false, code:'TESTNET_DEPOSIT_DISABLED', message:'Создание блокчейн-адресов отключено в тестовом режиме. Сначала подключается отдельная тестовая инфраструктура TRON.' })
      if (!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED',message:'Пополнение будет доступно после включения защищённого реестра.'});
      const client=await pool.connect()
      let lockAcquired=false
      try {
        // Serialize only requests for this UID. Never hold a DB transaction open
        // while waiting for Turnkey's network API.
        await client.query('SELECT pg_advisory_lock(hashtextextended($1,824202615))',[String(user.id)])
        lockAcquired=true
        const existing=await client.query('SELECT address,network,created_at,custody_provider,derivation_index FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
        if(existing.rowCount) {
          const saved=existing.rows[0]
          if(saved.custody_provider!=='turnkey'||saved.derivation_index===null) {
            return send(res,409,{ok:false,code:'LEGACY_DEPOSIT_ADDRESS',message:'Для этого UID уже сохранён старый адрес. Нельзя автоматически заменить его: сначала нужна безопасная миграция.'})
          }
          return send(res,200,{ok:true,address:saved,unchanged:true,automatic_credit:LEDGER_MODE})
        }

        // PostgreSQL sequences are atomic; gaps after failed Turnkey requests are safe.
        const indexResult=await client.query("SELECT nextval('ex24_tron_derivation_index_seq') AS derivation_index")
        const derivationIndex=Number(indexResult.rows[0].derivation_index)
        const generated=await createTronDepositAccount(derivationIndex,user.uid)
        const saved=await client.query(
          "INSERT INTO ex24_tron_deposit_addresses(telegram_id,address,network,custody_provider,derivation_index) VALUES($1,$2,'TRON_MAINNET','turnkey',$3) ON CONFLICT(telegram_id) DO NOTHING RETURNING address,network,created_at,custody_provider,derivation_index",
          [user.id,generated.address,generated.derivationIndex]
        )
        if(!saved.rowCount) {
          const raced=await client.query('SELECT address,network,created_at,custody_provider,derivation_index FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
          if(!raced.rowCount) throw new Error('DEPOSIT_ADDRESS_SAVE_FAILED')
          return send(res,200,{ok:true,address:raced.rows[0],unchanged:true,automatic_credit:LEDGER_MODE})
        }
        return send(res,201,{ok:true,address:saved.rows[0],automatic_credit:LEDGER_MODE})
      } catch(error) {
        if(error.message==='TURNKEY_NOT_CONFIGURED'||error.message==='TURNKEY_WALLET_ID_NOT_CONFIGURED') {
          console.error('TURNKEY_NOT_CONFIGURED',error.missing||['TURNKEY_WALLET_ID'])
          return send(res,503,{ok:false,code:error.message,message:'Сервис защищённого хранения ещё не настроен.'})
        }
        console.error('TURNKEY_ADDRESS_CREATE_FAILED',error.message)
        throw error
      } finally {
        if(lockAcquired) {
          try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1,824202615))',[String(user.id)]) } catch {}
        }
        client.release()
      }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/deposit-address/scan') {
      if (TEST_MODE) return send(res, 409, { ok:false, code:'TESTNET_SCAN_DISABLED', message:'Сканирование mainnet отключено в тестовом режиме.' })
      if (!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED',message:'Проверка депозитов будет доступна после включения защищённого реестра.'});
      const saved=await pool.query('SELECT address,last_scanned_at,custody_provider FROM ex24_tron_deposit_addresses WHERE telegram_id=$1',[user.id])
      if(!saved.rowCount) return send(res,404,{ok:false,code:'DEPOSIT_ADDRESS_NOT_SET'})
      if(saved.rows[0].custody_provider!=='turnkey') return send(res,409,{ok:false,code:'LEGACY_DEPOSIT_ADDRESS',message:'Сканирование старого адреса отключено до безопасной миграции.'})
      if(saved.rows[0].last_scanned_at && Date.now()-new Date(saved.rows[0].last_scanned_at).getTime()<15000) return send(res,429,{ok:false,code:'SCAN_TOO_SOON',message:'Повторная проверка доступна через 15 секунд.'})
      const scanResult=await scanTronAddress(user.id,saved.rows[0].address)
      if(!scanResult.ok) return send(res,502,{ok:false,code:'TRONGRID_UNAVAILABLE',message:'Не удалось получить историю TRON. Попробуйте позже.'})
      const deposits=await pool.query("SELECT txid,from_address,amount::text AS amount,block_timestamp,status,detected_at FROM ex24_tron_deposits WHERE telegram_id=$1 ORDER BY detected_at DESC LIMIT 50",[user.id])
      return send(res,200,{ok:true,network:'TRON_MAINNET',confirmed_only:true,detected_new:scanResult.inserted,identity_unresolved:scanResult.identityUnresolved||0,pages_scanned:scanResult.pagesScanned,pagination_truncated:scanResult.paginationTruncated,automatic_credit:LEDGER_MODE,credited:scanResult.credited||0,deposits:deposits.rows})
    }
    if (req.method === 'GET' && req.url === '/api/wallet/contacts') {
      const contacts = await pool.query('SELECT u.uid,u.first_name,c.created_at FROM ex24_wallet_contacts c JOIN ex24_users u ON u.telegram_id=c.contact_id WHERE c.owner_id=$1 ORDER BY lower(u.first_name),u.uid',[user.id])
      return send(res,200,{ok:true,contacts:contacts.rows})
    }
    if (req.method === 'POST' && req.url === '/api/wallet/contacts') {
      const b=await readBody(req), targetUid=Number(b.uid)
      if(!Number.isSafeInteger(targetUid)||targetUid<1) return send(res,400,{ok:false,code:'INVALID_UID'})
      const recipient=await pool.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid])
      if(!recipient.rowCount) return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND',message:'Пользователь с таким UID не найден'})
      if(recipient.rows[0].telegram_id===user.id) return send(res,400,{ok:false,code:'SELF_CONTACT',message:'Нельзя добавить собственный UID'})
      await pool.query('INSERT INTO ex24_wallet_contacts(owner_id,contact_id) VALUES($1,$2) ON CONFLICT(owner_id,contact_id) DO NOTHING',[user.id,recipient.rows[0].telegram_id])
      return send(res,200,{ok:true,contact:{uid:recipient.rows[0].uid,first_name:recipient.rows[0].first_name}})
    }
    const contactDelete=req.url.match(/^\/api\/wallet\/contacts\/(\d+)$/)
    if(req.method==='DELETE'&&contactDelete){
      const targetUid=Number(contactDelete[1])
      const removed=await pool.query('DELETE FROM ex24_wallet_contacts c USING ex24_users u WHERE c.contact_id=u.telegram_id AND c.owner_id=$1 AND u.uid=$2 RETURNING u.uid',[user.id,targetUid])
      return send(res,200,{ok:true,deleted:!!removed.rowCount})
    }
    if (req.method === 'POST' && req.url === '/api/admin/test-credit-pair') {
      if (!TEST_MODE || user.id !== OWNER_ID) return send(res,403,{ok:false,code:'TEST_OWNER_ONLY'});
      if (LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      const client=await pool.connect();
      const grants=[1,340096025].map(uid=>Number(uid));
      try {
        await client.query('BEGIN');
        const targets=await client.query('SELECT telegram_id,uid FROM ex24_users WHERE uid=ANY($1::bigint[]) ORDER BY uid FOR UPDATE',[grants]);
        if(targets.rowCount!==2){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'TEST_USERS_NOT_FOUND',found:targets.rows.map(x=>Number(x.uid))});}
        const results=[];
        for(const target of targets.rows){
          const note='TEST_ADMIN_GRANT_2026_12_PAIR_100_UID_'+String(target.uid);
          const prior=await client.query("SELECT id FROM ex24_wallet_transactions WHERE telegram_id=$1 AND kind='test_credit' AND note=$2 LIMIT 1",[target.telegram_id,note]);
          if(prior.rowCount){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'TEST_GRANT_ALREADY_APPLIED',uid:Number(target.uid)});}
          await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[target.telegram_id]);
          await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+100,updated_at=now() WHERE telegram_id=$1',[target.telegram_id]);
          const tx=await client.query("INSERT INTO ex24_wallet_transactions(telegram_id,kind,amount,note) VALUES($1,'test_credit',100,$2) RETURNING id",[target.telegram_id,note]);
          const balance=await client.query('SELECT test_balance::text AS balance FROM ex24_wallet_accounts WHERE telegram_id=$1',[target.telegram_id]);
          results.push({uid:Number(target.uid),balance:balance.rows[0].balance,transaction_id:tx.rows[0].id});
        }
        await client.query('COMMIT');
        return send(res,200,{ok:true,test_mode:true,grants:results});
      } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    }
    if (req.method === 'GET' && req.url === '/api/wallet/recipients') {
      const result=await pool.query(
        'SELECT r.recipient_uid AS uid,r.label,u.first_name FROM ex24_wallet_recipients r JOIN ex24_users u ON u.uid=r.recipient_uid WHERE r.owner_telegram_id=$1 ORDER BY r.label COLLATE "C",r.created_at DESC',
        [user.id]
      );
      return send(res,200,{ok:true,recipients:result.rows});
    }
    if (req.method === 'POST' && req.url === '/api/wallet/recipients') {
      const b=await readBody(req), recipientUid=Number(b.uid), label=String(b.label||'').trim();
      if(!Number.isSafeInteger(recipientUid)||recipientUid<1||label.length<1||label.length>40)
        return send(res,400,{ok:false,code:'INVALID_RECIPIENT'});
      if(recipientUid===Number(user.uid)) return send(res,400,{ok:false,code:'SELF_RECIPIENT'});
      const recipient=await pool.query('SELECT uid FROM ex24_users WHERE uid=$1 LIMIT 1',[recipientUid]);
      if(!recipient.rowCount) return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND'});
      const saved=await pool.query(
        'INSERT INTO ex24_wallet_recipients(owner_telegram_id,recipient_uid,label) VALUES($1,$2,$3) ON CONFLICT(owner_telegram_id,recipient_uid) DO UPDATE SET label=EXCLUDED.label,updated_at=now() RETURNING recipient_uid AS uid,label',
        [user.id,recipientUid,label]
      );
      return send(res,200,{ok:true,recipient:saved.rows[0]});
    }
    const recipientDeleteMatch=req.url.match(/^\/api\/wallet\/recipients\/(\d+)$/);
    if(req.method==='DELETE'&&recipientDeleteMatch){
      const removed=await pool.query('DELETE FROM ex24_wallet_recipients WHERE owner_telegram_id=$1 AND recipient_uid=$2 RETURNING recipient_uid',[user.id,Number(recipientDeleteMatch[1])]);
      if(!removed.rowCount)return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND'});
      return send(res,200,{ok:true});
    }
    if (req.method === 'POST' && req.url === '/api/wallet/test-credit') {
      if(!TEST_MODE) return send(res,404,{ok:false,code:'TEST_MODE_ONLY'});
      if(LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      const b=await readBody(req), amount=safeNumber(b.amount)
      if(amount>50000) return send(res,400,{ok:false,code:'TEST_CREDIT_LIMIT',message:'Максимум 50 000 тестовых USDT за одно пополнение'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[user.id])
        await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[user.id,amount])
        const tx=await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'test_credit',$2,'Тестовое пополнение симулятора') RETURNING id,created_at",[user.id,amount])
        const bal=await client.query('SELECT test_balance::text FROM ex24_wallet_accounts WHERE telegram_id=$1',[user.id])
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'deposit','Тестовый баланс пополнен',$2,$3)",[user.id,Number(amount).toFixed(2)+' USDT зачислено в тестовом режиме. Реального блокчейн-перевода не было.',String(tx.rows[0].id)])
        await client.query('COMMIT')
        try { await telegram('sendMessage',{chat_id:user.id,text:'✅ ZENVEX · ДЕПОЗИТ\n\n+'+Number(amount).toFixed(2)+' USDT зачислено на баланс.\nТестовый режим.',reply_markup:{inline_keyboard:[[{text:'Открыть кошелёк',web_app:{url:APP_URL}}]]}}) } catch(error) { console.warn('DEPOSIT_TELEGRAM_NOTIFY_FAILED',user.id,error.message) }
        return send(res,200,{ok:true,balance:bal.rows[0].test_balance,transaction:tx.rows[0]})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/test-withdraw') {
      if(!TEST_MODE) return send(res,404,{ok:false,code:'TEST_MODE_ONLY'});
      if(LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      const b=await readBody(req), amount=safeNumber(b.amount), destination=String(b.destination||'').trim()
      if(amount>100000 || destination.length<8 || destination.length>128) return send(res,400,{ok:false,code:'INVALID_TEST_WITHDRAWAL'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[user.id])
        const debit=await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance-$2,updated_at=now() WHERE telegram_id=$1 AND test_balance >= $2 RETURNING test_balance::text',[user.id,amount])
        if(!debit.rowCount){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'INSUFFICIENT_TEST_BALANCE'})}
        const tx=await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,destination,note) VALUES ($1,'test_withdraw',$2,$3,'Тестовый вывод симулятора — без блокчейн-перевода') RETURNING id,created_at",[user.id,amount,destination])
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'withdrawal','Тестовый вывод выполнен',$2,$3)",[user.id,Number(amount).toFixed(2)+' USDT списано в симуляторе. Реального блокчейн-перевода не было.',String(tx.rows[0].id)])
        await client.query('COMMIT')
        try { await telegram('sendMessage',{chat_id:user.id,text:'↗️ ZENVEX · ВЫВОД\n\n−'+Number(amount).toFixed(2)+' USDT\nСтатус: тестовая операция, без блокчейн-перевода.',reply_markup:{inline_keyboard:[[{text:'Открыть кошелёк',web_app:{url:APP_URL}}]]}}) } catch(error) { console.warn('WITHDRAW_TELEGRAM_NOTIFY_FAILED',user.id,error.message) }
        return send(res,200,{ok:true,balance:debit.rows[0].test_balance,transaction:tx.rows[0]})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/ledger/transfer') {
      if(!LEDGER_MODE) return send(res,503,{ok:false,code:'LEDGER_DISABLED'});
      const b=await readBody(req);
      const rawAmount=String(b.amount??'').trim().replace(/\s/g,'').replace(',','.');
      const targetUid=Number(b.uid), transferId=String(b.transfer_id||'');
      if(!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,6})?$/.test(rawAmount) || Number(rawAmount)<=0 ||
         !Number.isSafeInteger(targetUid)||targetUid<1||Number(rawAmount)>100000||!/^[A-Za-z0-9_-]{16,80}$/.test(transferId)) {
        return send(res,400,{ok:false,code:'INVALID_LEDGER_TRANSFER'});
      }
      const amount=rawAmount.includes('.')?rawAmount.replace(/0+$/,'').replace(/\.$/,''):rawAmount;
      const client=await pool.connect();
      try {
        await client.query('BEGIN');
        const recipient=await client.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid]);
        if(!recipient.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND'});}
        const recipientId=recipient.rows[0].telegram_id;
        if(recipientId===user.id){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'SELF_TRANSFER'});}
        await client.query(
          'INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1),($2) ON CONFLICT(telegram_id) DO NOTHING',
          [user.id,recipientId]
        );
        await client.query(
          'SELECT telegram_id FROM ex24_ledger_accounts WHERE telegram_id=ANY($1::text[]) ORDER BY telegram_id FOR UPDATE',
          [[user.id,recipientId]]
        );
        const out=await postLedgerEntry(client,{
          telegramId:user.id,reference:'uid-transfer:'+transferId+':out',kind:'internal_transfer_out',
          availableDelta:'-'+amount,metadata:{to_uid:targetUid,transfer_id:transferId}
        });
        const incoming=await postLedgerEntry(client,{
          telegramId:recipientId,reference:'uid-transfer:'+transferId+':in',kind:'internal_transfer_in',
          availableDelta:amount,metadata:{from_uid:user.uid,transfer_id:transferId}
        });
        const balances=await client.query(
          'SELECT telegram_id,available::text FROM ex24_ledger_accounts WHERE telegram_id=ANY($1::text[])',
          [[user.id,recipientId]]
        );
        await client.query('COMMIT');
        const senderBalance=balances.rows.find(x=>x.telegram_id===user.id)?.available||'0';
        return send(res,200,{ok:true,duplicate:!out.posted&&!incoming.posted,balance:senderBalance,recipient_uid:targetUid,amount});
      } catch(error) {
        await client.query('ROLLBACK');
        if(error.message==='LEDGER_INSUFFICIENT_OR_INVALID_BALANCE') return send(res,400,{ok:false,code:'INSUFFICIENT_AVAILABLE_BALANCE'});
        if(error.message==='LEDGER_IDEMPOTENCY_CONFLICT') return send(res,409,{ok:false,code:'TRANSFER_IDEMPOTENCY_CONFLICT'});
        throw error;
      } finally { client.release(); }
    }
    if (req.method === 'POST' && req.url === '/api/wallet/transfer') {
      if(LEDGER_MODE) return send(res,409,{ok:false,code:'LEGACY_WALLET_DISABLED'});
      if(!TEST_MODE) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b=await readBody(req), targetUid=Number(b.uid), requestId=String(b.transfer_id||'')
      let amount
      try { amount=safeNumber(b.amount) } catch { return send(res,400,{ok:false,code:'INVALID_TRANSFER'}) }
      if(amount>100000||!Number.isSafeInteger(targetUid)||targetUid<1||!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) return send(res,400,{ok:false,code:'INVALID_TRANSFER'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const recipient=await client.query('SELECT telegram_id,uid,first_name FROM ex24_users WHERE uid=$1 LIMIT 1',[targetUid])
        if(!recipient.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'RECIPIENT_NOT_FOUND',message:'Пользователь с таким UID не найден'})}
        const recipientId=recipient.rows[0].telegram_id
        if(recipientId===user.id){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'SELF_TRANSFER',message:'Нельзя переводить самому себе'})}
        const request=await client.query(
          'INSERT INTO ex24_wallet_transfer_requests(sender_id,request_id,recipient_id,amount) VALUES($1,$2,$3,$4) ON CONFLICT(sender_id,request_id) DO NOTHING RETURNING request_id',
          [user.id,requestId,recipientId,amount]
        )
        if(!request.rowCount){
          const prior=await client.query('SELECT recipient_id,amount::numeric(24,6)::text AS amount FROM ex24_wallet_transfer_requests WHERE sender_id=$1 AND request_id=$2',[user.id,requestId])
          if(!prior.rowCount||prior.rows[0].recipient_id!==recipientId||Number(prior.rows[0].amount)!==amount){
            await client.query('ROLLBACK');return send(res,409,{ok:false,code:'TRANSFER_IDEMPOTENCY_CONFLICT'})
          }
          const balance=await client.query('SELECT test_balance::text FROM ex24_wallet_accounts WHERE telegram_id=$1',[user.id])
          await client.query('COMMIT')
          return send(res,200,{ok:true,duplicate:true,balance:balance.rows[0]?.test_balance||'0',recipient_uid:targetUid,amount:amount.toFixed(6)})
        }
        await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1),($2) ON CONFLICT (telegram_id) DO NOTHING',[user.id,recipientId])
        await client.query('SELECT telegram_id FROM ex24_wallet_accounts WHERE telegram_id=ANY($1::text[]) ORDER BY telegram_id FOR UPDATE',[[user.id,recipientId]])
        const debit=await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance-$2,updated_at=now() WHERE telegram_id=$1 AND test_balance >= $2 RETURNING test_balance::text',[user.id,amount])
        if(!debit.rowCount){await client.query('ROLLBACK');return send(res,400,{ok:false,code:'INSUFFICIENT_TEST_BALANCE',message:'Недостаточно доступных USDT для перевода'})}
        await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[recipientId,amount])
        await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,destination,note) VALUES ($1,'transfer_out',$2,$3,$4)",[user.id,amount,String(targetUid),'Перевод пользователю UID '+targetUid+' · без комиссии'])
        await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,destination,note) VALUES ($1,'transfer_in',$2,$3,$4)",[recipientId,amount,String(user.uid),'Внутренний перевод от UID '+String(user.uid)+' · без комиссии'])
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'transfer_out','Перевод выполнен',$2,$3),($4,'transfer_in','Входящий перевод',$5,$3)",[user.id,Number(amount.toFixed(6)).toString()+' USDT отправлено на UID '+targetUid+'.',String(targetUid),recipientId,Number(amount.toFixed(6)).toString()+' USDT от UID '+String(user.uid)+'.'])
        await client.query('COMMIT')
        return send(res,200,{ok:true,balance:debit.rows[0].test_balance,recipient_uid:targetUid,amount:amount.toFixed(6)})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    if (req.method === 'GET' && req.url === '/api/support') {
      const result = await pool.query('SELECT id,direction,message,created_at FROM ex24_support_messages WHERE telegram_id=$1 ORDER BY created_at ASC,id ASC LIMIT 300',[user.id])
      return send(res,200,{ok:true,messages:result.rows,email:SUPPORT_EMAIL})
    }
    if (req.method === 'POST' && req.url === '/api/support') {
      const b = await readBody(req), message = String(b.message || '').trim()
      if (message.length < 5 || message.length > 3000) return send(res,400,{ok:false,code:'INVALID_MESSAGE'})
      const saved = await pool.query('INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,\'in\',$2) RETURNING id',[user.id,message])
      try {
        await notifySupportEmail({ id: saved.rows[0].id, user: { id: user.id, first_name: user.first_name, username: user.username }, message, source: 'ZENVEX Mini App' })
      } catch(error) { console.warn('SUPPORT_EMAIL_NOTIFY_FAILED',saved.rows[0].id,error.message) }
      const username = user.username ? '@'+user.username : 'нет username'
      try {
        await telegram('sendMessage',{chat_id:OWNER_ID,text:'Новое обращение ZENVEX #'+saved.rows[0].id+'\nОт: '+user.first_name+' ('+username+')\nTelegram ID: '+user.id+'\n\n'+message+'\n\nОтвет: /reply '+user.id+' текст ответа'})
      } catch(error) { console.warn('SUPPORT_TELEGRAM_NOTIFY_FAILED',saved.rows[0].id,error.message) }
      return send(res,200,{ok:true,message_id:saved.rows[0].id})
    }
    if (req.method === 'GET' && req.url.startsWith('/api/admin/support')) {
      if (!['operator','admin','superadmin'].includes(user.role)) return send(res,403,{ok:false,code:'STAFF_REQUIRED'})
      const url = new URL(req.url,'http://localhost'), search = (url.searchParams.get('search')||'').trim().replace(/^@/,'')
      const targetId = url.searchParams.get('user_id')
      if (targetId) {
        const person = await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1 LIMIT 1',[targetId])
        if (!person.rows.length) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
        const messages = await pool.query('SELECT id,direction,message,created_at FROM ex24_support_messages WHERE telegram_id=$1 ORDER BY created_at ASC,id ASC LIMIT 300',[targetId])
        return send(res,200,{ok:true,user:person.rows[0],messages:messages.rows})
      }
      const result = await pool.query(`
        SELECT u.telegram_id,u.first_name,u.username,
          m.id AS last_message_id,m.direction AS last_direction,m.message AS last_message,m.created_at AS last_at,
          (SELECT COUNT(*)::int FROM ex24_support_messages x WHERE x.telegram_id=u.telegram_id) AS message_count
        FROM ex24_users u
        JOIN LATERAL (SELECT * FROM ex24_support_messages WHERE telegram_id=u.telegram_id ORDER BY created_at DESC,id DESC LIMIT 1) m ON true
        WHERE ($1='' OR u.telegram_id ILIKE '%'||$1||'%' OR COALESCE(u.username,'') ILIKE '%'||$1||'%' OR u.first_name ILIKE '%'||$1||'%')
        ORDER BY m.created_at DESC LIMIT 100`,[search])
      return send(res,200,{ok:true,conversations:result.rows})
    }
    if (req.method === 'POST' && req.url === '/api/admin/support/reply') {
      if (!['operator','admin','superadmin'].includes(user.role)) return send(res,403,{ok:false,code:'STAFF_REQUIRED'})
      const b = await readBody(req), target = String(b.target||'').trim().replace(/^@/,'')
      const message = String(b.message||'').trim()
      if (!target || message.length<1 || message.length>3000) return send(res,400,{ok:false,code:'INVALID_REPLY'})
      const found = await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1 OR lower(username)=lower($2) LIMIT 1',[/^\d{5,20}$/.test(target)?target:'',target])
      if (!found.rows.length) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const recipient = found.rows[0]
      await telegram('sendMessage',{chat_id:recipient.telegram_id,text:'💬 Поддержка ZENVEX:\n\n'+message})
      await pool.query('INSERT INTO ex24_support_messages (telegram_id,direction,message) VALUES ($1,\'out\',$2)',[recipient.telegram_id,message])
      return send(res,200,{ok:true,recipient:{telegram_id:recipient.telegram_id,username:recipient.username,first_name:recipient.first_name}})
    }
    if (req.method === 'GET' && req.url === '/api/market/usdt-rub') {
      try {
        const quote=await loadBybitP2PQuote()
        if(!quote.configured) return send(res,200,{ok:true,...quote,history:[]})
        const history=pool?await pool.query("SELECT price,best_buy,best_sell,sampled_at FROM ex24_market_history WHERE pair='USDT/RUB' AND sampled_at>now()-interval '24 hours' ORDER BY sampled_at DESC LIMIT 180"): {rows:[]}
        return send(res,200,{ok:true,...quote,history:history.rows.reverse()})
      } catch(error) { console.error('USDT_RUB_MARKET_ERROR',error.message); return send(res,503,{ok:false,code:'USDT_RUB_MARKET_UNAVAILABLE'}) }
    }
    if(req.method==='GET'&&req.url==='/api/profile/reviews') {
      const [reviews,summary]=await Promise.all([
        pool.query(`SELECT r.id,r.score,r.comment,r.created_at,r.order_id,r.is_anonymous,
          CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(u.first_name,u.username,'Участник') END AS rater_name,
          CASE WHEN r.is_anonymous THEN NULL ELSE u.username END AS rater_username
          FROM ex24_order_ratings r JOIN ex24_users u ON u.telegram_id=r.rater_id
          WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC,id DESC LIMIT 200`,[user.id]),
        pool.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS average,COUNT(*)::int AS count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[user.id])
      ])
      return send(res,200,{ok:true,reviews:reviews.rows,rating_average:Number(summary.rows[0]?.average||0),rating_count:Number(summary.rows[0]?.count||0)})
    }
    const adminUserReviewsMatch=req.url.match(/^\/api\/admin\/users\/(\d+)\/reviews$/)
    if(req.method==='GET'&&adminUserReviewsMatch) {
      if(user.id!==OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const target=await pool.query('SELECT telegram_id,first_name,username FROM ex24_users WHERE telegram_id=$1',[adminUserReviewsMatch[1]])
      if(!target.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const reviews=await pool.query(`SELECT r.id,r.order_id,r.score,r.comment,r.created_at,r.is_anonymous,r.rater_id,
        CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(ru.first_name,ru.username,'Участник') END AS rater_name,
        CASE WHEN r.is_anonymous THEN NULL ELSE ru.username END AS rater_username
        FROM ex24_order_ratings r JOIN ex24_users ru ON ru.telegram_id=r.rater_id
        WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC,r.id DESC LIMIT 300`,[adminUserReviewsMatch[1]])
      return send(res,200,{ok:true,user:target.rows[0],reviews:reviews.rows})
    }
    const adminDeleteReviewMatch=req.url.match(/^\/api\/admin\/reviews\/(\d+)$/)
    if(req.method==='DELETE'&&adminDeleteReviewMatch) {
      if(user.id!==OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_order_ratings WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[adminDeleteReviewMatch[1]])
        if(!found.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'REVIEW_NOT_FOUND'})}
        const review=found.rows[0]
        await client.query('UPDATE ex24_order_ratings SET deleted_at=now() WHERE id=$1',[review.id])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'review_deleted',String(review.id),JSON.stringify({rated_user_id:review.rated_user_id,rater_id:review.rater_id,order_id:review.order_id,score:review.score,comment:review.comment})])
        const summary=await client.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS rating_average,COUNT(*)::int AS rating_count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[review.rated_user_id])
        await client.query('COMMIT')
        return send(res,200,{ok:true,deleted_review_id:Number(review.id),rated_user_id:review.rated_user_id,rating_average:Number(summary.rows[0]?.rating_average||0),rating_count:Number(summary.rows[0]?.rating_count||0)})
      } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    }
    const publicUidTurnoverMatch=new URL(req.url,'http://localhost').pathname.match(/^\/api\/users\/uid\/(\d+)\/turnover$/)
    if(req.method==='GET'&&publicUidTurnoverMatch) {
      const url=new URL(req.url,'http://localhost'),days=Math.min(30,Math.max(1,Number(url.searchParams.get('days')||7)))
      const target=await pool.query('SELECT telegram_id FROM ex24_users WHERE uid=$1 LIMIT 1',[publicUidTurnoverMatch[1]])
      if(!target.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const history=await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS date,to_char(day,'DD.MM') AS label,
        COALESCE(SUM(o.amount),0)::numeric(24,4) AS turnover_usdt,
        COALESCE(SUM(o.amount*o.price),0)::numeric(24,2) AS turnover_rub
        FROM generate_series(current_date-($2::int-1),current_date,interval '1 day') day
        LEFT JOIN ex24_orders o ON o.status='completed' AND (o.buyer_id=$1 OR o.seller_id=$1)
          AND COALESCE(o.completed_at,o.updated_at,o.created_at)>=day AND COALESCE(o.completed_at,o.updated_at,o.created_at)<day+interval '1 day'
        GROUP BY day ORDER BY day ASC`,[target.rows[0].telegram_id,days])
      return send(res,200,{ok:true,days,points:history.rows})
    }
    const publicTurnoverPath=new URL(req.url,'http://localhost').pathname
    const publicTurnoverUidMatch=publicTurnoverPath.match(/^\/api\/users\/uid\/(\d+)\/turnover$/)
    const publicTurnoverMatch=publicTurnoverPath.match(/^\/api\/users\/(\d+)\/turnover$/)
    if(req.method==='GET'&&(publicTurnoverMatch||publicTurnoverUidMatch)) {
      const url=new URL(req.url,'http://localhost'),days=Math.min(30,Math.max(1,Number(url.searchParams.get('days')||7)))
      const target=publicTurnoverUidMatch?await pool.query('SELECT telegram_id FROM ex24_users WHERE uid=$1',[Number(publicTurnoverUidMatch[1])]):await pool.query('SELECT telegram_id FROM ex24_users WHERE telegram_id=$1',[publicTurnoverMatch[1]])
      if(!target.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const targetId=target.rows[0].telegram_id
      const history=await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS date,to_char(day,'DD.MM') AS label,
        COALESCE(SUM(o.amount*o.price),0)::numeric(24,2) AS turnover_rub,
        COALESCE(SUM(o.amount),0)::numeric(24,4) AS turnover_usdt
        FROM generate_series(current_date-($2::int-1),current_date,interval '1 day') day
        LEFT JOIN ex24_orders o ON o.status='completed' AND (o.buyer_id=$1 OR o.seller_id=$1)
          AND o.created_at>=day AND o.created_at<day+interval '1 day'
        GROUP BY day ORDER BY day ASC`,[targetId,days])
      return send(res,200,{ok:true,days,points:history.rows})
    }
    const publicProfilePath=new URL(req.url,'http://localhost').pathname
    const publicProfileUidMatch=publicProfilePath.match(/^\/api\/users\/uid\/(\d+)\/profile$/)
    const publicProfileMatch=publicProfilePath.match(/^\/api\/users\/(\d+)\/profile$/)
    if(req.method==='GET'&&(publicProfileMatch||publicProfileUidMatch)) {
      const isUid=!!publicProfileUidMatch,identifier=isUid?Number(publicProfileUidMatch[1]):publicProfileMatch[1]
      const result=await pool.query("SELECT u.telegram_id,u.uid,u.first_name,u.username,u.role,u.level_override,u.verified_maker_override,u.community_badge_override,u.elite_badge_override,u.avatar_image,u.created_at,COALESCE(s.turnover_rub,0)::numeric(24,2) AS turnover_rub,COALESCE(s.turnover_usdt,0)::numeric(24,4) AS turnover_usdt,COALESCE(s.completed_orders,0)::int AS completed_orders,COALESCE(rt.rating_average,0)::numeric(3,2) AS rating_average,COALESCE(rt.rating_count,0)::int AS rating_count,COALESCE(ref.active_referrals,0)::int AS active_referrals FROM ex24_users u LEFT JOIN LATERAL (SELECT SUM(amount*price) AS turnover_rub,SUM(amount) AS turnover_usdt,COUNT(*) AS completed_orders FROM ex24_orders WHERE status='completed' AND (buyer_id=u.telegram_id OR seller_id=u.telegram_id)) s ON true LEFT JOIN LATERAL (SELECT AVG(score) AS rating_average,COUNT(*) AS rating_count FROM ex24_order_ratings WHERE rated_user_id=u.telegram_id AND deleted_at IS NULL) rt ON true LEFT JOIN LATERAL (SELECT COUNT(*) AS active_referrals FROM ex24_users r WHERE r.referred_by=u.telegram_id AND EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=r.telegram_id AND o.deleted_at IS NULL) AND EXISTS(SELECT 1 FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=r.telegram_id OR ord.seller_id=r.telegram_id) AND ord.amount*ord.price>0)) ref ON true WHERE "+(isUid?"u.uid=$1":"u.telegram_id=$1"),[identifier])
      if(!result.rows.length)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      const p=result.rows[0],turnover=Number(p.turnover_rub||0)
      const [reviews,monthly]=await Promise.all([
        pool.query("SELECT r.score,r.comment,r.created_at,r.order_id,CASE WHEN r.is_anonymous THEN 'Анонимный пользователь' ELSE COALESCE(u.first_name,u.username,'Участник') END AS rater_name,CASE WHEN r.is_anonymous THEN NULL ELSE u.username END AS rater_username,r.is_anonymous FROM ex24_order_ratings r JOIN ex24_users u ON u.telegram_id=r.rater_id WHERE r.rated_user_id=$1 AND r.deleted_at IS NULL ORDER BY r.created_at DESC LIMIT 100",[p.telegram_id]),
        pool.query("SELECT COALESCE(SUM(amount*price),0)::numeric(24,2) AS monthly_turnover_rub FROM ex24_orders WHERE status='completed' AND (buyer_id=$1 OR seller_id=$1) AND COALESCE(completed_at,updated_at,created_at)>=date_trunc('month',now())",[p.telegram_id])
      ])
      const monthlyTurnover=Number(monthly.rows[0]?.monthly_turnover_rub||0),activeReferrals=Number(p.active_referrals||0)
      return send(res,200,{ok:true,profile:{...p,reviews:reviews.rows,level:p.level_override||(turnover>10000000?'VIP':turnover>=5000000?'Эксперт':turnover>=1000000?'Опытный':'Новичок'),verified_maker:false,community_badge:!!p.community_badge_override||activeReferrals>=25,elite_badge:!!p.elite_badge_override||monthlyTurnover>=5000000,monthly_turnover_rub:monthlyTurnover}})
    }
    const ownTurnoverMatch=new URL(req.url,'http://localhost').pathname.match(/^\/api\/profile\/turnover$/)
    if(req.method==='GET'&&ownTurnoverMatch) {
      const url=new URL(req.url,'http://localhost'),days=Math.min(30,Math.max(1,Number(url.searchParams.get('days')||7)))
      const history=await pool.query(`SELECT to_char(day,'YYYY-MM-DD') AS date,to_char(day,'DD.MM') AS label,
        COALESCE(SUM(o.amount),0)::numeric(24,4) AS turnover_usdt,
        COALESCE(SUM(o.amount*o.price),0)::numeric(24,2) AS turnover_rub
        FROM generate_series(current_date-($2::int-1),current_date,interval '1 day') day
        LEFT JOIN ex24_orders o ON o.status='completed' AND (o.buyer_id=$1 OR o.seller_id=$1)
          AND COALESCE(o.completed_at,o.updated_at,o.created_at)>=day AND COALESCE(o.completed_at,o.updated_at,o.created_at)<day+interval '1 day'
        GROUP BY day ORDER BY day ASC`,[user.id,days])
      return send(res,200,{ok:true,days,points:history.rows})
    }
    if (req.method === 'GET' && req.url === '/api/profile/stats') {
      const result = await pool.query(
        `SELECT COALESCE(SUM(amount*price) FILTER (WHERE status='completed'),0)::numeric(24,2) AS turnover_rub,
                COALESCE(SUM(amount) FILTER (WHERE status='completed'),0)::numeric(24,4) AS turnover_usdt,
                COUNT(*) FILTER (WHERE status='completed')::int AS completed_orders,
                COUNT(*)::int AS total_orders
         FROM ex24_orders WHERE buyer_id=$1 OR seller_id=$1`,
        [user.id]
      )
      const referrals = await pool.query("SELECT COUNT(*)::int AS invited,COUNT(*) FILTER (WHERE activity.has_offer AND activity.turnover_rub>0)::int AS active FROM ex24_users u LEFT JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=u.telegram_id AND o.deleted_at IS NULL) AS has_offer,COALESCE((SELECT SUM(ord.amount*ord.price) FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=u.telegram_id OR ord.seller_id=u.telegram_id)),0)::numeric(24,2) AS turnover_rub) activity ON true WHERE u.referred_by=$1",[user.id])
      const turnover = Number(result.rows[0]?.turnover_rub || 0)
      const levelResult = await pool.query('SELECT level_override,role,verified_maker_override,community_badge_override,elite_badge_override FROM ex24_users WHERE telegram_id=$1',[user.id])
      const level = levelResult.rows[0]?.level_override || (turnover > 10000000 ? 'VIP' : turnover >= 5000000 ? 'Эксперт' : turnover >= 1000000 ? 'Опытный' : 'Новичок')
      const [rating,monthly] = await Promise.all([
        pool.query('SELECT COALESCE(AVG(score),0)::numeric(3,2) AS average, COUNT(*)::int AS count FROM ex24_order_ratings WHERE rated_user_id=$1 AND deleted_at IS NULL',[user.id]),
        pool.query("SELECT COALESCE(SUM(amount*price),0)::numeric(24,2) AS monthly_turnover_rub FROM ex24_orders WHERE status='completed' AND (buyer_id=$1 OR seller_id=$1) AND COALESCE(completed_at,updated_at,created_at)>=date_trunc('month',now())",[user.id])
      ])
      const activeReferrals=Number(referrals.rows[0]?.active||0),monthlyTurnover=Number(monthly.rows[0]?.monthly_turnover_rub||0)
      const completedOrders=Number(result.rows[0]?.completed_orders||0), totalOrders=Number(result.rows[0]?.total_orders||0)
      return send(res,200,{ok:true,turnover_rub:turnover,turnover_usdt:Number(result.rows[0]?.turnover_usdt||0),monthly_turnover_rub:monthlyTurnover,community_badge:!!levelResult.rows[0]?.community_badge_override||activeReferrals>=25,elite_badge:!!levelResult.rows[0]?.elite_badge_override||monthlyTurnover>=5000000,completed_orders:completedOrders,total_orders:totalOrders,completion_rate:totalOrders?Math.round(completedOrders*1000/totalOrders)/10:0,referrals:Number(referrals.rows[0]?.invited||0),active_referrals:activeReferrals,level,role:levelResult.rows[0]?.role||user.role,verified_maker:!!levelResult.rows[0]?.verified_maker_override,rating_average:Number(rating.rows[0]?.average||0),rating_count:Number(rating.rows[0]?.count||0)})
    }
    if (req.method === 'GET' && req.url === '/api/referrals') {
      const result = await pool.query(
        `SELECT COUNT(*)::int AS invited,
           COUNT(*) FILTER (WHERE activity.has_offer)::int AS published,
           COUNT(*) FILTER (WHERE activity.has_offer AND activity.turnover_rub > 0)::int AS active,
           COALESCE(SUM(activity.turnover_rub),0)::numeric(24,2) AS referred_turnover_rub
         FROM ex24_users u
         LEFT JOIN LATERAL (
           SELECT EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=u.telegram_id AND o.deleted_at IS NULL) AS has_offer,
             COALESCE((SELECT SUM(ord.amount*ord.price) FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=u.telegram_id OR ord.seller_id=u.telegram_id)),0)::numeric(24,2) AS turnover_rub
         ) activity ON true
         WHERE u.referred_by=$1`, [user.id])
      const people = await pool.query(
        `SELECT u.first_name,u.username,u.created_at,activity.has_offer AS published_offer,activity.turnover_rub,
           (activity.has_offer AND activity.turnover_rub > 0) AS is_active
         FROM ex24_users u
         LEFT JOIN LATERAL (
           SELECT EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=u.telegram_id AND o.deleted_at IS NULL) AS has_offer,
             COALESCE((SELECT SUM(ord.amount*ord.price) FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=u.telegram_id OR ord.seller_id=u.telegram_id)),0)::numeric(24,2) AS turnover_rub
         ) activity ON true
         WHERE u.referred_by=$1 ORDER BY u.created_at DESC LIMIT 100`, [user.id])
      const stats = result.rows[0] || {}, active = Number(stats.active || 0)
      return send(res,200,{ok:true,invited:Number(stats.invited||0),published:Number(stats.published||0),active,
        referred_turnover_rub:Number(stats.referred_turnover_rub||0),verified_maker:!!user.verified_maker_override,community_badge:active>=25,goal:25,people:people.rows,
        code:user.referral_code||('ZVX'+user.id.slice(-6)),referral_url:await (async()=>{try{if(!telegramBotUsernameCache){const bot=await telegram('getMe');telegramBotUsernameCache=bot.username||null}return telegramBotUsernameCache?'https://t.me/'+telegramBotUsernameCache+'?start='+(user.referral_code||('ZVX'+user.id.slice(-6))):null}catch(error){console.warn('REFERRAL_LINK_BUILD_FAILED',error.message);return null}})()})
    }
    const adminAppealDetailMatch=req.url.match(/^\/api\/admin\/appeals\/(\d+)$/)
    if(req.method==='GET'&&adminAppealDetailMatch) {
      if(user.id!==OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const [order,evidence,messages]=await Promise.all([
        pool.query(`SELECT o.*,b.uid AS buyer_uid,b.first_name AS buyer_name,b.username AS buyer_username,s.uid AS seller_uid,s.first_name AS seller_name,s.username AS seller_username
          FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id
          WHERE o.id=$1 AND o.status='disputed'`,[adminAppealDetailMatch[1]]),
        pool.query('SELECT e.id,e.sender_id,u.uid,u.first_name,u.username,e.description,e.evidence_url,e.created_at FROM ex24_order_evidence e JOIN ex24_users u ON u.telegram_id=e.sender_id WHERE e.order_id=$1 ORDER BY e.id',[adminAppealDetailMatch[1]]),
        pool.query('SELECT m.id,m.sender_id,u.first_name,u.username,m.message,m.created_at FROM ex24_order_messages m JOIN ex24_users u ON u.telegram_id=m.sender_id WHERE m.order_id=$1 ORDER BY m.id',[adminAppealDetailMatch[1]])
      ])
      if(!order.rowCount) return send(res,404,{ok:false,code:'APPEAL_NOT_FOUND'})
      return send(res,200,{ok:true,order:order.rows[0],evidence:evidence.rows,messages:messages.rows})
    }
    if (req.method === 'GET' && req.url.startsWith('/api/admin/audit')) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const url=new URL(req.url,'http://localhost'),limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')||50)))
      const result=await pool.query(`SELECT a.id,a.actor_id,a.action,a.target_id,a.details,a.created_at,u.uid AS actor_uid,u.first_name AS actor_name,u.username AS actor_username
        FROM ex24_audit_log a LEFT JOIN ex24_users u ON u.telegram_id=a.actor_id
        ORDER BY a.created_at DESC,a.id DESC LIMIT $1`,[limit])
      return send(res,200,{ok:true,events:result.rows})
    }
    if (req.method === 'GET' && req.url === '/api/admin/appeals') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const result=await pool.query(`SELECT o.id,o.offer_id,o.buyer_id,o.seller_id,o.amount::text,o.price::text,o.status,o.appeal_previous_status,o.appeal_opened_by,o.created_at,o.updated_at,o.completed_at,
        b.uid AS buyer_uid,b.first_name AS buyer_name,b.username AS buyer_username,
        s.uid AS seller_uid,s.first_name AS seller_name,s.username AS seller_username,
        (SELECT COUNT(*)::int FROM ex24_order_evidence e WHERE e.order_id=o.id) AS evidence_count,
        (SELECT COUNT(*)::int FROM ex24_order_messages m WHERE m.order_id=o.id) AS message_count
        FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id
        WHERE o.status='disputed' ORDER BY o.updated_at ASC LIMIT 100`)
      return send(res,200,{ok:true,appeals:result.rows})
    }
    if (req.method === 'GET' && req.url === '/api/admin/analytics') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const [users,offers,orders,turnover,fees,activity] = await Promise.all([
        pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE created_at>=now()-interval '7 days')::int AS new_7d FROM ex24_users"),
        pool.query("SELECT COUNT(*) FILTER (WHERE status='active' AND deleted_at IS NULL)::int AS active,COUNT(*) FILTER (WHERE created_at>=now()-interval '7 days' AND deleted_at IS NULL)::int AS created_7d FROM ex24_offers"),
        pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER (WHERE status='completed')::int AS completed,COUNT(*) FILTER (WHERE status='disputed')::int AS disputed,COUNT(*) FILTER (WHERE status IN ('created','accepted','paid','disputed'))::int AS open FROM ex24_orders"),
        pool.query("SELECT COALESCE(SUM(amount*price),0)::numeric(24,2) AS total,COALESCE(SUM(amount*price) FILTER (WHERE COALESCE(completed_at,updated_at,created_at)>=now()-interval '30 days'),0)::numeric(24,2) AS last_30d FROM ex24_orders WHERE status='completed'"),
        pool.query("SELECT COALESCE(SUM(amount),0)::numeric(24,6) AS total,COALESCE(SUM(amount) FILTER (WHERE created_at>=now()-interval '30 days'),0)::numeric(24,6) AS last_30d FROM ex24_p2p_fees"),
        pool.query("SELECT COUNT(DISTINCT telegram_id)::int AS active_30d FROM (SELECT buyer_id AS telegram_id FROM ex24_orders WHERE created_at>=now()-interval '30 days' UNION SELECT seller_id FROM ex24_orders WHERE created_at>=now()-interval '30 days' UNION SELECT owner_id FROM ex24_offers WHERE created_at>=now()-interval '30 days') x")
      ])
      return send(res,200,{ok:true,users:users.rows[0],offers:offers.rows[0],orders:orders.rows[0],turnover:turnover.rows[0],fees:fees.rows[0],activity:activity.rows[0],generated_at:new Date().toISOString()})
    }
    if (req.method === 'GET' && req.url === '/api/admin/users') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const result = await pool.query(`
        SELECT u.telegram_id,u.uid,u.first_name,u.username,u.avatar_image,u.role,u.level_override,COALESCE(u.level_override,CASE WHEN COALESCE(s.turnover_rub,0)>10000000 THEN 'VIP' WHEN COALESCE(s.turnover_rub,0)>=5000000 THEN 'Эксперт' WHEN COALESCE(s.turnover_rub,0)>=1000000 THEN 'Опытный' ELSE 'Новичок' END) AS effective_level,u.verified_maker_override,u.community_badge_override,u.elite_badge_override,u.created_at,
          COALESCE(s.turnover_rub,0)::numeric(24,2) AS turnover_rub,
          
          COALESCE(s.completed_orders,0)::int AS completed_orders,
          COALESCE(r.invited,0)::int AS referrals,
          COALESCE(ar.active_referrals,0)::int AS active_referrals,
          COALESCE(mt.monthly_turnover_rub,0)::numeric(24,2) AS monthly_turnover_rub,
          COALESCE(u.verified_maker_override,FALSE) AS effective_verified_maker,
          COALESCE(rt.rating_average,0)::numeric(3,2) AS rating_average,
          COALESCE(rt.rating_count,0)::int AS rating_count
        FROM ex24_users u
        LEFT JOIN LATERAL (SELECT SUM(amount*price) AS turnover_rub,COUNT(*) AS completed_orders FROM ex24_orders WHERE status='completed' AND (buyer_id=u.telegram_id OR seller_id=u.telegram_id)) s ON true
        LEFT JOIN LATERAL (SELECT COUNT(*) AS invited FROM ex24_users WHERE referred_by=u.telegram_id) r ON true
        LEFT JOIN LATERAL (SELECT COUNT(*) AS active_referrals FROM ex24_users ref WHERE ref.referred_by=u.telegram_id AND EXISTS(SELECT 1 FROM ex24_offers o WHERE o.owner_id=ref.telegram_id AND o.deleted_at IS NULL) AND EXISTS(SELECT 1 FROM ex24_orders ord WHERE ord.status='completed' AND (ord.buyer_id=ref.telegram_id OR ord.seller_id=ref.telegram_id) AND ord.amount*ord.price>0)) ar ON true
        LEFT JOIN LATERAL (SELECT AVG(score) AS rating_average,COUNT(*) AS rating_count FROM ex24_order_ratings WHERE rated_user_id=u.telegram_id AND deleted_at IS NULL) rt ON true
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(amount*price),0) AS monthly_turnover_rub FROM ex24_orders WHERE status='completed' AND (buyer_id=u.telegram_id OR seller_id=u.telegram_id) AND COALESCE(completed_at,updated_at,created_at)>=date_trunc('month',now())) mt ON true
         ORDER BY u.created_at DESC LIMIT 200`)
      for(const u of result.rows){u.community_badge=!!u.community_badge_override||Number(u.active_referrals||0)>=25;u.elite_badge=!!u.elite_badge_override||Number(u.monthly_turnover_rub||0)>=5000000}
       return send(res,200,{ok:true,users:result.rows})
    }
    if (req.method === 'GET' && req.url === '/api/admin/orders') {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'ADMIN_REQUIRED'})
      const result = await pool.query(`SELECT o.*, b.first_name AS buyer_name, s.first_name AS seller_name FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id ORDER BY o.created_at DESC LIMIT 200`)
      return send(res,200,{ok:true,orders:result.rows})
    }
    const adminUidMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/admin-uid$/)
    if (req.method === 'POST' && adminUidMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req)
      if (typeof b.assigned !== 'boolean') return send(res,400,{ok:false,code:'INVALID_ADMIN_UID_ACTION'})
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SELECT pg_advisory_xact_lock(824202612)')
        const target = await client.query('SELECT telegram_id,uid FROM ex24_users WHERE telegram_id=$1 FOR UPDATE',[adminUidMatch[1]])
        if (!target.rowCount) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'USER_NOT_FOUND'}) }
        if (target.rows[0].telegram_id === OWNER_ID) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'OWNER_UID_LOCKED'}) }
        let nextUid = Number(target.rows[0].uid)
        if (b.assigned) {
          const slot = await client.query('SELECT slot AS uid FROM generate_series(2,10) AS slots(slot) WHERE NOT EXISTS (SELECT 1 FROM ex24_users WHERE uid=slot) ORDER BY slot LIMIT 1')
          if (!slot.rowCount) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ADMIN_UID_POOL_FULL'}) }
          nextUid = Number(slot.rows[0].uid)
        } else if (nextUid >= 2 && nextUid <= 10) {
          const generated = await client.query('SELECT ex24_generate_uid() AS uid')
          nextUid = Number(generated.rows[0].uid)
        }
        await client.query('UPDATE ex24_users SET uid=$1,updated_at=now() WHERE telegram_id=$2',[nextUid,adminUidMatch[1]])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'admin_uid_changed',adminUidMatch[1],JSON.stringify({assigned:b.assigned,uid:nextUid,previous_uid:Number(target.rows[0].uid)})])
        await client.query('COMMIT')
        return send(res,200,{ok:true,uid:nextUid,assigned:nextUid>=2&&nextUid<=10})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const appealResolveMatch = req.url.match(/^\/api\/admin\/orders\/(\d+)\/resolve$/)
    if (req.method === 'POST' && appealResolveMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req), winner = String(b.winner||''), reason = String(b.reason||'').trim()
      if (!['buyer','seller'].includes(winner)) return send(res,400,{ok:false,code:'INVALID_APPEAL_WINNER'})
      if (reason.length < 10 || reason.length > 1000) return send(res,400,{ok:false,code:'INVALID_APPEAL_REASON',message:'Укажите причину решения (от 10 до 1000 символов).'})
      const client = await pool.connect()
      let recipients = []
      try {
        await client.query('BEGIN')
        const found = await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[appealResolveMatch[1]])
        if (!found.rowCount) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'}) }
        const order = found.rows[0]
        if((order.escrow_provider==='legacy_test'&&!WALLET_MODE.legacyWalletEnabled)||(order.escrow_provider==='ledger_v1'&&!LEDGER_MODE)){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ESCROW_WALLET_MODE_DISABLED'});}
        if (order.status !== 'disputed') { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ORDER_NOT_ON_APPEAL'}) }
        const postCompletionAppeal=order.appeal_previous_status==='completed'
        if (!postCompletionAppeal && (order.escrow_status !== 'held' || !escrowCoversOrder(order) || !escrowAmountPositive(order))) {
          await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'})
        }
        const amount = order.escrow_provider === 'ledger_v1' ? String(order.escrow_amount) : Number(order.escrow_amount)
        let fee = 0, finalStatus = postCompletionAppeal?'completed':'cancelled', message = ''
        if(postCompletionAppeal) {
          message='Апелляция по уже завершённой сделке рассмотрена главным администратором в пользу '+(winner==='buyer'?'покупателя':'продавца')+'. Средства были распределены при завершении сделки и автоматически не перемещались повторно; решение и материалы сохранены в истории ордера.\nПричина решения: '+reason
        } else if (winner === 'buyer') {
          if(order.escrow_provider==='ledger_v1') {
            fee=await settleLedgerP2POrder(client,order);
          } else {
            const feeRate = order.buyer_id===OWNER_ID||order.seller_id===OWNER_ID ? 0 : Number(order.fee_rate || 0.002)
            fee = Number((Number(order.amount)*feeRate).toFixed(6))
            const buyerCredit = Number((amount-fee).toFixed(6))
            if (buyerCredit < 0) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'INVALID_APPEAL_AMOUNT'}) }
            await client.query("INSERT INTO ex24_users (telegram_id,first_name,role) VALUES ($1,'Владелец ZENVEX','superadmin') ON CONFLICT (telegram_id) DO UPDATE SET role='superadmin'",[OWNER_ID])
            await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1),($2) ON CONFLICT(telegram_id) DO NOTHING',[order.buyer_id,OWNER_ID])
            const feeRecord = await client.query('INSERT INTO ex24_p2p_fees(order_id,amount) VALUES($1,$2) ON CONFLICT(order_id) DO NOTHING RETURNING id',[order.id,fee])
            if (!feeRecord.rowCount) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ORDER_FEE_ALREADY_POSTED'}) }
            await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.buyer_id,buyerCredit])
            if (fee>0) { await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[OWNER_ID,fee]); await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_fee',$2,$3)",[OWNER_ID,fee,'Комиссия биржи за ордер №'+order.id]) }
  
          }
          finalStatus = 'completed'
          message = 'Апелляция рассмотрена главным администратором в пользу покупателя. Зарезервированные USDT перечислены покупателю за вычетом комиссии биржи.\nПричина решения: '+reason
        } else {
          if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
          else {
            await client.query('INSERT INTO ex24_wallet_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[order.seller_id])
            await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,amount])
          }
          await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
          message = 'Апелляция рассмотрена главным администратором в пользу продавца. Зарезервированные USDT возвращены в доступный остаток объявления. Его текущий статус сохранён.\nПричина решения: '+reason
        }
        await client.query("UPDATE ex24_orders SET status=$2,escrow_status=CASE WHEN $5 THEN escrow_status ELSE $3 END,fee_amount=CASE WHEN $5 THEN fee_amount ELSE $4 END,appeal_previous_status=NULL,appeal_opened_by=NULL,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1",[order.id,finalStatus,winner==='buyer'?'released':'refunded',fee,postCompletionAppeal])
        await client.query('INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)',[order.id,user.id,message])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'appeal_resolved',String(order.id),JSON.stringify({winner,reason,amount,fee,status:finalStatus,buyer_id:order.buyer_id,seller_id:order.seller_id})])
        await client.query('COMMIT')
        recipients = postCompletionAppeal ? [
          {id:order.buyer_id,text:'Апелляция по завершённому ордеру №'+order.id+' рассмотрена в пользу '+(winner==='buyer'?'покупателя':'продавца')+'. Статус сделки сохранён, повторного движения средств не было.'},
          {id:order.seller_id,text:'Апелляция по завершённому ордеру №'+order.id+' рассмотрена в пользу '+(winner==='buyer'?'покупателя':'продавца')+'. Статус сделки сохранён, повторного движения средств не было.'}
        ] : [
          {id:order.buyer_id,text:winner==='buyer'?'✅ Апелляция по ордеру №'+order.id+' решена в вашу пользу. Средства зачислены на ваш баланс.':'Апелляция по ордеру №'+order.id+' решена в пользу продавца. Зарезервированные средства возвращены продавцу.'},
          {id:order.seller_id,text:winner==='seller'?'✅ Апелляция по ордеру №'+order.id+' решена в вашу пользу. Зарезервированные USDT возвращены на ваш баланс.':'Апелляция по ордеру №'+order.id+' решена в пользу покупателя. Средства перечислены покупателю.'}
        ]
        for (const recipient of recipients) {
          try { await telegram('sendMessage',{chat_id:recipient.id,text:recipient.text+'\n\nОткрой чат ордера для подробностей.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}}) }
          catch(error) { console.warn('APPEAL_RESOLUTION_NOTIFY_FAILED',recipient.id,error.message) }
        }
        return send(res,200,{ok:true,order_id:order.id,winner,status:finalStatus,fee})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const appealResumeMatch = req.url.match(/^\/api\/admin\/orders\/(\d+)\/resume$/)
    if (req.method === 'POST' && appealResumeMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const resumeBody=await readBody(req), resumeReason=String(resumeBody.reason||'').trim()
      if(resumeReason.length<10||resumeReason.length>1000)return send(res,400,{ok:false,code:'INVALID_APPEAL_REASON',message:'Укажите причину решения (от 10 до 1000 символов).'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[appealResumeMatch[1]])
        if(!found.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})}
        const order=found.rows[0]
        if(order.status!=='disputed'){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ORDER_NOT_ON_APPEAL'})}
        const postCompletionAppeal=order.appeal_previous_status==='completed'
        if(!postCompletionAppeal&&(order.escrow_status!=='held'||!escrowCoversOrder(order)||!escrowAmountPositive(order))){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'})}
        const restoredStatus=postCompletionAppeal?'completed':(['created','accepted','paid'].includes(order.appeal_previous_status)?order.appeal_previous_status:'accepted')
        const updated=await client.query("UPDATE ex24_orders SET status=$2,appeal_previous_status=NULL,appeal_opened_by=NULL,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,restoredStatus])
        const resumeMessage=(postCompletionAppeal?'Главный администратор закрыл рассмотрение апелляции по завершённой сделке. Статус завершения и распределение средств сохранены.':'Главный администратор вернул ордер в работу после рассмотрения апелляции. Резерв USDT остаётся замороженным.')+'\nПричина решения: '+resumeReason
        await client.query('INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)',[order.id,user.id,resumeMessage])
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'appeal_resumed',String(order.id),JSON.stringify({reason:resumeReason,escrow_status:order.escrow_status,escrow_amount:order.escrow_amount,restored_status:restoredStatus})])
        await client.query('COMMIT')
        for(const recipientId of [order.buyer_id,order.seller_id]){try{await telegram('sendMessage',{chat_id:recipientId,text:'↩️ Ордер №'+order.id+' возвращён главным администратором в работу. Открой чат сделки для продолжения.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}})}catch(error){console.warn('APPEAL_RESUME_NOTIFY_FAILED',recipientId,error.message)}}
        return send(res,200,{ok:true,order:updated.rows[0]})
      }catch(error){await client.query('ROLLBACK');throw error}
      finally{client.release()}
    }
    const achievementBadgeMatch=req.url.match(/^\/api\/admin\/users\/(\d+)\/badges$/)
    if(req.method==='POST'&&achievementBadgeMatch){
      if(user.id!==OWNER_ID)return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b=await readBody(req)
      if(!['community','elite'].includes(b.badge)||typeof b.enabled!=='boolean')return send(res,400,{ok:false,code:'INVALID_BADGE'})
      const column=b.badge==='community'?'community_badge_override':'elite_badge_override'
      const changed=await pool.query(`UPDATE ex24_users SET ${column}=$1,updated_at=now() WHERE telegram_id=$2 RETURNING telegram_id`,[b.enabled,achievementBadgeMatch[1]])
      if(!changed.rowCount)return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'achievement_badge_override_changed',achievementBadgeMatch[1],JSON.stringify({badge:b.badge,enabled:b.enabled})])
      return send(res,200,{ok:true,badge:b.badge,enabled:b.enabled})
    }
    const verifiedMakerMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/verified-maker$/)
    if (req.method === 'POST' && verifiedMakerMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req)
      if (typeof b.verified_maker !== 'boolean') return send(res,400,{ok:false,code:'INVALID_VERIFIED_MAKER'})
      if (verifiedMakerMatch[1] === OWNER_ID && b.verified_maker !== true) return send(res,409,{ok:false,code:'OWNER_VERIFIED_MAKER_LOCKED'})
      const changed = await pool.query('UPDATE ex24_users SET verified_maker_override=$1,updated_at=now() WHERE telegram_id=$2 RETURNING telegram_id',[b.verified_maker,verifiedMakerMatch[1]])
      if (!changed.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'verified_maker_changed',verifiedMakerMatch[1],JSON.stringify({verified_maker:b.verified_maker})])
      return send(res,200,{ok:true,verified_maker:b.verified_maker})
    }
    const levelMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/level$/)
    if (req.method === 'POST' && levelMatch) {
      if (user.id !== OWNER_ID) return send(res,403,{ok:false,code:'SUPERADMIN_REQUIRED'})
      const b = await readBody(req)
      if (!['Новичок','Опытный','Эксперт','VIP',null].includes(b.level)) return send(res,400,{ok:false,code:'INVALID_LEVEL'})
      await pool.query('UPDATE ex24_users SET level_override=$1,updated_at=now() WHERE telegram_id=$2',[b.level,levelMatch[1]])
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'level_changed',levelMatch[1],JSON.stringify({level:b.level})])
      return send(res,200,{ok:true})
    }
    if (req.method === 'GET' && req.url.startsWith('/api/offers')) {
      const url = new URL(req.url, 'http://localhost')
      const mine = url.searchParams.get('mine') === '1'
      if (mine && !user.id) return send(res,403,{ok:false,code:'AUTH_REQUIRED'})
      const ownerSelect = `SELECT o.*, u.uid AS owner_uid, u.first_name AS owner_name, u.username AS owner_username, u.role AS owner_role, u.verified_maker_override, u.community_badge_override AS owner_community_badge_override, u.elite_badge_override AS owner_elite_badge_override, u.avatar_image AS owner_avatar_image,
          CASE WHEN o.side='sell' THEN LEAST(o.available_amount, COALESCE(${LEDGER_MODE ? "(SELECT available FROM ex24_ledger_accounts WHERE telegram_id=u.telegram_id)" : "(SELECT test_balance FROM ex24_wallet_accounts WHERE telegram_id=u.telegram_id)"},0)) ELSE o.available_amount END::text AS balance_available_amount,
          (SELECT COUNT(*) FROM ex24_orders eo WHERE eo.buyer_id=u.telegram_id OR eo.seller_id=u.telegram_id)::int AS owner_total_orders,
          (SELECT COUNT(*) FROM ex24_orders ec WHERE ec.status='completed' AND (ec.buyer_id=u.telegram_id OR ec.seller_id=u.telegram_id))::int AS owner_completed_orders,
          COALESCE((SELECT ROUND(AVG(er.score)::numeric,1) FROM ex24_order_ratings er WHERE er.rated_user_id=u.telegram_id AND er.deleted_at IS NULL),0) AS owner_rating,
          (SELECT COUNT(*) FROM ex24_users ref
            WHERE ref.referred_by=u.telegram_id
              AND EXISTS(SELECT 1 FROM ex24_offers ro WHERE ro.owner_id=ref.telegram_id AND ro.deleted_at IS NULL)
              AND EXISTS(SELECT 1 FROM ex24_orders rr WHERE rr.status='completed' AND (rr.buyer_id=ref.telegram_id OR rr.seller_id=ref.telegram_id) AND rr.amount*rr.price>0)
          )::int AS active_referrals,
          COALESCE((SELECT SUM(em.amount*em.price) FROM ex24_orders em WHERE em.status='completed' AND (em.buyer_id=u.telegram_id OR em.seller_id=u.telegram_id) AND COALESCE(em.completed_at,em.updated_at,em.created_at)>=date_trunc('month',now())),0)::numeric(24,2) AS monthly_turnover_rub
        FROM ex24_offers o JOIN ex24_users u ON u.telegram_id=o.owner_id`
      const result = mine
        ? await pool.query(ownerSelect+` WHERE o.owner_id=$1 AND o.deleted_at IS NULL ORDER BY o.created_at DESC LIMIT 100`,[user.id])
        : await pool.query(ownerSelect+` WHERE o.status='active' AND o.deleted_at IS NULL AND o.owner_id<>$1 ORDER BY o.created_at DESC LIMIT 100`,[user.id])
      for (const offer of result.rows) { offer.verified_maker = false; offer.community_badge = !!offer.owner_community_badge_override || Number(offer.active_referrals||0) >= 25; offer.elite_badge = !!offer.owner_elite_badge_override || Number(offer.monthly_turnover_rub||0) >= 5000000; offer.owner_completion_rate = Number(offer.owner_total_orders||0) ? Math.round(Number(offer.owner_completed_orders||0)*100/Number(offer.owner_total_orders)) : 0 }
      return send(res, 200, { ok: true, offers: result.rows })
    }
    const offerUpdateMatch = req.url.match(/^\/api\/offers\/(\d+)$/)
    if (req.method === 'PUT' && offerUpdateMatch) {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req)
      const side = b.side === 'buy' ? 'buy' : b.side === 'sell' ? 'sell' : null
      const price = safeNumber(b.price), min = safeNumber(b.min_amount), max = safeNumber(b.max_amount), available = safeNumber(b.available_amount)
      if (!side || price <= 0 || min <= 0 || max < min || available < max || available > 100000000) return send(res,400,{ok:false,code:'INVALID_OFFER_DATA',message:'Максимальный лимит сделки не может превышать общий объём объявления.'})
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const current = await client.query("SELECT id,side,status FROM ex24_offers WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL FOR UPDATE",[offerUpdateMatch[1],user.id])
        if (!current.rowCount) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'OFFER_NOT_FOUND_OR_NOT_EDITABLE'}) }
        const openOrders = await client.query("SELECT COUNT(*)::int AS count FROM ex24_orders WHERE offer_id=$1 AND status IN ('created','accepted','paid','disputed')",[offerUpdateMatch[1]])
        if (Number(openOrders.rows[0]?.count||0)>0) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'OFFER_HAS_ACTIVE_ORDERS',message:'Нельзя менять параметры объявления, пока по нему есть незавершённые ордера. Дождитесь завершения или отмены всех сделок.'}) }
        if (['active','paused'].includes(current.rows[0].status) && current.rows[0].side !== side) {
          const sideCount=await client.query("SELECT COUNT(*)::int AS count FROM ex24_offers WHERE owner_id=$1 AND side=$2 AND status IN ('active','paused') AND deleted_at IS NULL AND id<>$3",[user.id,side,offerUpdateMatch[1]])
          if(Number(sideCount.rows[0]?.count||0)>=2){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'OFFER_SIDE_LIMIT_REACHED',side,limit:2,message:'Можно иметь не более двух активных или приостановленных объявлений на каждую сторону.'})}
        }
        if (side === 'sell') await assertSellOfferCapacity(client,user.id,available,offerUpdateMatch[1])
        const methods = Array.isArray(b.payment_methods) ? b.payment_methods.filter(x => typeof x === 'string').slice(0,8) : []
        const updated = await client.query(
          "UPDATE ex24_offers SET side=$1,price=$2,min_amount=$3,max_amount=$4,available_amount=$5,payment_methods=$6,terms=$7,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$8 AND owner_id=$9 AND deleted_at IS NULL RETURNING *",
          [side,price,min,max,available,methods,String(b.terms||'').slice(0,1000),offerUpdateMatch[1],user.id]
        )
        await client.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'offer_updated',offerUpdateMatch[1],JSON.stringify({side,price,min,max,available})])
        await client.query('COMMIT')
        return send(res,200,{ok:true,offer:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.message === 'INSUFFICIENT_OFFER_BALANCE') return send(res,409,{ok:false,code:error.message,message:'Недостаточно USDT для такого объёма. Баланс: '+Number(error.availableBalance||0).toLocaleString('ru-RU')+' USDT; уже размещено в активных объявлениях: '+Number(error.alreadyAdvertised||0).toLocaleString('ru-RU')+' USDT; сейчас можно указать максимум '+Number(error.maxOffer||0).toLocaleString('ru-RU')+' USDT.',available_balance:error.availableBalance,already_advertised:error.alreadyAdvertised,max_offer:error.maxOffer})
        throw error
      } finally { client.release() }
    }
    const offerDeleteMatch = req.url.match(/^\/api\/offers\/(\d+)$/)
    if (req.method === 'DELETE' && offerDeleteMatch) {
      const removed = await pool.query("UPDATE ex24_offers SET status='closed',auto_closed_by_reserve=FALSE,deleted_at=now() WHERE id=$1 AND owner_id=$2 AND deleted_at IS NULL RETURNING id",[offerDeleteMatch[1],user.id])
      if (!removed.rows.length) return send(res,404,{ok:false,code:'OFFER_NOT_FOUND_OR_NOT_OWNED'})
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'offer_deleted',offerDeleteMatch[1],JSON.stringify({soft_delete:true})])
      return send(res,200,{ok:true,deleted:true})
    }
    const offerStatusMatch = req.url.match(/^\/api\/offers\/(\d+)\/status$/)
    if (req.method === 'POST' && offerStatusMatch) {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req)
      if (!['active','paused','closed'].includes(b.status)) return send(res,400,{ok:false,code:'INVALID_STATUS'})
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const found = await client.query('SELECT id,side,available_amount,min_amount,deleted_at FROM ex24_offers WHERE id=$1 AND owner_id=$2 FOR UPDATE',[offerStatusMatch[1],user.id])
        if (!found.rowCount || found.rows[0].deleted_at) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'OFFER_NOT_FOUND_OR_NOT_OWNED'}) }
        if (b.status === 'active' && (Number(found.rows[0].available_amount)<=0 || Number(found.rows[0].available_amount)<Number(found.rows[0].min_amount))) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'OFFER_BALANCE_BELOW_MINIMUM',message:'Нельзя активировать объявление: доступный объём меньше минимальной суммы сделки.'}) }
        if (b.status === 'active' && found.rows[0].side === 'sell') await assertSellOfferCapacity(client,user.id,String(found.rows[0].available_amount),offerStatusMatch[1])
        const updated = await client.query('UPDATE ex24_offers SET status=$1,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2 AND owner_id=$3 RETURNING *',[b.status,offerStatusMatch[1],user.id])
        await client.query('COMMIT')
        return send(res,200,{ok:true,offer:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.message === 'INSUFFICIENT_OFFER_BALANCE') return send(res,409,{ok:false,code:error.message,message:'Нельзя активировать объявление: доступного баланса USDT недостаточно с учётом других активных объявлений.',available_balance:error.availableBalance,already_advertised:error.alreadyAdvertised,max_offer:error.maxOffer})
        throw error
      } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/offers') {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req)
      const side = b.side === 'buy' ? 'buy' : b.side === 'sell' ? 'sell' : null
      if (!side) return send(res, 400, { ok: false, code: 'INVALID_SIDE' })
      const price = safeNumber(b.price), min = safeNumber(b.min_amount), max = safeNumber(b.max_amount), available = safeNumber(b.available_amount)
      if (price <= 0 || min <= 0 || max < min || available < max || available > 100000000) return send(res, 400, { ok: false, code: 'INVALID_LIMITS', message: 'Максимальный лимит сделки не может превышать общий объём объявления.' })
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        // Per-user transaction lock prevents concurrent requests bypassing the 2+2 offer cap.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(user.id)])
        const sideCount=await client.query("SELECT COUNT(*)::int AS count FROM ex24_offers WHERE owner_id=$1 AND side=$2 AND status IN ('active','paused') AND deleted_at IS NULL",[user.id,side])
        if(Number(sideCount.rows[0]?.count||0)>=2){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'OFFER_SIDE_LIMIT_REACHED',side,limit:2,message:side==='buy'?'Можно иметь не более двух активных или приостановленных объявлений на покупку.':'Можно иметь не более двух активных или приостановленных объявлений на продажу.'})}
        if (side === 'sell') await assertSellOfferCapacity(client,user.id,available)
        const methods = Array.isArray(b.payment_methods) ? b.payment_methods.filter(x => typeof x === 'string').slice(0,8) : []
        const result = await client.query(
          `INSERT INTO ex24_offers (owner_id,side,price,min_amount,max_amount,available_amount,payment_methods,terms)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [user.id,side,price,min,max,available,methods,String(b.terms || '').slice(0,1000)]
        )
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'offer_created','Объявление опубликовано',$2,$3)",[user.id,'Ваше P2P-объявление №'+result.rows[0].id+' опубликовано.',String(result.rows[0].id)])
        await client.query('COMMIT')
        return send(res, 201, { ok: true, offer: result.rows[0] })
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.message === 'INSUFFICIENT_OFFER_BALANCE') return send(res,409,{ok:false,code:error.message,message:'Объём объявления превышает доступный баланс USDT с учётом других активных объявлений.',available_balance:error.availableBalance,already_advertised:error.alreadyAdvertised,max_offer:error.maxOffer})
        throw error
      } finally { client.release() }
    }
    if (req.method === 'POST' && req.url === '/api/orders') {
      if(!WALLET_MODE.operationsEnabled) return send(res,503,{ok:false,code:'WALLET_LEDGER_REQUIRED'});
      const b = await readBody(req), offerId = Number(b.offer_id), amount = safeNumber(b.amount)
      if (!Number.isSafeInteger(offerId) || amount <= 0) return send(res, 400, { ok: false, code: 'INVALID_ORDER' })
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await client.query("SELECT * FROM ex24_offers WHERE id=$1 AND status='active' AND deleted_at IS NULL FOR UPDATE", [offerId])
        if (!result.rows.length) { await client.query('ROLLBACK'); return send(res, 404, { ok: false, code: 'OFFER_NOT_FOUND' }) }
        const offer = result.rows[0]
        if (offer.owner_id === user.id) { await client.query('ROLLBACK'); return send(res, 400, { ok: false, code: 'OWN_OFFER' }) }
        if (amount < Number(offer.min_amount) || amount > Number(offer.max_amount) || amount > Number(offer.available_amount)) { await client.query('ROLLBACK'); return send(res, 400, { ok: false, code: 'AMOUNT_OUT_OF_RANGE' }) }
        const buyer = offer.side === 'sell' ? user.id : offer.owner_id
        const seller = offer.side === 'sell' ? offer.owner_id : user.id
        // Prevent the same buyer from opening parallel active orders with this seller.
        // The advisory transaction lock makes the check safe under concurrent requests.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[buyer,seller])
        const existingPairOrder=await client.query("SELECT id FROM ex24_orders WHERE buyer_id=$1 AND seller_id=$2 AND status IN ('created','accepted','paid','disputed') LIMIT 1",[buyer,seller])
        if(existingPairOrder.rowCount){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ACTIVE_ORDER_WITH_SELLER',message:'У вас уже есть открытый ордер с этим продавцом. Завершите или отмените его, прежде чем создавать новый.'})}
        const useLedgerEscrow=LEDGER_MODE;
        let created;
        if(useLedgerEscrow) {
          created=await client.query("INSERT INTO ex24_orders (offer_id,buyer_id,seller_id,amount,price,status,expires_at,fee_rate,escrow_amount,escrow_status,escrow_provider) VALUES ($1,$2,$3,$4,$5,'accepted',now()+interval '45 minutes',CASE WHEN $2=$6 OR $3=$6 THEN 0 ELSE 0.002 END,$4,'held','ledger_v1') RETURNING *",[offerId,buyer,seller,amount,offer.price,OWNER_ID]);
          await client.query('INSERT INTO ex24_ledger_accounts(telegram_id) VALUES($1) ON CONFLICT(telegram_id) DO NOTHING',[seller]);
          const amountText=amount.toFixed(6);
          await postLedgerEntry(client,{telegramId:seller,reference:'p2p:'+created.rows[0].id+':reserve',kind:'p2p_reserve',availableDelta:'-'+amountText,heldDelta:amountText,metadata:{order_id:String(created.rows[0].id),offer_id:String(offerId)}});
        } else {
          await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[seller]);
          const reserved=await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance-$2,updated_at=now() WHERE telegram_id=$1 AND test_balance >= $2 RETURNING test_balance::text',[seller,amount]);
          if(!reserved.rowCount){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'INSUFFICIENT_SELLER_BALANCE',message:'У продавца недостаточно USDT на тестовом балансе для резерва ордера.'})}
          created=await client.query("INSERT INTO ex24_orders (offer_id,buyer_id,seller_id,amount,price,status,expires_at,fee_rate,escrow_amount,escrow_status,escrow_provider) VALUES ($1,$2,$3,$4,$5,'accepted',now()+interval '45 minutes',CASE WHEN $2=$6 OR $3=$6 THEN 0 ELSE 0.002 END,$4,'held','legacy_test') RETURNING *",[offerId,buyer,seller,amount,offer.price,OWNER_ID]);
        }
        await client.query("UPDATE ex24_offers SET available_amount=available_amount-$1, status=CASE WHEN available_amount-$1=0 THEN 'closed' ELSE status END, auto_closed_by_reserve=CASE WHEN available_amount-$1=0 THEN TRUE ELSE auto_closed_by_reserve END WHERE id=$2", [amount,offerId])
        await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[created.rows[0].id,user.id,useLedgerEscrow?'Ордер автоматически открыт. USDT зарезервированы в защищённом внутреннем реестре до завершения или отмены сделки.':'Ордер автоматически открыт. USDT списаны с доступного тестового баланса и зарезервированы до завершения или отмены ордера.'])
        const sellerWallet = seller===user.id ? (useLedgerEscrow ? await client.query('SELECT available::text AS available_balance,held::text AS in_orders FROM ex24_ledger_accounts WHERE telegram_id=$1',[seller]) : await client.query(`SELECT w.test_balance::text AS available_balance,COALESCE((SELECT SUM(escrow_amount) FROM ex24_orders WHERE seller_id=$1 AND escrow_status='held' AND escrow_provider='legacy_test'),0)::text AS in_orders FROM ex24_wallet_accounts w WHERE w.telegram_id=$1`,[seller])) : null
        const orderId=created.rows[0].id
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_new','Новый ордер по объявлению',$2,$3),($4,'order_created','Ордер создан',$5,$3)",[seller,'По вашему объявлению открыт ордер №'+orderId+'.',String(orderId),buyer,'Ваш ордер №'+orderId+' открыт.'])
        await client.query('COMMIT')
        const noticeMarkup={inline_keyboard:[[{text:'Перейти к ордеру',web_app:{url:APP_URL+'?order_id='+orderId}}]]}
        for (const recipient of [{id:seller,text:'🟦 ZENVEX · НОВЫЙ ОРДЕР\n\nПо вашему объявлению создан ордер №'+orderId+'. USDT зарезервированы на время сделки.'},{id:buyer,text:'🟦 ZENVEX · ОРДЕР СОЗДАН\n\nВаш ордер №'+orderId+' открыт. Перейдите в чат сделки для продолжения.'}]) {
          try { await telegram('sendMessage',{chat_id:recipient.id,text:recipient.text,reply_markup:noticeMarkup}) }
          catch(error) { console.warn('NEW_ORDER_NOTIFY_FAILED',recipient.id,error.message) }
        }
        return send(res, 201, { ok: true, order: created.rows[0], wallet: sellerWallet?.rows?.[0] ? {available_balance:sellerWallet.rows[0].available_balance,in_orders:sellerWallet.rows[0].in_orders,total_balance:(Number(sellerWallet.rows[0].available_balance)+Number(sellerWallet.rows[0].in_orders)).toFixed(6)} : null, notice: useLedgerEscrow ? 'USDT зарезервированы во внутреннем реестре. Внешние переводы USDT пока не подключены.' : 'Тестовые USDT списаны с доступного баланса продавца и зарезервированы в ордере. RUB переводятся напрямую между участниками; реальные USDT-переводы не подключены.' })
      } catch (error) { await client.query('ROLLBACK'); if(error.message==='LEDGER_INSUFFICIENT_OR_INVALID_BALANCE') return send(res,409,{ok:false,code:'INSUFFICIENT_SELLER_LEDGER_BALANCE',message:'У продавца недостаточно доступных USDT для резерва ордера.'}); throw error } finally { client.release() }
    }
    const orderEvidenceMatch = req.url.match(/^\/api\/orders\/(\d+)\/evidence$/)
    if (orderEvidenceMatch && ['GET','POST'].includes(req.method)) {
      const found = await pool.query('SELECT id,buyer_id,seller_id,status FROM ex24_orders WHERE id=$1',[orderEvidenceMatch[1]])
      if (!found.rowCount) return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})
      const order=found.rows[0]
      const isOrderParticipant=[order.buyer_id,order.seller_id].includes(user.id)
      if(!isOrderParticipant && user.id!==OWNER_ID) return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'})
      if(req.method==='POST' && !isOrderParticipant) return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT',message:'Добавлять доказательства могут только участники ордера.'})
      if(req.method==='GET'){
        const items=await pool.query('SELECT e.id,e.sender_id,u.username AS sender_username,e.description,e.evidence_url,e.created_at FROM ex24_order_evidence e JOIN ex24_users u ON u.telegram_id=e.sender_id WHERE e.order_id=$1 ORDER BY e.id ASC LIMIT 100',[order.id])
        return send(res,200,{ok:true,evidence:items.rows})
      }
      if(order.status!=='disputed') return send(res,409,{ok:false,code:'APPEAL_REQUIRED',message:'Доказательства можно добавлять только во время открытой апелляции.'})
      const b=await readBody(req),description=String(b.description||'').trim(),evidenceUrl=String(b.url||'').trim()
      if(description.length<3||description.length>1500) return send(res,400,{ok:false,code:'INVALID_EVIDENCE_DESCRIPTION'})
      if(evidenceUrl && (!/^https:\/\//i.test(evidenceUrl)||evidenceUrl.length>1500)) return send(res,400,{ok:false,code:'INVALID_EVIDENCE_URL'})
      const [count,recent]=await Promise.all([
        pool.query('SELECT COUNT(*)::int AS count FROM ex24_order_evidence WHERE order_id=$1',[order.id]),
        pool.query("SELECT COUNT(*)::int AS count FROM ex24_order_evidence WHERE sender_id=$1 AND created_at>=now()-interval '10 minutes'",[user.id])
      ])
      if(count.rows[0].count>=20) return send(res,429,{ok:false,code:'EVIDENCE_LIMIT_REACHED',message:'Для одного ордера можно добавить не более 20 доказательств.'})
      if(recent.rows[0].count>=10) return send(res,429,{ok:false,code:'EVIDENCE_RATE_LIMIT',message:'Слишком много вложений. Попробуйте позже.'})
      const saved=await pool.query('INSERT INTO ex24_order_evidence(order_id,sender_id,description,evidence_url) VALUES($1,$2,$3,$4) RETURNING id,sender_id,description,evidence_url,created_at',[order.id,user.id,description,evidenceUrl||null])
      await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'appeal_evidence_added',String(order.id),JSON.stringify({evidence_id:saved.rows[0].id,has_url:!!evidenceUrl})])
      return send(res,201,{ok:true,evidence:{...saved.rows[0],sender_username:user.username||null}})
    }
    const orderMessagesMatch = req.url.match(/^\/api\/orders\/(\d+)\/messages$/)
    if (orderMessagesMatch && ['GET','POST'].includes(req.method)) {
      const orderResult = await pool.query('SELECT id,buyer_id,seller_id FROM ex24_orders WHERE id=$1',[orderMessagesMatch[1]])
      if (!orderResult.rows.length) return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})
      const order = orderResult.rows[0]
      if (![order.buyer_id,order.seller_id].includes(user.id)) return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'})
      if (req.method === 'GET') {
        const messages = await pool.query(`SELECT m.id,m.sender_id,u.username AS sender_username,m.message,m.created_at
          FROM ex24_order_messages m JOIN ex24_users u ON u.telegram_id=m.sender_id
          WHERE m.order_id=$1 ORDER BY m.id ASC LIMIT 300`,[order.id])
        return send(res,200,{ok:true,messages:messages.rows})
      }
      const b = await readBody(req), message = String(b.message || '').trim()
      if (!message || message.length > 2000) return send(res,400,{ok:false,code:'INVALID_MESSAGE'})
      const recentMessages=await pool.query("SELECT COUNT(*)::int AS count FROM ex24_order_messages WHERE sender_id=$1 AND created_at>=now()-interval '1 minute'",[user.id])
      if(recentMessages.rows[0].count>=20) { await pool.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'chat_rate_limited',String(order.id),JSON.stringify({window_seconds:60,limit:20})]); return send(res,429,{ok:false,code:'MESSAGE_RATE_LIMIT',message:'Слишком много сообщений. Подождите минуту и попробуйте снова.'}) }
      const saved = await pool.query('INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3) RETURNING id,sender_id,message,created_at',[order.id,user.id,message])
      return send(res,201,{ok:true,message:{...saved.rows[0],sender_username:user.username||null}})
    }
    const orderActionMatch = req.url.match(/^\/api\/orders\/(\d+)\/action$/)
    if (req.method === 'POST' && orderActionMatch) {
      const b = await readBody(req), action = String(b.action || '')
      const client = await pool.connect()
      let notify = null
      let botEvent = null
      try {
        await client.query('BEGIN')
        const found = await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[orderActionMatch[1]])
        if (!found.rows.length) { await client.query('ROLLBACK'); return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'}) }
        const order = found.rows[0]
        if (![order.buyer_id,order.seller_id].includes(user.id)) { await client.query('ROLLBACK'); return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'}) }
        if((order.escrow_provider==='legacy_test'&&!WALLET_MODE.legacyWalletEnabled)||(order.escrow_provider==='ledger_v1'&&!LEDGER_MODE)){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ESCROW_WALLET_MODE_DISABLED'});}
        const otherId = user.id===order.buyer_id ? order.seller_id : order.buyer_id
        let updated
        if (action === 'accept' && user.id === order.seller_id && order.status === 'created') {
          updated = await client.query("UPDATE ex24_orders SET status='accepted',updated_at=now() WHERE id=$1 RETURNING *",[order.id])
        } else if (action === 'mark_paid' && user.id === order.buyer_id && order.status === 'accepted' && !order.cancel_requested_at) {
          updated = await client.query("UPDATE ex24_orders SET status='paid',updated_at=now() WHERE id=$1 RETURNING *",[order.id])
        } else if (action === 'complete' && user.id === order.seller_id && order.status === 'paid' && !order.cancel_requested_at) {
          if (order.escrow_status !== 'held' || !escrowCoversOrder(order)) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'}) }
          let fee
          if(order.escrow_provider==='ledger_v1') {
            fee=await settleLedgerP2POrder(client,order);
          } else {
            const feeRate = order.buyer_id===OWNER_ID||order.seller_id===OWNER_ID ? 0 : Number(order.fee_rate || 0.002)
            fee = Number((Number(order.amount)*feeRate).toFixed(6))
            const buyerCredit = Number((Number(order.amount)-fee).toFixed(6))
            // The platform fee belongs only to the configured project owner, never to all staff accounts.
            await client.query("INSERT INTO ex24_users (telegram_id,first_name,role) VALUES ($1,'Владелец ZENVEX','superadmin') ON CONFLICT (telegram_id) DO UPDATE SET role='superadmin'",[OWNER_ID])
            await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1),($2) ON CONFLICT (telegram_id) DO NOTHING',[order.buyer_id,OWNER_ID])
            const feeRecord = await client.query('INSERT INTO ex24_p2p_fees(order_id,amount) VALUES($1,$2) ON CONFLICT (order_id) DO NOTHING RETURNING id',[order.id,fee])
            if (!feeRecord.rowCount) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ORDER_FEE_ALREADY_POSTED'}) }
            await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.buyer_id,buyerCredit])
            if (fee > 0) { await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[OWNER_ID,fee]); await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_fee',$2,$3)",[OWNER_ID,fee,'Комиссия биржи за ордер №'+order.id]) }
            await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_sell',$2,$3)",[order.seller_id,order.amount,'Продажа USDT · ордер №'+order.id])
            await client.query("INSERT INTO ex24_wallet_transactions (telegram_id,kind,amount,note) VALUES ($1,'p2p_buy',$2,$3)",[order.buyer_id,buyerCredit,'Покупка USDT · ордер №'+order.id])
  
          }
          await client.query("UPDATE ex24_orders SET escrow_status='released',fee_amount=$2 WHERE id=$1",[order.id,fee])
          updated = await client.query("UPDATE ex24_orders SET status='completed',completed_at=now(),updated_at=now() WHERE id=$1 RETURNING *",[order.id])
        } else if (action === 'cancel' && user.id === order.buyer_id && ['created','accepted'].includes(order.status) && !order.cancel_requested_at) {
          if (order.escrow_status==='held' && escrowAmountPositive(order)) {
            if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
            else {
              await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[order.seller_id])
              await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,order.escrow_amount])
            }
          }
          await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
          await client.query("UPDATE ex24_orders SET escrow_status=CASE WHEN escrow_status='held' THEN 'refunded' ELSE escrow_status END WHERE id=$1",[order.id])
          updated = await client.query("UPDATE ex24_orders SET status='cancelled',cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id])
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,'Ордер отменён участником до отметки об оплате.'])
        } else if (action === 'cancel_request' && user.id === order.seller_id && ['accepted','paid'].includes(order.status) && !order.cancel_requested_at) {
          const paidOrder=order.status==='paid'
          updated = await client.query("UPDATE ex24_orders SET cancel_requested_by=$2,cancel_requested_at=now(),cancel_request_expires_at=CASE WHEN $3 THEN NULL ELSE now()+interval '24 hours' END,updated_at=now() WHERE id=$1 RETURNING *",[order.id,user.id,paidOrder])
          const who = user.username ? '@'+user.username : user.first_name
          const requestMessage=paidOrder?'Продавец '+who+' предложил отменить ордер после отметки оплаты. Покупатель должен подтвердить или отклонить предложение, либо участники могут открыть апелляцию. До решения резерв не перемещается.':'Продавец '+who+' предложил отменить ордер. Покупатель должен подтвердить или отклонить предложение в карточке сделки. До решения сделка остаётся активной.'
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,requestMessage])
          notify={to:otherId,text:paidOrder?'⚠️ ZENVEX · ПРЕДЛОЖЕНИЕ ОТМЕНЫ ПОСЛЕ ОПЛАТЫ\nПродавец предложил отменить сделку. Открой ордер и подтверди или отклони предложение. Резерв остаётся без изменений.':'⚠️ ZENVEX · Предложение отмены ордера №'+order.id+'\nПродавец предложил отменить сделку. Открой ордер в мини-приложении и подтверди или отклони предложение.'}
        } else if (action === 'cancel_approve' && [order.buyer_id,order.seller_id].includes(user.id) && user.id !== order.cancel_requested_by && ['accepted','paid'].includes(order.status) && order.cancel_requested_at) {
          if (order.escrow_status==='held' && escrowAmountPositive(order)) {
            if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
            else {
              await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[order.seller_id])
              await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,order.escrow_amount])
            }
          }
          await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
          await client.query("UPDATE ex24_orders SET escrow_status=CASE WHEN escrow_status='held' THEN 'refunded' ELSE escrow_status END WHERE id=$1",[order.id])
          updated = await client.query("UPDATE ex24_orders SET status='cancelled',cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id])
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,'Запрос отмены подтверждён. Ордер отменён, резерв возвращён в объявление.'])
          notify={to:otherId,text:'✅ Запрос отмены ордера №'+order.id+' подтверждён. Сделка отменена.'}
        } else if (action === 'cancel_reject' && [order.buyer_id,order.seller_id].includes(user.id) && user.id !== order.cancel_requested_by && ['accepted','paid'].includes(order.status) && order.cancel_requested_at) {
          updated = await client.query("UPDATE ex24_orders SET cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id])
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,'Запрос отмены отклонён. Ордер продолжается; после отметки оплаты 45-минутный срок не действует.'])
          notify={to:otherId,text:'↩️ Запрос отмены ордера №'+order.id+' отклонён. Сделка продолжается.'}
        } else if (action === 'appeal_close' && order.status === 'disputed' && order.appeal_opened_by === user.id) {
          const postCompletionAppeal=order.appeal_previous_status==='completed'
          if (!postCompletionAppeal && (order.escrow_status !== 'held' || !escrowCoversOrder(order) || !escrowAmountPositive(order))) { await client.query('ROLLBACK'); return send(res,409,{ok:false,code:'ESCROW_NOT_HELD'}) }
          const restoredStatus=postCompletionAppeal?'completed':(['created','accepted','paid'].includes(order.appeal_previous_status)?order.appeal_previous_status:'accepted')
          updated = await client.query("UPDATE ex24_orders SET status=$2,appeal_previous_status=NULL,appeal_opened_by=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,restoredStatus])
          const closeMessage=postCompletionAppeal?'Участник закрыл апелляцию по завершённой сделке. Статус завершения сохранён; ранее распределённые средства не изменялись.':'Участник, открывший апелляцию, закрыл её. Ордер возвращён к предыдущему этапу, резерв USDT сохранён.'
          await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,user.id,closeMessage])
          notify={to:otherId,text:'↩️ Апелляция по ордеру №'+order.id+' закрыта инициатором. Открой ордер, чтобы посмотреть обновление.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}}
        } else if (action === 'appeal' && (['created','accepted','paid'].includes(order.status) || (order.status==='completed' && order.completed_at && new Date(order.completed_at).getTime()>=Date.now()-7*24*60*60*1000))) {
          updated = await client.query("UPDATE ex24_orders SET status='disputed',appeal_previous_status=$2,appeal_opened_by=$3,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,order.status,user.id])
        } else {
          await client.query('ROLLBACK')
          return send(res,409,{ok:false,code:'ACTION_NOT_ALLOWED'})
        }
        await client.query('INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,$2,$3,$4)',[user.id,'order_action',String(order.id),JSON.stringify({action,from:order.status,to:updated.rows[0].status})])
        if(updated.rows[0].status==='completed') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_completed','Ордер завершён',$2,$3),($4,'order_completed','Ордер завершён',$5,$3)",[order.buyer_id,'Сделка №'+order.id+' успешно завершена. USDT зачислены на баланс.',String(order.id),order.seller_id,'Сделка №'+order.id+' успешно завершена.'])
          botEvent={text:'✅ ZENVEX · СДЕЛКА ЗАВЕРШЕНА\n\nОрдер №'+order.id+' успешно завершён. Средства распределены согласно условиям сделки.'}
        } else if(updated.rows[0].status==='cancelled') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_cancelled','Ордер отменён',$2,$3),($4,'order_cancelled','Ордер отменён',$5,$3)",[order.buyer_id,'Сделка №'+order.id+' отменена.',String(order.id),order.seller_id,'Сделка №'+order.id+' отменена.'])
          botEvent={text:'❌ ZENVEX · ОРДЕР ОТМЕНЁН\n\nОрдер №'+order.id+' отменён. Резерв по сделке обработан.'}
        } else if(updated.rows[0].status==='paid') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_paid','Покупатель отметил оплату',$2,$3),($4,'order_paid','Оплата отмечена',$5,$3)",[order.seller_id,'Покупатель отметил отправку оплаты по ордеру №'+order.id+'.',String(order.id),order.buyer_id,'Вы отметили отправку оплаты по ордеру №'+order.id+'.'])
          botEvent={text:'💳 ZENVEX · ОПЛАТА ОТМЕЧЕНА\n\nПокупатель отметил отправку оплаты по ордеру №'+order.id+'. Проверьте статус сделки в Mini App.'}
        } else if(updated.rows[0].status==='disputed') {
          await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_appeal','Открыта апелляция',$2,$3),($4,'order_appeal','Открыта апелляция',$5,$3)",[order.buyer_id,'По ордеру №'+order.id+' открыта апелляция.',String(order.id),order.seller_id,'По ордеру №'+order.id+' открыта апелляция.'])
          botEvent={text:'⚠️ ZENVEX · ОТКРЫТА АПЕЛЛЯЦИЯ\n\nПо ордеру №'+order.id+' открыта апелляция. Ожидайте решения поддержки.'}
        } else if(action==='accept') {
          botEvent={text:'🟦 ZENVEX · ОРДЕР ПРИНЯТ\n\nПродавец принял ордер №'+order.id+'. Покупатель может перейти к оплате.'}
        } else if(action==='appeal_close') {
          botEvent={text:'↩️ ZENVEX · АПЕЛЛЯЦИЯ ЗАКРЫТА\n\nАпелляция по ордеру №'+order.id+' закрыта. Сделка возвращена к прежнему этапу.'}
        }
        await client.query('COMMIT')
        const orderMarkup={inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}
        if(botEvent) {
          for(const recipientId of [order.buyer_id,order.seller_id]) {
            try { await telegram('sendMessage',{chat_id:recipientId,text:botEvent.text,reply_markup:orderMarkup}) }
            catch(error) { console.warn('ORDER_STATUS_NOTIFY_FAILED',recipientId,error.message) }
          }
        } else if(notify) {
          try { await telegram('sendMessage',{chat_id:notify.to,text:notify.text,...(notify.reply_markup?{reply_markup:notify.reply_markup}:{reply_markup:orderMarkup})}) }
          catch(error) { console.warn('ORDER_CANCEL_NOTIFY_FAILED',error.message) }
        }
        return send(res,200,{ok:true,order:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const orderStatusMatch = req.url.match(/^\/api\/orders\/(\d+)\/status$/)
    if (req.method === 'POST' && orderStatusMatch) {
      if (!['operator','admin','superadmin'].includes(user.role)) return send(res,403,{ok:false,code:'STAFF_REQUIRED'})
      const b = await readBody(req)
      if (b.status !== 'disputed') return send(res,400,{ok:false,code:'USE_ORDER_ACTION_FOR_SETTLEMENT'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const found=await client.query('SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE',[orderStatusMatch[1]])
        if(!found.rowCount){await client.query('ROLLBACK');return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})}
        const order=found.rows[0]
        if(!['created','accepted','paid'].includes(order.status)){await client.query('ROLLBACK');return send(res,409,{ok:false,code:'ORDER_NOT_ELIGIBLE_FOR_APPEAL'})}
        const updated=await client.query("UPDATE ex24_orders SET status='disputed',appeal_previous_status=$2,appeal_opened_by=$3,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1 RETURNING *",[order.id,order.status,user.id])
        await client.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)',[user.id,'order_status_changed',String(order.id),JSON.stringify({status:'disputed',previous_status:order.status,source:'staff'})])
        const appealBody='По ордеру №'+order.id+' сотрудником поддержки открыта апелляция. Ожидайте решения и при необходимости добавьте доказательства в карточке ордера.'
        await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_appeal','Открыта апелляция',$2,$3),($4,'order_appeal','Открыта апелляция',$5,$3)",[order.buyer_id,appealBody,String(order.id),order.seller_id,appealBody])
        await client.query('COMMIT')
        const appealMarkup={inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}
        for(const recipientId of [order.buyer_id,order.seller_id]) {
          try { await telegram('sendMessage',{chat_id:recipientId,text:'⚠️ ZENVEX · ОТКРЫТА АПЕЛЛЯЦИЯ\n\nПо ордеру №'+order.id+' сотрудником поддержки открыта апелляция. Откройте карточку сделки, чтобы посмотреть детали и добавить доказательства.',reply_markup:appealMarkup}) }
          catch(error) { console.warn('STAFF_APPEAL_NOTIFY_FAILED',recipientId,error.message) }
        }
        return send(res,200,{ok:true,order:updated.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        throw error
      } finally { client.release() }
    }
    const ratingMatch = req.url.match(/^\/api\/orders\/(\d+)\/rating$/)
    if (req.method === 'POST' && ratingMatch) {
      const b = await readBody(req), score = Number(b.score), comment = String(b.comment || '').trim().slice(0,500), isAnonymous = b.anonymous === true
      if (!Number.isInteger(score) || score < 1 || score > 5) return send(res,400,{ok:false,code:'INVALID_RATING'})
      const client=await pool.connect()
      try {
        await client.query('BEGIN')
        const orderResult = await client.query("SELECT * FROM ex24_orders WHERE id=$1 FOR UPDATE",[ratingMatch[1]])
        if (!orderResult.rows.length) { await client.query('ROLLBACK'); return send(res,400,{ok:false,code:'ORDER_NOT_COMPLETED'}) }
        const order = orderResult.rows[0]
        if (![order.buyer_id,order.seller_id].includes(user.id)) { await client.query('ROLLBACK'); return send(res,403,{ok:false,code:'NOT_ORDER_PARTICIPANT'}) }
        if (order.status!=='completed') { await client.query('ROLLBACK'); return send(res,400,{ok:false,code:'ORDER_NOT_COMPLETED'}) }
        const ratedUser = order.buyer_id === user.id ? order.seller_id : order.buyer_id
        const saved = await client.query('INSERT INTO ex24_order_ratings (order_id,rater_id,rated_user_id,score,comment,is_anonymous) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,score,comment,created_at,is_anonymous',[order.id,user.id,ratedUser,score,comment,isAnonymous])
        await client.query('COMMIT')
        return send(res,201,{ok:true,rating:saved.rows[0]})
      } catch(error) {
        await client.query('ROLLBACK')
        if (error.code === '23505') return send(res,409,{ok:false,code:'ALREADY_RATED'})
        throw error
      } finally { client.release() }
    }
    const singleOrderMatch=req.url.match(/^\/api\/orders\/(\d+)$/)
    if (req.method === 'GET' && singleOrderMatch) {
      const result=await pool.query(`SELECT o.*, b.first_name AS buyer_name,b.username AS buyer_username,b.role AS buyer_role,b.verified_maker_override AS buyer_verified_maker,s.first_name AS seller_name,s.username AS seller_username,s.role AS seller_role,s.verified_maker_override AS seller_verified_maker, CASE WHEN o.buyer_id=$1 THEN s.telegram_id ELSE b.telegram_id END AS counterparty_id, CASE WHEN o.buyer_id=$1 THEN s.uid ELSE b.uid END AS counterparty_uid, CASE WHEN o.buyer_id=$1 THEN s.first_name ELSE b.first_name END AS counterparty_name, CASE WHEN o.buyer_id=$1 THEN s.role ELSE b.role END AS counterparty_role, CASE WHEN o.buyer_id=$1 THEN s.verified_maker_override ELSE b.verified_maker_override END AS counterparty_verified_maker, EXISTS(SELECT 1 FROM ex24_order_ratings r WHERE r.order_id=o.id AND r.rater_id=$1) AS rated_by_me FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id WHERE o.id=$2 AND (o.buyer_id=$1 OR o.seller_id=$1) LIMIT 1`,[user.id,Number(singleOrderMatch[1])])
      if(!result.rows.length)return send(res,404,{ok:false,code:'ORDER_NOT_FOUND'})
      return send(res,200,{ok:true,order:result.rows[0]})
    }
    if (req.method === 'GET' && req.url === '/api/orders') {
      const result = await pool.query(`SELECT o.*, b.first_name AS buyer_name,b.username AS buyer_username,b.role AS buyer_role,b.verified_maker_override AS buyer_verified_maker,s.first_name AS seller_name,s.username AS seller_username,s.role AS seller_role,s.verified_maker_override AS seller_verified_maker, CASE WHEN o.buyer_id=$1 THEN s.telegram_id ELSE b.telegram_id END AS counterparty_id, CASE WHEN o.buyer_id=$1 THEN s.uid ELSE b.uid END AS counterparty_uid, CASE WHEN o.buyer_id=$1 THEN s.first_name ELSE b.first_name END AS counterparty_name, CASE WHEN o.buyer_id=$1 THEN s.role ELSE b.role END AS counterparty_role, CASE WHEN o.buyer_id=$1 THEN s.verified_maker_override ELSE b.verified_maker_override END AS counterparty_verified_maker, EXISTS(SELECT 1 FROM ex24_order_ratings r WHERE r.order_id=o.id AND r.rater_id=$1) AS rated_by_me FROM ex24_orders o JOIN ex24_users b ON b.telegram_id=o.buyer_id JOIN ex24_users s ON s.telegram_id=o.seller_id WHERE o.buyer_id=$1 OR o.seller_id=$1 ORDER BY o.created_at DESC LIMIT 100`, [user.id])
      return send(res, 200, { ok: true, orders: result.rows })
    }
    const roleMatch = req.url.match(/^\/api\/admin\/users\/(\d+)\/role$/)
    if (req.method === 'POST' && roleMatch) {
      if (user.id !== OWNER_ID) return send(res, 403, { ok: false, code: 'SUPERADMIN_REQUIRED' })
      const b = await readBody(req)
      if (!['user','operator','admin'].includes(b.role)) return send(res, 400, { ok: false, code: 'INVALID_ROLE' })
      if (roleMatch[1] === OWNER_ID) return send(res,409,{ok:false,code:'OWNER_ROLE_LOCKED'})
      const changed = await pool.query('UPDATE ex24_users SET role=$1, updated_at=now() WHERE telegram_id=$2 RETURNING telegram_id', [b.role,roleMatch[1]])
      if (!changed.rowCount) return send(res,404,{ok:false,code:'USER_NOT_FOUND'})
      await pool.query('INSERT INTO ex24_audit_log (actor_id,action,target_id,details) VALUES ($1,$2,$3,$4)', [user.id,'role_changed',roleMatch[1],JSON.stringify({role:b.role})])
      return send(res, 200, { ok: true })
    }
    return send(res, 404, { ok: false, error: 'Not found' })
  } catch (error) {
    console.error('API_ERROR', error.message)
    return send(res, 500, { ok: false, code: 'INTERNAL_ERROR' })
  }
}

async function fetchTronTransferEvents(txid,headers,base,contract) {
  const response=await fetch(base+'/v1/transactions/'+encodeURIComponent(txid)+'/events?only_confirmed=true',{headers,signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw new Error('TRON_EVENT_LOOKUP_HTTP_'+response.status);
  const payload=await response.json();
  if(payload.success===false) throw new Error('TRON_EVENT_LOOKUP_FAILED');
  return (Array.isArray(payload.data)?payload.data:[]).filter(event=>
    event.event_name==='Transfer' &&
    event.contract_address===contract &&
    Number.isSafeInteger(Number(event.event_index)) &&
    event._unconfirmed!==true
  );
}
function tronTransferMatchKey(from,to,value) {
  return [String(from||''),String(to||''),String(value||'')].join('|');
}
async function scanTronAddress(telegramId,address) {
  const base=(process.env.TRONGRID_API_BASE_URL||'https://api.trongrid.io').replace(/\/$/,'');
  const contract='TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  const params=new URLSearchParams({only_confirmed:'true',only_to:'true',limit:'200',contract_address:contract});
  const headers={accept:'application/json'};
  if(process.env.TRONGRID_API_KEY) headers['TRON-PRO-API-KEY']=process.env.TRONGRID_API_KEY;
  let fingerprint=null,pagesScanned=0,inserted=0,paginationTruncated=false,identityUnresolved=0;
  const maxPages=10;
  const eventCache=new Map();
  while(pagesScanned<maxPages) {
    const pageParams=new URLSearchParams(params);
    if(fingerprint) pageParams.set('fingerprint',fingerprint);
    const response=await fetch(base+'/v1/accounts/'+encodeURIComponent(address)+'/transactions/trc20?'+pageParams.toString(),{headers,signal:AbortSignal.timeout(12000)});
    if(!response.ok) {
      console.warn('TRON_DEPOSIT_SCAN_FAILED',response.status);
      return {ok:false,inserted,pagesScanned,paginationTruncated,identityUnresolved};
    }
    const payload=await response.json();
    const transfers=Array.isArray(payload.data)?payload.data:[];
    pagesScanned++;
    for(const item of transfers) {
      if(item.type!=='Transfer'||item.to!==address||item.token_info?.address!==contract||item.success===false) continue;
      const rawValue=String(item.value||'');
      const txid=String(item.transaction_id||'').toLowerCase();
      const fromAddress=String(item.from||'');
      const blockTimestamp=Number(item.block_timestamp)||null;
      if(!/^[0-9]+$/.test(rawValue)||!/^([0-9a-f]{64})$/.test(txid)) continue;
      if(Number(item.token_info?.decimals)!==6||!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(fromAddress)) continue;
      const whole=rawValue.length>6?rawValue.slice(0,-6):'0';
      const fraction=rawValue.padStart(7,'0').slice(-6);
      const amount=(whole+'.'+fraction).replace(/^0+(?=\d)/,'');
      if(!/[1-9]/.test(rawValue)) continue;

      // Resolve the canonical event log index for this exact TRC-20 Transfer.
      // Account history omits event_index; never invent an identity from amount/time.
      if(!eventCache.has(txid)) {
        try {
          const events=await fetchTronTransferEvents(txid,headers,base,contract);
          const grouped=new Map();
          for(const event of events) {
            const result=event.result||{};
            const key=tronTransferMatchKey(result.from,result.to,result.value);
            if(!grouped.has(key)) grouped.set(key,[]);
            grouped.get(key).push(Number(event.event_index));
          }
          eventCache.set(txid,grouped);
        } catch(error) {
          console.warn('TRON_EVENT_IDENTITY_LOOKUP_FAILED',txid,error.message);
          eventCache.set(txid,null);
        }
      }
      const grouped=eventCache.get(txid);
      if(!grouped) { identityUnresolved++; continue; }
      const matchKey=tronTransferMatchKey(fromAddress,address,rawValue);
      const indexes=grouped.get(matchKey);
      if(!indexes||!indexes.length) { identityUnresolved++; continue; }
      const eventIndex=indexes.shift();
      const transferKey=txid+':'+String(eventIndex);
      const result=await pool.query(
        "INSERT INTO ex24_tron_deposits(telegram_id,address,txid,transfer_key,event_index,from_address,amount,block_timestamp) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(transfer_key) DO NOTHING RETURNING id",
        [telegramId,address,txid,transferKey,eventIndex,fromAddress,amount,blockTimestamp]
      );
      inserted+=result.rowCount;
    }
    fingerprint=payload.meta?.fingerprint||null;
    if(!fingerprint||transfers.length===0) break;
    if(pagesScanned===maxPages) paginationTruncated=true;
  }
  const creditResult=await creditConfirmedTronDeposits(String(telegramId),100);
  await pool.query('UPDATE ex24_tron_deposit_addresses SET last_scanned_at=now() WHERE telegram_id=$1',[telegramId]);
  return {ok:true,inserted,pagesScanned,paginationTruncated,identityUnresolved,credited:creditResult.credited};
}

let tronAutoScanRunning=false
async function runTronAutoScan() {
  if(!pool||!WALLET_MODE.mainnetDepositsEnabled||tronAutoScanRunning) return
  tronAutoScanRunning=true
  let lockClient=null
  try {
    lockClient=await pool.connect()
    const lock=await lockClient.query('SELECT pg_try_advisory_lock($1) AS locked',[824202614])
    if(!lock.rows[0]?.locked) return
    const addresses=await pool.query("SELECT telegram_id,address FROM ex24_tron_deposit_addresses WHERE custody_provider='turnkey' ORDER BY id")
    for(const entry of addresses.rows) {
      try {
        const result=await scanTronAddress(entry.telegram_id,entry.address)
        if(result.ok) console.log('TRON_AUTO_SCAN_OK',JSON.stringify({telegramId:entry.telegram_id,pages:result.pagesScanned,newDeposits:result.inserted,credited:result.credited||0,truncated:result.paginationTruncated}))
        else console.warn('TRON_AUTO_SCAN_FAILED',entry.telegram_id)
      } catch(error) { console.error('TRON_AUTO_SCAN_ERROR',entry.telegram_id,error.message) }
    }
  } catch(error) { console.error('TRON_AUTO_SCAN_LOOP_ERROR',error.message) }
  finally {
    if(lockClient) {
      try { await lockClient.query('SELECT pg_advisory_unlock($1)',[824202614]) } catch {}
      lockClient.release()
    }
    tronAutoScanRunning=false
  }
}
function startTronAutoScanner() {
  if(!pool||!WALLET_MODE.mainnetDepositsEnabled) return
  setInterval(()=>{void runTronAutoScan()},60000).unref?.()
  setTimeout(()=>{void runTronAutoScan()},5000).unref?.()
}

async function expireP2POrders() {
  if (!pool) return
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const expired = await client.query("SELECT * FROM ex24_orders WHERE status IN ('created','accepted') AND ((cancel_requested_at IS NULL AND expires_at IS NOT NULL AND expires_at<=now()) OR (status='accepted' AND cancel_requested_at IS NOT NULL AND cancel_request_expires_at IS NOT NULL AND cancel_request_expires_at<=now())) AND ((escrow_provider='legacy_test' AND $1::boolean) OR (escrow_provider='ledger_v1' AND $2::boolean)) ORDER BY COALESCE(cancel_request_expires_at,expires_at),id LIMIT 50 FOR UPDATE SKIP LOCKED",[WALLET_MODE.legacyWalletEnabled,LEDGER_MODE])
    for (const order of expired.rows) {
      if (order.escrow_status === 'held' && escrowAmountPositive(order)) {
        if(order.escrow_provider==='ledger_v1') await refundLedgerP2POrder(client,order);
        else {
          await client.query('INSERT INTO ex24_wallet_accounts (telegram_id) VALUES ($1) ON CONFLICT (telegram_id) DO NOTHING',[order.seller_id])
          await client.query('UPDATE ex24_wallet_accounts SET test_balance=test_balance+$2,updated_at=now() WHERE telegram_id=$1',[order.seller_id,order.escrow_amount])
        }
      }
      await client.query("UPDATE ex24_offers SET available_amount=available_amount+$1,status=CASE WHEN auto_closed_by_reserve AND deleted_at IS NULL THEN 'active' ELSE status END,auto_closed_by_reserve=FALSE,updated_at=now() WHERE id=$2",[order.amount,order.offer_id])
      const cancelRequestExpired = order.status==='accepted' && order.cancel_request_expires_at && new Date(order.cancel_request_expires_at).getTime() <= Date.now()
      await client.query("UPDATE ex24_orders SET status='cancelled',escrow_status=CASE WHEN escrow_status='held' THEN 'refunded' ELSE escrow_status END,cancel_requested_by=NULL,cancel_requested_at=NULL,cancel_request_expires_at=NULL,updated_at=now() WHERE id=$1",[order.id])
      const expiryMessage = cancelRequestExpired ? 'Срок ответа на запрос отмены истёк. Ордер автоматически отменён через 24 часа.' : (order.escrow_provider==='ledger_v1' ? 'Время оплаты истекло. Ордер автоматически отменён, резерв USDT возвращён во внутренний реестр продавца.' : 'Время оплаты истекло. Ордер автоматически отменён, резерв тестовых USDT возвращён продавцу.')
      await client.query("INSERT INTO ex24_order_messages(order_id,sender_id,message) VALUES($1,$2,$3)",[order.id,order.seller_id,expiryMessage])
      await client.query("INSERT INTO ex24_audit_log(actor_id,action,target_id,details) VALUES($1,'order_auto_expired',$2,$3)",[order.seller_id,String(order.id),JSON.stringify({reason:cancelRequestExpired?'cancel_request_24_hour_timeout':'45_minute_timeout'})])
      await client.query("INSERT INTO ex24_notifications(telegram_id,type,title,body,reference) VALUES($1,'order_cancelled','Ордер отменён автоматически',$2,$3),($4,'order_cancelled','Ордер отменён автоматически',$5,$3)",[order.buyer_id,expiryMessage,String(order.id),order.seller_id,expiryMessage])
    }
    await client.query('COMMIT')
    for(const order of expired.rows) {
      for(const recipientId of [order.buyer_id,order.seller_id]) {
        try { await telegram('sendMessage',{chat_id:recipientId,text:'⌛ ZENVEX · ОРДЕР ОТМЕНЁН АВТОМАТИЧЕСКИ\n\nОрдер №'+order.id+' отменён по истечении срока. Резерв обработан согласно правилам сделки.',reply_markup:{inline_keyboard:[[{text:'Открыть ордер',web_app:{url:APP_URL+'?order_id='+order.id}}]]}}) }
        catch(error) { console.warn('ORDER_EXPIRY_NOTIFY_FAILED',recipientId,error.message) }
      }
    }
  } catch (error) { await client.query('ROLLBACK'); console.error('P2P_ORDER_EXPIRY_FAILED:',error.message) } finally { client.release() }
}

setInterval(() => { void expireP2POrders() }, 30000).unref?.()

const server = http.createServer((req,res) => { void route(req,res) })
server.listen(PORT, '0.0.0.0', async () => {
  console.log(`EX24 Telegram API listening on ${PORT}`)
  if (pool) {
    try { await pool.query(schema); if (TEST_MODE) { const repaired = await pool.query("UPDATE ex24_offers SET max_amount=CASE WHEN available_amount>=min_amount AND max_amount>available_amount THEN available_amount ELSE max_amount END,status=CASE WHEN available_amount<min_amount THEN 'closed' ELSE status END,updated_at=now() WHERE side='sell' AND status='active' AND deleted_at IS NULL AND (max_amount>available_amount OR available_amount<min_amount) RETURNING id"); if (repaired.rowCount) console.log('TEST_MODE_OFFER_LIMITS_REPAIRED',repaired.rowCount) } console.log('EX24_DATABASE_READY'); startTronAutoScanner() }
    catch (error) { console.error('EX24_DATABASE_INIT_FAILED', error.message) }
  } else console.warn('DATABASE_URL missing; persistent API routes disabled')
  try {
    await telegram('deleteWebhook', { drop_pending_updates: false })
    await telegram('setChatMenuButton', { menu_button: { type: 'web_app', text: 'ZENVEX', web_app: { url: APP_URL } } })
    await telegram('setMyDescription', { description: 'ZENVEX — полноценная мини-биржа для обмена USDT и RUB.\n\nПокупайте и продавайте USDT напрямую с другими пользователями.\n\n• Сделки через ордера с фиксацией условий и резервированием средств.\n• Удобный выбор предложений и способов оплаты.\n• Рейтинг и отзывы участников для оценки контрагентов.\n• История операций, уведомления и поддержка.\n\nОткройте мини-приложение ZENVEX и управляйте сделками в одном месте.' })
    await telegram('setMyShortDescription', { short_description: "Наша биржа предлагает:\n• Анонимность\n• Не требует КУС\n• Полноценная биржа\n• Без ограничений\n• Нет Т1\nИ многое другое 🤝" })
    await telegram('setMyCommands', { commands: [{ command: 'start', description: 'Открыть ZENVEX' }] })
    await telegram('setMyCommands', { scope: { type: 'chat', chat_id: Number(OWNER_ID) }, commands: [
      { command: 'start', description: 'Открыть ZENVEX' },
      { command: 'admin', description: 'Панель владельца' },
      { command: 'id', description: 'Мой Telegram ID' },
      { command: 'grantadmin', description: 'Назначить администратора' },
      { command: 'reply', description: 'Ответить пользователю' }
    ] })
    console.log('Telegram Mini App menu button and bot profile configured')
  } catch (error) { console.error('Could not configure Telegram menu button:', error.message) }
  void poll()
})
let offset = 0, stopping = false, pollingClient = null
const POLLING_LOCK_ID = 240024
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function acquirePollingLock() {
  if (!pool) return true
  while (!stopping && !pollingClient) {
    const client = await pool.connect()
    try {
      const result = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [POLLING_LOCK_ID])
      if (result.rows[0]?.locked) {
        pollingClient = client
        console.log('TELEGRAM_POLLING_LOCK_ACQUIRED')
        return true
      }
      client.release()
      console.log('Telegram polling already active on another instance; waiting for lock')
    } catch (error) {
      client.release()
      console.error('Could not acquire Telegram polling lock:', error.message)
    }
    await sleep(5000)
  }
  return Boolean(pollingClient) || !pool
}
async function poll() {
  if (!(await acquirePollingLock())) return
  while (!stopping) {
    try {
      const updates = await telegram('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] })
      for (const update of updates) {
        offset = update.update_id + 1
        try { await handleUpdate(update) } catch (error) {
          console.error('Update handling failed:', error.message)
          if (update.message?.text?.trim().startsWith('/admin')) {
            try { await telegram('sendMessage', { chat_id:update.message.chat.id, text:'Не удалось выполнить команду из-за временной ошибки связи с Telegram. Повторите /admin через несколько секунд.' }) }
            catch (replyError) { console.error('Admin error reply failed:', replyError.message) }
          }
        }
      }
    } catch (error) {
      console.error('Telegram polling error:', error.message)
      if (String(error.message).includes('Conflict')) {
        console.error('Polling conflict detected; stopping this poller to avoid duplicate updates')
        break
      }
      await sleep(3000)
    }
  }
}
process.on('SIGTERM', () => {
  stopping = true
  server.close(() => {
    try { pollingClient?.release() } catch {}
    void pool?.end()
    process.exit(0)
  })
})
