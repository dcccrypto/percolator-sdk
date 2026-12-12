/**
 * Differential test: the four engine primitives ported in src/math/portfolio-liq.ts against the engine's own Rust.
 *
 * Engine: percolator feat/v22-engine-rc23-2026-10-22 @ e474de3d693218c37b0cbbc0b279630df776c899 (src/v16.rs). The same
 * bodies are byte-identical at 514e416d, the SHA the TS header cites (514e416d line in brackets):
 *   liquidationRiskNotionalCeil           <- liquidation_risk_notional_ceil              v16.rs:713   [:741]
 *   marginRequirement                     <- margin_requirement                          v16.rs:31060 [:33150]
 *                                            (via V16Core::mul_div_ceil_u128_or_wide     v16.rs:1155  [:1183])
 *   targetLagAdverseDelta                 <- V16Core::target_effective_lag_adverse_delta v16.rs:5366  [:5515]
 *   liquidationLegMaintenanceRequirement  <- liquidation_leg_maintenance_requirement     v16.rs:727   [:755]
 *
 * Rows: scripts/portfolio-liq-engine-diff/ copies those functions VERBATIM into a standalone .rs (plus the engine's
 * src/wide_math.rs), compiles it with plain `rustc -O`, and pipes 20 000 seeded cases through it (5 000 per function:
 * 0, 1, POS_SCALE +-1, MAX_POSITION_ABS_Q / MAX_ORACLE_PRICE +-1, u64::MAX, u128::MAX, mm bps 0 / 10_000 / 10_001,
 * floors below / at / above the raw requirement, target lag on both sides of the mark for both sides).
 * The frozen output is fixtures/v22/portfolio-liq-engine-primitives-e474de3d.txt, so CI needs no Rust.
 *
 * Default run: the 456 curated edge rows + a seeded sample to 500 rows. SDK_HEAVY=1: all 20 000 rows.
 *
 * Rows where the engine returns Err are outside the engine domain (it validates q, prices and mm bps; the SDK does not).
 * For those the test pins WHICH rule fires, written from the Rust text, and does not compare a value.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  liquidationLegMaintenanceRequirement,
  liquidationRiskNotionalCeil,
  marginRequirement,
  targetLagAdverseDelta,
} from "../src/math/portfolio-liq.js";

// Engine constants, src/lib.rs:15,18,34,39 @ e474de3d (literal, not the SDK's).
const POS_SCALE = 1_000_000n;
const MAX_ORACLE_PRICE = 1_000_000_000_000n;
const MAX_POSITION_ABS_Q = 100_000_000_000_000n;
const MAX_MARGIN_BPS = 10_000n;
const U128_MAX = (1n << 128n) - 1n;

const HEAVY = process.env.SDK_HEAVY === "1";
const FIXTURE = join(__dirname, "..", "fixtures", "v22", "portfolio-liq-engine-primitives-e474de3d.txt");
const DEFAULT_ROWS = 500;

type Op = "rn" | "mr" | "lag" | "leg";
interface Row {
  op: Op;
  args: string[];
  want: string; // decimal u128 or ERR:<V16Error>
  line: string;
}

const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
const header = lines[0];
const all: Row[] = lines.slice(1).map((line) => {
  const t = line.split(" ");
  return { op: t[0] as Op, args: t.slice(1, -1), want: t[t.length - 1], line };
});
const edgeCount = Number(/edges=(\d+)/.exec(header)?.[1]);

/** Edge rows first, then a seeded (LCG, fixed seed) sample of the random block up to DEFAULT_ROWS. */
function sample(): Row[] {
  if (HEAVY) return all;
  const out = all.slice(0, edgeCount);
  const rest = all.slice(edgeCount);
  let x = 0x0783n;
  const seen = new Set<number>();
  while (out.length < DEFAULT_ROWS) {
    x = (x * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
    const i = Number((x >> 33n) % BigInt(rest.length));
    if (seen.has(i)) continue;
    seen.add(i);
    out.push(rest[i]);
  }
  return out;
}
const rows = sample();

const side = (s: string): "long" | "short" => (s === "L" ? "long" : s === "S" ? "short" : (() => { throw new Error(s); })());
const cdiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** SDK value for a row. */
function ts(r: Row): bigint {
  const a = r.args;
  switch (r.op) {
    case "rn":
      return liquidationRiskNotionalCeil(BigInt(a[0]), BigInt(a[1]));
    case "mr":
      return marginRequirement(BigInt(a[0]), BigInt(a[1]), BigInt(a[2]));
    case "lag":
      return targetLagAdverseDelta(side(a[0]), BigInt(a[1]), BigInt(a[2]));
    case "leg":
      return liquidationLegMaintenanceRequirement(BigInt(a[0]), side(a[1]), BigInt(a[2]), BigInt(a[3]), BigInt(a[4]), BigInt(a[5]));
  }
}

/** Which Err the engine must return, read off the Rust text (null = Ok). */
function engineErr(r: Row): string | null {
  const a = r.args.map((v) => (v === "L" || v === "S" ? v : BigInt(v)));
  // v16.rs:713-719: q == 0 -> Ok(0) before the domain check; then q > MAX_POSITION_ABS_Q || price > MAX_ORACLE_PRICE.
  const rnErr = (q: bigint, p: bigint) => q !== 0n && (q > MAX_POSITION_ABS_Q || p > MAX_ORACLE_PRICE);
  switch (r.op) {
    case "rn":
      return rnErr(a[0] as bigint, a[1] as bigint) ? "ERR:InvalidConfig" : null;
    case "mr": {
      // v16.rs:31060-31065 + :1155: Ok(0) at notional 0, else the ceiled product must fit u128.
      const [n, b] = a as bigint[];
      return n !== 0n && cdiv(n * b, MAX_MARGIN_BPS) > U128_MAX ? "ERR:ArithmeticOverflow" : null;
    }
    case "lag":
      return null; // v16.rs:5366: total function returning u64
    case "leg": {
      const [q, s, e, raw, b, f] = a as [bigint, string, bigint, bigint, bigint, bigint];
      if (q === 0n) return null; // v16.rs:734
      if (b > MAX_MARGIN_BPS) return "ERR:InvalidConfig"; // v16.rs:737
      if (rnErr(q, e)) return "ERR:InvalidConfig"; // v16.rs:740
      const delta = s === "L" ? (raw < e ? e - raw : 0n) : raw > e ? raw - e : 0n;
      if (rnErr(q, delta)) return "ERR:InvalidConfig"; // v16.rs:743
      const rn = cdiv(q * e, POS_SCALE);
      const base = rn === 0n ? 0n : cdiv(rn * b, MAX_MARGIN_BPS) > f ? cdiv(rn * b, MAX_MARGIN_BPS) : f;
      return base + cdiv(q * delta, POS_SCALE) > U128_MAX ? "ERR:ArithmeticOverflow" : null; // v16.rs:749
    }
  }
}

describe("portfolio-liq primitives vs engine e474de3d (differential)", () => {
  it("fixture provenance: 5 000 rows per primitive from the seeded generator, edges first", () => {
    expect(header).toBe("# edges=456 seed=0x5eed0783 perOp=5000");
    expect(all.length).toBe(20_000);
    for (const op of ["rn", "mr", "lag", "leg"] as Op[]) expect(all.filter((r) => r.op === op).length).toBe(5_000);
    expect(rows.length).toBe(HEAVY ? 20_000 : DEFAULT_ROWS);
    for (const op of ["rn", "mr", "lag", "leg"] as Op[]) expect(rows.some((r) => r.op === op && !r.want.startsWith("ERR"))).toBe(true);
  });

  it("covers the edges the goal names (0, 1, u64/u128 max, mm bps 0 and 10_000, both lag signs, floor wins)", () => {
    const has = (re: RegExp) => rows.some((r) => re.test(r.line));
    expect(has(/^rn 0 /)).toBe(true);
    expect(has(/^rn 1 1 1$/)).toBe(true);
    expect(has(/^rn 18446744073709551615 /)).toBe(true);
    expect(has(new RegExp(`^mr ${U128_MAX} `))).toBe(true);
    expect(has(/^leg [1-9]\d* [LS] \d+ \d+ 0 \d+ /)).toBe(true);
    expect(has(/^leg [1-9]\d* [LS] \d+ \d+ 10000 \d+ /)).toBe(true);
    expect(has(/^leg 1 L 1000000 999999 /)).toBe(true); // long, target below mark: lag
    expect(has(/^leg 1 S 1000000 1000001 /)).toBe(true); // short, target above mark: lag
    expect(has(/^leg 1 L 1000000 1000001 /)).toBe(true); // long, target above: no lag
    // floor binds: Ok result equals the floor and exceeds the raw requirement
    expect(
      rows.some((r) => r.op === "mr" && r.want === r.args[2] && r.args[0] !== "0" && cdiv(BigInt(r.args[0]) * BigInt(r.args[1]), MAX_MARGIN_BPS) < BigInt(r.args[2])),
    ).toBe(true);
  });

  it(`SDK == engine on every Ok row (${HEAVY ? "full 20 000" : `${DEFAULT_ROWS}-row default`})`, () => {
    const bad: string[] = [];
    let n = 0;
    for (const r of rows) {
      if (r.want.startsWith("ERR")) continue;
      n++;
      const got = ts(r);
      if (got !== BigInt(r.want)) bad.push(`${r.line} => ts ${got}`);
    }
    expect(n).toBeGreaterThan(HEAVY ? 17_000 : 300);
    expect(bad).toEqual([]);
  });

  it("engine Err rows are exactly the out-of-domain inputs the Rust rejects (no other divergence)", () => {
    const bad: string[] = [];
    for (const r of rows) {
      const want = r.want.startsWith("ERR") ? r.want : null;
      const got = engineErr(r);
      if (got !== want) bad.push(`${r.line} => rule ${got}`);
    }
    expect(bad).toEqual([]);
  });
});
