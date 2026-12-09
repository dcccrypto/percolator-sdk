/**
 * Read-only devnet census of the CloseSlab aux-rent marker on the v2.2 wrapper (6kpg2wi7…).
 *
 * For every market account (header kind 1) it reads asset 0's `_padding2` marker with the SDK, derives the
 * InsuranceUnits / LP-vault registry / CreatorFeePayee PDAs, and records whether each exists and who owns it.
 * Writes a summary JSON (argv[2]) and, for the markets named in argv[3..] (or the first three plus the first one with a
 * registry), a capture fixture with the raw market bytes and the aux account views (argv[2] with `.capture.json`).
 *
 * Only getProgramAccounts / getMultipleAccountsInfo (reads). The committed fixture is the capture file of:
 *   PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx scripts/close-slab-aux-parity/devnet-census.ts /tmp/out.json \
 *     BYFuWyuoUGhP1n8wpD8gXH2ciDsegyF1UJCQvBiVx7T5 Su3emGX1YuyfEevu4HB1ANMXrnGdxcjXcR2JbRvAoGC \
 *     K6xMbo6GUNhhAf2Krrm6pUCiFj1qbdZPSnrXig1scHi 2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw
 *   cp /tmp/out.capture.json test/fixtures/close-slab-aux-devnet-census.json
 */
import { writeFileSync } from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";
import type { AccountInfo } from "@solana/web3.js";
import { PROGRAM_IDS_DEVNET_V22 } from "../../src/config/program-id-strings.js";
import { resolveMarketGeometry } from "../../src/abi/layout.js";
import {
  AUX_RENT_MARKER_PROFILE_OFF_V22,
  closeSlabAuxAccountsV22,
  readAuxRentMarkerV22,
  selectCloseSlabAuxTailV22,
} from "../../src/solana/close-slab-aux-v22.js";

const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const out = process.argv[2] ?? "/tmp/close-slab-aux-census.json";
const pick = process.argv.slice(3);
const conn = new Connection(rpc, "confirmed");
const programId = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator);

type View = { exists: boolean; owner: string | null; lamports: number; kind: number | null; dataLen: number };
const view = (a: AccountInfo<Buffer> | null): View =>
  a ? { exists: true, owner: a.owner.toBase58(), lamports: a.lamports, kind: a.data.length > 10 ? a.data[10] : null, dataLen: a.data.length }
    : { exists: false, owner: null, lamports: 0, kind: null, dataLen: 0 };

async function many(keys: PublicKey[]): Promise<(AccountInfo<Buffer> | null)[]> {
  const r: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) r.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 100))));
  return r;
}

async function main(): Promise<void> {
  const slot = await conn.getSlot();
  const heads = await conn.getProgramAccounts(programId, { dataSlice: { offset: 0, length: 16 } });
  const kinds: Record<number, number> = {};
  for (const h of heads) kinds[h.account.data[10]] = (kinds[h.account.data[10]] ?? 0) + 1;
  const marketKeys = heads.filter((h) => h.account.data[10] === 1).map((h) => h.pubkey);
  const markets = await many(marketKeys);
  const rows = [];
  const captures: Record<string, unknown> = {};
  for (let i = 0; i < marketKeys.length; i++) {
    const key = marketKeys[i];
    const info = markets[i];
    if (!info) continue;
    const data = new Uint8Array(info.data);
    let marker, all: PublicKey[];
    try {
      marker = readAuxRentMarkerV22(data);
      all = closeSlabAuxAccountsV22(programId, key, data);
    } catch (e) {
      rows.push({ market: key.toBase58(), len: data.length, error: (e as Error).message });
      continue;
    }
    const views = (await many(all)).map(view);
    const payees = views.slice(2).map((v) => (v.exists ? { owner: new PublicKey(v.owner!), lamports: v.lamports } : null));
    const tail = selectCloseSlabAuxTailV22({ programId, market: key, marketData: data, creatorFeePayees: payees });
    const g = resolveMarketGeometry(data, { parser: "census", strictLength: false });
    const mo = g.slotOff(0) + g.layout.wrapperSlot.oracleProfile + AUX_RENT_MARKER_PROFILE_OFF_V22;
    const markerHex = Buffer.from(data.subarray(mo, mo + 8)).toString("hex");
    rows.push({
      market: key.toBase58(),
      len: data.length,
      version: data[8] | (data[9] << 8),
      slots: all.length - 2,
      marker,
      markerHex,
      insUnits: { pda: all[0].toBase58(), ...views[0] },
      registry: { pda: all[1].toBase58(), ...views[1] },
      creatorFeePayeesLive: views.slice(2).filter((v) => v.exists).length,
      tail: tail.metas.map((m) => m.pubkey.toBase58()),
      missingCreatorFeePayees: tail.missingCreatorFeePayees,
    });
    captures[key.toBase58()] = {
      dataB64: Buffer.from(data).toString("base64"),
      aux: all.map((k, j) => ({ pda: k.toBase58(), ...views[j] })),
    };
  }
  writeFileSync(out, JSON.stringify({ rpc: rpc.replace(/\?.*$/, ""), slot, programId: programId.toBase58(), kinds, markets: rows }, null, 1));
  const ok = rows.filter((r) => !("error" in r)) as { market: string; registry: View }[];
  const chosen = pick.length
    ? pick
    : [...new Set([...ok.filter((r) => r.registry.exists).slice(0, 1), ...ok.slice(0, 3)].map((r) => r.market))];
  writeFileSync(
    out.replace(/\.json$/, ".capture.json"),
    JSON.stringify({ source: "devnet getProgramAccounts/getMultipleAccountsInfo (read-only), scripts/close-slab-aux-parity/devnet-census.ts", slot, programId: programId.toBase58(), markets: Object.fromEntries(chosen.map((m) => [m, captures[m]])) }),
  );
  console.log(`slot ${slot}; accounts by kind ${JSON.stringify(kinds)}; markets ${marketKeys.length}; decoded ${ok.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
