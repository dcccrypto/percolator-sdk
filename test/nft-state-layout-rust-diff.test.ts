/**
 * Differential pin: `parsePositionNftAccount` (src/abi/nft.ts) vs the percolator-nft Rust
 * `PositionNftV16` account struct on the two v2.2 NFT branches.
 *
 * Source of truth (read with `gh api .../contents/src/<file>.rs?ref=<sha>`; no cargo):
 *   A  feat/v22-layout-nft                         @ fe76ca8230228000112436c878b39a7c8506c904
 *      src/state_v16.rs — layout version 2, 199 B (pre-S1-2).
 *   B  fix/v22-audit-1017-s1-2-nft-incarnation     @ 95dcece42e79da1ce8e36eb534a8d473b629dfdc
 *      src/state_v16.rs — layout version 3, 239 B (S1-2 incarnation binding appended).
 *
 * Encoding: `#[repr(C)] #[derive(Pod, Zeroable)]` (bytemuck), NOT borsh. Every multi-byte scalar is
 * a `V16Pod*` wrapper `{ bytes: [u8; N] }` read with `*::from_le_bytes` (src/slab_types_v16.rs:
 * A 298/314/346/364, B 323/339/371/389), and the struct asserts `align_of == 1`
 * (A state_v16.rs:97, B :109), so there is no padding: each offset is the running sum of the
 * previous widths. The program reads the account as `bytemuck::from_bytes(&data[..LEN])` after a
 * `data.len() >= LEN` check (B processor.rs:983-986, 1180-1183, 1433-1436), so trailing bytes are
 * ignored — the SDK does the same.
 *
 * The table below is written out literally with the Rust line of each field; offsets are ALSO
 * recomputed from the widths so a typo in either column fails. The SDK is then checked byte by byte:
 * every byte of a sentinel buffer is distinct, and flipping any single byte must change exactly the
 * SDK field(s) mapped to the Rust field that owns that byte.
 */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import {
  POSITION_NFT_LEGACY_V2_LEN,
  POSITION_NFT_STATE_LEN,
  parsePositionNftAccount,
  type PositionNftState,
} from "../src/abi/nft.js";

type Kind = "u8" | "u32" | "u64" | "i64" | "i128" | "pubkey";
interface RustField {
  rust: string;
  kind: Kind;
  width: number;
  offset: number;
  /** state_v16.rs line on branch A (null: field absent on A). */
  lineA: number | null;
  /** state_v16.rs line on branch B. */
  lineB: number;
  /** SDK PositionNftState keys that must read exactly these bytes. */
  sdk: (keyof PositionNftState)[];
}

const SHA_A = "fe76ca8230228000112436c878b39a7c8506c904";
const SHA_B = "95dcece42e79da1ce8e36eb534a8d473b629dfdc";

// prettier-ignore
const RUST_FIELDS: RustField[] = [
  { rust: "magic",                  kind: "u64",    width: 8,  offset: 0,   lineA: 47, lineB: 49, sdk: [] },
  { rust: "version",                kind: "u8",     width: 1,  offset: 8,   lineA: 48, lineB: 50, sdk: ["version"] },
  { rust: "bump",                   kind: "u8",     width: 1,  offset: 9,   lineA: 49, lineB: 51, sdk: ["bump"] },
  { rust: "portfolio_account",      kind: "pubkey", width: 32, offset: 10,  lineA: 53, lineB: 55, sdk: ["portfolioAccount"] },
  { rust: "nft_mint",               kind: "pubkey", width: 32, offset: 42,  lineA: 55, lineB: 57, sdk: ["nftMint"] },
  { rust: "asset_index",            kind: "u32",    width: 4,  offset: 74,  lineA: 58, lineB: 60, sdk: ["assetIndex"] },
  { rust: "side_at_mint",           kind: "u8",     width: 1,  offset: 78,  lineA: 60, lineB: 62, sdk: ["sideAtMint"] },
  { rust: "basis_pos_q_at_mint",    kind: "i128",   width: 16, offset: 79,  lineA: 64, lineB: 66, sdk: ["basisPosQAtMint"] },
  { rust: "f_snap_at_mint",         kind: "i128",   width: 16, offset: 95,  lineA: 66, lineB: 68, sdk: ["fSnapAtMint"] },
  { rust: "market_id_at_mint",      kind: "u64",    width: 8,  offset: 111, lineA: 71, lineB: 73, sdk: ["marketIdAtMint"] },
  { rust: "epoch_snap_at_mint",     kind: "u64",    width: 8,  offset: 119, lineA: 73, lineB: 75, sdk: ["epochSnapAtMint"] },
  { rust: "position_owner_at_mint", kind: "pubkey", width: 32, offset: 127, lineA: 75, lineB: 77, sdk: ["positionOwnerAtMint", "positionOwner"] },
  { rust: "minted_at",              kind: "i64",    width: 8,  offset: 159, lineA: 78, lineB: 80, sdk: ["mintedAt"] },
  { rust: "last_holder",            kind: "pubkey", width: 32, offset: 167, lineA: 86, lineB: 88, sdk: ["lastHolder"] },
  { rust: "portfolio_market_group", kind: "pubkey", width: 32, offset: 199, lineA: null, lineB: 93, sdk: ["portfolioMarketGroup"] },
  { rust: "portfolio_id_at_mint",   kind: "u64",    width: 8,  offset: 231, lineA: null, lineB: 98, sdk: ["portfolioIdAtMint"] },
];

/** Rust constants: magic state_v16.rs:28 (both), version A:31 = 2 / B:33 = 3, size assert A:96 = 199 / B:108 = 239. */
const RUST_MAGIC = 0x5045_5243_4e46_5400n;
const RUST_VERSION_A = 2;
const RUST_VERSION_B = 3;
const RUST_LEN_A = 199;
const RUST_LEN_B = 239;

const FIELDS_A = RUST_FIELDS.filter((f) => f.lineA !== null);
const FIELDS_B = RUST_FIELDS;

/** Independent LE decode of the Rust field from raw bytes (no DataView, no SDK helpers). */
function rustDecode(buf: Uint8Array, f: RustField): bigint | number | string {
  const bytes = buf.subarray(f.offset, f.offset + f.width);
  if (f.kind === "pubkey") return new PublicKey(Uint8Array.from(bytes)).toBase58();
  let u = 0n;
  for (let i = f.width - 1; i >= 0; i--) u = (u << 8n) | BigInt(bytes[i]);
  const bits = BigInt(f.width * 8);
  if ((f.kind === "i64" || f.kind === "i128") && u >= 1n << (bits - 1n)) u -= 1n << bits;
  if (f.kind === "u8" || f.kind === "u32") return Number(u);
  return u;
}

function sdkValue(v: unknown): unknown {
  return v instanceof PublicKey ? v.toBase58() : v;
}

/** Every byte distinct (7 is coprime with 256, length < 256), then a valid header. */
function sentinelBuffer(len: number, version: number): Uint8Array {
  const buf = new Uint8Array(len);
  for (let k = 0; k < len; k++) buf[k] = (k * 7 + 3) & 0xff;
  for (let i = 0; i < 8; i++) buf[i] = Number((RUST_MAGIC >> BigInt(8 * i)) & 0xffn);
  buf[8] = version;
  return buf;
}

function ownerOf(fields: RustField[], k: number): RustField {
  const hit = fields.filter((f) => k >= f.offset && k < f.offset + f.width);
  expect(hit.length, `byte ${k} owned by exactly one Rust field`).toBe(1);
  return hit[0];
}

function changedKeys(a: PositionNftState, b: PositionNftState): string[] {
  return (Object.keys(a) as (keyof PositionNftState)[])
    .filter((key) => sdkValue(a[key]) !== sdkValue(b[key]))
    .sort();
}

describe.each([
  { branch: "A feat/v22-layout-nft", sha: SHA_A, fields: FIELDS_A, len: RUST_LEN_A, version: RUST_VERSION_A },
  { branch: "B fix/v22-audit-1017-s1-2-nft-incarnation", sha: SHA_B, fields: FIELDS_B, len: RUST_LEN_B, version: RUST_VERSION_B },
])("PositionNftV16 layout, $branch", ({ sha, fields, len, version }) => {
  it(`table is self-consistent (repr(C), align 1, no padding) and sums to ${len} B @ ${sha.slice(0, 8)}`, () => {
    let off = 0;
    for (const f of fields) {
      expect(f.offset, `${f.rust} offset`).toBe(off);
      const w = { u8: 1, u32: 4, u64: 8, i64: 8, i128: 16, pubkey: 32 }[f.kind];
      expect(f.width, `${f.rust} width`).toBe(w);
      off += f.width;
    }
    expect(off).toBe(len);
  });

  it("SDK total-size constant matches size_of::<PositionNftV16>()", () => {
    expect(version === RUST_VERSION_B ? POSITION_NFT_STATE_LEN : POSITION_NFT_LEGACY_V2_LEN).toBe(len);
  });

  it("every SDK field reads exactly the Rust field's bytes (sentinel buffer)", () => {
    const buf = sentinelBuffer(len, version);
    const s = parsePositionNftAccount(buf);
    for (const f of fields) {
      const want = rustDecode(buf, f);
      for (const key of f.sdk) expect(sdkValue(s[key]), `${f.rust} -> ${key}`).toEqual(want);
    }
    expect(s.isLegacyV2).toBe(version === RUST_VERSION_A);
    if (version === RUST_VERSION_A) {
      expect(s.portfolioMarketGroup).toBeNull();
      expect(s.portfolioIdAtMint).toBeNull();
    }
  });

  it("all-0xFF bodies: widths and signedness match (u* max, i* = -1)", () => {
    const buf = new Uint8Array(len).fill(0xff);
    for (let i = 0; i < 8; i++) buf[i] = Number((RUST_MAGIC >> BigInt(8 * i)) & 0xffn);
    buf[8] = version;
    const s = parsePositionNftAccount(buf);
    expect(s.bump).toBe(0xff);
    expect(s.assetIndex).toBe(0xffff_ffff);
    expect(s.sideAtMint).toBe(0xff);
    expect(s.basisPosQAtMint).toBe(-1n);
    expect(s.fSnapAtMint).toBe(-1n);
    expect(s.marketIdAtMint).toBe((1n << 64n) - 1n);
    expect(s.epochSnapAtMint).toBe((1n << 64n) - 1n);
    expect(s.mintedAt).toBe(-1n);
    if (version === RUST_VERSION_B) expect(s.portfolioIdAtMint).toBe((1n << 64n) - 1n);
    // Sign bit only in the top byte, low bytes zero: i128/i64 MIN.
    const b2 = new Uint8Array(buf);
    for (const f of fields.filter((x) => x.kind === "i128" || x.kind === "i64")) {
      b2.fill(0, f.offset, f.offset + f.width);
      b2[f.offset + f.width - 1] = 0x80;
    }
    const s2 = parsePositionNftAccount(b2);
    expect(s2.basisPosQAtMint).toBe(-(1n << 127n));
    expect(s2.fSnapAtMint).toBe(-(1n << 127n));
    expect(s2.mintedAt).toBe(-(1n << 63n));
  });

  it("single-byte flips: each byte changes exactly the SDK fields of its Rust owner", () => {
    const base = sentinelBuffer(len, version);
    const s0 = parsePositionNftAccount(base);
    for (let k = 0; k < len; k++) {
      const f = ownerOf(fields, k);
      const buf = new Uint8Array(base);
      buf[k] ^= 0x80;
      if (f.rust === "magic") {
        expect(() => parsePositionNftAccount(buf), `byte ${k}`).toThrow(/invalid magic/);
        continue;
      }
      if (f.rust === "version") {
        expect(() => parsePositionNftAccount(buf), `byte ${k}`).toThrow(/invalid version/);
        continue;
      }
      const s1 = parsePositionNftAccount(buf);
      expect(changedKeys(s0, s1), `byte ${k} (${f.rust})`).toEqual([...f.sdk].sort());
    }
  });

  it("length: one byte short throws; trailing bytes are ignored (Rust reads data[..LEN])", () => {
    const buf = sentinelBuffer(len, version);
    expect(() => parsePositionNftAccount(buf.subarray(0, len - 1))).toThrow(/too small/);
    const long = new Uint8Array(len + 64);
    long.set(buf);
    long.fill(0xee, len);
    const a = parsePositionNftAccount(buf);
    const b = parsePositionNftAccount(long);
    expect(changedKeys(a, b)).toEqual([]);
  });
});

describe("PositionNftV16 cross-branch", () => {
  it("S1-2 appended only: every branch-A offset is unchanged on branch B", () => {
    for (const f of FIELDS_A) {
      const g = FIELDS_B.find((x) => x.rust === f.rust)!;
      expect(g.offset).toBe(f.offset);
      expect(g.width).toBe(f.width);
    }
  });

  it("a v3 header on a 199..238 B account is rejected (program requires 239 B)", () => {
    const buf = sentinelBuffer(RUST_LEN_B, RUST_VERSION_B);
    for (const n of [RUST_LEN_A, RUST_LEN_B - 1]) {
      expect(() => parsePositionNftAccount(buf.subarray(0, n))).toThrow(/v3 account too small/);
    }
  });

  it("magic bytes on the wire are the Rust u64 LE (\"\\0TFNCREP\" in memory order)", () => {
    const buf = sentinelBuffer(RUST_LEN_B, RUST_VERSION_B);
    expect(Array.from(buf.subarray(0, 8))).toEqual([0x00, 0x54, 0x46, 0x4e, 0x43, 0x52, 0x45, 0x50]);
    expect(() => parsePositionNftAccount(buf)).not.toThrow();
  });
});
