import { useCallback, useEffect, useRef, useState } from "react";

export type PriceAsset = "solana" | "bitcoin";

export interface LivePrice {
  id: PriceAsset;
  label: string;
  symbol: string;
  usd: number;
  change24h: number | null;
}

// Free public endpoint — no key. The Pro (Analyst) key is only ever used by
// the keeper, server-side; it must never be shipped in this front-end code.
const FREE_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_24hr_change=true";

// The free endpoint rate-limits hard (HTTP 429) on shared IPs, which left
// first-time visitors staring at an error with no prices and no create
// button. Resilience, in order: (1) last good CoinGecko response cached in
// localStorage, shown immediately and kept on failure; (2) if CoinGecko is
// rate-limited and there is no cache, a clearly-labeled fallback source so
// the panel still works; (3) backoff instead of hammering every 60s.
const CACHE_KEY = "oddson.livePrices.v1";
const FALLBACK_URL = "https://api.coincap.io/v2/assets?ids=solana,bitcoin";

type Source = "coingecko" | "cache" | "fallback";

interface CachedPrices {
  rows: LivePrice[];
  savedAt: number;
}

function readCache(): CachedPrices | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedPrices;
    if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) return null;
    if (!parsed.rows.every((r) => Number.isFinite(r.usd) && r.usd > 0)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(rows: LivePrice[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ rows, savedAt: Date.now() }));
  } catch {
    // Storage unavailable (private mode etc.) — cache is best-effort only.
  }
}

async function fetchCoinGecko(): Promise<LivePrice[]> {
  const res = await fetch(FREE_URL);
  if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
  const json = await res.json();
  const rows: LivePrice[] = (["solana", "bitcoin"] as const)
    .map((id) => ({
      id,
      label: id === "solana" ? "Solana" : "Bitcoin",
      symbol: id === "solana" ? "SOL" : "BTC",
      usd: Number(json?.[id]?.usd),
      change24h:
        typeof json?.[id]?.usd_24h_change === "number" ? json[id].usd_24h_change : null,
    }))
    .filter((r) => Number.isFinite(r.usd) && r.usd > 0);
  if (rows.length === 0) throw new Error("CoinGecko returned no prices");
  return rows;
}

async function fetchFallback(): Promise<LivePrice[]> {
  const res = await fetch(FALLBACK_URL);
  if (!res.ok) throw new Error(`Fallback ${res.status}`);
  const json = await res.json();
  const byId = new Map<string, { priceUsd?: string; changePercent24Hr?: string }>(
    (Array.isArray(json?.data) ? json.data : []).map(
      (d: { id: string; priceUsd?: string; changePercent24Hr?: string }) => [d.id, d],
    ),
  );
  const rows: LivePrice[] = (["solana", "bitcoin"] as const)
    .map((id) => {
      const d = byId.get(id);
      const change = Number(d?.changePercent24Hr);
      return {
        id,
        label: id === "solana" ? "Solana" : "Bitcoin",
        symbol: id === "solana" ? "SOL" : "BTC",
        usd: Number(d?.priceUsd),
        change24h: Number.isFinite(change) ? change : null,
      };
    })
    .filter((r) => Number.isFinite(r.usd) && r.usd > 0);
  if (rows.length === 0) throw new Error("Fallback returned no prices");
  return rows;
}

export function formatStrike(price: number): string {
  if (price >= 1000) return Math.round(price).toLocaleString("en-US");
  if (price >= 100) return price.toFixed(0);
  return price.toFixed(2);
}

export function LivePrices({
  onCreatePriceMarket,
}: {
  onCreatePriceMarket: (asset: LivePrice) => void;
}) {
  const [prices, setPrices] = useState<LivePrice[] | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const failures = useRef(0);

  const load = useCallback(async () => {
    try {
      const rows = await fetchCoinGecko();
      failures.current = 0;
      writeCache(rows);
      setPrices(rows);
      setSource("coingecko");
      setError(null);
      setUpdatedAt(new Date());
      return;
    } catch (e) {
      failures.current += 1;
      const message = e instanceof Error ? e.message : String(e);
      const cached = readCache();
      if (cached) {
        setPrices(cached.rows);
        setSource("cache");
        setUpdatedAt(new Date(cached.savedAt));
        setError(`${message} — showing last saved prices, retrying automatically.`);
        return;
      }
      try {
        const rows = await fetchFallback();
        setPrices(rows);
        setSource("fallback");
        setUpdatedAt(new Date());
        setError(`${message} — showing fallback prices until CoinGecko recovers.`);
      } catch {
        setError(message);
      }
    }
  }, []);

  useEffect(() => {
    const cached = readCache();
    if (cached) {
      setPrices(cached.rows);
      setSource("cache");
      setUpdatedAt(new Date(cached.savedAt));
    }
    void load();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const delay = Math.min(60_000 * 2 ** failures.current, 300_000);
      timer = setTimeout(() => {
        if (cancelled) return;
        if (!document.hidden) void load();
        tick();
      }, delay);
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [load]);

  return (
    <section>
      <div className="row">
        <h2>Live prices</h2>
        <button className="link" onClick={() => void load()}>
          Refresh
        </button>
      </div>
      {error && <p className="error">Couldn’t load live prices: {error}</p>}
      {prices === null && !error && <p className="muted">Loading live prices…</p>}
      {prices && (
        <div className="grid">
          {prices.map((p) => (
            <div key={p.id} className="card">
              <span className="card-title">
                {p.label} ({p.symbol})
              </span>
              <span className="card-price">${formatStrike(p.usd)}</span>
              <span className="muted">
                {p.change24h === null
                  ? "24h change unavailable"
                  : `24h ${p.change24h >= 0 ? "+" : ""}${p.change24h.toFixed(2)}%`}
              </span>
              <button onClick={() => onCreatePriceMarket(p)}>
                Create market at this price
              </button>
            </div>
          ))}
        </div>
      )}
      <p className="muted small">
        Prices by{" "}
        <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">
          CoinGecko
        </a>
        {source === "fallback" ? " (fallback source while CoinGecko is rate-limited)" : ""}
        {source === "cache" ? " (last saved)" : ""}
        {updatedAt ? ` · updated ${updatedAt.toLocaleTimeString()}` : ""}. One tap turns a live
        price into a price market — the keeper settles it from CoinGecko when it closes.
      </p>
    </section>
  );
}
