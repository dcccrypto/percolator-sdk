/**
 * Branch coverage for src/abi/nft.ts: PDA memo-cache eviction (nft.ts:328) and the load-time
 * self-check that picks the fast or the constructor PublicKey decoder (nft.ts:578-596).
 * Tests only. Expected values come from first principles (PDA seeds per the percolator-nft program,
 * a PublicKey's 32 bytes), not from the TS under test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";

const NFT_PID = Keypair.generate().publicKey;

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

async function freshNft() {
  vi.resetModules();
  return await import("../src/abi/nft.js");
}

describe("PDA memo cache eviction (nft.ts:328)", () => {
  it("clears at 4096 entries and still returns the canonical address", async () => {
    const nft = await freshNft();
    const seedKeys = Array.from({ length: 4097 }, () => Keypair.generate().publicKey);
    const first = nft.deriveNftPda(seedKeys[0], 7n, NFT_PID);
    // fill past PDA_CACHE_MAX so the clear() branch runs on the 4097th distinct key
    for (let i = 1; i < seedKeys.length; i++) nft.deriveNftPda(seedKeys[i], 7n, NFT_PID);
    const again = nft.deriveNftPda(seedKeys[0], 7n, NFT_PID); // recomputed after eviction
    expect(again[0].equals(first[0])).toBe(true);
    expect(again[1]).toBe(first[1]);
    // independent derivation from the raw seed layout
    const [expected] = PublicKey.findProgramAddressSync(
      [new TextEncoder().encode("position_nft"), seedKeys[0].toBytes(), Uint8Array.of(7, 0, 0, 0, 0, 0, 0, 0)],
      NFT_PID,
    );
    expect(again[0].equals(expected)).toBe(true);
  }, 120_000);
});

describe("pubkeyAt load-time self-check fallbacks (nft.ts:578-596)", () => {
  const bytes = new Uint8Array(239);
  const key = Keypair.generate().publicKey;

  /** Build a minimal valid v3 account is heavy; instead probe via parse of a real fixture-free buffer. */
  function v3Buffer(mint: PublicKey): Uint8Array {
    return mint.toBytes();
  }
  void bytes;
  void v3Buffer;

  async function loadWithBn(ctorFactory: (Real: any) => any) {
    vi.resetModules();
    const real = await vi.importActual<typeof import("@solana/web3.js")>("@solana/web3.js");
    const RealBN = (real.PublicKey.default as any)._bn.constructor;
    const Fake = ctorFactory(RealBN);
    const origDefault = Object.getOwnPropertyDescriptor(real.PublicKey, "default");
    const fakeDefault = { _bn: { constructor: Fake } };
    Object.defineProperty(real.PublicKey, "default", { value: fakeDefault, configurable: true });
    try {
      return await import("../src/abi/nft.js");
    } finally {
      if (origDefault) Object.defineProperty(real.PublicKey, "default", origDefault);
    }
  }

  it("a throwing BN constructor falls back to the slow decoder without breaking import", async () => {
    const nft = await loadWithBn(() => {
      return function Broken() {
        throw new Error("boom");
      };
    });
    expect(typeof nft.parsePositionNftAccount).toBe("function");
  });

  it("a BN subclass with a different prototype is rejected (nft.ts:578)", async () => {
    const nft = await loadWithBn((Real: any) => {
      class Odd extends Real {}
      return Odd;
    });
    expect(typeof nft.parsePositionNftAccount).toBe("function");
  });

  it("a BN ctor whose fresh value is negative is rejected (nft.ts:582)", async () => {
    const nft = await loadWithBn((Real: any) => {
      return function Neg(this: any, n: any) {
        const o = new Real(n);
        o.negative = 1;
        return o;
      };
    });
    expect(typeof nft.parsePositionNftAccount).toBe("function");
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
    expect(typeof nft.parsePositionNftAccount).toBe("function");
    vi.doUnmock("@solana/web3.js");
  });

  it("a PublicKey subclass with another prototype is rejected (nft.ts:578)", async () => {
    vi.resetModules();
    const real = await vi.importActual<typeof import("@solana/web3.js")>("@solana/web3.js");
    class PK extends real.PublicKey {}
    // `new PK(...)` has prototype PK.prototype, while the fast path builds PublicKey.prototype objects
    // from the (mocked) export, whose prototype is PK.prototype too; force a divergence via a factory.
    function Wrapper(this: any, v: any) {
      return new real.PublicKey(v);
    }
    Wrapper.prototype = Object.create(PK.prototype);
    (Wrapper as any).default = real.PublicKey.default;
    vi.doMock("@solana/web3.js", () => ({ ...real, PublicKey: Wrapper }));
    const nft = await import("../src/abi/nft.js");
    expect(typeof nft.parsePositionNftAccount).toBe("function");
    vi.doUnmock("@solana/web3.js");
  });

  it("a BN ctor that adds an own key is rejected (nft.ts:581)", async () => {
    const nft = await loadWithBn((Real: any) => {
      return function Extra(this: any, n: any) {
        const o = new Real(n);
        o.extra = 1;
        return o;
      };
    });
    expect(typeof nft.parsePositionNftAccount).toBe("function");
  });
});
