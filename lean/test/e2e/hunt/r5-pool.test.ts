/** each row states what a user may expect; a red row is a finding */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { closeMarket, createInsReceiptAccount, depositBuffer, explainLeanError, insDeposit, insInitPool, quotePayout, resolveMarket, startWindDown } from "../../../src/index.js";
import { U, World } from "../world.js";
import { holder, kinds, own, pooled, put, setMoney } from "./kit.js";
const why = async (f: () => Promise<unknown>) => { try { await f(); return null; } catch (e) { return String((e as Error).message); } };

describe("pool", () => {
  it("P1 insurance is lent for a while: poolWithdraw does not give the shares away under their worth without a word", async () => {
    const p = pooled("insurance", 0n), { w } = p, c = w.client, h = holder(w), k = holder(w); (await put(p, h, 100n * U)).must(); (await put(p, k, 100n * U)).must();
    w.send(await c.poolRequestWithdraw(own(h)), [h.kp]).must(); w.warp(20n);
    setMoney(p, 20n * U, 180n * U); // nothing is lost: 180 of the 200 are lent to winners and come back
    const s = await c.getStake(h.receipt.publicKey); console.log("P1 worth", s.worth, "quote", quotePayout(s));
    const e = await why(async () => w.send(await c.poolWithdraw({ ...own(h), destToken: h.token }), [h.kp]).must());
    const got = w.tokens(h.token) - 900n * U; setMoney(p, 190n * U, 0n); // the loan comes back (20 - 10 paid + 180)
    console.log("P1 got", got, "e", e, "the other holder now has", (await c.getStake(k.receipt.publicKey)).worth);
    expect(e !== null || got > 98n * U).toBe(true);
  });
  it("P2 fees doubled the pool after the request: the capped payout is not taken without a word", async () => {
    const p = pooled("buffer", 0n), { w } = p, c = w.client, h = holder(w); (await put(p, h, 100n * U)).must();
    w.send(await c.poolRequestWithdraw(own(h)), [h.kp]).must(); w.warp(20n); setMoney(p, 200n * U);
    const s = await c.getStake(h.receipt.publicKey); console.log("P2 worth", s.worth, "quote", quotePayout(s));
    const e = await why(async () => w.send(await c.poolWithdraw({ ...own(h), destToken: h.token }), [h.kp]).must());
    console.log("P2 got", w.tokens(h.token) - 900n * U, e); expect(e).not.toBeNull();
  });
  it("P3 a share is dear (all left, fees came in): the deposit that was quoted is worth what was put in, less 1 %", async () => {
    const p = pooled("buffer", 0n, 1n), { w } = p, c = w.client, a = holder(w), b = holder(w); (await put(p, a, 100n * U)).must();
    w.send(await c.poolRequestWithdraw(own(a)), [a.kp]).must(); w.warp(1n); w.send(await c.poolWithdraw({ ...own(a), destToken: a.token }), [a.kp]).must();
    // anybody (or the split of the fees) pays 5,000 into the buffer
    const f = holder(w, 5_000n * U); w.send([depositBuffer(w.programs.percolator, { ...(await c.vaultAccounts()), market: p.market, depositor: f.kp.publicKey, sourceToken: f.token, amount: 5_000n * U })], [f.kp]).must();
    const q = await why(async () => { const x = await c.previewPoolDeposit({ ...p.at, amount: 9n * U }); console.log("P3 quote", x); (await put(p, b, 9n * U, x)).must(); });
    if (q === null) { const s = await c.getStake(b.receipt.publicKey); console.log("P3 put 9000000, worth", s.worth); expect(s.worth).toBeGreaterThan(8_900_000n); }
  });
  it("P4 after a loss of nearly all: the quote says no where the program does", async () => {
    const p = pooled("buffer", 0n, 1n), { w } = p, c = w.client, a = holder(w, 1_000_000n * U), b = holder(w, 1_000_000n * U); (await put(p, a, 100_000n * U)).must(); setMoney(p, 1n);
    const e = await why(async () => console.log("P4 quote", await c.previewPoolDeposit({ ...p.at, amount: 1_000n * U }))), e2 = await why(async () => (await put(p, b, 1_000n * U)).must());
    const sent = w.send([createInsReceiptAccount(w.programs.insuranceModule, { payer: b.kp.publicKey, receipt: b.receipt.publicKey }), insDeposit(w.programs.insuranceModule, { ...(await c.vaultAccounts()), ...own(b), pool: p.pool, market: p.market, percolatorProgram: w.programs.percolator, sourceToken: b.token, amount: 1_000n * U, minShares: 1n, freshReceipt: true })], [b.kp, b.receipt]);
    console.log("P4", { e, e2, ok: sent.ok, code: sent.code, log: sent.logs.slice(0, 200) }); expect(e !== null).toBe(!sent.ok);
  });
  it("P4b total of shares past u64", async () => {
    const p = pooled("buffer", 0n, 1n), { w } = p, c = w.client, a = holder(w, 1_000_000n * U), b = holder(w, 1_000_000n * U); (await put(p, a, 100_000n * U)).must(); setMoney(p, 6n * U / 1000n);
    for (const amount of [1_000_000n * U]) { const q = await why(async () => console.log("P4b", await c.previewPoolDeposit({ ...p.at, amount }))); const r = await why(async () => (await put(p, b, amount)).must()); console.log("P4b", q, r?.slice(0, 200)); expect(q === null).toBe(r === null); }
  });
  it("P5 a list of receipts read while a deposit lands does not show more than there is", async () => {
    const p = pooled("buffer", 0n), { w } = p, a = holder(w), b = holder(w); (await put(p, a, 1n * U)).must();
    const conn = w.connection(), late = Object.assign({}, conn, { getProgramAccounts: async (...x: Parameters<typeof conn.getProgramAccounts>) => { (await put(p, b, 500n * U)).must(); return conn.getProgramAccounts(...x); } });
    const c = new (w.client.constructor as new (...x: unknown[]) => typeof w.client)(late, w.deployment()), [s] = await c.findStakes({ ...p.at, owner: b.kp.publicKey });
    console.log("P5 pool money", s.pool.money, "worth", s.worth, "shares", s.receipt.shares, "of", s.pool.pool.totalShares); expect(s.worth).toBeLessThanOrEqual(501n * U);
  });
  it("P6 the market is closed: the holder still finds the receipt", async () => {
    const p = pooled("buffer", 0n, 1n), { w } = p, c = w.client, core = w.programs.percolator, h = holder(w); (await put(p, h, 100n * U)).must();
    setMoney(p, 0n); w.warp(6_000n); w.send([startWindDown(core, { market: p.market }), resolveMarket(core, { market: p.market }), closeMarket(core, { market: p.market, rentTo: w.admin.publicKey })]).must();
    const e = await why(async () => expect((await c.findStakes({ ...p.at, owner: h.kp.publicKey })).length).toBe(1)); console.log("P6", e); expect(e).toBeNull();
  });
  it("P7 control: there is no pool that the market does not name", async () => {
    const p = pooled("buffer", 0n, 1n), { w } = p, m = w.programs.insuranceModule;
    const r = w.send([insInitPool(m, { payer: w.payer.publicKey, market: p.market, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: w.programs.percolator, cooldownSlots: 0n, withdrawDelaySlots: 0n, poolKind: 1 })]);
    expect([r.ok, r.code]).toEqual([false, 506]); // the program makes no such pool
  });
  it("P8 refusals of the InsuranceModule have a name and words", async () => {
    const p = pooled("buffer", 10n, 20n), { w } = p, c = w.client, h = holder(w), core = w.programs.percolator, out: string[] = [], say = (r: ReturnType<typeof w.send>) => { const x = explainLeanError(kinds(w), r.logs.split("\n")); out.push(x.line); return x; };
    (await put(p, h, 100n * U)).must();
    const b = holder(w), ixs = await c.poolDeposit({ ...p.at, ...own(b), sourceToken: b.token, amount: U }), q = await c.previewPoolDeposit({ ...p.at, amount: U }), dear = await c.poolDeposit({ ...q, ...own(b), sourceToken: b.token });
    setMoney(p, 200n * U); say(w.send(dear, [b.kp, b.receipt])); setMoney(p, 100n * U);
    w.warp(6_000n); w.send([startWindDown(core, { market: p.market })]).must(); // anybody, between the click and the block
    const x = say(w.send(ixs, [b.kp, b.receipt])); console.log("P8", out); expect(x.name).toBe("invalidStatus"); expect(x.help).not.toBe("");
  });
  it("P9 an order that is refused for sure is not handed out (CHANGELOG: each throws with the reason when the program would refuse)", async () => {
    const p = pooled("buffer", 0n, 1n), { w } = p, c = w.client, a = holder(w); (await put(p, a, 100n * U)).must();
    const b = holder(w), q = await c.previewPoolDeposit({ ...p.at, amount: 10n * U }); setMoney(p, 200n * U);
    const e = await why(async () => { const r = await put(p, b, 10n * U, q); console.log("P9 deposit built, program:", r.code); });
    w.send(await c.poolRequestWithdraw(own(a)), [a.kp]).must(); w.warp(1n); setMoney(p, 100n * U);
    const e2 = await why(async () => { const r = w.send(await c.poolWithdraw({ ...own(a), destToken: a.token, minPayout: 190n * U }), [a.kp]); console.log("P9 withdraw built, program:", r.code); });
    expect([e !== null, e2 !== null]).toEqual([true, true]);
  });
});
describe("a holder's receipts", () => {
  it("only those of this Core and dex, and of the market and kind that are asked for", async () => {
    const p = pooled("buffer", 0n), q = pooled("insurance", 0n, 20n, p.w, Keypair.generate(), "OTHER"), { w } = p, h = holder(w); (await put(p, h, 5n * U)).must();
    const second = { ...h, receipt: Keypair.generate() }; (await put(q, second, 6n * U)).must();
    const owner = h.kp.publicKey, found = async (o: object, c = w.client) => (await c.findStakes({ owner, ...o })).map((s) => s.pool.kind).sort();
    expect(await found({})).toEqual(["buffer", "insurance"]);
    expect([await found({ market: p.market }), await found({ market: q.market }), await found({ kind: "buffer" }), await found({ kind: "insurance" }), await found({ market: p.market, kind: "insurance" })]).toEqual([["buffer"], ["insurance"], ["buffer"], ["insurance"], []]);
    const d = w.deployment(), other = Keypair.generate().publicKey, client = (x: object) => new (w.client.constructor as new (...x: unknown[]) => typeof w.client)(w.connection(), { ...d, ...x });
    expect([await found({}, client({ dex: other })), await found({}, client({ programs: { ...d.programs, percolator: other } }))]).toEqual([[], []]);
  });
});
