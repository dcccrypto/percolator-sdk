/** A protection the caller gives must reach the program, and none may be left open by leaving an argument out. (LeanClient's own: test/e2e/limits.test.ts) */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions, insDeposit, insWithdraw, propAmmUpdate } from "../../src/index.js";
import { coveredOf } from "../../src/companions/risk-exit.js";
import { splitLadder } from "../../src/companions/risk-exit-fallback.js";

const { riskController: rc, riskExit, riskExitFallback: fallback } = companions;
const key = () => Keypair.generate().publicKey;
const U = 1_000_000n;

describe("an order against a RiskController pool", () => {
  const a = { program: key(), cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key(), takerPortfolio: key(), takerOwner: key(), qty: U, riskCfg: { version: rc.RC_CFG_VERSION },
    m: { marketId: 1n } as never, taker: { legs: [] } as never, rec: null, buys: true, feedProof: { relayCfg: key(), feed: key() } };
  const build = (o: object) => riskExit.orderIxs({ ...a, ...o });
  const limitWord = (ixs: { data: Buffer }[]) => ixs.at(-1)!.data.readBigUInt64LE(16);
  it("opening without a limit throws", () => {
    for (const o of [{}, { reduceOnly: false }, { limitPx: 0n }, { reduceOnly: true, limitPx: 0n }]) expect(() => build(o)).toThrow(/limitPx/);
  });
  it('a limit, or "no limit" said, or a reduce-only order, builds', () => {
    expect([{ limitPx: 123n }, { limitPx: rc.NO_LIMIT }, { reduceOnly: true }, { reduceOnly: true, limitPx: 5n }].map((o) => limitWord(build(o)))).toEqual([123n, 0n, 0n, 5n]);
  });
  it("an order that can open names the price accounts, and the check stands right before it", () => {
    expect(() => build({ limitPx: 1n, feedProof: undefined })).toThrow(/feedProof/);
    expect(build({ limitPx: 1n }).map((ix) => ix.data[0])).toEqual([9, 1]);
  });
  /** a portfolio with a long of 10 in this market, and the taker's record that covers all of it */
  const holds = (others = 0) => ({
    m: { marketId: 1n, oiLong: 10n * U, oiShort: 10n * U, rawBasisLong: 10n * U, rawBasisShort: 10n * U },
    taker: { legs: [{ market: a.market, marketId: 1n, side: 1, sideName: "long", rawBasis: 10n * U }, ...Array.from({ length: others }, () => ({ market: key(), marketId: 2n, side: 1, sideName: "long", rawBasis: 1n }))] },
  });
  const record = () => { const data = Buffer.alloc(rc.REC_SIZE); data.writeUInt32LE(0x54524c50, 0); data[5] = 1; data.writeBigUInt64LE(10n * U, 8); return { owner: a.program, data, lamports: 1 }; };
  const close = (o: object) => build({ ...holds(), rec: record(), buys: false, reduceOnly: true, ...o });
  it("only a reducing order of the other side goes without the price check", () => {
    expect(close({ feedProof: undefined }).length).toBe(1);
    expect(() => close({ feedProof: undefined, buys: true })).toThrow(/feedProof/);
    expect(() => close({ feedProof: undefined, reduceOnly: false, limitPx: 1n })).toThrow(/feedProof/);
  });
  it("a close that no record covers goes with the price check", () => {
    expect(() => close({ rec: null, feedProof: undefined })).toThrow(/feedProof/);
  });
  it("a taker with places in other markets is refreshed first", () => {
    expect(close({ ...holds(1), rec: record() }).length).toBe(2);
  });
  it("the state of the record's address has to be given", () => { expect(() => build({ limitPx: 1n, rec: undefined })).toThrow(/record/); });
});

describe("InsuranceModule builders", () => {
  const module = key();
  const a = { dex: key(), mint: key(), vault: key(), pool: key(), receipt: key(), owner: key(), market: key(), percolatorProgram: key() };
  it("a deposit names its least shares", () => {
    const dep = (o: object) => insDeposit(module, { ...a, sourceToken: key(), amount: 100n, ...o } as never);
    expect(() => dep({})).toThrow(/minShares/);
    expect(dep({ minShares: 0n }).data.readBigUInt64LE(9)).toBe(0n);
    expect(dep({ minShares: 7n }).data.readBigUInt64LE(9)).toBe(7n);
  });
  it("a withdrawal asks for at least 1: the program refuses 0", () => {
    const wd = (o: object) => insWithdraw(module, { ...a, destToken: key(), shares: 100n, ...o } as never);
    expect(() => wd({})).toThrow(/minPayout/);
    expect(() => wd({ minPayout: 0n })).toThrow(/minPayout/);
    expect(wd({ minPayout: 1n }).data.readBigUInt64LE(9)).toBe(1n);
  });
});

describe("PropAmm settings", () => {
  it("an update that does not say whether the maker is paused throws", () => {
    const a = { ctx: key(), owner: key(), halfSpreadBps: 1n, impactBps: 1n, maxFillQty: U };
    expect(() => propAmmUpdate(key(), a as never)).toThrow(/paused/);
    expect([true, false].map((paused) => propAmmUpdate(key(), { ...a, paused }).data[1])).toEqual([1, 0]);
  });
});

describe("what a record covers", () => {
  const m = { oiLong: 1n, oiShort: 1n, rawBasisLong: 10n, rawBasisShort: 10n } as never, leg = (sideName: "long" | "short") => ({ sideName, rawBasis: 10n }) as never;
  it("nothing of a position of the other side", () => { expect(coveredOf(m, leg("short"), { isLong: true, mag: 10n })).toBe(0n); });
  it("a part stays below the last contract, which takes all units with it", () => {
    const cut = { oiLong: 20n, oiShort: 0n, rawBasisLong: 10n, rawBasisShort: 0n } as never;
    expect(coveredOf(cut, leg("long"), { isLong: true, mag: 9n })).toBe(9n);
  });
});

describe("closing in pieces, on a chain that answers as told", () => {
  const ix = [{}] as never;
  /** `sends`: what each order that is sent gets; `legs`: the leg before and after each landed order */
  function chain(sends: (number | null | "ok")[], o: { leg?: bigint; after?: bigint; rest?: bigint; empty?: boolean; failBuild?: boolean; worth?: bigint; steps?: { op: string }[] } = {}) {
    let held = o.leg ?? 100n, sent = 0;
    const asked: bigint[] = [];
    return {
      asked, sent: () => sent,
      deps: {
        build: async (q: bigint) => { if (o.failBuild) throw new Error("cannot"); asked.push(q); return { steps: o.steps ?? [], ixs: o.empty ? [] : ix, rest: o.rest }; },
        send: async () => { const r = sends[sent++] ?? 107; if (r !== "ok") return { landed: false, code: r }; held = o.after ?? held; return { landed: true, code: null }; },
        legQty: async () => held, pause: async () => {}, ...(o.worth === undefined ? {} : { worthQty: async () => o.worth! }),
      },
    };
  }
  const run = (c: ReturnType<typeof chain>) => fallback.exitWithSplitFallback(c.deps);
  it("108 is answered with pieces as 107 is", async () => {
    const c = chain([108]);
    expect((await run(c)).stop).toBe("refused");
    expect(c.sent()).toBe(5);
  });
  it("another refusal of the full close ends it", async () => {
    const c = chain([5]);
    expect([(await run(c)).stop, c.sent()]).toEqual(["other", 1]);
  });
  it("another refusal of a piece ends it", async () => {
    const c = chain([107, 5]);
    expect([(await run(c)).stop, c.sent()]).toEqual(["other", 2]);
  });
  it("pieces that are all refused are tried once each", async () => {
    const c = chain([]);
    expect([(await run(c)).stop, c.sent()]).toEqual(["refused", 5]);
  });
  it("pieces are cut from what the leg is worth", async () => {
    const c = chain([], { worth: 10n });
    await run(c);
    expect(c.asked.slice(1)).toEqual([9n, 5n, 2n, 1n]);
  });
  it("a piece is below the leg and at least 1", () => {
    expect([splitLadder(1n), splitLadder(2n)]).toEqual([[], [1n]]);
  });
  it("a flat leg is not closed", async () => {
    const c = chain([], { leg: 0n });
    expect([(await run(c)).stop, c.asked.length]).toEqual(["flat", 0]);
  });
  it("no instructions: there was nothing to exit, and nothing is sent", async () => {
    const c = chain([], { empty: true });
    expect([(await run(c)).stop, c.sent()]).toEqual(["nothing-to-exit", 0]);
  });
  it("a first close that cannot be built is the caller's error", async () => {
    await expect(run(chain([], { failBuild: true }))).rejects.toThrow("cannot");
  });
  it("a leg that is gone after a refusal is flat", async () => {
    let n = 0;
    const out = await fallback.exitWithSplitFallback({ build: async () => ({ steps: [], ixs: ix }), send: async () => ({ landed: false, code: 5 }), legQty: async () => (n++ ? 0n : 100n), pause: async () => {} });
    expect([out.stop, out.flat]).toEqual(["flat", true]);
  });
  for (const [name, sends] of [["full close", ["ok"]], ["piece", [107, "ok"]]] as const) it(`after a landed ${name} that the node does not show, nothing more is sent`, async () => {
    const c = chain([...sends], { rest: 1n });
    expect([(await run(c)).stop, c.sent()]).toEqual(["unseen", sends.length]);
  });
  it("an order that ends a market is not sent, unless the caller said so", async () => {
    const steps = [{ op: "refresh" }, { op: "windDown" }], no = chain(["ok"], { steps }), yes = chain(["ok"], { steps, rest: 0n });
    expect([(await run(no)).stop, no.sent()]).toEqual(["needs-wind-down", 0]);
    expect([(await fallback.exitWithSplitFallback({ ...yes.deps, windDown: true })).stop, yes.sent()]).toEqual(["flat", 1]);
  });
  it("nor is a piece that ends one", async () => {
    const c = chain([107]), build = async (q: bigint) => ({ ...(await c.deps.build(q)), steps: q < 100n ? [{ op: "windDown" }] : [] });
    expect([(await fallback.exitWithSplitFallback({ ...c.deps, build })).stop, c.sent()]).toEqual(["needs-wind-down", 1]);
  });
  it("a builder that keeps the steps to itself is refused: they may end a market", async () => {
    const c = chain(["ok"]);
    await expect(fallback.exitWithSplitFallback({ ...c.deps, build: async () => ({ ixs: ix }) as never })).rejects.toThrow(/steps/);
    expect(c.sent()).toBe(0);
  });
  it("a close that leaves no rest is done, whatever the node says", async () => {
    expect((await run(chain(["ok"], { rest: 0n }))).flat).toBe(true);
  });
});
