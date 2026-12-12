// Seeded case generator for primitives.rs. Usage: node gen-cases.mjs [rowsPerOp=5000] [seed]
// Prints `# edges=<N> seed=<S>` then N curated edge rows (all four ops), then seeded random rows
// until every op has rowsPerOp rows. Inputs only; the Rust harness appends the engine result.
const PER_OP = Number(process.argv[2] ?? 5000);
let s = BigInt(process.argv[3] ?? "0x5eed0783");
const M64 = (1n << 64n) - 1n;
function next() {
  // splitmix64
  s = (s + 0x9e3779b97f4a7c15n) & M64;
  let z = s;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
}
const below = (n) => (n <= 0n ? 0n : next() % n); // [0, n)
const pick = (a) => a[Number(below(BigInt(a.length)))];
const chance = (p) => Number(next() % 10_000n) < p * 10_000;
/** log-uniform in [0, max]: random bit width, then random value of that width. */
function logU(max) {
  const bits = max.toString(2).length;
  const w = BigInt(Number(below(BigInt(bits + 1))));
  if (w === 0n) return 0n;
  let v = 0n;
  for (let i = 0n; i < w; i += 64n) v = (v << 64n) | next();
  v &= (1n << w) - 1n;
  return v > max ? max : v;
}

const POS_SCALE = 1_000_000n;
const MAXP = 1_000_000_000_000n;
const MAXQ = 100_000_000_000_000n;
const U64 = M64;
const U128 = (1n << 128n) - 1n;

const edges = [];
// rn: abs_q x price
for (const q of [0n, 1n, 2n, POS_SCALE - 1n, POS_SCALE, POS_SCALE + 1n, MAXQ, MAXQ + 1n, U64, U128])
  for (const p of [0n, 1n, POS_SCALE - 1n, POS_SCALE, POS_SCALE + 1n, MAXP, MAXP + 1n, U64]) edges.push(`rn ${q} ${p}`);
// mr: notional x bps x floor
for (const n of [0n, 1n, 9_999n, 10_000n, 10_001n, U64, U128 / 10_000n, U128])
  for (const b of [0n, 1n, 9_999n, 10_000n, 10_001n, U64])
    for (const f of [0n, 7n]) edges.push(`mr ${n} ${b} ${f}`);
for (const [n, b, f] of [[1n, 0n, U128], [U128, 10_000n, U128], [U128, 0n, 1n], [10_000n, U64, 0n], [3n, 3_333n, 1n], [3n, 3_334n, 2n]])
  edges.push(`mr ${n} ${b} ${f}`);
// lag: side x (eff, raw)
for (const side of ["L", "S"])
  for (const [e, r] of [[0n, 0n], [0n, 1n], [1n, 0n], [5n, 5n], [MAXP, 0n], [0n, MAXP], [U64, 0n], [0n, U64], [U64, U64], [MAXP, MAXP + 1n], [MAXP + 1n, MAXP]])
    edges.push(`lag ${side} ${e} ${r}`);
// leg: abs_q x side x (eff, raw) x mm bps x floor
for (const q of [0n, 1n, MAXQ, MAXQ + 1n])
  for (const side of ["L", "S"])
    for (const [e, r] of [[POS_SCALE, POS_SCALE], [POS_SCALE, POS_SCALE - 1n], [POS_SCALE, POS_SCALE + 1n], [MAXP, 1n], [1n, MAXP]])
      for (const b of [0n, 10_000n, 10_001n])
        for (const f of [0n, 1_000_000_000n]) edges.push(`leg ${q} ${side} ${e} ${r} ${b} ${f}`);
for (const side of ["L", "S"])
  for (const [q, e, r, b, f] of [
    [MAXQ, MAXP, MAXP + 1n, 10_000n, U128], // short: lag 1 at the price cap
    [MAXQ, MAXP + 1n, MAXP, 10_000n, 0n], // eff above cap
    [1n, 0n, MAXP, 500n, 1_000_000_000n], // zero risk notional: floor not applied, lag only
    [1n, 0n, MAXP + 1n, 500n, 0n], // short lag above cap
    [POS_SCALE, POS_SCALE, 0n, 10_000n, 0n],
    [1n, U64, 0n, 0n, 0n],
  ])
    edges.push(`leg ${q} ${side} ${e} ${r} ${b} ${f}`);

const count = { rn: 0, mr: 0, lag: 0, leg: 0 };
for (const e of edges) count[e.split(" ")[0]]++;

// Random generators: ~85% engine domain, rest wide u64/u128.
const qIn = () => (chance(0.85) ? logU(MAXQ) : pick([logU(U64), logU(U128), MAXQ + 1n + logU(MAXQ)]));
const qMr = () => (chance(0.85) ? logU(MAXQ * MAXP / POS_SCALE) : logU(U128));
const pIn = () => (chance(0.85) ? logU(MAXP) : pick([logU(U64), MAXP + 1n + logU(MAXP)]));
const bpsIn = () => (chance(0.9) ? pick([below(10_001n), below(10_001n), 0n, 10_000n, 1n]) : pick([10_001n + below(1000n), logU(U64)]));
function rawFor(e) {
  const r = Number(below(6n));
  if (r === 0) return e; // no lag
  if (r === 1 && e > 0n) return e - 1n - below(e > 1n ? (e > 1000n ? 1000n : e - 1n) : 1n); // just below
  if (r === 2) {
    const a = e + 1n + below(1000n); // just above
    return a > U64 ? U64 : a;
  }
  if (r === 3) return logU(MAXP); // anywhere in domain
  if (r === 4) return chance(0.5) ? 0n : MAXP;
  return logU(U64);
}
function floorFor(scale) {
  const r = Number(below(5n));
  if (r === 0 || r === 1) return 0n;
  if (r === 2) return logU(1_000_000_000n);
  if (r === 3) {
    const f = scale + below(3n) - 1n; // around the raw requirement (raw-1, raw, raw+1)
    return f < 0n ? 0n : f;
  }
  return logU(U128);
}
const gen = {
  rn: () => `rn ${qIn()} ${pIn()}`,
  mr: () => {
    const n = qMr();
    const b = bpsIn();
    const raw = n === 0n ? 0n : (n * b + 9_999n) / 10_000n;
    return `mr ${n} ${b} ${floorFor(raw)}`;
  },
  lag: () => {
    const e = pIn();
    return `lag ${pick(["L", "S"])} ${e} ${rawFor(e)}`;
  },
  leg: () => {
    const q = qIn();
    const e = pIn();
    const b = bpsIn();
    const rn = q === 0n ? 0n : (q * e + POS_SCALE - 1n) / POS_SCALE;
    return `leg ${q} ${pick(["L", "S"])} ${e} ${rawFor(e)} ${b} ${floorFor((rn * b + 9_999n) / 10_000n)}`;
  },
};
const rand = [];
for (const op of Object.keys(gen)) for (let i = count[op]; i < PER_OP; i++) rand.push(gen[op]());
// Interleave ops so any prefix of the random block covers all four.
const perOp = Object.keys(gen).map((op) => rand.filter((l) => l.startsWith(op + " ")));
const mixed = [];
for (let i = 0; perOp.some((a) => i < a.length); i++) for (const a of perOp) if (i < a.length) mixed.push(a[i]);
process.stdout.write([`# edges=${edges.length} seed=${process.argv[3] ?? "0x5eed0783"} perOp=${PER_OP}`, ...edges, ...mixed].join("\n") + "\n");
