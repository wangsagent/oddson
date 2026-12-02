import { useCallback, useEffect, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { decodeName } from "@pm-amm/sdk";
import { useWallet } from "../state/wallet";
import { timeLeft } from "../lib/pmamm";

interface Position {
  pda: PublicKey;
  name: string;
  yes: number;
  no: number;
  resolved: boolean;
  winningSide: number; // 0 = open, 1 = YES, 2 = NO
  endTs: number;
  claimable: number; // winning tokens held, 1 test dollar each
}

export function Portfolio() {
  const { client, connection, keypair, refreshBalances } = useWallet();
  const [positions, setPositions] = useState<Position[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const all = await client.fetchAllMarkets(443);
      // ONE call for every token account the wallet owns. (The old version
      // fired two RPC calls per market — hundreds of concurrent requests —
      // and the public RPC's rate limit silently zeroed real balances.)
      const tokenAccounts = await connection.getParsedTokenAccountsByOwner(
        keypair.publicKey,
        { programId: TOKEN_PROGRAM_ID },
      );
      const byMint = new Map<string, number>();
      for (const { account } of tokenAccounts.value) {
        const info = (account.data as { parsed?: { info?: { mint?: string; tokenAmount?: { uiAmount?: number | null } } } }).parsed?.info;
        if (info?.mint) byMint.set(info.mint, Number(info.tokenAmount?.uiAmount ?? 0));
      }
      const rows = await Promise.all(
        all.map(async ({ publicKey, account }) => {
          const yes = byMint.get(client.yesMint(publicKey).toBase58()) ?? 0;
          const no = byMint.get(client.noMint(publicKey).toBase58()) ?? 0;
          if (yes <= 0 && no <= 0) return null;
          const claimable = account.resolved
            ? account.winningSide === 1
              ? yes
              : account.winningSide === 2
                ? no
                : 0
            : 0;
          return {
            pda: publicKey,
            name: decodeName(account.name) || "Untitled market",
            yes,
            no,
            resolved: account.resolved,
            winningSide: account.winningSide,
            endTs: account.endTs.toNumber(),
            claimable,
          } satisfies Position;
        }),
      );
      setPositions(rows.filter((r): r is Position => r !== null));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [client, connection, keypair]);

  useEffect(() => {
    void load();
  }, [load]);

  const claim = async (p: Position) => {
    setClaiming(p.pda.toBase58());
    setStatus(null);
    setError(null);
    try {
      // Burns both sides and pays 1 test dollar per winning token.
      await client.send.claimWinnings(p.pda);
      setStatus(`Claimed ${p.claimable.toFixed(2)} test dollars from “${p.name}”.`);
      await load();
      await refreshBalances();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setClaiming(null);
    }
  };

  return (
    <section>
      <div className="row">
        <h2>Your positions</h2>
        <button onClick={() => void load()} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {status && <p className="ok">{status}</p>}
      {!loading && positions.length === 0 && (
        <p className="muted">You don’t hold any YES or NO yet. Pick a market and make a call!</p>
      )}
      <div className="list">
        {positions.map((p) => (
          <div key={p.pda.toBase58()} className="list-item">
            <div>
              <strong>{p.name}</strong>
              <div className="muted">
                {p.yes.toFixed(2)} YES · {p.no.toFixed(2)} NO ·{" "}
                {p.resolved
                  ? p.winningSide === 1
                    ? "YES won"
                    : p.winningSide === 2
                      ? "NO won"
                      : "resolved"
                  : timeLeft(p.endTs)}
              </div>
            </div>
            {p.claimable > 0 && (
              <button onClick={() => void claim(p)} disabled={claiming !== null}>
                {claiming === p.pda.toBase58()
                  ? "Claiming…"
                  : `Claim ${p.claimable.toFixed(2)} test dollars`}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
