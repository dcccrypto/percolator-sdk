// Read-only: search one FeedRelay account for the shard-0 push PDA of any of the 433 Hermes crypto feeds.
// Usage: npx tsx relay-unknown.ts <account> <hermes.json>
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { derivePythPushOraclePDA } from "../../src/solana/pda.js";

const [acct, hermesPath] = process.argv.slice(2);
const conn = new Connection("https://api." + "devnet" + ".solana.com", { commitment: "confirmed" });
const info = await conn.getAccountInfo(new PublicKey(acct));
if (!info) { console.log("missing"); process.exit(0); }
const d = info.data as Buffer;
const hermes: Array<{ id: string; attributes: { symbol: string } }> = JSON.parse(readFileSync(hermesPath, "utf8"));
const found: string[] = [];
for (const f of hermes) {
  const pda = derivePythPushOraclePDA(f.id)[0];
  if (d.indexOf(pda.toBuffer()) >= 0) found.push(`${f.attributes.symbol} push ${pda.toBase58()}`);
  if (d.indexOf(Buffer.from(f.id, "hex")) >= 0) found.push(`${f.attributes.symbol} feed-id bytes`);
}
const owners = new Set<string>();
const keys: string[] = [];
for (let o = 0; o + 32 <= d.length; o += 8) {
  const k = d.subarray(o, o + 32);
  if (k.every((b) => b === 0)) continue;
  keys.push(`${o}:${new PublicKey(k).toBase58()}`);
}
console.log(JSON.stringify({ acct, len: d.length, owner: info.owner.toBase58(), found }, null, 1));
// Check which 8-aligned 32-byte windows are live accounts owned by the Pyth receiver.
const cands = keys.slice(0, 44).map((s) => new PublicKey(s.split(":")[1]));
const infos = await conn.getMultipleAccountsInfo(cands);
infos.forEach((a, i) => { if (a && a.owner.toBase58().startsWith("rec5EK")) { owners.add(cands[i].toBase58()); console.log("receiver-owned key at", keys[i]); } });
if (!owners.size) console.log("no Pyth-receiver-owned key in first 44 aligned windows");
