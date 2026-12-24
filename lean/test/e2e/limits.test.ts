/** What a caller of LeanClient asks to be protected by is held against him by the real programs, or this fails. */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { World, haveElfs, U, PRICE } from "./world.js";
import { LeanClient, deriveInsPool, insInitPool, parseModuleInsReceipt } from "../../src/index.js";

async function trading() {
  const w = new World();
  w.addMarket("SOL");
  const alice = await w.trader(10_000n * U);
  await w.addMaker(1_000_000n * U);
  const size = () => { const l = w.portfolio(alice.portfolio).legs.find((x) => x.side !== 0); return l ? (l.sideName === "long" ? l.rawBasis : -l.rawBasis) : 0n; };
  const who = { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL" };
  return { w, alice, who, size };
}

describe.skipIf(!haveElfs)("LeanClient's protections reach the program", () => {
  it("the limit of an opening order, both sides", async () => {
    const { w, alice, who, size } = await trading();
    for (const [side, limitPrice] of [["long", 1n], ["short", 1_000n * PRICE]] as const) {
      expect(w.send(await w.client.openPosition({ ...who, side, qty: 10n * U, limitPrice }), [alice.kp]).ok, side).toBe(false);
    }
    expect(size()).toBe(0n);
  });

  it("a limit of 0 or less is refused, not read as any price", async () => {
    const { w, who } = await trading();
    for (const limitPrice of [0n, -5n]) for (const side of ["long", "short"] as const) {
      await expect(w.client.openPosition({ ...who, side, qty: U, limitPrice })).rejects.toThrow(/limitPrice/);
      await expect(w.client.previewTrade({ portfolio: who.portfolio, symbol: "SOL", side, qty: U, limitPrice })).rejects.toThrow(/limitPrice/);
    }
  });

  it("the limit of a close", async () => {
    const { w, alice, who, size } = await trading();
    w.send(await w.client.openPosition({ ...who, side: "long", qty: 10n * U }), [alice.kp]).must();
    expect(w.send(await w.client.closePosition({ ...who, limitPrice: 1_000n * PRICE }), [alice.kp]).ok).toBe(false);
    expect(size()).toBe(10n * U);
  });

  it("a close that lands after the position shrank does not open the other side", async () => {
    const { w, alice, who, size } = await trading();
    w.send(await w.client.openPosition({ ...who, side: "long", qty: 50n * U }), [alice.kp]).must();
    const late = await w.client.closePosition(who); // all 50
    w.send(await w.client.closePosition({ ...who, qty: 30n * U }), [alice.kp]).must();
    w.send(late, [alice.kp]);
    expect(size()).toBeGreaterThanOrEqual(0n);
  });

  it("minShares and minPayout", async () => {
    const w = new World(), module = w.programs.insuranceModule, market = Keypair.generate();
    const pool = deriveInsPool(module, market.publicKey, 0n, 20n, 0)[0];
    w.addMarket("SOL", { insuranceAuth: pool }, PRICE, market);
    w.send([insInitPool(module, { payer: w.payer.publicKey, market: market.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: w.programs.percolator, cooldownSlots: 0n, withdrawDelaySlots: 20n })]).must();
    const d = w.deployment(), client = new LeanClient(w.connection(), { ...d, markets: { SOL: { ...d.markets.SOL, insPool: pool } } });
    const who = Keypair.generate(), receipt = Keypair.generate();
    w.fund(who.publicKey);
    const source = w.tokenAccount(who.publicKey, 100n * U), dest = w.tokenAccount(who.publicKey);
    const at = { symbol: "SOL", kind: "insurance" as const, owner: who.publicKey, receipt: receipt.publicKey };
    const deposit = (minShares: bigint) => client.poolDeposit({ ...at, freshReceipt: true, sourceToken: source, amount: 100n * U, minShares });
    expect(w.send(await deposit(1_000n * U), [who, receipt]).ok).toBe(false);
    w.send(await deposit(1n), [who, receipt]).must();
    const shares = parseModuleInsReceipt(w.data(receipt.publicKey)).shares;
    w.send(await client.poolRequestWithdraw({ ...at, shares }), [who]).must();
    w.warp(21n);
    const withdraw = (minPayout: bigint) => client.poolWithdraw({ ...at, destToken: dest, burnShares: shares, minPayout });
    expect(w.send(await withdraw(1_000n * U), [who]).ok).toBe(false);
    w.send(await withdraw(1n), [who]).must();
  });
});
