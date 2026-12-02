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
        throw new Error(body.error ?? `faucet returned ${res.status}`);
      }
      // Give the RPC a moment to see the transfer before re-reading balances.
      await new Promise((r) => setTimeout(r, 2500));
      await refreshBalances();
      return body.sol
        ? `You got 1,000 test dollars plus ${body.sol} test SOL for fees.`
        : "You got 1,000 test dollars.";
    } finally {
      setClaiming(false);
    }
  }, [keypair, refreshBalances]);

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
