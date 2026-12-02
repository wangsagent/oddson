import { useCallback, useEffect, useState } from "react";
import type { PublicKey } from "@solana/web3.js";
import { bn, type LpPositionAccount, type MarketAccount } from "@pm-amm/sdk";
import { useWallet } from "../state/wallet";
import { rawToHuman } from "../lib/pmamm";

/**
 * "Provide liquidity" panel for one market.
 *
 * SDK facts (verified in @pm-amm/sdk dist/index.d.ts + index.js):
 * - send.depositLiquidity(market, amountUsdc) takes HUMAN units (the SDK
 *   converts with toRaw internally).
 * - send.withdrawLiquidity(market, sharesToBurn) takes RAW LP shares, passed
 *   straight through — so partial withdrawals are computed from the position's
 *   raw `shares` BN (BigInt math, wrapped with the SDK's `bn()` helper).
 * - client.fetchLpPosition(market, owner) reads the burner's LpPosition.
 * - send.claimLpResiduals(market) mints the position's excess YES/NO.
 */
export function LiquiditySection({
  marketPda,
  market,
  onChanged,
}: {
  marketPda: PublicKey;
  market: MarketAccount;
  onChanged: () => Promise<void>;
}) {
  const { client, keypair, musdc, refreshBalances } = useWallet();
  const [position, setPosition] = useState<LpPositionAccount | null>(null);
  const [amount, setAmount] = useState("10");
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPosition(await client.fetchLpPosition(marketPda, keypair.publicKey));
    } catch {
      setPosition(null); // a failed read just hides the position block
    }
  }, [client, keypair, marketPda]);

  useEffect(() => {
    void load();
  }, [load]);

  const shares = position ? Number(position.shares.toString()) : 0;
  const totalShares = Number(market.totalLpShares.toString());
  const poolPct = position && totalShares > 0 ? (shares / totalShares) * 100 : 0;
  const deposited = position ? rawToHuman(position.collateralDeposited) : 0;
  const excessYes = position ? rawToHuman(position.excessYes) : 0;
  const excessNo = position ? rawToHuman(position.excessNo) : 0;
  const amountNum = Math.max(0, Number(amount) || 0);

  const run = async (key: string, fn: () => Promise<string>, done: string) => {
    setBusy(key);
    setError(null);
    setStatus(null);
    try {
      await fn();
      setStatus(done);
      await load();
      await onChanged();
      await refreshBalances();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const deposit = () =>
    run(
      "deposit",
      () => client.send.depositLiquidity(marketPda, amountNum),
      `Added ${amountNum.toFixed(2)} test dollars of liquidity.`,
    );

  const withdraw = (pct: number) => {
    if (!position) return;
    // Raw-share math in BigInt so big positions don't lose precision.
    const burnRaw = (BigInt(position.shares.toString()) * BigInt(pct)) / 100n;
    void run(
      `withdraw-${pct}`,
      () => client.send.withdrawLiquidity(marketPda, bn(burnRaw)),
      `Withdrew ${pct}% of your liquidity position.`,
    );
  };

  const collectExtras = () =>
    run(
      "extras",
      () => client.send.claimLpResiduals(marketPda),
      "Collected your extra YES/NO tokens.",
    );

  return (
    <div className="panel panel-gap">
      <h3>Provide liquidity</h3>
      <p className="muted small">
        Put test dollars into the pot that traders bet against. You earn a share of the
        trading fees, and you can take your liquidity back out — though what you get back
        depends on how the market has moved.
      </p>

      {position && shares > 0 ? (
        <p>
          You’ve put in <strong>{deposited.toFixed(2)}</strong> test dollars · you own{" "}
          <strong>{poolPct.toFixed(1)}%</strong> of this market’s liquidity.
        </p>
      ) : (
        <p className="muted">You’re not providing liquidity on this market yet.</p>
      )}

      {(excessYes > 0 || excessNo > 0) && (
        <div className="row">
          <span className="muted small">
            Waiting to collect: {excessYes.toFixed(2)} YES · {excessNo.toFixed(2)} NO
          </span>
          <button onClick={() => void collectExtras()} disabled={busy !== null}>
            {busy === "extras" ? "Collecting…" : "Collect"}
          </button>
        </div>
      )}

      <label>
        Add liquidity (test dollars)
        <input
          type="number"
          min="0"
          step="1"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <div className="row">
        <button onClick={() => void deposit()} disabled={busy !== null || amountNum <= 0}>
          {busy === "deposit" ? "Adding…" : "Add liquidity"}
        </button>
        {position && shares > 0 && (
          <>
            <span className="muted small">Take out:</span>
            {[25, 50, 100].map((pct) => (
              <button
                key={pct}
                onClick={() => withdraw(pct)}
                disabled={busy !== null}
              >
                {busy === `withdraw-${pct}` ? "Working…" : `${pct}%`}
              </button>
            ))}
          </>
        )}
      </div>
      {musdc !== null && (
        <p className="muted small">Your balance: {musdc.toFixed(2)} test dollars</p>
      )}
      {status && <p className="ok">{status}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
