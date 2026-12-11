/**
 * Seeded 3-way differential: vendor/bigint-buffer dist/browser.js (what browser bundles get through the
 * package.json "browser" map) vs dist/node.js (what Node gets) vs a plain-BigInt reference.
 *
 * Reference: toBufferLE/BE(n, w) = the low 8w bits of n (BigInt.asUintN), w bytes; strict callers want a
 * RangeError outside 0 <= n < 2^(8w). toBigIntLE/BE = the unsigned value of the bytes.
 *
 * Mismatch classes found (each pinned below with its exact predicted bytes):
 *   A oversize   n >= 2^(8w), w >= 1: slice keeps the HIGH 2w hex digits, so the result is
 *                n >> 4*(hexLen - 2w), not n mod 2^(8w). Silent. e.g. w=1, n=0x123 -> [0x12] (ref [0x23]);
 *                w=8, n=2^64 (odd hex length 17) -> bytes of 2^60.
 *   B negative   n < 0, w >= 1: '-' lands in the hex string, Buffer.from(hex) stops there, so the buffer is
 *                floor(max(0, 2w - len("-" + |n| hex)) / 2) bytes, all zero: always SHORTER than w.
 *                e.g. w=8, n=-1 -> 7 zero bytes; w=1, n=-1 -> 0 bytes.
 *   C toBigIntBE(Uint8Array) (not a Buffer): Uint8Array#toString ignores 'hex' and gives "1,2", so
 *                BigInt("0x1,2") throws for >= 2 bytes and a 1-byte [10] decodes as 0x10 = 16. toBigIntLE copies
 *                into a Buffer first, so it is exact. (The only importer, buffer-layout-utils, always passes a
 *                Buffer, so C is not reachable through it.)
 *   browser.js vs node.js: 0 byte differences on every input (the vendor node.js has the native addon removed,
 *   so both run the same pure-JS branch).
 *   w = 0: every n (oversize and negative too) gives an empty buffer, equal to the reference.
 *
 * Reachability from the SDK: none. No src/ or shipped encoder imports bigint-buffer or buffer-layout-utils
 * (pinned in test/vendor-bigint-buffer.test.ts "no live SDK path reaches bigint-buffer"). Every SDK u64/u128/i128
 * writer uses DataView.setBigUint64/setBigInt64 after its own range check (pinned at the end of this file).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encU64, encI64, encU128, encI128 } from "../src/abi/encode.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(join(ROOT, "package.json"));

type BB = {
  toBigIntLE(b: Buffer | Uint8Array): bigint;
  toBigIntBE(b: Buffer | Uint8Array): bigint;
  toBufferLE(n: bigint, w: number): Buffer;
  toBufferBE(n: bigint, w: number): Buffer;
};
const node: BB = req(join(ROOT, "vendor/bigint-buffer/dist/node.js"));
const browser: BB = req(join(ROOT, "vendor/bigint-buffer/dist/browser.js"));

const WIDTHS = [0, 1, 2, 4, 8, 16, 32] as const;
const SEED = 0x1211_b16bn;
const RANDOM_PER_KIND = 64;

// xorshift64*: deterministic across runs and platforms.
function rng(seed: bigint) {
  let s = seed & 0xffff_ffff_ffff_ffffn || 1n;
  const next64 = () => {
    s ^= s >> 12n;
    s ^= (s << 25n) & 0xffff_ffff_ffff_ffffn;
    s ^= s >> 27n;
    return (s * 0x2545f4914f6cdd1dn) & 0xffff_ffff_ffff_ffffn;
  };
  const bits = (n: number) => {
    let v = 0n;
    for (let got = 0; got < n; got += 64) v = (v << 64n) | next64();
    return n === 0 ? 0n : v & ((1n << BigInt(n)) - 1n);
  };
  return { bits, int: (k: number) => Number(next64() % BigInt(k)) };
}

// ---- reference --------------------------------------------------------------------------------------------
function refBE(n: bigint, w: number): Buffer {
  let v = BigInt.asUintN(8 * w, n);
  const out = Buffer.alloc(w);
  for (let i = w - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}
const refLE = (n: bigint, w: number) => Buffer.from(refBE(n, w)).reverse();
function refToBigBE(b: Uint8Array): bigint {
  let v = 0n;
  for (const x of b) v = (v << 8n) | BigInt(x);
  return v;
}
const refToBigLE = (b: Uint8Array) => refToBigBE(Uint8Array.from(b).reverse());
const inRange = (n: bigint, w: number) => n >= 0n && n < 1n << BigInt(8 * w);

// ---- predicted vendor bytes per class -----------------------------------------------------------------------
type Cls = "match" | "A-oversize-high-digits" | "B-negative-short-zero" | "unexplained";
function predictBE(n: bigint, w: number): { cls: Cls; bytes: Buffer } {
  if (w === 0 || inRange(n, w)) return { cls: "match", bytes: refBE(n, w) };
  if (n > 0n) {
    const hexLen = n.toString(16).length;
    return { cls: "A-oversize-high-digits", bytes: refBE(n >> BigInt(4 * (hexLen - 2 * w)), w) };
  }
  const s = n.toString(16); // "-..."
  const zeroBytes = Math.floor(Math.max(0, 2 * w - s.length) / 2);
  return { cls: "B-negative-short-zero", bytes: Buffer.alloc(zeroBytes) };
}

function inputsFor(w: number): bigint[] {
  const r = rng(SEED + BigInt(w));
  const bits = 8 * w;
  const max = (1n << BigInt(bits)) - 1n;
  const out: bigint[] = [
    0n,
    1n,
    max,
    max + 1n, // odd hex length (2w+1) for w >= 1
    1n << BigInt(bits + 4), // 2^(8w+4): even hex length 2w+2
    0x123n, // odd hex length 3
    -1n,
    -max,
    -(max + 1n),
    -(1n << BigInt(bits + 4)),
  ];
  if (w >= 1) out.push(1n << BigInt(bits - 4)); // in range, odd hex length 2w-1
  for (let i = 0; i < RANDOM_PER_KIND; i++) {
    out.push(r.bits(bits)); // in range
    out.push(max + 1n + r.bits(bits + 1 + r.int(70))); // oversize, varying hex length (odd and even)
    out.push(-(1n + r.bits(1 + r.int(bits + 70)))); // negative, any magnitude
  }
  return out;
}

type Fn = "toBufferLE" | "toBufferBE";
const FNS: Fn[] = ["toBufferLE", "toBufferBE"];

type Row = { fn: Fn; w: number; n: bigint; cls: Cls; browser: Buffer; node: Buffer; ref: Buffer };
const rows: Row[] = [];
for (const fn of FNS) {
  for (const w of WIDTHS) {
    for (const n of inputsFor(w)) {
      const p = predictBE(n, w);
      const predicted = fn === "toBufferLE" ? Buffer.from(p.bytes).reverse() : p.bytes;
      const b = browser[fn](n, w);
      const nd = node[fn](n, w);
      const ref = fn === "toBufferLE" ? refLE(n, w) : refBE(n, w);
      const cls: Cls = b.equals(predicted) ? p.cls : "unexplained";
      rows.push({ fn, w, n, cls, browser: b, node: nd, ref });
    }
  }
}

describe("bigint-buffer browser.js vs node.js vs BigInt reference (seeded)", () => {
  it("browser.js and node.js return byte-identical buffers on every seeded input", () => {
    const diff = rows.filter((r) => !r.browser.equals(r.node));
    expect(rows.length).toBeGreaterThan(2 * WIDTHS.length * 3 * RANDOM_PER_KIND);
    expect(diff.map((r) => `${r.fn} w=${r.w} n=${r.n}`)).toEqual([]);
  });

  it("every vendor result is explained by exactly one class (no unexplained bytes)", () => {
    const bad = rows.filter((r) => r.cls === "unexplained");
    expect(bad.map((r) => `${r.fn} w=${r.w} n=${r.n} got=${r.browser.toString("hex")}`)).toEqual([]);
  });

  it("class == match exactly when the reference agrees; mismatch only for oversize/negative at w >= 1", () => {
    for (const r of rows) {
      const agrees = r.browser.equals(r.ref);
      expect(agrees, `${r.fn} w=${r.w} n=${r.n}`).toBe(r.cls === "match");
      if (r.cls === "match") expect(r.w === 0 || inRange(r.n, r.w)).toBe(true);
    }
  });

  it("class counts per function and width (pins the mismatch table)", () => {
    const tally: Record<string, Record<string, number>> = {};
    for (const r of rows) {
      const k = `${r.fn} w=${r.w}`;
      tally[k] ??= {};
      tally[k][r.cls] = (tally[k][r.cls] ?? 0) + 1;
    }
    for (const fn of FNS) {
      expect(tally[`${fn} w=0`]).toEqual({ match: inputsFor(0).length });
      for (const w of WIDTHS.filter((x) => x > 0)) {
        const ins = inputsFor(w);
        expect(tally[`${fn} w=${w}`]).toEqual({
          match: ins.filter((n) => inRange(n, w)).length,
          "A-oversize-high-digits": ins.filter((n) => n > 0n && !inRange(n, w)).length,
          "B-negative-short-zero": ins.filter((n) => n < 0n).length,
        });
      }
    }
  });

  it("class A examples: oversize keeps the high hex digits (silent wrong value, correct length)", () => {
    for (const impl of [browser, node]) {
      expect([...impl.toBufferBE(0x123n, 1)]).toEqual([0x12]); // ref [0x23]
      expect([...impl.toBufferLE(0x123n, 1)]).toEqual([0x12]);
      expect(impl.toBufferLE(1n << 64n, 8).equals(refLE(1n << 60n, 8))).toBe(true); // ref: 8 zero bytes
      expect(impl.toBufferLE(1n << 68n, 8).equals(refLE(1n << 60n, 8))).toBe(true);
      expect(impl.toBufferLE((1n << 128n) + 0xabn, 16).length).toBe(16);
      expect(impl.toBigIntLE(impl.toBufferLE((1n << 128n) + 0xabn, 16))).toBe((1n << 124n) + 0xan); // ref 0xab: low digit "b" dropped
    }
  });

  it("class B examples: negative gives a short all-zero buffer, never width bytes", () => {
    for (const impl of [browser, node]) {
      expect([...impl.toBufferLE(-1n, 8)]).toEqual([0, 0, 0, 0, 0, 0, 0]);
      expect(impl.toBufferBE(-1n, 1).length).toBe(0);
      expect(impl.toBufferLE(-(1n << 63n), 8).length).toBe(0); // "-8000000000000000" is 17 chars > 16
      expect([...impl.toBufferBE(-0xffn, 4)]).toEqual([0, 0]); // "00000-ff" -> '0-' pair stops at 2 bytes
    }
    for (const r of rows.filter((x) => x.cls === "B-negative-short-zero")) {
      expect(r.browser.length).toBeLessThan(r.w);
      expect(r.browser.every((x) => x === 0)).toBe(true);
    }
  });

  it("round trips toBigIntLE/BE(toBufferLE/BE(n, w)) == n for every in-range input, both files", () => {
    for (const impl of [browser, node]) {
      for (const w of WIDTHS) {
        for (const n of inputsFor(w).filter((x) => inRange(x, w))) {
          expect(impl.toBigIntLE(impl.toBufferLE(n, w))).toBe(n);
          expect(impl.toBigIntBE(impl.toBufferBE(n, w))).toBe(n);
        }
      }
    }
  });

  it("toBigIntLE/BE on seeded random Buffers equal the reference, browser == node", () => {
    const r = rng(SEED ^ 0xdecaden);
    for (const w of [...WIDTHS, 3, 5, 33]) {
      for (let i = 0; i < RANDOM_PER_KIND; i++) {
        const buf = Buffer.alloc(w);
        for (let j = 0; j < w; j++) buf[j] = r.int(256);
        if (i === 0) buf.fill(0);
        if (i === 1) buf.fill(0xff);
        for (const impl of [browser, node]) {
          expect(impl.toBigIntLE(buf)).toBe(refToBigLE(buf));
          expect(impl.toBigIntBE(buf)).toBe(refToBigBE(buf));
        }
      }
    }
  });

  it("class C: toBigIntBE on a plain Uint8Array (not Buffer) is wrong or throws; toBigIntLE is exact", () => {
    for (const impl of [browser, node]) {
      expect(impl.toBigIntBE(new Uint8Array([10]))).toBe(16n); // ref 10
      expect(impl.toBigIntBE(new Uint8Array([5]))).toBe(5n);
      expect(impl.toBigIntBE(new Uint8Array([]))).toBe(0n);
      expect(() => impl.toBigIntBE(new Uint8Array([1, 2]))).toThrow(SyntaxError); // ref 258
      expect(impl.toBigIntLE(new Uint8Array([1, 2]))).toBe(0x0201n);
      expect(impl.toBigIntLE(new Uint8Array([10]))).toBe(10n);
    }
  });
});

describe("@solana/buffer-layout-utils (the only importer, dev-only via spl-token) on classes A and B", () => {
  const utilsDir = dirname(req.resolve("@solana/spl-token")).replace(/\/lib\/.*$/, "");
  const reqSpl = createRequire(join(utilsDir, "package.json"));
  const { u64, u128 } = reqSpl("@solana/buffer-layout-utils") as {
    u64: (p?: string) => { encode(v: bigint, b: Buffer, o?: number): number };
    u128: (p?: string) => { encode(v: bigint, b: Buffer, o?: number): number };
  };

  it("A is silent: u64.encode(2^64 + 5) writes 2^60; u128.encode(2^128) writes 2^124", () => {
    const b = Buffer.alloc(8);
    u64().encode((1n << 64n) + 5n, b, 0);
    expect(b.equals(refLE(1n << 60n, 8))).toBe(true);
    const c = Buffer.alloc(16);
    u128().encode(1n << 128n, c, 0);
    expect(c.equals(refLE(1n << 124n, 16))).toBe(true);
  });

  it("B fails closed there: the short buffer is rejected by Blob.encode's span check", () => {
    expect(() => u64().encode(-1n, Buffer.alloc(8), 0)).toThrow();
    expect(() => u128().encode(-5n, Buffer.alloc(16), 0)).toThrow();
  });
});

describe("SDK encoders do not reach bigint-buffer and reject the A/B inputs first", () => {
  const writers: Record<string, RegExp> = {
    "src/abi/encode.ts": /setBigUint64|setBigInt64/,
    "src/abi/matcher-v2.ts": /setBigUint64/,
    "src/abi/nft.ts": /setBigUint64/,
    "src/solana/stake.ts": /setBigUint64/,
  };

  it("every u64/u128 writer under src/ uses DataView, not bigint-buffer", () => {
    for (const [f, re] of Object.entries(writers)) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(re.test(src), f).toBe(true);
      expect(/bigint-buffer|buffer-layout-utils|toBufferLE|toBufferBE/.test(src), f).toBe(false);
    }
  });

  it("encU64/encI64/encU128/encI128 throw on the class A and B inputs instead of truncating", () => {
    expect(() => encU64(1n << 64n)).toThrow(/exceeds u64 max/);
    expect(() => encU64(-1n)).toThrow(/non-negative/);
    expect(() => encU128(1n << 128n)).toThrow(/exceeds u128 max/);
    expect(() => encU128(-1n)).toThrow(/non-negative/);
    expect(() => encI64(1n << 63n)).toThrow(/out of range/);
    expect(() => encI64(-(1n << 63n) - 1n)).toThrow(/out of range/);
    expect(() => encI128(1n << 127n)).toThrow(/out of range/);
    expect(() => encI128(-(1n << 127n) - 1n)).toThrow(/out of range/);
    // In range, they agree with the reference bytes (two's complement for signed).
    expect(Buffer.from(encU64((1n << 64n) - 1n)).equals(refLE((1n << 64n) - 1n, 8))).toBe(true);
    expect(Buffer.from(encI64(-1n)).equals(refLE(-1n, 8))).toBe(true);
    expect(Buffer.from(encU128((1n << 128n) - 1n)).equals(refLE((1n << 128n) - 1n, 16))).toBe(true);
    expect(Buffer.from(encI128(-(1n << 127n))).equals(refLE(-(1n << 127n), 16))).toBe(true);
  });
});
