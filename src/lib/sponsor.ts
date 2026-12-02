import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";

/**
 * Demo fee sponsor — DEVNET ONLY.
 *
 * The pm-AMM faucet hands out test dollars but (when its SOL reserve is dry)
 * no SOL, and a wallet with 0 SOL cannot pay transaction fees or token-account
 * rent, so a brand-new play wallet could not trade at all. This sponsor wallet
 * tops up play wallets with a tiny amount of devnet SOL for fees.
 *
 * The key below is embedded on purpose: it only ever holds DEVNET SOL, which
 * has no real-world value, and the worst case is someone draining test coins
 * (we refill it). Never reuse this pattern — or this key — on mainnet.
 */
const SPONSOR_SECRET = new Uint8Array([
  37, 180, 121, 164, 227, 144, 155, 161, 250, 165, 117, 47, 167, 117, 94, 126,
  177, 6, 28, 69, 57, 123, 211, 40, 236, 110, 214, 148, 121, 219, 174, 23, 219,
  9, 215, 241, 84, 136, 160, 32, 32, 79, 180, 191, 230, 139, 75, 18, 230, 79,
  203, 29, 127, 175, 85, 72, 122, 223, 113, 138, 138, 135, 181, 43,
]);

export const SPONSOR_ADDRESS = "Fk2zWKWDfgaYFba1Uc9pBauaD6phjftko2dhuaVuWCPU";

/** Below this SOL balance a play wallet cannot reliably trade — top it up. */
const STIPEND_THRESHOLD_SOL = 0.002;
/** 0.01 SOL covers the base fee plus several token-account rents. */
const STIPEND_SOL = 0.01;

async function confirmPoll(
  connection: Connection,
  sig: string,
  timeoutMs = 60_000,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    const st = (await connection.getSignatureStatuses([sig])).value[0];
    if (st) {
      if (st.err) throw new Error(`stipend tx failed: ${JSON.stringify(st.err)}`);
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return;
    }
    if (Date.now() - start > timeoutMs) throw new Error("stipend tx not confirmed in time");
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/**
 * If `recipient` is below the fee threshold, send it a small devnet SOL
 * stipend from the sponsor. Returns true when a stipend was sent.
 * No-ops (returns false) when the wallet already has enough SOL.
 */
export async function ensureFeeStipend(
  connection: Connection,
  recipient: PublicKey,
): Promise<boolean> {
  const bal = await connection.getBalance(recipient);
  if (bal >= STIPEND_THRESHOLD_SOL * 1_000_000_000) return false;

  const sponsor = Keypair.fromSecretKey(SPONSOR_SECRET);
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: sponsor.publicKey,
      toPubkey: recipient,
      lamports: Math.round(STIPEND_SOL * 1_000_000_000),
    }),
  );
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = sponsor.publicKey;
  tx.sign(sponsor);
  const sig = await connection.sendRawTransaction(tx.serialize());
  await confirmPoll(connection, sig);
  return true;
}
