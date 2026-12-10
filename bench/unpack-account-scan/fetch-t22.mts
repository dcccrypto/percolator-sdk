// Read-only: Token-2022 accounts with extensions via getTokenLargestAccounts + getMultipleAccountsInfo
// (GPA on Token-2022 is excluded on public devnet). Usage: T22_MINTS=a,b npx tsx bench/unpack-account-scan/fetch-t22.mts <outdir>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync } from "node:fs";

const out = process.argv[2] ?? "/tmp/unpack-scan";
const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>, tag: string): Promise<T | null> {
  for (let i = 0; i < 8; i++) {
    try { return await f(); } catch (e) { console.log("err", tag, i, (e as Error).message.slice(0, 160)); await sleep(20000); }
  }
  return null;
}
const t22: { pubkey: string; owner: string; data: string; mint: string }[] = [];
for (const mint of (process.env.T22_MINTS ?? "").split(",").filter(Boolean)) {
  const la = await retry(() => conn.getTokenLargestAccounts(new PublicKey(mint)), `largest ${mint}`);
  if (!la) continue;
  await sleep(3000);
  const keys = la.value.map((v) => v.address);
  const infos = await retry(() => conn.getMultipleAccountsInfo(keys), `gma ${mint}`);
  if (!infos) continue;
  infos.forEach((ai, i) => { if (ai) t22.push({ pubkey: keys[i].toBase58(), owner: ai.owner.toBase58(), data: ai.data.toString("base64"), mint }); });
  console.log("t22 mint", mint, "accounts", infos.length, "sizes", JSON.stringify(infos.map((a) => a?.data.length)));
  await sleep(3000);
}
writeFileSync(`${out}/t22.json`, JSON.stringify(t22));
console.log("wrote", t22.length);
