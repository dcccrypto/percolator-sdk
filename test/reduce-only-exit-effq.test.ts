/**
 * planReduceOnlyExit sizes the tag-44 RebalanceReduce at |basisPosQ| (raw basis). This table checks that a
 * basis-sized request is a full exit for the engine even when the EFFECTIVE position (after ADL scaling) is
 * smaller, because the engine clamps the request instead of refusing it.
 *
 * Rule (engine origin/feat/v22-engine-rc23-2026-10-22 e474de3d6, src/v16.rs; prog origin/feat/v22-rc23-2026-10-22
 * c7442467, src/v16_program.rs):
 *   prog  :27692        reduce_q == 0 -> InvalidInstruction (the only size refusal in the handler)
 *   prog  :49992-50010  portfolio_id + position epoch (matcher control word) must equal the live account
 *   engine:21206-21228  active_leg_slot_for_asset: legs found by active_bitmap; two on one asset -> HiddenLeg
 *   engine:23984-23996  capacity = kernel_unilateral_close_capacity(effective, oi_eff_long, oi_eff_short) (:1427)
 *   engine:3241-3253    effective = ceil(|basis| * A_side / a_basis)
 *   engine:24668-24676  budget = min(reduce_q, capacity); kernel_reduce_position_delta (:1438) takes
 *                       min(budget, |basis|); only 0 is refused (NonProgress)
 *   engine:8678-8716    the delta is in EFFECTIVE units; effective - executed == 0 routes to Clear (basis -> 0)
 *
 * Real bytes: test/fixtures/portfolio-v18-active-leg.json (devnet TRUMP LP portfolio, one short leg on asset 0,
 * a_basis = ADL_ONE). Each row edits only the leg fields the rule reads.
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { planReduceOnlyExit } from "../src/solana/market-lifecycle.js";
import { parsePortfolioV17 } from "../src/solana/slab.js";
import { resolvePortfolioLayout } from "../src/abi/layout.js";

const W = new PublicKey("ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB");
const pk = (): PublicKey => Keypair.generate().publicKey;
const ADL_ONE = 1_000_000_000_000_000n;

const fx = JSON.parse(readFileSync(new URL("./fixtures/portfolio-v18-active-leg.json", import.meta.url), "utf8")) as { dataBase64: string };
const BASE = new Uint8Array(Buffer.from(fx.dataBase64, "base64"));
const G = resolvePortfolioLayout(BASE, { parser: "test" }).portfolio;
const BASE_P = parsePortfolioV17(BASE);
const REAL = BASE_P.legs[0];

const writeUint = (d: Uint8Array, off: number, v: bigint, bytes: number): void => {
  let x = v < 0n ? (1n << BigInt(bytes * 8)) + v : v;
  for (let i = 0; i < bytes; i++) { d[off + i] = Number(x & 0xffn); x >>= 8n; }
};

// The bitmap offset is not exported; find the u64 the parser reads as activeBitmap (fixture value 1).
const BITMAP_OFF = (() => {
  for (let o = 0; o + 8 <= BASE.length; o++) {
    const d = BASE.slice();
    if (new DataView(d.buffer).getBigUint64(o, true) !== BASE_P.activeBitmap) continue;
    writeUint(d, o, 0x5a5an, 8);
    try { if (parsePortfolioV17(d).activeBitmap === 0x5a5an) return o; } catch { /* not it */ }
  }
  throw new Error("active bitmap offset not found");
})();

interface LegSpec { slot: number; active: boolean; assetIndex: number; basisPosQ: bigint; aBasis: bigint }
const withLegs = (legs: LegSpec[]): Uint8Array => {
  const d = BASE.slice();
  let bitmap = 0n;
  for (let s = 0; s < G.legCount; s++) d[G.legsOff + s * G.legStride + G.leg.active] = 0;
  for (const l of legs) {
    const b = G.legsOff + l.slot * G.legStride;
    d.set(BASE.subarray(G.legsOff, G.legsOff + G.legStride), b); // real leg body (snaps, weights) as template
    d[b + G.leg.active] = l.active ? 1 : 0;
    writeUint(d, b + G.leg.assetIndex, BigInt(l.assetIndex), 4);
    d[b + G.leg.side] = l.basisPosQ > 0n ? 0 : 1;
    writeUint(d, b + G.leg.basisPosQ, l.basisPosQ, 16);
    writeUint(d, b + G.leg.aBasis, l.aBasis, 16);
    if (l.active) bitmap |= 1n << BigInt(l.slot);
  }
  writeUint(d, BITMAP_OFF, bitmap, 8);
  return d;
};

interface AssetSide { aSide: bigint; oiEffLong: bigint; oiEffShort: bigint }
type EngineResult = { executed: bigint; remainingEffective: bigint } | { err: "HiddenLeg" | "InvalidLeg" | "NonProgress" | "InvalidInstruction" };

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
const abs = (x: bigint): bigint => (x < 0n ? -x : x);

/** TS transcription of the engine rule cited above (asset 0 only, current-epoch leg). */
function engineRebalanceReduce(data: Uint8Array, assetIndex: number, reduceQ: bigint, s: AssetSide): EngineResult {
  if (reduceQ === 0n) return { err: "InvalidInstruction" };
  const p = parsePortfolioV17(data);
  const slots = p.legs.map((l, i) => ({ l, i })).filter(({ i }) => ((p.activeBitmap >> BigInt(i)) & 1n) === 1n);
  const onAsset = slots.filter(({ l }) => l.assetIndex === assetIndex);
  if (slots.some(({ l }) => !l.active) || onAsset.length > 1) return { err: "HiddenLeg" };
  if (onAsset.length === 0) return { err: "InvalidLeg" };
  const leg = onAsset[0].l;
  const effective = ceilDiv(abs(leg.basisPosQ) * s.aSide, leg.aBasis);
  const capacity = [effective, s.oiEffLong, s.oiEffShort].reduce((a, b) => (a < b ? a : b));
  const budget = reduceQ < capacity ? reduceQ : capacity;
  const executed = budget < abs(leg.basisPosQ) ? budget : abs(leg.basisPosQ);
  if (executed === 0n) return { err: "NonProgress" };
  return { executed, remainingEffective: effective - executed };
}

const Q = abs(REAL.basisPosQ); // 296_986_477, short
const full = (q: bigint): AssetSide => ({ aSide: ADL_ONE, oiEffLong: q * 10n, oiEffShort: q * 10n });

describe("planReduceOnlyExit vs the engine tag-44 rule (real v18 portfolio bytes)", () => {
  it("fixture is what the table assumes: one active short leg on asset 0 at a_basis = ADL_ONE, bitmap bit 0", () => {
    expect(REAL.active).toBe(true);
    expect(REAL.assetIndex).toBe(0);
    expect(REAL.basisPosQ).toBe(-296_986_477n);
    expect(REAL.aBasis).toBe(ADL_ONE);
    expect(BASE_P.activeBitmap).toBe(1n);
    // the edit helper is a no-op on the real leg
    expect(Buffer.from(withLegs([{ slot: 0, active: true, assetIndex: 0, basisPosQ: REAL.basisPosQ, aBasis: ADL_ONE }])).equals(Buffer.from(BASE))).toBe(true);
  });

  const rows: Array<{
    name: string;
    legs: LegSpec[];
    asset: AssetSide;
    planQ: bigint | null;
    engine: EngineResult;
  }> = [
    {
      name: "basis == effective (A = a_basis): reduce |basis|, full exit",
      legs: [{ slot: 0, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE }],
      asset: full(Q),
      planQ: Q,
      engine: { executed: Q, remainingEffective: 0n },
    },
    {
      name: "ADL-shrunk effective (A = 0.37 a_basis): basis-sized request is clamped to effective, full exit, not refused",
      legs: [{ slot: 0, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE }],
      asset: { aSide: (ADL_ONE * 37n) / 100n, oiEffLong: Q * 10n, oiEffShort: Q * 10n },
      planQ: Q,
      engine: { executed: ceilDiv(Q * 37n, 100n), remainingEffective: 0n },
    },
    {
      name: "ADL-shrunk to the minimum non-zero effective (1 unit): still a full exit",
      legs: [{ slot: 0, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE }],
      asset: { aSide: 1n, oiEffLong: Q, oiEffShort: Q },
      planQ: Q,
      engine: { executed: 1n, remainingEffective: 0n },
    },
    {
      name: "after a partial close in the same epoch: the plan reads the live smaller basis",
      legs: [{ slot: 0, active: true, assetIndex: 0, basisPosQ: -(Q / 3n), aBasis: ADL_ONE }],
      asset: full(Q),
      planQ: Q / 3n,
      engine: { executed: Q / 3n, remainingEffective: 0n },
    },
    {
      name: "opposite side OI below the leg (capacity < effective): partial execution, not a refusal",
      legs: [{ slot: 0, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE }],
      asset: { aSide: ADL_ONE, oiEffLong: Q / 4n, oiEffShort: Q },
      planQ: Q,
      engine: { executed: Q / 4n, remainingEffective: Q - Q / 4n },
    },
    {
      name: "inactive leg first (stale basis in slot 0): the plan skips it and sizes from the live leg in slot 1",
      legs: [
        { slot: 0, active: false, assetIndex: 0, basisPosQ: -(Q * 5n), aBasis: ADL_ONE },
        { slot: 1, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE },
      ],
      asset: full(Q),
      planQ: Q,
      engine: { executed: Q, remainingEffective: 0n },
    },
    {
      name: "leg on another asset first: the plan picks the asset-0 leg",
      legs: [
        { slot: 0, active: true, assetIndex: 1, basisPosQ: Q * 7n, aBasis: ADL_ONE },
        { slot: 2, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE },
      ],
      asset: full(Q),
      planQ: Q,
      engine: { executed: Q, remainingEffective: 0n },
    },
    {
      name: "second active leg on the same asset: engine refuses ANY size (HiddenLeg); state the engine never writes",
      legs: [
        { slot: 0, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE },
        { slot: 1, active: true, assetIndex: 0, basisPosQ: -(Q / 2n), aBasis: ADL_ONE },
      ],
      asset: full(Q),
      planQ: Q,
      engine: { err: "HiddenLeg" },
    },
    {
      name: "only an inactive leg on the asset: no plan",
      legs: [{ slot: 0, active: false, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE }],
      asset: full(Q),
      planQ: null,
      engine: { err: "InvalidLeg" },
    },
  ];

  it.each(rows)("$name", ({ legs, asset, planQ, engine }) => {
    const data = withLegs(legs);
    const p = parsePortfolioV17(data);
    const owner = p.owner, market = pk(), portfolio = pk();
    const plan = planReduceOnlyExit(W, owner, market, portfolio, data, 0);
    if (planQ === null) {
      expect(plan).toBeNull();
      expect(engineRebalanceReduce(data, 0, 1n, asset)).toEqual(engine);
      return;
    }
    expect(plan).not.toBeNull();
    expect(plan!.reduceQ).toBe(planQ);
    expect(plan!.side).toBe("short");
    const v = new DataView(plan!.ix.data.buffer, plan!.ix.data.byteOffset, plan!.ix.data.byteLength);
    expect(v.getBigUint64(1, true)).toBe(p.portfolioId);
    expect(v.getBigUint64(9, true)).toBe(p.matcherPositionEpoch);
    expect(v.getUint16(17, true)).toBe(0);
    expect(v.getBigUint64(19, true) | (v.getBigUint64(27, true) << 64n)).toBe(planQ);
    expect(engineRebalanceReduce(data, 0, plan!.reduceQ, asset)).toEqual(engine);
  });

  it("the basis-sized request never under-exits: for any A in (0, a_basis] it clears the whole effective leg", () => {
    const data = withLegs([{ slot: 0, active: true, assetIndex: 0, basisPosQ: -Q, aBasis: ADL_ONE }]);
    const plan = planReduceOnlyExit(W, pk(), pk(), pk(), data, 0)!;
    for (const aSide of [1n, 7n, ADL_ONE / 1000n, ADL_ONE / 3n, ADL_ONE - 1n, ADL_ONE]) {
      const r = engineRebalanceReduce(data, 0, plan.reduceQ, { aSide, oiEffLong: Q, oiEffShort: Q });
      expect(r).toEqual({ executed: ceilDiv(Q * aSide, ADL_ONE), remainingEffective: 0n });
    }
  });
});
