// Deterministic killers for the PDA memo in src/abi/nft.ts (memoPda).
//
// nft-pda-differential.test.ts uses fresh random keypairs and compares tags, so two
// mutants were not reliably caught there:
//   M24: the warm path returns the cached tuple itself, so a caller that mutates the
//        returned array corrupts every later derivation of the same PDA.
//   M28: the cache key drops seed b (market_id), so one portfolio's PDA for market 0
//        is served for every other market.
// Here every key is fixed, the oracle is PublicKey.findProgramAddressSync on the
// documented seeds (not the memo), and each check compares the full address and bump.
import { describe, it, expect, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { deriveNftPda, deriveExtraAccountMetas, deriveMintAuthority } from "../src/abi/nft.js";

const TEXT = new TextEncoder();
// Fixed 32-byte keys; `seed` keeps each test's cache entries apart.
const fixedKey = (seed: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (seed * 31 + i * 7 + 1) & 0xff));
// Explicit program id, so no test depends on the env-selected default.
const PROGRAM = fixedKey(200);

const u64le = (v: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};
const refNftPda = (portfolio: PublicKey, marketId: bigint) =>
  PublicKey.findProgramAddressSync([TEXT.encode("position_nft"), portfolio.toBytes(), u64le(marketId)], PROGRAM);
const refExtra = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync([TEXT.encode("extra-account-metas"), mint.toBytes()], PROGRAM);
const refMintAuth = () => PublicKey.findProgramAddressSync([TEXT.encode("mint_authority")], PROGRAM);

const tag = (t: [PublicKey, number]) => `${t[0].toBase58()}/${t[1]}`;

describe("nft PDA memo: deterministic cache killers", () => {
  it("K24: a warm hit returns a fresh tuple, so mutating it cannot poison later calls", () => {
    const portfolio = fixedKey(1);
    const mint = fixedKey(2);
    const want = { nft: tag(refNftPda(portfolio, 7n)), extra: tag(refExtra(mint)), auth: tag(refMintAuth()) };

    // Cold calls populate the cache; the next calls are warm hits.
    deriveNftPda(portfolio, 7n, PROGRAM);
    deriveExtraAccountMetas(mint, PROGRAM);
    deriveMintAuthority(PROGRAM);
    const warm = [deriveNftPda(portfolio, 7n, PROGRAM), deriveExtraAccountMetas(mint, PROGRAM), deriveMintAuthority(PROGRAM)];
    expect(warm.map(tag)).toEqual([want.nft, want.extra, want.auth]);

    // A caller scribbles over what it was handed.
    for (const t of warm) {
      t[0] = PublicKey.default;
      t[1] = -1;
    }

    expect(tag(deriveNftPda(portfolio, 7n, PROGRAM))).toBe(want.nft);
    expect(tag(deriveExtraAccountMetas(mint, PROGRAM))).toBe(want.extra);
    expect(tag(deriveMintAuthority(PROGRAM))).toBe(want.auth);
  });

  it("K24b: two warm hits are distinct arrays", () => {
    const portfolio = fixedKey(3);
    deriveNftPda(portfolio, 1n, PROGRAM);
    const a = deriveNftPda(portfolio, 1n, PROGRAM);
    const b = deriveNftPda(portfolio, 1n, PROGRAM);
    expect(a).not.toBe(b);
    expect(tag(a)).toBe(tag(b));
  });

  it("K28: same portfolio, different market ids give different PDAs (cache key includes market_id)", () => {
    const portfolio = fixedKey(4);
    const ids = [0n, 1n, 2n, 255n, 256n, 0x0102030405060708n, 0xffffffffffffffffn];
    // Populate every id first, so a key that ignores market_id serves the first entry for the rest.
    for (const id of ids) deriveNftPda(portfolio, id, PROGRAM);
    const got = ids.map((id) => tag(deriveNftPda(portfolio, id, PROGRAM)));
    expect(got).toEqual(ids.map((id) => tag(refNftPda(portfolio, id))));
    // The addresses themselves are pairwise distinct (not just the bumps).
    expect(new Set(got.map((t) => t.split("/")[0])).size).toBe(ids.length);
  });

  it("K28b: number and bigint market ids give the same PDA; a neighbouring id does not", () => {
    const portfolio = fixedKey(5);
    const a = deriveNftPda(portfolio, 9, PROGRAM);
    const b = deriveNftPda(portfolio, 9n, PROGRAM);
    const c = deriveNftPda(portfolio, 10n, PROGRAM);
    expect(tag(a)).toBe(tag(b));
    expect(a[0].equals(c[0])).toBe(false);
    expect(tag(c)).toBe(tag(refNftPda(portfolio, 10n)));
  });

  it("K32: a warm call does not re-derive, and a second cold entry does not evict the first", () => {
    const p1 = fixedKey(6);
    const p2 = fixedKey(7);
    const want = tag(refNftPda(p1, 42n));
    deriveNftPda(p1, 42n, PROGRAM);
    const spy = vi.spyOn(PublicKey, "findProgramAddressSync");
    try {
      expect(tag(deriveNftPda(p1, 42n, PROGRAM))).toBe(want);
      expect(spy).not.toHaveBeenCalled();
      deriveNftPda(p2, 43n, PROGRAM); // cold
      spy.mockClear();
      deriveNftPda(p1, 42n, PROGRAM);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("K31: the memo is bounded (cleared once it reaches 4096 entries)", () => {
    const clear = vi.spyOn(Map.prototype, "clear");
    try {
      const portfolio = fixedKey(8);
      // 4097 distinct cold entries must hit the bound at least once, whatever the cache held before.
      for (let i = 0; i < 4097; i++) deriveNftPda(portfolio, 10_000_000n + BigInt(i), PROGRAM);
      expect(clear).toHaveBeenCalled();
    } finally {
      clear.mockRestore();
    }
    // Still correct after the clear.
    const portfolio = fixedKey(8);
    expect(tag(deriveNftPda(portfolio, 10_000_000n, PROGRAM))).toBe(tag(refNftPda(portfolio, 10_000_000n)));
  }, 120_000);
});

