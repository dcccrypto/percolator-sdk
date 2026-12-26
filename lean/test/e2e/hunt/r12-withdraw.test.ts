/** What a seat can take out: `seatWithdrawable` against the compiled program, at random positions, prices, ceilings and risk reports. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PRICE, U, buy, po, seated, setUp, type S } from "./r7-kit.js";
import { jump } from "./jump.js";
import { MktOff, STATUS } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
const rng = (n: number) => () => ((n = (n * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
const cfgSet = (s: S, rows: [number, bigint][]) => { const b = s.w.data(s.x.keys.cfg); for (const [at, v] of rows) b.writeBigUInt64LE(v, at); s.w.setData(s.x.keys.cfg, s.x.keys.program, b); };
const CEIL = 360, REP_CAP = 392, REP_SLOT = 416, TTL = 424;

describe("seatWithdrawable: that much goes out, and not one more", () => {
  for (const kind of ["user", "verified"] as const) it(`${kind} market`, async () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed * 7919), s = setUp(kind), t = await seated(s), core = s.w.client, seat = { pool: s.x.keys, portfolio: t.account, address: (await t.seat()).address }, buys = r() < 0.5;
      const qty = seed % 6 ? U / 10n + BigInt(Math.floor(r() * Number(U))) : (13n * U) / 10n;
      expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys, qty, worst: buys ? buy.worst : (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
      jump(s, (PRICE * BigInt(970 + Math.floor(r() * 60))) / 1000n);
      const ceil = BigInt(100 + Math.floor(r() * (seed % 3 ? 1900 : 40))), cap = BigInt(100 + Math.floor(r() * (seed % 2 ? 150 : 1200))), report = Math.floor(r() * 6); // none, fresh, its last slot, one past it, one from later, one without a ceiling
      cfgSet(s, [[CEIL, ceil], ...(report ? [[REP_CAP, report === 5 ? 0n : cap], [TTL, 50n], [REP_SLOT, s.w.slot - [0n, 5n, 50n, 51n, -1n, 5n][report]]] as [number, bigint][] : [])]);
      const side = r() < 0.4, ending = r() < 0.2, d = s.w.data(s.x.market); // a side that lost a part of its contracts to a takeover of a broke account; a market that winds down
      if (side) for (const o of [MktOff.rawBasisLong, MktOff.rawBasisShort]) d.writeBigUInt64LE((d.readBigUInt64LE(o) * BigInt(101 + Math.floor(r() * 80))) / 100n, o);
      if (ending) d.writeUInt8(STATUS.WINDDOWN, MktOff.status);
      s.w.setData(s.x.market, s.w.programs.percolator, d);
      const taken = seed % 4 === 1; // the pool closes the seat now, with or without a wish of the owner beside it: that changes nothing here
      if (taken) { const q = s.w.data(seat.address); q[6] = 2; q.writeBigUInt64LE(seed % 8 === 1 ? po.ALL : 0n, 112); s.w.setData(seat.address, s.x.keys.program, q); }
      const { amount, reason } = await po.seatWithdrawable(s.conn, seat), most = (await core.getWithdrawable(t.account)).amount, va = await core.vaultAccounts();
      const out = (a: bigint) => s.w.send(po.seatWithdraw(s.x.keys, { ...va, wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: a }), [s.wallet]);
      const at = `${kind} ${seed}: ${buys ? "long" : "short"} ${qty}, ceiling ${ceil}, report ${report} ${cap}, side ${side}, ending ${ending}, taken ${taken}, amount ${amount} of ${most}`, over = out(amount + 1n);
      expect(over.ok, at).toBe(false); expect(amount, at).toBeLessThanOrEqual(most); expect(reason === null, at).toBe(amount > 0n);
      if (amount < most) expect(over.code, at).toBe(1025);
      if (amount > 0n) out(amount).must();
      seen.add(amount < most ? (amount > 0n ? "pool" : "nothing") : "core").add(`report ${report}`).add(side ? "side" : "").add(ending ? "ending" : "").add(taken && amount > 0n && amount < most ? "taken" : "");
    }
    expect([...seen].sort()).toEqual(expect.arrayContaining(["core", "nothing", "pool", "report 0", "report 1", "report 2", "report 3", "report 4", "report 5", "side", "ending", "taken"]));
  });
  it("the price is too old for Core: nothing, with Core's reason", async () => {
    const s = setUp(), t = await seated(s), seat = { pool: s.x.keys, portfolio: t.account, address: (await t.seat()).address };
    await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); s.w.warp(s.w.market(s.x.market).maxStaleness + 1n);
    expect(await po.seatWithdrawable(s.conn, seat)).toEqual({ amount: 0n, reason: expect.stringMatching(/too old/) });
  });
  it("without a position everything; while a close is asked nothing, with the reason", async () => {
    const s = setUp(), t = await seated(s), seat = { pool: s.x.keys, portfolio: t.account, address: (await t.seat()).address };
    expect(await po.seatWithdrawable(s.conn, seat)).toEqual({ amount: 100n * U, reason: null });
    await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    s.w.send([po.askClose(s.x.keys, { seat: seat.address, signer: s.me, qty: po.ALL })], [s.wallet]).must();
    expect(await po.seatWithdrawable(s.conn, seat)).toEqual({ amount: 0n, reason: expect.stringMatching(/dropClose/) });
    await expect(po.seatWithdrawable(s.conn, { ...seat, address: Keypair.generate().publicKey })).rejects.toThrow("no such seat in this pool");
    await expect(po.seatWithdrawable(s.conn, { ...seat, pool: { ...s.x.keys, program: s.x.keys.percolator } })).rejects.toThrow("no such seat in this pool");
  });
});
