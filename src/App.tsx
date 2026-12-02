import { useState } from "react";
import { WalletProvider, useWallet } from "./state/wallet";
import { MarketsView, type MarketRow } from "./views/Markets";
import { MarketDetail } from "./views/MarketDetail";
import { CreateMarket } from "./views/CreateMarket";
import { Portfolio } from "./views/Portfolio";

type Tab = "markets" | "create" | "portfolio";

function shortAddress(a: string): string {
  return `${a.slice(0, 4)}…${a.slice(-4)}`;
}

function Header() {
  const { address, sol, musdc, claimTestFunds, claiming } = useWallet();
  const [fundMsg, setFundMsg] = useState<string | null>(null);
  const [fundErr, setFundErr] = useState<string | null>(null);

  const onClaim = async () => {
    setFundMsg(null);
    setFundErr(null);
    try {
      setFundMsg(await claimTestFunds());
    } catch (e) {
      setFundErr(
        e instanceof Error
          ? e.message
          : "The faucet is busy — you can claim once per hour, try again soon.",
      );
    }
  };

  return (
    <header className="header">
      <div>
        <h1>OddsOn</h1>
        <p className="muted small">Prediction markets on Solana devnet — test funds only, nothing real.</p>
      </div>
      <div className="wallet-box">
        <div className="muted small">Your play wallet · {shortAddress(address)}</div>
        <div>
          <strong>{musdc === null ? "…" : musdc.toFixed(2)}</strong> test dollars ·{" "}
          {sol === null ? "…" : sol.toFixed(3)} test SOL
        </div>
        <button onClick={() => void onClaim()} disabled={claiming}>
          {claiming ? "Claiming…" : "Get test funds"}
        </button>
        {fundMsg && <div className="ok small">{fundMsg}</div>}
        {fundErr && <div className="error small">{fundErr}</div>}
      </div>
    </header>
  );
}

function Shell() {
  const [tab, setTab] = useState<Tab>("markets");
  const [openMarket, setOpenMarket] = useState<MarketRow | null>(null);

  return (
    <div className="app">
      <Header />
      <nav className="tabs">
        <button
          className={tab === "markets" ? "active" : ""}
          onClick={() => {
            setTab("markets");
            setOpenMarket(null);
          }}
        >
          Markets
        </button>
        <button className={tab === "create" ? "active" : ""} onClick={() => setTab("create")}>
          Create
        </button>
        <button className={tab === "portfolio" ? "active" : ""} onClick={() => setTab("portfolio")}>
          Portfolio
        </button>
      </nav>
      <main>
        {tab === "markets" &&
          (openMarket ? (
            <MarketDetail row={openMarket} onBack={() => setOpenMarket(null)} />
          ) : (
            <MarketsView onOpen={setOpenMarket} />
          ))}
        {tab === "create" && (
          <CreateMarket
            onCreated={() => {
              setTab("markets");
              setOpenMarket(null);
            }}
          />
        )}
        {tab === "portfolio" && <Portfolio />}
      </main>
      <footer className="muted small">
        OddsOn runs on Solana devnet. Your play wallet is stored only in this browser.
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <WalletProvider>
      <Shell />
    </WalletProvider>
  );
}
