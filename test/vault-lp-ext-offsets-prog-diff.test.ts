/**
 * Differential test: the `VaultLpExtV19` record constants in `src/abi/p2b-earn.ts` against percolator-prog
 * rc23, computed from the Rust source, not copied from it.
 *
 * Rust source was read with `git show` only (no checkout, no cargo):
 *   percolator-prog origin/feat/v22-rc23-2026-10-22 @ 6dc0c019801c254ef9ed387173c27d0216798676, src/v16_program.rs
 *
 * How it works: the struct bodies of `VaultLpExtV19` (:7627-7653) and `LpVaultRegistryV16` (:7220-7237) are
 * copied below as text. A small `#[repr(C)]` layout engine parses those lines and computes every field
 * offset from field order, sizes and alignment. It runs twice: once with SBF alignment (u128 align 8) and once
 * with host alignment (u128 align 16, rustc >= 1.77 on x86_64 / aarch64). Every SDK constant is compared
 * to the computed value, and each comparison is a row in `ROWS` with its prog file:line. When percolator-prog
 * is checked out next to this repo (`~/agent-work/percolator-prog` or PERCOLATOR_PROG_DIR), the last block
 * re-reads every cited line at the pinned SHA and checks the copies. CI skips that block because it has no
 * sibling repo, but the computed checks still run there.
 *
 * Live check: two real devnet ext records and their registries (slot 532699491, 2026-12-13) are pinned
 * below. They are decoded with the SDK and with an independent reader built from the computed offsets.
 * At capture time all 33 kind-10 records on the two v2.2 wrappers (22 on 5NGg, 11 on 6kpg) agreed between
 * both readers, re-derived their PDA from the stored bump, and had registry byte 161 == 1. other_flow,
 * cushion_accrued and deallocated_total were 0 on every live record, so the synthetic block covers those
 * bytes. Capture harness: ~/agent-work/J-20261213-SDK-DIFF-VAULTLPEXTOFFSETSPROG-live (fetch.mts, regs.mts).
 *
 * Overlap: `test/p2b-earn.test.ts` pins the same constants against `offset_of!` from a fixture built at
 * prog d9e3e2d7 (draft #526). That is an older commit than rc23, and the fixture predates #641
 * `other_flow`, so it does not cover this source. No existing test pins these constants byte-for-byte against
 * rc23 source, so nothing is skipped. `test/lev-guard-v22-wire-rust.test.ts` pins only the seed (a
 * different commit and line).
 */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import {
  KIND_VAULT_LP_EXT_P2B,
  LP_VAULT_REGISTRY_BOND_FLAG_OFF_P2B,
  LP_VAULT_REGISTRY_EXT_FLAG_OFF_P2B,
  VAULT_LP_EXT_ACCOUNT_LEN_P2B,
  VAULT_LP_EXT_BODY_LEN_P2B,
  VAULT_LP_EXT_FIELD_OFF_P2B,
  VAULT_LP_EXT_OTHER_FLOW_BYTES_P2B,
  VAULT_LP_EXT_OTHER_FLOW_OFF_P2B,
  VAULT_LP_EXT_SEED_P2B,
  VAULT_LP_EXT_TAIL_INDEX_P2B,
  VAULT_LP_EXT_VERSION_P2B,
} from "../src/abi/p2b-earn.js";
import {
  decodeVaultLpExtV19,
  deriveVaultLpExtP2b,
  isLpVaultRegistryBondP2b,
  isLpVaultRegistryExtP2b,
} from "../src/solana/p2b-earn.js";

const PROG_SHA = "6dc0c019801c254ef9ed387173c27d0216798676";
const F = "src/v16_program.rs";

// ---------------------------------------------------------------------------------------------
// Rust source copies (each line re-read at PROG_SHA by the live block)
// ---------------------------------------------------------------------------------------------

/** v16_program.rs line -> exact trimmed text. Struct bodies are parsed; the rest are cited constants / call sites. */
const SRC: Record<number, string> = {
  158: "pub const HEADER_LEN: usize = 16;",
  548: "pub const VAULT_LP_REGISTRY_BOUND_FLAG_IDX: usize = 0;",
  623: "pub const KIND_VAULT_LP_EXT: u8 = 10;",
  624: 'pub const VAULT_LP_EXT_SEED: &[u8] = b"vault_lp_ext";',
  625: "pub const VAULT_LP_EXT_VERSION: u8 = 1;",
  631: "pub const VAULT_LP_REGISTRY_EXT_FLAG_IDX: usize = 1;",
  648: "pub const VAULT_LP_REGISTRY_BOND_FLAG_IDX: usize = 2;",
  // LpVaultRegistryV16 (#[repr(C)] Pod at :7218)
  7220: "pub struct LpVaultRegistryV16 {",
  7221: "pub market_group: [u8; 32],             // 0..32",
  7222: "pub lp_mint: [u8; 32],                  // 32..64",
  7223: "pub total_lp_shares_outstanding: u128,  // 64..80",
  7224: "pub insurance_fee_snapshot_atoms: u128, // 80..96",
  7225: "pub fee_distribution_total_atoms: u128, // 96..112",
  7226: "pub epoch: u64,                         // 112..120",
  7227: "pub redemption_cooldown_slots: u64,     // 120..128",
  7228: "pub fee_share_bps: u16,                 // 128..130",
  7229: "pub oi_reservation_threshold_bps: u16,  // 130..132",
  7230: "pub domain: u16,                        // 132..134",
  7231: "pub paused: u8,                         // 134",
  7232: "pub version: u8,                        // 135",
  7233: "pub bump: u8,                           // 136",
  7234: "pub mint_bump: u8,                      // 137",
  7235: "pub _padding: [u8; 6],                  // 138..144",
  7236: "pub _reserved: [u8; 16],                // 144..160",
  7237: "}",
  7241: "HEADER_LEN + core::mem::size_of::<LpVaultRegistryV16>()",
  7600: "match reg._reserved[crate::constants::VAULT_LP_REGISTRY_EXT_FLAG_IDX] {",
  7774: "match reg._reserved[crate::constants::VAULT_LP_REGISTRY_BOND_FLAG_IDX] {",
  7617: "&[crate::constants::VAULT_LP_EXT_SEED, market_group.as_ref()],",
  // VaultLpExtV19 (#[repr(C)] Pod at :7625)
  7627: "pub struct VaultLpExtV19 {",
  7628: "pub market_group: [u8; 32], // 0..32",
  7631: "pub allocated_atoms: u128, // 32..48",
  7634: "pub cushion_accrued_atoms: u128, // 48..64",
  7636: "pub allocated_total_atoms: u128, // 64..80",
  7637: "pub deallocated_total_atoms: u128, // 80..96",
  7639: "pub alloc_alpha_bps: u16, // 96..98",
  7641: "pub alloc_buffer_bps: u16, // 98..100",
  7643: "pub cushion_target_bps: u16, // 100..102",
  7644: "pub cushion_share_bps: u16, // 102..104",
  7645: "pub version: u8, // 104",
  7646: "pub bump: u8,    // 105",
  7652: "pub other_flow: [u8; 22], // 106..128",
  7653: "}",
  7654: "const _: () = assert!(core::mem::size_of::<VaultLpExtV19>() == 128);",
  7660: "HEADER_LEN + core::mem::size_of::<VaultLpExtV19>()",
  7681: "pub const OTHER_FLOW_BYTES: usize = 11;",
  7686: "let o = if out { OTHER_FLOW_BYTES } else { 0 };",
  7688: "b[..OTHER_FLOW_BYTES].copy_from_slice(&self.other_flow[o..o + OTHER_FLOW_BYTES]);",
  // Ext tails. Dispatch -> handler -> load_vault_lp_ext_if_flagged(.., idx, ..).
  11164: "78 => Self::LpVaultCrankFees {",
  11340: "97 => Self::WithdrawJuniorTranche {",
  11343: "98 => Self::VaultLpRecall {",
  18195: "handle_lp_vault_crank_fees(program_id, accounts, domain)",
  18385: "handle_withdraw_junior_tranche(program_id, accounts, amount)",
  18387: "Instruction::VaultLpRecall {",
  18390: "} => handle_vault_lp_recall(program_id, accounts, amount, target_domain),",
  // tag 78: base [0..5], bound vault-LP tail [6], then the ext at [7] (via p2b_credit_bound_fee_leg -> p2b_fee_waterfall)
  37536: "fn handle_lp_vault_crank_fees<'a>(",
  37551: "let system_program_ai = account(accounts, 5)?;",
  37591: "6,",
  37712: "p2b_credit_bound_fee_leg(program_id, accounts, st, available)?;",
  38046: "fn p2b_credit_bound_fee_leg<'a>(",
  38064: "p2b_fee_waterfall(program_id, accounts, &st, rest, bond_claim)?",
  38331: "fn p2b_fee_waterfall<'a>(",
  38350: "load_vault_lp_ext_if_flagged(program_id, accounts, 7, market_ai.key, registry)?",
  // tag 97: base [0..10], ext at [11]
  41846: "fn handle_withdraw_junior_tranche<'a>(",
  41861: "let token_program = account(accounts, 10)?;",
  41917: "let ext = load_vault_lp_ext_if_flagged(program_id, accounts, 11, market_ai.key, &registry)?;",
  // tag 98: base [0..7], ext at [8]
  42093: "fn handle_vault_lp_recall<'a>(",
  42106: "let system_program_ai = account(accounts, 7)?;",
  42150: "let ext = load_vault_lp_ext_if_flagged(program_id, accounts, 8, market_ai.key, &registry)?;",
  42345: "fn load_vault_lp_ext_if_flagged<'a>(",
};

// ---------------------------------------------------------------------------------------------
// #[repr(C)] layout engine
// ---------------------------------------------------------------------------------------------

type Field = { name: string; off: number; size: number };

/** Size and alignment of a Rust Pod field type. `u128Align` is 8 on SBF and 16 on 64-bit hosts (rustc >= 1.77). */
function typeInfo(ty: string, u128Align: number): { size: number; align: number } {
  const prim: Record<string, [number, number]> = { u8: [1, 1], u16: [2, 2], u32: [4, 4], u64: [8, 8], u128: [16, u128Align] };
  const arr = /^\[\s*(\w+)\s*;\s*(\d+)\s*\]$/.exec(ty);
  if (arr) {
    const e = typeInfo(arr[1], u128Align);
    return { size: e.size * Number(arr[2]), align: e.align };
  }
  const p = prim[ty];
  if (!p) throw new Error(`unknown field type ${ty}`);
  return { size: p[0], align: p[1] };
}

/** Parse `pub struct X {` .. `}` out of the source lines (comments stripped) and lay it out as #[repr(C)]. */
function reprC(lines: Record<number, string>, startLine: number, u128Align: number) {
  if (!/^pub struct \w+ \{$/.test(lines[startLine])) throw new Error(`:${startLine} is not a struct start`);
  const fields: Field[] = [];
  let off = 0;
  let maxAlign = 1;
  let padding = 0;
  const ks = Object.keys(lines).map(Number).filter((l) => l > startLine).sort((a, b) => a - b);
  for (const l of ks) {
    const t = lines[l].replace(/\/\/.*$/, "").trim();
    if (t === "}") break;
    const m = /^pub (\w+): (.+),$/.exec(t);
    if (!m) throw new Error(`:${l} is not a field: ${t}`);
    const { size, align } = typeInfo(m[2].trim(), u128Align);
    const aligned = Math.ceil(off / align) * align;
    padding += aligned - off;
    fields.push({ name: m[1], off: aligned, size });
    off = aligned + size;
    maxAlign = Math.max(maxAlign, align);
  }
  const size = Math.ceil(off / maxAlign) * maxAlign;
  padding += size - off;
  return { fields, size, padding, at: (n: string) => fields.find((f) => f.name === n)! };
}

const constNum = (line: number) => Number(/= (\d+);$/.exec(SRC[line])![1]);

const EXT_SBF = reprC(SRC, 7627, 8);
const EXT_HOST = reprC(SRC, 7627, 16);
const REG_SBF = reprC(SRC, 7220, 8);
const REG_HOST = reprC(SRC, 7220, 16);
const HEADER_LEN = constNum(158);
const OTHER_FLOW_BYTES = constNum(7681);

/** Map an SDK field key to the rc23 field name. `padding`/`reserved` are pre-#641 names, see the stale-key test. */
const NAME: Record<string, string> = {
  marketGroup: "market_group", allocatedAtoms: "allocated_atoms", cushionAccruedAtoms: "cushion_accrued_atoms",
  allocatedTotalAtoms: "allocated_total_atoms", deallocatedTotalAtoms: "deallocated_total_atoms",
  allocAlphaBps: "alloc_alpha_bps", allocBufferBps: "alloc_buffer_bps", cushionTargetBps: "cushion_target_bps",
  cushionShareBps: "cushion_share_bps", version: "version", bump: "bump", padding: "other_flow",
};

/** Tail index of the ext account: the literal `idx` argument of `load_vault_lp_ext_if_flagged` in the tag's handler chain. */
const extIdxAt = (line: number) => Number(/load_vault_lp_ext_if_flagged\(program_id, accounts, (\d+),/.exec(SRC[line])![1]);
/** Highest base account index (`account(accounts, N)`) the handler reads before the ext. */
const baseMaxAt = (line: number) => Number(/account\(accounts, (\d+)\)/.exec(SRC[line])![1]);

// ---------------------------------------------------------------------------------------------
// One row per SDK constant: SDK value, prog-derived value, prog file:line
// ---------------------------------------------------------------------------------------------

type Row = { sdk: string; sdkValue: number | string; prog: number | string; at: string };
const ROWS: Row[] = [
  { sdk: "KIND_VAULT_LP_EXT_P2B", sdkValue: KIND_VAULT_LP_EXT_P2B, prog: constNum(623), at: `${F}:623` },
  { sdk: "VAULT_LP_EXT_BODY_LEN_P2B", sdkValue: VAULT_LP_EXT_BODY_LEN_P2B, prog: EXT_SBF.size, at: `${F}:7627-7653 (size_of, assert :7654)` },
  { sdk: "VAULT_LP_EXT_ACCOUNT_LEN_P2B", sdkValue: VAULT_LP_EXT_ACCOUNT_LEN_P2B, prog: HEADER_LEN + EXT_SBF.size, at: `${F}:7660 (HEADER_LEN :158)` },
  { sdk: "VAULT_LP_EXT_VERSION_P2B", sdkValue: VAULT_LP_EXT_VERSION_P2B, prog: constNum(625), at: `${F}:625` },
  { sdk: "VAULT_LP_EXT_SEED_P2B", sdkValue: VAULT_LP_EXT_SEED_P2B, prog: /b"([^"]+)"/.exec(SRC[624])![1], at: `${F}:624 (PDA seeds :7617)` },
  ...Object.entries(VAULT_LP_EXT_FIELD_OFF_P2B)
    .filter(([k]) => k !== "reserved")
    .map(([k, v]) => ({ sdk: `VAULT_LP_EXT_FIELD_OFF_P2B.${k}`, sdkValue: v, prog: EXT_SBF.at(NAME[k]).off, at: `${F}:7627-7652 (${NAME[k]})` })),
  { sdk: "VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.in", sdkValue: VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.in, prog: EXT_SBF.at("other_flow").off + 0, at: `${F}:7652 + :7686 (o = 0)` },
  { sdk: "VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.out", sdkValue: VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.out, prog: EXT_SBF.at("other_flow").off + OTHER_FLOW_BYTES, at: `${F}:7652 + :7686 (o = OTHER_FLOW_BYTES)` },
  { sdk: "VAULT_LP_EXT_OTHER_FLOW_BYTES_P2B", sdkValue: VAULT_LP_EXT_OTHER_FLOW_BYTES_P2B, prog: OTHER_FLOW_BYTES, at: `${F}:7681` },
  { sdk: "VAULT_LP_EXT_TAIL_INDEX_P2B[78]", sdkValue: VAULT_LP_EXT_TAIL_INDEX_P2B[78], prog: extIdxAt(38350), at: `${F}:38350 (78 :11164 -> :37536 -> :37712 -> :38064)` },
  { sdk: "VAULT_LP_EXT_TAIL_INDEX_P2B[97]", sdkValue: VAULT_LP_EXT_TAIL_INDEX_P2B[97], prog: extIdxAt(41917), at: `${F}:41917 (97 :11340 -> :18385 -> :41846)` },
  { sdk: "VAULT_LP_EXT_TAIL_INDEX_P2B[98]", sdkValue: VAULT_LP_EXT_TAIL_INDEX_P2B[98], prog: extIdxAt(42150), at: `${F}:42150 (98 :11343 -> :18387-18390 -> :42093)` },
  { sdk: "LP_VAULT_REGISTRY_EXT_FLAG_OFF_P2B", sdkValue: LP_VAULT_REGISTRY_EXT_FLAG_OFF_P2B, prog: HEADER_LEN + REG_SBF.at("_reserved").off + constNum(631), at: `${F}:7236 + :631 (read :7600)` },
  { sdk: "LP_VAULT_REGISTRY_BOND_FLAG_OFF_P2B", sdkValue: LP_VAULT_REGISTRY_BOND_FLAG_OFF_P2B, prog: HEADER_LEN + REG_SBF.at("_reserved").off + constNum(648), at: `${F}:7236 + :648 (read :7774)` },
];

describe(`VaultLpExtV19 / registry flags / ext tails: SDK vs prog rc23 ${PROG_SHA.slice(0, 8)} (computed repr(C))`, () => {
  it("has a row for each goal-listed SDK constant (5 record consts, 12 field keys (stale `reserved` tested apart), 3 other_flow, 3 tails, 2 flags)", () => {
    expect(ROWS.map((r) => r.sdk)).toEqual(expect.arrayContaining([
      "KIND_VAULT_LP_EXT_P2B", "VAULT_LP_EXT_BODY_LEN_P2B", "VAULT_LP_EXT_ACCOUNT_LEN_P2B", "VAULT_LP_EXT_VERSION_P2B", "VAULT_LP_EXT_SEED_P2B",
      "VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.in", "VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.out", "VAULT_LP_EXT_OTHER_FLOW_BYTES_P2B",
      "VAULT_LP_EXT_TAIL_INDEX_P2B[78]", "VAULT_LP_EXT_TAIL_INDEX_P2B[97]", "VAULT_LP_EXT_TAIL_INDEX_P2B[98]",
      "LP_VAULT_REGISTRY_EXT_FLAG_OFF_P2B", "LP_VAULT_REGISTRY_BOND_FLAG_OFF_P2B",
    ]));
    expect(ROWS.length).toBe(5 + 12 + 3 + 3 + 2);
    expect(Object.keys(VAULT_LP_EXT_TAIL_INDEX_P2B).sort()).toEqual(["78", "97", "98"]);
  });

  it.each(ROWS.map((r) => [r.sdk, r.sdkValue, r.prog, r.at] as const))("%s: SDK %s == prog %s (%s)", (_n, sdkValue, prog) => {
    expect(sdkValue).toBe(prog);
  });

  it("both structs are Pod: no implicit padding, and SBF (u128 align 8) == host (align 16) layouts", () => {
    for (const [sbf, host, size] of [[EXT_SBF, EXT_HOST, 128], [REG_SBF, REG_HOST, 160]] as const) {
      expect(sbf.padding).toBe(0);
      expect(host.padding).toBe(0);
      expect(sbf.size).toBe(size);
      expect(host.fields).toEqual(sbf.fields);
      expect(host.size).toBe(sbf.size);
    }
  });

  it("the layout engine agrees with every `// a..b` comment on the struct lines (sanity, not the oracle)", () => {
    for (const [lay, start, end] of [[EXT_SBF, 7628, 7652], [REG_SBF, 7221, 7236]] as const) {
      for (let l = start; l <= end; l++) {
        if (!SRC[l]) continue;
        const name = /^pub (\w+):/.exec(SRC[l])![1];
        const c = /\/\/ (\d+)(?:\.\.(\d+))?$/.exec(SRC[l])!;
        const f = lay.at(name);
        expect([f.off, f.off + f.size], `:${l} ${name}`).toEqual([Number(c[1]), Number(c[2] ?? Number(c[1]) + 1)]);
      }
    }
  });

  it("other_flow is exactly two 11-byte counters filling 106..128 (in, then out)", () => {
    const of = EXT_SBF.at("other_flow");
    expect(of.size).toBe(2 * OTHER_FLOW_BYTES);
    expect(of.off + of.size).toBe(EXT_SBF.size);
    expect(VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.out + VAULT_LP_EXT_OTHER_FLOW_BYTES_P2B).toBe(VAULT_LP_EXT_BODY_LEN_P2B);
  });

  it("each ext tail index sits right after the handler's base accounts (78 also has the bound vault-LP tail [6])", () => {
    expect(baseMaxAt(37551) + 1).toBe(6); // tag 78 base [0..5]
    expect(Number(SRC[37591].replace(",", ""))).toBe(6); // load_bound_vault_lp_tail(6, ..)
    expect(VAULT_LP_EXT_TAIL_INDEX_P2B[78]).toBe(6 + 1);
    expect(VAULT_LP_EXT_TAIL_INDEX_P2B[97]).toBe(baseMaxAt(41861) + 1);
    expect(VAULT_LP_EXT_TAIL_INDEX_P2B[98]).toBe(baseMaxAt(42106) + 1);
  });

  it("registry flags: ext and bond bytes are distinct from the bound flag (_reserved[0] = 160)", () => {
    const bound = HEADER_LEN + REG_SBF.at("_reserved").off + constNum(548);
    expect(bound).toBe(160);
    expect(new Set([bound, LP_VAULT_REGISTRY_EXT_FLAG_OFF_P2B, LP_VAULT_REGISTRY_BOND_FLAG_OFF_P2B]).size).toBe(3);
    expect(HEADER_LEN + REG_SBF.size).toBe(176); // lp_vault_registry_account_len() :7241
  });

  it("stale key: VAULT_LP_EXT_FIELD_OFF_P2B.reserved (112) has no rc23 field; it falls inside other_in, and no SDK reader uses it", () => {
    // #641 merged the old `_padding[6] + _reserved[16]` into `other_flow: [u8; 22]` at 106. `padding: 106` still points at the
    // start of other_flow. `reserved: 112` is a leftover name: body 112 is byte 6 of the other_in counter (106..117).
    // decodeVaultLpExtV19 reads other_in/out from VAULT_LP_EXT_OTHER_FLOW_OFF_P2B and never reads F.reserved
    // (src/solana/p2b-earn.ts:176-192), so the leftover changes no decoded value.
    expect(EXT_SBF.fields.some((f) => f.off === VAULT_LP_EXT_FIELD_OFF_P2B.reserved)).toBe(false);
    expect(VAULT_LP_EXT_FIELD_OFF_P2B.reserved).toBeGreaterThan(VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.in);
    expect(VAULT_LP_EXT_FIELD_OFF_P2B.reserved).toBeLessThan(VAULT_LP_EXT_OTHER_FLOW_OFF_P2B.in + OTHER_FLOW_BYTES);
  });
});

// ---------------------------------------------------------------------------------------------
// Decode: SDK reader vs a reader built only from the computed offsets
// ---------------------------------------------------------------------------------------------

/** Independent prog-derived reader: every offset comes from `EXT_SBF`, none from the SDK. */
function progRead(d: Uint8Array) {
  const le = (o: number, n: number) => { let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(d[HEADER_LEN + o + i]); return v; };
  const f = (n: string) => { const x = EXT_SBF.at(n); return le(x.off, x.size); };
  const of = EXT_SBF.at("other_flow").off;
  return {
    marketGroup: new PublicKey(d.subarray(HEADER_LEN, HEADER_LEN + 32)).toBase58(),
    allocatedAtoms: f("allocated_atoms"), cushionAccruedAtoms: f("cushion_accrued_atoms"),
    allocatedTotalAtoms: f("allocated_total_atoms"), deallocatedTotalAtoms: f("deallocated_total_atoms"),
    allocAlphaBps: Number(f("alloc_alpha_bps")), allocBufferBps: Number(f("alloc_buffer_bps")),
    cushionTargetBps: Number(f("cushion_target_bps")), cushionShareBps: Number(f("cushion_share_bps")),
    version: Number(f("version")), bump: Number(f("bump")),
    otherInAtoms: le(of, OTHER_FLOW_BYTES), otherOutAtoms: le(of + OTHER_FLOW_BYTES, OTHER_FLOW_BYTES),
  };
}
function sdkRead(d: Uint8Array) {
  const x = decodeVaultLpExtV19(d);
  return {
    marketGroup: x.marketGroup.toBase58(), allocatedAtoms: x.allocatedAtoms, cushionAccruedAtoms: x.cushionAccruedAtoms,
    allocatedTotalAtoms: x.allocatedTotalAtoms, deallocatedTotalAtoms: x.deallocatedTotalAtoms, allocAlphaBps: x.allocAlphaBps,
    allocBufferBps: x.allocBufferBps, cushionTargetBps: x.cushionTargetBps, cushionShareBps: x.cushionShareBps, version: x.version,
    bump: x.bump, otherInAtoms: x.otherInAtoms, otherOutAtoms: x.otherOutAtoms,
  };
}
const unhex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

/** Live devnet captures, slot 532699491 (2026-12-13), read-only getProgramAccounts / getMultipleAccounts. */
const LIVE = [
  {
    label: "5NGg live v2.2 wrapper: allocated, cushion dials 2000/5000, no bond",
    program: "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe",
    ext: "v7nrvbGUqAF6mtWD75aN72PADbeFtjcgK3YX5JjZ3UQ",
    extHex: "003631564352455013000a00000000003dff5f1ef93e8afb7cec412733c51e68d5b881aaedbf5c23c3cffe29186a0fb0ea85eb0e00000000000000000000000000000000000000000000000000000000ea85eb0e000000000000000000000000000000000000000000000000000000008813b80bd007881301fe00000000000000000000000000000000000000000000",
    registry: "4K9mt9Wk68HpfPSds75rfrJW5TybfY2SbD2pDxPBptNU",
    regHex: "003631564352455013000500000000003dff5f1ef93e8afb7cec412733c51e68d5b881aaedbf5c23c3cffe29186a0fb0f6782f749d2b528952c4ee8fa6538fac1ec014bb09146e2ff4437f950454a1fe0065cd1d00000000000000000000000000000000000000000000000000000000d4a6090000000000000000000000000000000000000000009600000000000000e803401f00000001fefc00000000000001010000000000000000000000000000",
    expect: { allocatedAtoms: 250316266n, cushionTargetBps: 2000, cushionShareBps: 5000, bump: 254, bond: false },
  },
  {
    label: "6kpg SDK v2.2 wrapper: allocated, cushion 0/0, bond tranche flagged",
    program: "6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM",
    ext: "3TMyF6UupVfQhtFA2RQTUov35VTZ6tCVMaA2NiwvdgWy",
    extHex: "003631564352455013000a000000000010208194be8c155caaafacfe52150a52b30d189d634c74a719367e531c484291b63b736800000000000000000000000000000000000000000000000000000000b63b7368000000000000000000000000000000000000000000000000000000008813b80b0000000001fd00000000000000000000000000000000000000000000",
    registry: "9GMV5yoxrnrU2jB9YVxWuP2vzwzEDjXQ37ye9eK6X3Lc",
    regHex: "0036315643524550130005000000000010208194be8c155caaafacfe52150a52b30d189d634c74a719367e531c484291989cc9b74c5675cff1a0c83d7ca5a50f5aec27e089c92e6e0b338d17dde815b82be068cf000000000000000000000000000000000000000000000000000000006cb4480000000000000000000000000000000000000000009600000000000000e803401f00000001fdfd00000000000001010100000000000000000000000000",
    expect: { allocatedAtoms: 1752382390n, cushionTargetBps: 0, cushionShareBps: 0, bump: 253, bond: true },
  },
] as const;

describe("live devnet ext records (slot 532699491): SDK decode == prog-offset decode", () => {
  it.each(LIVE.map((r) => [r.label, r] as const))("%s", (_l, r) => {
    const d = unhex(r.extHex);
    expect(d.length).toBe(VAULT_LP_EXT_ACCOUNT_LEN_P2B);
    expect(d[10]).toBe(KIND_VAULT_LP_EXT_P2B);
    const p = progRead(d);
    expect(sdkRead(d)).toEqual(p);
    expect(p).toMatchObject({ allocatedAtoms: r.expect.allocatedAtoms, allocatedTotalAtoms: r.expect.allocatedAtoms, allocAlphaBps: 5000, allocBufferBps: 3000, cushionTargetBps: r.expect.cushionTargetBps, cushionShareBps: r.expect.cushionShareBps, version: 1, bump: r.expect.bump });
    // Seed: the stored account is ["vault_lp_ext", market_group] at the stored bump, and the SDK derive finds the same key.
    const prog = new PublicKey(r.program);
    const market = new PublicKey(p.marketGroup);
    expect(PublicKey.createProgramAddressSync([Buffer.from(VAULT_LP_EXT_SEED_P2B), market.toBytes(), Buffer.from([p.bump])], prog).toBase58()).toBe(r.ext);
    expect(deriveVaultLpExtP2b(prog, market)).toEqual([new PublicKey(r.ext), p.bump]);
    // Registry: 176 B, same market, ext flag set at the computed byte, bond flag as captured.
    const reg = unhex(r.regHex);
    expect(reg.length).toBe(HEADER_LEN + REG_SBF.size);
    expect(new PublicKey(reg.subarray(HEADER_LEN, HEADER_LEN + 32)).toBase58()).toBe(p.marketGroup);
    expect(PublicKey.findProgramAddressSync([Buffer.from("lp_vault"), market.toBytes()], prog)[0].toBase58()).toBe(r.registry);
    const resv = HEADER_LEN + REG_SBF.at("_reserved").off;
    expect(reg[resv + constNum(631)]).toBe(1);
    expect(isLpVaultRegistryExtP2b(reg)).toBe(true);
    expect(reg[resv + constNum(648)]).toBe(r.expect.bond ? 1 : 0);
    expect(isLpVaultRegistryBondP2b(reg)).toBe(r.expect.bond);
  });

  it("synthetic: distinct bytes in every u128 and other_flow byte, so a shifted wide-field offset changes the decode", () => {
    const d = unhex(LIVE[0].extHex);
    // Fill the u128 / other_flow regions with distinct bytes, keeping the validated dials and version valid.
    for (const n of ["allocated_atoms", "cushion_accrued_atoms", "allocated_total_atoms", "deallocated_total_atoms", "other_flow"]) {
      const f = EXT_SBF.at(n);
      for (let i = 0; i < f.size; i++) d[HEADER_LEN + f.off + i] = (f.off + i + 1) & 0xff;
    }
    const p = progRead(d);
    expect(sdkRead(d)).toEqual(p);
    expect(p.otherInAtoms).not.toBe(p.otherOutAtoms);
    expect(p.otherInAtoms).toBe(BigInt("0x" + Array.from({ length: 11 }, (_, i) => (106 + 11 - i).toString(16).padStart(2, "0")).join("")));
  });
});

// ---------------------------------------------------------------------------------------------
// Optional live re-read of every cited line at PROG_SHA (skipped when the repo is absent)
// ---------------------------------------------------------------------------------------------

function progDir(): string | null {
  const dir = process.env.PERCOLATOR_PROG_DIR ?? join(homedir(), "agent-work", "percolator-prog");
  if (!existsSync(join(dir, ".git"))) return null;
  try {
    execFileSync("git", ["-C", dir, "cat-file", "-e", `${PROG_SHA}^{commit}`], { stdio: "ignore" });
    return dir;
  } catch {
    console.warn(`${dir} exists but lacks ${PROG_SHA}; fetch it to run the live Rust re-read`);
    return null;
  }
}
const PROG_DIR = progDir();

describe.skipIf(!PROG_DIR)(`live: percolator-prog @ ${PROG_SHA.slice(0, 8)} re-read`, () => {
  let lines: string[] = [];
  it("loads the source", () => {
    lines = execFileSync("git", ["-C", PROG_DIR!, "show", `${PROG_SHA}:${F}`], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\n");
    expect(lines.length).toBeGreaterThan(42345);
  });
  it.each(Object.entries(SRC).map(([l, t]) => [Number(l), t] as const))(`${F}:%i is %s`, (line, text) => {
    expect(lines[line - 1]?.trim()).toBe(text);
  });
  it("the struct bodies have no fields beyond the copied lines (e.g. a new field inserted between doc comments)", () => {
    for (const [start, end] of [[7627, 7653], [7220, 7237]] as const) {
      const fieldLines = lines.slice(start, end - 1).map((t, i) => [start + 1 + i, t.trim()] as const).filter(([, t]) => t.startsWith("pub "));
      expect(fieldLines.map(([l]) => l)).toEqual(Object.keys(SRC).map(Number).filter((l) => l > start && l < end));
    }
  });
});
