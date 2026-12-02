// pm-AMM seed / coherence bot — devnet only.
//
// A farm of N trader wallets (all ours) trades OUR OWN devnet markets so the
// hackathon demo shows real on-chain traction: distinct users, trades, volume.
// Trades are biased so each market's YES price drifts toward a configured
// target probability, with enough opposite-side flow to look like a real
// two-sided market instead of a one-way ratchet.
//
//   NODE_USE_ENV_PROXY=1 node seed-bot.cjs --dry-run           # plan only
//   NODE_USE_ENV_PROXY=1 SEED_CONFIRM=1 node seed-bot.cjs       # live (one pass)
//   NODE_USE_ENV_PROXY=1 node seed-bot.cjs --config other.json --dry-run
//
// Safety: live mode refuses to send anything unless SEED_CONFIRM=1 is set,
// and the total planned spend is printed (and hard-capped) before execution.
// Default is a single pass — there is no loop mode.
//
// CommonJS on purpose: @anchor-lang/core is CJS (same constraint as the
// quickstart). All amounts below are mUSDC (devnet mock USDC, 6 dp).

const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const { PmAmmClient } = require("@pm-amm/sdk");
const { i80f48ToNumber, priceFromReserves, estimateSwapOutput } = require("@pm-amm/sdk/math");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"); // devnet mUSDC, 6 dp

const TRADERS_FILE = path.join(__dirname, "traders.json");
const TRADES_LOG = path.join(__dirname, "seed-trades.log");
const N_TRADERS = 8;
const CLAIM_BELOW_USDC = 50; // faucet-claim when a trader is under this
const HARD_CAP_USDC = 5000; // absolute per-run spend ceiling; plan aborts above it
const BIAS = 0.75; // P(a trade pushes the price toward the target); rest go the other way
const FEE_FACTOR = 0.98; // 2% swap fee comes off the USDC leg; estimateSwapOutput is fee-unaware
const SLIPPAGE = 0.99; // minOut = floor(quoted output * 0.99)
const TRADE_PAUSE_MS = 1500; // public devnet RPC is rate-limited; don't hammer it

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round2 = (n) => Math.round(n * 100) / 100;

// Poll-based confirmation: websocket subscriptions are broken behind this
// VM's proxy (EPROTO), so confirm over HTTP instead. (Copied from the
// quickstart.)
async function confirmPoll(conn, sig, timeoutMs = 90000) {
  const start = Date.now();
  for (;;) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st) {
      if (st.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err)}`);
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return st;
    }
    if (Date.now() - start > timeoutMs) throw new Error(`tx ${sig} not confirmed in ${timeoutMs}ms`);
    await sleep(2000);
  }
}

// Current YES price + L_eff, with reserves rescaled to now. Stored reserves
// date from `lastAccrualTs`, and every swap accrues first, so quoting them
// against today's L_eff over-promises. (Copied from the quickstart.)
function marketState(m) {
  const now = Math.floor(Date.now() / 1000);
  const endTs = m.endTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const x = i80f48ToNumber(m.reserveYes) * (lEff / lLast);
  const y = i80f48ToNumber(m.reserveNo) * (lEff / lLast);
  return { x, y, lEff, price: priceFromReserves(x, y, lEff) };
}

// ---------------------------------------------------------------------------
// Trader farm: load-or-create traders.json (N keypairs, file mode 600).
// ---------------------------------------------------------------------------

function saveFarm(kps) {
  const data = { traders: kps.map((k) => Array.from(k.secretKey)) };
  fs.writeFileSync(TRADERS_FILE, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.chmodSync(TRADERS_FILE, 0o600); // writeFileSync mode only applies on creation
}

function loadOrCreateFarm() {
  let kps = [];
  if (fs.existsSync(TRADERS_FILE)) {
    const data = JSON.parse(fs.readFileSync(TRADERS_FILE, "utf8"));
    kps = (data.traders || []).map((sk) => Keypair.fromSecretKey(Uint8Array.from(sk)));
    if (kps.length > 0) console.log(`farm     loaded ${kps.length} traders from traders.json`);
  }
  if (kps.length < N_TRADERS) {
    const fresh = Array.from({ length: N_TRADERS - kps.length }, () => Keypair.generate());
    kps = kps.concat(fresh);
    saveFarm(kps);
    console.log(`farm     topped up to ${N_TRADERS} traders (created ${fresh.length}) -> traders.json (mode 600)`);
  }
  return kps;
}

// ---------------------------------------------------------------------------
// Balances + faucet funding (mUSDC only; SOL is reported, never funded here).
// ---------------------------------------------------------------------------

async function usdcBalance(conn, owner) {
  const ata = getAssociatedTokenAddressSync(USDC_MINT, owner);
  try {
    return Number((await conn.getTokenAccountBalance(ata)).value.uiAmount);
  } catch {
    return 0; // no token account yet
  }
}

async function solBalance(conn, owner) {
  return (await conn.getBalance(owner)) / LAMPORTS_PER_SOL;
}

// Claim 1,000 mUSDC from the pm-AMM faucet if the trader is low. Rate limit
// is 1 claim / wallet / hour — a refusal is logged and we move on.
async function ensureFunded(conn, kp) {
  const before = await usdcBalance(conn, kp.publicKey);
  if (before >= CLAIM_BELOW_USDC) return { claimed: false, balance: before };
  try {
    const res = await fetch(FAUCET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: kp.publicKey.toBase58() }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.log(`faucet   ${kp.publicKey.toBase58()} refused (${res.status}: ${body.error || "unknown"}) — moving on`);
      return { claimed: false, balance: before };
    }
    if (body.signature) {
      try {
        await confirmPoll(conn, body.signature);
      } catch (e) {
        console.log(`faucet   ${kp.publicKey.toBase58()} claim tx unconfirmed (${e.message}) — balance re-read will tell`);
      }
    }
    const after = await usdcBalance(conn, kp.publicKey);
    console.log(
      `faucet   ${kp.publicKey.toBase58()} claimed 1,000 mUSDC (${before} -> ${after})` +
        (body.sol ? ` + ${body.sol} devnet SOL` : ""),
    );
    return { claimed: true, balance: after };
  } catch (e) {
    console.log(`faucet   ${kp.publicKey.toBase58()} claim failed (${e.message}) — moving on`);
    return { claimed: false, balance: before };
  }
}

// ---------------------------------------------------------------------------
// Config + planning.
// ---------------------------------------------------------------------------

function loadConfig(configPath) {
  if (!fs.existsSync(configPath)) {
    console.log(`config   ${configPath} not found — treating as empty (no markets)`);
    return { markets: [] };
  }
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const markets = [];
  for (const [i, entry] of (raw.markets || []).entries()) {
    let pk;
    try {
      pk = new PublicKey(entry.market);
    } catch {
      console.log(`config   markets[${i}] skipped: "${entry.market}" is not a valid pubkey`);
      continue;
    }
    const minUsdc = Number(entry.minUsdc ?? 2);
    const maxUsdc = Number(entry.maxUsdc ?? 12);
    markets.push({
      market: pk,
      targetYesProb: Math.min(Math.max(Number(entry.targetYesProb ?? 0.5), 0.01), 0.99),
      tradesPerTrader: Math.max(0, Math.floor(Number(entry.tradesPerTrader ?? 3))),
      minUsdc: Math.min(minUsdc, maxUsdc),
      maxUsdc: Math.max(minUsdc, maxUsdc),
    });
  }
  return { markets };
}

// One entry per (market, trader, trade), amounts randomized, whole plan
// shuffled so traders and markets interleave like organic flow.
function buildPlan(config, nTraders) {
  const plan = [];
  for (const cfg of config.markets) {
    for (let t = 0; t < nTraders; t++) {
      for (let i = 0; i < cfg.tradesPerTrader; i++) {
        plan.push({ cfg, traderIdx: t, amountUsdc: round2(cfg.minUsdc + Math.random() * (cfg.maxUsdc - cfg.minUsdc)) });
      }
    }
  }
  for (let i = plan.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [plan[i], plan[j]] = [plan[j], plan[i]];
  }
  return plan;
}

// Bias: mostly trade in the direction that pushes the YES price toward the
// target; the rest go the other way (two-sided flow looks real, and the
// correcting majority still wins the drift over a full pass).
function decideSide(price, target) {
  const correcting = price < target ? "yes" : "no";
  if (Math.random() < BIAS) return correcting;
  return correcting === "yes" ? "no" : "yes";
}

function clientFor(conn, kp) {
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  return PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
}

// ---------------------------------------------------------------------------
// Execution. Market state is re-read before every trade: reserves move with
// each swap, and stale reserves over-promise (SlippageExceeded 6007).
// ---------------------------------------------------------------------------

async function runPlan({ conn, kps, clients, plan, balances, dryRun }) {
  const stats = { sent: 0, planned: 0, skipped: 0, failed: 0, spent: 0 };
  const deadMarkets = new Set(); // resolved / expired / missing — checked once

  for (const step of plan) {
    const { cfg, traderIdx } = step;
    const kp = kps[traderIdx];
    const tag = `T${traderIdx} ${kp.publicKey.toBase58().slice(0, 8)}…`;
    const mkey = cfg.market.toBase58();

    if (deadMarkets.has(mkey)) {
      stats.skipped++;
      continue;
    }

    let m;
    try {
      m = await clients[traderIdx].fetchMarket(cfg.market);
    } catch (e) {
      console.log(`skip     ${tag} market ${mkey} fetch failed (${e.message})`);
      stats.skipped++;
      continue;
    }
    if (!m) {
      console.log(`skip     market ${mkey} not found on-chain`);
      deadMarkets.add(mkey);
      stats.skipped++;
      continue;
    }
    if (m.winningSide !== 0) {
      console.log(`skip     market ${mkey} already resolved (winningSide=${m.winningSide})`);
      deadMarkets.add(mkey);
      stats.skipped++;
      continue;
    }
    if (m.endTs.toNumber() <= Math.floor(Date.now() / 1000)) {
      console.log(`skip     market ${mkey} already ended`);
      deadMarkets.add(mkey);
      stats.skipped++;
      continue;
    }

    // Keep a 1 mUSDC dust buffer; shrink or skip if the trader can't cover it.
    const usable = balances[traderIdx] - 1;
    if (usable < cfg.minUsdc) {
      console.log(`skip     ${tag} balance ${balances[traderIdx].toFixed(2)} mUSDC below min trade ${cfg.minUsdc}`);
      stats.skipped++;
      continue;
    }
    const amountUsdc = round2(Math.min(step.amountUsdc, usable));
    const amountIn = Math.round(amountUsdc * 1e6); // swap takes RAW 6-dp units

    const state = marketState(m);
    const side = decideSide(state.price, cfg.targetYesProb);
    // Quote exactly like the quickstart: fee off the USDC leg, 1% slippage.
    const { output, priceAfter } = estimateSwapOutput(state.x, state.y, state.lEff, amountIn * FEE_FACTOR, side);
    const minOut = Math.floor(output * SLIPPAGE);
    const direction = side === "yes" ? "usdcToYes" : "usdcToNo";
    const desc =
      `${tag} buy ${side.toUpperCase()} ${amountUsdc.toFixed(2)} mUSDC -> ~${(output / 1e6).toFixed(2)} ${side.toUpperCase()} ` +
      `(minOut ${(minOut / 1e6).toFixed(2)}) · market ${mkey.slice(0, 8)}… YES ${(state.price * 100).toFixed(1)}% -> ~${(priceAfter * 100).toFixed(1)}% (target ${(cfg.targetYesProb * 100).toFixed(0)}%)`;

    if (dryRun) {
      console.log(`plan     ${desc}`);
      stats.planned++;
      stats.spent += amountUsdc;
      balances[traderIdx] -= amountUsdc; // simulated, so later steps see the drawdown
      continue;
    }

    try {
      const sig = await clients[traderIdx].send.swap(cfg.market, direction, amountIn, minOut);
      await confirmPoll(conn, sig); // send.* already confirms; this is a cheap post-check
      console.log(`trade    ${desc} · tx ${sig}`);
      fs.appendFileSync(
        TRADES_LOG,
        JSON.stringify({ ts: new Date().toISOString(), trader: kp.publicKey.toBase58(), market: mkey, side, amountUsdc, sig }) + "\n",
      );
      stats.sent++;
      stats.spent += amountUsdc;
      balances[traderIdx] -= amountUsdc;
    } catch (e) {
      console.log(`fail     ${tag} swap ${direction} ${amountUsdc} mUSDC on ${mkey.slice(0, 8)}… (${e.message.split("\n")[0]})`);
      stats.failed++;
    }
    await sleep(TRADE_PAUSE_MS);
  }
  return stats;
}

// ---------------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  // --once accepted for explicitness; a single pass is the only mode.
  const cfgIdx = args.indexOf("--config");
  const configPath = cfgIdx >= 0 ? args[cfgIdx + 1] : path.join(__dirname, "seed.config.json");

  if (!dryRun && process.env.SEED_CONFIRM !== "1") {
    console.error("refusing to send trades: live mode requires SEED_CONFIRM=1 (or pass --dry-run to only plan).");
    process.exit(1);
  }
  console.log(`mode     ${dryRun ? "DRY-RUN (no swaps will be sent)" : "LIVE (single pass)"}`);

  const conn = new Connection(RPC, "confirmed");
  const kps = loadOrCreateFarm();
  const config = loadConfig(configPath);
  console.log(`config   ${config.markets.length} market(s) configured`);

  // Funding pass (runs in dry-run too: faucet claims are just test mUSDC,
  // and the farm needs to be funded before any live run can work).
  const balances = [];
  for (let i = 0; i < kps.length; i++) {
    const { balance } = await ensureFunded(conn, kps[i]);
    const sol = await solBalance(conn, kps[i].publicKey);
    balances.push(balance);
    console.log(
      `trader   T${i} ${kps[i].publicKey.toBase58()} · ${balance.toFixed(2)} mUSDC · ${sol.toFixed(4)} SOL` +
        (sol < 0.01 ? "  <-- low SOL: needs a little devnet SOL for fees before a live run" : ""),
    );
    await sleep(300);
  }

  const plan = buildPlan(config, kps.length);
  const total = plan.reduce((s, p) => s + p.amountUsdc, 0);
  console.log(`plan     ${plan.length} trades · total planned spend ${total.toFixed(2)} mUSDC (hard cap ${HARD_CAP_USDC})`);
  if (total > HARD_CAP_USDC) {
    console.error(`plan exceeds the hard cap (${total.toFixed(2)} > ${HARD_CAP_USDC} mUSDC) — aborting before any trade.`);
    process.exit(1);
  }
  if (plan.length === 0) {
    console.log("plan     nothing to do (no markets configured)");
    return;
  }

  const clients = kps.map((kp) => clientFor(conn, kp));
  const stats = await runPlan({ conn, kps, clients, plan, balances, dryRun });
  console.log(
    `done     ${dryRun ? `planned ${stats.planned}` : `sent ${stats.sent}`} · skipped ${stats.skipped} · failed ${stats.failed} · spend ${stats.spent.toFixed(2)} mUSDC`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
