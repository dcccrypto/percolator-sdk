// Read-only v2.2 check of what the five probes would do if pointed at a live v2.2 devnet market.
// simulateTransaction with sigVerify:false + replaceRecentBlockhash; nothing is signed or sent.
// Run: npx tsx reports/ops-probes-v22-1209/v22-harness.ts <devnet rpc> [market] [control]
import { Connection, PublicKey, Transaction, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { encodeResolveMarket, encodeCloseSlab, encodeWithdrawInsurance, encodeCloseAccount } from "../../src/abi/instructions.js";
import { ACCOUNTS_CLOSE_SLAB, buildAccountMetas } from "../../src/abi/accounts.js";
import { parseConfig, parseEngine } from "../../src/solana/slab.js";

const conn = new Connection(process.argv[2], { commitment: "confirmed" });
const PROG = new PublicKey("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM");
const MARKET = new PublicKey(process.argv[3] ?? "BYFuWyuoUGhP1n8wpD8gXH2ciDsegyF1UJCQvBiVx7T5");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tryRun = (label: string, f: () => unknown) => {
  try { const v = f(); console.log(`[runtime] ${label}: OK ${v instanceof Uint8Array ? `len=${v.length} bytes=[${Array.from(v).join(",")}]` : ""}`); return v; }
  catch (e) { console.log(`[runtime] ${label}: THROWS ${(e as Error).message.split("\n")[0]}`); return undefined; }
};

async function main() {
  const info = await conn.getAccountInfo(MARKET);
  if (!info) throw new Error("market missing");
  console.log(`market ${MARKET.toBase58()} owner=${info.owner.toBase58()} len=${info.data.length}`);
  const data = new Uint8Array(info.data);
  tryRun("parseConfig(v2.2 market)", () => parseConfig(data));
  tryRun("parseEngine(v2.2 market)", () => parseEngine(data));
  tryRun("encodeResolveMarket() [probe-resolve2:22]", () => (encodeResolveMarket as any)());
  tryRun("encodeCloseSlab() [probe-closeslab:46, closeslab2:24]", () => (encodeCloseSlab as any)());
  tryRun("encodeWithdrawInsurance() [probe-closeslab:54]", () => (encodeWithdrawInsurance as any)());
  tryRun("encodeCloseAccount({userIdx:0}) [probe-close-account:53]", () => (encodeCloseAccount as any)({ userIdx: 0 }));
  tryRun("buildAccountMetas(ACCOUNTS_CLOSE_SLAB,{admin,slab}) [probe-closeslab:47]", () =>
    buildAccountMetas(ACCOUNTS_CLOSE_SLAB, { admin: PublicKey.default, slab: MARKET }));

  // Fee payer: a funded system account (fee payer of the newest 6kpg tx). Not signed; sim only.
  const sigs = await conn.getSignaturesForAddress(PROG, { limit: 1 });
  await sleep(1500);
  const tx0 = await conn.getTransaction(sigs[0].signature, { maxSupportedTransactionVersion: 0 });
  const payer = tx0!.transaction.message.staticAccountKeys[0];
  console.log(`sim fee payer (unsigned) ${payer.toBase58().slice(0, 6)}…`);

  const a = (p: PublicKey, w: boolean) => ({ pubkey: p, isSigner: false, isWritable: w });
  const cases: Array<[string, number[], number]> = [
    ["bare [19] ResolveMarket (probe-resolve-live)", [19], 2],
    ["bare [21] (probe-close-account 'AdminForceClose')", [21], 2],
    ["bare [22] (probe-close-account)", [22], 2],
    ["bare [23] (probe-close-account)", [23], 2],
    ["bare [13] CloseSlab (v17 1-byte form)", [13], 6],
    ["bare [8] CloseAccount (v17 1-byte form, 8 accts)", [8], 8],
    ["CONTROL encodeResolveMarket({0,0}) 17B", Array.from(encodeResolveMarket({ assetGenerationFrontier: 0n, authorityEpoch: 0n })), 2],
    ["CONTROL encodeCloseSlab(0n) 9B", Array.from(encodeCloseSlab(0n)), 6],
    ["CONTROL encodeCloseAccount({0,0,0}) 25B", Array.from(encodeCloseAccount({ portfolioId: 0n, expectedSequence: 0n, positionEpoch: 0n })), 3],
  ];
  if (process.argv[4] === "control") cases.splice(0, 6);
  for (const [label, bytes, n] of cases) {
    await sleep(2500);
    const keys = [{ pubkey: payer, isSigner: true, isWritable: true }, a(MARKET, true)];
    while (keys.length < n) keys.push(a(TOKEN_PROGRAM_ID, false));
    const tx = new Transaction().add(new TransactionInstruction({ programId: PROG, keys, data: Buffer.from(bytes) }));
    tx.feePayer = payer;
    tx.recentBlockhash = PublicKey.default.toBase58();
    const vtx = new VersionedTransaction(tx.compileMessage());
    const res = await conn.simulateTransaction(vtx, { sigVerify: false, replaceRecentBlockhash: true });
    const logs = (res.value.logs ?? []).filter((l) => !l.includes("invoke") && !l.includes("consumed"));
    console.log(`[sim] ${label}: err=${JSON.stringify(res.value.err)} | ${logs.slice(-2).join(" | ")}`);
  }
}
main().then(() => process.exit(0), (e) => { console.error("FATAL", (e as Error).message); process.exit(1); });
