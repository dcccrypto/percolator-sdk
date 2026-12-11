// Read-only: getProgramAccounts (full data) for the v2.2 devnet NFT program and the v1 devnet NFT program.
// Usage: npx tsx reports/nft-parse-perf-1211/fetch.mts <out.json>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync } from "node:fs";
import { PROGRAM_IDS_DEVNET_V22, PROGRAM_IDS_DEVNET_V1 } from "../../src/config/program-id-strings.js";

const conn = new Connection("https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let a = 0; ; a++) {
    try { return await f(); } catch (e: any) {
      if (a >= 5) throw new Error(`${what}: ${String(e?.message ?? e).slice(0, 200)}`);
      await sleep(10000);
    }
  }
}
const out: any = { at: new Date().toISOString(), slot: await retry(() => conn.getSlot(), "slot"), programs: [] };
for (const [label, pid] of [["v2.2", PROGRAM_IDS_DEVNET_V22.nft], ["v1", PROGRAM_IDS_DEVNET_V1.nft]] as const) {
  const t0 = performance.now();
  const accs = await retry(() => conn.getProgramAccounts(new PublicKey(pid), { commitment: "confirmed" }), `gpa ${pid}`);
  const ms = performance.now() - t0;
  out.programs.push({
    label, pid, gpaMs: ms,
    accounts: accs.map((a) => ({ pubkey: a.pubkey.toBase58(), len: a.account.data.length, data: Buffer.from(a.account.data).toString("base64") })),
  });
  console.log(label, pid, accs.length, "accounts", ms.toFixed(0), "ms");
  await sleep(2500);
}
writeFileSync(process.argv[2] ?? "/tmp/nftbench/raw.json", JSON.stringify(out));
