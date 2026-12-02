import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { decodeName, type GroupMarketAccount, type MarketAccount } from "@pm-amm/sdk";
import { sumProbabilities } from "@pm-amm/sdk/math";
import { useWallet } from "../state/wallet";
import { isLive, marketState, timeLeft } from "../lib/pmamm";

export interface MarketRow {
  pda: PublicKey;
  account: MarketAccount;
  name: string;
  price: number;
  endTs: number;
  /** GroupMarket PDA this market is a leg of, or PublicKey.default if standalone. */
  group: PublicKey;
}

/** A multi-outcome market: several binary legs under one GroupMarket account. */
export interface MarketGroup {
  pda: PublicKey;
  name: string;
  legs: MarketRow[];
  endTs: number;
}

export function useMarkets() {
  const { client } = useWallet();
  const [markets, setMarkets] = useState<MarketRow[]>([]);
  const [groups, setGroups] = useState<MarketGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const all = await client.fetchAllMarkets(443);
      const rows: MarketRow[] = all
        .filter(({ account }) => isLive(account))
        .map(({ publicKey, account }) => {
          const st = marketState(account);
          return {
            pda: publicKey,
            account,
            name: decodeName(account.name) || "Untitled market",
            price: st.price,
            endTs: st.endTs,
            group: account.group,
          };
        })
        .sort((a, b) => a.endTs - b.endTs);

      // Group membership is on the market account itself (`account.group`,
      // PublicKey.default = standalone). Fetch each referenced GroupMarket
      // once for its name and leg ordering; legs whose group can't be read
      // fall back to the standalone list rather than disappearing.
      const groupPdas = [
        ...new Map(
          rows
            .filter((r) => !r.group.equals(PublicKey.default))
            .map((r) => [r.group.toBase58(), r.group] as const),
        ).values(),
      ];
      const groupAccounts = new Map<string, GroupMarketAccount>();
      await Promise.all(
        groupPdas.map(async (pda) => {
          const g = await client.fetchGroup(pda).catch(() => null);
          if (g) groupAccounts.set(pda.toBase58(), g);
        }),
      );

      const standalone: MarketRow[] = [];
      const byGroup = new Map<string, MarketRow[]>();
      for (const r of rows) {
        const key = r.group.toBase58();
        if (r.group.equals(PublicKey.default) || !groupAccounts.has(key)) {
          standalone.push(r);
        } else {
          const arr = byGroup.get(key) ?? [];
          arr.push(r);
          byGroup.set(key, arr);
        }
      }
      const grouped: MarketGroup[] = [...byGroup.entries()]
        .map(([key, legs]) => {
          const g = groupAccounts.get(key)!;
          const order = new Map(g.legs.map((p, i) => [p.toBase58(), i] as const));
          const sorted = [...legs].sort(
            (a, b) =>
              (order.get(a.pda.toBase58()) ?? Number.MAX_SAFE_INTEGER) -
              (order.get(b.pda.toBase58()) ?? Number.MAX_SAFE_INTEGER),
          );
          return {
            pda: new PublicKey(key),
            name: decodeName(g.name) || "Multi-outcome market",
            legs: sorted,
            endTs: Math.min(...sorted.map((l) => l.endTs)),
          };
        })
        .sort((a, b) => a.endTs - b.endTs);

      setMarkets(standalone);
      setGroups(grouped);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  return { markets, groups, loading, error, reload: load };
}

export function MarketsView({ onOpen }: { onOpen: (row: MarketRow) => void }) {
  const { markets, groups, loading, error, reload } = useMarkets();

  return (
    <section>
      <div className="row">
        <h2>Live markets</h2>
        <button onClick={() => void reload()} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>
      {error && <p className="error">Couldn’t load markets: {error}</p>}
      {!loading && !error && markets.length === 0 && groups.length === 0 && (
        <p className="muted">No live markets right now. Create the first one!</p>
      )}
      <div className="grid">
        {markets.map((m) => (
          <button key={m.pda.toBase58()} className="card" onClick={() => onOpen(m)}>
            <span className="card-title">{m.name}</span>
            <span className="card-price">{Math.round(m.price * 100)}¢</span>
            <span className="muted">Chance YES wins · {timeLeft(m.endTs)}</span>
          </button>
        ))}
      </div>

      {groups.map((g) => (
        <div key={g.pda.toBase58()} className="group-block">
          <h3>{g.name}</h3>
          <p className="muted small">
            Multi-outcome market — exactly one of these wins, so the chances add up to
            about 100% (currently {Math.round(sumProbabilities(g.legs.map((l) => l.price)) * 100)}
            %). {timeLeft(g.endTs)}
          </p>
          <div className="list">
            {g.legs.map((leg) => (
              <button
                key={leg.pda.toBase58()}
                className="leg-row"
                onClick={() => onOpen(leg)}
              >
                <strong>{leg.name}</strong>
                <span>
                  {Math.round(leg.price * 100)}¢ · {timeLeft(leg.endTs)}
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
