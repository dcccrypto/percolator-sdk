/**
 * In-transaction OPEN gate: spot-proof tail (percolator-prog jobgate/open-gate-1209 `spot_proof_pool_accounts`, errors 162 / 163).
 */
import { describe, it, expect } from "vitest";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  deriveDepthSourceV22, spotProofTailV22, withSpotProofTailV22, buildRebalanceReduceIxV22, decodeError,
  SPOT_GATE_BPS_V22, SPOT_PYTH_MAX_AGE_SECS_V22, PYTH_SOL_USD_PUSH_FEED_V22, PYTH_SOL_USD_FEED_ID_V22, WSOL_MINT_V22,
} from "../src/index.js";
import type { DepthSourceV22 } from "../src/index.js";

const program = new PublicKey(new Uint8Array(32).fill(7));
const k = (n: number): PublicKey => new PublicKey(new Uint8Array(32).fill(n));
const market = k(1);

function pin(over: Partial<DepthSourceV22> = {}): DepthSourceV22 {
  return {
    market, ammProgram: k(2), pool: k(3), baseVault: k(4), quoteVault: k(5), baseMint: k(6), quoteMint: k(8),
    marketId: 1n, setSlot: 0n, assetIndex: 0, baseDecimals: 6, quoteDecimals: 6, flags: 1, active: true, baseIsSide1: false,
    version: 1, bump: 255, ammKind: 1, ...over,
  };
}
const b58 = (m: { pubkey: PublicKey }[]): string[] => m.map((x) => x.pubkey.toBase58());
const ixOf = (n: number): TransactionInstruction =>
  new TransactionInstruction({ programId: program, data: Buffer.from([10]), keys: Array.from({ length: n }, (_, i) => ({ pubkey: k(100 + i), isSigner: false, isWritable: i === 0 })) });

describe("constants", () => {
  it("match the wrapper", () => {
    expect(SPOT_GATE_BPS_V22).toBe(30);
    expect(SPOT_PYTH_MAX_AGE_SECS_V22).toBe(60);
    expect(PYTH_SOL_USD_PUSH_FEED_V22.toBase58()).toBe("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
    expect(WSOL_MINT_V22.toBase58()).toBe("So11111111111111111111111111111111111111112");
    expect(PYTH_SOL_USD_FEED_ID_V22).toHaveLength(32);
    expect(Buffer.from(PYTH_SOL_USD_FEED_ID_V22).toString("hex")).toBe("ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d");
  });
});

describe("spotProofTailV22", () => {
  const pda = deriveDepthSourceV22(program, market)[0];
  it("collateral-quoted pin: [pool, baseVault, quoteVault, depthSource], 4 read-only non-signers", () => {
    const t = spotProofTailV22(program, market, pin());
    expect(t).not.toBeNull();
    expect(t).toHaveLength(4);
    expect(b58(t!)).toEqual([k(3), k(4), k(5), pda].map((x) => x.toBase58()));
    expect(t!.every((m) => !m.isSigner && !m.isWritable)).toBe(true);
  });
  it("WSOL-quoted pin: Pyth SOL/USD push feed before the depthSource, 5 read-only non-signers", () => {
    const t = spotProofTailV22(program, market, pin({ quoteMint: WSOL_MINT_V22 }));
    expect(t).toHaveLength(5);
    expect(b58(t!)).toEqual([k(3), k(4), k(5), PYTH_SOL_USD_PUSH_FEED_V22, pda].map((x) => x.toBase58()));
    expect(t!.every((m) => !m.isSigner && !m.isWritable)).toBe(true);
  });
  it("inactive pin -> null", () => {
    expect(spotProofTailV22(program, market, pin({ active: false, flags: 0 }))).toBeNull();
  });
});

describe("withSpotProofTailV22", () => {
  const tail = spotProofTailV22(program, market, pin())!;
  it("levGuardLast: inserted before the final account", () => {
    const ix = ixOf(5);
    const out = withSpotProofTailV22(ix, tail, true);
    expect(out).not.toBe(ix);
    expect(ix.keys).toHaveLength(5);
    expect(b58(out.keys)).toEqual([...b58(ix.keys.slice(0, 4)), ...b58(tail), b58(ix.keys.slice(4))[0]]);
    expect(out.programId.equals(ix.programId)).toBe(true);
    expect(Buffer.from(out.data).equals(Buffer.from(ix.data))).toBe(true);
  });
  it("no LevGuard: appended", () => {
    const ix = ixOf(5);
    expect(b58(withSpotProofTailV22(ix, tail, false).keys)).toEqual([...b58(ix.keys), ...b58(tail)]);
  });
  it("null / empty tail returns the same instruction object", () => {
    const ix = ixOf(5);
    expect(withSpotProofTailV22(ix, null, true)).toBe(ix);
    expect(withSpotProofTailV22(ix, [], false)).toBe(ix);
  });
});

describe("error codes 162 / 163", () => {
  it("decode to the wrapper names", () => {
    expect(decodeError(162)?.name).toBe("SpotGateUnavailable");
    expect(decodeError(163)?.name).toBe("SpotMarkDivergence");
    expect(decodeError(162)?.hint).not.toBe(decodeError(163)?.hint);
  });
  it("162 hint names the fee floor and the live pool reading (prog #840 round 3)", () => {
    const h = decodeError(162)?.hint ?? "";
    expect(h).toMatch(/fee/i);
    expect(h).toMatch(/0\.3%/);
    expect(h).toMatch(/liquidation is not affected/);
  });
});

describe("close proof: RebalanceReduce (tag 44)", () => {
  const owner = k(21), portfolio = k(22);
  const args = { portfolioId: 1n, positionEpoch: 2n, assetIndex: 0, reduceQ: 5n };
  it("collateral-quoted tail follows [owner, market, portfolio], read-only, no LevGuard", () => {
    const tail = spotProofTailV22(program, market, pin())!;
    const ix = buildRebalanceReduceIxV22({ programId: program, owner, market, portfolio, args, spotProofTail: tail });
    expect(ix.data[0]).toBe(44);
    expect(b58(ix.keys)).toEqual([owner, market, portfolio, k(3), k(4), k(5), deriveDepthSourceV22(program, market)[0]].map((x) => x.toBase58()));
    expect(ix.keys.slice(3).every((m) => !m.isSigner && !m.isWritable)).toBe(true);
    expect(ix.keys[0].isSigner).toBe(true);
  });
  it("WSOL-quoted tail carries the Pyth feed before the depthSource", () => {
    const tail = spotProofTailV22(program, market, pin({ quoteMint: WSOL_MINT_V22 }))!;
    const ix = buildRebalanceReduceIxV22({ programId: program, owner, market, portfolio, args, spotProofTail: tail });
    expect(ix.keys).toHaveLength(8);
    expect(ix.keys[6].pubkey.equals(PYTH_SOL_USD_PUSH_FEED_V22)).toBe(true);
  });
  it("no pin: bare 3 accounts", () => {
    expect(buildRebalanceReduceIxV22({ programId: program, owner, market, portfolio, args, spotProofTail: null }).keys).toHaveLength(3);
  });
  it("withSpotProofTailV22(levGuardLast=false) on a tag-44 ix appends", () => {
    const ix = buildRebalanceReduceIxV22({ programId: program, owner, market, portfolio, args });
    expect(withSpotProofTailV22(ix, spotProofTailV22(program, market, pin())!, false).keys).toHaveLength(7);
  });
});

describe("error hints after close-proof", () => {
  it("162 no longer claims closing always works and names the tail", () => {
    const h = decodeError(162)!.hint;
    expect(h).not.toMatch(/closing is always allowed/i);
    expect(h).toMatch(/closing|close/i);
    expect(h).toMatch(/update the app|price check/i);
  });
  it("163 no longer claims closing is always allowed", () => {
    expect(decodeError(163)!.hint).not.toMatch(/closing is always allowed/i);
  });
  it("104 on a close says price is catching up and to retry", () => {
    expect(decodeError(104)!.hint).toMatch(/catching up|caught up/i);
    expect(decodeError(104)!.hint).toMatch(/retry|try again/i);
  });
});
