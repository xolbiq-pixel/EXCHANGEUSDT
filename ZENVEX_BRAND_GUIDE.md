# ZENVEX — Brand & Mini App Design System

## Brand idea
**ZENVEX** is a digital-asset exchange identity built around clarity, speed and control. Visual direction: **FUTURE**. Logo format: **SYMBOL** — a geometric Z formed by a continuous angular path.

## Logo
- Primary mark: custom angular Z in a violet gradient.
- App icon: `public/zenvex-icon.svg`.
- Use the symbol alone for Telegram/app icons and compact navigation.
- Use the ZENVEX wordmark with the descriptor “DIGITAL ASSET EXCHANGE” for larger brand placements.
- Keep clear space around the symbol equal to at least 20% of its width.
- Do not stretch, rotate, outline, or place the mark on busy backgrounds.

## Color tokens
| Token | Hex | Usage |
|---|---|---|
| Background | `#0B0B10` | Main canvas |
| Surface | `#12121B` | Cards and panels |
| Surface raised | `#171723` | Inputs, overlays |
| Border | `#29263A` | Dividers and outlines |
| Primary violet | `#9B59FF` | Main actions and brand glow |
| Electric violet | `#7A3DFF` | Gradient endpoint / active states |
| Cyan | `#70E8FF` | Network and live-status accents |
| Text | `#F5F5F7` | Primary text |
| Muted | `#9292A5` | Secondary text |

## Typography
- Display / headings: Manrope, weight 700–800.
- UI / body: DM Sans, weight 400–600.
- Use compact uppercase eyebrow labels with increased tracking for section metadata.
- Numeric balances should use tabular figures where available.

## UI principles
- Mobile-first Telegram Mini App; content width capped for comfortable reading.
- Rounded cards, thin low-contrast borders, restrained violet glow.
- Primary actions use violet gradient; secondary actions use dark surfaces and clear outlines.
- Cyan is reserved for network/live states, not general decoration.
- Maintain strong contrast, clear focus states, and large touch targets.
- Navigation remains persistent at the bottom with a clear active state.

## Core screens
1. **Launch / access:** ZENVEX symbol, product descriptor, Telegram entry action.
2. **Home / exchange:** market context, buy/sell entry points, wallet status and user activity.
3. **Orders:** create and manage P2P offers and orders.
4. **Market:** browse participant offers with filters.
5. **Assets / profile:** wallet state, history, referrals, support and account details.

## Product truth & safety
The current application remains a **test-mode P2P demo**. Wallet actions are simulated; the TRON Shasta connection is read-only. Do not present test balances as real USDT, and do not enable real deposits, withdrawals or custody until the wallet/payment architecture, security review, compliance and legal requirements are complete.

## Implementation notes
- React + TypeScript + Vite frontend.
- Theme tokens and ZENVEX visual layer live in `src/index.css`.
- App labels and Telegram launch gate live in `src/App.tsx`.
- Browser title, metadata and favicon link live in `index.html`.
- Telegram bot handle and backend API URL are intentionally unchanged.
