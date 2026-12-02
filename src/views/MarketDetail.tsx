import { useEffect, useMemo, useState } from "react";
import { estimateSwapOutput } from "@pm-amm/sdk/math";
import { MUSDC_DECIMALS, SLIPPAGE_FACTOR, SWAP_FEE_FACTOR } from "../config";
import { useWallet } from "../state/wallet";
import { marketState, timeLeft, tokenBalance } from "../lib/pmamm";
import type { MarketRow } from "./Markets";
import { LiquiditySection } from "./Liquidity";
import { BetVaultSection } from "./BetVaults";

export function MarketDetail({ row, onBack }: { row: MarketRow; onBack: () => void }) {
  const { client, connection, keypair, musdc, refreshBalances } = useWallet();
  const [account, setAccount] = useState(row.account);
  const [amount, setAmount] = useState("5");
  const [busy, setBusy] = useState<"yes" | "no" | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [yesHeld, setYesHeld] = useState(0);
  const [noHeld, setNoHeld] = useState(0);

  const st = useMemo(() => marketState(account), [account]);
  const amountNum = Math.max(0, Number(amount) || 0);
  const amountRaw = Math.round(amountNum * 10 ** MUSDC_DECIMALS);

  // Quote both sides exactly the way the proven quickstart does: the 2% fee
  // comes off the USDC leg, and we accept 1% slippage below the estimate.
  const quote = useMemo(() => {
    if (amountRaw <= 0) return null;
    const q = (side: "yes" | "no") =>
      estimateSwapOutput(st.reserveYes, st.reserveNo, st.lEff, amountRaw * SWAP_FEE_FACTOR, side);
    return { yes: q("yes"), no: q("no") };
  }, [amountRaw, st]);

  const refresh = async () => {
    const fresh = await client.fetchMarket(row.pda);
    if (fresh) setAccount(fresh);
    const [y, n] = await Promise.all([
      tokenBalance(connection, client.yesMint(row.pda), keypair.publicKey),
      tokenBalance(connection, client.noMint(row.pda), keypair.publicKey),
    ]);
    setYesHeld(y);
    setNoHeld(n);
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.pda]);

  const buy = async (side: "yes" | "no") => {
    if (!quote) return;
    setBusy(side);
    setError(null);
    setStatus(null);
    try {
      const est = side === "yes" ? quote.yes : quote.no;
      const minOut = Math.floor(est.output * SLIPPAGE_FACTOR);
      // send.swap takes RAW 6-dp amounts (unlike most send.* helpers).
      const sig = await client.send.swap(
        row.pda,
        side === "yes" ? "usdcToYes" : "usdcToNo",
        amountRaw,
        minOut,
      );
      setStatus(`Done! Transaction ${sig.slice(0, 8)}…`);
      await refresh();
      await refreshBalances();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section>
      <button className="link" onClick={onBack}>
        ← All markets
      </button>
      <h2>{row.name}</h2>
      <p className="big-price">{Math.round(st.price * 100)}¢</p>
      <p className="muted">
        Chance YES wins · {timeLeft(st.endTs)} · you hold {yesHeld.toFixed(2)} YES and{" "}
        {noHeld.toFixed(2)} NO
      </p>

      <div className="panel">
        <label>
          Amount (test dollars)
          <input
            type="number"
            min="0"
            step="0.5"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <p className="muted">
          Your balance: {musdc === null ? "…" : `${musdc.toFixed(2)} test dollars`}
        </p>
        <div className="row">
          <button className="yes" onClick={() => void buy("yes")} disabled={busy !== null || !quote}>
            {busy === "yes" ? "Buying…" : `Buy YES${quote ? ` · get ≈ ${(quote.yes.output / 10 ** MUSDC_DECIMALS).toFixed(2)}` : ""}`}
          </button>
          <button className="no" onClick={() => void buy("no")} disabled={busy !== null || !quote}>
            {busy === "no" ? "Buying…" : `Buy NO${quote ? ` · get ≈ ${(quote.no.output / 10 ** MUSDC_DECIMALS).toFixed(2)}` : ""}`}
          </button>
        </div>
        <p className="muted small">
          Each YES or NO pays out 1 test dollar if that side wins. Prices move as people trade.
        </p>
        {status && <p className="ok">{status}</p>}
        {error && <p className="error">{error}</p>}
      </div>

      <LiquiditySection marketPda={row.pda} market={account} onChanged={refresh} />

      <BetVaultSection
        marketPda={row.pda}
        marketName={row.name}
        marketEndTs={st.endTs}
        marketResolved={account.resolved}
        onChanged={refresh}
      />
    </section>
  );
}
