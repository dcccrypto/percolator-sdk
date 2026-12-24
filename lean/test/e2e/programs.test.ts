/**
 * The other programs against their real ELFs: every builder of the OracleAdapter, the InsuranceModule, the Reward module and
 * the PropAmm, and every parser of their accounts.
 */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { World, haveElfs, U, PRICE } from "./world.js";
import {
  ADAPTER_CFG_SIZE, BID_RECEIPT_SIZE, EPOCH_STATE_SIZE, FEED_SIZE, FEED_TYPE, MAGIC, REWARD_CFG_SIZE,
  adapterInit, adapterRecordAndCrank, createInsReceiptAccount, createMarketIxs, createProgramAccount, decodeAccount,
  deriveInsPool, deriveOracleAuth, deriveRewardAuthority, insCancelWithdraw, insCloseReceipt, insDeposit, insForfeit,
  insInitPool, insRequestWithdraw, insWithdraw, parseAdapterConfig, parseBidReceipt, parseEpochState, parseFeed,
  parseInsPool, parseModuleInsReceipt, parseRewardCfg, propAmmUpdate, rewardClaimQuote, rewardInit, rewardSettleEpoch,
  rewardStartEpoch, rewardSubmitBid, trade,
} from "../../src/index.js";

/** a custom feed account: "FEED", price at 8, confidence at 16, slot of publication at 24 */
function feedBytes(price: bigint, slot: bigint): Buffer {
  const b = Buffer.alloc(FEED_SIZE);
  b.writeUInt32LE(MAGIC.FEED, 0);
  b.writeBigUInt64LE(price, 8);
  b.writeBigUInt64LE(slot, 24);
  return b;
}
/** the first text of the rewritten Core has no `dex` and `marketId` at the end of the adapter record */
const ADAPTER_OLD_SIZE = 432;

describe.skipIf(!haveElfs)("OracleAdapter", () => {
  it("init, record, crank", () => {
    const w = new World(), adapter = w.programs.oracleAdapter, core = w.programs.percolator;
    const feed = Keypair.generate().publicKey, feedOwner = Keypair.generate().publicKey;
    w.setData(feed, feedOwner, feedBytes(PRICE, w.slot));
    let cfg = Keypair.generate(), size = ADAPTER_CFG_SIZE;
    const init = (space: number) => {
      cfg = Keypair.generate();
      const auth = deriveOracleAuth(adapter, cfg.publicKey)[0], mkt = Keypair.generate();
      return {
        mkt,
        sent: w.send([
          createProgramAccount({ payer: w.payer.publicKey, account: cfg.publicKey, programId: adapter, space }),
          ...createMarketIxs(core, { dex: w.dex.publicKey, payer: w.payer.publicKey, market: mkt.publicKey, mint: w.mint.publicKey, oracleAuth: auth, terms: w.terms() }),
          adapterInit(adapter, { cfg: cfg.publicKey, percolator: core, market: mkt.publicKey, feed, feedType: FEED_TYPE.CUSTOM, maxFeedAge: 100n, maxConfBps: 100n, fundingBpsPerStep: 0n }),
        ], [cfg, mkt]),
      };
    };
    let made = init(size);
    if (!made.sent.ok) made = init((size = ADAPTER_OLD_SIZE));
    made.sent.must();
    const read = () => {
      const d = w.data(cfg.publicKey);
      return parseAdapterConfig(size === ADAPTER_CFG_SIZE ? d : Buffer.concat([d, Buffer.alloc(ADAPTER_CFG_SIZE - size)]));
    };
    const c = read();
    expect(c.market.equals(made.mkt.publicKey)).toBe(true);
    expect(c.percolator.equals(core)).toBe(true);
    expect(c.feed.equals(feed)).toBe(true);
    expect(c.feedOwner.equals(feedOwner)).toBe(true);
    expect([c.feedType, c.maxFeedAge, c.maxConfBps, c.fundingBps, c.hasQuote]).toEqual([0, 100n, 100n, 0n, false]);
    if (size === ADAPTER_CFG_SIZE) {
      expect(c.dex.equals(w.dex.publicKey)).toBe(true);
      expect(c.marketId).toBe(w.market(made.mkt.publicKey).marketId);
    }

    w.warp(2n);
    const price = 123n * U;
    w.setData(feed, feedOwner, feedBytes(price, w.slot));
    expect(parseFeed(w.data(feed)).price).toBe(price);
    w.send(adapterRecordAndCrank(adapter, { cfg: cfg.publicKey, market: made.mkt.publicKey, percolator: core, feed, feedType: FEED_TYPE.CUSTOM })).must();
    expect(w.market(made.mkt.publicKey).markPrice).toBe(price);
    expect(w.market(made.mkt.publicKey).lastOracleSlot).toBe(w.slot);
    expect(read().base.price).toBe(price);
  });
});

describe.skipIf(!haveElfs)("InsuranceModule", () => {
  for (const [name, kind] of [["insurance pool", 0], ["buffer pool", 1]] as const) {
    it(`${name}: deposit, request, cancel, withdraw, forfeit refused, close the receipt`, () => {
      const w = new World(), module = w.programs.insuranceModule, core = w.programs.percolator;
      const market = Keypair.generate(), cooldown = 0n, delay = 20n;
      const pool = deriveInsPool(module, market.publicKey, cooldown, delay, kind)[0];
      w.addMarket("AAA", kind === 0 ? { insuranceAuth: pool } : { bufferAuth: pool }, PRICE, market);
      w.send([insInitPool(module, { payer: w.payer.publicKey, market: market.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: core, cooldownSlots: cooldown, withdrawDelaySlots: delay, poolKind: kind })]).must();
      const made = parseInsPool(w.data(pool));
      expect([made.poolKind, made.cooldownSlots, made.withdrawDelaySlots, made.totalShares]).toEqual([kind, cooldown, delay, 0n]);
      expect(made.market.equals(market.publicKey) && made.dex.equals(w.dex.publicKey) && made.percolator.equals(core)).toBe(true);

      const who = Keypair.generate(), receipt = Keypair.generate();
      w.fund(who.publicKey);
      const source = w.tokenAccount(who.publicKey, 100n * U), dest = w.tokenAccount(who.publicKey);
      const accounts = { dex: w.dex.publicKey, mint: w.mint.publicKey, vault: w.vault, pool, receipt: receipt.publicKey, owner: who.publicKey, market: market.publicKey, percolatorProgram: core };
      w.send([
        createInsReceiptAccount(module, { payer: who.publicKey, receipt: receipt.publicKey }),
        insDeposit(module, { ...accounts, sourceToken: source, amount: 100n * U, minShares: 1n, freshReceipt: true }),
      ], [who, receipt]).must();
      const r = () => parseModuleInsReceipt(w.data(receipt.publicKey));
      const held = r().shares;
      expect(held).toBeGreaterThan(0n);
      expect(r().owner.equals(who.publicKey) && r().pool.equals(pool)).toBe(true);
      expect(kind === 0 ? w.market(market.publicKey).insurance : w.market(market.publicKey).buffer).toBe(100n * U);

      const withdraw = (shares: bigint) => insWithdraw(module, { ...accounts, destToken: dest, shares, minPayout: 1n, poolKind: kind });
      // nothing was requested yet (512 withdrawExceedsRequest)
      expect(w.send([withdraw(held)], [who]).code).toBe(512);
      const request = insRequestWithdraw(module, { pool, receipt: receipt.publicKey, owner: who.publicKey, market: market.publicKey, shares: held });
      w.send([request], [who]).must();
      expect(r().pendingWithdrawShares).toBe(held);
      w.send([insCancelWithdraw(module, { receipt: receipt.publicKey, owner: who.publicKey })], [who]).must();
      expect(r().pendingWithdrawShares).toBe(0n);
      w.send([request], [who]).must();
      w.warp(delay + 1n);
      w.send([withdraw(held)], [who]).must();
      expect(w.tokens(dest)).toBeGreaterThan(99n * U);
      expect(r().shares).toBe(0n);
      // nothing to give up: forfeit is only for shares that are worth nothing
      const forfeit = w.send([insForfeit(module, { pool, receipt: receipt.publicKey, owner: who.publicKey, market: market.publicKey })], [who]);
      expect(forfeit.ok).toBe(false);
      expect(forfeit.code).not.toBeNull();
      w.send([insCloseReceipt(module, { receipt: receipt.publicKey, owner: who.publicKey })], [who]).must();
      expect(w.exists(receipt.publicKey)).toBe(false);
    });
  }
});

describe.skipIf(!haveElfs)("Reward module", () => {
  it("init, start, bid, settle, claim", async () => {
    const w = new World(), reward = w.programs.rewardModule, core = w.programs.percolator;
    const config = Keypair.generate(), authority = deriveRewardAuthority(reward, config.publicKey)[0];
    const market = w.addMarket("AAA", { rewardRecipient: authority, tradeFeeBps: 20n });
    const [ann, bob] = [await w.trader(100n * U), await w.trader(100n * U)];
    w.send([trade(core, { dex: w.dex.publicKey, buyerPortfolio: ann.portfolio, sellerPortfolio: bob.portfolio, buyer: ann.kp.publicKey, seller: bob.kp.publicKey, orders: [{ market: market.key, qty: 2n * U }] })], [ann.kp, bob.kp]).must();
    const fees = w.market(market.key).rewardAccrued;
    expect(fees).toBeGreaterThan(0n);

    const targetMint = w.newMint(), bidder = Keypair.generate();
    w.fund(bidder.publicKey);
    const quoteVault = w.tokenAccount(authority), escrow = w.tokenAccount(authority, 0n, targetMint);
    const source = w.tokenAccount(bidder.publicKey, 100n * U, targetMint), paid = w.tokenAccount(bidder.publicKey);
    const slots = 32n, rate = U, minRate = 300_000n;
    w.send([
      createProgramAccount({ payer: w.payer.publicKey, account: config.publicKey, programId: reward, space: REWARD_CFG_SIZE }),
      rewardInit(reward, { config: config.publicKey, percolatorProgram: core, dex: w.dex.publicKey, market: market.key, quoteMint: w.mint.publicKey, quoteVault, targetMint, targetEscrow: escrow, epochSlots: slots, minBatch: 1_000n, rate, minRate }),
    ], [config]).must();
    const cfg = () => parseRewardCfg(w.data(config.publicKey));
    expect([cfg().epochSlots, cfg().minBatch, cfg().rate, cfg().minRate, cfg().marketId]).toEqual([slots, 1_000n, rate, minRate, market.id]);
    expect(cfg().market.equals(market.key) && cfg().targetMint.equals(targetMint) && cfg().targetEscrow.equals(escrow)).toBe(true);

    const epoch = Keypair.generate(), receipt = Keypair.generate();
    w.send([
      createProgramAccount({ payer: w.payer.publicKey, account: epoch.publicKey, programId: reward, space: EPOCH_STATE_SIZE }),
      rewardStartEpoch(reward, { config: config.publicKey, epoch: epoch.publicKey, dex: w.dex.publicKey, market: market.key, quoteMint: w.mint.publicKey, dexVault: w.vault, quoteVault, percolatorProgram: core }),
    ], [epoch]).must();
    const ep = () => parseEpochState(w.data(epoch.publicKey));
    expect(ep().pot).toBe(fees);
    expect(w.tokens(quoteVault)).toBe(fees);
    w.send([
      createProgramAccount({ payer: bidder.publicKey, account: receipt.publicKey, programId: reward, space: BID_RECEIPT_SIZE }),
      rewardSubmitBid(reward, { config: config.publicKey, epoch: epoch.publicKey, receipt: receipt.publicKey, bidder: bidder.publicKey, source, escrow, mint: targetMint, amount: 10n * U, freshReceipt: true }),
    ], [bidder, receipt]).must();
    const bid = parseBidReceipt(w.data(receipt.publicKey));
    expect([bid.amount, bid.epochId]).toEqual([10n * U, ep().epochId]);
    expect(bid.bidder.equals(bidder.publicKey) && bid.epochAcc.equals(epoch.publicKey)).toBe(true);
    w.warp(slots + 1n);
    w.send([rewardSettleEpoch(reward, { config: config.publicKey, epoch: epoch.publicKey, escrow, targetMint })]).must();
    expect(ep().settled).toBe(true);
    w.send([rewardClaimQuote(reward, { config: config.publicKey, epoch: epoch.publicKey, receipt: receipt.publicKey, bidder: bidder.publicKey, quoteVault, bidderToken: paid, quoteMint: w.mint.publicKey })], [bidder]).must();
    expect(w.tokens(paid)).toBe(ep().quotePaid);
    for (const k of [config.publicKey, epoch.publicKey]) expect(decodeAccount(w.data(k))).not.toBeNull();
  });
});

describe.skipIf(!haveElfs)("PropAmm", () => {
  it("update: a paused maker quotes nothing", async () => {
    const w = new World();
    w.addMarket("AAA");
    const maker = await w.addMaker(1_000n * U), taker = await w.trader(100n * U);
    const args = { portfolio: taker.portfolio, symbol: "AAA", side: "long" as const, qty: U };
    expect((await w.client.previewTrade(args)).result.ok).toBe(true);
    const ixs = await w.client.openPosition({ ...args, taker: taker.kp.publicKey, limitPrice: 2n * PRICE });
    w.send([propAmmUpdate(w.programs.propAmm, { ctx: maker.ctx.publicKey, owner: maker.trader.kp.publicKey, paused: true, halfSpreadBps: 25n, impactBps: 2n, maxFillQty: 5n * U })], [maker.trader.kp]).must();
    const ctx = w.makerCtx();
    expect([ctx.paused, ctx.halfSpreadBps, ctx.impactBps, ctx.maxFillQty]).toEqual([true, 25n, 2n, 5n * U]);
    expect(w.send(ixs, [taker.kp]).code).toBe(200);
    await expect(w.client.openPosition({ ...args, taker: taker.kp.publicKey })).rejects.toThrow("propAmmPaused");
  });
});