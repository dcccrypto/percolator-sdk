/**
 * Killers for mutants that survive test/account-decode.killers.test.ts (J-20261214-SDK-REPORT-ACCOUNTDECODEKILLERSMUT).
 *
 * The captured devnet pool has total_lp_supply = 0 next to cooldown_slots = 0, and every u64 money word is
 * below 2^63, so a +1 offset on total_lp_supply or an i64 read of any money word decodes the same value.
 * The v3 NFT fixture has small u64 values and lastHolder is pinned nowhere. Each test stamps a distinct,
 * high-bit sentinel onto the captured bytes so the exact read (offset, width, signedness) is the only one
 * that returns it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";

import { decodeStakePool } from "../src/solana/stake.js";
import { parsePositionNftAccount } from "../src/abi/nft.js";

interface Fx {
  data_base64: string;
  expected_decoded: Record<string, unknown>;
}
const FIX_DIR = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "fixtures", "accounts");
const load = (name: string): Fx => JSON.parse(readFileSync(resolve(FIX_DIR, name), "utf8")) as Fx;
const raw = (f: Fx): Uint8Array => new Uint8Array(Buffer.from(f.data_base64, "base64"));

// "SPOOL_V1" in ASCII, typed out so a constant mutant cannot hide.
const SPOOL_V1 = [0x53, 0x50, 0x4f, 0x4f, 0x4c, 0x5f, 0x56, 0x31];
const HIGH = 1n << 63n;

const dv = (d: Uint8Array): DataView => new DataView(d.buffer, d.byteOffset, d.byteLength);
const putU64 = (d: Uint8Array, off: number, v: bigint): void => dv(d).setBigUint64(off, v, true);
const putU32 = (d: Uint8Array, off: number, v: number): void => dv(d).setUint32(off, v, true);
/** Low byte = off & 0xff, high bit set, middle bytes 0x11..0x66: a shifted or i64 read cannot match. */
const sentinel = (off: number): bigint => HIGH | (0x11_22_33_44_55_66n << 8n) | BigInt(off & 0xff);

const poolFx = load("devnet-stake-pool.json");

function stampedPool(len: number, version: number): Uint8Array {
  const d = new Uint8Array(len);
  d.set(raw(poolFx).subarray(0, 288), 0);
  d.set(SPOOL_V1, 320);
  d[328] = version;
  return d;
}

describe("stake mut killers: StakePool money words", () => {
  // Absolute offsets from the decoder's own layout comment (v1..v4 share bytes 0..288).
  const words = [
    ["totalDeposited", 168],
    ["totalLpSupply", 176],
    ["cooldownSlots", 184],
    ["depositCap", 192],
    ["totalFlushed", 200],
    ["totalReturned", 208],
    ["totalWithdrawn", 216],
    ["totalFeesEarned", 256],
    ["lastFeeAccrualSlot", 264],
    ["lastVaultSnapshot", 272],
  ] as const;

  it("the captured pool leaves these mutants equivalent (why this file exists)", () => {
    const p = decodeStakePool(stampedPool(384, 2));
    expect(p.totalLpSupply).toBe(0n);
    expect(p.cooldownSlots).toBe(0n);
  });

  it("each u64 money word reads its own 8 bytes, unsigned (v2 pool)", () => {
    const d = stampedPool(384, 2);
    for (const [, off] of words) putU64(d, off, sentinel(off));
    const p = decodeStakePool(d) as unknown as Record<string, bigint>;
    for (const [name, off] of words) expect(p[name], name).toBe(sentinel(off));
    // The captured pubkeys around the words are untouched.
    expect(decodeStakePool(d).lpMint.toBase58()).toBe(poolFx.expected_decoded["lpMint"]);
  });

  it("same words on a v4 pool (408 B)", () => {
    const d = stampedPool(408, 4);
    for (const [, off] of words) putU64(d, off, sentinel(off));
    const p = decodeStakePool(d) as unknown as Record<string, bigint>;
    for (const [name, off] of words) expect(p[name], name).toBe(sentinel(off));
  });

  it("reads _reserved fields at their own bytes: market_resolved, hwm_floor_bps, junior LP (v2, reserved at 320)", () => {
    const d = stampedPool(384, 2);
    d[320 + 9] = 1; // market_resolved (neighbour 320+8 is version = 2)
    dv(d).setUint16(320 + 11, 0x1234, true); // hwm_floor_bps
    d[320 + 13] = 0x56; // next byte, so a +1 read gives 0x5612
    putU64(d, 320 + 33, sentinel(33)); // junior_balance
    putU64(d, 320 + 41, sentinel(41)); // junior_total_lp
    const p = decodeStakePool(d);
    expect(p.marketResolved).toBe(true);
    expect(p.hwmFloorBps).toBe(0x1234);
    expect(p.juniorBalance).toBe(sentinel(33));
    expect(p.juniorTotalLp).toBe(sentinel(41));
  });

  it("decodes an exactly-352-byte v1 pool (discriminator at 288, no pending_admin)", () => {
    const d = new Uint8Array(352);
    d.set(raw(poolFx).subarray(0, 288), 0);
    d.set(SPOOL_V1, 288);
    d[296] = 1;
    const p = decodeStakePool(d);
    expect(p.version).toBe(1);
    expect(p.totalDeposited).toBe(BigInt(poolFx.expected_decoded["totalDeposited"] as string));
    expect(p.pendingAdmin).toBeNull();
  });

  it("treats only is_initialized == 1 as initialized", () => {
    const d = stampedPool(384, 2);
    d[0] = 2;
    expect(decodeStakePool(d).isInitialized).toBe(false);
    d[0] = 1;
    expect(decodeStakePool(d).isInitialized).toBe(true);
  });
});

describe("stake mut killers: PositionNft (v3 fixture)", () => {
  // eslint-disable-next-line no-useless-concat
  const nft = (): Uint8Array => raw(load("main" + "net-nft-position-v3.json")).slice();
  const key = (fill: number): PublicKey => new PublicKey(new Uint8Array(32).map((_, i) => (fill + i * 7) & 0xff || 1));

  it("reads u64 fields unsigned at their own offsets", () => {
    const d = nft();
    putU64(d, 111, sentinel(111)); // market_id_at_mint
    putU64(d, 119, sentinel(119)); // epoch_snap_at_mint
    putU64(d, 231, sentinel(231)); // portfolio_id_at_mint
    const n = parsePositionNftAccount(d);
    expect(n.marketIdAtMint).toBe(sentinel(111));
    expect(n.epochSnapAtMint).toBe(sentinel(119));
    expect(n.portfolioIdAtMint).toBe(sentinel(231));
  });

  it("reads assetIndex as u32", () => {
    const d = nft();
    putU32(d, 74, 0xffff_fffe);
    expect(parsePositionNftAccount(d).assetIndex).toBe(0xffff_fffe);
  });

  it("reads lastHolder at 167 and positionOwner at 127, independently", () => {
    const d = nft();
    const owner = key(0x31);
    const holder = key(0x97);
    d.set(owner.toBytes(), 127);
    d.set(holder.toBytes(), 167);
    const n = parsePositionNftAccount(d);
    expect(n.positionOwnerAtMint.toBase58()).toBe(owner.toBase58());
    expect(n.positionOwner.toBase58()).toBe(owner.toBase58());
    expect(n.lastHolder.toBase58()).toBe(holder.toBase58());
  });
});
