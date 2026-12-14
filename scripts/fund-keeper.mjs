import { readAdminSecretKey, requireAdminKeypairPath, requireRpcUrl } from "./config.mjs";
import { parseFundKeeperArgs, recipientProblem } from "./fund-keeper-plan.mjs";
// One-shot SOL transfer: admin -> keeper signer wallet (default 0.2 SOL).
// The recipient is an explicit argument; see USAGE in fund-keeper-plan.mjs.
import {
  Connection, Keypair, Transaction,
  SystemProgram, sendAndConfirmTransaction,
} from '@solana/web3.js';

let plan;
try {
  plan = parseFundKeeperArgs(process.argv.slice(2));
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
const { keeper: KEEPER_PUBKEY, lamports: AMOUNT_LAMPORTS, dryRun, allowNewAccount } = plan;

const RPC = requireRpcUrl();
const ADMIN_KEYPAIR_PATH = requireAdminKeypairPath();

const conn = new Connection(RPC, 'confirmed');
const admin = Keypair.fromSecretKey(new Uint8Array(readAdminSecretKey(ADMIN_KEYPAIR_PATH)));

console.log(`Admin:  ${admin.publicKey.toBase58()}`);
console.log(`Keeper: ${KEEPER_PUBKEY.toBase58()}`);
console.log(`Amount: ${AMOUNT_LAMPORTS / 1e9} SOL`);
console.log();

const problem = recipientProblem(await conn.getAccountInfo(KEEPER_PUBKEY), allowNewAccount);
if (problem) {
  console.error(`Refusing to send: ${problem}`);
  process.exit(1);
}

const before = {
  admin: await conn.getBalance(admin.publicKey),
  keeper: await conn.getBalance(KEEPER_PUBKEY),
};
console.log(`Admin SOL before:  ${(before.admin / 1e9).toFixed(6)}`);
console.log(`Keeper SOL before: ${(before.keeper / 1e9).toFixed(6)}`);

if (dryRun) {
  console.log('\n--dry-run: nothing sent.');
  process.exit(0);
}

const tx = new Transaction().add(
  SystemProgram.transfer({
    fromPubkey: admin.publicKey,
    toPubkey: KEEPER_PUBKEY,
    lamports: AMOUNT_LAMPORTS,
  }),
);
const { blockhash } = await conn.getLatestBlockhash('confirmed');
tx.recentBlockhash = blockhash;
tx.feePayer = admin.publicKey;

console.log('\nSending...');
const sig = await sendAndConfirmTransaction(conn, tx, [admin], { commitment: 'confirmed', maxRetries: 3 });
console.log(`Sig: ${sig}`);

const after = {
  admin: await conn.getBalance(admin.publicKey),
  keeper: await conn.getBalance(KEEPER_PUBKEY),
};
console.log();
console.log(`Admin SOL after:  ${(after.admin / 1e9).toFixed(6)} (delta ${((after.admin - before.admin) / 1e9).toFixed(6)})`);
console.log(`Keeper SOL after: ${(after.keeper / 1e9).toFixed(6)} (delta +${((after.keeper - before.keeper) / 1e9).toFixed(6)})`);
