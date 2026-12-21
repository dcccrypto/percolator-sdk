import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  LeanClient, IX, TRADE_MODE, PORTFOLIO_SIZE, PV_RECEIPT_SIZE, MODULE_INS_RECEIPT_SIZE, PV_IX, INS_MODULE_IX, ADAPTER_IX,
  deriveInsPool, deriveVaultAuthority, signersOf, legCloseCapU64, closeModeQtyAccepted, largestAcceptedCloseQty,
} from "../../src/index.js";
import { FixtureConnection, loadFixture } from "../helpers/fixture-connection.js";
import { localDeployment } from "../helpers/deployment.js";

const setup = (name = "opened") => {
  const fx = loadFixture(name), d = localDeployment();
  return { fx, d, c: new LeanClient(new FixtureConnection(fx).asConnection(), d) };
};
const rnd = () => Keypair.generate().publicKey;
/** the (owner, portfolio) of the trader holding a LONG ETH leg in the snapshot */
async function ethLong(c: LeanClient) {
  const all = await c.findPortfolios();
  const r = all.find((x) => x.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && c.symbolOf(l.market) === "ETH"))!;
  return { owner: r.data.owner, portfolio: r.address };
}
const op = (ix: { data: Buffer }) => ix.data[0];

describe("LeanClient builders: Core user flows", () => {
  it("createPortfolio = SystemProgram.createAccount(976 B, owned by Core) + InitPortfolio signed by the owner", async () => {
    const { c, d } = setup();
    const owner = rnd(), pfl = Keypair.generate().publicKey;
    const ixs = await c.createPortfolio({ owner, portfolio: pfl, rentLamports: 7_000_000 });
    expect(ixs).toHaveLength(2);
    expect(ixs[0].programId.equals(SystemProgram.programId)).toBe(true);
    const create = SystemProgram.createAccount({ fromPubkey: owner, newAccountPubkey: pfl, lamports: 7_000_000, space: PORTFOLIO_SIZE, programId: d.programs.percolator });
    expect(ixs[0].data.equals(create.data)).toBe(true);
    expect(ixs[1].programId.equals(d.programs.percolator)).toBe(true);
    expect(op(ixs[1])).toBe(IX.InitPortfolio);
    expect(ixs[1].keys.map((k) => k.pubkey.toBase58())).toEqual([d.dex.toBase58(), pfl.toBase58(), owner.toBase58()]);
    expect(signersOf(ixs).map((k) => k.toBase58()).sort()).toEqual([owner.toBase58(), pfl.toBase58()].sort());
  });
  it("deposit takes mint / vault token account from the Dex account, not from the caller", async () => {
    const { c, d, fx } = setup();
    const { owner, portfolio } = await ethLong(c);
    const src = rnd(), dex = await c.getDex();
    const [ix] = await c.deposit({ portfolio, depositor: owner, sourceToken: src, amount: 5_000_000n });
    expect(op(ix)).toBe(IX.DepositCollateral);
    expect(ix.data.readBigUInt64LE(1)).toBe(5_000_000n);
    expect(ix.keys.map((k) => k.pubkey.toBase58())).toEqual([d.dex, portfolio, owner, src, dex.quoteMint, dex.vault, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"].map(String));
    expect(dex.quoteMint.toBase58()).toBe(fx.usdcMint);
  });
  it("withdraw of a portfolio with an open leg = RefreshLeg for that leg, then WithdrawCollateral carrying the leg's Market as a trailing account", async () => {
    const { c, d } = setup();
    const { owner, portfolio } = await ethLong(c);
    const ixs = await c.withdraw({ portfolio, owner, destToken: rnd(), amount: 1_000_000n });
    expect(ixs.map(op)).toEqual([IX.RefreshLeg, IX.WithdrawCollateral]);
    expect(ixs[0].keys[1].pubkey.equals(d.markets.ETH.market)).toBe(true);
    expect(ixs[1].keys.at(-1)!.pubkey.equals(d.markets.ETH.market)).toBe(true);
  });
  it("withdraw without amount takes the whole capital", async () => {
    const { c } = setup();
    const { owner, portfolio } = await ethLong(c);
    const cap = (await c.getPortfolio(portfolio))!.capital;
    const ixs = await c.withdraw({ portfolio, owner, destToken: rnd() });
    expect(ixs.at(-1)!.data.readBigUInt64LE(1)).toBe(cap);
  });
  it("openPosition = TradeWithMatcher (NETTED) against the deployment's OracleAmm ctx/LP, oracle feed forwarded, limit price from the mark", async () => {
    const { c, d } = setup();
    const { owner, portfolio } = await ethLong(c);
    const ixs = await c.openPosition({ portfolio, taker: owner, symbol: "BTC", side: "short", qty: 1_000n });
    const t = ixs.at(-1)!, ctx = await c.getOracleAmmCtx(), mark = (await c.getMarket("BTC")).market.markPrice;
    expect(op(t)).toBe(IX.TradeWithMatcher);
    expect(t.data[1]).toBe(1);                       // one leg
    expect(t.data[2]).toBe(TRADE_MODE.NETTED);
    expect(t.data[3]).toBe(0);                       // taker sells
    expect(t.data.readBigUInt64LE(4)).toBe(1_000n);
    expect(t.data.readBigUInt64LE(12)).toBe(mark - (mark * 50n) / 10_000n); // default slippage 50 bps, floor for a sell
    const keys = t.keys.map((k) => k.pubkey.toBase58());
    expect(keys.slice(0, 6)).toEqual([d.dex, portfolio, owner, ctx.lpPfl!, d.programs.oracleAmmMatcher, d.ammCtx!].map(String));
    expect(keys).toContain(d.markets.BTC.market.toBase58());
    expect(keys).toContain(ctx.slots.find((s) => s.marketId === 1n)!.feedAccount.toBase58());
    // the taker already holds an ETH leg: it must be refreshed first (122 otherwise)
    expect(ixs.slice(0, -1).every((i) => op(i) === IX.RefreshLeg)).toBe(true);
    expect(ixs.length).toBeGreaterThan(1);
  });
  it("closePosition of a LONG ETH leg = NETTED sell of the held size, limit below the mark", async () => {
    const { c } = setup();
    const { owner, portfolio } = await ethLong(c);
    const held = (await c.getPositions(portfolio)).find((p) => p.symbol === "ETH")!;
    const t = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).at(-1)!;
    const mark = (await c.getMarket("ETH")).market.markPrice;
    expect(op(t)).toBe(IX.TradeWithMatcher);
    expect(t.data[2]).toBe(TRADE_MODE.NETTED);
    expect(t.data[3]).toBe(0);
    expect(t.data.readBigUInt64LE(4)).toBe(held.rawBasis);
    expect(t.data.readBigUInt64LE(12)).toBeLessThan(mark);
  });
  describe("closePosition after ADL (audit A-1)", () => {
    // Core's NETTED trade works in EFFECTIVE units: it closes min(qty, floor(raw*oi/rawSide)) and opens the surplus as a fresh opposite position.
    const adlSetup = (oiNum: bigint, oiDen: bigint) => {
      const { c, fx, d } = setup();
      const mkt = d.markets.ETH.market.toBase58();
      const acct = fx.accounts.find((x) => x.address === mkt)!;
      const buf = Buffer.from(acct.b64, "base64");
      const rawSide = buf.readBigUInt64LE(224), oi = (rawSide * oiNum) / oiDen; // MarketOff.rawBasisLong 224, oiLong 208
      buf.writeBigUInt64LE(oi, 208);
      acct.b64 = buf.toString("base64");
      return { c, rawSide, oi };
    };
    it("default qty is the effective close cap, not the raw basis", async () => {
      const { c, rawSide, oi } = adlSetup(3n, 5n);
      const { owner, portfolio } = await ethLong(c);
      const held = (await c.getPositions(portfolio)).find((p) => p.symbol === "ETH")!;
      const want = (held.rawBasis * oi) / rawSide;
      expect(want).toBeLessThan(held.rawBasis);
      const t = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).at(-1)!;
      expect(t.data.readBigUInt64LE(4)).toBe(want);
    });
    it("an explicit qty above the cap is clamped (a close never opens a position); below it is kept", async () => {
      const { c, rawSide, oi } = adlSetup(3n, 5n);
      const { owner, portfolio } = await ethLong(c);
      const held = (await c.getPositions(portfolio)).find((p) => p.symbol === "ETH")!;
      const cap = (held.rawBasis * oi) / rawSide;
      const big = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH", qty: held.rawBasis })).at(-1)!;
      expect(big.data.readBigUInt64LE(4)).toBe(cap);
      const small = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH", qty: 7n })).at(-1)!;
      expect(small.data.readBigUInt64LE(4)).toBe(7n);
    });
    it("a leg whose cap is 0 cannot be reduced by a trade: error, not a zero-qty trade", async () => {
      const { c } = adlSetup(0n, 1n);
      const { owner, portfolio } = await ethLong(c);
      await expect(c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).rejects.toThrow(/cannot be reduced/);
    });
  });
  describe("closePosition while ADL is active: the AMM refuses a NETTED fill that reduces its inventory (600), so the close is TRADE_MODE.CLOSE", () => {
    // fixture "opened": the AMM LP holds ETH LONG; some trader holds ETH long, another ETH short (MarketOff: oiLong 208, oiShort 216, rawBasisLong 224, rawBasisShort 232, adlLong 240, adlShort 248)
    const ONE = 1_000_000_000n;
    const adlSetup = (longNum: bigint, shortNum: bigint, den: bigint) => {
      const { c, fx, d } = setup();
      const acct = fx.accounts.find((x) => x.address === d.markets.ETH.market.toBase58())!;
      const buf = Buffer.from(acct.b64, "base64");
      const rawL = buf.readBigUInt64LE(224), rawS = buf.readBigUInt64LE(232);
      const oiL = (rawL * longNum) / den, oiS = (rawS * shortNum) / den;
      buf.writeBigUInt64LE(oiL, 208); buf.writeBigUInt64LE(oiS, 216);
      buf.writeBigUInt64LE(oiL >= rawL ? ONE : (ONE * oiL) / rawL, 240); buf.writeBigUInt64LE(oiS >= rawS ? ONE : (ONE * oiS) / rawS, 248);
      acct.b64 = buf.toString("base64");
      return { c, rawL, rawS, oiL, oiS };
    };
    const holder = async (c: LeanClient, side: "long" | "short") => {
      const r = (await c.findPortfolios()).find((x) => x.data.legs.some((l) => l.sideName === side && l.rawBasis > 0n && c.symbolOf(l.market) === "ETH"))!;
      return { owner: r.data.owner, portfolio: r.address, raw: r.data.legs.find((l) => l.sideName === side && c.symbolOf(l.market) === "ETH")!.rawBasis };
    };
    it("taker SHORT, AMM LONG (opposite): CLOSE mode, takerIsLong byte = the taker holds the LONG = 0, qty = min(taker cap, AMM cap), limit ABOVE the mark (closing a short buys)", async () => {
      const { c, rawL, rawS, oiL, oiS } = adlSetup(3n, 4n, 5n);
      const { owner, portfolio, raw } = await holder(c, "short");
      const lpRaw = 166_667n; // the AMM's ETH long in the fixture
      const takerCap = (raw * oiS) / rawS, lpCap = (lpRaw * oiL) / rawL;
      expect(takerCap).toBeGreaterThan(0n); expect(lpCap).toBeGreaterThan(0n);
      const t = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).at(-1)!;
      const mark = (await c.getMarket("ETH")).market.markPrice;
      expect(t.data[2]).toBe(TRADE_MODE.CLOSE);
      expect(t.data[3]).toBe(0);                                   // mode 1: takerIsLong = the taker holds the long: this taker holds the short
      expect(t.data.readBigUInt64LE(4)).toBe(takerCap < lpCap ? takerCap : lpCap);
      expect(t.data.readBigUInt64LE(12)).toBeGreaterThan(mark);    // buying back a short: the limit is a ceiling above the mark
    });
    it("taker LONG, AMM SHORT (opposite): CLOSE mode, takerIsLong byte = 1, qty = min of the caps, limit BELOW the mark", async () => {
      const { c, d, fx } = setup();
      // flip the AMM's ETH leg to SHORT (Leg @144+104i: side +1, market +16): move it to the short side by swapping the market raw totals' roles is not needed; only the leg side matters to the SDK
      const lpAddr = (await c.getOracleAmmCtx()).lpPfl!.toBase58();
      const lpAcct = fx.accounts.find((x) => x.address === lpAddr)!;
      const lb = Buffer.from(lpAcct.b64, "base64");
      const ethMkt = d.markets.ETH.market.toBytes();
      let flipped = false;
      for (let i = 0; i < 16; i++) { const o = 144 + 104 * i; if (Buffer.from(ethMkt).equals(lb.subarray(o + 16, o + 48))) { lb[o + 1] = 2; flipped = true; } }
      expect(flipped).toBe(true);
      lpAcct.b64 = lb.toString("base64");
      const ma = fx.accounts.find((x) => x.address === d.markets.ETH.market.toBase58())!;
      const mb = Buffer.from(ma.b64, "base64");
      const rawL = mb.readBigUInt64LE(224), rawS = mb.readBigUInt64LE(232);
      const oiL = (rawL * 3n) / 5n, oiS = (rawS * 4n) / 5n;
      mb.writeBigUInt64LE(oiL, 208); mb.writeBigUInt64LE(oiS, 216);
      mb.writeBigUInt64LE((ONE * oiL) / rawL, 240); mb.writeBigUInt64LE((ONE * oiS) / rawS, 248);
      ma.b64 = mb.toString("base64");
      const { owner, portfolio, raw } = await holder(c, "long");
      const lp = (await c.getPositions((await c.getOracleAmmCtx()).lpPfl!)).find((p) => p.symbol === "ETH")!;
      expect(lp.side).toBe("short");
      const takerCap = (raw * oiL) / rawL, lpCap = (lp.rawBasis * oiS) / rawS;
      const t = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).at(-1)!;
      const mark = (await c.getMarket("ETH")).market.markPrice;
      expect(t.data[2]).toBe(TRADE_MODE.CLOSE);
      expect(t.data[3]).toBe(1);
      const want = takerCap < lpCap ? takerCap : lpCap;
      expect(t.data.readBigUInt64LE(4)).toBeLessThanOrEqual(want);
      expect(t.data.readBigUInt64LE(4)).toBeGreaterThan(want - 3n);
      expect(t.data.readBigUInt64LE(12)).toBeLessThan(mark);
    });
    it("AMM cap 0: the error says how to clear the AMM's leftover leg", async () => {
      const { c, fx, d } = setup();
      const ma = fx.accounts.find((x) => x.address === d.markets.ETH.market.toBase58())!;
      const mb = Buffer.from(ma.b64, "base64");
      const rawL = mb.readBigUInt64LE(224), rawS = mb.readBigUInt64LE(232);
      // long side ADL-reduced so far that the AMM's long leg (166667 of rawL) has cap 0; the short taker keeps a positive cap
      mb.writeBigUInt64LE(rawL / 1_000_000n, 208); mb.writeBigUInt64LE((rawS * 4n) / 5n, 216);
      mb.writeBigUInt64LE(ONE / 2n, 240); mb.writeBigUInt64LE((ONE * 4n) / 5n, 248);
      ma.b64 = mb.toString("base64");
      const { owner, portfolio } = await holder(c, "short");
      await expect(c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).rejects.toThrow(/ClearDeadLeg/);
    });
    it("R2-1: when min(caps) would leave a 0-cap remainder (caps differ by 1), the qty is stepped down to one Core accepts, or a plain error", () => {
      // oi=244, rawL=377, taker long raw 82 (cap 53); AMM short raw 138 on rawS=640 (cap 52): qty 52 leaves the taker raw 1 with cap 0 (reviewer's example)
      const taker = { rawBasis: 82n, oiSide: 244n, rawSide: 377n }, amm = { rawBasis: 138n, oiSide: 244n, rawSide: 640n };
      expect(legCloseCapU64(82n, 244n, 377n)).toBe(53n);
      expect(legCloseCapU64(138n, 244n, 640n)).toBe(52n);
      expect(closeModeQtyAccepted(52n, taker, amm)).toBe(false);
      const q = largestAcceptedCloseQty(52n, taker, amm);
      if (q > 0n) { expect(q).toBeLessThan(52n); expect(closeModeQtyAccepted(q, taker, amm)).toBe(true); }
    });
    it("R2-1 through the client: a state where min(caps) is rejected by Core's remainder gate never yields that qty", async () => {
      let found = 0;
      for (let k = 1n; k < 400n && found < 3; k++) for (let dj = -3n; dj <= 3n && found < 3; dj++) {
        const { c, fx, d } = setup();
        const ma = fx.accounts.find((x) => x.address === d.markets.ETH.market.toBase58())!;
        const mb = Buffer.from(ma.b64, "base64");
        const rawL = mb.readBigUInt64LE(224), rawS = mb.readBigUInt64LE(232);
        const oiL = rawL - 40_000n - k * 7n;
        const ammCap = legCloseCapU64(166_667n, oiL, rawL), tkRaw = (await holder(c, "short")).raw;
        const oiS = ((ammCap + 1n) * rawS) / tkRaw + dj; // aim the short taker's cap at the AMM's cap +-1
        mb.writeBigUInt64LE(oiL, 208); mb.writeBigUInt64LE(oiS, 216);
        mb.writeBigUInt64LE((ONE * oiL) / rawL, 240); mb.writeBigUInt64LE((ONE * oiS) / rawS, 248);
        ma.b64 = mb.toString("base64");
        const { owner, portfolio, raw } = await holder(c, "short");
        const tk = { rawBasis: raw, oiSide: oiS, rawSide: rawS }, am = { rawBasis: 166_667n, oiSide: oiL, rawSide: rawL };
        const m = legCloseCapU64(raw, oiS, rawS) < legCloseCapU64(166_667n, oiL, rawL) ? legCloseCapU64(raw, oiS, rawS) : legCloseCapU64(166_667n, oiL, rawL);
        if (closeModeQtyAccepted(m, tk, am)) continue;
        found++;
        const best = largestAcceptedCloseQty(m, tk, am);
        if (best === 0n) { await expect(c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).rejects.toThrow(/untradeable ADL remainder/); continue; }
        const q = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).at(-1)!.data.readBigUInt64LE(4);
        expect(q).toBe(best); expect(q).toBeLessThan(m); expect(closeModeQtyAccepted(q, tk, am)).toBe(true);
      }
      expect(found).toBeGreaterThan(0);
    });
    it("taker LONG, AMM LONG (same side, the AMM's inventory does not shrink): stays NETTED with the taker cap even while ADL is active", async () => {
      const { c, rawL, oiL } = adlSetup(3n, 4n, 5n);
      const { owner, portfolio, raw } = await holder(c, "long");
      const t = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).at(-1)!;
      const mark = (await c.getMarket("ETH")).market.markPrice;
      expect(t.data[2]).toBe(TRADE_MODE.NETTED);
      expect(t.data[3]).toBe(0);                                   // NETTED: takerIsLong = the taker BUYS: closing a long sells
      expect(t.data.readBigUInt64LE(4)).toBe((raw * oiL) / rawL);
      expect(t.data.readBigUInt64LE(12)).toBeLessThan(mark);
    });
    it("no ADL: a close against the AMM's opposite leg stays NETTED with the raw basis (nothing changes for an unreduced market)", async () => {
      const { c } = setup();
      const { owner, portfolio, raw } = await holder(c, "short");
      const t = (await c.closePosition({ portfolio, taker: owner, symbol: "ETH" })).at(-1)!;
      expect(t.data[2]).toBe(TRADE_MODE.NETTED);
      expect(t.data[3]).toBe(1);                                   // NETTED: the taker buys back its short
      expect(t.data.readBigUInt64LE(4)).toBe(raw);
    });
  });
  it("closePosition with no open leg on that market is an error, not a silent no-op", async () => {
    const { c } = setup();
    const { owner, portfolio } = await ethLong(c);
    await expect(c.closePosition({ portfolio, taker: owner, symbol: "BTC" })).rejects.toThrow(/no open BTC position/);
  });
  it("closeAccount = Core op 19 with rent going to the destination", async () => {
    const { c } = setup(), owner = rnd(), pfl = rnd();
    const [ix] = c.closePortfolio({ portfolio: pfl, owner, rentDestination: owner });
    expect(op(ix)).toBe(IX.CloseAccount);
    expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([[pfl.toBase58(), false, true], [owner.toBase58(), true, false], [owner.toBase58(), false, true]]);
  });
});

describe("LeanClient builders: vault LP, insurance and buffer pools", () => {
  it("vaultDeposit onto a FRESH receipt: live-mark adapter cranks, LP-leg refreshes, createAccount, DepositVault with spotAlign (ctx + one feed per leg)", async () => {
    const { c, d } = setup();
    const owner = rnd(), receipt = Keypair.generate().publicKey, src = rnd();
    const ixs = await c.vaultDeposit({ owner, receipt, freshReceipt: true, sourceToken: src, amount: 25_000_000n, minSharesOut: 1n });
    const lpLegs = (await c.getVault()).portfolio.legs.filter((l) => l.sideName !== "flat" && l.rawBasis > 0n);
    expect(lpLegs.length).toBeGreaterThan(0);
    const k = new Set(lpLegs.map((l) => l.market.toBase58())).size;
    const cranks = ixs.filter((i) => i.programId.equals(d.programs.oracleAdapter));
    expect(cranks).toHaveLength(k);
    expect(cranks.every((i) => i.data[0] === ADAPTER_IX.Crank)).toBe(true);
    expect(ixs.filter((i) => i.programId.equals(d.programs.percolator) && op(i) === IX.RefreshLeg)).toHaveLength(lpLegs.length);
    const create = ixs.find((i) => i.programId.equals(SystemProgram.programId))!;
    expect(create.data.readBigUInt64LE(12)).toBe(BigInt(PV_RECEIPT_SIZE));
    const dep = ixs.at(-1)!;
    expect(dep.programId.equals(d.programs.percolatorVault)).toBe(true);
    expect(op(dep)).toBe(PV_IX.DepositVault);
    expect(dep.data.readBigUInt64LE(1)).toBe(25_000_000n);
    expect(dep.data.readBigUInt64LE(9)).toBe(1n);
    expect(dep.keys).toHaveLength(10 + lpLegs.length + 1 + lpLegs.length);   // 10 fixed + markets + ctx + feeds
    expect(dep.keys[1]).toMatchObject({ isSigner: true, isWritable: true }); // fresh receipt signs
    expect(signersOf(ixs).map((x) => x.toBase58()).sort()).toEqual([owner.toBase58(), receipt.toBase58()].sort());
  });
  it("vaultDeposit onto an existing receipt: no createAccount, receipt not a signer", async () => {
    const { c } = setup();
    const [r] = await c.getVaultReceipts();
    const ixs = await c.vaultDeposit({ owner: r.data.owner, receipt: r.address, freshReceipt: false, sourceToken: rnd(), amount: 2_000_000n });
    expect(ixs.some((i) => i.programId.equals(SystemProgram.programId))).toBe(false);
    expect(ixs.at(-1)!.keys[1].isSigner).toBe(false);
  });
  it("vaultRequestWithdraw / vaultWithdraw / vaultCancelWithdraw carry the vault's open-leg markets and the right opcodes", async () => {
    const { c, d } = setup();
    const [r] = await c.getVaultReceipts();
    const o = r.data.owner;
    const req = (await c.vaultRequestWithdraw({ owner: o, receipt: r.address, shares: 1_000_000n })).at(-1)!;
    expect(op(req)).toBe(PV_IX.RequestWithdrawVault);
    expect(req.data.readBigUInt64LE(1)).toBe(1_000_000n);
    const wd = (await c.vaultWithdraw({ owner: o, receipt: r.address, destToken: rnd(), burnShares: 1_000_000n })).at(-1)!;
    expect(op(wd)).toBe(PV_IX.WithdrawVault);
    const [auth] = deriveVaultAuthority(d.programs.percolatorVault, d.vault!.state);
    expect(wd.keys[6].pubkey.equals(auth)).toBe(true);
    const cancel = c.vaultCancelWithdraw({ owner: o, receipt: r.address });
    expect(op(cancel[0])).toBe(PV_IX.CancelWithdrawVault);
  });
  it("vaultRequestWithdraw / vaultWithdraw crank the adapter only while at least one of the vault's markets is ACTIVE; deposits always crank", async () => {
    const withStatuses = (status: (sym: string) => number) => {
      const fx = loadFixture("opened");
      for (const [sym, m] of Object.entries(fx.markets)) {
        const a = fx.accounts.find((y) => y.address === m.market)!;
        const b = Buffer.from(a.b64, "base64"); b[4] = status(sym); a.b64 = b.toString("base64");   // MktOff.status
      }
      return new LeanClient(new FixtureConnection(fx).asConnection(), localDeployment());
    };
    const cranks = (c: LeanClient, ixs: { programId: PublicKey; data: Buffer }[]) => ixs.filter((i) => i.programId.equals(c.programs.oracleAdapter) && i.data[0] === ADAPTER_IX.Crank).length;
    const legCount = async (c: LeanClient) => new Set((await c.getVault()).portfolio.legs.filter((l) => l.sideName !== "flat" && l.rawBasis > 0n).map((l) => l.market.toBase58())).size;
    const run = async (c: LeanClient) => {
      const [r] = await c.getVaultReceipts();
      return {
        req: await c.vaultRequestWithdraw({ owner: r.data.owner, receipt: r.address, shares: 1n }),
        wd: await c.vaultWithdraw({ owner: r.data.owner, receipt: r.address, destToken: rnd(), burnShares: 1n }),
        dep: await c.vaultDeposit({ owner: r.data.owner, receipt: r.address, freshReceipt: false, sourceToken: rnd(), amount: 2_000_000n }),   // a 1-atom deposit mints 0 shares: the default floor refuses it (A-2)
      };
    };
    const active = withStatuses(() => 0), n = await legCount(active);
    expect(n).toBeGreaterThan(0);
    const a = await run(active);
    expect([cranks(active, a.req), cranks(active, a.wd), cranks(active, a.dep)]).toEqual([n, n, n]);
    // every market wound down: nothing to crank for a request / withdraw, the legs are still refreshed; a deposit still cranks
    const wound = withStatuses(() => 1);
    const w = await run(wound);
    expect([cranks(wound, w.req), cranks(wound, w.wd), cranks(wound, w.dep)]).toEqual([0, 0, n]);
    expect(w.req.filter((i) => i.programId.equals(wound.programs.percolator) && op(i) === IX.RefreshLeg)).toHaveLength(n);
    expect(w.wd.filter((i) => i.programId.equals(wound.programs.percolator) && op(i) === IX.RefreshLeg)).toHaveLength(n);
    // RESOLVED / TOMBSTONED markets do not crank either (only status 0 does)
    for (const st of [2, 3]) { const dead = withStatuses(() => st); const d = await run(dead); expect([cranks(dead, d.req), cranks(dead, d.wd)], `status ${st}`).toEqual([0, 0]); }
    // one market still ACTIVE is enough to crank (the live-mark rule asks for every leg)
    const mixed = withStatuses((s) => (s === "ETH" ? 0 : 1));
    const m = await run(mixed);
    expect([cranks(mixed, m.req), cranks(mixed, m.wd)]).toEqual([n, n]);
  });
  it("vaultDeposit into a FLAT vault (no open legs): no cranks, no refreshes, no spotAlign accounts (exactly the 10 fixed accounts)", async () => {
    const fx = loadFixture("opened");
    const lp = fx.accounts.find((a) => a.address === fx.vault!.portfolio)!;
    const b = Buffer.from(lp.b64, "base64");
    b.fill(0, 144);                                  // PflOff.headerSize: zero every leg slot => no active leg
    lp.b64 = b.toString("base64");
    const c = new LeanClient(new FixtureConnection(fx).asConnection(), localDeployment());
    expect((await c.getVault()).portfolio.legs).toHaveLength(0);
    const ixs = await c.vaultDeposit({ owner: rnd(), receipt: rnd(), freshReceipt: false, sourceToken: rnd(), amount: 1_000_000n });
    expect(ixs).toHaveLength(1);
    expect(op(ixs[0])).toBe(PV_IX.DepositVault);
    expect(ixs[0].keys).toHaveLength(10);
  });
  it("poolDeposit (buffer, fresh receipt): InsuranceModule Deposit into the market's buffer pool PDA with the pool's own cooldown/delay seeds", async () => {
    const { c, d } = setup();
    const owner = rnd(), receipt = Keypair.generate().publicKey;
    const ixs = await c.poolDeposit({ symbol: "ETH", kind: "buffer", owner, receipt, freshReceipt: true, sourceToken: rnd(), amount: 3_000_000n, minShares: 1n });
    const m = d.markets.ETH;
    const [pool] = deriveInsPool(d.programs.insuranceModule, m.market, m.bufCooldownSlots, m.bufWithdrawDelaySlots, 1);
    expect(pool.equals(m.bufPool!)).toBe(true);
    const dep = ixs.at(-1)!;
    expect(op(dep)).toBe(INS_MODULE_IX.Deposit);
    expect(dep.keys[0].pubkey.equals(pool)).toBe(true);
    expect(dep.keys[1].isSigner).toBe(true);
    expect(ixs[0].data.readBigUInt64LE(12)).toBe(BigInt(MODULE_INS_RECEIPT_SIZE));
  });
  it("poolRequestWithdraw / poolWithdraw / poolCancelWithdraw / poolCloseReceipt use opcodes 4 / 2 / 5 / 3", async () => {
    const { c } = setup();
    const owner = rnd(), receipt = rnd();
    expect(op((await c.poolRequestWithdraw({ symbol: "BTC", kind: "insurance", owner, receipt, shares: 5n }))[0])).toBe(INS_MODULE_IX.RequestWithdraw);
    expect(op((await c.poolWithdraw({ symbol: "BTC", kind: "insurance", owner, receipt, destToken: rnd(), burnShares: 5n, minPayout: 0n }))[0])).toBe(INS_MODULE_IX.Withdraw);   // no request on this receipt: the default floor cannot be derived (A-2), so the opcode check passes an explicit floor
    expect(op(c.poolCancelWithdraw({ owner, receipt })[0])).toBe(INS_MODULE_IX.CancelWithdraw);
    expect(op(c.poolCloseReceipt({ owner, receipt })[0])).toBe(INS_MODULE_IX.CloseReceipt);
  });
});
