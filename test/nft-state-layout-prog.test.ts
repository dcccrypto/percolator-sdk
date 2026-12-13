/**
 * Differential test: the SDK's PositionNft state reader (src/abi/nft.ts POSITION_NFT_STATE_LEN,
 * parsePositionNftAccount, isNftCurrentForPortfolio) vs the percolator-nft program's own struct.
 *
 * Source of truth: dcccrypto/percolator-nft b22280c1eed03df64a66a45d6611c4b2c9d2aa5b
 * (origin/devnet/v22-fresh-ids), src/state_v16.rs:47-99 `PositionNftV16` (`#[repr(C)]`, Pod,
 * `assert!(POSITION_NFT_V16_LEN == 239)` at :108, align 1 at :109). Every multi-byte scalar is a
 * `V16Pod*` `{ bytes: [u8; N] }` wrapper written with `to_le_bytes` (src/slab_types_v16.rs:325-402),
 * so the account image is the fields packed back to back, little-endian, no padding. MintPositionNft
 * allocates exactly POSITION_NFT_V16_LEN (src/processor.rs:463) and writes the struct with
 * bytemuck::from_bytes_mut (:478-494).
 *
 * The legacy layout v2 (199 B) is the same struct without the last two fields, at
 * b257417 (the build deployed at 27LWmR72): src/state_v16.rs version 2 (:31), assert len 199 (:96).
 *
 * Three independent sources are compared:
 *   1. RUST_STRUCT: the field list copied verbatim from state_v16.rs, sized here from the Pod types.
 *   2. RUST_OFFSET_OF / RUST_IMAGE_HEX: printed by `core::mem::offset_of!` and `bytemuck::bytes_of`
 *      from a scratch integration test compiled against b22280c1 (cargo test, rustc 1.93.1).
 *   3. The SDK parser, probed byte by byte (which SDK field changes when byte i changes).
 *
 * Real accounts: a read-only devnet getProgramAccounts scan (dataSize 239 and 199) of 27LWmR72,
 * DWUNq2iY and EMYT15LZ at slot 532,769,519 found 0 v3 accounts and 8 legacy v2 accounts (all on
 * EMYT15LZ); 5 are pinned in test/fixtures/nft-state-devnet-20261213.json.
 */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import {
  POSITION_NFT_STATE_LEN,
  POSITION_NFT_LEGACY_V2_LEN,
  parsePositionNftAccount,
  isNftCurrentForPortfolio,
  deriveNftPda,
  type PositionNftState,
} from "../src/abi/nft.js";

// ---- 1. state_v16.rs:49-98 @ b22280c1, field lines verbatim (doc comments dropped) ----------------
const RUST_STRUCT = `
    pub magic: V16PodU64,
    pub version: u8,
    pub bump: u8,
    pub portfolio_account: [u8; 32],
    pub nft_mint: [u8; 32],
    pub asset_index: V16PodU32,
    pub side_at_mint: u8,
    pub basis_pos_q_at_mint: V16PodI128,
    pub f_snap_at_mint: V16PodI128,
    pub market_id_at_mint: V16PodU64,
    pub epoch_snap_at_mint: V16PodU64,
    pub position_owner_at_mint: [u8; 32],
    pub minted_at: V16PodI64,
    pub last_holder: [u8; 32],
    pub portfolio_market_group: [u8; 32],
    pub portfolio_id_at_mint: V16PodU64,
`;
/** Byte sizes of the field types (V16Pod* = `{ bytes: [u8; N] }`, slab_types_v16.rs:325-402). */
const TYPE_SIZE: Record<string, number> = {
  u8: 1,
  "[u8; 32]": 32,
  V16PodU32: 4,
  V16PodU64: 8,
  V16PodI64: 8,
  V16PodI128: 16,
};

interface RustField {
  name: string;
  type: string;
  off: number;
  size: number;
}
function rustLayout(src: string): RustField[] {
  const out: RustField[] = [];
  let off = 0;
  for (const line of src.split("\n")) {
    const m = /^\s*pub (\w+): (.+),$/.exec(line);
    if (!m) continue;
    const size = TYPE_SIZE[m[2]];
    if (size === undefined) throw new Error(`unknown Rust type ${m[2]}`);
    out.push({ name: m[1], type: m[2], off, size });
    off += size; // align 1 everywhere: repr(C) adds no padding
  }
  return out;
}
const RUST = rustLayout(RUST_STRUCT);
const rustLen = (fs: RustField[]) => fs.reduce((n, f) => n + f.size, 0);
/** v2 (b257417) = the v3 struct without the S1-2 tail. */
const RUST_V2 = RUST.filter((f) => f.name !== "portfolio_market_group" && f.name !== "portfolio_id_at_mint");

// ---- 2. printed by cargo against b22280c1 ----------------------------------------------------------
const RUST_PRINTED_LEN = 239;
const RUST_PRINTED_ALIGN = 1;
const RUST_OFFSET_OF: Record<string, number> = {
  magic: 0,
  version: 8,
  bump: 9,
  portfolio_account: 10,
  nft_mint: 42,
  asset_index: 74,
  side_at_mint: 78,
  basis_pos_q_at_mint: 79,
  f_snap_at_mint: 95,
  market_id_at_mint: 111,
  epoch_snap_at_mint: 119,
  position_owner_at_mint: 127,
  minted_at: 159,
  last_holder: 167,
  portfolio_market_group: 199,
  portfolio_id_at_mint: 231,
};
/** bytemuck::bytes_of(&s) for the struct filled in the scratch test (values in RUST_VALUES). */
const RUST_IMAGE_HEX =
  "0054464e4352455003fd101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f404142434445" +
  "464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f21436587018999aabbccddeeff1032547698badcfe88" +
  "99aabbccddeeff1032547698badc7e1132547698badcfe0807060504030201808182838485868788898a8b8c8d8e8f90" +
  "9192939495969798999a9b9c9d9e9f850eac9affffffffa0a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8" +
  "b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacbcccdcecfd0d1d2d3d4d5d6d7d8d9dadbdcdddedf2a00000000000080";

const seq = (start: number) => new Uint8Array(Array.from({ length: 32 }, (_, i) => (start + i) & 0xff));
/** The values the scratch Rust test wrote. */
const RUST_VALUES = {
  version: 3,
  bump: 0xfd,
  portfolioAccount: seq(0x10),
  nftMint: seq(0x40),
  assetIndex: 0x8765_4321,
  sideAtMint: 1,
  basisPosQAtMint: -0x0123_4567_89ab_cdef_0011_2233_4455_6677n,
  fSnapAtMint: 0x7edc_ba98_7654_3210_ffee_ddcc_bbaa_9988n,
  marketIdAtMint: 0xfedc_ba98_7654_3211n,
  epochSnapAtMint: 0x0102_0304_0506_0708n,
  positionOwnerAtMint: seq(0x80),
  mintedAt: -1_700_000_123n,
  lastHolder: seq(0xa0),
  portfolioMarketGroup: seq(0xc0),
  portfolioIdAtMint: 0x8000_0000_0000_002an,
};

/** Rust field name -> SDK PositionNftState key. */
const SDK_KEY: Record<string, keyof PositionNftState> = {
  version: "version",
  bump: "bump",
  portfolio_account: "portfolioAccount",
  nft_mint: "nftMint",
  asset_index: "assetIndex",
  side_at_mint: "sideAtMint",
  basis_pos_q_at_mint: "basisPosQAtMint",
  f_snap_at_mint: "fSnapAtMint",
  market_id_at_mint: "marketIdAtMint",
  epoch_snap_at_mint: "epochSnapAtMint",
  position_owner_at_mint: "positionOwnerAtMint",
  minted_at: "mintedAt",
  last_holder: "lastHolder",
  portfolio_market_group: "portfolioMarketGroup",
  portfolio_id_at_mint: "portfolioIdAtMint",
};

const hexToBytes = (h: string) => new Uint8Array(h.match(/../g)!.map((b) => parseInt(b, 16)));
const norm = (v: unknown): unknown => (v instanceof PublicKey ? v.toBase58() : v);

/** Which SDK fields differ between two parses. */
function changedKeys(a: PositionNftState, b: PositionNftState): string[] {
  const keys = Object.values(SDK_KEY);
  return keys.filter((k) => norm(a[k]) !== norm(b[k]));
}

/** SDK byte -> field map, found by flipping each byte of a valid image and re-parsing. */
function sdkByteMap(base: Uint8Array): (string | null)[] {
  const p0 = parsePositionNftAccount(base);
  const map: (string | null)[] = [];
  for (let i = 0; i < base.length; i++) {
    const m = base.slice();
    // Byte 8 is the version: 3 ^ 1 = 2 would turn v3 into legacy, so probe it with ^ 0x04 (-> 7, or 6 for v2).
    m[i] ^= i === 8 ? 0x04 : 0x01;
    let p: PositionNftState;
    try {
      p = parsePositionNftAccount(m);
    } catch {
      map.push(i < 8 ? "magic" : i === 8 ? "version" : "THROW");
      continue;
    }
    const ch = changedKeys(p0, p);
    map.push(ch.length === 0 ? null : ch.length === 1 ? ch[0] : ch.join("+"));
  }
  return map;
}

describe("PositionNft state layout vs percolator-nft b22280c1 state_v16.rs", () => {
  it("Rust struct derivation agrees with cargo offset_of!/size_of", () => {
    expect(rustLen(RUST)).toBe(RUST_PRINTED_LEN);
    expect(RUST_PRINTED_ALIGN).toBe(1);
    expect(Object.fromEntries(RUST.map((f) => [f.name, f.off]))).toEqual(RUST_OFFSET_OF);
    expect(hexToBytes(RUST_IMAGE_HEX).length).toBe(RUST_PRINTED_LEN);
  });

  it("SDK lengths equal the Rust struct sizes (v3 239 B, legacy v2 199 B)", () => {
    expect(POSITION_NFT_STATE_LEN).toBe(rustLen(RUST));
    expect(POSITION_NFT_LEGACY_V2_LEN).toBe(rustLen(RUST_V2));
    expect(POSITION_NFT_STATE_LEN).toBe(239);
    expect(POSITION_NFT_LEGACY_V2_LEN).toBe(199);
  });

  it("SDK decodes the Rust-serialized image to the values Rust wrote", () => {
    const img = hexToBytes(RUST_IMAGE_HEX);
    // magic at [0..8] is "PERCNFT\0" read as u64 LE (state_v16.rs:28)
    expect(new DataView(img.buffer).getBigUint64(0, true)).toBe(0x5045_5243_4e46_5400n);
    const s = parsePositionNftAccount(img);
    expect(s.isLegacyV2).toBe(false);
    expect(s.version).toBe(RUST_VALUES.version);
    expect(s.bump).toBe(RUST_VALUES.bump);
    expect(s.portfolioAccount.toBase58()).toBe(new PublicKey(RUST_VALUES.portfolioAccount).toBase58());
    expect(s.nftMint.toBase58()).toBe(new PublicKey(RUST_VALUES.nftMint).toBase58());
    expect(s.assetIndex).toBe(RUST_VALUES.assetIndex);
    expect(s.sideAtMint).toBe(RUST_VALUES.sideAtMint);
    expect(s.basisPosQAtMint).toBe(RUST_VALUES.basisPosQAtMint);
    expect(s.fSnapAtMint).toBe(RUST_VALUES.fSnapAtMint);
    expect(s.marketIdAtMint).toBe(RUST_VALUES.marketIdAtMint);
    expect(s.epochSnapAtMint).toBe(RUST_VALUES.epochSnapAtMint);
    expect(s.positionOwnerAtMint.toBase58()).toBe(new PublicKey(RUST_VALUES.positionOwnerAtMint).toBase58());
    expect(s.positionOwner.equals(s.positionOwnerAtMint)).toBe(true);
    expect(s.mintedAt).toBe(RUST_VALUES.mintedAt);
    expect(s.lastHolder.toBase58()).toBe(new PublicKey(RUST_VALUES.lastHolder).toBase58());
    expect(s.portfolioMarketGroup!.toBase58()).toBe(new PublicKey(RUST_VALUES.portfolioMarketGroup).toBase58());
    expect(s.portfolioIdAtMint).toBe(RUST_VALUES.portfolioIdAtMint);
  });

  it("every byte the SDK reads sits in the Rust field of the same name (v3, 239 bytes)", () => {
    const img = hexToBytes(RUST_IMAGE_HEX);
    const want: string[] = [];
    for (const f of RUST) for (let i = 0; i < f.size; i++) want.push(f.name === "magic" ? "magic" : SDK_KEY[f.name]);
    expect(want.length).toBe(239);
    const got = sdkByteMap(img);
    const diffs = got.map((g, i) => (g === want[i] ? null : `byte ${i}: sdk=${g} rust=${want[i]}`)).filter(Boolean);
    expect(diffs).toEqual([]);
  });

  it("legacy v2 (199 B): the Rust v2 prefix decodes with the same offsets and a null S1-2 tail", () => {
    const v2 = hexToBytes(RUST_IMAGE_HEX).slice(0, rustLen(RUST_V2));
    v2[8] = 2; // b257417 POSITION_NFT_V16_VERSION
    const s = parsePositionNftAccount(v2);
    expect(s.isLegacyV2).toBe(true);
    expect(s.portfolioMarketGroup).toBeNull();
    expect(s.portfolioIdAtMint).toBeNull();
    expect(s.lastHolder.toBase58()).toBe(new PublicKey(RUST_VALUES.lastHolder).toBase58());
    expect(s.mintedAt).toBe(RUST_VALUES.mintedAt);
    const got = sdkByteMap(v2);
    const want: string[] = [];
    for (const f of RUST_V2) for (let i = 0; i < f.size; i++) want.push(f.name === "magic" ? "magic" : SDK_KEY[f.name]);
    expect(got.map((g, i) => (g === want[i] ? null : `byte ${i}: sdk=${g} rust=${want[i]}`)).filter(Boolean)).toEqual([]);
  });

  it("isNftCurrentForPortfolio reads the Rust S1-2 tail (group @199, id @231)", () => {
    const s = parsePositionNftAccount(hexToBytes(RUST_IMAGE_HEX));
    const live = { marketGroupId: new PublicKey(RUST_VALUES.portfolioMarketGroup), portfolioId: RUST_VALUES.portfolioIdAtMint };
    expect(isNftCurrentForPortfolio(s, live)).toBe(true);
    expect(isNftCurrentForPortfolio(s, { ...live, portfolioId: RUST_VALUES.portfolioIdAtMint + 1n })).toBe(false);
    expect(isNftCurrentForPortfolio(s, { ...live, marketGroupId: new PublicKey(RUST_VALUES.lastHolder) })).toBe(false);
    // zero live id never matches, even against an NFT that also stores 0 (program rejects id 0)
    expect(isNftCurrentForPortfolio({ ...s, portfolioIdAtMint: 0n }, { ...live, portfolioId: 0n })).toBe(false);
  });
});

// ---- real devnet accounts --------------------------------------------------------------------------
interface Captured {
  pubkey: string;
  owner: string;
  dataLen: number;
  data: string;
  portfolioOwner: string | null;
  portfolioLen: number | null;
  mintOwner: string | null;
  mintSupply: string | null;
}
const FIX = JSON.parse(
  readFileSync(new URL("./fixtures/nft-state-devnet-20261213.json", import.meta.url), "utf8"),
) as { slot: number; queries: { program: string; filters: string; count: number }[]; accounts: Captured[] };
const V1_NFT = "EMYT15LZWaP7Mmmm245kQPbrTyVjG16yZiU9kfNTF3GZ";
const V1_WRAPPER = "ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB";
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

describe("real devnet PositionNft accounts (read-only capture, slot 532,769,519)", () => {
  it("capture: 0 v3 (239 B) accounts on any NFT program; 5 legacy v2 pinned", () => {
    expect(FIX.queries.filter((q) => q.filters === "dataSize=239").every((q) => q.count === 0)).toBe(true);
    expect(FIX.accounts).toHaveLength(5);
  });

  it.each(FIX.accounts.map((a) => [a.pubkey, a] as const))("%s decodes to sane values", (_k, a) => {
    const data = new Uint8Array(Buffer.from(a.data, "base64"));
    expect(a.owner).toBe(V1_NFT);
    expect(data.length).toBe(POSITION_NFT_LEGACY_V2_LEN);
    const s = parsePositionNftAccount(data);
    expect(s.version).toBe(2);
    expect(s.isLegacyV2).toBe(true);
    // portfolio: a real v1 wrapper account; the state PDA re-derives from (portfolio, market_id) with the stored bump
    expect(a.portfolioOwner).toBe(V1_WRAPPER);
    const [pda, bump] = deriveNftPda(s.portfolioAccount, s.marketIdAtMint, new PublicKey(V1_NFT));
    expect(pda.toBase58()).toBe(a.pubkey);
    expect(s.bump).toBe(bump);
    // mint: a live Token-2022 mint with supply 1
    expect(a.mintOwner).toBe(TOKEN_2022);
    expect(a.mintSupply).toBe("1");
    // owner / holder: real, non-default keys
    expect(s.positionOwnerAtMint.equals(PublicKey.default)).toBe(false);
    expect(s.lastHolder.equals(PublicKey.default)).toBe(false);
    // asset index, side, market id, time
    expect(s.assetIndex).toBeLessThan(1 << 16);
    expect([0, 1]).toContain(s.sideAtMint);
    expect(s.marketIdAtMint).toBeGreaterThan(0n);
    expect(s.mintedAt).toBeGreaterThan(1_767_225_600n); // 2026-01-01
    expect(s.mintedAt).toBeLessThan(1_797_300_000n); // 2026-12-15
    // legacy: never current, whatever the portfolio
    expect(isNftCurrentForPortfolio(s, { marketGroupId: PublicKey.default, portfolioId: 1n })).toBe(false);
  });
});
