/**
 * isNftCurrentForPortfolio (src/abi/nft.ts:686-696) vs the percolator-nft staleness rule, per program path.
 * Tests only. Answers: can the SDK call an NFT current while the program refuses it, or the reverse?
 *
 * Two NFT builds are modelled. Each row puts the SDK verdict next to the program verdict:
 *
 * A. b257417f (devnet 27LWmR72, src/config/program-id-strings.ts:53-54). On 2026-12-11 the on-chain ELF
 *    (programdata 9uDHAjxT…, last deploy slot 509,429,254) hashed to sha256 a406f305…, the b257417 build recorded
 *    in percolator-nft 99373bd. This build has NO incarnation check. Its staleness rule is the leg's market_id only:
 *      state_v16.rs:45-87,96   PositionNftV16 is 199 B; no portfolio_market_group / portfolio_id_at_mint fields
 *      state_v16.rs:153-162   verify_position_nft: magic and version == 2, else InvalidAccountData
 *      cpi_v16.rs:198-210     verify_bound_leg: the asset's active leg must have market_id == market_id_at_mint
 *      processor.rs:974-978   Burn: len < 199 or bad version -> InvalidAccountData; :1014 verify_bound_leg
 *      processor.rs:1162-1165 EmergencyBurn: same len/version gate; eligibility is emergency_burn_ok, market_id only
 *      processor.rs:1398-1401 Reconcile: same len/version gate; releases the escrow to last_holder, no portfolio check
 *      processor.rs:1589-1593 SettleFunding: same len/version gate; :1621 verify_bound_leg
 *      transfer_hook.rs:567-571 Execute: same len/version gate; :626 verify_bound_leg, then transfer_gate_check
 *    processor.rs:432-483 (mint) only ever writes a 199 B version-2 account, so a v3 account cannot exist here.
 *
 * B. 95dcece (S1-2, layout v3 239 B), the source the SDK cites. Same rule at devnet/v22-fresh-ids tip b22280c1,
 *    which only moves PORTFOLIO_ID_OFF from 10,579 to 10,583 (layout 20; the SDK's LAYOUT_V22). Not deployed yet.
 *      state_v16.rs:33,93,98,108 version 3; portfolio_market_group @199, portfolio_id_at_mint @231; 239 B
 *      state_v16.rs:165-174   verify_position_nft: magic and version == 3, else InvalidAccountData
 *      cpi_v16.rs:202-217     verify_portfolio_incarnation: Ok iff live id is Some(id), id != 0,
 *                             id == portfolio_id_at_mint, and live market_group_id == portfolio_market_group;
 *                             else Custom(28) StalePortfolioIncarnation (error.rs:84)
 *      slab_types_v16.rs:291  read_portfolio_id: u64 LE at PORTFOLIO_ID_OFF; 0 or short -> None
 *                             (tip b22280c1 :281-283 = 10,583, :293)
 *      cpi_v16.rs:221-229, processor.rs:370  bind_incarnation: mint refuses a portfolio whose id is 0
 *      processor.rs:983-987, :1026   Burn: len < 239 / version != 3 -> InvalidAccountData; stale -> Custom(28)
 *      processor.rs:1180-1184, :1245-1253, :1314  EmergencyBurn: stale -> burn the NFT, skip the unwrap (no release)
 *      processor.rs:1433-1437, :1504-1513, :1535  Reconcile: stale -> reclaim NFT-side rent, escrow stays
 *      processor.rs:1646-1651, :1678 SettleFunding: stale -> Custom(28)
 *      transfer_hook.rs:567-571, :624 Execute: stale -> Custom(28)
 *    The live market group is provenance_header.market_group_id, the first 32 B after the 16 B header (offset 16).
 *
 * "current" means the program would act on the NFT as the live position: Burn, SettleFunding and the hook get past
 * the layout and incarnation gates to the leg check, and EmergencyBurn and Reconcile take the escrow-release branch.
 * Everything after that point (PDA, holder ATA, verify_bound_leg, transfer gate) does not depend on these fields
 * and is the same for every row.
 *
 * Result: vs B, 0 mismatches. vs A (the deployed build) the SDK and program disagree on every NFT 27LWmR72 can
 * hold: the SDK calls a live 199 B v2 NFT stale and the program acts on it. That is the safe direction (a live
 * position is hidden; a stale one is never shown as live), and it ends when the S1-2 build is deployed. The other
 * direction (SDK current, A refuses) needs a v3 account, which A cannot create.
 */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  isNftCurrentForPortfolio,
  parsePositionNftAccount,
  POSITION_NFT_LEGACY_V2_LEN,
  POSITION_NFT_STATE_LEN,
} from "../src/abi/nft.js";
import { parsePortfolioV17 } from "../src/solana/slab.js";
import { LAYOUT_V22 } from "../src/abi/layout.js";
import { stampPortfolio } from "./helpers/stamp.js";

/** percolator-nft facts the model reads, from the files cited in the header. */
const NFT_MAGIC = 0x5045_5243_4e46_5400n; // state_v16.rs:28 "PERCNFT\0"
const A_LEN = 199; // b257417 state_v16.rs:96
const A_VERSION = 2; // b257417 state_v16.rs:31
const B_LEN = 239; // 95dcece state_v16.rs:108
const B_VERSION = 3; // 95dcece state_v16.rs:33
const B_GROUP_OFF = 199; // 95dcece state_v16.rs:93
const B_ID_OFF = 231; // 95dcece state_v16.rs:98
const PROG_PORTFOLIO_ID_OFF = 10_583; // tip b22280c1 slab_types_v16.rs:281-283 (layout 20)
const PROG_MARKET_GROUP_OFF = 16; // HEADER_LEN + offset_of!(ProvenanceHeaderV16Account, market_group_id) == 0

const PATHS = ["burn", "settle", "hook", "emergency", "reconcile"] as const;
type Path = (typeof PATHS)[number];
type Prog = "current" | "stale:28" | "stale:no-release" | "refused:InvalidAccountData";
type Sdk = "current" | "stale" | "unparsed";

const u64 = (d: Uint8Array, off: number): bigint => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(off, true);
const eq32 = (a: Uint8Array, ao: number, b: Uint8Array, bo: number): boolean => {
  for (let i = 0; i < 32; i++) if (a[ao + i] !== b[bo + i]) return false;
  return true;
};

/** Build A (b257417): only the NFT's own layout gate can decide; there is no incarnation compare. */
function progA(_path: Path, nft: Uint8Array): Prog {
  if (nft.length < A_LEN) return "refused:InvalidAccountData";
  if (u64(nft, 0) !== NFT_MAGIC || nft[8] !== A_VERSION) return "refused:InvalidAccountData";
  return "current";
}

/** Build B (95dcece / tip): layout gate, then verify_portfolio_incarnation against the raw portfolio bytes. */
function progB(path: Path, nft: Uint8Array, pf: Uint8Array): Prog {
  if (nft.length < B_LEN) return "refused:InvalidAccountData";
  if (u64(nft, 0) !== NFT_MAGIC || nft[8] !== B_VERSION) return "refused:InvalidAccountData";
  const live = pf.length >= PROG_PORTFOLIO_ID_OFF + 8 ? u64(pf, PROG_PORTFOLIO_ID_OFF) : 0n; // read_portfolio_id
  const ok = live !== 0n && live === u64(nft, B_ID_OFF) && eq32(pf, PROG_MARKET_GROUP_OFF, nft, B_GROUP_OFF);
  if (ok) return "current";
  return path === "emergency" || path === "reconcile" ? "stale:no-release" : "stale:28";
}

function sdk(nft: Uint8Array, pf: Uint8Array): Sdk {
  let n;
  try {
    n = parsePositionNftAccount(nft);
  } catch {
    return "unparsed";
  }
  return isNftCurrentForPortfolio(n, parsePortfolioV17(pf)) ? "current" : "stale";
}

// Fixed keys: no randomness, so every run checks the same bytes.
const key = (b: number): Uint8Array => new Uint8Array(32).fill(b);
const G = key(0x11);
const H = key(0x22);

function nftBytes(o: { version: number; len: number; group?: Uint8Array; id?: bigint; magic?: bigint }): Uint8Array {
  const d = new Uint8Array(o.len);
  const v = new DataView(d.buffer);
  v.setBigUint64(0, o.magic ?? NFT_MAGIC, true);
  d[8] = o.version;
  d[9] = 254;
  d.set(key(0x33), 10); // portfolio_account
  d.set(key(0x44), 42); // nft_mint
  v.setBigUint64(111, 5n, true); // market_id_at_mint
  if (o.group && o.len >= B_GROUP_OFF + 32) d.set(o.group, B_GROUP_OFF);
  if (o.id !== undefined && o.len >= B_ID_OFF + 8) v.setBigUint64(B_ID_OFF, o.id, true);
  return d;
}

function pfBytes(group: Uint8Array, id: bigint): Uint8Array {
  const d = stampPortfolio(new Uint8Array(LAYOUT_V22.portfolio.accountLen), LAYOUT_V22.version);
  d.set(group, PROG_MARKET_GROUP_OFF);
  new DataView(d.buffer).setBigUint64(PROG_PORTFOLIO_ID_OFF, id, true);
  return d;
}

const MAX = 0xffff_ffff_ffff_ffffn;
interface Row {
  name: string;
  nft: Uint8Array;
  pf: Uint8Array;
  sdk: Sdk;
  /** Program verdict per path, in PATHS order. */
  a: readonly Prog[];
  b: readonly Prog[];
}
const C5: readonly Prog[] = ["current", "current", "current", "current", "current"];
const S5: readonly Prog[] = ["stale:28", "stale:28", "stale:28", "stale:no-release", "stale:no-release"];
const R5: readonly Prog[] = ["refused:InvalidAccountData", "refused:InvalidAccountData", "refused:InvalidAccountData", "refused:InvalidAccountData", "refused:InvalidAccountData"];

// The side-by-side table. sdk = isNftCurrentForPortfolio; a = deployed b257417; b = 95dcece / tip.
const ROWS: Row[] = [
  { name: "v3 bound (group G, id 7) on live (G, 7)", nft: nftBytes({ version: 3, len: 239, group: G, id: 7n }), pf: pfBytes(G, 7n), sdk: "current", a: R5, b: C5 },
  { name: "v3 recreated keypair: id 7 on live id 8", nft: nftBytes({ version: 3, len: 239, group: G, id: 7n }), pf: pfBytes(G, 8n), sdk: "stale", a: R5, b: S5 },
  { name: "v3 other market group: (H, 7) on live (G, 7)", nft: nftBytes({ version: 3, len: 239, group: H, id: 7n }), pf: pfBytes(G, 7n), sdk: "stale", a: R5, b: S5 },
  { name: "v3 id 0 on live id 0 (0 == 0 never binds)", nft: nftBytes({ version: 3, len: 239, group: G, id: 0n }), pf: pfBytes(G, 0n), sdk: "stale", a: R5, b: S5 },
  { name: "v3 id 0 on live id 7", nft: nftBytes({ version: 3, len: 239, group: G, id: 0n }), pf: pfBytes(G, 7n), sdk: "stale", a: R5, b: S5 },
  { name: "v3 id 7 on live id 0 (unallocated)", nft: nftBytes({ version: 3, len: 239, group: G, id: 7n }), pf: pfBytes(G, 0n), sdk: "stale", a: R5, b: S5 },
  { name: "v3 id u64::MAX on live u64::MAX", nft: nftBytes({ version: 3, len: 239, group: G, id: MAX }), pf: pfBytes(G, MAX), sdk: "current", a: R5, b: C5 },
  { name: "v3 id 2^32+7 on live 7 (full u64 compared)", nft: nftBytes({ version: 3, len: 239, group: G, id: (1n << 32n) + 7n }), pf: pfBytes(G, 7n), sdk: "stale", a: R5, b: S5 },
  { name: "v3 bound, 240 B (trailing byte ignored)", nft: nftBytes({ version: 3, len: 240, group: G, id: 7n }), pf: pfBytes(G, 7n), sdk: "current", a: R5, b: C5 },
  { name: "legacy v2 199 B", nft: nftBytes({ version: 2, len: 199 }), pf: pfBytes(G, 7n), sdk: "stale", a: C5, b: R5 },
  { name: "v2 version byte, 239 B, tail looks bound (G, 7)", nft: nftBytes({ version: 2, len: 239, group: G, id: 7n }), pf: pfBytes(G, 7n), sdk: "stale", a: C5, b: R5 },
  { name: "v3 version byte, 238 B", nft: nftBytes({ version: 3, len: 238, group: G }), pf: pfBytes(G, 7n), sdk: "unparsed", a: R5, b: R5 },
  { name: "v3 version byte, 199 B", nft: nftBytes({ version: 3, len: 199 }), pf: pfBytes(G, 7n), sdk: "unparsed", a: R5, b: R5 },
  { name: "version 4, 239 B", nft: nftBytes({ version: 4, len: 239, group: G, id: 7n }), pf: pfBytes(G, 7n), sdk: "unparsed", a: R5, b: R5 },
  { name: "version 1 (v12), 239 B", nft: nftBytes({ version: 1, len: 239, group: G, id: 7n }), pf: pfBytes(G, 7n), sdk: "unparsed", a: R5, b: R5 },
  { name: "bad magic, v3 bound", nft: nftBytes({ version: 3, len: 239, group: G, id: 7n, magic: 1n }), pf: pfBytes(G, 7n), sdk: "unparsed", a: R5, b: R5 },
  { name: "198 B", nft: nftBytes({ version: 2, len: 198 }), pf: pfBytes(G, 7n), sdk: "unparsed", a: R5, b: R5 },
];

type Mismatch = "sdk-current-prog-not" | "sdk-not-prog-current";
function mismatch(s: Sdk, p: Prog): Mismatch | null {
  if (s === "current" && p !== "current") return "sdk-current-prog-not";
  if (s !== "current" && p === "current") return "sdk-not-prog-current";
  return null;
}

describe("isNftCurrentForPortfolio vs percolator-nft staleness rule, per path", () => {
  it("the SDK and the model read the same offsets as the program", () => {
    expect(POSITION_NFT_STATE_LEN).toBe(B_LEN);
    expect(POSITION_NFT_LEGACY_V2_LEN).toBe(A_LEN);
    expect(LAYOUT_V22.portfolio.matcherConfigOff + 104).toBe(PROG_PORTFOLIO_ID_OFF);
    const p = parsePortfolioV17(pfBytes(G, 0x0102_0304_0506_0708n));
    expect(p.portfolioId).toBe(0x0102_0304_0506_0708n);
    expect(p.marketGroupId.equals(new PublicKey(G))).toBe(true);
    const n = parsePositionNftAccount(nftBytes({ version: 3, len: 239, group: H, id: 0x1122n }));
    expect(n.portfolioIdAtMint).toBe(0x1122n);
    expect(n.portfolioMarketGroup?.equals(new PublicKey(H))).toBe(true);
  });

  it.each(ROWS.map((r) => [r.name, r] as const))("%s", (_n, r) => {
    expect(sdk(r.nft, r.pf)).toBe(r.sdk);
    expect(PATHS.map((p) => progA(p, r.nft))).toEqual(r.a);
    expect(PATHS.map((p) => progB(p, r.nft, r.pf))).toEqual(r.b);
  });

  it("vs 95dcece / tip (the S1-2 source the SDK mirrors): 0 mismatches on any path", () => {
    const bad = ROWS.flatMap((r) => PATHS.map((p) => ({ row: r.name, p, m: mismatch(sdk(r.nft, r.pf), progB(p, r.nft, r.pf)) }))).filter((x) => x.m);
    expect(bad).toEqual([]);
  });

  it("vs deployed b257417: the only disagreements are the layout skew (pinned)", () => {
    const bad = ROWS.flatMap((r) => PATHS.map((p) => ({ row: r.name, p, m: mismatch(sdk(r.nft, r.pf), progA(p, r.nft)) }))).filter((x) => x.m);
    const byKind = (k: Mismatch): string[] => [...new Set(bad.filter((x) => x.m === k).map((x) => x.row))];
    // SDK hides a 199 B NFT that A acts on, on all 5 paths. Safe direction; ends when S1-2 is deployed.
    expect(byKind("sdk-not-prog-current")).toEqual(["legacy v2 199 B", "v2 version byte, 239 B, tail looks bound (G, 7)"]);
    // SDK calls a bound v3 current; A refuses it (InvalidAccountData). A's mint never writes v3, so unreachable.
    expect(byKind("sdk-current-prog-not")).toEqual([
      "v3 bound (group G, id 7) on live (G, 7)",
      "v3 id u64::MAX on live u64::MAX",
      "v3 bound, 240 B (trailing byte ignored)",
    ]);
    expect(bad.length).toBe(5 * 5);
  });
});
