# OddsOn keeper — Pyth-attested auto-resolution for pm-AMM price markets

## Why this exists

pm-AMM markets do not resolve themselves. After a market ends, its **creator
authority** has to call `resolveMarket` and assert the winning side — the
pm-AMM documentation lists this centralised, manual resolution as the
protocol's **limitation #1**: every market's settlement depends on one human
(or one hot wallet) showing up and making a judgement call.

For **price markets** — "SOL ≥ $X at time T?" — that judgement call is not a
judgement at all. It is a fact, published by Pyth. This keeper automates it:

1. It watches a registry of price markets created by our builder wallet.
2. When a market passes its `endTs`, it fetches the Pyth price print for the
   market's feed **at `endTs`** from Hermes.
3. It decides the side (`price >= threshold → YES`, else `NO`) and signs
   `send.resolveMarket(market, side)` with the builder wallet, which is the
   markets' authority.
4. It logs the transaction signature **together with the Pyth price,
   confidence interval, feed id and publish time** — the attested evidence
   the decision rests on — and the app surfaces that print in the UI, so
   anyone can audit why a market settled the way it did.

No human picks the winner; the oracle print does.

## Registry: `price-markets.json`

A JSON array. One entry per price market:

```json
[
  {
    "market": "<market PDA, base58>",
    "asset": "SOL",
    "feedId": "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    "thresholdUsd": 150,
    "endTs": 1796818800
  }
]
```

| field          | meaning                                                                 |
| -------------- | ----------------------------------------------------------------------- |
| `market`       | The pm-AMM market PDA (the account `fetchMarket` / `resolveMarket` take). |
| `asset`        | Label used in logs (the feed is what actually matters).                  |
| `feedId`       | Pyth price feed id, 0x-prefixed 32-byte hex. The entry above is SOL/USD. |
| `thresholdUsd` | The strike in the market question: "asset ≥ threshold at endTs?"         |
| `endTs`        | Market end, unix seconds. Must match the on-chain `endTs` (the keeper warns if it doesn't and prices at the registry value). |

The keeper re-reads the registry on every pass, so markets can be added
without restarting it. The committed `price-markets.json` is a **sample**
(its market is a placeholder pubkey) — replace it with real markets created
by the app/seeder.

## Running

```bash
cd keeper
npm install

# one pass, decide + print evidence, never send a transaction
NODE_USE_ENV_PROXY=1 node keeper.cjs --once --dry-run

# one pass, resolving for real
NODE_USE_ENV_PROXY=1 node keeper.cjs --once

# poll forever (default: every 30 s)
NODE_USE_ENV_PROXY=1 node keeper.cjs
NODE_USE_ENV_PROXY=1 node keeper.cjs --interval 60 --registry other.json
```

Environment variables:

| var            | default                                   | purpose                                             |
| -------------- | ----------------------------------------- | --------------------------------------------------- |
| `WALLET`       | `../quickstart/devnet-wallet.json`        | Builder keypair (devnet only — the market authority). |
| `RPC_URL`      | `https://api.devnet.solana.com`           | Devnet RPC.                                          |
| `HERMES_URL`   | `https://hermes.pyth.network`             | Hermes base URL.                                     |
| `PYTH_API_KEY` | _(unset)_                                 | Sent as `Authorization: Bearer <key>` when set. Hermes price endpoints now require an API key (get one at https://app.pyth.com); without it Hermes answers 401 and the keeper logs exactly that. |

Notes from the build environment:

- **Confirmation is HTTP polling** (`confirmPoll`, copied from the
  quickstart): websocket subscriptions are unreliable behind this VM's
  proxy, so the keeper never uses `connection.confirmTransaction`.
- The keeper skips markets that are already resolved (`winningSide != 0`),
  not yet ended, missing on-chain, or whose authority is not the builder
  wallet — and a failure on one registry entry never stops the others.
- Devnet only: program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`,
  collateral mint is the devnet mUSDC mint.

## How the price is fetched

Hermes v2 timestamp endpoint — returns the **first Pyth update with
`publish_time >= endTs`** (SOL/USD updates every ~400 ms, so the print is
effectively the price at expiry):

```
GET https://hermes.pyth.network/v2/updates/price/<endTs>?ids[]=<feedId>&encoding=hex&parsed=true
```

`ids[]` takes the feed id exactly as registered (0x-prefixed hex), and
`parsed=true` makes Hermes include the decoded price alongside the binary
update. The USD price is `price × 10^expo` from the parsed payload
(`expo` is negative, e.g. `-8`).
