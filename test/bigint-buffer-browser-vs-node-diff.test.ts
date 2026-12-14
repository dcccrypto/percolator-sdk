/**
 * Seeded differential for vendor/bigint-buffer: dist/browser.js (what bundles get through the package.json
 * "browser" map) vs dist/node.js vs a plain-BigInt reference. browser.js is run two ways:
 *   - "browser.js/node-Buffer": on Node's Buffer (SSR, tests);
 *   - "browser.js/polyfill": in a vm context whose global Buffer is buffer@6.0.3 (the polyfill web3.js depends on
 *     and what browser bundles provide as Buffer). Its hexWrite parses each pair with parseInt(pair, 16) and only
 *     stops on NaN, so "-1" -> -1 -> 0xff and "0-" -> 0, where Node's Buffer stops at the first bad pair.
 *
 * Reference: toBufferLE/BE(n, w) = low 8w bits of n (BigInt.asUintN), w bytes; strict callers want a RangeError
 * outside 0 <= n < 2^(8w). toBigIntLE/BE = the unsigned value of the bytes.
 *
 * Mismatch classes (each pinned below with exact predicted bytes; h = |n| in hex, s = "-" + h):
 *   A  oversize n >= 2^(8w), w >= 1, all three: slice keeps the HIGH 2w hex digits -> n >> 4*(len(h) - 2w),
 *      correct length, silent. e.g. w=1, 0x123 -> [0x12] (ref [0x23]); w=8, 2^64 -> bytes of 2^60.
 *   B-node  negative, w >= 1, Node Buffer (node.js and browser.js/node-Buffer): Buffer.from stops at '-', so the
 *      result is floor(max(0, 2w - len(s)) / 2) zero bytes, always SHORTER than w. e.g. w=8, -1 -> 7 zero bytes.
 *   B1-polyfill  negative, len(s) <= 2w and 2w - len(s) odd (len(h) even): the '-' pairs as "0-" -> 0, so the
 *      result is |n|, full width: sign silently dropped. e.g. w=4, -0xff -> BE 000000ff (ref ffffff01).
 *   B2-polyfill  negative otherwise: '-' pairs with h[0] -> (-h[0]) & 0xff, then the rest of h (truncated to
 *      width), full width, garbage. e.g. w=8, -1 -> LE ff00000000000000 (ref ff x 8); w=4, -0x123 -> BE 0000ff23.
 *   C  toBigIntBE(plain Uint8Array), all three: Uint8Array#toString ignores 'hex' ("1,2"), so >= 2 bytes throw
 *      SyntaxError and [10] decodes as 16. toBigIntLE copies into a Buffer first and is exact. buffer-layout-utils
 *      always passes a Buffer, so C is not reachable through it.
 *   node.js vs browser.js/node-Buffer: 0 byte differences on every input (same pure-JS branch; native addon removed).
 *   polyfill vs node: identical for every n >= 0; differ only on negatives (B-node vs B1/B2).
 *   w = 0: every n gives an empty buffer, equal to the reference.
 * Consequence through buffer-layout-utils u64/u128 (dev-only via @solana/spl-token): A is silent everywhere; B is
 * rejected by Blob.encode's span check on Node (short buffer) but passes it in a browser (full width).
 *
 * Reachability from the SDK: none. No src/ file imports bigint-buffer or buffer-layout-utils (also pinned in
 * test/vendor-bigint-buffer.test.ts). src/abi/encode.ts encU64/encI64/encU128/encI128 write with DataView after
 * range checks (pinned at the end of this file).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { encU64, encI64, encU128, encI128 } from "../src/abi/encode.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(join(ROOT, "package.json"));

type BB = {
  toBigIntLE(b: Uint8Array): bigint;
  toBigIntBE(b: Uint8Array): bigint;
  toBufferLE(n: bigint, w: number): Uint8Array;
  toBufferBE(n: bigint, w: number): Uint8Array;
};
const BROWSER_JS = join(ROOT, "vendor/bigint-buffer/dist/browser.js");
const node: BB = req(join(ROOT, "vendor/bigint-buffer/dist/node.js"));
const browser: BB = req(BROWSER_JS);

// buffer@6.0.3 as web3.js resolves it ("buffer/" skips the Node builtin of the same name).
const reqWeb3 = createRequire(req.resolve("@solana/web3.js"));
const PolyBuffer = (reqWeb3("buffer/") as { Buffer: typeof Buffer }).Buffer;
function loadPolyfilled(): BB {
  const ctx = { exports: {} as BB, Buffer: PolyBuffer, BigInt };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(BROWSER_JS, "utf8"), ctx, { filename: BROWSER_JS });
  return ctx.exports;
}
const poly = loadPolyfilled();

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);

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

// ---- predicted vendor bytes per class (closed forms, not a copy of the vendor code) ------------------------
type Cls = "match" | "A" | "B-node" | "B1-polyfill" | "B2-polyfill" | "unexplained";
type Env = "node" | "polyfill";
function predictBE(n: bigint, w: number, env: Env): { cls: Cls; bytes: Buffer } {
  if (w === 0 || inRange(n, w)) return { cls: "match", bytes: refBE(n, w) };
  if (n > 0n) {
    const len = n.toString(16).length;
    return { cls: "A", bytes: refBE(n >> BigInt(4 * (len - 2 * w)), w) };
  }
  const h = (-n).toString(16);
  const sLen = h.length + 1;
  const lead = 2 * w - sLen; // index of '-' after padStart (negative: sliced off the front)
  if (env === "node") return { cls: "B-node", bytes: Buffer.alloc(Math.floor(Math.max(0, lead) / 2)) };
  if (lead >= 0 && lead % 2 === 1) return { cls: "B1-polyfill", bytes: refBE(-n, w) };
  const zeros = Math.max(0, lead) / 2;
  const rest = h.slice(1, 1 + (2 * w - 2 * zeros - 2));
  const bytes = Buffer.concat([Buffer.alloc(zeros), Buffer.from([-parseInt(h[0], 16) & 0xff]), Buffer.from(rest, "hex")]);
  return { cls: "B2-polyfill", bytes };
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
    -0xffn, // even |n| hex length
    -0x123n, // odd |n| hex length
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
const IMPLS: { name: string; impl: BB; env: Env }[] = [
  { name: "node.js", impl: node, env: "node" },
  { name: "browser.js/node-Buffer", impl: browser, env: "node" },
  { name: "browser.js/polyfill", impl: poly, env: "polyfill" },
];

type Row = { name: string; fn: Fn; w: number; n: bigint; cls: Cls; got: Uint8Array; ref: Buffer };
const rows: Row[] = [];
for (const { name, impl, env } of IMPLS) {
  for (const fn of FNS) {
    for (const w of WIDTHS) {
      for (const n of inputsFor(w)) {
        const p = predictBE(n, w, env);
        const predicted = fn === "toBufferLE" ? Buffer.from(p.bytes).reverse() : p.bytes;
        const got = impl[fn](n, w);
        const ref = fn === "toBufferLE" ? refLE(n, w) : refBE(n, w);
        rows.push({ name, fn, w, n, cls: same(got, predicted) ? p.cls : "unexplained", got, ref });
      }
    }
  }
}
const rowsOf = (name: string) => rows.filter((r) => r.name === name);

describe("bigint-buffer browser.js vs node.js vs BigInt reference (seeded)", () => {
  it("the polyfill run really uses buffer@6.0.3, not Node's Buffer", () => {
    expect(PolyBuffer).not.toBe(Buffer);
    expect(poly.toBufferLE(1n, 1)).toBeInstanceOf(PolyBuffer);
    expect(reqWeb3("buffer/package.json").version).toBe("6.0.3");
  });

  it("node.js and browser.js on Node's Buffer are byte-identical on every seeded input", () => {
    const a = rowsOf("node.js");
    const b = rowsOf("browser.js/node-Buffer");
    expect(a.length).toBeGreaterThan(2 * WIDTHS.length * 3 * RANDOM_PER_KIND);
    expect(a.filter((r, i) => !same(r.got, b[i].got)).map((r) => `${r.fn} w=${r.w} n=${r.n}`)).toEqual([]);
  });

  it("the polyfill run equals node.js for every n >= 0 and differs only on negatives at w >= 1", () => {
    const a = rowsOf("node.js");
    const p = rowsOf("browser.js/polyfill");
    const diff = a.filter((r, i) => !same(r.got, p[i].got));
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.filter((r) => r.n >= 0n || r.w === 0).map((r) => `${r.fn} w=${r.w} n=${r.n}`)).toEqual([]);
  });

  it("every result is explained by exactly one class (no unexplained bytes)", () => {
    const bad = rows.filter((r) => r.cls === "unexplained");
    expect(bad.map((r) => `${r.name} ${r.fn} w=${r.w} n=${r.n} got=${hex(r.got)}`)).toEqual([]);
  });

  it("class 'match' always equals the reference and only occurs for w = 0 or 0 <= n < 2^(8w)", () => {
    for (const r of rows.filter((x) => x.cls === "match")) {
      expect(same(r.got, r.ref), `${r.name} ${r.fn} w=${r.w} n=${r.n}`).toBe(true);
      expect(r.w === 0 || inRange(r.n, r.w)).toBe(true);
    }
  });

  it("every non-match class is seen on the seeded inputs, per implementation", () => {
    const seen = (name: string) => [...new Set(rowsOf(name).map((r) => r.cls))].sort();
    expect(seen("node.js")).toEqual(["A", "B-node", "match"]);
    expect(seen("browser.js/node-Buffer")).toEqual(["A", "B-node", "match"]);
    expect(seen("browser.js/polyfill")).toEqual(["A", "B1-polyfill", "B2-polyfill", "match"]);
  });

  it("class A examples: oversize keeps the high hex digits (silent wrong value, correct length), all three", () => {
    for (const { impl } of IMPLS) {
      expect([...impl.toBufferBE(0x123n, 1)]).toEqual([0x12]); // ref [0x23]
      expect([...impl.toBufferLE(0x123n, 1)]).toEqual([0x12]);
      expect(same(impl.toBufferLE(1n << 64n, 8), refLE(1n << 60n, 8))).toBe(true); // ref: 8 zero bytes
      expect(same(impl.toBufferLE(1n << 68n, 8), refLE(1n << 60n, 8))).toBe(true);
      expect(impl.toBufferLE((1n << 128n) + 0xabn, 16).length).toBe(16);
      // ref 0xab; the low hex digit "b" is dropped
      expect(impl.toBigIntLE(impl.toBufferLE((1n << 128n) + 0xabn, 16))).toBe((1n << 124n) + 0xan);
    }
  });

  it("class B-node examples: negative gives a short all-zero buffer on Node's Buffer", () => {
    for (const impl of [node, browser]) {
      expect([...impl.toBufferLE(-1n, 8)]).toEqual([0, 0, 0, 0, 0, 0, 0]);
      expect(impl.toBufferBE(-1n, 1).length).toBe(0);
      expect(impl.toBufferLE(-(1n << 63n), 8).length).toBe(0); // "-8000000000000000" is 17 chars > 16
      expect([...impl.toBufferBE(-0xffn, 4)]).toEqual([0, 0]); // "00000-ff": the "0-" pair stops it at 2 bytes
    }
    for (const r of rows.filter((x) => x.cls === "B-node")) {
      expect(r.got.length).toBeLessThan(r.w);
      expect(r.got.every((x) => x === 0)).toBe(true);
    }
  });

  it("class B1/B2-polyfill examples: negative gives a FULL-width buffer in a browser (sign dropped or garbage)", () => {
    expect(hex(poly.toBufferBE(-0xffn, 4))).toBe("000000ff"); // B1: = +255, ref ffffff01
    expect(hex(poly.toBufferBE(-0x1234n, 4))).toBe("00001234"); // B1: = +0x1234
    expect(hex(poly.toBufferLE(-1n, 8))).toBe("ff00000000000000"); // B2: "...-1" -> 0xff, ref ff*8
    expect(hex(poly.toBufferBE(-1n, 1))).toBe("ff"); // B2, here equal to the reference by coincidence
    expect(hex(poly.toBufferBE(-0x123n, 4))).toBe("0000ff23"); // B2: "0000-123" -> 00 00 (-1) 23, ref fffffedd
    expect(hex(poly.toBufferBE(-(1n << 63n), 8))).toBe("f800000000000000"); // B2: ref 8000000000000000
    for (const r of rows.filter((x) => x.cls === "B1-polyfill" || x.cls === "B2-polyfill")) {
      expect(r.got.length).toBe(r.w);
    }
    expect(rows.filter((x) => x.cls === "B1-polyfill").every((r) => !same(r.got, r.ref))).toBe(true);
  });

  it("round trips toBigIntLE/BE(toBufferLE/BE(n, w)) == n for every in-range input, all three", () => {
    for (const { impl } of IMPLS) {
      for (const w of WIDTHS) {
        for (const n of inputsFor(w).filter((x) => inRange(x, w))) {
          expect(impl.toBigIntLE(impl.toBufferLE(n, w))).toBe(n);
          expect(impl.toBigIntBE(impl.toBufferBE(n, w))).toBe(n);
        }
      }
    }
  });

  it("toBigIntLE/BE on seeded random buffers equal the reference, all three", () => {
    const r = rng(SEED ^ 0xdecaden);
    for (const w of [...WIDTHS, 3, 5, 33]) {
      for (let i = 0; i < RANDOM_PER_KIND; i++) {
        const bytes = new Uint8Array(w);
        for (let j = 0; j < w; j++) bytes[j] = r.int(256);
        if (i === 0) bytes.fill(0);
        if (i === 1) bytes.fill(0xff);
        for (const [impl, B] of [[node, Buffer], [browser, Buffer], [poly, PolyBuffer]] as const) {
          const buf = B.from(bytes);
          expect(impl.toBigIntLE(buf)).toBe(refToBigLE(bytes));
          expect(impl.toBigIntBE(buf)).toBe(refToBigBE(bytes));
        }
      }
    }
  });

  it("class C: toBigIntBE on a plain Uint8Array (not Buffer) is wrong or throws; toBigIntLE is exact", () => {
    for (const { impl } of IMPLS) {
      expect(impl.toBigIntBE(new Uint8Array([10]))).toBe(16n); // ref 10
      expect(impl.toBigIntBE(new Uint8Array([5]))).toBe(5n);
      expect(impl.toBigIntBE(new Uint8Array([]))).toBe(0n);
      expect(() => impl.toBigIntBE(new Uint8Array([1, 2]))).toThrow(/Cannot convert 0x1,2 to a BigInt/); // ref 258
      expect(impl.toBigIntLE(new Uint8Array([1, 2]))).toBe(0x0201n);
      expect(impl.toBigIntLE(new Uint8Array([10]))).toBe(10n);
    }
  });
});

describe("@solana/buffer-layout-utils (the only importer, dev-only via spl-token) on classes A and B", () => {
  const reqSpl = createRequire(req.resolve("@solana/spl-token"));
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

  it("B on Node: the short buffer is rejected by Blob.encode's span check", () => {
    expect(() => u64().encode(-1n, Buffer.alloc(8), 0)).toThrow(/Blob.encode requires/);
    expect(() => u128().encode(-5n, Buffer.alloc(16), 0)).toThrow(/Blob.encode requires/);
  });

  it("B in a browser: the polyfill buffer is full width, so the same Blob.encode accepts it and writes garbage", () => {
    const { blob } = createRequire(reqSpl.resolve("@solana/buffer-layout-utils"))("@solana/buffer-layout") as {
      blob: (n: number) => { encode(src: Uint8Array, b: Buffer, o?: number): number };
    };
    const out = Buffer.alloc(8);
    expect(blob(8).encode(poly.toBufferLE(-1n, 8), out, 0)).toBe(8);
    expect(out.toString("hex")).toBe("ff00000000000000"); // ref ff x 8
    const out2 = Buffer.alloc(8);
    blob(8).encode(poly.toBufferLE(-0xffn, 8), out2, 0);
    expect(out2.toString("hex")).toBe("ff00000000000000"); // B1: +255, ref 01ffffffffffffff
    expect(poly.toBufferLE(-5n, 16).length).toBe(16);
  });
});

describe("SDK encoders do not reach bigint-buffer", () => {
  function tsFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((e) => {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) return e === "__tests__" ? [] : tsFiles(p);
      return p.endsWith(".ts") ? [p] : [];
    });
  }

  it("no non-test file under src/ imports bigint-buffer or buffer-layout-utils or calls toBufferLE/BE", () => {
    const hits = tsFiles(join(ROOT, "src")).filter((f) =>
      // Same import pattern as test/vendor-bigint-buffer.test.ts (from/import/import()/require, subpaths), plus calls.
      /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](?:@solana\/spl-token|@solana\/buffer-layout-utils|bigint-buffer)(?:\/[^"']*)?["']|toBufferLE|toBufferBE/.test(
        readFileSync(f, "utf8"),
      ),
    );
    expect(hits).toEqual([]);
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
    // In range they equal the reference bytes (two's complement for signed).
    expect(Buffer.from(encU64((1n << 64n) - 1n)).equals(refLE((1n << 64n) - 1n, 8))).toBe(true);
    expect(Buffer.from(encI64(-1n)).equals(refLE(-1n, 8))).toBe(true);
    expect(Buffer.from(encU128((1n << 128n) - 1n)).equals(refLE((1n << 128n) - 1n, 16))).toBe(true);
    expect(Buffer.from(encI128(-(1n << 127n))).equals(refLE(-(1n << 127n), 16))).toBe(true);
  });
});
