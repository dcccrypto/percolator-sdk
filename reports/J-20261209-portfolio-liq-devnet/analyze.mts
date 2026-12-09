// Offline analysis of out/raw.json (no RPC). For every portfolio: SDK decode, map to PortfolioLiqInputs,
// computePortfolioLiqPrice, then the +/-1 tick flip check with portfolioHealthAtPrice, plus an independent
// grid+bisection scan of the same predicate to find any crossing the search missed.
// Usage: SDK_DIR=<sdk checkout> npx tsx analyze.mts <outDir>
import { readFileSync, writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
const W = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261209-SDK-REPORT-PORTFOLIOLIQDEVNETCALLERS") + "/src";
const lay = await import(`${W}/abi/layout.ts`);
const slab = await import(`${W}/solana/slab.ts`);
const p3 = await import(`${W}/solana/p3-vault-lp.ts`);
const pl = await import(`${W}/math/portfolio-liq.ts`);
const outDir = process.argv[2] ?? "out";
const tag = process.env.MAP === "lag" ? "lag" : "nolag";
const raw = JSON.parse(readFileSync(`${outDir}/raw.json`, "utf8"));

const dvOf = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u128 = (d: Uint8Array, o: number) => { const v = dvOf(d); return v.getBigUint64(o, true) | (v.getBigUint64(o + 8, true) << 64n); };
const i128 = (d: Uint8Array, o: number) => { const x = u128(d, o); return x >= 1n << 127n ? x - (1n << 128n) : x; };
const u64 = (d: Uint8Array, o: number) => dvOf(d).getBigUint64(o, true);
const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const abs = (x: bigint) => (x < 0n ? -x : x);
const ser = (x: any) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

// Fallback for portfolios the SDK decoder refuses: same body offsets, leg prefix offsets identical in every row,
// stride from the row whose length matches.
function fallbackPortfolio(d: Uint8Array) {
  const rows = Object.values(lay.LAYOUT_V22_ROWS) as any[];
  // 10,603 B = variant B before engine #299 (+4 B loss_provenance, disc 19 -> 20): same legsOff/stride 217.
  const row = rows.find((r) => r.portfolio.accountLen === d.length) ?? (d.length === 10603 ? lay.LAYOUT_V22_VARIANT_B : undefined);
  if (!row) throw new Error(`no row with portfolio length ${d.length}`);
  const G = row.portfolio, o = G.leg;
  const legs = [];
  for (let i = 0; i < G.legCount; i++) {
    const b = G.legsOff + i * G.legStride;
    legs.push({ active: d[b + o.active] !== 0, assetIndex: dvOf(d).getUint32(b + o.assetIndex, true), side: d[b + o.side], basisPosQ: i128(d, b + o.basisPosQ), aBasis: u128(d, b + o.aBasis), bandLiqPending: o.bandLiqPending === null ? undefined : d[b + o.bandLiqPending] !== 0 });
  }
  return { rowName: row.name, marketGroupId: new PublicKey(d.subarray(16, 48)), capital: u128(d, 116 + 32), pnl: i128(d, 116 + 48), feeCredits: i128(d, 116 + 192), legs };
}

const MAXP = pl.MAX_ORACLE_PRICE as bigint;
function crossingsByScan(input: any): bigint[] {
  // Independent scan: geometric grid over [1, MAXP] (~4000 points) plus a dense linear band around each mark,
  // then bisect every sign change to the exact boundary tick (the last safe price before an unsafe one, or the first
  // safe price after an unsafe one), reported as the SAFE side of the boundary to match liqPriceDown/liqPriceUp.
  const pts = new Set<bigint>();
  let p = 1;
  while (p < Number(MAXP)) { pts.add(BigInt(Math.floor(p))); p *= 1.007; }
  pts.add(MAXP);
  for (const l of input.legs) { const m = l.markPrice as bigint; for (let k = -2000n; k <= 2000n; k++) { const q = m + (m * k) / 2000n; if (q >= 1n && q <= MAXP) pts.add(q); } }
  const xs = [...pts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const liq = (x: bigint) => pl.portfolioHealthAtPrice(input, x).liquidatable as boolean;
  const out: bigint[] = [];
  let prevX = xs[0], prevL = liq(prevX);
  for (let i = 1; i < xs.length; i++) {
    const x = xs[i], L = liq(x);
    if (L !== prevL) {
      let a = prevX, b = x; // liq(a) = prevL, liq(b) = L
      while (b - a > 1n) { const m = (a + b) / 2n; if (liq(m) === prevL) a = m; else b = m; }
      out.push(prevL ? b : a); // safe side of the boundary
    }
    prevX = x; prevL = L;
  }
  return out;
}

const rows: any[] = [];
const T: any = { portfolios: 0, sdkDecodeOk: 0, sdkDecodeFail: {}, fallbackDecoded: 0, noMarket: 0, flat: 0, withPosition: 0, withLiqPrice: 0, noCrossing: 0, alreadyLiqEverywhere: 0, flipPass: 0, flipFail: 0, scanAgree: 0, scanDisagree: 0, liqNowSdk: 0, bandLiqPending: 0, sideSignMismatch: 0, aBasisScaled: 0, worstMissBps: 0, multiAsset: 0 };
for (const prog of raw.programs) {
  const markets = new Map<string, Uint8Array>(Object.entries(prog.markets).map(([k, v]) => [k, new Uint8Array(Buffer.from(v as string, "base64"))]));
  for (const [addr, b64] of Object.entries(prog.portfolios)) {
    T.portfolios++;
    const d = new Uint8Array(Buffer.from(b64 as string, "base64"));
    const r: any = { prog: prog.label.split(" ")[0], addr, len: d.length };
    let pf: any;
    try { pf = slab.parsePortfolioV17(d); r.decoder = "parsePortfolioV17"; T.sdkDecodeOk++; }
    catch (e: any) {
      const code = e?.code ?? String(e.message).slice(0, 60);
      T.sdkDecodeFail[code] = (T.sdkDecodeFail[code] ?? 0) + 1; r.sdkDecodeError = String(e.message).slice(0, 140);
      try { pf = fallbackPortfolio(d); r.decoder = `fallback(${pf.rowName})`; T.fallbackDecoded++; } catch (e2: any) { r.error = String(e2.message); rows.push(r); continue; }
    }
    const mkt = markets.get(pf.marketGroupId.toBase58());
    r.market = pf.marketGroupId.toBase58();
    const active = pf.legs.filter((l: any) => l.active && l.basisPosQ !== 0n);
    if (active.length === 0) { T.flat++; r.flat = true; rows.push(r); continue; }
    T.withPosition++;
    if (!mkt) { T.noMarket++; r.error = "market not found"; rows.push(r); continue; }
    const g = lay.resolveMarketGeometry(mkt, { parser: "census", strictLength: false });
    r.marketLayout = g.layout.name;
    const cfg = g.groupOff + g.layout.group.config;
    const mm = u64(mkt, cfg + 54), minMm = u128(mkt, cfg + 6);
    const legs: any[] = [];
    for (const l of active) {
      const { effectivePriceE6, rawOracleTargetPriceE6 } = p3.readAssetPricesP3(mkt, l.assetIndex);
      const eo = g.engineOff(l.assetIndex);
      const long = l.basisPosQ > 0n;
      if ((l.side === 0) !== long) T.sideSignMismatch++;
      const A = u128(mkt, eo + (long ? 49 : 65));
      const q = l.aBasis > 0n && A > 0n ? (l.basisPosQ * A) / l.aBasis : l.basisPosQ;
      if (q !== l.basisPosQ) T.aBasisScaled++;
      if (long && rawOracleTargetPriceE6 < effectivePriceE6 || !long && rawOracleTargetPriceE6 > effectivePriceE6) T.adverseLagLegs = (T.adverseLagLegs ?? 0) + 1;
      if (l.bandLiqPending) { T.bandLiqPending++; r.bandLiqPending = true; }
      legs.push({ positionSize: q, entryPrice: effectivePriceE6, markPrice: effectivePriceE6, ...(process.env.MAP === "lag" ? { rawTargetPrice: rawOracleTargetPriceE6 } : {}), rawLag: rawOracleTargetPriceE6, assetIndex: l.assetIndex });
    }
    if (new Set(legs.map((l) => l.assetIndex)).size > 1) T.multiAsset++;
    // Solve the largest-notional leg's asset (what a single-market UI shows).
    const big = legs.reduce((a, b) => (abs(a.positionSize * a.markPrice) >= abs(b.positionSize * b.markPrice) ? a : b));
    const input = { capital: pf.capital, maintenanceMarginBps: mm, minNonzeroMmReq: minMm, legs, solveAssetIndex: big.assetIndex, pendingKf: pf.pnl, feeCredits: pf.feeCredits };
    r.input = ser(input);
    const mark = big.markPrice;
    const hNow = pl.portfolioHealthAtPrice(input, mark);
    r.healthAtMark = ser(hNow);
    if (hNow.liquidatable) T.liqNowSdk++;
    const t0 = performance.now();
    const res = pl.computePortfolioLiqPrice(input);
    r.ms = Math.round(performance.now() - t0);
    r.result = ser(res);
    const H = (x: bigint) => pl.portfolioHealthAtPrice(input, x).liquidatable as boolean;
    const flips: any[] = [];
    if (res.liqPriceDown !== 0n) flips.push({ side: "down", at: res.liqPriceDown, ok: !H(res.liqPriceDown) && H(res.liqPriceDown - 1n), safeAt: !H(res.liqPriceDown), unsafeBeyond: H(res.liqPriceDown - 1n) });
    if (res.liqPriceUp !== 0n) flips.push({ side: "up", at: res.liqPriceUp, ok: !H(res.liqPriceUp) && H(res.liqPriceUp + 1n), safeAt: !H(res.liqPriceUp), unsafeBeyond: H(res.liqPriceUp + 1n) });
    r.flips = ser(flips);
    const scan = crossingsByScan(input);
    r.scanCrossings = ser(scan);
    if (res.alreadyLiquidatableAt !== undefined) T.alreadyLiqEverywhere++;
    if (res.liqPrice === 0n) { T.noCrossing++; }
    else {
      T.withLiqPrice++;
      const pass = flips.length > 0 && flips.every((f) => f.ok);
      if (pass) T.flipPass++; else T.flipFail++;
      r.flipPass = pass;
    }
    // Miss: distance from SDK liqPrice to the nearest scanned boundary on the same side of the mark (bps of that boundary).
    const sdkSet = [res.liqPriceDown, res.liqPriceUp].filter((x) => x !== 0n).map(String).sort().join(",");
    const scanSet = scan.map(String).sort().join(",");
    r.scanAgrees = sdkSet === scanSet;
    if (r.scanAgrees) T.scanAgree++; else T.scanDisagree++;
    if (res.liqPrice !== 0n) {
      const sameSide = scan.filter((x) => (res.liqPrice <= mark ? x <= mark : x >= mark));
      const nearest = (sameSide.length ? sameSide : scan).reduce<bigint | null>((a, x) => (a === null || abs(x - mark) < abs(a - mark) ? x : a), null);
      r.trueNearest = nearest === null ? null : nearest.toString();
      r.missBps = nearest === null ? null : Number((abs(res.liqPrice - nearest) * 100_000_000n) / nearest) / 10000;
      r.distFromMarkBps = Number((abs(res.liqPrice - mark) * 1_000_000n) / mark) / 100;
      if (r.missBps !== null && r.missBps > T.worstMissBps) { T.worstMissBps = r.missBps; T.worstMissAddr = addr; }
    } else if (scan.length) {
      r.missedCrossing = ser(scan); // SDK says no liq price but the predicate does cross
      T.sdkZeroButScanCrosses = (T.sdkZeroButScanCrosses ?? 0) + 1;
    }
        if (res.liqPrice !== 0n) { const lg = big.positionSize > 0n; const wrongSide = lg ? res.liqPrice > mark : res.liqPrice < mark; r.liqWrongSide = wrongSide; if (wrongSide) { T.liqOnProfitSide = (T.liqOnProfitSide ?? 0) + 1; (T.liqOnProfitSideAddrs ??= []).push(addr.slice(0,4)+'…'+addr.slice(-4)); } }
    rows.push(r);
  }
}
writeFileSync(`${outDir}/rows-${tag}.json`, JSON.stringify(rows, null, 1));
writeFileSync(`${outDir}/summary-${tag}.json`, JSON.stringify(T, null, 1));
console.log(JSON.stringify(T, null, 1));
const ex = rows.filter((r) => r.result && r.result.liqPrice !== "0").slice(0, 400);
for (const r of ex.sort((a, b) => (b.missBps ?? 0) - (a.missBps ?? 0)).slice(0, 8)) console.log(r.prog, short(r.addr), "mkt", short(r.market), "q", r.input.legs.map((l: any) => l.positionSize).join("/"), "mark", r.input.legs[0].markPrice, "liq", r.result.liqPrice, "down", r.result.liqPriceDown, "up", r.result.liqPriceUp, "scan", r.scanCrossings.join("/"), "flip", r.flipPass, "miss", r.missBps, "distBps", r.distFromMarkBps, r.ms + "ms");
