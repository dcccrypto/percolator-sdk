/**
 * isNftCurrentForPortfolio (src/abi/nft.ts:686-696) vs the percolator-nft staleness rule, per program path.
 * Tests only. Answers: can the SDK call an NFT current while the program refuses it, or the reverse?
 *
 * Paths: burn, settle (SettleFunding), hook (transfer hook Execute), emergency (EmergencyBurn), reconcile
 * (ReconcileBurnedNft). Three percolator-nft builds are modelled. Each row puts the SDK verdict next to each one:
 *
 * A. b257417 (devnet 27LWmR72, src/config/program-id-strings.ts:53-54). On 2026-12-11 the on-chain ELF
 *    (programdata 9uDHAjxT…, last deploy slot 509,429,254) hashed to sha256 a406f305…, the b257417 build recorded
 *    in percolator-nft 99373bd. NO incarnation check. Its only staleness rule is the leg's market_id:
 *      state_v16.rs:45-87,96   PositionNftV16 is 199 B; no portfolio_market_group / portfolio_id_at_mint fields
 *      state_v16.rs:153-162    verify_position_nft: magic and version == 2, else InvalidAccountData
 *      cpi_v16.rs:198-210      verify_bound_leg: active leg market_id == market_id_at_mint
 *      slab_types_v16.rs:718-756 decode_portfolio: VERSION 19 header, EXACT 10,603 B (:274), discriminator 19 (:189),
 *                              then owner == provenance owner (OwnerMismatch)
 *      processor.rs:974-978, :1014     Burn: NFT gate, decode, verify_bound_leg
 *      processor.rs:1162-1166, :1242-1244 EmergencyBurn: NFT gate; decode error BadVersion / BadAccountVersion /
 *                                      BadLayoutDiscriminator skips eligibility and unwraps (#110B); others refuse
 *      processor.rs:1398-1402  Reconcile: NFT gate only; never decodes the portfolio; releases escrow to last_holder
 *      processor.rs:1589-1594, :1621   SettleFunding: NFT gate, decode, verify_bound_leg
 *      transfer_hook.rs:567-571, :626  Execute: NFT gate, decode, verify_bound_leg, transfer_gate_check
 *    processor.rs:432-483 (mint) only writes a 199 B version-2 account, so a v3 account cannot exist on A.
 *
 * B. 95dcece (S1-2, NFT layout v3 239 B), the incarnation source the SDK cites. Not deployed.
 *      state_v16.rs:33,93,98,108  version 3; portfolio_market_group @199, portfolio_id_at_mint @231; 239 B
 *      state_v16.rs:165-174    verify_position_nft: magic and version == 3, else InvalidAccountData
 *      cpi_v16.rs:202-217      verify_portfolio_incarnation: Ok iff live id is Some(id), id != 0,
 *                              id == portfolio_id_at_mint and live market_group_id == portfolio_market_group;
 *                              else Custom(28) StalePortfolioIncarnation (error.rs:84)
 *      slab_types_v16.rs:279-281, :291 read_portfolio_id at 10,579: 0 or short -> None
 *      slab_types_v16.rs:743-781 decode_portfolio: still VERSION 19, 10,603 B, discriminator 19 (layout 19)
 *      cpi_v16.rs:221-229, processor.rs:370  bind_incarnation: mint refuses a portfolio whose id is 0
 *      processor.rs:983-987, :1026     Burn: NFT gate; decode; stale -> Custom(28)
 *      processor.rs:1180-1184, :1245-1253, :1276-1285, :1314  EmergencyBurn: stale -> burn, skip the unwrap;
 *                                      decode error as in A (#110B) -> unwrap WITHOUT the incarnation check
 *      processor.rs:1433-1437, :1504-1513, :1535  Reconcile: stale -> escrow stays; ANY decode error -> not stale
 *      processor.rs:1646-1651, :1678   SettleFunding: stale -> Custom(28)
 *      transfer_hook.rs:567-571, :624  Execute: stale -> Custom(28)
 *
 * T. b22280c1 (origin/devnet/v22-fresh-ids tip). processor.rs and transfer_hook.rs identical to 95dcece (same
 *    lines). slab_types_v16.rs moves to layout 20: discriminator 20 (:191), 10,607 B (:276), PORTFOLIO_ID_OFF
 *    10,583 (:281-283), read_portfolio_id :293, decode_portfolio :751-789. This is the layout the SDK's LAYOUT_V22 reads.
 *
 * The live market group is provenance_header.market_group_id at offset 16 (16 B header, field offset 0).
 *
 * Verdict letters per path, in order burn, settle, hook, emergency, reconcile:
 *   C  current: past the NFT, decode and incarnation gates (EmergencyBurn / Reconcile release the escrow)
 *   S  stale: Custom(28) on burn/settle/hook; EmergencyBurn / Reconcile burn or reclaim without releasing the escrow
 *   R  refused by the NFT gate (InvalidAccountData)
 *   D  refused by the portfolio decode
 * Everything else (PDA, holder ATA, portfolio_account_id == key (#110C / verify_portfolio_account_id),
 * verify_bound_leg, eligibility, transfer gate) does not depend on these fields and is the same for every row.
 * portfolio_account_id is stamped by the wrapper and re-checked by its unwrap, so it is not a reachable difference.
 *
 * Results:
 *  - vs T, on every portfolio T decodes: 0 mismatches on all 5 paths. The incarnation rule is the same on both sides.
 *  - SDK current, T refuses (D), only where the SDK parser is looser than decode_portfolio: a layout-20 portfolio
 *    that is not exactly 10,607 B, one whose owner != provenance owner (parsePortfolioV17 does not pass strictLength
 *    and does not compare owners), or a v2.1 VERSION 18 portfolio (the SDK still reads LAYOUT_V21). The wrapper never
 *    creates the first two (exact-size allocation; the owner pair is an engine invariant), and no v2.2 NFT can be
 *    bound to a VERSION 18 portfolio, so none is reachable. A send would only fail; no funds move.
 *  - T acts (C), SDK not current: only T's decode-error fallbacks. EmergencyBurn #110B (BadVersion /
 *    BadAccountVersion / BadLayoutDiscriminator only, :1276-1285) and Reconcile (ANY decode error incl. TooShort /
 *    WrongLength / OwnerMismatch, :1513) skip verify_portfolio_incarnation and CPI the unwrap. The escrow signer is
 *    the program-wide mint authority, so a STALE NFT may release the LIVE incarnation's escrow whenever the NFT build
 *    cannot decode the wrapper's portfolio layout. A length-only layout move (19 -> 20 kept VERSION 19) exposes
 *    Reconcile only (row L19 on T: TooShort, EmergencyBurn refuses); a VERSION bump exposes both (rows V20, V18).
 *    The wrapper does not stop it: UnwrapEscrowedPortfolio (percolator-prog rc23 a901ab01
 *    src/v16_program.rs:47171-47238) checks only the registry and that the portfolio is escrowed to the
 *    pinned NFT mint authority. PROGRAM-SIDE GAP to raise on percolator-nft, not an SDK bug. The SDK refuses to parse those
 *    portfolios, so it never shows such an NFT as current.
 *  - vs A, the deployed build: A pairs with layout 19 portfolios, which the SDK refuses to parse (discriminator 19),
 *    so the SDK never calls an A NFT current while A acts on it. That is the safe direction, and it ends when T is
 *    deployed. The SDK-current rows A refuses are v3 accounts, which A cannot create.
 *  - vs B: B decodes only layout 19, so on an SDK-readable layout-20 portfolio it refuses (D) or falls back.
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
import { stampHeader } from "./helpers/stamp.js";

const NFT_MAGIC = 0x5045_5243_4e46_5400n; // state_v16.rs:28 "PERCNFT\0"
const NFT_GROUP_OFF = 199; // 95dcece state_v16.rs:93
const NFT_ID_OFF = 231; // 95dcece state_v16.rs:98
const PF_MAGIC = 0x5045_5243_5631_3600n; // slab_types_v16.rs:138
const PF_VERSION = 19; // slab_types_v16.rs:171 (all three builds)
const PF_KIND = 2; // slab_types_v16.rs:173
const PF_GROUP_OFF = 16;
const PF_DISC_OFF = 114; // HEADER_LEN + provenance layout_discriminator
const PF_ACCT_VERSION_OFF = 112; // provenance version, must be 1 (slab_types_v16.rs:191 A/B, :193 T)
const PF_PROV_OWNER_OFF = 80; // provenance_header.owner
const PF_OWNER_OFF = 116; // account.owner (body start)

interface Build { name: string; nftLen: number; nftVersion: number; pfLen: number; disc: number; idOff: number | null; reconcileDecodes: boolean }
const A: Build = { name: "b257417", nftLen: 199, nftVersion: 2, pfLen: 10_603, disc: 19, idOff: null, reconcileDecodes: false };
const B: Build = { name: "95dcece", nftLen: 239, nftVersion: 3, pfLen: 10_603, disc: 19, idOff: 10_579, reconcileDecodes: true };
const T: Build = { name: "b22280c1", nftLen: 239, nftVersion: 3, pfLen: 10_607, disc: 20, idOff: 10_583, reconcileDecodes: true };

const PATHS = ["burn", "settle", "hook", "emergency", "reconcile"] as const;
type Path = (typeof PATHS)[number];
type V = "C" | "S" | "R" | "D";
type Sdk = "current" | "stale" | "unparsed";

const dv = (d: Uint8Array): DataView => new DataView(d.buffer, d.byteOffset, d.byteLength);
const eq32 = (a: Uint8Array, ao: number, b: Uint8Array, bo: number): boolean => {
  for (let i = 0; i < 32; i++) if (a[ao + i] !== b[bo + i]) return false;
  return true;
};

type DecodeErr = "TooShort" | "BadMagic" | "BadVersion" | "BadKind" | "WrongLength" | "BadLayoutDiscriminator" | "BadAccountVersion" | "OwnerMismatch";
/** decode_portfolio's gates, in program order (owner == provenance owner in every fixture). */
function decode(b: Build, pf: Uint8Array): DecodeErr | null {
  if (pf.length < 16) return "TooShort";
  const v = dv(pf);
  if (v.getBigUint64(0, true) !== PF_MAGIC) return "BadMagic";
  if (v.getUint16(8, true) !== PF_VERSION) return "BadVersion";
  if (pf[10] !== PF_KIND) return "BadKind";
  if (pf.length < b.pfLen) return "TooShort";
  if (pf.length !== b.pfLen) return "WrongLength";
  if (v.getUint16(PF_DISC_OFF, true) !== b.disc) return "BadLayoutDiscriminator";
  if (v.getUint16(PF_ACCT_VERSION_OFF, true) !== 1) return "BadAccountVersion";
  if (!eq32(pf, PF_OWNER_OFF, pf, PF_PROV_OWNER_OFF)) return "OwnerMismatch";
  return null;
}
const MIGRATION: readonly DecodeErr[] = ["BadVersion", "BadAccountVersion", "BadLayoutDiscriminator"]; // #110B

function prog(b: Build, path: Path, nft: Uint8Array, pf: Uint8Array): V {
  const gone = pf.length === 0; // closed portfolio: system-owned, empty
  if (gone && path === "settle") return "D"; // SettleFunding runs verify_portfolio_program before the NFT gate
  if (nft.length < b.nftLen) return "R";
  if (dv(nft).getBigUint64(0, true) !== NFT_MAGIC || nft[8] !== b.nftVersion) return "R";
  // portfolio_gone (A :1205, B/T :1223): EmergencyBurn burns and skips the unwrap. Every other path runs
  // verify_portfolio_program (A :1002/:1461, T :1011/:1497, hook :612) and refuses a closed account.
  if (gone) return path === "emergency" ? "S" : "D";
  if (path === "reconcile" && !b.reconcileDecodes) return "C";
  const err = decode(b, pf);
  if (err) {
    if (path === "reconcile") return "C"; // Err(_) => false: not stale, escrow released
    if (path === "emergency" && MIGRATION.includes(err)) return "C"; // #110B: unwrap, no incarnation check
    return "D";
  }
  if (b.idOff === null) return "C";
  const live = dv(pf).getBigUint64(b.idOff, true); // read_portfolio_id: 0 -> None
  const ok = live !== 0n && live === dv(nft).getBigUint64(NFT_ID_OFF, true) && eq32(pf, PF_GROUP_OFF, nft, NFT_GROUP_OFF);
  return ok ? "C" : "S";
}
const progRow = (b: Build, nft: Uint8Array, pf: Uint8Array): string => PATHS.map((p) => prog(b, p, nft, pf)).join("");

function sdk(nft: Uint8Array, pf: Uint8Array): Sdk {
  try {
    return isNftCurrentForPortfolio(parsePositionNftAccount(nft), parsePortfolioV17(pf)) ? "current" : "stale";
  } catch {
    return "unparsed";
  }
}

// Fixed keys: every run checks the same bytes.
const key = (b: number): Uint8Array => new Uint8Array(32).fill(b);
const G = key(0x11);
const H = key(0x22);

function nftBytes(o: { version: number; len: number; group?: Uint8Array; id?: bigint; magic?: bigint }): Uint8Array {
  const d = new Uint8Array(o.len);
  const v = dv(d);
  v.setBigUint64(0, o.magic ?? NFT_MAGIC, true);
  d[8] = o.version;
  d[9] = 254;
  d.set(key(0x33), 10); // portfolio_account
  d.set(key(0x44), 42); // nft_mint
  v.setBigUint64(111, 5n, true); // market_id_at_mint
  if (o.group && o.len >= NFT_GROUP_OFF + 32) d.set(o.group, NFT_GROUP_OFF);
  if (o.id !== undefined && o.len >= NFT_ID_OFF + 8) v.setBigUint64(NFT_ID_OFF, o.id, true);
  return d;
}

/** L20 = T's layout (the SDK's LAYOUT_V22); L19 = A/B's layout; V20 = an L20 account after a wrapper VERSION bump. */
function pf(shape: "L20" | "L19" | "V20" | "V18", group: Uint8Array, id: bigint, o: { len?: number; owner?: Uint8Array } = {}): Uint8Array {
  // V18 = the SDK's LAYOUT_V21 (wrapper VERSION 18, discriminator 18, 9,563 B, portfolio_id @9,539); no v2.2 build decodes it.
  const b = shape === "L19" ? B : shape === "V18" ? { ...T, pfLen: 9_563, disc: 18, idOff: 9_539 } : T;
  const d = stampHeader(new Uint8Array(o.len ?? b.pfLen), PF_KIND, shape === "V18" ? 18 : PF_VERSION, b.disc);
  if (o.owner) d.set(o.owner, PF_OWNER_OFF);
  if (shape === "V20") dv(d).setUint16(8, 20, true);
  d.set(group, PF_GROUP_OFF);
  dv(d).setBigUint64(b.idOff!, id, true);
  return d;
}

const MAX = 0xffff_ffff_ffff_ffffn;
const v3 = (group: Uint8Array, id: bigint, len = 239): Uint8Array => nftBytes({ version: 3, len, group, id });
const v2 = (): Uint8Array => nftBytes({ version: 2, len: 199 });

// The side-by-side table: [case, nft, portfolio, SDK, A b257417 (deployed), B 95dcece, T b22280c1].
const ROWS: [string, Uint8Array, Uint8Array, Sdk, string, string, string][] = [
  // Layout 20 portfolio (what the SDK reads; only T decodes it).
  ["L20: v3 bound (G,7) on live (G,7)", v3(G, 7n), pf("L20", G, 7n), "current", "RRRRR", "DDDDC", "CCCCC"],
  ["L20: v3 recreated keypair, id 7 on live 8", v3(G, 7n), pf("L20", G, 8n), "stale", "RRRRR", "DDDDC", "SSSSS"],
  ["L20: v3 other market group (H,7) on (G,7)", v3(H, 7n), pf("L20", G, 7n), "stale", "RRRRR", "DDDDC", "SSSSS"],
  ["L20: v3 id 0 on live 0 (0 == 0 never binds)", v3(G, 0n), pf("L20", G, 0n), "stale", "RRRRR", "DDDDC", "SSSSS"],
  ["L20: v3 id 0 on live 7", v3(G, 0n), pf("L20", G, 7n), "stale", "RRRRR", "DDDDC", "SSSSS"],
  ["L20: v3 id 7 on live 0 (unallocated)", v3(G, 7n), pf("L20", G, 0n), "stale", "RRRRR", "DDDDC", "SSSSS"],
  ["L20: v3 id u64::MAX on live u64::MAX", v3(G, MAX), pf("L20", G, MAX), "current", "RRRRR", "DDDDC", "CCCCC"],
  ["L20: v3 id 2^32+7 on live 7 (full u64)", v3(G, (1n << 32n) + 7n), pf("L20", G, 7n), "stale", "RRRRR", "DDDDC", "SSSSS"],
  ["L20: v3 bound, 240 B NFT (tail ignored)", v3(G, 7n, 240), pf("L20", G, 7n), "current", "RRRRR", "DDDDC", "CCCCC"],
  ["L20: legacy v2 199 B", v2(), pf("L20", G, 7n), "stale", "DDDDC", "RRRRR", "RRRRR"],
  ["L20: v2 version byte, 239 B, tail (G,7)", nftBytes({ version: 2, len: 239, group: G, id: 7n }), pf("L20", G, 7n), "stale", "DDDDC", "RRRRR", "RRRRR"],
  ["L20: v3 version byte, 238 B", nftBytes({ version: 3, len: 238, group: G }), pf("L20", G, 7n), "unparsed", "RRRRR", "RRRRR", "RRRRR"],
  ["L20: v3 version byte, 199 B", nftBytes({ version: 3, len: 199 }), pf("L20", G, 7n), "unparsed", "RRRRR", "RRRRR", "RRRRR"],
  ["L20: version 4, 239 B", nftBytes({ version: 4, len: 239, group: G, id: 7n }), pf("L20", G, 7n), "unparsed", "RRRRR", "RRRRR", "RRRRR"],
  ["L20: version 1 (v12), 239 B", nftBytes({ version: 1, len: 239, group: G, id: 7n }), pf("L20", G, 7n), "unparsed", "RRRRR", "RRRRR", "RRRRR"],
  ["L20: bad magic, v3 bound", nftBytes({ version: 3, len: 239, group: G, id: 7n, magic: 1n }), pf("L20", G, 7n), "unparsed", "RRRRR", "RRRRR", "RRRRR"],
  ["L20: 198 B NFT", nftBytes({ version: 2, len: 198 }), pf("L20", G, 7n), "unparsed", "RRRRR", "RRRRR", "RRRRR"],
  // Layout 19 portfolio (devnet 6kpg; what A and B decode; the SDK refuses discriminator 19).
  ["L19: legacy v2 199 B (deployed pairing)", v2(), pf("L19", G, 7n), "unparsed", "CCCCC", "RRRRR", "RRRRR"],
  ["L19: v3 bound (G,7)", v3(G, 7n), pf("L19", G, 7n), "unparsed", "RRRRR", "CCCCC", "DDDDC"],
  ["L19: v3 recreated, id 7 on live 8", v3(G, 7n), pf("L19", G, 8n), "unparsed", "RRRRR", "SSSSS", "DDDDC"],
  // Shapes the SDK parses but no build decodes. Unreachable for real accounts: the wrapper allocates portfolios at
  // the exact size and keeps owner == provenance owner (an engine invariant). SDK says current; T refuses.
  ["L20 10,606 B: v3 bound (G,7)", v3(G, 7n), pf("L20", G, 7n, { len: 10_606 }), "current", "RRRRR", "DDDDC", "DDDDC"],
  ["L20 10,608 B: v3 bound (G,7)", v3(G, 7n), pf("L20", G, 7n, { len: 10_608 }), "current", "RRRRR", "DDDDC", "DDDDC"],
  ["L20 owner != provenance owner: v3 bound (G,7)", v3(G, 7n), pf("L20", G, 7n, { owner: key(0x55) }), "current", "RRRRR", "DDDDC", "DDDDC"],
  ["L20 10,606 B: v3 stale (7 on live 8)", v3(G, 7n), pf("L20", G, 8n, { len: 10_606 }), "stale", "RRRRR", "DDDDC", "DDDDC"],
  ["L20 10,608 B: v3 stale (7 on live 8)", v3(G, 7n), pf("L20", G, 8n, { len: 10_608 }), "stale", "RRRRR", "DDDDC", "DDDDC"],
  ["L20 owner != provenance owner: v3 stale (7 on live 8)", v3(G, 7n), pf("L20", G, 8n, { owner: key(0x55) }), "stale", "RRRRR", "DDDDC", "DDDDC"],
  // v2.1 portfolio (VERSION 18): the SDK still parses it (LAYOUT_V21); every v2.2 build answers BadVersion (#110B).
  // Unreachable with a v3 NFT: B/T mint cannot decode a VERSION 18 portfolio, so never bound one.
  ["V18: v3 bound (G,7)", v3(G, 7n), pf("V18", G, 7n), "current", "RRRRR", "DDDCC", "DDDCC"],
  ["V18: v3 stale (7 on live 8)", v3(G, 7n), pf("V18", G, 8n), "stale", "RRRRR", "DDDCC", "DDDCC"],
  // Closed portfolio (portfolio_gone): EmergencyBurn burns without the unwrap.
  ["gone: v3 (G,7)", v3(G, 7n), new Uint8Array(0), "unparsed", "RDRRR", "DDDSD", "DDDSD"],
  ["gone: legacy v2 199 B", v2(), new Uint8Array(0), "unparsed", "DDDSD", "RDRRR", "RDRRR"],
  // Wrapper VERSION 20 (a future migration): #110B and Reconcile fall back without the incarnation check.
  ["V20: v3 recreated, id 7 on live 8", v3(G, 7n), pf("V20", G, 8n), "unparsed", "RRRRR", "DDDCC", "DDDCC"],
  ["V20: legacy v2 199 B", v2(), pf("V20", G, 7n), "unparsed", "DDDCC", "RRRRR", "RRRRR"],
];

type Mismatch = { row: string; path: Path; kind: "sdk-current-prog-not" | "sdk-not-prog-current"; prog: V };
function mismatches(b: Build): Mismatch[] {
  const out: Mismatch[] = [];
  for (const [name, nft, p] of ROWS) {
    const s = sdk(nft, p);
    for (const path of PATHS) {
      const v = prog(b, path, nft, p);
      if (s === "current" && v !== "C") out.push({ row: name, path, kind: "sdk-current-prog-not", prog: v });
      if (s !== "current" && v === "C") out.push({ row: name, path, kind: "sdk-not-prog-current", prog: v });
    }
  }
  return out;
}
const rowsOf = (ms: Mismatch[], kind: Mismatch["kind"]): string[] => [...new Set(ms.filter((m) => m.kind === kind).map((m) => m.row))];
const pathsOf = (ms: Mismatch[]): string[] => [...new Set(ms.map((m) => m.path))].sort();
const UNREACHABLE_SHAPES = ["L20 10,606 B: v3 bound (G,7)", "L20 10,608 B: v3 bound (G,7)", "L20 owner != provenance owner: v3 bound (G,7)", "V18: v3 bound (G,7)"];
const SDK_CURRENT_L20 = ["L20: v3 bound (G,7) on live (G,7)", "L20: v3 id u64::MAX on live u64::MAX", "L20: v3 bound, 240 B NFT (tail ignored)"];

describe("isNftCurrentForPortfolio vs percolator-nft staleness rule, per path", () => {
  it("the SDK reads the same offsets and lengths as the program", () => {
    expect(POSITION_NFT_STATE_LEN).toBe(T.nftLen);
    expect(POSITION_NFT_LEGACY_V2_LEN).toBe(A.nftLen);
    expect(LAYOUT_V22.portfolio.accountLen).toBe(T.pfLen);
    expect(LAYOUT_V22.engineDiscriminator).toBe(T.disc);
    expect(LAYOUT_V22.portfolio.matcherConfigOff + 104).toBe(T.idOff);
    const p = parsePortfolioV17(pf("L20", G, 0x0102_0304_0506_0708n));
    expect(p.portfolioId).toBe(0x0102_0304_0506_0708n);
    expect(p.marketGroupId.equals(new PublicKey(G))).toBe(true);
    const n = parsePositionNftAccount(v3(H, 0x1122n));
    expect(n.portfolioIdAtMint).toBe(0x1122n);
    expect(n.portfolioMarketGroup?.equals(new PublicKey(H))).toBe(true);
    expect(() => parsePortfolioV17(pf("L19", G, 7n))).toThrow();
    expect(decode(T, pf("L20", G, 7n))).toBeNull();
    expect(decode(B, pf("L19", G, 7n))).toBeNull();
  });

  it.each(ROWS.map((r) => [r[0], r] as const))("%s", (_n, [, nft, p, s, a, b, t]) => {
    expect({ sdk: sdk(nft, p), a: progRow(A, nft, p), b: progRow(B, nft, p), t: progRow(T, nft, p) }).toEqual({ sdk: s, a, b, t });
  });

  it("vs T b22280c1: 0 mismatches on any portfolio T decodes; the rest are unreachable shapes or T decode fallbacks", () => {
    const ms = mismatches(T);
    expect(ms.filter((m) => m.row.startsWith("L20:"))).toEqual([]);
    // SDK current, T refuses: only shapes T's exact decode rejects and the wrapper never creates.
    expect(rowsOf(ms, "sdk-current-prog-not")).toEqual(UNREACHABLE_SHAPES);
    expect(ms.filter((m) => m.kind === "sdk-current-prog-not").every((m) => m.prog === "D")).toBe(true);
    // T acts, SDK does not call it current: only T's decode-error fallbacks (program-side gap, see header).
    const fallbacks = ms.filter((m) => m.kind === "sdk-not-prog-current");
    expect(rowsOf(fallbacks, "sdk-not-prog-current")).toEqual([
      "L19: v3 bound (G,7)",
      "L19: v3 recreated, id 7 on live 8",
      "L20 10,606 B: v3 stale (7 on live 8)",
      "L20 10,608 B: v3 stale (7 on live 8)",
      "L20 owner != provenance owner: v3 stale (7 on live 8)",
      "V18: v3 stale (7 on live 8)",
      "V20: v3 recreated, id 7 on live 8",
    ]);
    expect(pathsOf(fallbacks)).toEqual(["emergency", "reconcile"]);
  });

  it("vs A b257417 (deployed): the SDK never calls current an NFT A can hold; A's v3 refusals are unreachable", () => {
    const ms = mismatches(A);
    expect(rowsOf(ms, "sdk-not-prog-current")).toEqual([
      "L20: legacy v2 199 B",
      "L20: v2 version byte, 239 B, tail (G,7)",
      "L19: legacy v2 199 B (deployed pairing)",
      "V20: legacy v2 199 B",
    ]);
    expect(rowsOf(ms, "sdk-current-prog-not")).toEqual([...SDK_CURRENT_L20, ...UNREACHABLE_SHAPES]);
    expect(ms.filter((m) => m.kind === "sdk-current-prog-not").every((m) => m.prog === "R")).toBe(true);
  });

  it("vs B 95dcece: SDK-current rows are refused only by B's layout-19 portfolio decode", () => {
    const ms = mismatches(B);
    expect(rowsOf(ms, "sdk-current-prog-not")).toEqual([...SDK_CURRENT_L20, ...UNREACHABLE_SHAPES]);
    expect(ms.filter((m) => m.kind === "sdk-current-prog-not").every((m) => m.prog === "D")).toBe(true);
  });
});
