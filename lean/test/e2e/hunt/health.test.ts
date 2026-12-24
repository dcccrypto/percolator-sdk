/** Hunt C: getPositions, getHealth and the liquidation price against the chain in random states. SEEDS / STEPS / FROM / WD=1 (a market winds down). */
import { describe, expect, it } from "vitest";
import { haveElfs, U } from "../world.js";
import { Story } from "./story.js";
import { SIDE, STATUS, attempt, moveCounters, portfolioHealth, liquidationPrice, tradeWithMatcher, passedMarkets } from "../../../src/index.js";

const SEEDS = Number(process.env.SEEDS ?? 6), STEPS = Number(process.env.STEPS ?? 90), FROM = Number(process.env.FROM ?? 1), WD = process.env.WD === "1";
const n: Record<string, number> = {}, c = (k: string) => { n[k] = (n[k] ?? 0) + 1; };
describe.skipIf(!haveElfs)("C health", () => {
  for (let seed = FROM; seed < FROM + SEEDS; seed++) it(`C seed ${seed}`, async () => {
    const S = await new Story(seed).start({ winddown: WD }), { w, R } = S, bad: string[] = [];
    const say = (k: string, t: string) => { c(`BAD ${k}`); if (bad.filter((x) => x.startsWith(k)).length < 2) bad.push(`${k} ${t}`); };
    for (let i = 0; i < STEPS; i++) {
      await S.step({ winddown: WD });
      if (i % 3) continue;
      for (const t of [...S.people, S.maker]) {
        const p = w.portfolio(t.portfolio);
        if (!p.legs.some((l) => l.side !== SIDE.FLAT)) continue;
        const mk = w.allMarkets(), at = `seed ${seed} step ${i}`;
        let h: ReturnType<typeof portfolioHealth>;
        try { h = portfolioHealth(p, mk, w.slot); } catch (e) { say("throws", `${at} ${(e as Error).message}`); continue; }
        // 1. broke, margins, free money, equity: against RefreshPortfolio
        await S.apart(() => {
          const r = w.send(S.refreshIx(t.portfolio));
          if (h.broke === r.ok) say("broke", `${at}: shown ${h.broke}, refresh ${r.ok ? "ok" : r.code}`);
          c(h.broke ? "broke" : "alive");
          if (!r.ok) return;
          const q = w.portfolio(t.portfolio);
          if (h.free !== q.capital || h.locked !== q.totalLockedMm) say("free", `${at}: ${h.free}/${h.locked}, chain ${q.capital}/${q.totalLockedMm}`);
          if (h.maintenanceMargin !== q.totalMm || h.initialMargin !== q.totalIm) say("margin", `${at}: ${h.maintenanceMargin}/${h.initialMargin} chain ${q.totalMm}/${q.totalIm}`);
          const res = [...mk.values()].some((m) => m.status === STATUS.RESOLVED), eq = q.capital + q.totalLockedMm + q.legs.reduce((s, l) => s + l.posPnl, 0n), d = h.equity - eq, k = BigInt(p.legs.length);
          if (!res && (d > k || d < -k)) say("equity", `${at}: shown ${h.equity}, after refresh ${eq}`);
        });
        for (const l of p.legs) {
          if (l.side === SIDE.FLAT) continue;
          const m = mk.get(l.market.toBase58())!, x = h.legs.find((y) => y.market.equals(l.market))!, long = l.side === SIDE.LONG;
          const take = () => w.send(S.takeoverIx(t.portfolio, S.whale, l.market, 1_000_000n * U), [S.whale.kp]);
          // a whale on the other side may not take over (103): then only the refusal by health is looked at
          const wl = w.portfolio(S.whale.portfolio).legs.some((y) => y.market.equals(l.market) && y.side !== SIDE.FLAT && y.side !== l.side);
          // 2. takeover now
          if (!wl && !h.broke) await S.apart(() => {
            const r = take();
            if (r.ok !== x.takeoverAllowed && m.status === STATUS.ACTIVE && r.code !== 103) say("takeover", `${at}: shown ${x.takeoverAllowed}, chain ${r.ok ? "ok" : r.code}`);
            c(r.ok ? "takeover yes" : "takeover no");
          });
          // 3. liquidation price
          const L = liquidationPrice(p, mk, w.slot, l.market);
          c(L === null ? "L none" : L === m.markPrice ? "L now" : "L");
          if (m.status !== STATUS.ACTIVE) { if (L !== null) say("L-closing", `${at}: a price ${L} for a market that is ${m.statusName}`); continue; }
          const badAt = (price: bigint) => S.apart(() => {
            const k = attempt(() => moveCounters(m, price, false, 0n));
            if (!k.ok) return "?";
            S.put(l.market, { kLong: k.kLong, kShort: k.kShort, markPrice: price, lastOracleSlot: w.slot });
            const r = w.send(S.refreshIx(t.portfolio));
            if (!r.ok) return r.code === 107 ? "broke" : `other ${r.code}`;
            const q = w.portfolio(t.portfolio).legs.find((y) => y.market.equals(l.market));
            if (!q || q.side === SIDE.FLAT) return "gone";
            const s = take();
            return s.ok ? "taken" : s.code === 116 ? "" : `other ${s.code}`;
          });
          if (wl) continue;
          const hit = (s: string) => s === "broke" || s === "taken";
          const between = L === null ? R.big(long ? 1n : m.markPrice, long ? m.markPrice : m.markPrice * 4n) : R.big(long ? L + 1n : m.markPrice, long ? m.markPrice : L - 1n);
          if (L === null) { const b = await badAt(between); if (hit(b)) say("L-null", `${at}: no liquidation price, but ${b} at ${between} (mark ${m.markPrice})`); continue; }
          const b0 = await badAt(L); c(`at L: ${b0}`);
          if (!hit(b0)) say("L-at", `${at}: at L=${L} chain says '${b0}' (mark ${m.markPrice})`);
          if (L !== m.markPrice) {
            const b1 = await badAt(long ? L + 1n : L - 1n), b2 = await badAt(between);
            c(`before L: ${b1}`);
            if (hit(b1)) say("L-before", `${at}: one unit before L=${L} already ${b1}`);
            if (hit(b2)) say("L-between", `${at}: ${b2} at ${between}, L=${L}, mark ${m.markPrice}`);
          }
          // 4. the size a trade can close
          if (t !== S.maker && x.closeSize > 0n && !h.broke && x.closeSize < 25n * U) for (const extra of [0n, 1n]) await S.apart(() => {
            const ps = passedMarkets([p, w.portfolio(S.maker.portfolio)], [{ market: l.market, marketId: l.marketId }]);
            const r = w.send([...S.refreshIx(t.portfolio), ...S.refreshIx(S.maker.portfolio), tradeWithMatcher(S.core, {
              dex: w.dex.publicKey, takerPortfolio: t.portfolio, taker: t.kp.publicKey, makerPortfolio: S.maker.portfolio, matcherProgram: w.programs.propAmm, matcherCtx: w.maker!.ctx.publicKey,
              orders: ps.map((y) => (y.market.equals(l.market) ? { market: y.market, qty: x.closeSize + extra, buy: !long, limit: long ? 1n : 10n ** 15n, onlyReduce: true } : { market: y.market, qty: 0n })),
            })], [t.kp]);
            if (extra === 1n && r.ok) say("closeSize", `${at}: one more than the close size ${x.closeSize} landed`);
            if (extra === 0n) c(r.ok ? "close ok" : `close ${r.code}`);
          });
        }
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });
  it("C tally", () => { console.log("C1 tally", JSON.stringify(n)); });
});
