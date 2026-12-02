import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Connection, Keypair } from "@solana/web3.js";
import type { PmAmmClient } from "@pm-amm/sdk";
import { FAUCET_URL } from "../config";
import {
  loadOrCreateBurner,
  makeClient,
  makeConnection,
  solBalance,
  tokenBalance,
} from "../lib/pmamm";
import { MUSDC_MINT } from "../config";
import { ensureFeeStipend } from "../lib/sponsor";

interface WalletState {
  keypair: Keypair;
  address: string;
  connection: Connection;
  client: PmAmmClient;
  sol: number | null;
  musdc: number | null;
  refreshBalances: () => Promise<void>;
  claimTestFunds: () => Promise<string>;
  claiming: boolean;
}

const Ctx = createContext<WalletState | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const keypairRef = useRef<Keypair>();
  if (!keypairRef.current) keypairRef.current = loadOrCreateBurner();
  const keypair = keypairRef.current;

  const connection = useMemo(() => makeConnection(), []);
  const client = useMemo(() => makeClient(connection, keypair), [connection, keypair]);
  const [sol, setSol] = useState<number | null>(null);
  const [musdc, setMusdc] = useState<number | null>(null);
  const [claiming, setClaiming] = useState(false);

  const refreshBalances = useCallback(async () => {
    const [s, u] = await Promise.all([
      solBalance(connection, keypair.publicKey),
      tokenBalance(connection, MUSDC_MINT, keypair.publicKey),
    ]);
    setSol(s);
    setMusdc(u);
  }, [connection, keypair]);

  useEffect(() => {
    void refreshBalances();
  }, [refreshBalances]);

  const claimTestFunds = useCallback(async (): Promise<string> => {
    setClaiming(true);
    try {
      // 1) Test dollars from the pm-AMM faucet (1 claim per wallet per hour).
      let faucetError: string | null = null;
      let faucetSol = 0;
      try {
        const res = await fetch(FAUCET_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ wallet: keypair.publicKey.toBase58() }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          sol?: number;
        };
        if (!res.ok) {
          faucetError = body.error ?? `faucet returned ${res.status}`;
        } else {
          faucetSol = body.sol ?? 0;
        }
      } catch (e) {
        faucetError = e instanceof Error ? e.message : String(e);
      }

      // 2) Fee SOL from the demo sponsor. The faucet's own SOL drip is often
      // dry, and without SOL the wallet cannot pay fees or token-account
      // rent — so top it up independently of the faucet claim's outcome.
      let stipendSent = false;
      try {
        stipendSent = await ensureFeeStipend(connection, keypair.publicKey);
      } catch {
        // Sponsor dry or RPC hiccup — the message logic below still applies.
      }

      // Give the RPC a moment to see the transfers before re-reading balances.
      await new Promise((r) => setTimeout(r, 2500));
      await refreshBalances();
      const usdcNow = await tokenBalance(connection, MUSDC_MINT, keypair.publicKey);

      if (!faucetError) {
        return stipendSent || faucetSol
          ? "You got 1,000 test dollars plus a little test SOL for fees. You're ready to trade!"
          : "You got 1,000 test dollars.";
      }
      if (usdcNow > 0) {
        return stipendSent
          ? "This wallet already claimed its test dollars — so we topped up your fee SOL instead. You're ready to trade!"
          : "This wallet already claimed its test dollars, and you have fee SOL. You're ready to trade!";
      }
      throw new Error(faucetError);
    } finally {
      setClaiming(false);
    }
  }, [connection, keypair, refreshBalances]);

  const value: WalletState = {
    keypair,
    address: keypair.publicKey.toBase58(),
    connection,
    client,
    sol,
    musdc,
    refreshBalances,
    claimTestFunds,
    claiming,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useWallet must be used inside WalletProvider");
  return ctx;
}
