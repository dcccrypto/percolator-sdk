/** The pools of the InsuranceModule through LeanClient, against the real program: what is shown is what happens, and what cannot work says why. */
import { describe, expect, it } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import {
  MktOff, closeMarket, createInsReceiptAccount, deriveInsPool, insCloseReceipt, insDeposit, insInitPool, insRequestWithdraw, insWithdraw, parseInsPool, parseModuleInsReceipt, resolveMarket, startWindDown, type PoolKind,
} from "../../src/index.js";
import { PRICE, U, World, haveElfs } from "./world.js";

interface Holder { kp: Keypair; token: PublicKey; receipt: Keypair }
/** a market that names its pool; `other` false: the pool of the other kind is left out */
function pooled(kind: PoolKind, cooldown = 10n, delay = 20n, w = new World(), key = Keypair.generate(), symbol = "SOL") {
  const module = w.programs.insuranceModule, no = kind === "buffer" ? 1 : 0, pool = deriveInsPool(module, key.publicKey, cooldown, delay, no)[0];
  w.addMarket(symbol, { [kind === "buffer" ? "bufferAuth" : "insuranceAuth"]: pool, maxStaleness: 5_000n }, PRICE, key);
  w.send([insInitPool(module, { payer: w.payer.publicKey, market: key.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: w.programs.percolator, cooldownSlots: cooldown, withdrawDelaySlots: delay, poolKind: no })]).must();
  return { w, kind, market: key.publicKey, key, pool, at: { market: key.publicKey, kind } };
}
const holder = (w: World, money = 1_000n * U): Holder => { const kp = Keypair.generate(); w.fund(kp.publicKey); return { kp, token: w.tokenAccount(kp.publicKey, money), receipt: Keypair.generate() }; };
const put = async (p: ReturnType<typeof pooled>, h: Holder, amount: bigint, o: object = {}) =>
  p.w.send(await p.w.client.poolDeposit({ ...p.at, owner: h.kp.publicKey, sourceToken: h.token, receipt: h.receipt.publicKey, amount, ...o }), [h.kp, ...(p.w.exists(h.receipt.publicKey) ? [] : [h.receipt])]);
const own = (h: Holder) => ({ owner: h.kp.publicKey, receipt: h.receipt.publicKey });
/** what a loss or a payment of fees does to the money behind the pool */
const setMoney = (p: ReturnType<typeof pooled>, money: bigint, lent = 0n) => {
  const d = p.w.data(p.market), off = p.kind === "buffer" ? MktOff.buffer : MktOff.insurance, was = d.readBigUInt64LE(off), dex = p.w.data(p.w.vault);
  d.writeBigUInt64LE(money, off); if (lent) d.writeBigUInt64LE(lent, MktOff.insFronted); p.w.setData(p.market, p.w.programs.percolator, d);
  dex.writeBigUInt64LE(dex.readBigUInt64LE(64) + money - was, 64); // the vault's tokens follow
  const a = p.w.svm.getAccount(p.w.vault.toBase58() as never) as unknown as { programAddress: string }; p.w.setData(p.w.vault, new (p.market.constructor as typeof PublicKey)(a.programAddress), dex);
};

describe.skipIf(!haveElfs)("the pool behind a market", () => {
  for (const kind of ["buffer", "insurance"] as const) it(`${kind}: put in, wait, take out, close`, async () => {
    const p = pooled(kind), { w } = p, c = w.client, h = holder(w);
    const q = await c.previewPoolDeposit({ ...p.at, amount: 100n * U });
    expect([q.shares, q.minShares]).toEqual([100n * U - 1_000n, 99n * U - 990n]);
    const sol = w.lamportsOf(h.kp.publicKey);
    (await put(p, h, 100n * U, q)).must();
    let s = await c.getStake(h.receipt.publicKey);
    expect([s.receipt.shares, s.worth, s.pool.money, s.request, s.cooldownUntil]).toEqual([q.shares, 100n * U - 1_000n, 100n * U, null, w.slot + 10n]);
    expect((await c.findStakes({ ...p.at, owner: h.kp.publicKey })).map((x) => x.address.toBase58())).toEqual([h.receipt.publicKey.toBase58()]);
    const take = { ...own(h), destToken: h.token };
    await expect(c.poolWithdraw(take)).rejects.toThrow(/must be asked for 20 slots before/);
    w.send(await c.poolRequestWithdraw({ ...own(h), shares: 40n * U }), [h.kp]).must();
    await expect(c.poolRequestWithdraw(own(h))).rejects.toThrow(/asked for already/);
    s = await c.getStake(h.receipt.publicKey);
    expect(s.request).toEqual({ shares: 40n * U, most: 40n * U, unlockSlot: w.slot + 20n });
    await expect(c.poolWithdraw(take)).rejects.toThrow(/last deposit has to stay 10 more slots/);
    w.warp(10n); await expect(c.poolWithdraw(take)).rejects.toThrow(/opens in 10 more slots/);
    w.warp(10n); await expect(c.poolWithdraw({ ...take, shares: 41n * U })).rejects.toThrow(/40000000 shares were asked for/);
    w.send(await c.poolWithdraw(take), [h.kp]).must();
    expect(w.tokens(h.token)).toBe(940n * U);
    await expect(c.poolClose(own(h))).rejects.toThrow(/still holds/);
    w.send(await c.poolRequestWithdraw(own(h)), [h.kp]).must(); w.send(await c.poolCancelRequest(own(h)), [h.kp]).must();
    await expect(c.poolCancelRequest(own(h))).rejects.toThrow(/no withdrawal is asked for/);
    w.send(await c.poolRequestWithdraw(own(h)), [h.kp]).must(); w.warp(20n); w.send(await c.poolWithdraw(take), [h.kp]).must();
    w.send(await c.poolClose(own(h)), [h.kp]).must();
    expect([w.exists(h.receipt.publicKey), w.tokens(h.token), w.lamportsOf(h.kp.publicKey)]).toEqual([false, 1_000n * U - 1_000n, sol]);
  });

  it("the shares and the payout that were shown reach the program; a loss in between is refused, not taken", async () => {
    const p = pooled("buffer"), { w } = p, c = w.client, a = holder(w), b = holder(w); (await put(p, a, 100n * U)).must();
    const q = await c.previewPoolDeposit({ ...p.at, amount: 10n * U }), signed = await c.poolDeposit({ ...q, ...own(b), sourceToken: b.token });
    setMoney(p, 200n * U); // somebody pays fees in: a share costs twice as much now
    expect(w.send(signed, [b.kp, b.receipt]).code).toBe(510);
    await expect(put(p, b, 10n * U, q)).rejects.toThrow(/fewer than the 9900000 that were agreed to/);
    (await put(p, b, 10n * U)).must(); expect((await c.getStake(b.receipt.publicKey)).receipt.shares).toBe(5n * U);
    w.send(await c.poolRequestWithdraw(own(b)), [b.kp]).must(); w.warp(20n);
    const s = await c.getStake(b.receipt.publicKey), ixs = await c.poolWithdraw({ ...own(b), destToken: b.token, minPayout: s.request!.most });
    setMoney(p, 105n * U); expect(w.send(ixs, [b.kp]).code).toBe(515);
    await expect(c.poolWithdraw({ ...own(b), destToken: b.token, minPayout: s.request!.most })).rejects.toThrow(/pay 5000000 now, less than/);
    w.send(await c.poolWithdraw({ ...own(b), destToken: b.token }), [b.kp]).must(); expect(w.tokens(b.token)).toBe(995n * U);
  });

  it("what cannot be: said with its reason, and the program agrees", async () => {
    const p = pooled("buffer"), { w } = p, c = w.client, h = holder(w), bad = async (f: Promise<unknown>, why: RegExp) => expect(f).rejects.toThrow(why);
    await bad(c.getPool({ market: p.market, kind: "insurance" }), /has no insurance pool/);
    await bad(c.getPool({ market: p.market, kind: "both" as never }), /kind must be/);
    await bad(put(p, h, 1_000n), /first deposit must be more than 1000/);
    (await put(p, h, 100n * U)).must();
    const other = holder(w); await bad(c.poolDeposit({ ...p.at, owner: other.kp.publicKey, sourceToken: other.token, receipt: h.receipt.publicKey, amount: U }), /another pool or holder/);
    await bad(c.poolRequestWithdraw({ owner: other.kp.publicKey, receipt: h.receipt.publicKey }), /belongs to/);
    await bad(c.poolRequestWithdraw({ ...own(h), shares: 101n * U }), /holds 99999000 shares/);
    setMoney(p, 0n);
    await bad(put(p, h, U), /has lost everything/); await bad(c.poolRequestWithdraw(own(h)), /worth nothing/);
    const s = await c.getStake(h.receipt.publicKey); expect([s.worth, s.pool.closed]).toEqual([0n, "the pool has lost everything"]);
    w.send(await c.poolClose(own(h)), [h.kp]).must(); expect(w.exists(h.receipt.publicKey)).toBe(false);
  });

  it("insurance that is lent to winners counts for the request, not for the payout, and closes the pool for deposits", async () => {
    const p = pooled("insurance", 0n), { w } = p, c = w.client, h = holder(w); (await put(p, h, 100n * U)).must();
    setMoney(p, 60n * U, 40n * U);
    await expect(put(p, h, U)).rejects.toThrow(/lent to winners/);
    w.send(await c.poolRequestWithdraw(own(h)), [h.kp]).must(); w.warp(20n);
    const s = await c.getStake(h.receipt.publicKey); expect([s.pool.money, s.pool.cash, s.request!.most]).toEqual([100n * U, 60n * U, 100n * U - 1_000n]);
    // the loan comes back: less than the shares are worth is only taken by who says so
    await expect(c.poolWithdraw({ ...own(h), destToken: h.token })).rejects.toThrow(/worth 99999000, but only 59999400 is paid for them now: part of the insurance is lent/);
    w.send(await c.poolWithdraw({ ...own(h), destToken: h.token, minPayout: 59_999_400n }), [h.kp]).must(); expect(w.tokens(h.token)).toBe(960n * U - 600n);
  });

  it("a market that is ending or gone: nothing goes in; what is left comes out; a worthless receipt gives its rent back", async () => {
    const p = pooled("buffer", 0n, 1n), { w } = p, c = w.client, core = w.programs.percolator, h = holder(w); (await put(p, h, 100n * U)).must();
    w.warp(6_000n); w.send([startWindDown(core, { market: p.market })]).must();
    await expect(put(p, h, U)).rejects.toThrow(/market is ending/);
    w.send(await c.poolRequestWithdraw({ ...own(h), shares: 50n * U }), [h.kp]).must(); w.warp(1n); w.send(await c.poolWithdraw({ ...own(h), destToken: h.token }), [h.kp]).must();
    expect(w.tokens(h.token)).toBe(950n * U);
    setMoney(p, 0n); w.send([resolveMarket(core, { market: p.market }), closeMarket(core, { market: p.market, rentTo: w.admin.publicKey })]).must();
    await expect(c.getPool(p.at)).rejects.toThrow(/not found/);
    expect((await c.getStake(h.receipt.publicKey)).pool.closed).toBe("the market is closed");
    // and made again at its address, naming the pool of before
    const again = pooled.bind(null, "buffer", 0n, 1n, w, p.key, "SOL2"); expect(again).toThrow();
    await expect(c.getPool(p.at)).rejects.toThrow(/earlier market/); await expect(put(p, holder(w), U)).rejects.toThrow(/earlier market/);
    w.send(await c.poolClose(own(h)), [h.kp]).must(); expect(w.exists(h.receipt.publicKey)).toBe(false);
  });

  it("an authority that is no pool of this module is not shown as one", async () => {
    const w = new World(), wallet = w.addMarket("SOL", { bufferAuth: w.admin.publicKey }), c = w.client;
    await expect(c.getPool({ market: wallet.key, kind: "buffer" })).rejects.toThrow(/not an account of this deployment's InsuranceModule/);
    // a pool of the module that says it is this market's, at an address that it does not have
    const p = pooled("buffer", 10n, 20n, w, Keypair.generate(), "X"), fake = Keypair.generate().publicKey, d = w.data(p.pool), m = w.data(wallet.key);
    wallet.key.toBuffer().copy(d, 88); d.writeBigUInt64LE(wallet.id, 160); w.setData(fake, w.programs.insuranceModule, d); fake.toBuffer().copy(m, MktOff.bufferAuth); w.setData(wallet.key, w.programs.percolator, m);
    await expect(c.getPool({ market: wallet.key, kind: "buffer" })).rejects.toThrow(/not at the address of a pool/);
    const stranger = Keypair.generate().publicKey; w.setData(stranger, w.admin.publicKey, w.data(p.pool)); await expect(c.getStake(stranger)).rejects.toThrow(/InsuranceModule/);
  });

  it("random steps: the client says yes exactly when the program does, with the same numbers", async () => {
    let seed = Number(process.env.FUZZ_SEED ?? 7); const rnd = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((seed / 2_147_483_648) * n); };
    const rounds = Number(process.env.FUZZ_ROUNDS ?? 4); let landed = 0, refused = 0;
    for (let round = 0; round < rounds; round++) {
      const kind = round % 2 ? "insurance" : "buffer", p = pooled(kind, BigInt(rnd(3) * 7), BigInt(rnd(3) * 9)), { w } = p, c = w.client, hs = [0, 1, 2].map(() => holder(w));
      for (let i = 0; i < 60; i++) {
        const h = hs[rnd(3)], step = rnd(7), amount = BigInt(rnd(3) ? 1 + rnd(200 * 1e6) : 1 + rnd(3_000)), have = w.exists(h.receipt.publicKey);
        const cash = w.data(p.market).readBigUInt64LE(kind === "buffer" ? MktOff.buffer : MktOff.insurance), shares = have && rnd(2) ? 1n + (parseModuleInsReceipt(w.data(h.receipt.publicKey)).shares * BigInt(1 + rnd(100))) / 100n : undefined;
        if (step === 0) { setMoney(p, (cash * BigInt(rnd(200))) / 100n); continue; }
        if (step === 1) { w.warp(BigInt(1 + rnd(20))); continue; }
        const maxSlippageBps = 10_000n; // the client's own caution (nothing under its worth) is not the program's
        const run: Record<number, () => Promise<Parameters<World["send"]>[0]>> = {
          2: () => c.poolDeposit({ ...p.at, ...own(h), sourceToken: h.token, amount, maxSlippageBps }), 3: () => c.poolRequestWithdraw({ ...own(h), shares }), 4: () => c.poolWithdraw({ ...own(h), destToken: h.token, shares, maxSlippageBps }),
          5: () => c.poolCancelRequest(own(h)), 6: () => c.poolClose(own(h)),
        };
        if (!have && step !== 2) continue;
        const before = w.tokens(h.token), q = step === 2 ? await c.previewPoolDeposit({ ...p.at, amount, maxSlippageBps }).catch(() => null) : null, was = have ? parseModuleInsReceipt(w.data(h.receipt.publicKey)).shares : 0n;
        let ixs; try { ixs = await run[step](); } catch (e) {
          // the same step past the client: the program must refuse it too
          const a = { ...(await c.vaultAccounts()), pool: p.pool, ...own(h), market: p.market, percolatorProgram: w.programs.percolator }, r = have ? parseModuleInsReceipt(w.data(h.receipt.publicKey)) : null, m = w.programs.insuranceModule;
          const past = step === 2 ? insDeposit(m, { ...a, sourceToken: h.token, amount, minShares: 0n, freshReceipt: !have }) : step === 3 ? insRequestWithdraw(m, { ...a, shares: shares ?? r!.shares })
            : step === 4 ? insWithdraw(m, { ...a, destToken: h.token, shares: shares ?? r!.pendingWithdrawShares, minPayout: 1n, poolKind: kind === "buffer" ? 1 : 0 }) : step === 5 ? null /* a cancel of nothing changes nothing */ : insCloseReceipt(m, own(h));
          if (past) { refused++; expect(w.send([...(have ? [] : [createInsReceiptAccount(m, { payer: h.kp.publicKey, receipt: h.receipt.publicKey })]), past], [h.kp, ...(have ? [] : [h.receipt])]).ok, `round ${round} step ${i} (${step}): the program takes it, the client said ${e}`).toBe(false); }
          continue;
        }
        const r = w.send(ixs, [h.kp, ...(have ? [] : [h.receipt])]);
        if (!r.ok && step === 2 && amount > before) continue; // the holder has not that much
        expect(r.ok, `round ${round} step ${i} (${step}): ${r.logs.slice(-300)}`).toBe(true); landed++;
        if (q) expect(parseModuleInsReceipt(w.data(h.receipt.publicKey)).shares - was).toBe(q.shares);
      }
      expect(parseInsPool(w.data(p.pool)).totalShares).toBeGreaterThanOrEqual(0n);
    }
    expect(landed).toBeGreaterThan(rounds * 10); expect(refused).toBeGreaterThan(rounds * 3);
  });
});
