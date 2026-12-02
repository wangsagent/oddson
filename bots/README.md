# pm-AMM seed / coherence bot (devnet)

`seed-bot.cjs` creates believable, coherent trading activity on **our own**
pm-AMM devnet markets for the Solana hackathon demo. The PREDICT Spark bounty
is weighted on real on-chain traction — distinct users, trades, volume, fees —
so a farm of 8 trader wallets trades both sides of each configured market,
biased so the YES price drifts toward a target probability instead of sitting
at the seed price. All wallets, markets and funds are ours; all money is
devnet test mUSDC with no real value.

## Files

| File | What |
| --- | --- |
| `seed-bot.cjs` | The bot. Single pass only — no loop mode. |
| `seed.config.json` | Markets to seed + per-market targets (see below). |
| `traders.json` | The wallet farm: 8 keypairs (secret keys as JSON arrays). Created on first run, **mode 600 — treat like the quickstart wallet file, devnet only, never mainnet, never commit**. |
| `seed-trades.log` | Append-only JSONL of live trades (trader, market, side, amount, tx sig). Created on the first live run. |

## Config format

```json
{
  "markets": [
    {
      "market": "<market PDA pubkey>",
      "targetYesProb": 0.62,
      "tradesPerTrader": 3,
      "minUsdc": 2,
      "maxUsdc": 12
    }
  ]
}
```

- `market` — the market PDA (base58). Entries with an invalid pubkey are
  skipped with a warning.
- `targetYesProb` — where the YES price should drift (clamped to 0.01–0.99).
- `tradesPerTrader` — swaps per trader for this market (8 traders × this =
  trades per market per run).
- `minUsdc` / `maxUsdc` — each trade's size is randomized in this range.

Per trade, the bot re-reads the market, computes the current YES price from
accrual-rescaled reserves (`marketState()` + `estimateSwapOutput`, quoting on
98% of the input for the 2% swap fee, `minOut = floor(output × 0.99)` — the
proven quickstart pattern), then buys YES or NO: with probability 0.75 the
side that pushes the price toward the target, otherwise the opposite side.
Trade order across traders and markets is shuffled. Resolved or expired
markets are skipped.

## Funding

- **mUSDC**: automatic. On every run, any trader under 50 mUSDC claims
  1,000 mUSDC from the pm-AMM faucet
  (`POST https://pm-amm-devnet.vercel.app/api/faucet`). The faucet allows
  **1 claim per wallet per hour**; a refusal is logged and the bot moves on.
- **SOL (fees)**: *not* handled by the bot — it only reports each trader's
  SOL balance and flags anyone under 0.01 SOL. Before a live run, every
  trader needs a little devnet SOL for transaction fees (a swap costs a
  few thousand lamports, plus one-time ATA creation rent ~0.002 SOL on a
  trader's first swap in a market). Get it from https://faucet.solana.com
  (web) or the pm-AMM faucet's occasional SOL drip — the public RPC
  `requestAirdrop` endpoint is closed. With 0 SOL a trader's swaps will
  fail; the bot logs the failure and continues with the others.

## Running

Node network calls on this VM need the proxy env var:

```sh
cd bots
npm install

# Plan only — live market reads, prints every intended trade, sends nothing.
# (Farm creation and mUSDC faucet claims DO happen in dry-run: they're setup,
# and the claims are just test mUSDC.)
NODE_USE_ENV_PROXY=1 node seed-bot.cjs --dry-run

# Live — a single pass, and only with the explicit confirm env var:
NODE_USE_ENV_PROXY=1 SEED_CONFIRM=1 node seed-bot.cjs

# Alternate config:
NODE_USE_ENV_PROXY=1 node seed-bot.cjs --config other.json --dry-run
```

Safety rails:

- Without `--dry-run`, the bot **exits immediately unless `SEED_CONFIRM=1`**
  is set — an accidental bare run cannot fire trades.
- The full plan and its total spend are printed before execution, and the
  run aborts if the plan exceeds a hard cap of **5,000 mUSDC**.
- A trader never trades below a 1 mUSDC dust buffer.
- Transactions are confirmed by HTTP polling (`confirmPoll`), because
  websocket subscriptions are broken behind this VM's proxy.
