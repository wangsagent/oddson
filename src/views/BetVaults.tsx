import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { decodeName, type BetVaultAccount, type Side } from "@pm-amm/sdk";
import { betPayout } from "@pm-amm/sdk/math";
import { useWallet } from "../state/wallet";
import { rawToHuman, timeLeft } from "../lib/pmamm";

/**
 * "Bet together" panel: bet vaults for this market's question.
 *
 * SDK facts (verified in @pm-amm/sdk dist/index.d.ts + index.js):
 * - A bet vault is a standalone pot ("winner takes the pot, the pot is the
 *   liquidity"): friends stake YES/NO during a commit window, then the vault
 *   LAUNCHES ITS OWN market seeded by the pot. A vault is therefore not
 *   attached to a pre-existing market — the only on-chain link is
 *   `vault.market`, the market the vault itself launched. Vaults are matched
 *   to this page by (a) launched market == this market, or (b) still
 *   collecting stakes and carrying this market's exact question as its name
 *   (how vaults created from this page are linked before they launch).
 * - send.createBetVault(input) and send.betCommit(vault, side, amount) take
 *   HUMAN units (the SDK converts with toRaw internally).
 * - Lifecycle sends: launchBetVault, resolveBetVault (the vault's resolver
 *   only — the creator by default), settleBetVault, claimBet, refundBet.
 * - Reads: client.fetchAllBetVaults(), client.fetchBetPosition(vault, owner).
 */

type Phase = "open" | "ready" | "live" | "settled" | "voided";

interface VaultRow {
  pda: PublicKey;
  account: BetVaultAccount;
  myYes: number;
  myNo: number;
}

function phaseOf(v: BetVaultAccount): Phase {
  if (v.voided) return "voided";
  if (v.settled) return "settled";
  if (v.launched) return "live";
  return Math.floor(Date.now() / 1000) < v.commitEndTs.toNumber() ? "open" : "ready";
}

export function BetVaultSection({
  marketPda,
  marketName,
  marketEndTs,
  marketResolved,
  onChanged,
}: {
  marketPda: PublicKey;
  marketName: string;
  marketEndTs: number;
  marketResolved: boolean;
  onChanged: () => Promise<void>;
}) {
  const { client, keypair, refreshBalances } = useWallet();
  const [vaults, setVaults] = useState<VaultRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // create-form state
  const [name, setName] = useState(marketName);
  const [side, setSide] = useState<Side>("yes");
  const [stake, setStake] = useState("5");
  const [joinMinutes, setJoinMinutes] = useState("60");
  const [marketHours, setMarketHours] = useState("24");
  const [minPot, setMinPot] = useState("10");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const all = await client.fetchAllBetVaults();
      const related = all.filter(({ account }) => {
        if (account.market.equals(marketPda)) return true;
        if (!account.launched && decodeName(account.name) === marketName) return true;
        return false;
      });
      const rows = await Promise.all(
        related.map(async ({ publicKey, account }) => {
          const pos = await client
            .fetchBetPosition(publicKey, keypair.publicKey)
            .catch(() => null);
          return {
            pda: publicKey,
            account,
            myYes: pos ? rawToHuman(pos.yesAmount) : 0,
            myNo: pos ? rawToHuman(pos.noAmount) : 0,
          };
        }),
      );
      setVaults(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [client, keypair, marketPda, marketName]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>, done: string) => {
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

  const nameBytes = new TextEncoder().encode(name.trim()).length;
  const stakeNum = Number(stake);
  const createProblems: string[] = [];
  if (nameBytes < 1) createProblems.push("Give the pot a question.");
  if (nameBytes > 64) createProblems.push("That question is too long (max 64 bytes).");
  if (!(stakeNum > 0)) createProblems.push("Your opening stake must be more than 0.");
  if (!(Number(joinMinutes) >= 1)) createProblems.push("Friends need at least 1 minute to join.");
  if (!(Number(marketHours) >= 1)) createProblems.push("The market must run at least 1 hour.");
  if (!(Number(minPot) > 0)) createProblems.push("Set a minimum pot above 0.");

  const create = async () => {
    setBusy("create");
    setError(null);
    setStatus(null);
    try {
      const { betVaultPda } = await client.send.createBetVault({
        name: name.trim(),
        commitDurationSecs: Math.round(Number(joinMinutes) * 60),
        marketDurationSecs: Math.round(Number(marketHours) * 3600),
        minTotal: Number(minPot), // human units
      });
      // The creator's opening stake goes in straight away, on their side.
      await client.send.betCommit(new PublicKey(betVaultPda), side, stakeNum);
      setStatus("Pot started — share this market with friends so they can join in.");
      await load();
      await refreshBalances();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const now = Math.floor(Date.now() / 1000);

  return (
    <div className="panel panel-gap">
      <h3>Bet together</h3>
      <p className="muted small">
        Start a pot on this question with friends: everyone chips in on YES or NO, the pot
        becomes a market of its own when the joining window closes, and the winning side
        splits everything.
      </p>

      {loading && <p className="muted">Loading pots…</p>}
      {!loading && vaults.length === 0 && (
        <p className="muted">No pots on this question yet — start the first one below.</p>
      )}

      <div className="list">
        {vaults.map((v) => {
          const a = v.account;
          const key = v.pda.toBase58();
          const phase = phaseOf(a);
          const yes = rawToHuman(a.yesTotal);
          const no = rawToHuman(a.noTotal);
          const total = yes + no;
          const chance = total > 0 ? Math.round((yes / total) * 100) : 50;
          const joinAmount = Math.max(0, Number(amounts[key] ?? "5") || 0);
          const winStake = a.winningSide === 1 ? v.myYes : a.winningSide === 2 ? v.myNo : 0;
          const winTotal = a.winningSide === 1 ? yes : a.winningSide === 2 ? no : 0;
          const estPayout =
            phase === "settled" && winStake > 0 && winTotal > 0
              ? betPayout(rawToHuman(a.payoutPool), winStake, winTotal)
              : 0;
          const iAmResolver = a.resolver.equals(keypair.publicKey);
          const marketEnded = now >= marketEndTs;

          return (
            <div key={key} className="vault-card">
              <div className="row">
                <strong>{total.toFixed(2)} test dollars in the pot</strong>
                <span className="muted small">
                  {yes.toFixed(2)} on YES · {no.toFixed(2)} on NO · stakes say {chance}% YES ·{" "}
                  {a.commitCount} {a.commitCount === 1 ? "person" : "people"} in
                </span>
              </div>
              {(v.myYes > 0 || v.myNo > 0) && (
                <p className="small">
                  Your stake: {v.myYes.toFixed(2)} YES · {v.myNo.toFixed(2)} NO
                </p>
              )}

              {phase === "open" && (
                <>
                  <p className="muted small">
                    Joining still open · {timeLeft(a.commitEndTs.toNumber())}. Needs at least{" "}
                    {rawToHuman(a.minTotal).toFixed(2)} test dollars in total to launch.
                  </p>
                  <div className="row">
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={amounts[key] ?? "5"}
                      onChange={(e) => setAmounts((s) => ({ ...s, [key]: e.target.value }))}
                      style={{ maxWidth: 110 }}
                    />
                    <button
                      className="yes"
                      disabled={busy !== null || joinAmount <= 0}
                      onClick={() =>
                        void run(
                          `${key}-yes`,
                          () => client.send.betCommit(v.pda, "yes", joinAmount),
                          "You’re in on YES.",
                        )
                      }
                    >
                      {busy === `${key}-yes` ? "Joining…" : "Join YES"}
                    </button>
                    <button
                      className="no"
                      disabled={busy !== null || joinAmount <= 0}
                      onClick={() =>
                        void run(
                          `${key}-no`,
                          () => client.send.betCommit(v.pda, "no", joinAmount),
                          "You’re in on NO.",
                        )
                      }
                    >
                      {busy === `${key}-no` ? "Joining…" : "Join NO"}
                    </button>
                  </div>
                </>
              )}

              {phase === "ready" && (
                <div className="row">
                  <span className="muted small">Joining is closed.</span>
                  <button
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        `${key}-launch`,
                        () => client.send.launchBetVault(v.pda),
                        "The pot is now a live market.",
                      )
                    }
                  >
                    {busy === `${key}-launch` ? "Launching…" : "Launch the market"}
                  </button>
                </div>
              )}

              {phase === "live" && (
                <>
                  <p className="muted small">This pot launched the market you’re looking at.</p>
                  {!marketResolved && marketEnded && iAmResolver && (
                    <div className="row">
                      <span className="small">You run this pot — call the result:</span>
                      <button
                        className="yes"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            `${key}-resolve-yes`,
                            () => client.send.resolveBetVault(v.pda, "yes"),
                            "Result called: YES won.",
                          )
                        }
                      >
                        YES won
                      </button>
                      <button
                        className="no"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            `${key}-resolve-no`,
                            () => client.send.resolveBetVault(v.pda, "no"),
                            "Result called: NO won.",
                          )
                        }
                      >
                        NO won
                      </button>
                    </div>
                  )}
                  {marketResolved && (
                    <div className="row">
                      <span className="muted small">The market has a result.</span>
                      <button
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            `${key}-settle`,
                            () => client.send.settleBetVault(v.pda),
                            "Pot settled — winners can claim.",
                          )
                        }
                      >
                        {busy === `${key}-settle` ? "Settling…" : "Settle the pot"}
                      </button>
                    </div>
                  )}
                </>
              )}

              {phase === "settled" && (
                <div className="row">
                  <span className="small">
                    {a.winningSide === 1 ? "YES won this pot." : "NO won this pot."}
                    {winStake > 0 &&
                      ` Your share ≈ ${estPayout.toFixed(2)} test dollars.`}
                  </span>
                  {winStake > 0 && (
                    <button
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          `${key}-claim`,
                          () => client.send.claimBet(v.pda),
                          "Winnings claimed.",
                        )
                      }
                    >
                      {busy === `${key}-claim` ? "Claiming…" : "Claim winnings"}
                    </button>
                  )}
                </div>
              )}

              {phase === "voided" && (
                <div className="row">
                  <span className="muted small">This pot was called off — stakes are refunded.</span>
                  {(v.myYes > 0 || v.myNo > 0) && (
                    <button
                      disabled={busy !== null}
                      onClick={() =>
                        void run(
                          `${key}-refund`,
                          () => client.send.refundBet(v.pda),
                          "Stake refunded.",
                        )
                      }
                    >
                      {busy === `${key}-refund` ? "Refunding…" : "Refund my stake"}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <h4>Start a new pot on this question</h4>
      <label>
        Question
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="row">
        <span className="small">Your side:</span>
        <button className={side === "yes" ? "yes" : ""} onClick={() => setSide("yes")}>
          YES
        </button>
        <button className={side === "no" ? "no" : ""} onClick={() => setSide("no")}>
          NO
        </button>
      </div>
      <label>
        Your opening stake (test dollars)
        <input
          type="number"
          min="0"
          step="0.5"
          value={stake}
          onChange={(e) => setStake(e.target.value)}
        />
      </label>
      <div className="row">
        <label style={{ flex: 1 }}>
          Friends can join for (minutes)
          <input
            type="number"
            min="1"
            step="1"
            value={joinMinutes}
            onChange={(e) => setJoinMinutes(e.target.value)}
          />
        </label>
        <label style={{ flex: 1 }}>
          Then the market runs (hours)
          <input
            type="number"
            min="1"
            step="1"
            value={marketHours}
            onChange={(e) => setMarketHours(e.target.value)}
          />
        </label>
        <label style={{ flex: 1 }}>
          Minimum pot to launch
          <input
            type="number"
            min="0"
            step="1"
            value={minPot}
            onChange={(e) => setMinPot(e.target.value)}
          />
        </label>
      </div>
      {createProblems.map((p) => (
        <p key={p} className="error">
          {p}
        </p>
      ))}
      <button onClick={() => void create()} disabled={busy !== null || createProblems.length > 0}>
        {busy === "create" ? "Starting…" : "Start the pot"}
      </button>
      {status && <p className="ok">{status}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
