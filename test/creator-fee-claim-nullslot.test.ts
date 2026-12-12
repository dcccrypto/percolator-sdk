/**
 * Creator-fee claim with no `nowSlot` (prog #651 grace). Tests only: pins that a missing slot cannot misroute a claim.
 *
 * Caller census (src/ at 8b1aa69 / dbe129c):
 *   - `readCreatorFeeClaimStateV22`: NO in-repo caller. It is exported for apps; nothing in src/ feeds its result into a
 *     planner. The scan below (a tripwire: counts direct-call args only) fails on a new direct call with fewer than 3 args.
 *   - `planCloseSlabAttempt`: two in-repo calls, both in `planPayeeGraceCloseSequenceV22`, both forcing `payeeGraceOver: true`.
 *   - `buildClaimCreatorFeeToPayeeIxsV22`: one in-repo caller, `planCloseSlabAttempt` (default `createPayeeAta`).
 *
 * Why null is safe for routing: `nowSlot` feeds only `payeeGraceOver`; `route` (asset_admin + p4 bit 3) and `owed` (pots)
 * never read it. Past the grace with `payeeGraceOver` left false, the planner still sends tag 90 to the payee's ATA, and
 * the program keeps paying the payee until a CloseSlab re-books the pot (abi/creator-fee-payee-v22.ts header), so the
 * money goes to the right wallet. The only cost is that a payee ATA that cannot receive sinks that tx; passing the slot
 * (or `planPayeeGraceCloseSequenceV22`) is the escape.
 *
 * ATA: v2.2 collateral is classic SPL Token only, so the payee ATA is always the classic one. The create is the
 * idempotent variant (ATA ix 1), which succeeds when the account already exists. A Token-2022 ATA for the same
 * (payee, mint) is a different address and is never targeted.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { describe, expect, it } from "vitest";
import * as P from "../src/abi/creator-fee-payee-v22.js";
import * as B from "../src/solana/creator-fee-payee-v22.js";
import { planCloseSlabAttempt } from "../src/solana/market-lifecycle.js";
import { LAYOUT_V22 } from "../src/abi/layout.js";
import { P4_FLAG_CREATOR_FEE_PAYEE_V22 } from "../src/abi/v22-wire.js";
import { V17_CREATOR_FEE_CLAIMABLE_OFF } from "../src/solana/slab.js";
import { stampMarket } from "./helpers/stamp.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/creator-fee-payee-parity.json", import.meta.url), "utf8")) as {
  offsets: Record<string, number>;
};
const pk = (): PublicKey => Keypair.generate().publicKey;
const L = LAYOUT_V22;

function market(n: number): Uint8Array {
  return stampMarket(new Uint8Array(L.marketGroupOff + L.marketGroupLen + n * L.assetSlotStride), L.version);
}
function setAsset(d: Uint8Array, i: number, o: { admin?: PublicKey; p4?: number; pot?: bigint; epoch?: bigint }): void {
  const slot = L.marketGroupOff + L.marketGroupLen + i * L.assetSlotStride;
  const v = new DataView(d.buffer);
  if (o.admin) d.set(o.admin.toBytes(), slot + FX.offsets.profileAssetAdmin);
  if (o.p4 !== undefined) d[slot + L.wrapperSlot.profileP4Flags] = o.p4;
  if (o.pot !== undefined) v.setBigUint64(slot + FX.offsets.profileCreatorFeeClaimable, o.pot, true);
  if (o.epoch !== undefined) v.setBigUint64(slot + L.wrapperSlot.controlSequences + FX.offsets.controlAuthorityEpoch, o.epoch, true);
}
function setResolved(d: Uint8Array, resolvedSlot: bigint): void {
  d[L.marketGroupOff + L.group.mode] = 1;
  new DataView(d.buffer).setBigUint64(L.marketGroupOff + P.MARKET_GROUP_RESOLVED_SLOT_OFF_V22, resolvedSlot, true);
}

/** Resolved market, grace long over: asset 0 Payee (pot 40 + legacy 2), asset 1 AdminSigned, asset 2 Refused. */
function pastGraceMarket(): { d: Uint8Array; now: bigint; admin: PublicKey } {
  const d = market(3);
  const admin = pk();
  setResolved(d, 1_000n);
  new DataView(d.buffer).setBigUint64(FX.offsets.headerLen + V17_CREATOR_FEE_CLAIMABLE_OFF, 2n, true);
  setAsset(d, 0, { p4: P4_FLAG_CREATOR_FEE_PAYEE_V22, pot: 40n, epoch: 5n });
  setAsset(d, 1, { admin, p4: P4_FLAG_CREATOR_FEE_PAYEE_V22, pot: 7n, epoch: 6n });
  setAsset(d, 2, { pot: 9n, epoch: 7n });
  return { d, now: 1_000n + P.CREATOR_PAYEE_GRACE_SLOTS_V22 + 50_000n, admin };
}

/** Every `.ts` file under src/. */
function srcFiles(dir = new URL("../src", import.meta.url).pathname): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? srcFiles(p) : p.endsWith(".ts") ? [p] : [];
  });
}
/** Code call sites of `name(` (comments and string literals stripped, the definition excluded): file, top-level arg count, text. */
function callSites(name: string): { file: string; args: number; text: string }[] {
  const out: { file: string; args: number; text: string }[] = [];
  for (const file of srcFiles()) {
    const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
    const re = new RegExp(`(?<![\\w$])${name}\\(`, "g");
    for (let m = re.exec(code); m; m = re.exec(code)) {
      if (/function\s+$/.test(code.slice(Math.max(0, m.index - 12), m.index))) continue;
      let depth = 1, args = 0, i = m.index + m[0].length, any = false;
      for (; i < code.length && depth > 0; i++) {
        const c = code[i];
        if ("([{".includes(c)) depth++;
        else if (")]}".includes(c)) depth--;
        else if (c === "," && depth === 1) args++;
        if (depth > 0 && !/\s/.test(c)) any = true;
      }
      out.push({ file: file.slice(file.indexOf("/src/") + 1), args: any ? args + 1 : 0, text: code.slice(m.index, i) });
    }
  }
  return out;
}

describe("caller census (src/)", () => {
  it("readCreatorFeeClaimStateV22: every in-repo caller passes nowSlot (today there are none)", () => {
    const sites = callSites("readCreatorFeeClaimStateV22");
    expect(sites.filter((s) => s.args < 3), "a src/ caller omits nowSlot: payeeGraceOver would be false after the grace").toEqual([]);
  });
  it("planCloseSlabAttempt: the in-repo callers (planPayeeGraceCloseSequenceV22 tx1, tx2) all force payeeGraceOver: true", () => {
    const sites = callSites("planCloseSlabAttempt");
    expect(sites.map((s) => s.file)).toEqual(["src/solana/market-lifecycle.ts", "src/solana/market-lifecycle.ts"]);
    for (const s of sites) expect(s.text).toMatch(/payeeGraceOver:\s*true/);
  });
  it("buildClaimCreatorFeeToPayeeIxsV22: the only in-repo caller is planCloseSlabAttempt", () => {
    expect(callSites("buildClaimCreatorFeeToPayeeIxsV22").map((s) => s.file)).toEqual(["src/solana/market-lifecycle.ts"]);
  });
});

describe("readCreatorFeeClaimStateV22: a null slot changes payeeGraceOver only", () => {
  it("past the grace, route / owed / epoch / resolved fields match with and without nowSlot, for all three routes", () => {
    const { d, now } = pastGraceMarket();
    const want = [
      { route: "Payee", owed: 42n, authorityEpoch: 5n },
      { route: "AdminSigned", owed: 7n, authorityEpoch: 6n },
      { route: "Refused", owed: 9n, authorityEpoch: 7n },
    ];
    for (let i = 0; i < 3; i++) {
      const withSlot = B.readCreatorFeeClaimStateV22(d, i, now);
      const noSlot = B.readCreatorFeeClaimStateV22(d, i);
      const nullSlot = B.readCreatorFeeClaimStateV22(d, i, null);
      expect(withSlot).toMatchObject({ ...want[i], resolved: true, resolvedSlot: 1_000n, payeeGraceOver: true });
      const { payeeGraceOver: _a, ...restWith } = withSlot;
      const { payeeGraceOver: g1, ...restNo } = noSlot;
      const { payeeGraceOver: g2, ...restNull } = nullSlot;
      expect(g1).toBe(false);
      expect(g2).toBe(false);
      expect({ ...restNo, assetAdmin: restNo.assetAdmin.toBase58() }).toEqual({ ...restWith, assetAdmin: restWith.assetAdmin.toBase58() });
      expect({ ...restNull, assetAdmin: restNull.assetAdmin.toBase58() }).toEqual({ ...restWith, assetAdmin: restWith.assetAdmin.toBase58() });
    }
  });
  it("re-book decision: only the Payee pot differs (orphaned with the slot, owed via tag 90 without it)", () => {
    const { d, now } = pastGraceMarket();
    const orphaned = (i: number, slot: bigint | null): boolean => {
      const s = B.readCreatorFeeClaimStateV22(d, i, slot);
      return P.creatorPotOrphanedV22(s.assetAdmin, s.payeeFlag, s.owed, s.payeeGraceOver);
    };
    expect([0, 1, 2].map((i) => orphaned(i, now))).toEqual([true, false, true]);
    expect([0, 1, 2].map((i) => orphaned(i, null))).toEqual([false, false, true]);
  });
});

describe("planCloseSlabAttempt fed a null-slot read past the grace", () => {
  const programId = pk(), mkt = pk(), vaultToken = pk(), closer = pk(), closerDestToken = pk(), payee = pk(), vaultMint = pk();
  const base = { programId, market: mkt, vaultToken, closer, closerDestToken, closeAuthorityEpoch: 0n, hasLpVault: false };
  const tags = (ixs: { programId: PublicKey; data: Buffer }[]): (number | string)[] =>
    ixs.map((ix) => (ix.programId.equals(programId) ? ix.data[0] : ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) ? "ata" : "?"));
  const leg = (s: B.CreatorFeeClaimStateV22) => ({ assetIndex: s.assetIndex, route: s.route, owed: s.owed, authorityEpoch: s.authorityEpoch, payee, vaultMint });

  it("without payeeGraceOver: tag 90 pays the full pot to the payee's classic ATA (the program still pays it pre-re-book)", () => {
    const { d } = pastGraceMarket();
    const s = B.readCreatorFeeClaimStateV22(d, 0);
    const ixs = planCloseSlabAttempt({ ...base, creatorFees: [leg(s)], payeeGraceOver: s.payeeGraceOver });
    expect(tags(ixs)).toEqual(["ata", 90, 13]);
    const t90 = ixs[1];
    expect(t90.keys[2].pubkey.toBase58()).toBe(getAssociatedTokenAddressSync(vaultMint, payee, true, TOKEN_PROGRAM_ID).toBase58());
    expect(t90.keys[6].pubkey.toBase58()).toBe(P.deriveCreatorFeePayeeV22(programId, mkt, 0)[0].toBase58());
    expect(t90.data.readBigUInt64LE(1)).toBe(42n);
  });
  it("with the slot: no tag 90, CloseSlab re-books the pot", () => {
    const { d, now } = pastGraceMarket();
    const s = B.readCreatorFeeClaimStateV22(d, 0, now);
    expect(tags(planCloseSlabAttempt({ ...base, creatorFees: [leg(s)], payeeGraceOver: s.payeeGraceOver }))).toEqual([13]);
  });
  it("AdminSigned still throws and Refused plans nothing, with or without the slot", () => {
    const { d, now } = pastGraceMarket();
    for (const slot of [null, now]) {
      const a = B.readCreatorFeeClaimStateV22(d, 1, slot);
      expect(() => planCloseSlabAttempt({ ...base, creatorFees: [leg(a)], payeeGraceOver: a.payeeGraceOver })).toThrow(/live asset_admin/);
      const r = B.readCreatorFeeClaimStateV22(d, 2, slot);
      expect(tags(planCloseSlabAttempt({ ...base, creatorFees: [leg(r)], payeeGraceOver: r.payeeGraceOver }))).toEqual([13]);
    }
  });
});

describe("buildClaimCreatorFeeToPayeeIxsV22: createPayeeAta default vs an existing ATA", () => {
  const programId = pk(), market = pk(), caller = pk(), payee = pk(), vaultMint = pk(), vaultToken = pk();
  it("default create is the idempotent ATA ix (no-op on an existing account) under the classic token program", () => {
    const [create, t90] = B.buildClaimCreatorFeeToPayeeIxsV22({ programId, market, caller, assetIndex: 0, payee, vaultMint, vaultToken, amount: 1n, authorityEpoch: 0n });
    const classic = getAssociatedTokenAddressSync(vaultMint, payee, true, TOKEN_PROGRAM_ID);
    expect(create.programId.toBase58()).toBe(ASSOCIATED_TOKEN_PROGRAM_ID.toBase58());
    expect([...create.data]).toEqual([1]);
    expect(create.keys[1].pubkey.toBase58()).toBe(classic.toBase58());
    expect(create.keys[5].pubkey.toBase58()).toBe(TOKEN_PROGRAM_ID.toBase58());
    expect(t90.keys[2].pubkey.toBase58()).toBe(classic.toBase58());
    expect(t90.keys[5].pubkey.toBase58()).toBe(TOKEN_PROGRAM_ID.toBase58());
  });
  it("a Token-2022 ATA for the same payee and mint is a different address and is never targeted", () => {
    const ixs = B.buildClaimCreatorFeeToPayeeIxsV22({ programId, market, caller, assetIndex: 0, payee, vaultMint, vaultToken, amount: 1n, authorityEpoch: 0n });
    const t22 = getAssociatedTokenAddressSync(vaultMint, payee, true, TOKEN_2022_PROGRAM_ID).toBase58();
    expect(ixs.flatMap((ix) => ix.keys.map((k) => k.pubkey.toBase58()))).not.toContain(t22);
    expect(ixs.flatMap((ix) => ix.keys.map((k) => k.pubkey.toBase58()))).not.toContain(TOKEN_2022_PROGRAM_ID.toBase58());
  });
});
