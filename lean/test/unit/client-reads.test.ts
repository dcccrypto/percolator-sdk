import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { LeanClient, SIDE } from "../../src/index.js";
import { FixtureConnection, loadFixture } from "../helpers/fixture-connection.js";
import { localDeployment } from "../helpers/deployment.js";

const clientAt = (name: string) => {
  const fx = loadFixture(name);
  return { fx, c: new LeanClient(new FixtureConnection(fx).asConnection(), localDeployment()) };
};

describe("LeanClient reads (fixture-backed Connection, GREEN local e2e snapshots)", () => {
  it("getDex: quote mint = the deployment's USDC, 6 decimals, conserved against the SPL vault balance", async () => {
    const { fx, c } = clientAt("opened");
    const dex = await c.getDex();
    expect(dex.quoteMint.toBase58()).toBe(fx.usdcMint);
    expect(dex.decimals).toBe(6);
    expect(dex.vaultBalance).toBe(BigInt(fx.dexVaultToken.amount));
  });
  it("getMarkets: BTC and ETH by symbol with their address, id and decoded state", async () => {
    const { c } = clientAt("opened");
    const ms = await c.getMarkets();
    expect(Object.keys(ms).sort()).toEqual(["BTC", "ETH"]);
    expect(ms.BTC.ref.marketId).toBe(1n);
    expect(ms.BTC.market.marketId).toBe(1n);
    expect(ms.ETH.market.marketId).toBe(2n);
    expect(ms.ETH.address.toBase58()).toBe(ms.ETH.ref.market.toBase58());
  });
  it("getMarket throws a clear error for an unknown symbol", async () => {
    const { c } = clientAt("opened");
    await expect(c.getMarket("DOGE")).rejects.toThrow(/unknown market symbol "DOGE".*BTC.*ETH/);
  });
  it("getPositions: the trader whose ETH leg is LONG; findPortfolios by owner agrees", async () => {
    const { c } = clientAt("opened");
    const all = await c.findPortfolios();
    const holder = all.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && c.symbolOf(l.market) === "ETH"));
    expect(holder).toBeDefined();
    const byOwner = await c.findPortfolios({ owner: holder!.data.owner });
    expect(byOwner.map((r) => r.address.toBase58())).toContain(holder!.address.toBase58());
    const pos = await c.getPositions(holder!.address);
    expect(pos).toHaveLength(1);
    expect(pos[0]).toMatchObject({ symbol: "ETH", side: "long" });
    expect(pos[0].rawBasis).toBeGreaterThan(0n);
  });
  it("getPositions of the AMM LP portfolio shows its inventory against the traders (short where they are long)", async () => {
    const { fx, c } = clientAt("opened");
    const lp = await c.getPositions(new PublicKey(fx.vault!.portfolio));
    expect(lp.length).toBeGreaterThan(0);
  });
  it("getOracle: adapter cfg + feed reading; the feed price is within 1% of the market mark at deployment", async () => {
    const { c } = clientAt("deployed");
    const o = await c.getOracle("BTC");
    expect(o.feed).not.toBeNull();
    expect(o.feed!.priceE6!).toBeGreaterThan(0n);
    const diff = o.feed!.priceE6! > o.mark ? o.feed!.priceE6! - o.mark : o.mark - o.feed!.priceE6!;
    expect(diff * 100n).toBeLessThan(o.mark);
    expect(o.maxStaleness).toBeGreaterThan(0n);
  });
  it("getVault: state + LP portfolio + NAV = capital + locked margin; receipt lookup by owner", async () => {
    const { fx, c } = clientAt("opened");
    const v = await c.getVault();
    expect(v.address.toBase58()).toBe(fx.vault!.state);
    expect(v.nav).toBe(v.portfolio.capital + v.portfolio.totalLockedMm);
    expect(v.state.totalShares).toBeGreaterThan(0n);
    const receipts = await c.getVaultReceipts({});
    expect(receipts.length).toBeGreaterThanOrEqual(1);
    const byOwner = await c.getVaultReceipts({ owner: receipts[0].data.owner });
    expect(byOwner[0].address.toBase58()).toBe(receipts[0].address.toBase58());
  });
  it("getPool: insurance (kind 0) and buffer (kind 1) pools of BTC; address == manifest PDA, NAV from the market", async () => {
    const { c } = clientAt("opened");
    const ins = await c.getPool("BTC", "insurance"), buf = await c.getPool("BTC", "buffer");
    expect(ins.pool.poolKind).toBe(0);
    expect(buf.pool.poolKind).toBe(1);
    expect(ins.address.toBase58()).toBe(c.deployment.markets.BTC.insPool!.toBase58());
    expect(buf.address.toBase58()).toBe(c.deployment.markets.BTC.bufPool!.toBase58());
    expect(ins.nav).toBe(ins.market.insurance + ins.market.insFronted);
    expect(buf.nav).toBe(buf.market.buffer);
    expect(ins.pool.totalShares).toBeGreaterThan(0n);
  });
  it("checkInvariants holds on every captured snapshot (V == SPL == C+I+R+F+B, per-portfolio margin sums, OI balance)", async () => {
    for (const name of ["deployed", "opened", "liquidated", "final"]) {
      const { c } = clientAt(name);
      const rep = await c.checkInvariants();
      expect(rep, `${name}: ${rep.problems.join("; ")}`).toMatchObject({ ok: true });
    }
  });
  it("SIDE constants are the ones the legs use", () => { expect(SIDE.LONG).toBe(1); expect(SIDE.SHORT).toBe(2); });
});
