/**
 * Differential: SDK `NFT_ERRORS` (src/abi/nft-errors.ts) vs the Rust `NftError` enum in
 * dcccrypto/percolator-nft `src/error.rs`, at two refs (read via `gh api .../contents`, no cargo):
 *
 *   A  95dcece42e79da1ce8e36eb534a8d473b629dfdc  fix/v22-audit-1017-s1-2-nft-incarnation  (the SHA nft-errors.ts cites)
 *      src/error.rs blob ad620eff55d3921d0fd7edd441036848f2fc77c5
 *   B  b22280c1eed03df64a66a45d6611c4b2c9d2aa5b  devnet/v22-fresh-ids (newest v2.2 NFT branch head, 2026-11-13)
 *      src/error.rs blob a3be7984803b11977fee661c4830925deff287dc
 *
 * B's error.rs equals A's for lines 1-91 (the enum and its `From<NftError> for ProgramError`, error.rs:87-91,
 * which maps every variant to `ProgramError::Custom(e as u32)`); B only appends a `#[cfg(test)] mod code_table`
 * (error.rs:93-112) pinning 25..28. No variant was appended after 28, and no other `ProgramError::Custom(<n>)`
 * literal exists under src/ at either ref, so NftError 0..28 is the whole custom-code space of the NFT program.
 *
 * Result at time of writing: 0 mismatches (29/29 names and codes match; no SDK-only code).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { NFT_ERRORS } from "../src/abi/nft-errors.js";
import { parseErrorFromLogs, PERCOLATOR_ERRORS } from "../src/abi/errors.js";
import { NFT_PROGRAM_IDS, PROGRAM_IDS_DEVNET_V1, PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";

const REF_A = { sha: "95dcece42e79da1ce8e36eb534a8d473b629dfdc", branch: "fix/v22-audit-1017-s1-2-nft-incarnation", blob: "ad620eff55d3921d0fd7edd441036848f2fc77c5" } as const;
const REF_B = { sha: "b22280c1eed03df64a66a45d6611c4b2c9d2aa5b", branch: "devnet/v22-fresh-ids", blob: "a3be7984803b11977fee661c4830925deff287dc" } as const;

/** `pub enum NftError` (#[repr(u32)], error.rs:4-6), transcribed as [name, discriminant, error.rs line]. Same lines at A and B. */
const RUST_NFT_ERROR: ReadonlyArray<readonly [string, number, number]> = [
  ["PositionNotOpen", 0, 8],
  ["NftAlreadyMinted", 1, 10],
  ["InvalidNftPda", 2, 12],
  ["InvalidSlabOwner", 3, 14],
  ["SlabDataTooShort", 4, 16],
  ["UserIndexOutOfRange", 5, 18],
  ["PositionMismatch", 6, 20],
  ["NotNftHolder", 7, 22],
  ["FundingOverflow", 8, 24],
  ["InvalidMintAuthority", 9, 26],
  ["UnrecognizedSlabLayout", 10, 28],
  ["PositionInLiquidation", 11, 30],
  ["FundingNotSettled", 12, 32],
  ["InvalidPercolatorProgram", 13, 34],
  ["PositionNotClosed", 14, 36],
  ["InvalidExtraAccountMetas", 15, 38],
  ["InvalidTokenAccount", 16, 40],
  ["UnauthorizedDirectInvocation", 17, 42],
  ["LpAccountNotAllowed", 18, 44],
  ["InvalidAccountId", 19, 46],
  ["SlotReused", 20, 50],
  ["InvalidPortfolioOwner", 21, 55],
  ["LegNotActive", 22, 57],
  ["PortfolioDecodeFailed", 23, 60],
  ["TransferBlocked", 24, 63],
  ["MarketIdMismatch", 25, 67],
  ["RegistryNotConfigured", 26, 73],
  ["MultiLegNotWrappable", 27, 79],
  ["StalePortfolioIncarnation", 28, 84],
];

/** B's own `code_table` test (error.rs:100-105) pins these four; they must agree with the transcription above. */
const RUST_B_CODE_TABLE: ReadonlyArray<readonly [string, number]> = [
  ["StalePortfolioIncarnation", 28],
  ["MultiLegNotWrappable", 27],
  ["RegistryNotConfigured", 26],
  ["MarketIdMismatch", 25],
];

const sdkCodes = Object.keys(NFT_ERRORS).map(Number).sort((a, b) => a - b);
const rustByCode = new Map(RUST_NFT_ERROR.map(([n, c]) => [c, n]));

const NFT_IDS = [
  ["NFT_PROGRAM_IDS.devnet", NFT_PROGRAM_IDS.devnet],
  ["NFT_PROGRAM_IDS.mainnet", NFT_PROGRAM_IDS.mainnet],
  ["PROGRAM_IDS_DEVNET_V22.nft", PROGRAM_IDS_DEVNET_V22.nft],
  ["PROGRAM_IDS_DEVNET_V1.nft", PROGRAM_IDS_DEVNET_V1.nft],
] as const;

describe("NFT_ERRORS vs percolator-nft NftError (Rust)", () => {
  it("pins both NFT refs, and nft-errors.ts still cites ref A", () => {
    expect(REF_A.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(REF_B.sha).toMatch(/^[0-9a-f]{40}$/);
    const src = readFileSync(new URL("../src/abi/nft-errors.ts", import.meta.url), "utf8");
    expect(src).toContain(`${REF_A.sha.slice(0, 7)} (${REF_A.branch})`);
  });

  it("transcription is well formed: discriminants 0..28 dense, unique names, increasing source lines", () => {
    expect(RUST_NFT_ERROR.map(([, c]) => c)).toEqual(Array.from({ length: 29 }, (_, i) => i));
    expect(new Set(RUST_NFT_ERROR.map(([n]) => n)).size).toBe(RUST_NFT_ERROR.length);
    for (let i = 1; i < RUST_NFT_ERROR.length; i++) expect(RUST_NFT_ERROR[i][2]).toBeGreaterThan(RUST_NFT_ERROR[i - 1][2]);
    for (const [name, code] of RUST_B_CODE_TABLE) expect(rustByCode.get(code)).toBe(name);
  });

  it("every Rust variant has an SDK entry with the same code and name", () => {
    const mismatches: string[] = [];
    for (const [name, code, line] of RUST_NFT_ERROR) {
      const sdk = NFT_ERRORS[code];
      if (!sdk) mismatches.push(`error.rs:${line} ${name}=${code}: missing in SDK`);
      else if (sdk.name !== name) mismatches.push(`error.rs:${line} ${name}=${code}: SDK says ${sdk.name}`);
    }
    expect(mismatches).toEqual([]);
  });

  it("no SDK code is absent in Rust", () => {
    expect(sdkCodes.filter((c) => !rustByCode.has(c))).toEqual([]);
    expect(sdkCodes).toEqual(RUST_NFT_ERROR.map(([, c]) => c));
  });

  it("every SDK entry has a non-empty one-line hint", () => {
    for (const code of sdkCodes) {
      const { hint } = NFT_ERRORS[code];
      expect(hint.trim().length, `code ${code}`).toBeGreaterThan(0);
      expect(hint, `code ${code}`).not.toMatch(/\n/);
    }
  });

  describe.each(NFT_IDS)("parseErrorFromLogs attributes 'custom program error: 0x..' from %s", (_label, id) => {
    it.each(RUST_NFT_ERROR.map(([n, c]) => [c, n] as const))("code %i -> %s", (code, name) => {
      const hex = code.toString(16);
      const logs = [
        `Program ${id} invoke [1]`,
        "Program log: Instruction: NFT",
        `Program ${id} consumed 4321 of 200000 compute units`,
        `Program ${id} failed: custom program error: 0x${hex}`,
      ];
      const parsed = parseErrorFromLogs(logs);
      expect(parsed).not.toBeNull();
      expect(parsed!.program).toBe("nft");
      expect(parsed!.programId).toBe(id);
      expect(parsed!.code).toBe(code);
      expect(parsed!.name).toBe(name);
      expect(parsed!.hint).toBe(NFT_ERRORS[code].hint);
      // Upper-case hex is the same code.
      expect(parseErrorFromLogs([`Program ${id} failed: custom program error: 0x${hex.toUpperCase()}`])!.name).toBe(name);
    });
  });

  it("first code past the enum (29) from the NFT program is reported as unlisted, not borrowed from the wrapper table", () => {
    const parsed = parseErrorFromLogs([`Program ${NFT_PROGRAM_IDS.devnet} failed: custom program error: 0x1d`]);
    expect(parsed!.program).toBe("nft");
    expect(parsed!.name).toBe("Unknown(29)");
    expect(parsed!.hint).toMatch(/not in this SDK's nft error table/);
  });

  it("attribution matters: the same code from an unknown program decodes with the wrapper table, not NFT_ERRORS", () => {
    // Control: without the NFT id the wrapper table is used, so the NFT assertions above are not vacuous.
    const differing = RUST_NFT_ERROR.filter(([n, c]) => PERCOLATOR_ERRORS[c]?.name !== n);
    expect(differing.length).toBeGreaterThan(0);
    const [name, code] = differing[0];
    const parsed = parseErrorFromLogs([`Program 11111111111111111111111111111112 failed: custom program error: 0x${code.toString(16)}`]);
    expect(parsed!.program).toBe("unknown");
    expect(parsed!.name).not.toBe(name);
  });
});
