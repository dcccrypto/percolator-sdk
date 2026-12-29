/** README, "A trade, call by call": its calls in its order and nothing else, on the programs. And a wish that is over; the sentences one by one, on both kinds of market: r39. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { CompanionClient, LeanClient, companionsFromManifest, deploymentFromManifest, sendIxs } from "../../../src/index.js";
import { haveOrders } from "../launch-world.js";
import { U, buy, po as poolOrders, seated, setUp, still } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.skipIf(!haveOrders)("README", () => {
  for (const kind of ["verified", "user"] as const) for (const buys of [true, false]) it(`${kind} market, ${buys ? "a long" : "a short"}: from a wallet with 100 USDC to a closed seat with the money back`, async () => {
    const s = setUp(kind), { conn: connection, wallet, me, ata, manifest } = s, client = new LeanClient(connection, deploymentFromManifest(manifest)), addons = new CompanionClient(connection, companionsFromManifest(manifest));
    const { address, market: { markPrice, statusName } } = await client.getMarket("COIN"), pool = (await addons.getRiskPool(address, client.coreKeys))!; expect(statusName).toBe("Active");
    const mine = () => poolOrders.findSeats(connection, addons.programs.riskController!, me); expect(await mine()).toEqual([]);
    const key = Keypair.generate(), portfolio = key.publicKey; await sendIxs(connection, wallet, [...poolOrders.newSeatIxs(pool, { wallet: me, portfolio }), ...(await client.deposit({ portfolio, depositor: me, sourceToken: ata, amount: 100n * U }))], [key]);
    const [seat] = await mine(); expect(seat.portfolio.equals(portfolio)).toBe(true); expect(s.w.tokens(ata)).toBe(0n);
    const servers = await poolOrders.OrderServers.connect(addons.deployment.orderServers, pool); expect((await servers.look()).prices).toHaveLength(3);
    const costBps = pool.riskCfg.spreadBps + pool.riskCfg.utilMaxBps, { ORDER_GAP } = poolOrders;
    const worst = buys ? (markPrice * (10_000n + ORDER_GAP) * (10_000n + costBps)) / 100_000_000n : (markPrice * (10_000n - ORDER_GAP) * (10_000n - costBps)) / 100_000_000n;
    expect(await servers.send(connection, { wallet: me, key: wallet, buys, qty: U / 5n, worst })).toMatchObject({ filled: true });
    const [position] = await client.getPositions(portfolio); expect([position.side, position.size]).toEqual([buys ? "long" : "short", U / 5n]); expect((await client.getHealth(portfolio)).equity).toBeGreaterThan(99n * U);
    const slots = setInterval(() => s.w.warp(4n), 200), no = await servers.send(connection, { wallet: me, key: wallet, buys: !buys, qty: poolOrders.ALL, reduceOnly: true, worst: buys ? markPrice * 2n : 1n }); clearInterval(slots); // a limit that cannot be met: nothing is lost
    expect(no.filled).toBe(false); expect((await client.getPositions(portfolio))[0].size).toBe(U / 5n); s.w.tick(s.x, s.w.mark(s.x));
    expect(await servers.send(connection, { wallet: me, key: wallet, buys: !buys, qty: poolOrders.ALL, reduceOnly: true, worst: (markPrice * (buys ? 95n : 105n)) / 100n })).toMatchObject({ filled: true }); servers.close();
    const holds = (await client.getPortfolio(portfolio))!.legs.length > 0, { amount } = await poolOrders.seatWithdrawable(connection, seat);
    await sendIxs(connection, wallet, poolOrders.seatWithdraw(pool, { ...(await client.vaultAccounts()), wallet: me, portfolio, holds, dest: ata, tokenProgram: TOKEN_PROGRAM_ID, amount }));
    expect(s.w.tokens(ata)).toBe(amount); expect(amount).toBeGreaterThan(99n * U + U / 2n); await sendIxs(connection, wallet, [poolOrders.closeSeat(pool, { wallet: me, portfolio })]); expect(await mine()).toEqual([]); expect(s.w.exists(portfolio)).toBe(false);
  });
  it("on a user's market: a wish that nobody has filled within 150 slots still stops orders and withdrawals, until `dropClose` takes it back", async () => {
    const s = setUp(), t = await seated(s), { w, x } = s, k = x.keys; still(s); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true }); const [seat] = await poolOrders.findSeats(s.conn, k.program, s.me), mine = { seat: seat.address, signer: s.me };
    const close = () => t.servers.send(s.conn, { wallet: s.me, key: s.wallet, buys: false, qty: poolOrders.ALL, reduceOnly: true, worst: 1n }), take = async () => w.send(poolOrders.seatWithdraw(k, { ...(await w.client.vaultAccounts()), wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: U }), [s.wallet]);
    w.send([poolOrders.askClose(k, { ...mine, qty: poolOrders.ALL, worst: 1n })], [s.wallet]).must(); w.warp(151n);
    expect(await close()).toEqual({ filled: false, code: "asked" }); expect((await poolOrders.seatWithdrawable(s.conn, seat)).amount).toBe(0n); expect((await take()).code).toBe(1042);
    w.send([poolOrders.dropClose(k, mine)], [s.wallet]).must(); (await take()).must(); expect(await close()).toMatchObject({ filled: true });
  });
});
