/** A side of the market that has lost all of its contracts (the closing of a broke account took them): positions on it are worth nothing any more, and no order can close them. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PRICE, U, buy, failed, po, seated, setUp } from "./r7-kit.js";
import { LeanClient, MktOff, deploymentFromManifest } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
describe.each(["user", "verified"] as const)("%s market, a position of no contracts", (kind) => {
  const cut = async () => {
    const s = setUp(kind), t = await seated(s), client = new LeanClient(s.conn, deploymentFromManifest(s.manifest)); expect(await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy })).toMatchObject({ filled: true });
    const d = s.w.data(s.x.market); for (const at of [MktOff.oiLong, MktOff.oiShort]) d.writeBigUInt64LE(0n, at); s.w.setData(s.x.market, s.w.programs.percolator, d); s.w.tick(s.x, PRICE);
    expect((await client.getPositions(t.account)).map((p) => [p.size, p.closeSize])).toEqual([[0n, 0n]]); return { s, t, client };
  };
  for (const away of [false, true]) it(`the plain calls (../alone.mjs) clear it and bring the money back${away ? ", with the servers away" : ""}`, async () => {
    const { s } = await cut(); if (away) s.desk.down.add(0).add(1).add(2);
    expect(await failed(s.go())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U); expect(await po.findSeats(s.conn, s.x.keys.program, s.me)).toEqual([]);
  });
  it("seatWithdrawable is right for it too", async () => {
    const { s, t, client } = await cut(), { amount } = await po.seatWithdrawable(s.conn, { pool: s.x.keys, portfolio: t.account, address: (await t.seat()).address }), va = await client.vaultAccounts();
    const out = (a: bigint) => s.w.send(po.seatWithdraw(s.x.keys, { ...va, wallet: s.me, portfolio: t.account, holds: true, dest: s.ata, tokenProgram: TOKEN_PROGRAM_ID, amount: a }), [s.wallet]);
    expect(amount).toBeGreaterThan(98n * U); expect(out(amount + 1n).ok).toBe(false); out(amount).must();
  });
});
