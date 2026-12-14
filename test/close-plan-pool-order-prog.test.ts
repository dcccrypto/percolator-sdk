/**
 * planCloseSlabAttempt pool-spend ORDER vs the program (percolator-prog feat/v22-rc23-2026-10-22 fa5a84da,
 * src/v16_program.rs). The SDK pushes tag 84 first (market-lifecycle.ts:314-316), then payee tag 90 legs. Is there a
 * program rule that payee claims are paid first, or that CloseSlab refuses after this order?
 *
 * Program rule (quoted):
 *   tag 84 handle_withdraw_protocol_fee :25804. Pool = insurance - source_insurance_credit_reserved
 *     - insurance_domain_budget_remaining - rent_unrouted (:25877-25890). protocol_fee_withdraw_amount
 *     (:52028-52052): amount 0 = all owed; transfer = min(owed, pool, vault); transfer 0 -> EngineLockActive.
 *     This is a clamp with partial fill (:25862-25875).
 *   tag 90 handle_withdraw_creator_fee :25979. EXACT DEBIT, NO PARTIAL FILL (:25962-25971): amount 0 -> Invalid
 *     (:26119), amount > claimable -> CreatorFeeOverClaim (:26145), above the remaining surplus ->
 *     withdraw_insurance_surplus_not_atomic fails (EngineLockActive) and nothing is debited (:26155-26157).
 *     That engine bound is insurance - reserved - budget with NO rent_unrouted term (percolator engine
 *     src/v16.rs withdraw_insurance_surplus_delta :11581-11585), and tag 90 has no wrapper-side rent check, so tag 90
 *     can draw up to pool + rent_unrouted (the comments at :25888-25889 / :28352-28353 say the engine excludes rent; it
 *     does not). The model keeps `rent` separate for that reason; the SDK sizes off feeBackingAtoms = pool only.
 *   CloseSlab close_slab_scan_and_check :28295. Same pool (:28341-28354). Refuses with CloseSlabFeesOutstanding =
 *     Custom(71) (:1838) iff close_refused_for_fees(outstanding, pool) (:28355-28360), where
 *     close_refused_for_fees = `outstanding.min(unbudgeted_pool) > 0` (:15039-15041) and outstanding =
 *     protocol + LP + staker legs + EVERY asset's creator pot, AdminSigned included (outstanding_fee_legs
 *     :15021-15035, outstanding_fee_legs_view :27914-27942).
 *
 * So the program has NO priority between tag 84 and tag 90. Each instruction draws on the shared pool in transaction
 * order. Whatever the order, CloseSlab passes once the pool is 0 or nothing is owed. Since tag 84 clamps and the
 * planner sizes each tag 90 at min(owed, left), every order spends exactly min(sum owed, pool). The refusal result is
 * therefore the same for every order, and (with the LP and staker legs at 0: they clear only via tag 87, which this
 * plan never sends, and they are the same in every order) the SDK's "tag 84 first" never makes CloseSlab refuse and
 * never makes a leg fail. Order only decides WHO gets a pool that is too small: the SDK pays the protocol first, and a payee's
 * unbacked rest is retired by the close (:28336-28340 "the unbacked remainder is unpayable by anyone"). The program
 * allows either split, so this is not a mismatch. The comment at market-lifecycle.ts:337-338 is about payee legs vs the
 * AdminSigned check (that check runs after the loop), not about payees vs tag 84; the JSDoc at :230 already says "tag 84
 * first". Not modelled (runProgram throws on them, fail-closed): tag 41 insuranceRecredit, the Refused route,
 * payeeGraceOver, several legs on one asset.
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { planCloseSlabAttempt, type CloseSlabAttemptArgs, type CloseSlabCreatorFeeLegV22 } from "../src/solana/market-lifecycle.js";

const W = new PublicKey("ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB");
const pk = (): PublicKey => Keypair.generate().publicKey;
const own = (ixs: TransactionInstruction[]) => ixs.filter((i) => i.programId.equals(W));
const u128 = (d: Uint8Array, o: number) => {
  const b = Buffer.from(d);
  return b.readBigUInt64LE(o) + (b.readBigUInt64LE(o + 8) << 64n);
};
const min = (a: bigint, b: bigint) => (a < b ? a : b);

const base: CloseSlabAttemptArgs = {
  programId: W, market: pk(), vaultToken: pk(), closer: pk(), closerDestToken: pk(),
  closeAuthorityEpoch: 2n, hasLpVault: false,
};
const proto = (owed: bigint) => ({ authority: pk(), destToken: pk(), authorityEpoch: 5n, owed });
const payee = (assetIndex: number, owed: bigint): CloseSlabCreatorFeeLegV22 => ({
  assetIndex, route: "Payee", owed, authorityEpoch: 1n, payee: pk(), vaultMint: pk(),
});
const payee0 = (assetIndex: number, owed: bigint): CloseSlabCreatorFeeLegV22 => ({ assetIndex, route: "Payee", owed, authorityEpoch: 1n });
const admin = (assetIndex: number, owed: bigint): CloseSlabCreatorFeeLegV22 => ({
  assetIndex, route: "AdminSigned", owed, authorityEpoch: 0n,
});

/** pool = the CloseSlab / tag 84 unbudgeted pool (rent excluded); rent = rent_unrouted, reachable by tag 90 only. */
interface World { pool: bigint; rent: bigint; protocolOwed: bigint; creatorOwed: Map<number, bigint> }
type Step = { tag: number; amount: bigint; asset?: number };
interface Outcome { steps: Step[]; refused71: boolean; poolLeft: bigint; paidProtocol: bigint; paidCreator: Map<number, bigint> }

function world(pool: bigint, protocolOwed: bigint, legs: CloseSlabCreatorFeeLegV22[], rent = 0n): World {
  const creatorOwed = new Map<number, bigint>();
  for (const l of legs) creatorOwed.set(l.assetIndex, (creatorOwed.get(l.assetIndex) ?? 0n) + l.owed);
  return { pool, rent, protocolOwed, creatorOwed };
}

/** The program's tag 84 / tag 90 / tag 13 pool rules (file header). Throws where the program errors (tx sinks). */
function runProgram(w0: World, steps: Step[]): Outcome {
  const w: World = { ...w0, creatorOwed: new Map(w0.creatorOwed) };
  const paidCreator = new Map<number, bigint>();
  let paidProtocol = 0n;
  let refused71: boolean | undefined;
  for (const s of steps) {
    if (refused71 !== undefined) throw new Error("instruction after CloseSlab");
    if (s.tag === 84) {
      // :52040-52049 (amount 0 = all; clamp; zero transfer = EngineLockActive)
      const requested = s.amount === 0n ? w.protocolOwed : s.amount;
      if (requested === 0n || requested > w.protocolOwed) throw new Error("tag 84 InvalidInstruction");
      const t = min(requested, w.pool);
      if (t === 0n) throw new Error("tag 84 EngineLockActive (pool empty)");
      w.pool -= t; w.protocolOwed -= t; paidProtocol += t;
    } else if (s.tag === 90) {
      const owed = w.creatorOwed.get(s.asset!) ?? 0n;
      if (s.amount === 0n) throw new Error("tag 90 InvalidInstruction"); // :26119
      if (s.amount > owed) throw new Error("tag 90 CreatorFeeOverClaim"); // :26145
      // :26156 -> engine withdraw_insurance_surplus_delta: bound is pool + rent (no rent_unrouted term)
      if (s.amount > w.pool + w.rent) throw new Error("tag 90 EngineLockActive (surplus too thin, no partial fill)");
      if (s.amount <= w.pool) w.pool -= s.amount;
      else { w.rent -= s.amount - w.pool; w.pool = 0n; }
      w.creatorOwed.set(s.asset!, owed - s.amount);
      paidCreator.set(s.asset!, (paidCreator.get(s.asset!) ?? 0n) + s.amount);
    } else if (s.tag === 13) {
      let outstanding = w.protocolOwed;
      for (const v of w.creatorOwed.values()) outstanding += v;
      refused71 = min(outstanding, w.pool) > 0n; // :15039-15041
    } else {
      throw new Error(`unexpected tag ${s.tag}`);
    }
  }
  if (refused71 === undefined) throw new Error("no CloseSlab");
  return { steps, refused71, poolLeft: w.pool, paidProtocol, paidCreator };
}

function stepsOf(ixs: TransactionInstruction[]): Step[] {
  return own(ixs).map((i) => {
    const tag = i.data[0];
    if (tag === 90) return { tag, amount: u128(i.data, 1), asset: Buffer.from(i.data).readUInt16LE(17) };
    if (tag === 84) return { tag, amount: u128(i.data, 1) };
    return { tag, amount: 0n };
  });
}

/** The other order the program allows: every payee leg first (min(owed, left)), tag 84 last. */
function payeeFirstSteps(w: World, legs: CloseSlabCreatorFeeLegV22[]): Step[] {
  let left = w.pool;
  const steps: Step[] = [];
  for (const l of legs) {
    if (l.route !== "Payee" || l.owed <= 0n || left === 0n) continue;
    const a = min(l.owed, left);
    left -= a;
    steps.push({ tag: 90, amount: a, asset: l.assetIndex });
  }
  if (w.protocolOwed > 0n && left > 0n) steps.push({ tag: 84, amount: 0n });
  steps.push({ tag: 13, amount: 0n });
  return steps;
}

function plan(pool: bigint, protocolOwed: bigint, legs: CloseSlabCreatorFeeLegV22[]) {
  const ixs = planCloseSlabAttempt({
    ...base, feeBackingAtoms: pool, creatorFees: legs,
    ...(protocolOwed > 0n ? { protocolFee: proto(protocolOwed) } : {}),
  });
  // one idempotent payee-ATA create per tag 90, nothing else outside the wrapper
  expect(ixs.length - own(ixs).length).toBe(stepsOf(ixs).filter((s) => s.tag === 90).length);
  const w = world(pool, protocolOwed, legs);
  return { ixs, steps: stepsOf(ixs), w, sdk: runProgram(w, stepsOf(ixs)), alt: runProgram(w, payeeFirstSteps(w, legs)) };
}

// keygen-heavy under load (a 4 s case seen at load 40): a per-case budget well above the 5 s default
describe("planCloseSlabAttempt pool-spend order vs program tag 84 / tag 90 / CloseSlab (prog fa5a84da)", { timeout: 30_000 }, () => {
  it("pool covers protocol + payee: [84 all, 90 full, 13], CloseSlab passes, both paid in full", () => {
    const { steps, sdk, alt } = plan(200n, 100n, [payee(0, 40n)]);
    expect(steps).toEqual([{ tag: 84, amount: 0n }, { tag: 90, amount: 40n, asset: 0 }, { tag: 13, amount: 0n }]);
    expect(sdk.refused71).toBe(false);
    expect(sdk.paidProtocol).toBe(100n);
    expect(sdk.paidCreator.get(0)).toBe(40n);
    expect(alt.refused71).toBe(false);
  });

  it("pool covers protocol only (100 = P): [84, 13]; payee not planned, CloseSlab passes (pool 0), same verdict as payee-first", () => {
    const { steps, sdk, alt } = plan(100n, 100n, [payee(0, 40n)]);
    expect(steps.map((s) => s.tag)).toEqual([84, 13]);
    expect(sdk.refused71).toBe(false);
    expect(sdk.poolLeft).toBe(0n);
    expect(sdk.paidCreator.get(0) ?? 0n).toBe(0n);
    // the program allows payee-first too: the split differs (40/60 vs 0/100), the CloseSlab result does not
    expect(alt.refused71).toBe(false);
    expect(alt.paidCreator.get(0)).toBe(40n);
    expect(alt.paidProtocol).toBe(60n);
  });

  it("pool covers the payee pot only (40): with P owed tag 84 takes it ([84, 13]); with P = 0 the payee gets it ([90 40, 13])", () => {
    const a = plan(40n, 100n, [payee(0, 40n)]);
    expect(a.steps.map((s) => s.tag)).toEqual([84, 13]);
    expect(a.sdk.paidProtocol).toBe(40n);
    expect(a.sdk.refused71).toBe(false);
    expect(a.alt.refused71).toBe(false);
    const b = plan(40n, 0n, [payee(0, 40n)]);
    expect(b.steps).toEqual([{ tag: 90, amount: 40n, asset: 0 }, { tag: 13, amount: 0n }]);
    expect(b.sdk.refused71).toBe(false);
    expect(b.sdk.paidCreator.get(0)).toBe(40n);
  });

  it("zero pool: only CloseSlab; any tag 84 / tag 90 would sink the tx, CloseSlab passes (min(owed, 0) = 0)", () => {
    const { steps, sdk, w } = plan(0n, 100n, [payee(0, 40n), payee(1, 7n)]);
    expect(steps.map((s) => s.tag)).toEqual([13]);
    expect(sdk.refused71).toBe(false);
    expect(() => runProgram(w, [{ tag: 84, amount: 0n }, { tag: 13, amount: 0n }])).toThrow(/EngineLockActive/);
    expect(() => runProgram(w, [{ tag: 90, amount: 1n, asset: 0 }, { tag: 13, amount: 0n }])).toThrow(/EngineLockActive/);
    // with rent_unrouted 30 the pool is still 0 for tag 84 / CloseSlab, but tag 90 could draw the rent (header);
    // the SDK does not plan that claim, and CloseSlab passes either way
    const wr = world(0n, 100n, [payee(0, 40n)], 30n);
    expect(() => runProgram(wr, [{ tag: 84, amount: 0n }, { tag: 13, amount: 0n }])).toThrow(/EngineLockActive/);
    expect(runProgram(wr, [{ tag: 90, amount: 30n, asset: 0 }, { tag: 13, amount: 0n }]).refused71).toBe(false);
    expect(runProgram(wr, [{ tag: 13, amount: 0n }]).refused71).toBe(false);
  });

  it("AdminSigned pot: SDK throws exactly when the program refuses 71 (pool left after 84 + payee > 0), plans when it passes", () => {
    const legs = [admin(3, 9n), payee(0, 40n)];
    // pool 150: 84 takes 100, payee 40, 10 left backs the AdminSigned 9 -> program refuses 71
    const w150 = world(150n, 100n, legs);
    expect(runProgram(w150, payeeFirstSteps(w150, legs)).refused71).toBe(true);
    expect(runProgram(w150, [{ tag: 84, amount: 0n }, { tag: 90, amount: 40n, asset: 0 }, { tag: 13, amount: 0n }]).refused71).toBe(true);
    expect(() => planCloseSlabAttempt({ ...base, protocolFee: proto(100n), creatorFees: legs, feeBackingAtoms: 150n })).toThrow(/asset 3 owes 9/);
    // pool 140: everything spent, AdminSigned pot unbacked -> CloseSlab passes; SDK plans [84, 90, 13]
    const { steps, sdk, alt } = plan(140n, 100n, legs);
    expect(steps.map((s) => s.tag)).toEqual([84, 90, 13]);
    expect(sdk.refused71).toBe(false);
    expect(alt.refused71).toBe(false);
  });

  it("two payee legs: tag 84 first, then legs in order capped at what is left ([84, 90 20, 90 10, 13])", () => {
    const { steps, sdk, alt } = plan(130n, 100n, [payee(0, 20n), payee(1, 20n)]);
    expect(steps).toEqual([
      { tag: 84, amount: 0n }, { tag: 90, amount: 20n, asset: 0 }, { tag: 90, amount: 10n, asset: 1 }, { tag: 13, amount: 0n },
    ]);
    expect(sdk.refused71).toBe(false);
    expect(sdk.poolLeft).toBe(0n);
    expect(alt.refused71).toBe(false);
    expect(alt.paidProtocol).toBe(90n); // payee-first: 20 + 20 then 84 clamps to 90
  });

  it("sweep: SDK plan never sinks, never leaves CloseSlab refusing, spends min(sum owed, pool); verdict order-independent", () => {
    let seed = 0x5eedn;
    const rnd = (n: number): bigint => {
      seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
      return (seed >> 33n) % BigInt(n);
    };
    const rows: string[] = [];
    // fixed keys: a Keypair.generate per row costs more than the planner
    const keys = [pk(), pk(), pk(), pk(), pk()];
    const fixedProto = proto(0n);
    for (let i = 0; i < 1000; i++) {
      const P = rnd(3) === 0n ? 0n : rnd(200);
      const legs: CloseSlabCreatorFeeLegV22[] = [];
      const nPayee = Number(rnd(4));
      for (let k = 0; k < nPayee; k++) legs.push({ ...payee0(k, rnd(3) === 0n ? 0n : rnd(80)), payee: keys[k], vaultMint: keys[4] });
      if (rnd(3) === 0n) legs.push(admin(7, 1n + rnd(30)));
      let owedAll = P;
      for (const l of legs) owedAll += l.owed;
      const pool = rnd(Number(owedAll) + 60);
      const w = world(pool, P, legs);
      const alt = runProgram(w, payeeFirstSteps(w, legs));
      let thrown: Error | undefined;
      let ixs: TransactionInstruction[] = [];
      try {
        ixs = planCloseSlabAttempt({ ...base, feeBackingAtoms: pool, creatorFees: legs, ...(P > 0n ? { protocolFee: { ...fixedProto, owed: P } } : {}) });
      } catch (e) {
        thrown = e as Error;
      }
      if (thrown) {
        // only the AdminSigned refusal may throw, and only when the program would refuse 71 in every order
        if (!/live asset_admin/.test(thrown.message) || !alt.refused71) rows.push(`#${i} P=${P} pool=${pool} threw ${thrown.message}`);
        continue;
      }
      let sdk: Outcome;
      try {
        sdk = runProgram(w, stepsOf(ixs));
      } catch (e) {
        rows.push(`#${i} P=${P} pool=${pool} tx sinks: ${(e as Error).message}`);
        continue;
      }
      let paid = sdk.paidProtocol;
      for (const v of sdk.paidCreator.values()) paid += v;
      let payeeOwed = P;
      for (const l of legs) if (l.route === "Payee") payeeOwed += l.owed;
      if (sdk.refused71 || alt.refused71 !== sdk.refused71) rows.push(`#${i} P=${P} pool=${pool} refused sdk=${sdk.refused71} alt=${alt.refused71}`);
      if (paid !== min(payeeOwed, pool)) rows.push(`#${i} P=${P} pool=${pool} paid ${paid} != ${min(payeeOwed, pool)}`);
    }
    expect(rows).toEqual([]);
  }, 60_000);
});
