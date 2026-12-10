// Read-only devnet census fetch: every account owned by the SDK's devnet NFT program ids, plus every account
// their decoded keys point at (portfolio, market group, NFT mint). No keys, no writes.
// Usage: SDK_DIR=<sdk checkout> npx tsx fetch.mts <outDir>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
const W = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261209-SDK-REPORT-NFTDECODEDEVNETCENSUS") + "/src";
const cfg = await import(`${W}/config/program-id-strings.ts`);
const outDir = process.argv[2] ?? "out";
mkdirSync(outDir, { recursive: true });
const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await f(); } catch (e: any) {
      if (attempt >= 5) throw new Error(`${what}: ${String(e?.message ?? e).slice(0, 200)}`);
      await sleep(15000);
    }
  }
}

// Paged: list pubkeys only (dataSlice 0 bytes), then fetch data in getMultipleAccountsInfo pages of 100.
async function fetchMany(keys: string[]): Promise<Record<string, any>> {
  const res: Record<string, any> = {};
  for (let i = 0; i < keys.length; i += 100) {
    const page = keys.slice(i, i + 100);
    const infos = await retry(() => conn.getMultipleAccountsInfo(page.map((k) => new PublicKey(k)), "confirmed"), `gma page ${i}`);
    infos.forEach((a, j) => {
      res[page[j]] = a ? { owner: a.owner.toBase58(), lamports: a.lamports, data: Buffer.from(a.data).toString("base64") } : null;
    });
    await sleep(1200);
  }
  return res;
}

const NFT_PROGRAMS: [string, string][] = [
  ["v2.2 devnet nft (PROGRAM_IDS_DEVNET_V22.nft / NFT_PROGRAM_IDS.devnet, SDK default)", cfg.PROGRAM_IDS_DEVNET_V22.nft],
  ["v1 devnet nft (PROGRAM_IDS_DEVNET_V1.nft, allowlisted, close-only)", cfg.PROGRAM_IDS_DEVNET_V1.nft],
];
const slotStart = await retry(() => conn.getSlot("confirmed"), "getSlot");
const out: any = { rpcHost: new URL(rpc).host, at: new Date().toISOString(), slotStart, programs: [], refs: {} };
for (const [label, pid] of NFT_PROGRAMS) {
  const listed = await retry(() => conn.getProgramAccounts(new PublicKey(pid), { commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }), `gpa ${pid}`);
  const keys = listed.map((a) => a.pubkey.toBase58()).sort();
  await sleep(2500);
  const accounts = await fetchMany(keys);
  out.programs.push({ label, pid, accounts });
  console.log(label, pid, keys.length, "accounts");
}

// Second pass: referenced keys at fixed PositionNft offsets (portfolio 10, mint 42, market group 199 if v3),
// read from raw bytes so a decoder throw does not hide the reference.
const refs = new Set<string>();
for (const p of out.programs) for (const a of Object.values<any>(p.accounts)) {
  if (!a) continue;
  const d = Buffer.from(a.data, "base64");
  if (d.subarray(0, 8).toString("hex") !== "0054464e43524550") continue; // PositionNft magic only (skip ExtraAccountMetaList)
  if (d.length >= 199) { refs.add(new PublicKey(d.subarray(10, 42)).toBase58()); refs.add(new PublicKey(d.subarray(42, 74)).toBase58()); }
  if (d.length >= 239) refs.add(new PublicKey(d.subarray(199, 231)).toBase58());
}
refs.delete(PublicKey.default.toBase58());
out.refs = await fetchMany([...refs].sort());
// Third pass: each live portfolio's market group (provenance bytes 16..48), so legacy v2 NFTs (no stored group) are checked too.
const groups = new Set<string>();
for (const a of Object.values<any>(out.refs)) {
  if (!a) continue;
  const d = Buffer.from(a.data, "base64");
  if (d.length > 48 && a.owner !== "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") groups.add(new PublicKey(d.subarray(16, 48)).toBase58());
}
for (const g of Object.keys(out.refs)) groups.delete(g);
Object.assign(out.refs, await fetchMany([...groups].sort()));
out.slotEnd = await retry(() => conn.getSlot("confirmed"), "getSlot");
writeFileSync(`${outDir}/raw.json`, JSON.stringify(out));
console.log("refs", refs.size, "slots", slotStart, "..", out.slotEnd);
