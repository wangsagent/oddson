import { Keypair } from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient, type MarketAccount } from "@pm-amm/sdk";
import { i80f48ToNumber, priceFromReserves } from "@pm-amm/sdk/math";
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import bs58 from "bs58";
import {
  MUSDC_DECIMALS,
  MUSDC_MINT,
  PROGRAM_ID,
  RPC_URL,
  WALLET_STORAGE_KEY,
} from "../config";

// ---------- connection / client ----------

export function makeConnection(): Connection {
  return new Connection(RPC_URL, "confirmed");
}

export function makeClient(connection: Connection, keypair: Keypair): PmAmmClient {
  const provider = new AnchorProvider(connection, new Wallet(keypair), {
    commitment: "confirmed",
  });
  return PmAmmClient.fromProvider(provider, PROGRAM_ID, MUSDC_MINT);
}

// ---------- burner wallet ----------

/** Load the browser's burner keypair from localStorage, creating one on
 *  first visit. Devnet only — this key must never hold real funds. */
export function loadOrCreateBurner(): Keypair {
  try {
    const saved = localStorage.getItem(WALLET_STORAGE_KEY);
    if (saved) return Keypair.fromSecretKey(bs58.decode(saved));
  } catch {
    // corrupted entry — fall through and regenerate
  }
  const kp = Keypair.generate();
  try {
    localStorage.setItem(WALLET_STORAGE_KEY, bs58.encode(kp.secretKey));
  } catch {
    // storage unavailable (private mode): wallet lives for this session only
  }
  return kp;
}

// ---------- balances ----------

export async function tokenBalance(
  connection: Connection,
  mint: PublicKey,
  owner: PublicKey,
): Promise<number> {
  const ata = getAssociatedTokenAddressSync(mint, owner);
  try {
    const bal = await connection.getTokenAccountBalance(ata);
    return Number(bal.value.uiAmount ?? 0);
  } catch {
    return 0; // token account doesn't exist yet
  }
}

export async function solBalance(connection: Connection, owner: PublicKey): Promise<number> {
  return (await connection.getBalance(owner)) / 1_000_000_000;
}

// ---------- market state / pricing ----------

export interface MarketState {
  /** YES price, 0..1 */
  price: number;
  reserveYes: number;
  reserveNo: number;
  lEff: number;
  endTs: number;
}

/**
 * Current price with reserves rescaled to now. Stored reserves date from
 * `lastAccrualTs`, and every swap accrues first — quoting raw stored
 * reserves over-promises. (Pattern copied from the proven quickstart.)
 */
export function marketState(m: MarketAccount): MarketState {
  const now = Math.floor(Date.now() / 1000);
  const endTs = m.endTs.toNumber();
  const lZero = i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - m.lastAccrualTs.toNumber(), 1));
  const x = i80f48ToNumber(m.reserveYes) * (lEff / lLast);
  const y = i80f48ToNumber(m.reserveNo) * (lEff / lLast);
  return { price: priceFromReserves(x, y, lEff), reserveYes: x, reserveNo: y, lEff, endTs };
}

/** Raw 6-dp base units (Anchor BN) → human number, for display math. */
export function rawToHuman(raw: { toString(): string }): number {
  return Number(raw.toString()) / 10 ** MUSDC_DECIMALS;
}

export function isLive(m: MarketAccount): boolean {
  return !m.resolved && m.winningSide === 0 && m.endTs.toNumber() > Math.floor(Date.now() / 1000);
}

export function timeLeft(endTs: number): string {
  const secs = endTs - Math.floor(Date.now() / 1000);
  if (secs <= 0) return "ended";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const min = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${h}h left`;
  if (h > 0) return `${h}h ${min}m left`;
  if (min > 0) return `${min}m left`;
  return `${secs}s left`;
}
