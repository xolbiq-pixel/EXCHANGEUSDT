# Turnkey TRON setup

This branch is intentionally not deployed to the live Render services.

## What this integration does

- Creates one ZENVEX HD wallet in Turnkey with a reserved account at `m/44'/195'/0'/0/0`.
- Derives a different TRON-mainnet address for each ZENVEX user at `m/44'/195'/0'/0/{index}`.
- Stores the address, derivation index, and custody provider in Postgres.
- Uses Turnkey raw-payload signing for TRON transaction hashes. TRON transaction construction, signature assembly, broadcast, and receipt verification must still be tested end-to-end before enabling withdrawals.

Turnkey documents TRON address derivation with `ADDRESS_FORMAT_TRON`, `CURVE_SECP256K1`, and the BIP-44 coin type 195. Its generic `signRawPayload` API is network-agnostic. This implementation deliberately does not claim Turnkey's chain-aware `signTransaction` parsing/policy support for TRON.

## Required Render environment variables

Set these only on the private backend service `ex24-telegram-api`, never on the public static frontend:

- `TURNKEY_API_PUBLIC_KEY`
- `TURNKEY_API_PRIVATE_KEY` — secret; never commit or paste into chat
- `TURNKEY_ORGANIZATION_ID`
- `TURNKEY_WALLET_ID` — set after the one-time wallet bootstrap
- Optional: `TURNKEY_API_BASE_URL` (defaults to `https://api.turnkey.com`)

Use a dedicated backend API key/user and Turnkey policies with least privilege. Do not use a root credential for routine signing.

## One-time wallet bootstrap

1. Configure the first three API environment variables on the backend.
2. Run `npm install`.
3. Run `npm run turnkey:bootstrap` from the backend repository directory.
4. Save the returned `walletId` as `TURNKEY_WALLET_ID` in the backend Render environment.
5. The returned treasury address is reserved at derivation index 0. User deposit addresses start at index 1.

Do not run the bootstrap command a second time; it creates a new wallet.

## Safety

- Existing manually entered addresses are treated as legacy and are not silently replaced or represented as Turnkey-controlled.
- No real deposits or withdrawals should be enabled until the generated address is verified against Turnkey, the signature is verified against the derived TRON address, and a small end-to-end mainnet test has passed.
- Deposit auto-credit and withdrawals are not enabled by this change.
