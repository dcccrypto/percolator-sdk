import { describe, it, expect } from "vitest";
import { decodeAccount, SIDE, STATUS, DEX_SIZE, MARKET_SIZE, PORTFOLIO_SIZE, K_ZERO } from "../../src/index.js";
import { loadFixture } from "../helpers/fixture-connection.js";

const kinds = (name: string) => {
  const fx = loadFixture(name);
  const out = new Map<string, { address: string; decoded: NonNullable<ReturnType<typeof decodeAccount>> }[]>();
  for (const a of fx.accounts) {
    const d = decodeAccount(Buffer.from(a.b64, "base64"));
    if (!d) throw new Error(`undecodable ${a.program} account ${a.address} (${Buffer.from(a.b64, "base64").length} B)`);
    out.set(d.kind, [...(out.get(d.kind) ?? []), { address: a.address, decoded: d }]);
  }
  return { fx, out };
};

describe("decodeAccount over every account of the GREEN local e2e (fixtures/e2e-local)", () => {
  it("decodes all 26 accounts of the 'opened' snapshot into the expected kinds", () => {
    const { out } = kinds("opened");
    const counts = Object.fromEntries([...out].map(([k, v]) => [k, v.length]));
    // counts established independently from raw size+magic of the capture (python, not this code)
    expect(counts).toEqual({
      dex: 1, market: 2, portfolio: 6, oracleAmmCtx: 1, adapterCfg: 2, rewardCfg: 2,
      insPool: 4, insReceipt: 4, pvVault: 1, pvReceipt: 1, priceUpdateV2: 2,
    });
  });
  it("Dex: conservation V == SPL vault balance == C+I+R+F+B at every snapshot", () => {
    for (const name of ["deployed", "opened", "liquidated", "final"]) {
      const { fx, out } = kinds(name);
      const dex = out.get("dex")![0].decoded;
      if (dex.kind !== "dex") throw new Error("kind");
      expect(dex.data.vaultBalance).toBe(BigInt(fx.dexVaultToken.amount));
      const d = dex.data;
      expect(d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + d.totalBuffer).toBe(d.vaultBalance);
      expect(d.decimals).toBe(6);
      expect(d.quoteMint.toBase58()).toBe(fx.usdcMint);
    }
  });
  it("Market: BTC id 1 / ETH id 2, ACTIVE, balanced open interest, marks match the oracle scale", () => {
    const { fx, out } = kinds("opened");
    const byId = new Map(out.get("market")!.map((x) => [x.address, x.decoded] as const));
    for (const [sym, ref] of Object.entries(fx.markets)) {
      const m = byId.get(ref.market);
      if (m?.kind !== "market") throw new Error(`market ${sym} not decoded`);
      expect(m.data.marketId).toBe(BigInt(ref.marketId));
      expect(m.data.status).toBe(STATUS.ACTIVE);
      expect(m.data.oiLong).toBe(m.data.oiShort);
      expect(m.data.dex.toBase58()).toBe(fx.dex);
    }
    const btc = byId.get(fx.markets.BTC.market)!;
    if (btc.kind !== "market") throw new Error("kind");
    expect(btc.data.oiLong).toBeGreaterThan(0n); // positions are open in this snapshot
    expect(btc.data.markPrice).toBeGreaterThan(40_000_000_000n); // BTC ~ $50k in E6
    expect(btc.data.kLong).toBeGreaterThan(K_ZERO - 1_000_000_000_000_000_000n);
  });
  it("Portfolio: the e2e's trader legs are visible (a SHORT BTC leg and a LONG ETH leg) with owner/dex set", () => {
    const { fx, out } = kinds("opened");
    const legs = out.get("portfolio")!.flatMap((x) => (x.decoded.kind === "portfolio" ? x.decoded.data.legs : []));
    const btcId = BigInt(fx.markets.BTC.marketId), ethId = BigInt(fx.markets.ETH.marketId);
    expect(legs.some((l) => l.marketId === btcId && l.side === SIDE.SHORT && l.rawBasis > 0n)).toBe(true);
    expect(legs.some((l) => l.marketId === ethId && l.side === SIDE.LONG && l.rawBasis > 0n)).toBe(true);
    for (const x of out.get("portfolio")!) if (x.decoded.kind === "portfolio") expect(x.decoded.data.dex.toBase58()).toBe(fx.dex);
  });
  it("PercolatorVault state and receipt decode; vault portfolio is the one the OracleAmm ctx pins", () => {
    const { fx, out } = kinds("opened");
    const v = out.get("pvVault")![0].decoded, ctx = out.get("oracleAmmCtx")![0].decoded;
    if (v.kind !== "pvVault" || ctx.kind !== "oracleAmmCtx") throw new Error("kind");
    expect(v.data.vaultPortfolio.toBase58()).toBe(fx.vault!.portfolio);
    expect(v.data.totalShares).toBeGreaterThan(1000n);
    expect(ctx.data.lpPfl!.toBase58()).toBe(fx.vault!.portfolio);
  });
  it("insurance (kind 0) and buffer (kind 1) pools both exist for each market", () => {
    const { out } = kinds("opened");
    const pools = out.get("insPool")!.map((x) => (x.decoded.kind === "insPool" ? x.decoded.data.poolKind : -1));
    expect(pools.sort()).toEqual([0, 0, 1, 1]);
  });
  it("returns null for unknown bytes and for a Market-sized buffer with the wrong magic", () => {
    expect(decodeAccount(Buffer.alloc(10))).toBeNull();
    expect(decodeAccount(Buffer.alloc(MARKET_SIZE))).toBeNull();
    expect(decodeAccount(Buffer.alloc(DEX_SIZE + 1))).toBeNull();
    expect(decodeAccount(Buffer.alloc(PORTFOLIO_SIZE))).toBeNull();
  });
});
