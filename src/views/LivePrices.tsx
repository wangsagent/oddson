import { useCallback, useEffect, useState } from "react";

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
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    try {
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
      setPrices(rows);
      setError(null);
      setUpdatedAt(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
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
        {updatedAt ? ` · updated ${updatedAt.toLocaleTimeString()}` : ""}. One tap turns a live
        price into a price market — the keeper settles it from CoinGecko when it closes.
      </p>
    </section>
  );
}
