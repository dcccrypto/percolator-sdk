// Read-only devnet key census for the deriveNftPda memo bench.
// 1) getProgramAccounts on the v2.2 NFT program (and the v1 NFT program) -> PositionNft (portfolio, marketIdAtMint).
// 2) getProgramAccounts (pubkeys only) for VERSION 19 portfolios on both v2.2 wrappers -> real portfolio keys.
// Usage: npx tsx reports/nft-pda-memo/fetch-keys.mts <out.json>
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync } from "node:fs";
import { WRAPPER_ACCOUNT_MAGIC } from "../../src/abi/layout.ts";
import { PROGRAM_IDS_DEVNET_V22, PROGRAM_IDS_DEVNET_V1 } from "../../src/config/program-id-strings.ts";
import { parsePositionNftAccount } from "../../src/abi/nft.ts";

const outPath = process.argv[2] ?? "/tmp/nft-pda-keys.json";
const conn = new Connection("https://api.devnet.solana.com", { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function gpa(pid: string, opts: any) {
  for (let i = 0; ; i++) {
    try { return await conn.getProgramAccounts(new PublicKey(pid), opts); }
    catch (e: any) { if (i >= 3) throw e; await sleep(15000); }
  }
}
const A58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(b: Uint8Array): string { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ""; while (n > 0n) { s = A58[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x !== 0) break; s = "1" + s; } return s; }

const out: any = { at: new Date().toISOString(), slot: await conn.getSlot(), nft: [], portfolios: [] };
const nftPrograms: [string, string][] = [["v2.2 nft", PROGRAM_IDS_DEVNET_V22.nft], ["v1 nft", (PROGRAM_IDS_DEVNET_V1 as any).nft]];
for (const [label, pid] of nftPrograms) {
  if (!pid) continue;
  const accts = await gpa(pid, {});
  let pos = 0;
  for (const a of accts) {
    try {
      const s: any = parsePositionNftAccount(a.account.data);
      out.nft.push({ program: label, pid, addr: a.pubkey.toBase58(), portfolio: new PublicKey(s.portfolioAccount ?? s.portfolio).toBase58(), marketId: String(s.marketIdAtMint ?? s.marketId ?? s.assetIndex ?? 0) });
      pos++;
    } catch { /* not a PositionNft (e.g. ExtraAccountMetaList) */ }
  }
  console.log(label, pid.slice(0, 8), "accounts", accts.length, "positionNfts", pos);
  await sleep(2500);
}
const magic = Buffer.alloc(8); magic.writeBigUInt64LE(WRAPPER_ACCOUNT_MAGIC);
const hdr = b58(Buffer.concat([magic, Buffer.from([19, 0, 2])]));
for (const [label, pid] of [["6kpg", PROGRAM_IDS_DEVNET_V22.percolator], ["5NGg", "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"]]) {
  const accts = await gpa(pid, { filters: [{ memcmp: { offset: 0, bytes: hdr } }], dataSlice: { offset: 0, length: 0 } });
  for (const a of accts) out.portfolios.push({ wrapper: label, addr: a.pubkey.toBase58() });
  console.log(label, "portfolios", accts.length);
  await sleep(2500);
}
writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log("wrote", outPath);
