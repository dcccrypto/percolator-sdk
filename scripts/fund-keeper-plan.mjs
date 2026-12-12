// Pure argument / recipient checks for fund-keeper.mjs (no RPC, no keys), so they can be unit-tested.
import { PublicKey, SystemProgram } from "@solana/web3.js";

export const DEFAULT_AMOUNT_SOL = 0.2;
export const MAX_AMOUNT_SOL = 10;

export const USAGE =
  "usage: node scripts/fund-keeper.mjs <keeper-pubkey> [amount-sol] [--dry-run] [--allow-new-account]\n" +
  "  <keeper-pubkey> is the keeper's signer (the pubkey of its KEEPER_KEYPAIR / KEEPER_KEYPAIR_PATH),\n" +
  "  not a wallet hardcoded here: a keeper funded at the wrong address stops cranking.";

/**
 * Parse `<keeper-pubkey> [amount-sol] [--dry-run] [--allow-new-account]`.
 * There is no default recipient: the old hardcoded one (8y7sXswv…) has never existed on devnet,
 * while the v2.2 keeper signs as a different key.
 */
export function parseFundKeeperArgs(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const positional = argv.filter((a) => !a.startsWith("--"));
  for (const f of flags) {
    if (f !== "--dry-run" && f !== "--allow-new-account") throw new Error(`unknown flag ${f}\n${USAGE}`);
  }
  if (positional.length < 1 || positional.length > 2) throw new Error(USAGE);

  let keeper;
  try {
    keeper = new PublicKey(positional[0]);
  } catch {
    throw new Error(`keeper pubkey is not valid base58: ${positional[0]}\n${USAGE}`);
  }
  // A keeper signer is a keypair; an off-curve address (PDA) can never sign, so SOL sent there is stuck.
  if (!PublicKey.isOnCurve(keeper.toBytes())) {
    throw new Error(`keeper pubkey is off-curve (a PDA), not a signer: ${positional[0]}`);
  }

  const amountSol = positional[1] === undefined ? DEFAULT_AMOUNT_SOL : Number(positional[1]);
  if (!Number.isFinite(amountSol) || amountSol <= 0 || amountSol > MAX_AMOUNT_SOL) {
    throw new Error(`amount-sol must be > 0 and <= ${MAX_AMOUNT_SOL}, got ${positional[1]}`);
  }
  const lamports = Math.round(amountSol * 1e9);
  if (lamports < 1) throw new Error(`amount-sol rounds to 0 lamports: ${positional[1]}`);

  return {
    keeper,
    lamports,
    dryRun: flags.has("--dry-run"),
    allowNewAccount: flags.has("--allow-new-account"),
  };
}

/**
 * A running keeper pays fees, so its signer account exists. A recipient with no account has never
 * been used as a keeper on this cluster; refuse it unless the operator says it is a brand-new key.
 */
export function recipientProblem(accountInfo, allowNewAccount) {
  if (accountInfo === null && !allowNewAccount) {
    return (
      "recipient has no account on this cluster, so no keeper has ever signed with it. " +
      "Check the keeper's signer pubkey, or pass --allow-new-account for a brand-new keeper key."
    );
  }
  if (accountInfo !== null && !accountInfo.owner.equals(SystemProgram.programId)) {
    return (
      `recipient is owned by ${accountInfo.owner.toBase58()}, not the System Program, so it is not a ` +
      "keeper signer wallet (a keeper key is a plain system account)."
    );
  }
  return null;
}
