/**
 * Look for a real devnet multisig and frozen token account without unscoped
 * program scans (public devnet answers 403 to those): read the mint and freeze
 * authorities of well-known devnet mints and check which are 355-byte token-owned
 * accounts; scope frozen-state scans by mint.
 *
 *   npx tsx scripts/spl-token-lite-devnet-diff/find-multisig.mts [mint ...]
 */
import { Connection, PublicKey } from "@solana/web3.js";

const conn = new Connection(
  process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com",
  "confirmed",
);
const TOKEN22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MINTS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", // USDC devnet
      "CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM", // PYUSD devnet (T22)
      "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", // EURC devnet
      "ERe2nVetnKFH4Am7hh1cVWXd52s7uhWjorwFkU61kwan",
      "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC",
      "WuKeUDQi5PBKyt8sxxGgGUTZhqZu8zSNyLnBqvnoNvj",
      "6Hrxd3ZTavUY54VuZ5yDDcqkN7FnFVqZQ2vxTKY6thKH",
    ];

for (const m of MINTS) {
  const info = await conn.getAccountInfo(new PublicKey(m));
  if (!info) {
    console.log(m, "missing");
    continue;
  }
  const d = info.data;
  const auths: string[] = [];
  if (d.readUInt32LE(0) === 1)
    auths.push(new PublicKey(d.subarray(4, 36)).toBase58());
  if (d.readUInt32LE(46) === 1)
    auths.push(new PublicKey(d.subarray(50, 82)).toBase58());
  for (const a of auths) {
    const ai = await conn.getAccountInfo(new PublicKey(a));
    console.log(
      m.slice(0, 6),
      "auth",
      a,
      ai ? `${ai.owner.toBase58().slice(0, 6)} ${ai.data.length}B` : "none",
    );
    await sleep(800);
  }
  // Frozen accounts of this mint (scoped).
  try {
    const r = await conn.getProgramAccounts(info.owner, {
      filters: [
        ...(info.owner.toBase58() === TOKEN22 ? [] : [{ dataSize: 165 }]),
        { memcmp: { offset: 0, bytes: m } },
        {
          memcmp: {
            offset: 108,
            bytes: Buffer.from([2]).toString("base64"),
            encoding: "base64" as const,
          },
        },
      ],
      dataSlice: { offset: 0, length: 0 },
    });
    console.log(
      m.slice(0, 6),
      "frozen",
      r.length,
      r
        .slice(0, 3)
        .map((x) => x.pubkey.toBase58())
        .join(","),
    );
  } catch (e) {
    console.log(
      m.slice(0, 6),
      "frozen scan failed",
      (e as Error).message.slice(0, 80),
    );
  }
  await sleep(1500);
}
