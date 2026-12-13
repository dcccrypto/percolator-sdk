/**
 * Differential: src/abi/nft.ts instruction wire (tags, data length, account order, signer/writable)
 * vs the percolator-nft Rust program on BOTH v2.2 NFT heads. No cargo; sources were read with
 * `gh api repos/dcccrypto/percolator-nft/contents/src/<f>.rs?ref=<sha>` and transcribed by hand.
 *
 *   A = feat/v22-layout-nft                     @ fe76ca8230228000112436c878b39a7c8506c904
 *   B = fix/v22-audit-1017-s1-2-nft-incarnation @ 95dcece42e79da1ce8e36eb534a8d473b629dfdc
 *
 * src/instruction.rs is byte-identical at A and B, so tag/unpack citations are shared.
 * processor.rs differs only by the S1-2 incarnation checks (logic, not wire): the account
 * order and every is_signer / is_writable guard are the same; line numbers shift, so each
 * row cites both. (The main-branch pin lives in nft-ix-accounts-rust.test.ts, #648; the
 * state layout is #796. This file is the v2.2 instruction wire only.)
 *
 * "signer"/"writable" = what the handler REQUIRES: an explicit `is_signer` / `is_writable`
 * guard, or an inner CPI / lamport move that cannot succeed without it (cited per row).
 *
 * Order is checked two ways: (1) the SDK flag arrays vs the Rust flags per index, and
 * (2) the numbered doc list above each ACCOUNTS_NFT_* in src/abi/nft.ts (the only place the
 * SDK states which account goes where) vs the Rust `next_account_info` order — and that doc
 * list's own flags vs the array, so the doc a caller follows cannot drift from the wire.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import * as nft from "../src/abi/nft.js";
import {
  ACCOUNTS_NFT_BURN,
  ACCOUNTS_NFT_EMERGENCY_BURN,
  ACCOUNTS_NFT_MINT,
  ACCOUNTS_NFT_RECONCILE,
  NFT_IX_TAG,
  buildNftAccountMetas,
  encodeNftBurn,
  encodeNftEmergencyBurn,
  encodeNftMint,
  encodeNftReconcile,
  encodeNftSettleFunding,
} from "../src/abi/nft.js";

const SHA = {
  A: "fe76ca8230228000112436c878b39a7c8506c904",
  B: "95dcece42e79da1ce8e36eb534a8d473b629dfdc",
} as const;

type Role =
  | "wallet" | "nft_pda" | "nft_mint" | "ata" | "portfolio" | "mint_auth" | "token_program"
  | "ata_program" | "system_program" | "extra_metas" | "nft_registry" | "percolator_prog" | "last_holder";
type Row = { role: Role; signer: boolean; writable: boolean; A: string; B: string };
const r = (role: Role, signer: boolean, writable: boolean, A: string, B: string): Row => ({ role, signer, writable, A, B });

// ── Tags: instruction.rs (identical at A and B) ────────────────────────────────
const RUST_TAGS: Record<keyof typeof NFT_IX_TAG, [number, string]> = {
  MintPositionNft: [0, "instruction.rs:37"],
  BurnPositionNft: [1, "instruction.rs:56"],
  SettleFunding: [2, "instruction.rs:70"],
  GetPositionValue: [3, "instruction.rs:88"],
  ExecuteTransferHook: [4, "instruction.rs:95"],
  EmergencyBurn: [5, "instruction.rs:116"],
  RepairExtraMetas: [6, "instruction.rs:155"],
  ReconcileBurnedNft: [7, "instruction.rs:169"],
};

/**
 * Line-for-line transcription of NftInstruction::unpack (instruction.rs:197-260). The
 * 8-byte TransferHook discriminator branch (199-208) cannot fire for the SDK encoders: none
 * emits >= 8 bytes, so it is modelled as "len >= 8 → not ours".
 */
function rustUnpack(data: Uint8Array): { ix: string; assetIndex?: number } | "InvalidInstructionData" {
  if (data.length >= 8) return "InvalidInstructionData"; // SDK never sends hook payloads
  if (data.length === 0) return "InvalidInstructionData"; // split_first, :210-212
  const tag = data[0];
  const rest = data.subarray(1);
  switch (tag) {
    case 0: // :214-221
      if (rest.length !== 2) return "InvalidInstructionData";
      return { ix: "MintPositionNft", assetIndex: rest[0] | (rest[1] << 8) };
    case 1: return rest.length ? "InvalidInstructionData" : { ix: "BurnPositionNft" }; // :222-227
    case 2: return rest.length ? "InvalidInstructionData" : { ix: "SettleFunding" }; // :228-233
    case 3: return rest.length ? "InvalidInstructionData" : { ix: "GetPositionValue" }; // :234-239
    case 5: return rest.length ? "InvalidInstructionData" : { ix: "EmergencyBurn" }; // :240-245
    case 7: return rest.length ? "InvalidInstructionData" : { ix: "ReconcileBurnedNft" }; // :246-251
    case 6: return rest.length ? "InvalidInstructionData" : { ix: "RepairExtraMetas" }; // :252-257
    default: return "InvalidInstructionData"; // :258
  }
}

// ── Account tables: processor.rs handlers (A line ; B line) ──────────────────
// MintPositionNft — process_mint_position_nft A:269 B:269, order A/B:276-287.
const RUST_MINT: Row[] = [
  r("wallet", true, true, "276,304 is_signer; pays rent 689", "276,304 is_signer; pays rent 698"),
  r("nft_pda", false, true, "277,309 is_writable", "277,309 is_writable"),
  r("nft_mint", true, true, "278,312 is_writable; 406 is_signer", "278,312 is_writable; 413 is_signer"),
  r("ata", false, true, "279,315 is_writable", "279,315 is_writable"),
  r("portfolio", false, true, "280; escrow CPI AccountMeta::new 61, call 748", "280; escrow CPI AccountMeta::new 61, call 757"),
  r("mint_auth", false, false, "281,418 PDA; CPI new_readonly(.., true) 60 via invoke_signed", "281,425 PDA; CPI new_readonly(.., true) 60 via invoke_signed"),
  r("token_program", false, false, "282,290 key == TOKEN_2022", "282,290 key == TOKEN_2022"),
  r("ata_program", false, false, "283 key == ATA program", "283 key == ATA program"),
  r("system_program", false, false, "284 key == system", "284 key == system"),
  r("extra_metas", false, true, "285; funded + allocate/assign 689-699", "285; funded + allocate/assign 698-708"),
  r("nft_registry", false, false, "286,386 validate_nft_registry; CPI new_readonly 62", "286,393 validate_nft_registry; CPI new_readonly 62"),
  r("percolator_prog", false, false, "287; escrow CPI program_id 58", "287; escrow CPI program_id 58"),
];

// BurnPositionNft — process_burn_position_nft A:921 B:930.
const RUST_BURN: Row[] = [
  r("wallet", true, true, "924,935 is_signer; 939 require_writable_rent_recipient", "933,944 is_signer; 948 require_writable_rent_recipient"),
  r("nft_pda", false, true, "925,941 is_writable", "934,950 is_writable"),
  r("nft_mint", false, true, "926,944 is_writable", "935,953 is_writable"),
  r("ata", false, true, "927,947 is_writable", "936,956 is_writable"),
  r("portfolio", false, true, "928,950 is_writable", "937,959 is_writable"),
  r("mint_auth", false, false, "929,966 PDA; unwrap CPI signer 98", "938,975 PDA; unwrap CPI signer 98"),
  r("token_program", false, false, "930,960 key == TOKEN_2022", "939,969 key == TOKEN_2022"),
  r("extra_metas", false, true, "931; close_extra_metas 1094 -> 860 is_writable", "940; close_extra_metas 1112 -> 869 is_writable"),
  r("nft_registry", false, false, "932,1047 validate_nft_registry; CPI new_readonly 100", "941,1065 validate_nft_registry; CPI new_readonly 100"),
  r("percolator_prog", false, false, "933; unwrap CPI 1056", "942; unwrap CPI 1074"),
];

// EmergencyBurn — process_emergency_burn A:1108 B:1126. The stuck-NFT exit.
const RUST_EMERGENCY_BURN: Row[] = [
  r("wallet", true, true, "1111,1122 is_signer; 1126 require_writable_rent_recipient", "1129,1140 is_signer; 1144 require_writable_rent_recipient"),
  r("nft_pda", false, true, "1112,1142 is_writable", "1130,1160 is_writable"),
  r("nft_mint", false, true, "1113,1145 is_writable", "1131,1163 is_writable"),
  r("ata", false, true, "1114,1148 is_writable", "1132,1166 is_writable"),
  r("portfolio", false, true, "1115,1128 is_writable", "1133,1146 is_writable (unconditional, incl. S1-2 stale path)"),
  r("mint_auth", false, false, "1116,1153 PDA", "1134,1171 PDA"),
  r("token_program", false, false, "1117,1132 key == TOKEN_2022", "1135,1150 key == TOKEN_2022"),
  r("extra_metas", false, true, "1118; close_extra_metas 1337 -> 860 is_writable", "1136; close_extra_metas 1372 -> 869 is_writable"),
  r("nft_registry", false, false, "1119; unwrap CPI new_readonly 100 (no registry check, recovery path)", "1137; unwrap CPI new_readonly 100 (no registry check, recovery path)"),
  r("percolator_prog", false, false, "1120; unwrap CPI 1300", "1138; unwrap CPI 1335"),
];

// ReconcileBurnedNft — process_reconcile_burned_nft A:1370 B:1405. Permissionless: no signer.
const RUST_RECONCILE: Row[] = [
  r("nft_pda", false, true, "1372,1391 is_writable", "1407,1426 is_writable"),
  r("nft_mint", false, true, "1373,1519 is_writable (#182 mint close)", "1408,1576 is_writable (#182 mint close)"),
  r("portfolio", false, true, "1374,1391 is_writable", "1409,1426 is_writable"),
  r("mint_auth", false, false, "1375,1429 PDA", "1410,1465 PDA"),
  r("nft_registry", false, false, "1376; unwrap CPI new_readonly 100", "1411; unwrap CPI new_readonly 100"),
  r("percolator_prog", false, false, "1377; unwrap CPI 1482", "1412; unwrap CPI 1538"),
  r("last_holder", false, true, "1378,1391 is_writable", "1413,1426 is_writable"),
  r("extra_metas", false, true, "1384; close_extra_metas 1537 -> 860 is_writable", "1419; close_extra_metas 1594 -> 869 is_writable"),
  r("token_program", false, false, "1385,1515 key == TOKEN_2022", "1420,1572 key == TOKEN_2022"),
];

// SettleFunding — process_settle_funding A:1560 B:1617. SDK ships the encoder only; no
// ACCOUNTS_NFT_SETTLE_FUNDING exists, so this table is compared only if one is added.
const RUST_SETTLE_FUNDING: Row[] = [
  r("wallet", true, false, "1563,1568 is_signer", "1620,1625 is_signer"),
  r("nft_pda", false, true, "1564,1582 is_writable; borrow_mut 1588", "1621,1639 is_writable; borrow_mut 1645"),
  r("portfolio", false, false, "1565,1586 verify_portfolio_program (read)", "1622,1643 verify_portfolio_program (read)"),
  r("ata", false, false, "1566,1572 owner == TOKEN_2022 (read)", "1623,1629 owner == TOKEN_2022 (read)"),
];

type Spec = Parameters<typeof buildNftAccountMetas>[0];
const CASES: [name: string, constName: string, sdk: Spec, rust: Row[]][] = [
  ["MintPositionNft", "ACCOUNTS_NFT_MINT", ACCOUNTS_NFT_MINT, RUST_MINT],
  ["BurnPositionNft", "ACCOUNTS_NFT_BURN", ACCOUNTS_NFT_BURN, RUST_BURN],
  ["EmergencyBurn", "ACCOUNTS_NFT_EMERGENCY_BURN", ACCOUNTS_NFT_EMERGENCY_BURN, RUST_EMERGENCY_BURN],
  ["ReconcileBurnedNft", "ACCOUNTS_NFT_RECONCILE", ACCOUNTS_NFT_RECONCILE, RUST_RECONCILE],
];
const BRANCHES = (["A", "B"] as const).map((b) => [b, SHA[b]] as const);

function flagsOf(spec: Spec) {
  // Fixed distinct keys (no ed25519 keygen: first Keypair.generate pays a ~0.5 s cold table init).
  // buildNftAccountMetas only copies key/flags per index, so any distinct 32-byte key works.
  const keys = spec.map((_, i) => new PublicKey(Uint8Array.from({ length: 32 }, () => i + 1)));
  return buildNftAccountMetas(spec, keys).map(({ isSigner, isWritable }) => ({ isSigner, isWritable }));
}

// ── SDK doc-list parser (src/abi/nft.ts) ──────────────────────────────────────
const NFT_TS = readFileSync(fileURLToPath(new URL("../src/abi/nft.ts", import.meta.url)), "utf8");

/** Classify the label before the first "(" of a numbered doc line. Ordered: first match wins. */
const ROLE_PATTERNS: [Role, RegExp][] = [
  ["last_holder", /last-holder wallet/],
  ["extra_metas", /ExtraAccountMetaList PDA/],
  ["nft_registry", /NftRegistry PDA/],
  ["nft_pda", /PositionNft PDA/],
  ["mint_auth", /Mint authority PDA/],
  ["nft_mint", /NFT mint/],
  ["ata_program", /Associated token account program/],
  ["token_program", /Token-2022 program/],
  ["system_program", /System program/],
  ["percolator_prog", /Percolator wrapper program/],
  ["portfolio", /Portfolio account/],
  ["ata", /\bATA\b/],
  ["wallet", /payer|holder|owner/i],
];

function sdkDocList(constName: string): Row[] {
  const at = NFT_TS.indexOf(`export const ${constName}:`);
  if (at < 0) throw new Error(`${constName} not found in src/abi/nft.ts`);
  const doc = NFT_TS.slice(NFT_TS.lastIndexOf("/**", at), at);
  const rows: Row[] = [];
  for (const line of doc.split("\n")) {
    const m = /^\s*\*\s+(\d+)\.\s+\[([^\]]*)\]\s+(.*)$/.exec(line);
    if (!m) continue;
    expect(Number(m[1]), `${constName} doc numbering`).toBe(rows.length);
    const flags = m[2].split(",").map((s) => s.trim()).filter(Boolean);
    const label = m[3].split("(")[0];
    const hit = ROLE_PATTERNS.find(([, re]) => re.test(label));
    if (!hit) throw new Error(`${constName} #${m[1]}: unclassified doc label "${label.trim()}"`);
    rows.push(r(hit[0], flags.includes("signer"), flags.includes("writable"), "", ""));
  }
  return rows;
}

describe("v2.2 NFT tags vs instruction.rs (A fe76ca82, B 95dcece4: identical file)", () => {
  it("NFT_IX_TAG has exactly the Rust tags, value for value", () => {
    expect(Object.keys(NFT_IX_TAG).sort()).toEqual(Object.keys(RUST_TAGS).sort());
    for (const [name, [tag, src]] of Object.entries(RUST_TAGS)) {
      expect(NFT_IX_TAG[name as keyof typeof NFT_IX_TAG], `${name} (${src})`).toBe(tag);
    }
  });
});

describe("v2.2 NFT data length: SDK encoders through the transcribed NftInstruction::unpack", () => {
  it("MintPositionNft: 3 bytes, asset_index u16 LE round-trips (instruction.rs:214-221)", () => {
    for (const ai of [0, 1, 7, 0x00ff, 0x0100, 0x1234, 0xfffe, 0xffff]) {
      const data = encodeNftMint(ai);
      expect(data.length).toBe(3);
      expect(rustUnpack(data)).toEqual({ ix: "MintPositionNft", assetIndex: ai });
    }
    // Out-of-range values the Rust u16 cannot carry must be refused, not truncated.
    for (const bad of [0x10000, -1, 1.5, Number.NaN]) expect(() => encodeNftMint(bad)).toThrow();
  });

  it.each([
    ["BurnPositionNft", encodeNftBurn],
    ["SettleFunding", encodeNftSettleFunding],
    ["EmergencyBurn", encodeNftEmergencyBurn],
    ["ReconcileBurnedNft", encodeNftReconcile],
  ] as const)("%s: exactly 1 byte (Rust rejects any trailing byte)", (name, enc) => {
    const data = enc();
    expect(data.length).toBe(1);
    expect(rustUnpack(data)).toEqual({ ix: name });
    // The model itself rejects one extra byte, so a 2-byte SDK encoding would fail here.
    expect(rustUnpack(Uint8Array.from([...data, 0]))).toBe("InvalidInstructionData");
  });
});

describe.each(BRANCHES)("v2.2 NFT account lists vs processor.rs @ %s (%s)", (branch) => {
  it.each(CASES)("%s: count and signer/writable per index", (name, _c, sdk, rust) => {
    expect(sdk.length, name).toBe(rust.length);
    const got = flagsOf(sdk);
    rust.forEach((row, i) => {
      expect(got[i], `${name} #${i} ${row.role} (processor.rs:${row[branch]})`).toEqual({
        isSigner: row.signer,
        isWritable: row.writable,
      });
    });
  });

  it.each(CASES)("%s: SDK doc order == Rust next_account_info order, doc flags == wire flags", (name, constName, sdk, rust) => {
    const doc = sdkDocList(constName);
    expect(doc.map((d) => d.role), `${name} order`).toEqual(rust.map((x) => x.role));
    const got = flagsOf(sdk);
    doc.forEach((d, i) => {
      expect({ isSigner: d.signer, isWritable: d.writable }, `${constName} doc #${i} vs array`).toEqual(got[i]);
    });
  });

  it("SettleFunding: compared against Rust if the SDK ever exports an account list (gap today)", () => {
    const sdk = (nft as Record<string, unknown>).ACCOUNTS_NFT_SETTLE_FUNDING as Spec | undefined;
    expect(RUST_SETTLE_FUNDING.map((x) => x.role)).toEqual(["wallet", "nft_pda", "portfolio", "ata"]);
    if (!sdk) return;
    const got = flagsOf(sdk);
    expect(got).toEqual(RUST_SETTLE_FUNDING.map((x) => ({ isSigner: x.signer, isWritable: x.writable })));
  });
});

// Self-checks on this file's own tables/parser (they guard transcription edits, not the SDK).
describe("table sanity (test-table self-checks)", () => {
  it("every row cites a line on both branches; sizes match instruction.rs doc headers", () => {
    for (const [, , , rust] of CASES) for (const row of [...rust]) expect(row.A && row.B).toBeTruthy();
    expect([RUST_MINT.length, RUST_BURN.length, RUST_EMERGENCY_BURN.length, RUST_RECONCILE.length, RUST_SETTLE_FUNDING.length])
      .toEqual([12, 10, 10, 9, 4]); // instruction.rs:16,43,103,159-168,63-67
  });

  it("doc parser sees every ACCOUNTS_NFT_* list (guards against a silent zero-row parse)", () => {
    expect(CASES.map(([, c]) => sdkDocList(c).length)).toEqual([12, 10, 10, 9]);
  });
});
