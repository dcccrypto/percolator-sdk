/** Launcher, FeedRelay and RiskController as a page reads them: is this market ours, who made it, where is its pool. */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, type Connection } from "@solana/web3.js";
import { U, PRICE } from "./world.js";
import { LaunchWorld, haveAddons, type Launched } from "./launch-world.js";
import { CompanionClient, MktOff, closeMarket, companions, readMarketCreator, readRiskCfg, readRiskPool, resolveMarket, startWindDown, type CompanionDeployment } from "../../src/index.js";
import { ROOT_RENT, initRootIxs, parseRelayRoot } from "../../src/companions/feedrelay.js";
import { userMarketOf } from "../../src/companions/user-market.js";
import { recordsOf } from "../../src/companions/records.js";

const L = companions.launcher, F = companions.feedRelay, R = companions.riskController;
const KINDS = ["verified", "user"] as const;
type Kind = (typeof KINDS)[number];
const key = () => Keypair.generate().publicKey;
const make = (w: LaunchWorld, kind: Kind) => (kind === "verified" ? w.verified() : w.userMarket());
const find = async (w: LaunchWorld, x: Launched, deployment: CompanionDeployment = w.launchDeployment(), conn: Connection = w.connection()) => {
  const rows = await new CompanionClient(conn, deployment).findMarketRecord(x.market);
  expect(rows.map((r) => r.address.toBase58())).toEqual([x.record.toBase58()]);
  return rows[0];
};
/** not ours, and the page can say why */
const refused = async (w: LaunchWorld, x: Launched, why: RegExp, deployment?: CompanionDeployment) => {
  const r = await find(w, x, deployment);
  expect(r).toMatchObject({ kind: null, user: null });
  expect(r.why).toMatch(why);
};
/** run `f` with the account replaced, then put it back */
const withAccount = async (w: LaunchWorld, k: PublicKey, owner: PublicKey, data: Buffer, f: () => Promise<void>) => {
  const kept = (await w.connection().getAccountInfo(k))!;
  w.setData(k, owner, data);
  await f();
  w.setData(k, kept.owner, kept.data);
};
/** the market ends and another one is made at its address */
function remake(w: LaunchWorld, x: Launched) {
  const percolator = w.programs.percolator, market = x.market;
  w.warp(w.market(market).maxStaleness + 10n);
  w.send([startWindDown(percolator, { market }), resolveMarket(percolator, { market }), closeMarket(percolator, { market, rentTo: x.creator.publicKey })]).must();
  return w.addMarket("AGAIN", {}, PRICE, x.kp);
}
const patch = (w: LaunchWorld, k: PublicKey, f: (d: Buffer) => void) => { const d = w.data(k); f(d); w.setData(k, w.programs.percolator, d); };
const patch2 = (w: LaunchWorld, k: PublicKey, owner: PublicKey, f: (d: Buffer) => void) => { const d = w.data(k); f(d); w.setData(k, owner, d); };
const creatorArgs = (w: LaunchWorld, x: Launched) => ({ core: w.programs.percolator, dex: w.dex.publicKey, launcherProgram: w.addons.launcher, launcherCfgs: [w.lcfg.publicKey], market: x.market });
const poolArgs = (w: LaunchWorld, x: Launched) => ({ ...creatorArgs(w, x), riskProgram: w.addons.riskController, relayProgram: w.addons.feedRelay });
const cfgArgs = (w: LaunchWorld, x: Launched) => ({ core: w.programs.percolator, dex: w.dex.publicKey, riskProgram: w.addons.riskController, market: x.market, creator: x.creator.publicKey });

describe.skipIf(!haveAddons)("findMarketRecord", () => {
  it("a launched, activated market on a Pyth feed is verified", async () => {
    const w = new LaunchWorld(), x = w.verified(), r = await find(w, x);
    expect(r).toMatchObject({ kind: "verified", why: null, user: null, verdict: { ours: true, verified: true, listable: true } });
    expect(r.record.creator.equals(x.creator.publicKey)).toBe(true);
  });
  it("a market on a feed of ours is a user market, never verified", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), r = await find(w, x);
    expect(r).toMatchObject({ kind: "user", why: null, verdict: { listable: false, verified: false }, user: { halted: false, feed: { price: PRICE, paused: false, capUsd: 1_000_000n * U } } });
    expect(r.user!.relayCfg.equals(x.relayCfg)).toBe(true);
    expect(r.user!.feed.address.equals(x.source)).toBe(true);
  });
  for (const kind of KINDS) {
    it(`${kind}: the launcher cfg of another deployment is not ours`, async () => {
      const w = new LaunchWorld(), x = make(w, kind);
      await refused(w, x, /cfg/, { ...w.launchDeployment(), launcherCfgs: [key()] });
    });
    it(`${kind}: a market closed and made again is not the one of the record`, async () => {
      const w = new LaunchWorld(), x = make(w, kind);
      expect(remake(w, x).id).not.toBe(x.id);
      await refused(w, x, /identity mismatch|earlier market|marketId/);
    });
    it(`${kind}: a relay account of another program is not ours`, async () => {
      const w = new LaunchWorld(), x = make(w, kind);
      await withAccount(w, x.relayCfg, key(), w.data(x.relayCfg), () => refused(w, x, /./));
      expect((await find(w, x)).kind).toBe(kind);
    });
    it(`${kind}: it stays ${kind} while a new price lands before every read`, async () => {
      const w = new LaunchWorld(), x = make(w, kind), c = w.connection(), many = c.getMultipleAccountsInfo.bind(c);
      const conn = Object.assign(c, { getMultipleAccountsInfo: async (ks: PublicKey[]) => { if (ks.some((k) => k.equals(SYSVAR_CLOCK_PUBKEY))) { w.warp(3n); w.post(x, PRICE); } return many(ks); } });
      expect(await find(w, x, w.launchDeployment(), conn)).toMatchObject({ kind, why: null });
    });
  }
  it("a user market with no relay account yet is refused as not set up", async () => {
    const w = new LaunchWorld(), x = w.userMarket({ relay: false });
    await refused(w, x, /not set up/);
  });
  it("a relay account that InitRelay has not written is a refusal, not an error", async () => {
    const w = new LaunchWorld(), x = w.userMarket({ relay: false });
    w.setData(x.relayCfg, w.addons.feedRelay, Buffer.alloc(F.RELAY_CFG_SIZE));
    await refused(w, x, /./);
  });
  it("a verified market is not listed on accounts the launcher would refuse, and a strange account is a refusal, not a crash", async () => {
    const w = new LaunchWorld(), x = w.verified(), stranger = key(), lp = w.addons.launcher;
    const no = (k: PublicKey, owner: PublicKey, data: Buffer) => withAccount(w, k, owner, data, () => refused(w, x, /./));
    for (const k of [x.relayCfg, w.registry.publicKey, w.lcfg.publicKey]) await no(k, stranger, w.data(k));
    await no(w.lcfg.publicKey, lp, Buffer.alloc(L.LAUNCHER_CFG_SIZE, 7));
    expect((await find(w, x)).kind).toBe("verified");
  });
  for (const kind of KINDS) it(`${kind}: a launcher cfg of a version that the program refuses is not ours`, async () => {
    const w = new LaunchWorld(), x = make(w, kind), older = w.data(w.lcfg.publicKey);
    older[4]--;
    await withAccount(w, w.lcfg.publicKey, w.addons.launcher, older, () => refused(w, x, /./));
  });
});

describe.skipIf(!haveAddons)("who made the market, and its pool", () => {
  for (const kind of KINDS) it(`${kind}: the creator, the cfg and the pool come from the market's address alone`, async () => {
    const w = new LaunchWorld(), x = make(w, kind), conn = w.connection();
    const by = (await readMarketCreator(conn, creatorArgs(w, x)))!;
    expect([by.creator, by.record, by.oracleCfg].map(String)).toEqual([x.creator.publicKey, x.record, x.relayCfg].map(String));
    expect(by.oracleClass).toBe(1);
    const at = (await readRiskCfg(conn, cfgArgs(w, x)))!;
    expect(at.address.equals(x.keys.cfg)).toBe(true);
    expect(at.cfg.marketId).toBe(x.id);
    const pool = (await readRiskPool(conn, poolArgs(w, x)))!;
    const text = (o: object) => JSON.stringify(o);
    for (const [k, v] of Object.entries(x.keys)) expect(text({ [k]: pool[k as keyof typeof x.keys] as object }), k).toBe(text({ [k]: v as object }));
    // what it returns is what the builders take
    const t = await w.trader(5_000n * U);
    w.send(await companions.riskExit.buildTrade(conn, { ...pool, takerPortfolio: t.portfolio, takerOwner: t.kp.publicKey, buys: true, qty: U, limitPx: R.NO_LIMIT }), [t.kp]).must();
  });
  it("another launcher cfg, a market made again or one that pays somebody else: nothing is returned", async () => {
    const w = new LaunchWorld(), x = w.verified(), y = w.verified(), conn = w.connection();
    expect(await readMarketCreator(conn, { ...creatorArgs(w, x), launcherCfgs: [key()] })).toBeNull();
    expect(await readRiskPool(conn, { ...poolArgs(w, x), launcherCfgs: [key()] })).toBeNull();
    patch(w, y.market, (d) => key().toBuffer().copy(d, MktOff.rewardRecipient));
    expect(await readMarketCreator(conn, creatorArgs(w, y))).toBeNull();
    remake(w, x);
    expect(await readMarketCreator(conn, creatorArgs(w, x))).toBeNull();
    expect(await readRiskCfg(conn, cfgArgs(w, x))).toBeNull();
    expect(await readRiskPool(conn, poolArgs(w, x))).toBeNull();
  });
  it("no cfg of this creator, or only the empty account before InitRisk: null", async () => {
    const w = new LaunchWorld(), x = w.verified(), conn = w.connection(), creator = key();
    expect(await readRiskCfg(conn, { ...cfgArgs(w, x), creator })).toBeNull();
    w.setData(R.deriveRiskCfg(w.addons.riskController, x.market, creator)[0], w.addons.riskController, Buffer.alloc(R.RC_CFG_SIZE));
    expect(await readRiskCfg(conn, { ...cfgArgs(w, x), creator })).toBeNull();
  });
  it("a relay of the record that does not price the market is not offered as the pool's price proof", async () => {
    const w = new LaunchWorld(), x = w.userMarket(), y = w.userMarket(), conn = w.connection();
    await withAccount(w, x.relayCfg, w.addons.feedRelay, w.data(y.relayCfg), async () => { await expect(readRiskPool(conn, poolArgs(w, x))).rejects.toThrow(/does not price/); });
    await withAccount(w, x.relayCfg, key(), w.data(x.relayCfg), async () => expect((await readRiskPool(conn, poolArgs(w, x)))!.feedProof).toBeUndefined());
  });
});

describe.skipIf(!haveAddons)("a new FeedRelay", () => {
  for (const known of [true, false]) it(`gets its root even when somebody has sent lamports to the root's address first (${known ? "amount read" : "amount not read"})`, () => {
    const w = new LaunchWorld(), relay = w.load(`${process.env.LEAN_ADDON_ELF_DIR}/feed_relay.so`), [root] = F.deriveRelayRoot(relay), sent = 890_880n; // the least an empty account can hold
    w.fund(root, sent);
    expect(w.lamportsOf(root)).toBe(sent);
    w.send(initRootIxs(relay, { authority: w.admin.publicKey, registrar: key(), pythPushProg: key(), ownerPyth: key() }, known ? sent : 0n), [w.admin]).must();
    expect(parseRelayRoot(w.data(root)).entries).toEqual([]);
    expect(w.lamportsOf(root)).toBe(known ? ROOT_RENT : ROOT_RENT + sent);
  });
});

describe.skipIf(!haveAddons)("a user market is one of ours only when every account says so", () => {
  /** what userMarketOf is given for a real user market; each row changes one thing */
  async function given() {
    const w = new LaunchWorld(), x = w.userMarket(), c = w.connection();
    const read = async (k: PublicKey) => { const a = (await c.getAccountInfo(k))!; return { address: k, owner: a.owner, lamports: a.lamports, data: Buffer.from(a.data) }; };
    const source = await read(x.source);
    return {
      address: x.record, record: L.parseMarketRecord(w.data(x.record)), launcher: w.addons.launcher, launcherCfgs: [w.lcfg.publicKey], cfg: L.parseLauncherCfg(w.data(w.lcfg.publicKey)),
      market: { address: x.market, account: await read(x.market) }, relay: await read(x.relayCfg), feed: source,
    };
  }
  type Given = Awaited<ReturnType<typeof given>>;
  const flip = (b: Buffer, at: number) => { b[at] ^= 1; };
  const rows: [string, (a: Given) => void, RegExp][] = [
    ["its price is not the relay's", (a) => { a.record = { ...a.record, oracleClass: 0 }; }, /does not come from the feed relay/],
    ["the market is another program's", (a) => { a.market.account.owner = key(); }, /closed/],
    ["the market is of another dex", (a) => flip(a.market.account.data, MktOff.dex), /earlier market/],
    ["the record names another market number", (a) => { a.record = { ...a.record, marketId: a.record.marketId + 1n }; }, /earlier market/],
    ["the record names another market", (a) => { a.record = { ...a.record, market: key() }; }, /earlier market/],
    ["the fees go elsewhere", (a) => flip(a.market.account.data, MktOff.rewardRecipient), /pay its fees/],
    ["the margin is below that of a user market", (a) => { a.market.account.data.writeBigUInt64LE(100n, MktOff.imBps); }, /terms/],
    ["the relay reads another kind of source", (a) => { a.relay.data[5] = 1; }, /not the one of this market/],
    ["the relay is for another market", (a) => flip(a.relay.data, 232), /not the one of this market/],
    ["the relay is for another market number", (a) => flip(a.relay.data, 264), /not the one of this market/],
    ["the market is priced by somebody else", (a) => flip(a.market.account.data, MktOff.oracleAuth), /not the one of this market/],
  ];
  for (const [name, change, why] of rows) it(`not when ${name}`, async () => {
    const a = await given();
    expect(userMarketOf(a).ok).toBe(true);
    change(a);
    expect(userMarketOf(a)).toMatchObject({ ok: false, why: expect.stringMatching(why) });
  });
  it("a halted relay is told as halted", async () => {
    const a = await given(); a.relay.data[7] = 1;
    expect(userMarketOf(a)).toMatchObject({ ok: true, user: { halted: true } });
  });
  for (const [name, change] of [
    ["at another address", (a: Given) => { a.feed.address = key(); }], ["of another program", (a: Given) => { a.feed.owner = key(); }], ["that is no feed", (a: Given) => { a.feed.data.fill(0); }],
  ] as const) it(`a price account ${name} gives no price`, async () => {
    const a = await given(); change(a);
    expect(userMarketOf(a)).toMatchObject({ ok: true, user: { feed: { price: null } } });
  });
});

describe.skipIf(!haveAddons)("a node that lists or holds something else", () => {
  /** a node whose list of records is `rows`, whatever the chain holds */
  const listing = (w: LaunchWorld, rows: PublicKey[]) => Object.assign(w.connection(), { getProgramAccounts: async () => rows.map((pubkey) => ({ pubkey, account: {} })) }) as unknown as Connection;
  it("a record that is closed meanwhile is left out", async () => {
    const w = new LaunchWorld(), x = w.verified();
    expect(await new CompanionClient(listing(w, [key()]), w.launchDeployment()).findMarketRecord(x.market)).toEqual([]);
  });
  it("a record account of another program names no creator", async () => {
    const w = new LaunchWorld(), x = w.verified();
    w.setData(x.record, key(), w.data(x.record));
    expect(await readMarketCreator(listing(w, [x.record]), creatorArgs(w, x))).toBeNull();
  });
  for (const [what, at] of [["market", 40], ["market number", 104]] as const) it(`a record of another ${what} names no creator`, async () => {
    const w = new LaunchWorld(), x = w.verified();
    patch2(w, x.record, w.addons.launcher, (d) => { d[at] ^= 1; });
    expect(await readMarketCreator(listing(w, [x.record]), creatorArgs(w, x))).toBeNull();
  });
  it("a cfg account of another program is no pool", async () => {
    const w = new LaunchWorld(), x = w.verified();
    w.setData(x.keys.cfg, key(), w.data(x.keys.cfg));
    expect(await readRiskCfg(w.connection(), cfgArgs(w, x))).toBeNull();
  });
  it("a cfg bound to another Core is refused", async () => {
    const w = new LaunchWorld(), x = w.verified();
    patch2(w, x.keys.cfg, x.keys.program, (d) => { d[8] ^= 1; });
    await expect(readRiskCfg(w.connection(), cfgArgs(w, x))).rejects.toThrow(/bound to Core/);
  });
  it("a relay account that InitRelay has not written leaves the pool without a price proof", async () => {
    const w = new LaunchWorld(), x = w.userMarket();
    w.setData(x.relayCfg, w.addons.feedRelay, Buffer.alloc(F.RELAY_CFG_SIZE));
    expect((await readRiskPool(w.connection(), poolArgs(w, x)))!.feedProof).toBeUndefined();
  });
  it("only records of the Launcher for that market are listed", async () => {
    const w = new LaunchWorld(), x = w.verified(), y = w.verified(), lp = w.addons.launcher, record = w.data(x.record);
    const unmarked = Buffer.from(record); unmarked[0] ^= 1;
    w.setData(key(), lp, unmarked); w.setData(key(), lp, Buffer.concat([record, Buffer.alloc(1)]));
    expect((await recordsOf(w.connection(), lp, x.market)).map(String)).toEqual([String(x.record)]);
    expect((await recordsOf(w.connection(), lp, y.market)).map(String)).toEqual([String(y.record)]);
  });
});
