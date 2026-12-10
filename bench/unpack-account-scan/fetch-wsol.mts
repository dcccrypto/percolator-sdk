// Read-only: wSOL (a v2.2 collateral mint on 8 6kpg markets) token accounts, sharded by one owner byte (SHARD_OFF, default 33)
// (memcmp 1 byte; offset 32 itself must be a full 32-byte owner on devnet) because the unsharded scan is aborted by the public devnet RPC.
// Also retries Token-2022 largest accounts. Usage: npx tsx bench/unpack-account-scan/fetch-wsol.mts <outdir>
import { Connection, PublicKey } from "@solana/web3.js";
const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** base58 of a single byte (leading zero byte -> "1"). */
const b58byte = (b: number) => (b === 0 ? "1" : b < 58 ? A[b] : A[Math.floor(b / 58)] + A[b % 58]);
import { writeFileSync } from "node:fs";
import { TOKEN_PROGRAM_ID } from "../../src/solana/spl-token-lite.js";

const out = process.argv[2] ?? "/tmp/unpack-scan";
const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TARGET = Number(process.env.TARGET ?? 9000);
const WSOL = "So11111111111111111111111111111111111111112";

async function retry<T>(f: () => Promise<T>, tag: string): Promise<T | null> {
  for (let i = 0; i < 6; i++) {
    try { return await f(); } catch (e) {
      const m = (e as Error).message;
      if (!/429|Too Many/.test(m)) { console.log("fail", tag, m.slice(0, 160)); return null; }
      await sleep(15000);
    }
  }
  return null;
}

const rows: { pubkey: string; owner: string; data: string; mint: string }[] = [];
const shards: Record<number, number> = {};
for (let b = 0; b < 256 && rows.length < TARGET; b++) {
  const r = await retry(() => conn.getProgramAccounts(TOKEN_PROGRAM_ID, {
    filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: WSOL } }, { memcmp: { offset: Number(process.env.SHARD_OFF ?? 33), bytes: b58byte(b) } }],
  }), `shard ${b}`);
  if (!r) continue;
  shards[b] = r.length;
  for (const x of r) rows.push({ pubkey: x.pubkey.toBase58(), owner: x.account.owner.toBase58(), data: x.account.data.toString("base64"), mint: WSOL });
  console.log("shard", b, r.length, "total", rows.length);
  await sleep(2500);
}
writeFileSync(`${out}/classic-wsol.json`, JSON.stringify(rows));
writeFileSync(`${out}/classic-wsol-shards.json`, JSON.stringify(shards));

const t22: { pubkey: string; owner: string; data: string; mint: string }[] = [];
for (const mint of (process.env.T22_MINTS ?? "").split(",").filter(Boolean)) {
  const la = await retry(() => conn.getTokenLargestAccounts(new PublicKey(mint)), `largest ${mint}`);
  if (!la) continue;
  await sleep(2500);
  const keys = la.value.map((v) => v.address);
  const infos = await retry(() => conn.getMultipleAccountsInfo(keys), `gma ${mint}`);
  if (!infos) continue;
  infos.forEach((ai, i) => { if (ai) t22.push({ pubkey: keys[i].toBase58(), owner: ai.owner.toBase58(), data: ai.data.toString("base64"), mint }); });
  console.log("t22 mint", mint, "accounts", infos.length, "sizes", JSON.stringify(infos.map((a) => a?.data.length)));
  await sleep(2500);
}
writeFileSync(`${out}/t22.json`, JSON.stringify(t22));
