import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { classifyRiskCfgs, listRiskCfgs, surveyRiskCfgs, readMarketCreator, RISK_CFG_WARNING, companions } from "../../src/index.js";
import { CompanionFixtureConnection } from "../helpers/companions.js";

/**
 * Any wallet can InitRisk a second RiskController cfg for the same market (own lpAuth, own LP book). The canonical cfg of a launcher market is the one
 * whose lpAuth is the market creator recorded in the Launcher MarketRecord; every other cfg is non-canonical and a client must never trade on it.
 */
const k = () => Keypair.generate().publicKey;
const { riskController: RC, launcher } = companions;
const W = { percolator: k(), dex: k(), market: k(), creator: k(), mallory: k(), riskProg: k(), launcherProg: k(), launcherCfg: k() };

function cfgBytes(o: { market?: PublicKey; lpAuth: PublicKey; t0Slot: bigint; percolator?: PublicKey; dex?: PublicKey; v5?: boolean }): Buffer {
  const b = Buffer.alloc(o.v5 ? 536 : RC.RC_CFG_SIZE);
  b.writeUInt32LE(0x43524c50, 0); b[7] = o.v5 ? 5 : 6;
  (o.percolator ?? W.percolator).toBuffer().copy(b, 8); (o.dex ?? W.dex).toBuffer().copy(b, 40); (o.market ?? W.market).toBuffer().copy(b, 72);
  o.lpAuth.toBuffer().copy(b, 168); b.writeBigUInt64LE(o.t0Slot, 352);
  return b;
}
const entry = (o: Parameters<typeof cfgBytes>[0]) => ({ address: k(), cfg: RC.parseRiskCfg(cfgBytes(o)) });
const record = { creator: W.creator, market: W.market };
const classify = (cfgs: ReturnType<typeof entry>[], rec: { creator: PublicKey; market: PublicKey } | null = record) => classifyRiskCfgs({ market: W.market, cfgs, record: rec });

describe("classifyRiskCfgs (pure)", () => {
  it("0 cfgs: nothing to trade on, no warning", () => {
    const r = classify([]);
    expect([r.status, r.selected, r.canonical, r.warning, r.cfgs]).toEqual(["none", null, null, null, []]);
    expect(r.launcherMarket).toBe(true);
  });
  it("1 cfg whose lpAuth is the creator: canonical, selected, no warning", () => {
    const a = entry({ lpAuth: W.creator, t0Slot: 10n });
    const r = classify([a]);
    expect(r.status).toBe("canonical");
    expect(r.selected?.address.equals(a.address)).toBe(true);
    expect(r.canonical?.canonical).toBe(true);
    expect(r.nonCanonical).toEqual([]);
    expect(r.warning).toBeNull();
  });
  it("1 cfg whose lpAuth is NOT the creator (the creator never set one up): no canonical cfg, nothing selected, a plain warning, reason on the cfg", () => {
    const h = entry({ lpAuth: W.mallory, t0Slot: 10n });
    const r = classify([h]);
    expect(r.status).toBe("no-canonical");
    expect(r.selected).toBeNull();
    expect(r.canonical).toBeNull();
    expect(r.nonCanonical).toHaveLength(1);
    expect(r.nonCanonical[0].canonical).toBe(false);
    expect(r.nonCanonical[0].reason).toMatch(/not the market creator/i);
    expect(r.warning).toMatch(/risk controller/i);
  });
  it("2 cfgs, hostile created SECOND: the creator's is selected, the hostile one is listed as non-canonical, warning says another party also created one", () => {
    const good = entry({ lpAuth: W.creator, t0Slot: 10n }), bad = entry({ lpAuth: W.mallory, t0Slot: 20n });
    for (const order of [[good, bad], [bad, good]]) {
      const r = classify(order);
      expect(r.status).toBe("canonical-with-others");
      expect(r.selected?.address.equals(good.address)).toBe(true);
      expect(r.nonCanonical.map((c) => c.address.toBase58())).toEqual([bad.address.toBase58()]);
      expect(r.warning).toBe("Another party also created a risk controller for this market. Trading on the creator's one.");
    }
  });
  it("2 cfgs, hostile created FIRST (lower t0Slot): the hostile one is NOT preferred for being first", () => {
    const bad = entry({ lpAuth: W.mallory, t0Slot: 5n }), good = entry({ lpAuth: W.creator, t0Slot: 50n });
    const r = classify([bad, good]);
    expect(r.selected?.address.equals(good.address)).toBe(true);
    expect(r.cfgs[0].address.equals(good.address)).toBe(true); // canonical listed first
    expect(r.cfgs.map((c) => c.canonical)).toEqual([true, false]);
  });
  it("2 cfgs both by the creator: the earlier one (t0Slot) is canonical, the later is a duplicate and non-canonical", () => {
    const first = entry({ lpAuth: W.creator, t0Slot: 5n }), second = entry({ lpAuth: W.creator, t0Slot: 9n });
    const r = classify([second, first]);
    expect(r.selected?.address.equals(first.address)).toBe(true);
    expect(r.nonCanonical[0].reason).toMatch(/duplicate/i);
    expect(r.warning).not.toBeNull();
  });
  it("a cfg for another market is never part of the survey", () => {
    const other = entry({ lpAuth: W.creator, t0Slot: 1n, market: k() });
    const r = classify([other]);
    expect(r.cfgs).toEqual([]);
    expect(r.status).toBe("none");
  });
  it("B-1: a market with no launcher record: a cfg is selected only when the deployment lists it; an unlisted one (any wallet can create one on an RC build without the creator gate) is never selected", () => {
    const a = entry({ lpAuth: W.mallory, t0Slot: 1n }), b = entry({ lpAuth: W.creator, t0Slot: 2n });
    const unlisted = classifyRiskCfgs({ market: W.market, cfgs: [a], record: null });
    expect([unlisted.status, unlisted.launcherMarket, unlisted.selected, unlisted.warning]).toEqual(["untrusted", false, null, RISK_CFG_WARNING.untrusted]);
    expect(unlisted.cfgs[0].reason).toMatch(/does not list/);
    // even a cfg whose lpAuth is the real creator is not selectable without a record or a listing (lpAuth is free instruction data on the retired RC)
    expect(classifyRiskCfgs({ market: W.market, cfgs: [b], record: null }).selected).toBeNull();
    const one = classifyRiskCfgs({ market: W.market, cfgs: [a], record: null, trusted: [a.address] });
    expect([one.status, one.selected?.address.toBase58(), one.warning]).toEqual(["unverified", a.address.toBase58(), null]);
    const twoListed = classifyRiskCfgs({ market: W.market, cfgs: [a, b], record: null, trusted: [a.address, b.address] });
    expect([twoListed.status, twoListed.selected]).toEqual(["ambiguous", null]);
    expect(twoListed.warning).toMatch(/more than one risk controller/i);
    const oneOfTwo = classifyRiskCfgs({ market: W.market, cfgs: [a, b], record: null, trusted: [b.address] });
    expect([oneOfTwo.status, oneOfTwo.selected?.address.toBase58(), oneOfTwo.warning]).toEqual(["unverified", b.address.toBase58(), RISK_CFG_WARNING.others]);
  });
  it("B-1: `trusted` is ignored on a launcher market: the creator's record decides (a listed cfg of another LP authority is still not canonical)", () => {
    const mallory = entry({ lpAuth: W.mallory, t0Slot: 1n });
    const r = classifyRiskCfgs({ market: W.market, cfgs: [mallory], record, trusted: [mallory.address] });
    expect([r.status, r.selected, r.launcherMarket]).toEqual(["no-canonical", null, true]);
    const good = entry({ lpAuth: W.creator, t0Slot: 2n });
    const r2 = classifyRiskCfgs({ market: W.market, cfgs: [mallory, good], record, trusted: [] });
    expect([r2.status, r2.selected?.address.toBase58()]).toEqual(["canonical-with-others", good.address.toBase58()]);
  });
  it("a record of another market is not a record of this one", () => {
    const a = entry({ lpAuth: W.mallory, t0Slot: 1n });
    const r = classifyRiskCfgs({ market: W.market, cfgs: [a], record: { creator: W.creator, market: k() } });
    expect(r.launcherMarket).toBe(false);
  });
});

describe("listRiskCfgs / surveyRiskCfgs over a connection", () => {
  const recBytes = (o: { market: PublicKey; creator: PublicKey; cfg: PublicKey }) => {
    const b = Buffer.alloc(launcher.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = 1;
    o.cfg.toBuffer().copy(b, 8); o.market.toBuffer().copy(b, 40); o.creator.toBuffer().copy(b, 72); return b;
  };
  function conn(accts: { addr: PublicKey; owner: PublicKey; data: Buffer }[]) {
    return new CompanionFixtureConnection({ source: {} as never, e2e: {} as never, programs: {}, calls: [], accounts: Object.fromEntries(accts.map((a) => [a.addr.toBase58(), { owner: a.owner.toBase58(), data: a.data.toString("base64") }])) }).asConnection();
  }
  const A = { good: k(), bad: k(), badOld: k(), elsewhere: k(), rec: k(), fakeRec: k() };
  const accts = () => [
    { addr: A.bad, owner: W.riskProg, data: cfgBytes({ lpAuth: W.mallory, t0Slot: 1n }) },                // hostile, first
    { addr: A.good, owner: W.riskProg, data: cfgBytes({ lpAuth: W.creator, t0Slot: 2n }) },
    { addr: A.badOld, owner: W.riskProg, data: cfgBytes({ lpAuth: W.mallory, t0Slot: 3n, v5: true }) },     // a v8 (536 B) cfg
    { addr: A.elsewhere, owner: W.riskProg, data: cfgBytes({ lpAuth: W.creator, t0Slot: 4n, market: k() }) },
    { addr: A.rec, owner: W.launcherProg, data: recBytes({ market: W.market, creator: W.creator, cfg: W.launcherCfg }) },
  ];
  const deployment = { programs: { riskController: W.riskProg, launcher: W.launcherProg }, launcherCfgs: [W.launcherCfg] };
  const args = { deployment, market: W.market, percolator: W.percolator, dex: W.dex };
  it("listRiskCfgs finds every cfg bound to the market (both sizes) and nothing else", async () => {
    const got = await listRiskCfgs(conn(accts()), W.riskProg, W.market);
    expect(got.map((g) => g.address.toBase58()).sort()).toEqual([A.bad, A.good, A.badOld].map((x) => x.toBase58()).sort());
  });
  it("a cfg bound to another Core / dex is dropped when the caller says which Core / dex it trades on", async () => {
    const extra = { addr: k(), owner: W.riskProg, data: cfgBytes({ lpAuth: W.creator, t0Slot: 1n, percolator: k() }) };
    const r = await surveyRiskCfgs(conn([...accts(), extra]), args);
    expect(r.cfgs.map((c) => c.address.toBase58())).not.toContain(extra.addr.toBase58());
  });
  it("surveyRiskCfgs: launcher market with a hostile cfg created first and a v8 one: only the creator's is selected", async () => {
    const r = await surveyRiskCfgs(conn(accts()), args);
    expect(r.launcherMarket).toBe(true);
    expect(r.creator?.equals(W.creator)).toBe(true);
    expect(r.selected?.address.toBase58()).toBe(A.good.toBase58());
    expect(r.nonCanonical.map((c) => c.address.toBase58()).sort()).toEqual([A.bad, A.badOld].map((x) => x.toBase58()).sort());
    expect(r.status).toBe("canonical-with-others");
  });
  it("a record that does not belong to a canonical launcher cfg is ignored (the market then counts as having no creator record)", async () => {
    const r = await surveyRiskCfgs(conn(accts()), { ...args, deployment: { ...deployment, launcherCfgs: [k()] } });
    expect(r.launcherMarket).toBe(false);
    expect(r.selected).toBeNull(); // three cfgs, no creator record, none listed by the deployment: untrusted (B-1; was "ambiguous")
    expect(r.status).toBe("untrusted");
  });
  it("a record account owned by some other program is not a launcher record", async () => {
    const list = accts().map((a) => (a.addr === A.rec ? { ...a, owner: k() } : a));
    const r = await surveyRiskCfgs(conn(list), args);
    expect(r.launcherMarket).toBe(false);
  });
  it("a hostile RPC that returns a record owned by another program under the launcher query is not trusted (the owner is checked, not only the RPC filter)", async () => {
    const real = accts().find((a) => a.addr === A.rec)!;
    const liar = { getProgramAccounts: async (p: PublicKey) => p.equals(W.launcherProg)
      ? [{ pubkey: real.addr, account: { data: real.data, owner: k(), lamports: 1, executable: false, rentEpoch: 0 } }] : [] } as unknown as Connection;
    expect(await readMarketCreator(liar, W.launcherProg, W.market, [W.launcherCfg])).toBeNull();
    const honest = { getProgramAccounts: async (p: PublicKey) => p.equals(W.launcherProg)
      ? [{ pubkey: real.addr, account: { data: real.data, owner: W.launcherProg, lamports: 1, executable: false, rentEpoch: 0 } }] : [] } as unknown as Connection;
    expect((await readMarketCreator(honest, W.launcherProg, W.market, [W.launcherCfg]))?.creator.equals(W.creator)).toBe(true);
  });
  it("without a launcher program the survey cannot know the creator; only the deployment's listed cfgs are selectable (B-1)", async () => {
    const dep = { programs: { riskController: W.riskProg }, launcherCfgs: [] };
    const r = await surveyRiskCfgs(conn(accts()), { deployment: dep, market: W.market });
    expect(r.launcherMarket).toBe(false);
    expect(r.creator).toBeNull();
    expect(r.selected).toBeNull();
    const listed = await surveyRiskCfgs(conn(accts()), { deployment: dep, market: W.market, trusted: [A.good] });
    expect(listed.selected?.address.toBase58()).toBe(A.good.toBase58());
  });
  it("a deployment with a launcher but no canonical launcher cfg is refused (it could never attest a record); without a launcher program the creator is simply unknown", async () => {
    await expect(surveyRiskCfgs(conn(accts()), { ...args, deployment: { ...deployment, launcherCfgs: [] } })).rejects.toThrow(/no canonical launcher cfg/);
  });
  it("a deployment without a riskController program id is refused", async () => {
    await expect(surveyRiskCfgs(conn(accts()), { ...args, deployment: { programs: { launcher: W.launcherProg }, launcherCfgs: [W.launcherCfg] } })).rejects.toThrow(/no riskController/);
  });
  it("N1: cfgs under a retired / stranger RC id are never listed or classified canonical, even with lpAuth = creator", async () => {
    const retired = k();
    const strangerCfg = { addr: k(), owner: retired, data: cfgBytes({ lpAuth: W.creator, t0Slot: 0n }) };
    // the survey of the pinned RC does not see it ...
    const r = await surveyRiskCfgs(conn([...accts(), strangerCfg]), args);
    expect(r.cfgs.map((c) => c.address.toBase58())).not.toContain(strangerCfg.addr.toBase58());
    expect(r.selected?.address.toBase58()).toBe(A.good.toBase58());
    // ... and a hostile RPC that returns it under the pinned query anyway is filtered by its owner
    const liar = { getProgramAccounts: async (_p: PublicKey, _c?: unknown) => [{ pubkey: strangerCfg.addr, account: { data: strangerCfg.data, owner: retired, lamports: 1, executable: false, rentEpoch: 0 } }] } as unknown as Connection;
    expect(await listRiskCfgs(liar, W.riskProg, W.market)).toEqual([]);
    // a deployment that (wrongly) pinned the retired id would be the only way to see it: the id comes from the manifest, not from the call
    const r2 = await surveyRiskCfgs(conn([...accts(), strangerCfg]), { ...args, deployment: { ...deployment, programs: { ...deployment.programs, riskController: retired } } });
    expect(r2.cfgs.map((c) => c.address.toBase58())).toEqual([strangerCfg.addr.toBase58()]);
  });
});
