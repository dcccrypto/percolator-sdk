/** Hunt D: previewTrade, openPosition, closePosition, withdraw, getPositions as a user calls them, against the chain, in random states. SEEDS / STEPS / FROM / WD=1. */
import { describe, expect, it } from "vitest";
import { haveElfs, U } from "../world.js";
import { plain } from "../same.js";
import { Story } from "./story.js";
import { SIDE, explainLeanError } from "../../../src/index.js";

const SEEDS = Number(process.env.SEEDS ?? 4), STEPS = Number(process.env.STEPS ?? 90), FROM = Number(process.env.FROM ?? 1), WD = process.env.WD === "1";
const n: Record<string, number> = {}, c = (k: string) => { n[k] = (n[k] ?? 0) + 1; }, lines = new Map<string, number>();
describe.skipIf(!haveElfs)("D preview", () => {
  for (let seed = FROM; seed < FROM + SEEDS; seed++) it(`D seed ${seed}`, async () => {
    const S = await new Story(seed).start({ winddown: WD }), { w, R } = S, bad: string[] = [];
    const say = (k: string, t: string) => { c(`BAD ${k}`); if (bad.filter((x) => x.startsWith(k)).length < 2) bad.push(`${k} ${t}`); };
    const kinds = { [w.programs.percolator.toBase58()]: "core" as const, [w.programs.propAmm.toBase58()]: "matcher" as const };
    for (let i = 0; i < STEPS; i++) {
      await S.step({ winddown: WD });
      if (WD && R.chance(0.05)) w.warp(700n);
      const t = R.pick(S.people), m = R.pick(S.ms), at = `seed ${seed} step ${i} ${m.symbol}`, side = R.chance(0.5) ? "long" as const : "short" as const, who = { portfolio: t.portfolio, taker: t.kp.publicKey, symbol: m.symbol };
      const qty = R.chance(0.1) ? 1n : R.big(1n, 40n * U), maxSlippageBps = BigInt(R.pick([0, 10, 100]));
      // 1. a preview says what the built order does
      const pre = await w.client.previewTrade({ portfolio: t.portfolio, symbol: m.symbol, side, qty, maxSlippageBps }).catch((e: Error) => e), ixs = await w.unjudged.openPosition({ ...who, side, qty, maxSlippageBps, partial: true }).catch((e: Error) => e);
      // and what it says is refused is not built
      if (!(pre instanceof Error) && pre.result.ok !== await w.client.openPosition({ ...who, side, qty, maxSlippageBps, partial: true }).then(() => true, () => false)) say("judged", `${at}: preview ${pre.result.ok}, built the other way`);
      // more than the maker fills: the preview shows it, and the order is built only on request
      if (!(pre instanceof Error) && pre.fillQty < qty && await w.client.openPosition({ ...who, side, qty, maxSlippageBps }).then(() => true, () => false)) say("part", `${at}: ${qty} asked, ${pre.fillQty} filled, built without partial`);
      if (pre instanceof Error !== ixs instanceof Error) say("build", `${at}: preview ${pre}, build ${ixs instanceof Error ? ixs.message : "ok"}`);
      if (!(pre instanceof Error) && !(ixs instanceof Error)) await S.apart(() => {
        const own = S.refreshIx(t.portfolio).length ? w.svm && w.send(S.refreshIx(t.portfolio)) : null;
        void own;
      });
      if (!(pre instanceof Error) && !(ixs instanceof Error)) await S.apart(() => {
        const r = w.send(ixs, [t.kp]);
        c(`open ${r.ok ? "ok" : r.code} preview ${pre.result.ok ? "ok" : pre.result.code}`);
        if (pre.result.ok !== r.ok) say(pre.result.ok ? "preview-ok-chain-no" : "preview-no-chain-ok", `${at} ${side} ${qty}: preview ${pre.result.ok ? "ok" : `${pre.result.code} ${pre.result.reason}`}, chain ${r.ok ? "ok" : r.code}`);
        else if (pre.result.ok && r.ok) {
          if (JSON.stringify(plain(w.portfolio(t.portfolio))) !== JSON.stringify(plain(pre.result.a))) say("after", `${at}: the taker after the trade is not as shown`);
          if (JSON.stringify(plain(w.portfolio(S.maker.portfolio))) !== JSON.stringify(plain(pre.result.b))) say("after-maker", `${at}`);
        } else if (!pre.result.ok && pre.result.code !== r.code) say("code", `${at}: preview ${pre.result.code}, chain ${r.code}`);
        if (!r.ok) { const e = explainLeanError(kinds, r.logs.split("\n")).line; lines.set(e, (lines.get(e) ?? 0) + 1); }
      });
      else if (pre instanceof Error) c(`throws ${pre.message.slice(0, 60)}`);
      // 2. "withdraw all" and one unit more
      const p = w.portfolio(t.portfolio), W = await w.client.getWithdrawable(t.portfolio);
      for (const extra of [0n, 1n]) await S.apart(async () => {
        if (extra === 0n && W.amount === 0n) return;
        const r = w.send(w.withdrawAnyway(t, t.token, W.amount + extra), [t.kp]);
        c(`withdraw +${extra} ${r.ok ? "ok" : "no"}`);
        if (r.ok !== (extra === 0n)) say("withdrawable", `${at}: shown ${W.amount} (${W.reason}), asked +${extra}: ${r.ok ? "ok" : r.code}`);
      });
      // 3. "close all": what is left is less than the list called closable
      for (const x of await w.client.getPositions(t.portfolio)) {
        const leg = p.legs.find((l) => l.market.equals(x.market))!;
        if (x.closeSize === 0n) { c("dust"); continue; }
        const cl = await w.client.closePosition({ ...who, symbol: x.symbol, partial: true, limitPrice: leg.side === SIDE.LONG ? 1n : 10n ** 15n }).catch((e: Error) => e);
        if (cl instanceof Error) { c(`close throws ${cl.message.slice(0, 50)}`); const k = w.market(x.market), old = w.slot > k.lastOracleSlot + k.maxStaleness; if (k.status === 0 && old !== /is too old for an order/.test(cl.message)) say("close-throws", `${at}: ${cl.message}`); continue; }
        await S.apart(() => {
          const r = w.send(cl, [t.kp]), left = w.portfolio(t.portfolio).legs.find((l) => l.market.equals(x.market) && l.side !== SIDE.FLAT);
          c(`close ${r.ok ? (left ? "part" : "whole") : r.code}`);
          if (r.ok && left && x.closeSize <= 25n * U) say("close-rest", `${at}: ${left.rawBasis} units left of ${leg.rawBasis} (side cut: ${w.market(x.market).oiLong !== w.market(x.market).rawBasisLong})`);
        });
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });
  it("D tally", () => { console.log("D1 tally", JSON.stringify(n)); console.log("D2 lines", JSON.stringify([...lines])); });
});
