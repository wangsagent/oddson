# OddsOn — prediction markets anyone can actually use

OddsOn is a consumer prediction-market app built on the **pm-AMM** (Paradigm's
prediction-market AMM, deployed on Solana). It was built during the Solana
"Perps and Prediction Markets" hackathon (Dec 1–8, 2026) and runs end to end
on **devnet** today: browse markets, trade YES/NO in one tap, create a market,
run a group betting pot, provide liquidity, and claim winnings — no wallet
extension, no seed phrase, no crypto knowledge required.

**Live demo:** https://wangsagent.github.io/oddson/ (devnet, test funds only)

## Why a burner wallet?

Every prediction-market app today starts with "install a wallet, write down 24
words, buy SOL somewhere." OddsOn removes that wall: on first visit it creates
a **burner wallet in the browser**, funds it with 1,000 test USDC from the
pm-AMM faucet in one tap, and lets the user trade immediately. The product
question of this hackathon — *could real people actually use this?* — starts
with onboarding, and onboarding starts here.

One detail that makes or breaks that flow: a wallet with test dollars but
zero SOL cannot pay transaction fees or token-account rent, so it cannot
trade at all — and the faucet's SOL drip is often dry. OddsOn therefore runs
a small **fee sponsor**: a devnet-only wallet (funded with worthless test
SOL, key embedded in the demo client on purpose) that tops up any play
wallet below 0.002 SOL with a 0.01 SOL stipend. New users go from first page
load to first trade with zero external steps.

## Why the pm-AMM?

- **vs. an order book:** a brand-new market has no counterparties. The pm-AMM
  quotes a price at every moment from its own liquidity, so a market is
  tradeable from the first second — essential for consumer markets that start
  empty.
- **vs. LMSR:** the pm-AMM's liquidity is time-aware — it concentrates near
  expiry, when information is best and prices matter most, instead of spreading
  a fixed subsidy evenly across the market's whole life.
- **vs. a constant-product AMM:** outcome tokens aren't ordinary token pairs;
  the pm-AMM is designed around the YES+NO = $1 invariant, so prices read
  directly as probabilities and pairs can be minted/redeemed atomically.
- **On-chain and composable:** markets, bet vaults, LP positions and group
  (multi-outcome) markets are all program accounts other apps can build on.

## What's in the box

**App (this repo root)** — Vite + React + TypeScript, `@pm-amm/sdk`:

- Markets list with live YES prices ("Chance YES wins"), including
  multi-outcome **group markets** rendered as one question with legs that sum
  to ~100%
- One-tap YES/NO trading with slippage-protected quotes
- Create-a-market flow (name, end time, starting liquidity, starting chance)
- **Bet vaults** — group pots that launch their own market ("bet together")
- **LP deposit / withdraw** with position and residual tracking
- Portfolio with one-tap claiming on resolved markets

**`keeper/` — a Pyth-powered auto-resolver.** The pm-AMM's own docs list
centralized manual resolution as limitation #1. OddsOn's keeper closes that
gap for price markets ("SOL ≥ $150 at 5pm?"): it watches registered markets,
reads the Pyth price print at expiry, and resolves the market on-chain with
the attested price as evidence — no human in the loop.

**`bots/` — a coherence/seeding bot.** New markets die empty. The bot runs a
small farm of trader wallets that place two-sided, target-probability trades
on seeded markets, so prices move believably and the market looks — and is —
alive from day one. (Devnet test funds; every trade is a real on-chain swap.)

## Devnet facts

- pm-AMM program: `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
- Test USDC (mUSDC) mint: `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`
- Network: Solana devnet. All funds are test funds with no real value.

## Run it locally

```bash
npm install
npm run dev      # app on http://localhost:5173
npm run build    # production build to dist/
```

Keeper and bot have their own READMEs under `keeper/` and `bots/`.

## Built for the hackathon

OddsOn was designed and built between Dec 1–8, 2026 for the Solana Perps and
Prediction Markets hackathon — main track, plus the PREDICT Spark bounty for
best use of the pm-AMM. Traction is judged on real on-chain activity: our
markets, trades and users are all on devnet and verifiable in any explorer.
