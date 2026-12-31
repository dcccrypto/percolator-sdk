/** A market's pool while fees wait, against the programs: what the client says and builds is what the InsuranceModule of program update 1 does (percolator-lean companions/docs/buffer-end.md). */
import { describe, expect, it } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { MktOff, deriveInsPool, insForfeit, insInitPool, resolveMarket, startWindDown } from "../../src/index.js";
import { PRICE, U, World, haveElfs } from "./world.js";

function pooled() {
  const w = new World(), key = Keypair.generate(), module = w.programs.insuranceModule, pool = deriveInsPool(module, key.publicKey, 0n, 20n, 1)[0];
  w.addMarket("SOL", { bufferAuth: pool, maxStaleness: 5_000n }, PRICE, key);
  w.send([insInitPool(module, { payer: w.payer.publicKey, market: key.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: w.programs.percolator, cooldownSlots: 0n, withdrawDelaySlots: 20n, poolKind: 1 })]).must();
  return { w, market: key.publicKey, pool, at: { market: key.publicKey, kind: "buffer" as const } };
}
const holder = (w: World) => { const kp = Keypair.generate(); w.fund(kp.publicKey); return { kp, token: w.tokenAccount(kp.publicKey, 1_000n * U), receipt: Keypair.generate() }; };
/** what losses and the launcher's payout do to the two numbers of the market: the money of the buffer (the vault's tokens follow it) and the fees that wait */
function set(p: ReturnType<typeof pooled>, buffer: bigint, fees: bigint) {
  const d = p.w.data(p.market), was = d.readBigUInt64LE(MktOff.buffer), dex = p.w.data(p.w.vault);
  d.writeBigUInt64LE(buffer, MktOff.buffer); d.writeBigUInt64LE(fees, MktOff.rewardAccrued); p.w.setData(p.market, p.w.programs.percolator, d);
  dex.writeBigUInt64LE(dex.readBigUInt64LE(64) + buffer - was, 64);
  const a = p.w.svm.getAccount(p.w.vault.toBase58() as never) as unknown as { programAddress: string }; p.w.setData(p.w.vault, new (p.market.constructor as typeof PublicKey)(a.programAddress), dex);
}
async function staked(amount = 100n * U) {
  const p = pooled(), { w } = p, c = w.client, h = holder(w), own = { owner: h.kp.publicKey, receipt: h.receipt.publicKey };
  w.send(await c.poolDeposit({ ...p.at, ...own, sourceToken: h.token, amount }), [h.kp, h.receipt]).must();
  return { p, w, c, h, own, shares: (await c.getStake(h.receipt.publicKey)).receipt.shares };
}

describe.skipIf(!haveElfs)("a market's pool while fees wait", () => {
  it("1,000 shares an atom: the program takes a deposit; one share more for each atom less and it answers 508, and the client says closed", async () => {
    const { p, w, c } = await staked(), b = holder(w);
    set(p, 100_000n, 0n); // 100 U of shares, 0.1 U of money: exactly 1,000 shares an atom
    expect((await c.getPool(p.at)).closed).toBeNull();
    const ixs = await c.poolDeposit({ ...p.at, owner: b.kp.publicKey, receipt: b.receipt.publicKey, sourceToken: b.token, amount: 1_000n });
    set(p, 99_999n, 0n);
    expect((await c.getPool(p.at)).closed).toMatch(/nearly everything/);
    expect(w.send(ixs, [b.kp, b.receipt]).code).toBe(508);
    set(p, 100_000n, 0n); w.send(ixs, [b.kp, b.receipt]).must();
  });

  it("an empty buffer: the shares are asked for and not given up, and are paid once the fees are in", async () => {
    const { p, w, c, h, own, shares } = await staked(), F = 10n * U;
    set(p, 0n, F);
    await expect(c.poolClose(own)).rejects.toThrow(/fees that wait/);
    expect(w.send([insForfeit(w.programs.insuranceModule, { pool: p.pool, market: p.market, ...own })], [h.kp]).code).toBe(516);
    w.send(await c.poolRequestWithdraw(own), [h.kp]).must(); w.warp(20n);
    const s = await c.getStake(h.receipt.publicKey);
    expect(s.request!.most).toBe((shares * F) / s.pool.pool.totalShares);
    const X = F / 5n, before = w.tokens(h.token), ixs = await c.poolWithdraw({ ...own, destToken: h.token, paidInFront: X });
    set(p, X, F - X); // the payout in front
    w.send(ixs, [h.kp]).must();
    expect(w.tokens(h.token) - before).toBe((shares * X) / s.pool.pool.totalShares);
  });

  it("a resolved market: a request pays the shares' full part, also what came in after it", async () => {
    const { p, w, c, h, own, shares } = await staked(), core = w.programs.percolator;
    w.send(await c.poolRequestWithdraw(own), [h.kp]).must(); w.warp(6_000n);
    set(p, 150n * U, 0n);
    w.send([startWindDown(core, { market: p.market })]).must(); w.send([resolveMarket(core, { market: p.market })]).must();
    const s = await c.getStake(h.receipt.publicKey), full = (shares * (150n * U)) / s.pool.pool.totalShares, before = w.tokens(h.token);
    expect(full).toBeGreaterThan(s.request!.most);
    w.send(await c.poolWithdraw({ ...own, destToken: h.token }), [h.kp]).must();
    expect(w.tokens(h.token) - before).toBe(full);
  });

  it("a part under one atom of everything that waits: the program takes the shares back", async () => {
    const { p, w, c, h, own } = await staked();
    set(p, 0n, 1n);
    w.send(await c.poolClose(own), [h.kp]).must(); expect(w.exists(h.receipt.publicKey)).toBe(false);
  });
});
