/**
 * Devnet is upgraded in place: Core, PushFeed, the RiskController and FeedRelay are replaced at their addresses, and the pools of users' markets that lie in the old, open dex stay there.
 * Whoever has a seat in one gets out with this package and the old manifest. LEAN_BEFORE_ELF_DIR: percolator.so and the add-ons that were there before.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { elf } from "../world.js";
import { ORDERS_DIR } from "../launch-world.js";
import { PRICE, U, buy, companions, failed, po, seated, setUp, type S } from "./r7-kit.js";
import { LeanClient, deploymentFromManifest } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
const OLD = process.env.LEAN_BEFORE_ELF_DIR ?? "";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const put = (w: S["w"], id: PublicKey, file: string) => {
  w.svm.addProgramFromFile(id.toBase58() as never, file); w.warp(1n);
  expect(w.data(PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0]).subarray(45).equals(readFileSync(file))).toBe(true);
};
/** the order of percolator-lean#103: PushFeed, every feed posts once, RiskController, FeedRelay, SetControl */
const upgrade = (s: S) => { const { w, x } = s, to = (id: PublicKey, name: string) => put(w, id, join(ORDERS_DIR, `${name}.so`)); put(w, w.programs.percolator, elf("percolator")); to(w.addons.pushFeed, "push_feed"); w.tick(x, PRICE); to(w.addons.riskController, "risk_controller"); to(w.addons.feedRelay, "feed_relay"); w.control().must(); w.tick(x, PRICE); };
const old = () => setUp("user", OLD, (w) => put(w, w.programs.percolator, join(OLD, "percolator.so")));

describe.skipIf(OLD === "")("a seat in the old, open dex after the upgrade", () => {
  for (const long of [true, false]) it(`${long ? "long" : "short"}: the quickstart closes it and brings the money back`, async () => {
    const s = old(), t = await seated(s), client = new LeanClient(s.conn, deploymentFromManifest(s.manifest)); expect((await client.getDex()).closed).toBe(false);
    expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: long, qty: U / 5n, worst: long ? buy.worst : (PRICE * 97n) / 100n })).toMatchObject({ filled: true });
    upgrade(s); expect(t.size()).toBe(U / 5n);
    expect(await failed(s.quick())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U); expect(await po.findSeats(s.conn, s.x.keys.program, s.me)).toEqual([]);
  });
  it("the price servers are away: a close is asked on the chain, anybody fills it, the money comes back", async () => {
    const s = old(), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy }); upgrade(s); s.desk.down.add(0).add(1).add(2);
    expect(await failed(s.go())).toMatch(/a close of it is asked on the chain/); s.w.tick(s.x, PRICE, 20n);
    s.w.send([po.fresh(s.x.keys, t.account), po.fresh(s.x.keys, s.x.keys.lpPortfolio), po.settleClose(s.x.keys, { seat: (await t.seat()).address, portfolio: t.account, relayCfg: s.x.relayCfg, price: s.x.source })]).must(); expect(t.size()).toBe(0n);
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
  });
  it("whoever made the pool takes his money out", async () => {
    const s = old(); upgrade(s); const client = new LeanClient(s.conn, deploymentFromManifest(s.manifest)), k = s.x.keys, me = s.x.creator.publicKey, { capital } = s.w.portfolio(k.lpPortfolio), to = s.w.tokenAccount(me, 0n);
    const { free } = (await client.getHealth(k.lpPortfolio))!; expect(free).toBe(capital);
    s.w.send([companions.riskController.lpWithdraw(k.program, { ...k, ...(await client.vaultAccounts()), lpAuth: me, destTok: to, tokenProgram: TOKEN_PROGRAM_ID, amount: free })], [s.x.creator]).must();
    expect(s.w.tokens(to)).toBe(free); expect(free).toBe(50_000n * U);
  });
});
