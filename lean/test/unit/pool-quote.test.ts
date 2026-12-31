/** `quotePayout` on a stake made by hand, no chain: what a withdrawal that was asked for pays while a market runs, while it winds down, and once it is resolved (buffer-end.md, row 5) */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import type { ModuleInsReceipt } from "../../src/core2/accounts.js";
import { quotePayout, stakeOf, type PoolView, type StakeView } from "../../src/pool.js";

const key = () => Keypair.generate().publicKey;
const owner = key();

/** `cash`: what can be paid now; `money`: what the shares are a claim on; `resolved`: the market is resolved (not merely winding down) */
function pool(o: { totalShares: bigint; cash: bigint; money: bigint; resolved: boolean; kind?: "buffer" | "insurance" }): PoolView {
  return { address: key(), kind: o.kind ?? "buffer", market: key(), marketId: 1n, pool: { totalShares: o.totalShares } as never, money: o.money, cash: o.cash,
    closed: null, withdrawDelaySlots: 100n, cooldownSlots: 0n, slot: 1_000n, resolved: o.resolved };
}
/** a receipt with `shares`; `asked`: a withdrawal of `shares` asked for, paying at most `most`, open from `unlockSlot` */
function stake(p: PoolView, o: { shares: bigint; asked?: { shares: bigint; most: bigint; unlockSlot: bigint } }): StakeView {
  const receipt: ModuleInsReceipt = { shares: o.shares, pool: p.address, owner, lastDepositSlot: 0n, pendingWithdrawShares: o.asked?.shares ?? 0n,
    withdrawUnlockSlot: o.asked?.unlockSlot ?? 0n, startSlot: 0n, exitCapPayout: o.asked?.most ?? 0n, minShares: 0n };
  return stakeOf(p.address, receipt, p);
}
// The request was made when 1,000 shares stood behind 1,000: 100 shares, most 100. Then fees of 500 came in: 1,000 shares now stand behind 1,500.
const asked = { shares: 100n, most: 100n, unlockSlot: 500n };

describe("quotePayout after fees came in following a withdrawal request", () => {
  it("a running market: the request's limit counts, as before", () => {
    const q = quotePayout(stake(pool({ totalShares: 1000n, cash: 1500n, money: 1500n, resolved: false }), { shares: 100n, asked }));
    expect(q).toMatchObject({ shares: 100n, payout: 100n, worth: 150n });
  });

  it("a market that is winding down is not resolved: the limit counts", () => {
    const q = quotePayout(stake(pool({ totalShares: 1000n, cash: 1500n, money: 1500n, resolved: false }), { shares: 100n, asked }));
    expect(q).toMatchObject({ payout: 100n, worth: 150n });
  });

  it("a resolved market: the full part, and the payout equals the worth", () => {
    const q = quotePayout(stake(pool({ totalShares: 1000n, cash: 1500n, money: 1500n, resolved: true }), { shares: 100n, asked }));
    expect(q).toMatchObject({ shares: 100n, payout: 150n, worth: 150n });
    expect(q.payout).toBe(q.worth);
  });

  it("a resolved market still needs the request, its waiting time over, and the shares asked for", () => {
    const p = pool({ totalShares: 1000n, cash: 1500n, money: 1500n, resolved: true });
    expect(() => quotePayout(stake(p, { shares: 100n, asked: { ...asked, unlockSlot: 2_000n } }))).toThrow(/opens in/);
    expect(() => quotePayout(stake(p, { shares: 100n }))).toThrow(/must be asked for/);
    expect(() => quotePayout(stake(p, { shares: 150n, asked }), 120n)).toThrow(/100 shares were asked for, not 120/);
  });

  it("a resolved insurance pool whose cash is less than its money: the cash bounds the payout", () => {
    // 500 of the insurance is lent to winners: 1,000 can be paid now, 1,500 is the claim
    const q = quotePayout(stake(pool({ totalShares: 1000n, cash: 1000n, money: 1500n, resolved: true, kind: "insurance" }), { shares: 100n, asked: { ...asked, most: 150n } }));
    expect(q).toMatchObject({ payout: 100n, worth: 150n });
  });
});
