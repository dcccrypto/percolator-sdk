/** `closeStep` against the program, state by state: is `settle` refused for this seat's money (107, 108), then `why` says so, and else it does not. The same market again and again, with another price, another wish, other money. */
import { describe, expect, it } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { LegOff, PflOff } from "../../../src/index.js";
import { deriveTakerRec } from "../../../src/companions/risk.js";
import { haveOrders } from "../launch-world.js";
import { U, po, seated, setUp, type S } from "./r7-kit.js";
const other = async (s: S, long: boolean, qty: bigint, money: bigint) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const ata = s.w.tokenAccount(me, money * U), u = await seated({ ...s, wallet, me, ata } as S); s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: ata, amount: (money - 100n) * U }), [wallet]).must();
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? s.w.mark(s.x) * 2n : 1n })).toMatchObject({ filled: true }); return u;
};
/** the user has 4.6 at 5x; somebody else holds `theirs` of the other side, or of the same (`with_`); then the price has gone to `goal` tenths, against nobody's Refresh */
const market = async (long: boolean, theirs: bigint, goal: bigint, with_: boolean, money: bigint) => {
  const s = setUp(), { w, x } = s, k = x.keys, d = w.data(k.cfg); d.writeBigUInt64LE(500n, 360); d.writeBigUInt64LE(500n, 272); w.setData(k.cfg, k.program, d); const t = await seated(s), loser = await other(s, with_ ? long : !long, theirs, money), start = w.mark(x);
  s.desk.price = start; expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty: (U * 46n) / 10n, worst: long ? start * 2n : 1n })).toMatchObject({ filled: true });
  for (let i = 0; i < 420 && (goal > 10n ? w.mark(x) < (start * goal) / 10n : w.mark(x) > (start * goal) / 10n); i++) { w.warp(25n); w.post(x, (w.mark(x) * (goal > 10n ? 103n : 97n)) / 100n); w.send([po.look(k), w.crankIx(x)]).must(); }
  return { s, t, k, loser, seat: { pool: k, portfolio: t.account, address: (await t.seat()).address } };
};
const dice = (seed: number) => { let x = seed; return (n: number) => { x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff; return (x >>> 8) % n; }; };
describe.skipIf(!haveOrders)("`why` and the program say the same", () => {
  it.each([
    ["a long, nothing owed, the pool holds nearly all of the other side", true, U / 100n, 10n, false, 5_000n, 1], ["a short, the same", false, U / 100n, 10n, false, 5_000n, 2],
    ["a long with a gain that Core owes, the pool holds a part", true, 4n * U, 15n, false, 5_000n, 3], ["a short with a gain that Core owes, the pool holds a part", false, 4n * U, 7n, false, 5_000n, 4],
    ["a long, the pool holds nothing of the other side", true, 9n * U, 13n, false, 5_000n, 5], ["a long with another one, a gain is owed", true, 2n * U, 24n, true, 5_000n, 6],
    ["a long with a gain, and the seat that lost it is broke", true, 4n * U, 18n, false, 250n, 7], ["a long after a loss, the pool holds a part", true, 4n * U, 9n, false, 5_000n, 8],
    ["a long, nothing owed, the pool holds a part", true, 4n * U, 10n, false, 5_000n, 9], ["a short after a loss, the pool holds nothing of the other side", false, 9n * U, 11n, false, 5_000n, 10],
  ] as const)("%s", async (_, long, theirs, goal, with_, money, seed) => {
    const { s, t, k, seat } = await market(long, theirs, goal, with_, money), { w, x } = s, roll = dice(seed * 7919 + Number(process.env.R34 ?? 0) /* other dice: R34=<n> */), clock = (n: bigint) => (w as unknown as { clock: (n: bigint) => void }).clock(n);
    const all: [PublicKey, PublicKey][] = [[t.account, k.percolator], [k.lpPortfolio, k.percolator], [k.market, k.percolator], [seat.address, k.program], [k.cfg, k.program], [x.relayCfg, w.addons.feedRelay], [x.source, w.addons.pushFeed], [deriveTakerRec(k.program, k.cfg, t.account)[0], k.program]];
    const keep = () => { const at = w.slot, was = all.map(([a]) => Buffer.from(w.data(a))); return () => { all.forEach(([a, o], i) => w.setData(a, o, Buffer.from(was[i]))); clock(at); }; };
    /** an account with `want` in all: free, or if that is less than what is locked, all of it locked, as after a loss */
    const purse = (a: PublicKey, want: bigint) => { const p = w.portfolio(a), d = w.data(a), lock = want < p.totalLockedMm ? want : p.totalLockedMm; d.writeBigUInt64LE(want - lock, PflOff.capital); d.writeBigUInt64LE(lock, PflOff.totalLockedMm); d.writeBigUInt64LE(lock, PflOff.headerSize + p.legs[0].index * PflOff.legStride + LegOff.lockedMm); w.setData(a, k.percolator, d); return want; };
    const back = keep(), seen: Record<string, number> = {}, mark = w.mark(x), size = t.size(), gain = long ? goal > 10n : goal < 10n; const wrong: unknown[] = [];
    for (let n = 0; n < 160 && !wrong.length; n++) {
      back(); const gap = BigInt(roll(4) ? roll(130) : roll(320)), px = long ? (mark * (1000n - gap)) / 1000n : (mark * (1000n + gap)) / 1000n, forced = roll(3) === 0, part = roll(3) === 0 ? (size * BigInt(1 + roll(99))) / 100n : po.ALL, own = !forced || roll(2) === 0, past = own && roll(8) === 0, worst = past ? (long ? px + 2n : px - 2n) : long ? 1n : mark * 9n;
      if (forced) { const d = w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(mark, 400); d.writeBigUInt64LE(w.slot, 408); w.setData(k.cfg, k.program, d); if (!w.send([po.closeWinner(k, { seat: seat.address, portfolio: t.account })]).ok || !(await t.seat()).forced) continue; }
      if (own) w.send([po.askClose(k, { seat: seat.address, signer: s.me, qty: part, worst } as never)], [s.wallet]).must();
      const has = purse(t.account, (size * mark * BigInt(30 + roll(roll(2) ? 100 : 320))) / 1000n / U); const poor = roll(3) === 0; purse(k.lpPortfolio, poor ? U * BigInt(30 + roll(roll(2) ? 90 : 600)) : 1_000_000n * U); w.warp(roll(5) ? 16n : 4n); w.post(x, px);
      const q = await po.closeStep(s.conn, seat, { signer: s.me, worst, feedProof: k.feedProof });
      const settle = [po.fresh(k, t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat: seat.address, portfolio: t.account, relayCfg: x.relayCfg, price: x.source } as never)], again = keep(), r = w.send(settle), done = r.ok && t.size() < size;
      const no = r.code === 107 || r.code === 108, kind = `${forced ? "pool's" : "own"}${own && part !== po.ALL ? " part" : ""}`, state = { n, kind, gap, has, code: r.code, ok: r.ok, done, why: q.why, crank: !!q.crank };
      const end = `${kind} ${no ? "refused" : done ? "closed" : `else ${r.code ?? r.ok}`}`; seen[end] = (seen[end] ?? 0) + 1;
      if (past) { if (q.why && !q.why.includes("has lost more")) wrong.push({ ...state, past }); continue; } // the wish waits for its price, and that is all there is to say
      if (no && !q.why) { again(); purse(t.account, 1_000_000n * U); if (!poor || (gain && w.send(settle).ok)) wrong.push(state); } // a poor pool can be refused for its own side, or takes so little that the rest has no margin (limits)
      if (done && q.why) { again(); purse(t.account, (has * 85n) / 100n); if (q.why.includes("does not pay") || q.why.includes("has lost more") || (!poor && w.send(settle).ok)) wrong.push({ ...state, less: true }); } // a poor pool takes some part between the two that are looked at
      if (poor && !done && q.why?.includes("does not pay")) { again(); purse(k.lpPortfolio, 1_000_000n * U); if (w.send(settle).ok && t.size() < size) wrong.push({ ...state, blames: true }); } // it is the pool that has no money
      const step = q.crank?.some((ix) => ix.data.equals(w.crankIx(x).data) && ix.programId.equals(w.addons.feedRelay)), poorSeat = goal === 10n && has * U < ((gap * mark) / 1000n) * size;
      if (step && ((forced && gap > 100n) || poorSeat || q.why?.includes("has lost more"))) wrong.push({ ...state, harm: true }); // it would only take from the seat
    }
    back(); expect(wrong).toEqual([]); expect(Object.keys(seen).filter((x) => x.endsWith("closed")).length).toBeGreaterThan(1);
  }, 120_000);
});
