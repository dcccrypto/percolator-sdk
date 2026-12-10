// Read-only devnet fetch of real token accounts for the unpackAccount perf report.
// Usage: npx tsx bench/unpack-account-scan/fetch.mts <outdir>
// Writes classic.json (v2.2 collateral mint holders) and t22.json (Token-2022 holders with extensions).
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { parseConfig } from "../../src/solana/slab.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "../../src/solana/spl-token-lite.js";

const out = process.argv[2] ?? "/tmp/unpack-scan";
mkdirSync(out, { recursive: true });
const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: false });

type Row = { pubkey: string; owner: string; data: string; lamports: number };
const dump = (name: string, rows: { pubkey: PublicKey; account: { owner: PublicKey; data: Buffer; lamports: number } }[]) => {
  const j: Row[] = rows.map((r) => ({ pubkey: r.pubkey.toBase58(), owner: r.account.owner.toBase58(), data: r.account.data.toString("base64"), lamports: r.account.lamports }));
  writeFileSync(`${out}/${name}.json`, JSON.stringify(j));
  const sizes = new Map<number, number>();
  for (const r of rows) sizes.set(r.account.data.length, (sizes.get(r.account.data.length) ?? 0) + 1);
  console.log(name, rows.length, "sizes", JSON.stringify([...sizes]));
};

const markets = (process.env.MARKETS ?? "2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT").split(",");
const mints = new Set<string>();
for (const m of markets) {
  const ai = await conn.getAccountInfo(new PublicKey(m));
  if (!ai) { console.log("market missing", m); continue; }
  try {
    const cfg = parseConfig(ai.data);
    console.log("market", m, "owner", ai.owner.toBase58(), "len", ai.data.length, "collateralMint", cfg.collateralMint.toBase58());
    mints.add(cfg.collateralMint.toBase58());
  } catch (e) { console.log("market", m, "owner", ai.owner.toBase58(), "len", ai.data.length, "parse failed", (e as Error).message); }
}
for (const extra of (process.env.EXTRA_MINTS ?? "").split(",").filter(Boolean)) mints.add(extra);

for (const mint of mints) {
  const rows = await conn.getProgramAccounts(TOKEN_PROGRAM_ID, { filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }] });
  dump(`classic-${mint}`, rows as any);
}
for (const mint of (process.env.T22_MINTS ?? "").split(",").filter(Boolean)) {
  const rows = await conn.getProgramAccounts(TOKEN_2022_PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: mint } }] });
  dump(`t22-${mint}`, rows as any);
}
