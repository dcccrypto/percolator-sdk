#!/usr/bin/env node
// Dump the Lean-program instructions of every landed transaction of an e2e journey (rows.jsonl written by Toly's phase
// tool) as {id, sig, program, data(hex), keys[]}: the bytes his tooling sent and the deployed programs ACCEPTED.
//   node scripts/capture-txs.mjs <rpcUrl> <manifest.json> <journey/rows.jsonl> <out.json>
import { Connection } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
const [rpc, manifestPath, rowsPath, out] = process.argv.slice(2);
if (!out) { console.error("usage: capture-txs.mjs <rpcUrl> <manifest.json> <rows.jsonl> <out.json>"); process.exit(2); }
const m = JSON.parse(readFileSync(manifestPath, "utf8"));
const names = { [m.percolator]: "percolator", [m.oracleAdapter]: "oracleAdapter", [m.rewardModule]: "rewardModule", [m.insuranceModule]: "insuranceModule", [m.oracleAmmMatcher]: "oracleAmmMatcher", [m.percolatorVault]: "percolatorVault" };
const conn = new Connection(rpc, "confirmed");
const rows = readFileSync(rowsPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.ok && r.sig);
const ixs = [];
for (const r of rows) {
  const tx = await conn.getTransaction(r.sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  if (!tx || tx.meta?.err) continue;
  const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses }).staticAccountKeys;
  const msg = tx.transaction.message;
  msg.compiledInstructions.forEach((ci, i) => {
    const prog = keys[ci.programIdIndex]?.toBase58();
    if (!names[prog]) return;
    ixs.push({
      id: r.id, sig: r.sig, index: i, program: names[prog], programId: prog, data: Buffer.from(ci.data).toString("hex"),
      keys: ci.accountKeyIndexes.map((ai) => ({ pubkey: keys[ai].toBase58(), isSigner: msg.isAccountSigner(ai), isWritable: msg.isAccountWritable(ai) })),
    });
  });
}
writeFileSync(out, JSON.stringify({ programs: Object.fromEntries(Object.entries(names).map(([k, v]) => [v, k])), instructions: ixs }, null, 1) + "\n");
console.log(`captured ${ixs.length} Lean instructions from ${rows.length} landed transactions -> ${out}`);
