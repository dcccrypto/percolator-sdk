/** The plain calls of a close without the price servers: what the program says to each, and with which number, as the README lists it; and that a program which sends only these gets a seat out. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { MktOff, PflOff } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { PRICE, U, asks, buy, failed, po, seated, setUp, still, type S } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const at = (long: boolean, tenths: bigint) => (PRICE * (long ? 1000n + tenths : 1000n - tenths)) / 1000n;
const other = async (s: S, long: boolean, qty: bigint, money = 200n) => {
  const wallet = Keypair.generate(), me = wallet.publicKey; s.w.fund(me); const u = await seated({ ...s, wallet, me, ata: s.w.tokenAccount(me, money * U) } as S), seat = po.deriveSeat(s.x.keys.program, s.x.keys.cfg, me)[0];
  s.w.send(await s.w.client.deposit({ portfolio: u.account, depositor: me, sourceToken: s.w.tokenAccount(me, money * U), amount: (money - 100n) * U }), [wallet]).must();
  s.desk.price = s.w.mark(s.x); expect(await u.servers.send(s.conn, { wallet: me, key: wallet, buys: long, qty, worst: long ? s.w.mark(s.x) * 2n : 1n })).toMatchObject({ filled: true }); return { ...u, wallet, seatAt: seat };
};
/** a position, and every plain call for it. `flat`: another user holds all of the other side, the pool nothing */
const world = async (o: { long?: boolean; flat?: boolean; qty?: bigint; before?: (s: S) => void } = {}) => {
  const long = o.long ?? true, s = setUp(), { w, x } = s, k = x.keys, t = await seated(s); o.before?.(s);
  expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy, qty: o.qty ?? buy.qty, buys: long, worst: at(long, 30n) })).toMatchObject({ filled: true });
  const them = o.flat ? await other(s, !long, buy.qty) : null, seat = (await t.seat()).address, mine = { seat, signer: s.me };
  const ask = (worst?: bigint, qty = po.ALL) => w.send([po.askClose(k, { ...mine, qty, worst })], [s.wallet]), drop = () => w.send([po.dropClose(k, mine)], [s.wallet]);
  const settleOf = (seat: PublicKey, portfolio: PublicKey) => w.send([...[portfolio, k.lpPortfolio].filter((p) => w.portfolio(p).legs.length).map((p) => po.fresh(k, p)), po.settleClose(k, { seat, portfolio, relayCfg: x.relayCfg, price: x.source })]);
  const settle = () => settleOf(seat, t.account), crank = () => w.send([po.look(k), w.crankIx(x)]), post = (px: bigint, slots = 1n) => { w.warp(slots); w.post(x, px); };
  const under = (...seats: { seat: PublicKey; portfolio: PublicKey }[]) => w.send([po.closeUnder(k, { relayCfg: x.relayCfg, source: x.source, seats })]), winner = (seat: PublicKey, portfolio: PublicKey) => w.send([po.closeWinner(k, { seat, portfolio })]);
  /** the pool's book says that it has lost too much */
  const stop = () => { const d = w.data(k.cfg); d.writeBigUInt64LE(40_000n * U, 392); d.writeBigUInt64LE(w.mark(x), 400); d.writeBigUInt64LE(w.slot, 408); w.setData(k.cfg, k.program, d); };
  /** all of an account's money is free, `has` in all */
  const purse = (a: PublicKey, has: bigint) => { const d = w.data(a), p = w.portfolio(a); d.writeBigUInt64LE(has > p.totalLockedMm ? has - p.totalLockedMm : 0n, PflOff.capital); w.setData(a, k.percolator, d); };
  return { s, w, x, k, t, seat, them, long, ask, drop, settle, settleOf, crank, post, under, winner, stop, purse, own: () => t.seat() };
};
const five = (s: S) => { const k = s.x.keys, d = s.w.data(k.cfg); d.writeBigUInt64LE(500n, 360); d.writeBigUInt64LE(500n, 272); s.w.setData(k.cfg, k.program, d); }; // the pool allows 5x
/** a seat that has lost more than it has: 4.6 at 5x, and the price is 25 % lower */
const broke = async () => {
  const a = await world({ before: five, qty: (U * 46n) / 10n }), goal = (PRICE * 75n) / 100n; for (let i = 0; i < 100 && a.w.mark(a.x) > goal; i++) { a.post((a.w.mark(a.x) * 97n) / 100n, 25n); a.crank().must(); } return a;
};
const sides = [["a long", true], ["a short", false]] as const;

describe.skipIf(!haveOrders)("what the program says to each plain call", () => {
  it("askClose: 1042 while a wish is open, 1044 for a key that is not of this seat, 1023 for a quantity of 0; dropClose: 1044 as well", async () => {
    const a = await world(), { s, w, k } = a, stranger = Keypair.generate(); expect(w.send([po.askClose(k, { seat: a.seat, signer: stranger.publicKey, qty: po.ALL })], [stranger]).code).toBe(1044); expect(a.ask(1n, 0n).code).toBe(1023);
    a.ask(1n).must(); w.warp(1n); expect(a.ask(2n).code).toBe(1042); expect(await a.own()).toMatchObject({ asked: true, forced: false, askWorst: 1n }); w.warp(60n); expect(w.send([po.dropClose(k, { seat: a.seat, signer: stranger.publicKey })], [stranger]).code).toBe(1044); void s;
  });
  it("dropClose: 1042 without a wish, 1052 in its first 20 seconds, and 1052 while only the pool closes the seat, for 150 slots", async () => {
    const a = await world(), { w } = a; expect(a.drop().code).toBe(1042); a.ask(1n).must(); w.warp(40n); expect(a.drop().code).toBe(1052); w.warp(20n); a.drop().must(); expect((await a.own()).asked).toBe(false);
    a.stop(); a.winner(a.seat, a.t.account).must(); w.warp(po.PUSH_LIFE); expect(a.drop().code).toBe(1052); w.warp(1n); a.drop().must(); expect((await a.own()).asked).toBe(false);
  });
  for (const [who, long] of sides) it(`settleClose, ${who}: 1052 for a price from before 15 slots after the wish, for one older than 60 slots, and from 150 slots after the wish on; in between it closes`, async () => {
    for (const [agreed, now, code] of [[14n, 20n, 1052], [15n, 20n, null], [15n, 75n, null], [15n, 76n, 1052], [150n, 150n, null], [150n, 151n, 1052]] as const) {
      const a = await world({ long }), t0 = a.w.slot; a.ask(long ? 1n : PRICE * 9n).must(); a.post(PRICE, agreed); a.w.warp(t0 + now - a.w.slot); const r = a.settle();
      expect([agreed, now, r.code ?? null, a.t.size()]).toEqual([agreed, now, code, code ? buy.qty : 0n]);
    }
  }, 60_000);
  it("settleClose that lands and closes nothing: no wish, or the price is past `worst`, or more than 10 % from the market's while the pool holds nothing. The last two end the wish", async () => {
    const a = await world(); a.w.warp(3n); a.settle().must(); expect(a.t.size()).toBe(buy.qty);
    a.ask(PRICE).must(); a.post(at(true, -10n), 16n); a.settle().must(); expect(a.t.size()).toBe(buy.qty); expect((await a.own()).asked).toBe(false);
    const b = await world({ flat: true }); b.ask(1n).must(); b.post(at(true, -120n), 16n); b.settle().must(); expect(b.t.size()).toBe(buy.qty); expect((await b.own()).asked).toBe(false);
  });
  for (const [who, long] of sides) it(`settleClose, ${who}: more than 10 % from the market's price while the pool holds a part of the other side: that part closes, the wish stays, and a new one is refused with 1042`, async () => {
    const a = await world({ long }); await other(a.s, !long, buy.qty / 2n); a.ask(long ? 1n : PRICE * 9n).must(); a.post(at(long, -120n), 16n); a.settle().must(); expect(a.t.size()).toBe(buy.qty / 2n); expect((await a.own()).asked).toBe(true); expect(a.ask(1n).code).toBe(1042);
  });
  for (const [who, long] of sides) for (const far of [-120n, -200n]) it(`settleClose, ${who}: ${-far / 10n} % from the market's price while the pool holds all of the other side: all of it closes`, async () => {
    const a = await world({ long }); a.ask(long ? 1n : PRICE * 9n).must(); a.post(at(long, far), 16n); a.settle().must(); expect(a.t.size()).toBe(0n); expect((await a.own()).asked).toBe(false);
  });
  it("settleClose lands and closes nothing once the 150 slots of the pool's close are over", async () => {
    const a = await world(); a.stop(); a.winner(a.seat, a.t.account).must(); a.post(PRICE, 151n); a.settle().must(); expect(a.t.size()).toBe(buy.qty); expect(await a.own()).toMatchObject({ asked: true, forced: true });
  });
  it("settleClose: 108 also when it is the pool that has no money, whatever the seat has", async () => {
    const a = await world({ flat: true }); a.purse(a.k.lpPortfolio, 0n); a.ask(1n).must(); a.post(PRICE, 16n); expect(a.settle().code).toBe(108); expect(a.t.size()).toBe(buy.qty);
  });
  for (const [who, long] of sides) it(`settleClose, ${who}: 106 when nobody has cranked for \`maxStaleness\` and the price is not the market's; after one crank it closes`, async () => {
    const a = await world({ long }); a.w.warp(a.w.market(a.k.market).maxStaleness + 1n); a.ask(long ? 1n : PRICE * 9n).must(); a.post(at(long, -30n), 16n); expect(a.settle().code).toBe(106); a.crank().must(); a.settle().must(); expect(a.t.size()).toBe(0n);
  });
  for (const [who, long] of sides) it(`settleClose, ${who}: 108 when the seat's money does not pay the way from the market's price to the token's; nothing is closed, the wish stays, and it closes when the token's price is back`, async () => {
    const a = await world({ long }); a.purse(a.t.account, 0n); a.ask(long ? 1n : PRICE * 9n).must(); const money = a.w.portfolio(a.t.account), has = money.capital + money.totalLockedMm, way = (has * U * 1000n) / (buy.qty * PRICE) + 10n;
    a.post(at(long, -way), 16n); expect(a.settle().code).toBe(108); expect(a.t.size()).toBe(buy.qty); expect((await a.own()).asked).toBe(true); a.post(PRICE, 5n); a.settle().must(); expect(a.t.size()).toBe(0n);
  });
  it("settleClose: 108 while Core owes the seat a gain that has to pay the way; a Refresh of the seat that lost it pays it in, and then it closes", async () => {
    const a = await world({ before: five }), { s, w, x, k, t } = a, loser = await other(s, false, 4n * U, 3_000n);
    s.desk.price = w.mark(x); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: true, qty: (U * 44n) / 10n, worst: PRICE * 2n })).toMatchObject({ filled: true }); const goal = (w.mark(x) * 26n) / 10n; for (let i = 0; i < 420 && w.mark(x) < goal; i++) { a.post((w.mark(x) * 103n) / 100n, 25n); a.crank().must(); }
    a.ask(1n).must(); a.post((w.mark(x) * 910n) / 1000n, 16n); expect(a.settle().code).toBe(108); w.send([po.fresh(k, loser.account)]).must(); a.settle().must(); expect(t.size()).toBe(0n);
  }, 60_000);
  it("settleClose: a pool that has little money and would have to take the position over closes a part, the rest stays asked for; then 107 until it has room, and with money it closes", async () => {
    const a = await world({ flat: true }), was = a.w.portfolio(a.k.lpPortfolio).capital; a.purse(a.k.lpPortfolio, 3n * U); a.ask(1n).must(); a.post(PRICE, 16n); a.settle().must(); const left = a.t.size(); expect(left).toBeGreaterThan(0n); expect(left).toBeLessThan(buy.qty); expect((await a.own()).asked).toBe(true);
    let code: number | null | undefined; for (let i = 0; i < 10 && !code; i++) { a.post(PRICE, 3n); code = a.settle().code; } expect(code).toBe(107); expect(a.t.size()).toBeGreaterThan(0n); expect((await a.own()).asked).toBe(true); a.purse(a.k.lpPortfolio, was); a.post(PRICE, 2n); a.settle().must(); expect(a.t.size()).toBe(0n);
  });
  it("settleClose: 107 when what stays open would not have its margin: half of a position at 5x, the token 25 % against it", async () => {
    const a = await world({ before: five, qty: (U * 46n) / 10n }), size = a.t.size(); a.ask(1n, size / 2n).must(); a.post(at(true, -250n), 16n); const r = a.settle(); expect([r.code, a.t.size()]).toEqual([107, size]); expect((await a.own()).asked).toBe(true);
  });
  it("settleClose: 1052 for a wish that stood beside a close by the pool, while the price is more than 10 % from the market's; 1041 for a seat that is not there any more", async () => {
    const a = await world({ flat: true }); a.ask(1n).must(); const d = a.w.data(a.seat); d[7] = 1; a.w.setData(a.seat, a.k.program, d); expect((await a.own()).near).toBe(true); a.post(at(true, -120n), 16n); expect(a.settle().code).toBe(1052); expect((await a.own()).asked).toBe(true); a.post(at(true, -90n), 2n); a.settle().must(); expect(a.t.size()).toBe(0n);
    const { s, w, k, t } = a; w.send(po.seatWithdraw(k, { ...(await w.client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: false, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: w.portfolio(t.account).capital }), [s.wallet]).must(); w.send([po.closeSeat(k, { wallet: s.me, portfolio: t.account })], [s.wallet]).must();
    expect(w.send([po.settleClose(k, { seat: a.seat, portfolio: t.account, relayCfg: a.x.relayCfg, price: a.x.source })]).code).toBe(1041);
  });
  it("closeWinner: nothing to do lands and changes nothing; at the pool's stop the seat is marked, and settleClose closes it in the same transaction. A seat that has lost more than it has at the market's price: 107 from the Refresh in front of settleClose, and closeUnder closes it", async () => {
    const a = await world(), { w, x, k } = a; a.winner(a.seat, a.t.account).must(); expect((await a.own()).asked).toBe(false); a.post(PRICE); a.stop();
    w.send([po.closeWinner(k, { seat: a.seat, portfolio: a.t.account }), po.fresh(k, a.t.account), po.fresh(k, k.lpPortfolio), po.settleClose(k, { seat: a.seat, portfolio: a.t.account, relayCfg: x.relayCfg, price: x.source })]).must(); expect(a.t.size()).toBe(0n);
    const b = await broke(); b.stop(); b.winner(b.seat, b.t.account).must(); b.post(b.w.mark(b.x), 2n); expect(b.w.send([po.fresh(b.k, b.t.account)]).code).toBe(107); expect(b.settle().code).toBe(107); expect(b.t.size()).toBeGreaterThan(0n); b.under({ seat: b.seat, portfolio: b.t.account }).must(); expect(b.t.size()).toBe(0n);
  });
  it("closeUnder: a seat above its line is left out without an error; in a market without a price for `maxStaleness` it is refused with 106 until somebody cranks", async () => {
    const a = await world(); a.post(PRICE); a.under({ seat: a.seat, portfolio: a.t.account }).must(); expect(a.t.size()).toBe(buy.qty);
    const b = await broke(); b.w.warp(b.w.market(b.k.market).maxStaleness + 1n); b.post(b.w.mark(b.x), 2n); expect(b.under({ seat: b.seat, portfolio: b.t.account }).code).toBe(106); b.crank().must(); b.under({ seat: b.seat, portfolio: b.t.account }).must(); expect(b.t.size()).toBe(0n);
  });
  it("closeUnder: 1052, and crank: 300, for a price of the pushers that is over 150 slots old; closeUnder: 1041 for the whole list when one address in it is no seat of the pool", async () => {
    const b = await broke(), it = { seat: b.seat, portfolio: b.t.account }, o = await other(b.s, true, buy.qty); b.crank(); b.w.warp(151n); expect(b.under(it).code).toBe(1052); expect(b.crank().code).toBe(300); b.post(b.w.mark(b.x), 1n);
    expect(b.under(it, { seat: Keypair.generate().publicKey, portfolio: o.account }).code).toBe(1041); expect(b.t.size()).toBeGreaterThan(0n); b.under(it).must(); expect(b.t.size()).toBe(0n);
  });
  it("crank: 984 without the pool; with nothing new from the pushers it lands and the market's price stays; while the pool is at its stop it stays too, and goes on once the winner is closed", async () => {
    const a = await world(), { w, x } = a, ix = w.crankIx(x); expect(w.send([{ ...ix, keys: ix.keys.slice(0, -2) } as never]).code).toBe(984);
    a.post(at(true, 40n), 25n); for (let i = 0; i < 4; i++) { a.crank().must(); w.warp(1n); } const m = w.mark(x); expect(m).toBeGreaterThan(PRICE); a.crank().must(); expect(w.mark(x)).toBe(m);
    a.stop(); a.post(at(true, 40n), 25n); a.crank().must(); expect(w.mark(x)).toBe(m); a.winner(a.seat, a.t.account).must(); a.settle().must(); expect(a.t.size()).toBe(0n); a.post(at(true, 40n), 25n); a.crank().must(); expect(w.mark(x)).toBeGreaterThan(m);
  });
});
describe.skipIf(!haveOrders)("the plain calls one after the other (../alone.mjs): no price servers, no keeper, only the pushers go on", () => {
  const states = {
    "nothing special": { px: 0n }, "4 % for the user and nobody has cranked": { px: 40n }, "7 % against the user": { px: -70n }, "15 % against the user, the pool holds nothing of the other side": { px: -150n, flat: true },
    "the pool closes the seat at its stop": { px: -20n, stop: true }, "no crank for longer than maxStaleness, 3 % against the user": { px: -30n, old: true }, "no crank for longer than maxStaleness, 3 % for the user, and the pool closes the seat": { px: 30n, old: true, stop: true },
  } as const;
  for (const [who, long] of sides) for (const [what, o] of Object.entries(states) as [string, { px: bigint; flat?: boolean; stop?: boolean; old?: boolean }][]) it(`${who}: ${what}: all the money that is left comes back in one run`, async () => {
    const a = await world({ long, flat: o.flat }), { s, w, x } = a; s.desk.down.add(0).add(1).add(2); s.w.tick = (() => w.warp(1n)) as never; // nobody cranks but the user
    if (o.old) w.warp(w.market(a.k.market).maxStaleness + 1n); if (o.stop) { a.stop(); a.winner(a.seat, a.t.account).must(); }
    const px = at(long, o.px); a.post(px, 2n); const clock = setInterval(() => a.post(px, 3n), 60), said = await failed(s.go(30_000)); clearInterval(clock);
    expect(said).toBe("it went through"); expect(w.exists(a.t.account)).toBe(false); const worth = (buy.qty * (PRICE - (long ? px : 2n * PRICE - px))) / U, back = w.tokens(s.ata), full = 100n * U - (worth > 0n ? worth : 0n); expect(back).toBeGreaterThan(full - (buy.qty * PRICE * 2n) / 100n / U); void x;
  }, 60_000);
  for (const [who, long] of sides) it(`${who}: the pool closes the seat, the token 14 % against it: the pool's close goes before a step of the market's price, at a tenth from it and not a cent more`, async () => {
    const a = await world({ long }), { s, w } = a, px = at(long, -140n), p = w.portfolio(a.t.account), had = p.capital + p.totalLockedMm; s.desk.down.add(0).add(1).add(2); s.w.tick = (() => w.warp(1n)) as never; a.stop(); a.winner(a.seat, a.t.account).must(); a.post(px, 2n);
    const clock = setInterval(() => a.post(px, 1n), 60), said = await failed(s.go(30_000)); clearInterval(clock); expect(said).toBe("it went through"); expect(w.exists(a.t.account)).toBe(false); expect(w.tokens(s.ata)).toBeGreaterThanOrEqual(had - (buy.qty * PRICE) / 10n / U - 2n);
  }, 60_000);
  it("the pushers are silent for longer than a wish lives: it is taken back, asked again and filled, in one run", async () => {
    const a = await world(), { s, w, x } = a; s.desk.down.add(0).add(1).add(2); still(s); const from = w.slot;
    const clock = setInterval(() => { if (w.slot < from + 200n) w.warp(10n); else a.post(PRICE, 3n); }, 60), said = await failed(s.go(15_000)); clearInterval(clock); expect(said).toBe("it went through"); expect(asks(s)).toBeGreaterThan(1); expect(w.exists(a.t.account)).toBe(false); void x;
  }, 60_000);
  it("another window of the user has asked a moment before (1042): it goes on with that wish", async () => {
    const a = await world(), { s, w } = a, c = s.conn as never as { sendRawTransaction: (raw: Uint8Array) => Promise<string> }, real = c.sendRawTransaction.bind(c); let first = true; s.desk.down.add(0).add(1).add(2); s.w.tick = (() => w.warp(1n)) as never;
    c.sendRawTransaction = async (raw) => { if (first && Transaction.from(raw).instructions.some((i) => i.programId.equals(a.k.program) && i.data[0] === 15)) { first = false; a.ask().must(); a.ask(1n).must(); } return real(raw); }; // theirs lands, ours is what the program refuses
    const clock = setInterval(() => a.post(PRICE, 3n), 60), said = await failed(s.go(15_000)); clearInterval(clock); expect(first).toBe(false); expect(said).toBe("it went through"); expect(w.exists(a.t.account)).toBe(false);
  }, 60_000);
  it("the closing of a broke account cuts the position to nothing while it waits for its close: it does not wait on, takes the free money out at once, and the next run clears the seat", async () => {
    const a = await world(), { s, w } = a; s.desk.down.add(0).add(1).add(2); still(s); // the pushers are silent, so nobody can fill the wish
    const cut = setInterval(() => { if (!asks(s)) return; clearInterval(cut); const d = w.data(a.k.market); for (const at of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(0n, at); w.setData(a.k.market, a.k.percolator, d); }, 20);
    const clock = setInterval(() => w.warp(3n), 60), from = Date.now(), said = await failed(s.go(30_000)); clearInterval(clock); clearInterval(cut); expect(said).toMatch(/a position is open/); expect(Date.now() - from).toBeLessThan(15_000); expect(w.tokens(s.ata)).toBeGreaterThan(90n * U);
    expect(await failed(s.go(5_000))).toBe("it went through"); expect(w.exists(a.t.account)).toBe(false);
  }, 60_000);
  it("no price from anybody for longer than maxStaleness: it says that the market has none, and what is left then", async () => {
    const a = await world(), { s, w } = a; s.desk.down.add(0).add(1).add(2); s.w.tick = (() => w.warp(1n)) as never; w.warp(w.market(a.k.market).maxStaleness + 1n); expect(await failed(s.go(2_000))).toMatch(/no price for a long time, and a close needs one\. If none comes any more, client\.startWindDown/); expect(a.t.size()).toBe(buy.qty);
  }, 30_000);
  /** 4.6 contracts at 5x, and nobody but the user cranks */
  const thin = async (long: boolean) => { const a = await world({ long, before: five, qty: (U * 46n) / 10n }); alone(a.s); return a; };
  const alone = (s: S) => { s.desk.down.add(0).add(1).add(2); s.w.tick = (() => s.w.warp(1n)) as never; };
  for (const [who, long] of sides) it(`${who}: the seat's money does not pay for the way to the token's price: it gives up and leaves the market's price alone, says why, with the program's number; the next run brings all the money when the price is back`, async () => {
    const a = await thin(long), { s, w, x } = a, px = at(long, -300n), p = w.portfolio(a.t.account), had = p.capital + p.totalLockedMm, run = async (at: bigint, wait: number) => { const clock = setInterval(() => a.post(at, 3n), 60), said = await failed(s.go(wait)); clearInterval(clock); return said; };
    a.post(px, 3n); for (let i = 0; i < 2; i++) { const said = await run(px, 4_000); expect(said).toMatch(/still open: a close of it is asked on the chain at .* or better\. At the pushers' price, .*, this position has lost more than there is in the account/); expect(said).toMatch(/The program's last answer to that close: 10[78], /); expect(w.mark(x)).toBe(PRICE); }
    expect(await run(PRICE, 30_000)).toBe("it went through"); expect(w.exists(a.t.account)).toBe(false); expect(w.tokens(s.ata)).toBeGreaterThan(had - U / 100n);
  }, 60_000);
});
