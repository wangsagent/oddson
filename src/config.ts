import { PublicKey } from "@solana/web3.js";

// Devnet only — never point this app at mainnet with these constants.
export const RPC_URL = "https://api.devnet.solana.com";
export const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
// Devnet mock USDC (mUSDC), 6 decimals.
export const MUSDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
export const MUSDC_DECIMALS = 6;

export const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
export const REFERENCE_APP = "https://pm-amm-devnet.vercel.app";

export const WALLET_STORAGE_KEY = "oddson.burnerWallet.v1";

/** Swap fee (2%) comes off the USDC leg; quotes are computed on 98% of input. */
export const SWAP_FEE_FACTOR = 0.98;
/** Accept at most 1% slippage below the quoted output. */
export const SLIPPAGE_FACTOR = 0.99;
