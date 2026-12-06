// OddsOn keeper — Pyth-attested auto-resolver for pm-AMM price markets.
//
// pm-AMM resolves markets manually: after a market ends, its creator authority
// must call resolveMarket with the winning side. The pm-AMM docs list that
// centralised, manual resolution as the protocol's limitation #1. This keeper
// removes the human from the loop for PRICE markets ("SOL >= $X at time T?"):
// when a registered market passes its endTs, the keeper fetches the Pyth price
// print for the market's feed at endTs from Hermes, decides the side, and
// signs resolveMarket with the builder wallet (the markets' authority),
// logging the Pyth price + publish time as the evidence trail.
//
//   node keeper.cjs                 poll every 30 s, resolving for real
//   node keeper.cjs --once          a single pass, then exit
//   node keeper.cjs --once --dry-run
//                                   decide + print evidence, never resolve
//   node keeper.cjs --registry other.json --interval 60
//
// Env: RPC_URL, WALLET (default ../quickstart/devnet-wallet.json),
//      HERMES_URL (default https://hermes.pyth.network),
//      PYTH_API_KEY (Hermes now requires an API key: sent as
//      `Authorization: Bearer <key>` when set).
//
// CommonJS on purpose: @anchor-lang/core is CJS, so the SDK's ESM build fails
// under raw Node. Node network calls on the build VM need
// NODE_USE_ENV_PROXY=1. Confirmation is HTTP polling (confirmPoll) because
// websocket subscriptions are broken behind that proxy.

const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");

const RPC = process.env.RPC_URL || "https://api.devnet.solana.com";
const HERMES = (process.env.HERMES_URL || "https://hermes.pyth.network").replace(/\/$/, "");
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"); // devnet mUSDC, 6 dp
const WALLET_FILE =
  process.env.WALLET || path.join(__dirname, "..", "quickstart", "devnet-wallet.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toISOString();
const log = (...a) => console.log(`[${ts()}]`, ...a);

// ---------------------------------------------------------------- flags ----
function parseArgs(argv) {
  const opts = {
    once: false,
    dryRun: false,
    intervalSecs: 30,
    registry: path.join(__dirname, "price-markets.json"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--once") opts.once = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--registry") opts.registry = path.resolve(argv[++i]);
    else if (a === "--interval") opts.intervalSecs = Number(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log(
        "usage: node keeper.cjs [--once] [--dry-run] [--registry <file>] [--interval <secs>]",
      );
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  if (!Number.isFinite(opts.intervalSecs) || opts.intervalSecs < 5) {
    console.error("--interval must be a number of seconds >= 5");
    process.exit(2);
  }
  return opts;
}

// ------------------------------------------------------- confirmation ------
// Poll-based confirmation, copied from quickstart/index.cjs: websocket
// subscriptions are broken behind this VM's proxy (EPROTO), so confirm over
// HTTP instead.
async function confirmPoll(conn, sig, timeoutMs = 90000) {
  const start = Date.now();
  for (;;) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st) {
      if (st.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err)}`);
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")
        return st;
    }
    if (Date.now() - start > timeoutMs)
      throw new Error(`tx ${sig} not confirmed in ${timeoutMs}ms`);
    await sleep(2000);
  }
}

// ------------------------------------------------------------- wallet ------
function loadWallet() {
  if (!fs.existsSync(WALLET_FILE)) {
    throw new Error(
      `builder wallet not found at ${WALLET_FILE} (set WALLET=<path to keypair json>)`,
    );
  }
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(WALLET_FILE, "utf8"))));
}

// ----------------------------------------------------------- registry ------
function loadRegistry(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(`cannot read registry ${file}: ${e.message}`);
  }
  let entries;
  try {
    entries = JSON.parse(raw);
  } catch (e) {
    throw new Error(`registry ${file} is not valid JSON: ${e.message}`);
  }
  if (!Array.isArray(entries)) throw new Error(`registry ${file} must be a JSON array`);
  entries.forEach((e, i) => validateEntry(e, i, file));
  return entries;
}

function validateEntry(e, i, file) {
  const bad = (msg) => {
    throw new Error(`registry ${file} entry ${i}: ${msg}`);
  };
  if (!e || typeof e !== "object") bad("not an object");
  try {
    new PublicKey(e.market);
  } catch {
    bad(`market is not a valid pubkey: ${e.market}`);
  }
  if (typeof e.feedId !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(e.feedId))
    bad(`feedId must be a 0x-prefixed 32-byte hex id: ${e.feedId}`);
  if (typeof e.thresholdUsd !== "number" || !(e.thresholdUsd > 0))
    bad(`thresholdUsd must be a positive number: ${e.thresholdUsd}`);
  if (!Number.isInteger(e.endTs) || e.endTs <= 0)
    bad(`endTs must be a unix timestamp in seconds: ${e.endTs}`);
}

// -------------------------------------------------------------- Hermes -----
// Hermes v2 timestamp endpoint: GET /v2/updates/price/{publish_time} returns
// the first price update with publish_time >= the requested timestamp.
// Feed ids go in `ids[]` exactly as registered (0x-prefixed hex), and
// `parsed=true` makes Hermes include the decoded price next to the binary
// update. Parsed price USD value = price * 10^expo (expo is negative).
function hermesUrl(feedId, atTs) {
  return `${HERMES}/v2/updates/price/${atTs}?ids[]=${feedId}&encoding=hex&parsed=true`;
}

async function fetchPythPriceAt(feedId, atTs) {
  const url = hermesUrl(feedId, atTs);
  const headers = { accept: "application/json" };
  if (process.env.PYTH_API_KEY) headers.authorization = `Bearer ${process.env.PYTH_API_KEY}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Hermes ${res.status} (${body}). Hermes price endpoints now require an API key: ` +
          `get one at https://app.pyth.com and re-run with PYTH_API_KEY=<key>.`,
      );
    }
    throw new Error(`Hermes ${res.status} for ${url}: ${body}`);
  }
  const json = await res.json();
  const parsed = json && json.parsed;
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`Hermes returned no parsed price update for feed ${feedId} at ${atTs}`);
  }
  const want = feedId.replace(/^0x/i, "").toLowerCase();
  const hit = parsed.find((p) => (p.id || "").toLowerCase() === want) || parsed[0];
  const priceUsd = Number(hit.price.price) * 10 ** hit.price.expo;
  const confUsd = Number(hit.price.conf) * 10 ** hit.price.expo;
  return {
    priceUsd,
    confUsd,
    publishTime: hit.price.publish_time,
    feedId: `0x${hit.id}`,
  };
}

// ------------------------------------------------- fallback price source --
// CoinGecko's free API needs no key but only serves the CURRENT price, so it
// is used only when no Pyth key is configured: the keeper polls frequently,
// so the first check after a market closes observes a price within seconds
// of the close. When COINGECKO_API_KEY is set (Analyst plan, granted for the
// Superteam Long Tail hackathon), the same call goes to the Pro endpoint
// with the key header instead. The evidence string records the source and
// observation time either way.
async function fetchCoinGeckoPrice(coingeckoId) {
  const apiKey = process.env.COINGECKO_API_KEY;
  const base = apiKey
    ? "https://pro-api.coingecko.com/api/v3"
    : "https://api.coingecko.com/api/v3";
  const url = `${base}/simple/price?ids=${encodeURIComponent(coingeckoId)}&vs_currencies=usd`;
  const headers = { accept: "application/json" };
  if (apiKey) headers["x-cg-pro-api-key"] = apiKey;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`CoinGecko ${res.status} for ${url}`);
  const json = await res.json();
  const priceUsd = Number(json?.[coingeckoId]?.usd);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new Error(`CoinGecko returned no USD price for ${coingeckoId}`);
  }
  return {
    priceUsd,
    confUsd: 0,
    publishTime: Math.floor(Date.now() / 1000),
    feedId: `coingecko:${coingeckoId}`,
    source: apiKey ? "coingecko-pro" : "coingecko",
  };
}

async function fetchPriceEvidence(entry) {
  if (process.env.PYTH_API_KEY) {
    const ev = await fetchPythPriceAt(entry.feedId, entry.endTs);
    return { ...ev, source: "pyth" };
  }
  if (entry.coingeckoId) {
    const via = process.env.COINGECKO_API_KEY
      ? "using the CoinGecko Pro (Analyst) API"
      : "using the CoinGecko fallback (current price at first check after close)";
    log(`no PYTH_API_KEY set — ${via}`);
    return fetchCoinGeckoPrice(entry.coingeckoId);
  }
  // No key and no fallback configured: let the Pyth call throw its
  // explanatory 401 error.
  const ev = await fetchPythPriceAt(entry.feedId, entry.endTs);
  return { ...ev, source: "pyth" };
}

// ------------------------------------------------------------ resolving ----
async function processEntry(client, conn, authority, entry, { dryRun }) {
  const market = new PublicKey(entry.market);
  const label = `${entry.asset} >= $${entry.thresholdUsd} @ ${entry.endTs} (${entry.market})`;

  let m;
  try {
    m = await client.fetchMarket(market);
  } catch (e) {
    // fetchMarket returns null for a missing account but THROWS
    // ("Invalid account discriminator") when the account exists and is not
    // a pm-AMM market. Either way there is nothing here to resolve.
    log(`skip ${label}: cannot fetch as a pm-AMM market (${e.message})`);
    return;
  }
  if (!m) {
    log(`skip ${label}: market account not found on devnet`);
    return;
  }
  // winningSide: 0 = open, 1 = YES, 2 = NO (also mirrored by `resolved`).
  if (m.winningSide !== 0 || m.resolved) {
    log(`skip ${label}: already resolved (winningSide=${m.winningSide})`);
    return;
  }
  if (!m.authority.equals(authority.publicKey)) {
    log(
      `skip ${label}: builder wallet ${authority.publicKey.toBase58()} is not this market's ` +
        `authority (${m.authority.toBase58()}); only the authority can resolve it`,
    );
    return;
  }
  const onChainEnd = m.endTs.toNumber();
  if (onChainEnd !== entry.endTs) {
    log(
      `warn ${label}: registry endTs ${entry.endTs} != on-chain endTs ${onChainEnd}; ` +
        `using the registry endTs for the price print`,
    );
  }
  const now = Math.floor(Date.now() / 1000);
  if (now < entry.endTs) {
    log(`skip ${label}: not ended yet (${entry.endTs - now}s to go)`);
    return;
  }

  const ev = await fetchPriceEvidence(entry);
  const side = ev.priceUsd >= entry.thresholdUsd ? "yes" : "no";
  const evidence =
    ev.source === "pyth"
      ? `Pyth ${entry.asset}/USD @ endTs ${entry.endTs}: $${ev.priceUsd.toFixed(4)} ` +
        `± $${ev.confUsd.toFixed(4)} (feed ${ev.feedId}, publish_time ${ev.publishTime}) ` +
        `vs threshold $${entry.thresholdUsd} -> ${side.toUpperCase()}`
      : `CoinGecko${ev.source === "coingecko-pro" ? " (Analyst/Pro API)" : ""} ${entry.asset}/USD observed at ${ev.publishTime} (first keeper check after close @ ${entry.endTs}): ` +
        `$${ev.priceUsd.toFixed(4)} vs threshold $${entry.thresholdUsd} -> ${side.toUpperCase()}`;
  log(`decision ${label}: ${evidence}`);

  if (dryRun) {
    log(`[dry-run] would call send.resolveMarket(${entry.market}, "${side}") — not sent`);
    return;
  }
  const sig = await client.send.resolveMarket(market, side);
  await confirmPoll(conn, sig);
  log(`resolved ${label}: tx ${sig} | evidence: ${evidence}`);
}

async function runPass(client, conn, authority, opts) {
  const entries = loadRegistry(opts.registry);
  if (entries.length === 0) {
    log(`registry ${opts.registry} is empty — no price markets to watch, nothing to do`);
    return;
  }
  log(`pass: ${entries.length} registered price market(s)${opts.dryRun ? " [dry-run]" : ""}`);
  for (const entry of entries) {
    try {
      await processEntry(client, conn, authority, entry, opts);
    } catch (e) {
      // One bad entry (RPC hiccup, Hermes error) must not kill the keeper.
      log(`error processing ${entry.market}: ${e.message}`);
    }
  }
}

// ---------------------------------------------------------------- main -----
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const kp = loadWallet();
  const conn = new Connection(RPC, "confirmed");
  // Anchor's send.* confirms over a websocket, which is broken through this
  // VM's proxy (EPROTO) — every landed tx would report a 30s timeout error.
  // Replace confirmation with HTTP polling on getSignatureStatuses.
  conn.confirmTransaction = async (strategy) => {
    const sig = typeof strategy === "string" ? strategy : strategy.signature;
    await confirmPoll(conn, sig);
    return { context: { slot: 0 }, value: { err: null } };
  };
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  log(
    `keeper up: authority ${kp.publicKey.toBase58()} · rpc ${RPC} · registry ${opts.registry}` +
      `${opts.dryRun ? " · DRY-RUN" : ""}${opts.once ? " · single pass" : ` · every ${opts.intervalSecs}s`}`,
  );

  if (opts.once) {
    await runPass(client, conn, kp, opts);
    log("single pass complete, exiting");
    return;
  }
  for (;;) {
    try {
      await runPass(client, conn, kp, opts);
    } catch (e) {
      log(`pass failed: ${e.message}`);
    }
    await sleep(opts.intervalSecs * 1000);
  }
}

main().catch((e) => {
  console.error(`[${ts()}] fatal: ${e.message}`);
  process.exit(1);
});
