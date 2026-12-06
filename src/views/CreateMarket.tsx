import { useEffect, useState } from "react";
import { useWallet } from "../state/wallet";

function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}

export function CreateMarket({
  onCreated,
  preset,
}: {
  onCreated: () => void;
  preset?: { key: number; name: string } | null;
}) {
  const { client, refreshBalances } = useWallet();
  const [name, setName] = useState("");
  const [end, setEnd] = useState(() => toLocalInputValue(new Date(Date.now() + 3600_000)));
  const [liquidity, setLiquidity] = useState("50");
  const [startChance, setStartChance] = useState("50");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // One-click price markets (LivePrices panel) arrive here as a preset name.
  useEffect(() => {
    if (preset) setName(preset.name);
  }, [preset]);

  const nameBytes = new TextEncoder().encode(name).length;
  const endMs = new Date(end).getTime();
  const durationSecs = Math.floor((endMs - Date.now()) / 1000);
  const chance = Number(startChance);
  const problems: string[] = [];
  if (nameBytes < 1) problems.push("Give your market a question (at least 1 character).");
  if (nameBytes > 64) problems.push("That question is too long (max 64 bytes).");
  if (!Number.isFinite(durationSecs) || durationSecs < 300)
    problems.push("Pick an end time at least 5 minutes from now.");
  if (!(Number(liquidity) > 0)) problems.push("Add some starting liquidity (test dollars).");
  if (!(chance >= 1 && chance <= 99)) problems.push("Starting chance must be between 1% and 99%.");

  const submit = async () => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const { marketPda } = await client.send.createMarket({
        name: name.trim(),
        durationSecs,
        initialPriceBps: Math.round(chance * 100),
        depositUsdc: Number(liquidity), // human units
      });
      setStatus(`Market created! ${marketPda}`);
      await refreshBalances();
      onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>Create a market</h2>
      <div className="panel">
        <label>
          Your question (yes-or-no)
          <input
            type="text"
            placeholder="Will it rain in NYC tomorrow?"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Betting ends at
          <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
        <label>
          Starting liquidity (test dollars you put in)
          <input
            type="number"
            min="0"
            step="1"
            value={liquidity}
            onChange={(e) => setLiquidity(e.target.value)}
          />
        </label>
        <label>
          Starting chance of YES ({startChance}%)
          <input
            type="range"
            min="1"
            max="99"
            value={startChance}
            onChange={(e) => setStartChance(e.target.value)}
          />
        </label>
        {problems.map((p) => (
          <p key={p} className="error">
            {p}
          </p>
        ))}
        <button onClick={() => void submit()} disabled={busy || problems.length > 0}>
          {busy ? "Creating…" : "Create market"}
        </button>
        {status && <p className="ok">{status}</p>}
        {error && <p className="error">{error}</p>}
      </div>
    </section>
  );
}
