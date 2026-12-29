/** The closed dex of users' markets: a wallet has no trading account of its own there. The client says it before anything is sent, the chain refuses it, and a seat does everything. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { U, buy, failed, po, seated, setUp } from "./r7-kit.js";
import { LeanClient, PORTFOLIO_SIZE, createProgramAccount, deploymentFromManifest, initPortfolio, parseDex, takeover } from "../../../src/index.js";
afterEach(() => { vi.unstubAllGlobals(); });
const at = (kind: "user" | "verified") => { const s = setUp(kind); return { s, client: new LeanClient(s.conn, deploymentFromManifest(s.manifest)) }; };

describe("a closed dex", () => {
  it("a wallet's own account: the client throws, and the chain refuses the same instructions; in an open dex both work", async () => {
    for (const kind of ["user", "verified"] as const) {
      const { s, client } = at(kind), mine = Keypair.generate(), closed = kind === "user"; expect((await client.getDex()).closed).toBe(closed);
      const made = await client.createPortfolio({ owner: s.me, portfolio: mine.publicKey }).catch((e: Error) => e.message);
      if (closed) expect(made).toMatch(/It is closed: you trade here from a seat/); else s.w.send(made as never, [s.wallet, mine]).must();
      const p = Keypair.generate(), core = s.w.programs.percolator;
      const r = s.w.send([createProgramAccount({ payer: s.me, account: p.publicKey, programId: core, space: PORTFOLIO_SIZE, lamports: s.w.rent(PORTFOLIO_SIZE) }), initPortfolio(core, { dex: client.deployment.dex, portfolio: p.publicKey, owner: s.me })], [s.wallet, p]);
      expect(r.ok).toBe(!closed); if (closed) expect(r.logs).toMatch(/missing required signature/i);
    }
  });
  it("`closed` is byte 7, not the byte beside it that lets a mint with a freeze key in", () => {
    const { s } = at("user"), b = s.w.data(s.w.dex.publicKey), one = (freeze: number, closed: number) => { b[6] = freeze; b[7] = closed; const d = parseDex(b); return [d.allowFreeze, d.closed]; };
    expect([b[6], b[7]]).toEqual([1, 1]); expect(one(1, 0)).toEqual([1, false]); expect(one(0, 1)).toEqual([0, true]); expect(one(0, 0)).toEqual([0, false]);
  });
  it("a takeover: the client throws in a closed dex, and there is no account that could take over", async () => {
    const { s, client } = at("user"), t = await seated(s); await t.servers.send(s.conn, { wallet: s.me, key: s.wallet, ...buy });
    const a = { loser: s.x.keys.lpPortfolio, takerPortfolio: t.account, taker: s.me, market: s.x.market, contracts: U / 10n };
    expect(await failed(client.takeover(a))).toMatch(/^taking over a position: not on this dex/);
    const r = s.w.send([takeover(s.w.programs.percolator, { dex: client.deployment.dex, loserPortfolio: a.loser, takerPortfolio: a.takerPortfolio, taker: s.me, markets: [s.x.market], market: s.x.market, contracts: a.contracts })], [s.wallet]);
    expect(r.ok).toBe(false); // his seat owns the account, not his wallet
  });
  it("a trade against the PropAmm: the client names the way that there is", async () => {
    const { s, client } = at("user"), t = await seated(s);
    expect(await failed(client.previewTrade({ portfolio: t.account, symbol: "COIN", side: "long", qty: U }))).toMatch(/COIN has no PropAmm maker: it trades against its pool \(companions\.poolOrders/);
  });
  it("the reads and the quickstart work as in the open one", async () => {
    const { s } = at("user"); expect(await failed(s.quick())).toBe("it went through"); expect(s.w.tokens(s.ata)).toBeGreaterThan(98n * U);
    const { s: other, client } = at("user"), t = await seated(other); expect((await client.getHealth(t.account))!.free).toBeGreaterThan(98n * U); expect((await po.findSeats(other.conn, other.x.keys.program, other.me)).length).toBe(1);
  });
});
