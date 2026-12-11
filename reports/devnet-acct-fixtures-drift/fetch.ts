// Read-only devnet refetch of the 3 captured account fixtures. Writes live bytes to argv[2].
import { Connection, PublicKey } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const RPC = process.env.DRIFT_RPC ?? "https://api.devnet.solana.com";
const out = process.argv[2] ?? "/tmp/drift-live.json";
const names = ["devnet-stake-pool", "devnet-stake-deposit", "devnet-wrapper-slab-v1d"];
const conn = new Connection(RPC, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) { if (i >= 6 || !String(e).includes("429")) throw e; await sleep(15000); }
  }
}

async function main() {
  const slot = await retry(() => conn.getSlot());
  const res: Record<string, unknown> = { rpc: RPC, slot, fetched_at: new Date().toISOString(), accounts: {} };
  const owners = new Set<string>();
  for (const n of names) {
    const fx = JSON.parse(readFileSync(resolve("fixtures/accounts", n + ".json"), "utf8"));
    await sleep(1500);
    const ai = await retry(() => conn.getAccountInfo(new PublicKey(fx.account_address)));
    owners.add(fx.owner);
    (res.accounts as Record<string, unknown>)[n] = ai
      ? { address: fx.account_address, exists: true, owner: ai.owner.toBase58(), lamports: ai.lamports, len: ai.data.length, data_base64: Buffer.from(ai.data).toString("base64") }
      : { address: fx.account_address, exists: false };
    if (ai) owners.add(ai.owner.toBase58());
  }
  const progs: Record<string, unknown> = {};
  for (const o of owners) {
    await sleep(1500);
    const ai = await retry(() => conn.getAccountInfo(new PublicKey(o)));
    progs[o] = ai ? { exists: true, executable: ai.executable, owner: ai.owner.toBase58(), len: ai.data.length,
      programdata: ai.data.length >= 36 ? new PublicKey(ai.data.subarray(4, 36)).toBase58() : null } : { exists: false };
    const pd = (progs[o] as { programdata?: string }).programdata;
    if (pd) {
      await sleep(1500);
      const pdi = await retry(() => conn.getAccountInfo(new PublicKey(pd), { dataSlice: { offset: 0, length: 45 } }));
      if (pdi) {
        const d = pdi.data;
        (progs[o] as Record<string, unknown>).lastDeploySlot = Number(Buffer.from(d).readBigUInt64LE(4));
      }
    }
  }
  res.programs = progs;
  writeFileSync(out, JSON.stringify(res, null, 1));
  for (const [k, v] of Object.entries(res.accounts as Record<string, Record<string, unknown>>))
    console.log(k, v.exists, v.owner, v.len, v.lamports);
  console.log(JSON.stringify(progs, null, 1), "slot", slot);
}
main().catch((e) => { console.error("FETCH FAIL", e); process.exit(1); });
