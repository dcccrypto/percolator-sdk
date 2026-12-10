// Candidate patches for src/solana/market-lifecycle.ts (+ the claim builder and the aux-tail reader it composes with).
// Each is the SDK code with one change; bench.mts checks every output (ix bytes, keys, flags, throws) against the SDK.
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";

const S = process.env.SDK_DIR! + "/src";
const ML = await import(`${S}/solana/market-lifecycle.ts`);
const lay = await import(`${S}/abi/layout.ts`);
const slab = await import(`${S}/solana/slab.ts`);
const pda = await import(`${S}/solana/pda.ts`);
const spl = await import(`${S}/solana/spl-token-lite.ts`);
const acc = await import(`${S}/abi/accounts.ts`);
const ins = await import(`${S}/abi/instructions.ts`);
const cfpAbi = await import(`${S}/abi/creator-fee-payee-v22.ts`);
const stake = await import(`${S}/solana/stake.ts`);
const aux = await import(`${S}/solana/close-slab-aux-v22.ts`);
const wire = await import(`${S}/abi/v22-wire.ts`);

// ============================================================================ Patch 1: lean reduce-only leg read
// planReduceOnlyExit uses 5 fields of PortfolioV17 (portfolioId, matcherPositionEpoch, legs[].active/assetIndex/basisPosQ)
// but parsePortfolioV17 decodes the whole account: 7 PublicKeys, 16 legs x ~20 bigint fields, 32 source domains.
// Same guards in the same order (length -> layout/discriminator), same leg walk (break on a short tail), first match wins.
const PF_BODY_OFF = 116;
const MIN_PORTFOLIO_BYTES = PF_BODY_OFF + 64 + 16;
const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
function readI128(v: DataView, o: number): bigint {
  const u = (v.getBigUint64(o + 8, true) << 64n) | v.getBigUint64(o, true);
  return u >= 1n << 127n ? u - (1n << 128n) : u;
}
function readExitView(data: Uint8Array) {
  if (data.length < MIN_PORTFOLIO_BYTES) throw new Error(`parsePortfolioV17: data too short (${data.length} < ${MIN_PORTFOLIO_BYTES})`);
  const G = lay.resolvePortfolioLayout(data, { parser: "parsePortfolioV17" }).portfolio;
  const v = dv(data);
  const ctl = G.matcherConfigOff + 96;
  const idOff = G.matcherConfigOff + 104;
  const positionEpoch = data.length >= ctl + 8 ? slab.decodePortfolioMatcherControl(v.getBigUint64(ctl, true)).positionEpoch : 0n;
  const portfolioId = data.length >= idOff + 8 ? v.getBigUint64(idOff, true) : 0n;
  return { G, v, positionEpoch, portfolioId };
}
function plan(programId: PublicKey, owner: PublicKey, market: PublicKey, portfolio: PublicKey, portfolioId: bigint, positionEpoch: bigint, assetIndex: number, q: bigint) {
  const reduceQ = q < 0n ? -q : q;
  return { ix: ML.buildRebalanceReduceIx({ programId, owner, market, portfolio, portfolioId, positionEpoch, assetIndex, reduceQ }), reduceQ, side: (q > 0n ? "long" : "short") as "long" | "short" };
}
export function planReduceOnlyExitLean(programId: PublicKey, owner: PublicKey, market: PublicKey, portfolio: PublicKey, data: Uint8Array, assetIndex = 0) {
  const { G, v, positionEpoch, portfolioId } = readExitView(data);
  const o = G.leg;
  for (let i = 0; i < G.legCount; i++) {
    const b = G.legsOff + i * G.legStride;
    if (data.length < b + G.legStride) break;
    if (data[b + o.active] === 0 || v.getUint32(b + o.assetIndex, true) !== assetIndex) continue;
    const q = readI128(v, b + o.basisPosQ);
    if (q === 0n) continue;
    return plan(programId, owner, market, portfolio, portfolioId, positionEpoch, assetIndex, q);
  }
  return null;
}
/** One read, every asset with an active non-zero leg -> the plan planReduceOnlyExit(..., asset) returns (first leg per asset). */
export function planReduceOnlyExitsAll(programId: PublicKey, owner: PublicKey, market: PublicKey, portfolio: PublicKey, data: Uint8Array) {
  const { G, v, positionEpoch, portfolioId } = readExitView(data);
  const o = G.leg; const out = new Map<number, ReturnType<typeof plan>>();
  for (let i = 0; i < G.legCount; i++) {
    const b = G.legsOff + i * G.legStride;
    if (data.length < b + G.legStride) break;
    if (data[b + o.active] === 0) continue;
    const a = v.getUint32(b + o.assetIndex, true);
    if (out.has(a)) continue;
    const q = readI128(v, b + o.basisPosQ);
    if (q === 0n) continue;
    out.set(a, plan(programId, owner, market, portfolio, portfolioId, positionEpoch, a, q));
  }
  return out;
}

// ============================================================================ Patch 2: one vault-authority search per plan
// planCloseSlabAttempt derives ["vault", market] once, then buildClaimCreatorFeeToPayeeIxsV22 derives it AGAIN per payee
// leg, and planPayeeGraceCloseSequenceV22 runs planCloseSlabAttempt twice (2 searches). Patch: the claim builder takes an
// optional precomputed `vaultAuthority`; the grace sequence derives once and passes it to both attempts.
function claimIxs(a: { programId: PublicKey; market: PublicKey; caller: PublicKey; assetIndex: number; payee: PublicKey; vaultMint: PublicKey; vaultToken: PublicKey; amount: bigint; authorityEpoch: bigint; vaultAuthority: PublicKey }) {
  if (a.amount <= 0n) throw new Error("buildClaimCreatorFeeToPayeeIxsV22: amount must be > 0 (tag 90 refuses a zero claim)");
  const [payeeRecord] = cfpAbi.deriveCreatorFeePayeeV22(a.programId, a.market, a.assetIndex);
  const payeeToken = cfpAbi.creatorFeePayeeDestinationV22(a.payee, a.vaultMint);
  return [
    spl.createAssociatedTokenAccountIdempotentInstruction(a.caller, payeeToken, a.payee, a.vaultMint, spl.TOKEN_PROGRAM_ID),
    new TransactionInstruction({
      programId: a.programId,
      keys: acc.buildAccountMetas(cfpAbi.ACCOUNTS_WITHDRAW_CREATOR_FEE_TO_PAYEE_V22, {
        caller: a.caller, market: a.market, payeeToken, vaultToken: a.vaultToken, vaultAuthority: a.vaultAuthority, tokenProgram: spl.TOKEN_PROGRAM_ID, payeeRecord,
      }),
      data: Buffer.from(ins.encodeWithdrawCreatorFee({ amount: a.amount, assetIndex: a.assetIndex, authorityEpoch: a.authorityEpoch })),
    }),
  ];
}
type CArgs = Parameters<typeof ML.planCloseSlabAttempt>[0];
function attempt(a: CArgs, va?: PublicKey): TransactionInstruction[] {
  if (a.hasLpVault) throw new Error("planCloseSlabAttempt: this market has an Earn LP vault — CloseSlab can never retire it (LP-vault dead-share floor, by design). Its slab rent is unrecoverable; do not promise reclaim.");
  const tokenProgram = a.tokenProgram ?? spl.TOKEN_PROGRAM_ID;
  try { stake.assertClassicTokenProgram(tokenProgram); } catch (e) { throw new Error(`planCloseSlabAttempt: ${(e as Error).message}`); }
  if (a.feeBackingAtoms !== undefined && a.feeBackingAtoms < 0n) throw new Error(`planCloseSlabAttempt: feeBackingAtoms must be >= 0 (got ${a.feeBackingAtoms})`);
  let backing = a.feeBackingAtoms;
  const vaultAuthority = va ?? pda.deriveVaultAuthority(a.programId, a.market)[0];
  const ixs: TransactionInstruction[] = [];
  if (a.protocolFee && a.protocolFee.owed > 0n && backing !== 0n) {
    if (backing !== undefined) backing -= a.protocolFee.owed < backing ? a.protocolFee.owed : backing;
    ixs.push(new TransactionInstruction({ programId: a.programId,
      keys: acc.buildAccountMetas(acc.ACCOUNTS_WITHDRAW_PROTOCOL_FEE, { authority: a.protocolFee.authority, market: a.market, destToken: a.protocolFee.destToken, vaultToken: a.vaultToken, vaultAuthority, tokenProgram }),
      data: Buffer.from(ins.encodeWithdrawProtocolFee({ amount: 0n, authorityEpoch: a.protocolFee.authorityEpoch })) }));
  }
  if (a.insuranceRecredit && a.insuranceRecredit.amount > 0n) {
    const keys = acc.buildAccountMetas(acc.ACCOUNTS_WITHDRAW_INSURANCE, { authority: a.insuranceRecredit.authority, market: a.market, destToken: a.insuranceRecredit.destToken, vaultToken: a.vaultToken, vaultAuthority, tokenProgram });
    if (a.insuranceRecredit.ledger) keys.push({ pubkey: a.insuranceRecredit.ledger, isSigner: false, isWritable: true });
    ixs.push(new TransactionInstruction({ programId: a.programId, keys, data: Buffer.from(ins.encodeWithdrawInsurance({ amount: a.insuranceRecredit.amount })) }));
  }
  let adminOwed: any;
  for (const leg of a.creatorFees ?? []) {
    if (leg.owed <= 0n || leg.route === "Refused") continue;
    if (leg.route === "AdminSigned") { adminOwed ??= leg; continue; }
    if (backing === 0n) continue;
    if (a.payeeGraceOver) continue;
    if (!leg.payee || !leg.vaultMint) throw new Error(`planCloseSlabAttempt: asset ${leg.assetIndex} routes its creator fee to a payee; pass payee and vaultMint`);
    let amount = leg.amount ?? leg.owed;
    if (amount <= 0n || amount > leg.owed) throw new Error(`planCloseSlabAttempt: asset ${leg.assetIndex} creator-fee claim ${amount} must be in (0, ${leg.owed}]`);
    if (backing !== undefined) { amount = leg.owed < backing ? leg.owed : backing; backing -= amount; }
    ixs.push(...claimIxs({ programId: a.programId, market: a.market, caller: a.closer, assetIndex: leg.assetIndex, payee: leg.payee, vaultMint: leg.vaultMint, vaultToken: a.vaultToken, amount, authorityEpoch: leg.authorityEpoch, vaultAuthority }));
  }
  if (adminOwed && backing !== 0n) throw new Error(`planCloseSlabAttempt: asset ${adminOwed.assetIndex} owes ${adminOwed.owed} creator-fee atoms under a live asset_admin. Only that key can claim them (tag 90); CloseSlab refuses (71) until it does.`);
  const closeKeys = acc.buildAccountMetas(acc.ACCOUNTS_CLOSE_SLAB, { dest: a.closer, slab: a.market, vault: a.vaultToken, vaultAuthority, destAta: a.closerDestToken, tokenProgram });
  if (a.secondaryCollateral) closeKeys.push({ pubkey: a.secondaryCollateral.vault, isSigner: false, isWritable: true }, { pubkey: a.secondaryCollateral.destAta, isSigner: false, isWritable: true });
  if (a.residueEscheatDest && !a.residueMint) throw new Error("planCloseSlabAttempt: residueEscheatDest requires residueMint");
  if (a.residueMint) closeKeys.push({ pubkey: a.residueMint, isSigner: false, isWritable: true });
  if (a.residueEscheatDest) closeKeys.push({ pubkey: a.residueEscheatDest, isSigner: false, isWritable: true });
  for (const x of a.auxAccounts ?? []) closeKeys.push({ pubkey: x instanceof PublicKey ? x : x.pubkey, isSigner: false, isWritable: true });
  ixs.push(new TransactionInstruction({ programId: a.programId, keys: closeKeys, data: Buffer.from(ins.encodeCloseSlab(a.closeAuthorityEpoch)) }));
  return ixs;
}
export const planCloseSlabAttemptShared = (a: CArgs) => attempt(a);
export function planPayeeGraceCloseSequenceShared(a: CArgs): [TransactionInstruction[], TransactionInstruction[]] {
  if (!a.protocolFee) throw new Error("planPayeeGraceCloseSequenceV22: after the grace the payee pot is re-booked to the protocol leg; pass protocolFee so tag 84 can claim it");
  const rebooked = (a.creatorFees ?? []).filter((l) => l.route === "Payee").reduce((t, l) => t + (l.owed > 0n ? l.owed : 0n), 0n);
  if (rebooked === 0n) throw new Error("planPayeeGraceCloseSequenceV22: no unpaid payee pot to re-book; use planCloseSlabAttempt");
  // One ["vault", market] search for both attempts (deriving cannot throw, so throw order is unchanged).
  const va = pda.deriveVaultAuthority(a.programId, a.market)[0];
  const tx1 = attempt({ ...a, payeeGraceOver: true }, va);
  const owed1 = a.protocolFee.owed > 0n ? a.protocolFee.owed : 0n;
  const backing2 = a.feeBackingAtoms === undefined || a.feeBackingAtoms < 0n ? a.feeBackingAtoms : a.feeBackingAtoms - (owed1 < a.feeBackingAtoms ? owed1 : a.feeBackingAtoms);
  const tx2 = attempt({ ...a, feeBackingAtoms: backing2, payeeGraceOver: true, creatorFees: [], insuranceRecredit: undefined, protocolFee: { ...a.protocolFee, owed: rebooked } }, va);
  return [tx1, tx2];
}

// ============================================================================ Patch 3: aux tail without re-deriving
// fetchCloseSlabAuxTailV22 (payee branch) derives InsuranceUnits + LpVaultRegistry + slotCount payee PDAs via
// closeSlabAuxAccountsV22, throws the first 2 away (.slice(2)), then selectCloseSlabAuxTailV22 derives InsuranceUnits /
// registry again if open and every FOUND payee PDA again. Patch: derive the payee keys once and reuse them.
export async function fetchCloseSlabAuxTailShared(connection: any, programId: PublicKey, market: PublicKey, opts: { marketData?: Uint8Array; commitment?: any } = {}) {
  let marketData = opts.marketData;
  if (!marketData) {
    const info = await connection.getAccountInfo(market, opts.commitment);
    if (!info) throw new Error(`fetchCloseSlabAuxTailV22: market ${market.toBase58()} not found`);
    marketData = new Uint8Array(info.data);
  }
  const marker = aux.readAuxRentMarkerV22(marketData);
  const metas: AccountMeta[] = [];
  const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
  if (marker.insUnitsOpen) metas.push(w(wire.deriveInsuranceUnitsV22(programId, market)[0]));
  if (marker.lpVaultRegistryOpen) metas.push(w(pda.deriveLpVaultRegistry(programId, market)[0]));
  let found = 0;
  if (marker.creatorFeePayeeOpen > 0) {
    const g = lay.resolveMarketGeometry(marketData, { parser: "closeSlabAuxAccountsV22", strictLength: false });
    const n = Math.min(g.slotCount, 0xffff);
    const keys: PublicKey[] = [];
    for (let i = 0; i < n; i++) keys.push(cfpAbi.deriveCreatorFeePayeeV22(programId, market, i)[0]);
    for (let i = 0; i < keys.length; i += 100) {
      const got = await connection.getMultipleAccountsInfo(keys.slice(i, i + 100), opts.commitment);
      for (let j = 0; j < got.length; j++) {
        const x = got[j];
        if (!x || x.lamports <= 0 || !x.owner.equals(programId)) continue;
        metas.push(w(keys[i + j])); found++;
      }
    }
  }
  return { metas, marker, missingCreatorFeePayees: Math.max(0, marker.creatorFeePayeeOpen - found) };
}
