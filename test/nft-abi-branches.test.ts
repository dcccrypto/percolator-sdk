/**
 * Branch coverage for src/abi/nft.ts: PDA memo-cache eviction (nft.ts:328) and the load-time
 * self-check that picks the fast or the constructor PublicKey decoder (nft.ts:578-596).
 * Tests only. Expected values come from first principles (PDA seeds per the percolator-nft program,
 * the v3 account byte offsets 10/42/127/167/199), not from the TS under test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";

const NFT_PID = Keypair.generate().publicKey;

afterEach(() => {
  vi.doUnmock("@solana/web3.js");
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("PDA memo cache eviction (nft.ts:328)", () => {
  it("clears at 4096 entries: the first key is recomputed, with the canonical seeds", async () => {
    vi.resetModules();
    const nft = await import("../src/abi/nft.js");
    const keys = Array.from({ length: 4097 }, () => Keypair.generate().publicKey);
    const first = nft.deriveNftPda(keys[0], 7n, NFT_PID);
    const spy = vi.spyOn(PublicKey, "findProgramAddressSync");
    nft.deriveNftPda(keys[0], 7n, NFT_PID); // cache hit
    expect(spy).toHaveBeenCalledTimes(0);
    // 4096 entries are cached after key 4095 (index 0..4095); key index 4096 triggers clear()
    for (let i = 1; i < keys.length; i++) nft.deriveNftPda(keys[i], 7n, NFT_PID);
    spy.mockClear();
    const again = nft.deriveNftPda(keys[0], 7n, NFT_PID);
    expect(spy).toHaveBeenCalledTimes(1); // evicted, so derived again
    const [expected, bump] = PublicKey.findProgramAddressSync(
      [new TextEncoder().encode("position_nft"), keys[0].toBytes(), Uint8Array.of(7, 0, 0, 0, 0, 0, 0, 0)],
      NFT_PID,
    );
    expect(again[0].equals(expected)).toBe(true);
    expect(again[1]).toBe(bump);
    expect(first[0].equals(expected)).toBe(true);
  }, 120_000);
});

describe("pubkeyAt load-time self-check fallbacks (nft.ts:578-596)", () => {
  const MAGIC = 0x5045_5243_4e46_5400n;
  const k = {
    portfolio: Keypair.generate().publicKey,
    mint: Keypair.generate().publicKey,
    owner: Keypair.generate().publicKey,
    holder: Keypair.generate().publicKey,
    group: Keypair.generate().publicKey,
  };

  function v3Buffer(): Uint8Array {
    const d = new Uint8Array(239);
    const v = new DataView(d.buffer);
    v.setBigUint64(0, MAGIC, true);
    d[8] = 3;
    d.set(k.portfolio.toBytes(), 10);
    d.set(k.mint.toBytes(), 42);
    d.set(k.owner.toBytes(), 127);
    d.set(k.holder.toBytes(), 167);
    d.set(k.group.toBytes(), 199);
    v.setBigUint64(231, 9n, true);
    return d;
  }

  /** Whatever decoder the self-check picks, parse must decode every key exactly and with real prototypes. */
  function expectDecodesExactly(
    nft: typeof import("../src/abi/nft.js"),
    RealPK: typeof PublicKey,
    RealBN: any,
  ) {
    const s = nft.parsePositionNftAccount(v3Buffer());
    for (const [got, want] of [
      [s.portfolioAccount, k.portfolio],
      [s.nftMint, k.mint],
      [s.positionOwnerAtMint, k.owner],
      [s.lastHolder, k.holder],
      [s.portfolioMarketGroup, k.group],
    ] as const) {
      expect(got!.toBase58()).toBe(want.toBase58());
      expect(Object.getPrototypeOf(got)).toBe(RealPK.prototype);
      const bn = (got as any)._bn;
      expect(Object.getPrototypeOf(bn)).toBe(RealBN.prototype);
      expect(bn.negative).toBe(0);
      expect(Object.keys(bn)).toEqual(Object.keys((want as any)._bn));
    }
    expect(s.portfolioIdAtMint).toBe(9n);
  }

  async function loadWithBn(ctorFactory: (Real: any) => any) {
    vi.resetModules();
    const real = await vi.importActual<typeof import("@solana/web3.js")>("@solana/web3.js");
    const RealBN = (real.PublicKey.default as any)._bn.constructor;
    const origDefault = Object.getOwnPropertyDescriptor(real.PublicKey, "default");
    Object.defineProperty(real.PublicKey, "default", {
      value: { _bn: { constructor: ctorFactory(RealBN) } },
      configurable: true,
    });
    try {
      const nft = await import("../src/abi/nft.js");
      expectDecodesExactly(nft, real.PublicKey, RealBN);
    } finally {
      if (origDefault) Object.defineProperty(real.PublicKey, "default", origDefault);
    }
  }

  it("a throwing BN constructor (catch, nft.ts:596) falls back to the constructor decoder", async () => {
    await loadWithBn(() =>
      function Broken() {
        throw new Error("boom");
      },
    );
  });

  it("a BN subclass with a different prototype is rejected (nft.ts:580)", async () => {
    await loadWithBn((Real: any) => class Odd extends Real {});
  });

  it("a BN ctor whose fresh value is negative is rejected (nft.ts:582)", async () => {
    await loadWithBn((Real: any) =>
      function Neg(this: any, n: any) {
        const o = new Real(n);
        o.negative = 1;
        return o;
      },
    );
  });

  it("a BN ctor that adds an own key is rejected (nft.ts:581)", async () => {
    await loadWithBn((Real: any) =>
      function Extra(this: any, n: any) {
        const o = new Real(n);
        o.extra = 1;
        return o;
      },
    );
  });

  it("a PublicKey whose constructor adds an own property is rejected (nft.ts:579)", async () => {
    vi.resetModules();
    const real = await vi.importActual<typeof import("@solana/web3.js")>("@solana/web3.js");
    class PK extends real.PublicKey {
      constructor(v: any) {
        super(v);
        (this as any).extra = 1;
      }
    }
    vi.doMock("@solana/web3.js", () => ({ ...real, PublicKey: PK }));
    const nft = await import("../src/abi/nft.js");
    // fallback decoder is `new PublicKey(...)`, i.e. the mocked PK, so keys carry its extra property;
    // had the fast path been chosen they would be plain PublicKey.prototype objects without it.
    const s = nft.parsePositionNftAccount(v3Buffer());
    expect(s.portfolioAccount.toBase58()).toBe(k.portfolio.toBase58());
    expect(Object.keys(s.portfolioAccount)).toContain("extra");
  });

  it("a PublicKey whose instances have another prototype than its own is rejected (nft.ts:578)", async () => {
    vi.resetModules();
    const real = await vi.importActual<typeof import("@solana/web3.js")>("@solana/web3.js");
    // `new Wrapper(v)` returns a plain real PublicKey, while the fast path builds objects from
    // Wrapper.prototype (a derived object); the prototypes differ, so the self-check must fall back.
    function Wrapper(this: any, v: any) {
      return new real.PublicKey(v);
    }
    Wrapper.prototype = Object.create(real.PublicKey.prototype);
    (Wrapper as any).default = real.PublicKey.default;
    vi.doMock("@solana/web3.js", () => ({ ...real, PublicKey: Wrapper }));
    const nft = await import("../src/abi/nft.js");
    const s = nft.parsePositionNftAccount(v3Buffer());
    expect(s.portfolioAccount.toBase58()).toBe(k.portfolio.toBase58());
    expect(Object.getPrototypeOf(s.portfolioAccount)).toBe(real.PublicKey.prototype);
  });
});
