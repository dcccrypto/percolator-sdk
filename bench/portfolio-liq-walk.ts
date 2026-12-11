/**
 * Perf report harness for computePortfolioLiqPrice (#783 surely-safe bisect + EDGE_SCAN walk).
 *
 *   npx tsx bench/portfolio-liq-walk.ts [--n 120] [--seed 7] [--reps 3] [--json out.json]
 *   npx tsx bench/portfolio-liq-walk.ts --prof            # writes /tmp/pliq-prof (see below)
 *
 * Timing uses the real src module. Call counts come from a line-for-line copy
 * of src/math/portfolio-liq.ts with counters spliced in (written to a temp dir,
 * nothing in src changes). `--prof` writes a type-stripped copy plus a driver
 * so `node --cpu-prof` reports real source line numbers:
 *   node --experimental-strip-types --cpu-prof --cpu-prof-dir /tmp/pliq-prof/out /tmp/pliq-prof/drive.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { computePortfolioLiqPrice, portfolioHealthAtPrice, type PortfolioLiqInputs, type PortfolioLiqLeg } from "../src/math/portfolio-liq.js";

const args = process.argv.slice(2);
const opt = (k: string, d: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const N = Number(opt("--n", "120"));
const SEED = Number(opt("--seed", "7"));
const REPS = Number(opt("--reps", "3"));
const JSON_OUT = opt("--json", "");
const PROF = args.includes("--prof");
const BOOKS_OUT = opt("--books", ""); // dump every generated book (bigints as "123n") for parity checks

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src", "math");

// ---- seeded generator -------------------------------------------------------
function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const E6 = 1_000_000n;
type Kind = "normal" | "dust" | "nearflat" | "hedged" | "dust2x";
// dust2x: dust long with fully unbacked positive PnL -> crossings on both sides, both near-flat (two capped walks).
const KINDS: Kind[] = ["normal", "dust", "nearflat", "hedged", "dust2x"];

function makeBook(rnd: () => number, legCount: number, kind: Kind): PortfolioLiqInputs {
  const ri = (lo: number, hi: number) => BigInt(Math.floor(lo + rnd() * (hi - lo + 1)));
  const price = () => ri(1, 2000) * E6 / 10n + ri(0, 99_999); // $0.1..$200, e6
  const legs: PortfolioLiqLeg[] = [];
  const solvedMark = price();
  const sizeQ = () => ri(100_000, 100_000_000); // 0.1..100 units
  let notional = 0n;
  const push = (l: PortfolioLiqLeg, mark: bigint) => {
    legs.push(l);
    const a = l.positionSize < 0n ? -l.positionSize : l.positionSize;
    notional += (a * mark) / E6;
  };
  const sign = () => (rnd() < 0.5 ? 1n : -1n);
  const entryNear = (m: bigint) => (m * ri(900, 1100)) / 1000n || 1n;
  let creditRate: PortfolioLiqInputs["creditRate"];
  let netOpposingLegs: boolean | undefined;
  let solvedLegs = 1;
  if (kind === "normal") {
    push({ assetIndex: 0, positionSize: sign() * sizeQ(), entryPrice: entryNear(solvedMark) }, solvedMark);
  } else if (kind === "dust2x") {
    push({ assetIndex: 0, positionSize: ri(1, 50), entryPrice: entryNear(solvedMark) }, solvedMark);
    creditRate = { num: 0n, den: 1n };
  } else if (kind === "dust") {
    push({ assetIndex: 0, positionSize: sign() * ri(1, 50), entryPrice: entryNear(solvedMark) }, solvedMark);
  } else if (kind === "nearflat") {
    const q = sizeQ();
    if (legCount >= 2) {
      push({ assetIndex: 0, positionSize: q, entryPrice: entryNear(solvedMark) }, solvedMark);
      push({ assetIndex: 0, positionSize: -(q - ri(1, 50)), entryPrice: entryNear(solvedMark) }, solvedMark);
      solvedLegs = 2;
    } else {
      push({ assetIndex: 0, positionSize: sign() * ri(1, 50), entryPrice: entryNear(solvedMark) }, solvedMark);
    }
  } else {
    // hedged: long with unbacked positive PnL (credit-rate haircut) -> concave
    // score with a down- and an up-crossing; with 2+ legs add a gross-margined short.
    const q = sizeQ();
    push({ assetIndex: 0, positionSize: q, entryPrice: entryNear(solvedMark) }, solvedMark);
    if (legCount >= 2) {
      push({ assetIndex: 0, positionSize: -(q * ri(20, 80)) / 100n, entryPrice: entryNear(solvedMark) }, solvedMark);
      netOpposingLegs = rnd() < 0.5 ? false : undefined;
      solvedLegs = 2;
    }
    creditRate = { num: ri(0, 1), den: 2n };
  }
  for (let i = solvedLegs; i < legCount; i++) {
    const m = price();
    push({ assetIndex: i, positionSize: sign() * sizeQ(), entryPrice: kind === "dust2x" ? m : entryNear(m), markPrice: m }, m);
  }
  const lev = ri(2, 15);
  const book: PortfolioLiqInputs = {
    capital: notional / lev + ri(1, 1000) * E6,
    maintenanceMarginBps: 500n,
    legs,
    solveAssetIndex: 0,
    creditRate,
    netOpposingLegs,
  };
  if (kind === "dust" || kind === "nearflat" || kind === "dust2x") {
    // Tiny solved slope: put the crossing inside [1, maxPrice] (30-90% of the
    // mark for a net long, 1.1-3x for a net short) so the edge walk runs.
    const net = legs.filter((l) => l.assetIndex === 0).reduce((s, l) => s + l.positionSize, 0n);
    const target = net > 0n ? (solvedMark * ri(30, 90)) / 100n : (solvedMark * ri(110, 300)) / 100n;
    const h = portfolioHealthAtPrice({ ...book, capital: 0n }, target);
    const c = h.maintenance - h.equity + ri(0, 3);
    book.capital = c > 0n ? c : 0n;
  }
  return book;
}

function genBooks(): { legCount: number; kind: Kind; input: PortfolioLiqInputs }[] {
  const rnd = mulberry32(SEED);
  const out: { legCount: number; kind: Kind; input: PortfolioLiqInputs }[] = [];
  for (const legCount of [1, 2, 4, 8]) {
    for (let i = 0; i < N; i++) {
      const kind = KINDS[i % KINDS.length];
      out.push({ legCount, kind, input: makeBook(rnd, legCount, kind) });
    }
  }
  return out;
}

// ---- instrumented copy ------------------------------------------------------
function splice(src: string, needle: string, insert: string, after = true): string {
  const i = src.indexOf(needle);
  if (i < 0) throw new Error(`instrument: needle not found: ${needle}`);
  const at = after ? i + needle.length : i;
  return src.slice(0, at) + insert + src.slice(at);
}
function writeCopy(dir: string, counters: boolean, tsImport: boolean): string {
  mkdirSync(dir, { recursive: true });
  let s = readFileSync(join(srcDir, "portfolio-liq.ts"), "utf8");
  // Keep every line number: counters go on existing lines.
  const trading = tsImport ? "./trading.ts" : pathToFileURL(join(srcDir, "trading.ts")).href;
  s = s.replace(`from "./trading.js"`, `from "${trading}"`);
  if (counters) {
    const C = "(globalThis as any).__PLIQ";
    s = splice(s, "export function portfolioHealthAtPrice(input: PortfolioLiqInputs, trialPrice: bigint): PortfolioHealthAtPrice {", ` ${C}.health++;`);
    s = splice(s, "function score(input: PortfolioLiqInputs, P: bigint): bigint {", ` ${C}.score++;`);
    s = splice(s, "    if (portfolioHealthAtPrice(input, edge + dir).liquidatable) return edge;", `${C}.walk++; `, false);
    s = s.replace("  for (let i = 0n; i < EDGE_SCAN; i++) {", `  ${C}.walkCalls++; for (let i = 0n; i < EDGE_SCAN; i++) {`);
    s = s.replace("    edge += dir;\n  }\n  return edge;", `    edge += dir;\n  }\n  ${C}.capHit++; return edge;`);
  }
  if (tsImport) {
    writeFileSync(join(dir, "trading.ts"), readFileSync(join(srcDir, "trading.ts"), "utf8"));
  }
  const f = join(dir, "portfolio-liq.ts");
  writeFileSync(f, s);
  return f;
}

const ser = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
const deser = (s: string) => JSON.parse(s, (_k, v) => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));

function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

async function main() {
  const books = genBooks();
  const C = { health: 0, score: 0, walk: 0, walkCalls: 0, capHit: 0 };
  (globalThis as any).__PLIQ = C;
  const instDir = join(tmpdir(), `pliq-inst-${process.pid}`);
  const inst = await import(pathToFileURL(writeCopy(instDir, true, false)).href);

  type Row = { legCount: number; kind: Kind; ms: number; health: number; score: number; walk: number; capHit: number; down: boolean; up: boolean };
  const rows: Row[] = [];
  for (const b of books) {
    C.health = C.score = C.walk = C.walkCalls = C.capHit = 0;
    const r1 = inst.computePortfolioLiqPrice(b.input);
    const counts = { health: C.health, score: C.score, walk: C.walk, capHit: C.capHit };
    const r0 = computePortfolioLiqPrice(b.input); // warm + parity
    if (ser(r0) !== ser(r1)) throw new Error(`instrumented copy diverged on ${ser(b.input)}`);
    let best = Infinity;
    for (let k = 0; k < REPS; k++) {
      const t = performance.now();
      computePortfolioLiqPrice(b.input);
      best = Math.min(best, performance.now() - t);
    }
    rows.push({ legCount: b.legCount, kind: b.kind, ms: best, ...counts, down: r0.liqPriceDown !== 0n, up: r0.liqPriceUp !== 0n });
  }

  const fmt = (x: number) => x.toFixed(3);
  console.log(`seed=${SEED} n/legCount=${N} reps=${REPS} (per-call ms = min of reps) node=${process.version}`);
  console.log("legs | kind     | books | p50 ms | p95 ms | max ms | health p50/p95/max  | score() p50/max | walk max | cap-hit books | both crossings | >16ms");
  for (const legCount of [1, 2, 4, 8]) {
    for (const kind of [...KINDS, "ALL"] as const) {
      const rs = rows.filter((r) => r.legCount === legCount && (kind === "ALL" || r.kind === kind));
      const ms = rs.map((r) => r.ms);
      const h = rs.map((r) => r.health);
      const sc = rs.map((r) => r.score);
      console.log(
        `${String(legCount).padStart(4)} | ${kind.padEnd(8)} | ${String(rs.length).padStart(5)} | ${fmt(pct(ms, 50)).padStart(6)} | ${fmt(pct(ms, 95)).padStart(6)} | ${fmt(Math.max(...ms)).padStart(6)} | ` +
          `${pct(h, 50)}/${pct(h, 95)}/${Math.max(...h)}`.padEnd(19) +
          ` | ${pct(sc, 50)}/${Math.max(...sc)}`.padEnd(17) +
          ` | ${Math.max(...rs.map((r) => r.walk))} | ${rs.filter((r) => r.capHit > 0).length} | ${rs.filter((r) => r.down && r.up).length} | ${rs.filter((r) => r.ms > 16).length}`,
      );
    }
  }
  const worst = rows.reduce((a, r) => (r.ms > a.ms ? r : a));
  const wi = rows.indexOf(worst);
  console.log(`worst: legs=${worst.legCount} kind=${worst.kind} ${fmt(worst.ms)} ms health=${worst.health} score=${worst.score} walk=${worst.walk}`);
  const perHealthUs = rows.map((r) => (r.ms * 1000) / r.health);
  console.log(`per health-eval us: p50 ${pct(perHealthUs, 50).toFixed(2)} max ${Math.max(...perHealthUs).toFixed(2)}`);
  if (BOOKS_OUT) writeFileSync(BOOKS_OUT, ser(books));
  if (JSON_OUT) writeFileSync(JSON_OUT, ser({ seed: SEED, n: N, reps: REPS, rows, worstInput: books[wi].input }));

  if (PROF) {
    const dir = "/tmp/pliq-prof";
    writeCopy(dir, false, true);
    writeFileSync(join(dir, "worst.json"), ser(books[wi].input));
    writeFileSync(
      join(dir, "drive.mjs"),
      `import { readFileSync } from "node:fs";\n` +
        `import { computePortfolioLiqPrice } from "./portfolio-liq.ts";\n` +
        `const deser = ${deser.toString()};\n` +
        `const input = deser(readFileSync(new URL("./worst.json", import.meta.url), "utf8"));\n` +
        `const n = Number(process.argv[2] ?? 60); const t = performance.now();\n` +
        `for (let i = 0; i < n; i++) computePortfolioLiqPrice(input);\n` +
        `console.log("worst x" + n + ": " + ((performance.now() - t) / n).toFixed(3) + " ms/call");\n`,
    );
    console.log(`prof: node --experimental-strip-types --cpu-prof --cpu-prof-dir ${dir}/out ${dir}/drive.mjs 60`);
  }
}

main();
