/**
 * Client for Companions.BufferTranche (buffer_tranche.so): instruction builders, account parsers and a
 * BigInt mirror of the proven ledger model (`settle`, `seniorRedeem`, ...). Account orders and layouts mirror
 * Companions/BufferTranche.lean (CfgOff, RecOff, handler docstrings). The tranche sits ABOVE the InsuranceModule's
 * buffer pool of the market as one depositor in it.
 * v4 (lane lean-buffertranche-design): the creator junior is a bond (`juniorWithdraw`, op 7). Staker tickets as v2/v3 without any sweep
 * (fixed account lists). The v3 sweep / net view / junior tickets are gone.
 * v5 (lane lean-buffertranche-fix5, council lean-buffertranche-r4): no strict mode (Init refuses exitMode != 0); `juniorNotice` (op 8)
 * and `minJunior` (1085) added. Every function here is version-aware (cfg.version 4 or 5), so the same client drives the
 * r4-reviewed v4 ELF and v5. `trancheDisclosure` prints the terms a staker / creator must see before depositing.
 * v6 (lane lean-buffertranche-fix6, council lean-buffertranche-r5): the junior release rule changed; `minJunior` is mandatory (the program
 * refuses the 17 B form). THE RULES (junior release, exit liveness) are written in ONE place, docs/btranche-design.md section 7.1
 * (JUNIOR-RELEASE) and section 8.1 (EXIT-LIVENESS); this file does not restate them. THE STAKER PATH is `quoteStakerDeposit` ->
 * `stakerDeposit`: the quote verifies the tranche, reads it, renders the disclosure with the live numbers, and the deposit it builds
 * carries `minJunior = the junior the quote showed`, so a deposit lands against at least the junior the staker was shown (else 1085).
 * v7 (decision PROD-028, council lean-buffertranche-r12 veto A5): the program refuses a senior deposit (1090) whose minted shares are worth
 * more than 1 bp less than the credit (not on a re-seed, the first deposit or a deposit when the senior value is 0 and no real staker holds shares:
 * that re-seeds at price 1; with real stakers' shares left and the senior value 0 it refuses 1075); the staker path also prints the share price
 * and the minted value and sets `minShares` from the live quote.
 * v8 (lane rw/addons-c): the rewritten Core and InsuranceModule. This client is for v8 tranches: new account sizes, the InsuranceModule's
 * new pool address and withdraw, launcher records of oracle class 1 (FeedRelay), the classic SPL Token program. A payout that rounds to 0 is
 * refused by the program (1077) and leaves the shares.
 */
import { PublicKey, TransactionInstruction, AccountMeta, Connection } from "@solana/web3.js";
import { MAGIC, MODULE_INS_RECEIPT_SIZE, parseInsPool, parseModuleInsReceipt, deriveInsPool, parseMarket, parseDex } from "../core2/index.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const BT_CFG_SIZE = 480;   // v2 (council lean-buffertranche-r1): + exitWindow, jclaim, jReqSlot
export const BT_REC_SIZE = 104;   // v2: + capVal
export const BT_PINS_SIZE = 104;
export const BT_PINS_TAG = Buffer.from("btpn");
/** Toly's IM locks this many dead shares at a pool's first deposit */
export const IM_DEAD_SHARES = 1_000n;
/** v2 Init floors (BufferTranche.lean MIN_JUNIOR_BPS / MIN_EXIT_DELAY, model `paramsOk`) */
export const BT_MIN_JUNIOR_BPS = 1_000n, BT_MIN_EXIT_DELAY = 20n;
export const BT_DEAD_SHARES = 1_000n;
export const BT_TAG = Buffer.from("btrn");
export const BERR = {
  progMismatch: 1060, pinMismatch: 1061, badPda: 1062, badStaging: 1063, badImReceipt: 1064, badPool: 1065, badRecord: 1066,
  notJuniorOwner: 1067, badParams: 1068, ratioBreached: 1069, notOwner: 1070, timerActive: 1071, exitPending: 1072,
  nothingPending: 1073, belowMin: 1074, wipedOut: 1075, insufficient: 1076, dustExit: 1077, birthMismatch: 1078, minSharesNotMet: 1079,
  ticketExpired: 1080, deficitOpen: 1081, notUpgradeAuth: 1082, badPins: 1083,
  // 1084-1087 (v3 sweep / pending loss / stale oracle / bad portfolio) were retired in v4; v5 reuses 1084 and 1085 (below).
  // v4 (lane lean-buffertranche-design); 1089 = v4 strict mode (retired in v5)
  juniorLocked: 1088, seniorLocked: 1089,
  // v5 (council lean-buffertranche-r4)
  noticeRequired: 1084, juniorBelowMin: 1085,
  // v6 (lane lean-buffertranche-fix6)
  releaseWindow: 1086,
  // v7 (council lean-buffertranche-r12 veto A5, decision PROD-028)
  priceGuard: 1090,
} as const;
export const BIX = { Init: 0, DepositSenior: 1, DepositJunior: 2, Sync: 3, RequestExit: 4, CompleteExit: 5, CancelExit: 6, JuniorWithdraw: 7, JuniorNotice: 8, CloseReceipt: 10, InitPins: 11 } as const;
export const BT_VERSION = 8;
/** exitMode: 0 live (the only mode v5 accepts). 1 = the v4 strict mode, refused by v5 Init (1068): on v4 an open position owned by someone else could keep
 *  staker exits refused for as long as it stayed open (council r4 veto). */
export const EXIT_MODE = { live: 0n, strict: 1n } as const;
const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM = new PublicKey("11111111111111111111111111111111");

export function deriveTranchePda(prog: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([BT_TAG, cfg.toBuffer()], prog);
}

/** v3: canonical pins PDA = seeds ["btpn"] with the canonical bump (the program checks exactly this address, council r2 #5) */
export function derivePinsPda(prog: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([BT_PINS_TAG], prog);
}
export const programDataOf = (prog: PublicKey) => PublicKey.findProgramAddressSync([prog.toBuffer()], BPF_UPGRADEABLE)[0];

/** Op 11 InitPins: signed by the tranche program's upgrade authority, once per cluster. */
export function initPins(prog: PublicKey, a: { authority: PublicKey; percProg: PublicKey; imProg: PublicKey; launcherProg: PublicKey; pins?: PublicKey; bump?: number; programData?: PublicKey }) {
  const [pda, bump] = derivePinsPda(prog);
  return new TransactionInstruction({ programId: prog, data: Buffer.from([BIX.InitPins, a.bump ?? bump]), keys: [
    w(a.pins ?? pda), w(a.authority, true), r(prog), r(a.programData ?? programDataOf(prog)), r(a.percProg), r(a.imProg), r(a.launcherProg), r(SYSTEM)] });
}

export interface TrParams { seniorGainBps: bigint; juniorMinBps: bigint; exitDelay: bigint; exitMode: bigint; minDeposit: bigint; exitWindow: bigint }

/** the accounts every IM-touching op shares */
export interface TrEnv {
  prog: PublicKey; cfg: PublicKey; staging: PublicKey; imReceipt: PublicKey; pool: PublicKey; dex: PublicKey; market: PublicKey;
  mint: PublicKey; dexVault: PublicKey; tokenProgram: PublicKey; imProg: PublicKey; percProg: PublicKey;
}
/** `dexW`: the InsuranceModule wants a writable dex for a deposit; a withdrawal reads it */
const trailer = (e: TrEnv, pda: PublicKey, imRecSigner: boolean, dexW: boolean) => [
  w(e.staging), r(pda), w(e.imReceipt, imRecSigner), w(e.pool), dexW ? w(e.dex) : r(e.dex), w(e.market), r(e.mint), w(e.dexVault), r(e.tokenProgram), r(e.imProg), r(e.percProg),
];

export function initTranche(a: {
  prog: PublicKey; cfg: PublicKey; percProg: PublicKey; imProg: PublicKey; pool: PublicKey; market: PublicKey; dex: PublicKey; mint: PublicKey;
  launcherProg: PublicKey; record: PublicKey; juniorOwner: PublicKey; staging: PublicKey; imReceipt: PublicKey; tokenProgram: PublicKey; params: TrParams; pins?: PublicKey;
  /** v6 r8 (council lean-launcher-r8 #3): the record's launcher cfg, its pinned oracle cfg and live leg account(s) (`trancheVerifyAccounts`),
   *  read by the launcher's `verifiedNow` (live Core state AND the mark within 2% of the oracle's live price). */
  verify: { launcherCfg: PublicKey; oracleCfg: PublicKey; legs: PublicKey[] };
}) {
  if (a.verify.legs.length !== 1) throw new Error("initTranche: a FeedRelay record has one source account");
  const [pda, bump] = deriveTranchePda(a.prog, a.cfg);
  const d = Buffer.alloc(56);
  d.writeUInt8(BIX.Init, 0); d.writeUInt8(bump, 1);
  [a.params.seniorGainBps, a.params.juniorMinBps, a.params.exitDelay, a.params.exitMode, a.params.minDeposit, a.params.exitWindow].forEach((v, i) => d.writeBigUInt64LE(v, 8 + 8 * i));
  return new TransactionInstruction({ programId: a.prog, data: d, keys: [
    w(a.cfg, true), r(a.percProg), r(a.imProg), r(a.pool), r(a.market), r(a.dex), r(a.mint), r(a.launcherProg), r(a.record), r(a.juniorOwner, true),
    w(a.staging), w(a.imReceipt, true), r(pda), r(a.tokenProgram), r(a.pins ?? derivePinsPda(a.prog)[0]),
    r(a.verify.launcherCfg), r(a.verify.oracleCfg), r(a.verify.legs[0])] });
}
const TR_VERIFY_PLACEHOLDERS = [new PublicKey("11111111111111111111111111111111"), new PublicKey("SysvarRent111111111111111111111111111111111"), new PublicKey("SysvarC1ock11111111111111111111111111111111")];
/** InitTranche's `verify` accounts for launcher `record` (oracle class 1): its launcher cfg (record @8), its relay cfg (record @176) and the
 *  relay's source account (relay cfg @72). Placeholders when the record or the relay cfg is not readable, or the record is of another class
 *  (InitTranche then refuses). */
export async function trancheVerifyAccounts(conn: Connection, record: PublicKey): Promise<{ launcherCfg: PublicKey; oracleCfg: PublicKey; legs: PublicKey[] }> {
  const [p0, p1, p2] = TR_VERIFY_PLACEHOLDERS;
  const rec = await conn.getAccountInfo(record, "confirmed");
  if (!rec || rec.data.length !== LREC.size) return { launcherCfg: p0, oracleCfg: p1, legs: [p2] };
  const lr = parseLauncherRecord(Buffer.from(rec.data));
  const o = lr.oracleClass === 1 ? await conn.getAccountInfo(lr.oracleCfg, "confirmed") : null;
  return { launcherCfg: lr.cfg, oracleCfg: lr.oracleCfg, legs: [o && o.data.length === RELAY_CFG_SIZE ? new PublicKey(o.data.subarray(72, 104)) : p2] };
}
/** The fields of the launcher's MarketRecord and config that a tranche reads (Companions/BufferTrancheLink.lean `LrecOff`, `LcfgOff`). */
const LREC = { size: 272, magic: 0x524d4c50 } as const, LCFG = { size: 544, magic: 0x46434c50, version: 11 } as const, RELAY_CFG_SIZE = 352;
export function parseLauncherRecord(b: Buffer) {
  if (b.length !== LREC.size || b.readUInt32LE(0) !== LREC.magic) throw new Error("not a launcher MarketRecord");
  return { verified: b[5], oracleClass: b[6], oracleBump: b[7], cfg: pk(b, 8), market: pk(b, 40), creator: pk(b, 72), marketId: u64(b, 104), oracleCfg: pk(b, 176) };
}

/** Raw DepositSenior builder. `receipt`: fresh 104 B program-owned account (signs) or the owner's own; `imReceiptSigner`: true only
 *  for the tranche's very first IM deposit. `minJunior` (v6: mandatory, fail closed): the least junior (`juniorKept`) the
 *  depositor accepts, refused 1085 below it. `minShares` (mandatory too, fail closed): the least shares the deposit may mint, refused
 *  1079 below it. Stakers use `stakerDeposit(quote)`, which sets `minJunior` to the junior the quote showed and `minShares` from the
 *  live quote; an explicit 0n sets no minimum (test setups). Always the 25 B form (v4/v5 ELFs ignore or honour the extra word). */
export function depositSenior(e: TrEnv, a: { receipt: PublicKey; freshReceipt: boolean; owner: PublicKey; sourceToken: PublicKey; amount: bigint; minShares: bigint; imReceiptSigner?: boolean; minJunior: bigint }) {
  if (typeof a.minJunior !== "bigint") throw new Error("depositSenior: minJunior is required (use quoteStakerDeposit -> stakerDeposit)");
  if (typeof a.minShares !== "bigint") throw new Error("depositSenior: minShares is required (use quoteStakerDeposit -> stakerDeposit)");
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  const d = Buffer.alloc(25); d.writeUInt8(BIX.DepositSenior, 0); d.writeBigUInt64LE(a.amount, 1); d.writeBigUInt64LE(a.minShares, 9);
  d.writeBigUInt64LE(a.minJunior, 17);
  return new TransactionInstruction({ programId: e.prog, data: d, keys: [w(e.cfg), w(a.receipt, a.freshReceipt), r(a.owner, true), w(a.sourceToken), ...trailer(e, pda, a.imReceiptSigner === true, true)] });
}
export function depositJunior(e: TrEnv, a: { owner: PublicKey; sourceToken: PublicKey; amount: bigint; imReceiptSigner?: boolean }) {
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  const d = Buffer.alloc(9); d.writeUInt8(BIX.DepositJunior, 0); d.writeBigUInt64LE(a.amount, 1);
  return new TransactionInstruction({ programId: e.prog, data: d, keys: [w(e.cfg), r(a.owner, true), w(a.sourceToken), ...trailer(e, pda, a.imReceiptSigner === true, true)] });
}
export const sync = (e: TrEnv) => new TransactionInstruction({ programId: e.prog, data: Buffer.from([BIX.Sync]),
  keys: [w(e.cfg), r(e.imReceipt), r(e.pool), r(e.market)] });
/** v2: the request settles the ledger and snapshots the ticket's value, so it takes the IM receipt, pool and market. */
export function requestExit(e: TrEnv, a: { receipt: PublicKey; owner: PublicKey; shares: bigint }) {
  const d = Buffer.alloc(9); d.writeUInt8(BIX.RequestExit, 0); d.writeBigUInt64LE(a.shares, 1);
  return new TransactionInstruction({ programId: e.prog, data: d, keys: [w(e.cfg), w(a.receipt), r(a.owner, true), r(e.imReceipt), r(e.pool), r(e.market)] });
}
export const cancelExit = (prog: PublicKey, cfg: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) =>
  new TransactionInstruction({ programId: prog, data: Buffer.from([BIX.CancelExit]), keys: [r(cfg), w(a.receipt), r(a.owner, true)] });
export interface CompleteExitArgs { receipt: PublicKey; owner: PublicKey; destToken: PublicKey }
/** v5: CompleteExit reads no market gate (v4 strict cfgs refused it with 1089 while the market was OPEN). What can still refuse a completion: docs/btranche-design.md section 8.1 (EXIT-LIVENESS). */
/** Op 5 CompleteExit, unguarded: this builder does not look at the payout. A completion with a ledger amount of 0 lands, burns the ticket's shares and pays 0.
 *  For tests of the program. Apps use `completeExit`. */
export function completeExitUnsafe(e: TrEnv, a: CompleteExitArgs) {
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  return new TransactionInstruction({ programId: e.prog, data: Buffer.from([BIX.CompleteExit]), keys: [w(e.cfg), w(a.receipt), r(a.owner, true), w(a.destToken), ...trailer(e, pda, false, false)] });
}
export interface JuniorWithdrawArgs { owner: PublicKey; destToken: PublicKey; amount: bigint }
/** Op 7 JuniorWithdraw: the creator takes `amount <= jv` out. Which markets and amounts it accepts, and the error codes:
 *  docs/btranche-design.md section 7.1 (JUNIOR-RELEASE).
  *  Errors from this handler: 1084 noticeRequired, 1088 juniorLocked, 1069 ratioBreached; the payout is made by the exit path, so the refusals and
 *  issuer powers of docs/btranche-design.md section 8.1 (EXIT-LIVENESS) also apply. */
/** Op 7, unguarded: this builder does not look at the payout. For tests of the program. Apps use `juniorWithdraw`. */
export function juniorWithdrawUnsafe(e: TrEnv, a: JuniorWithdrawArgs) {
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  const d = Buffer.alloc(9); d.writeUInt8(BIX.JuniorWithdraw, 0); d.writeBigUInt64LE(a.amount, 1);
  return new TransactionInstruction({ programId: e.prog, data: d, keys: [w(e.cfg), r(a.owner, true), w(a.destToken), ...trailer(e, pda, false, false)] });
}
/** Op 8 JuniorNotice: announce a junior release of `amount` (0 = withdraw the notice). When it becomes usable, when it expires and
 *  the deposit side: docs/btranche-design.md section 7.1 and 7.2 (JUNIOR-RELEASE).
 *  Accounts: cfg (W), owner (S). */
export function juniorNotice(prog: PublicKey, cfg: PublicKey, a: { owner: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(9); d.writeUInt8(BIX.JuniorNotice, 0); d.writeBigUInt64LE(a.amount, 1);
  return new TransactionInstruction({ programId: prog, data: d, keys: [w(cfg), r(a.owner, true)] });
}
export const closeReceipt = (prog: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) =>
  new TransactionInstruction({ programId: prog, data: Buffer.from([BIX.CloseReceipt]), keys: [w(a.receipt), w(a.owner, true)] });

const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
export function parseTrCfg(b: Buffer) {
  if (b.length !== BT_CFG_SIZE || b.readUInt32LE(0) !== 0x46435442) throw new Error("not a TrancheCfg");
  return { bump: b[4], version: b[5], percProg: pk(b, 8), imProg: pk(b, 40), pool: pk(b, 72), market: pk(b, 104), dex: pk(b, 136), mint: pk(b, 168),
    juniorOwner: pk(b, 200), launcherProg: pk(b, 232), record: pk(b, 264), staging: pk(b, 296), imReceipt: pk(b, 328),
    seniorGainBps: u64(b, 360), juniorMinBps: u64(b, 368), exitDelay: u64(b, 376), exitMode: u64(b, 384), minDeposit: u64(b, 392),
    sv: u64(b, 400), claim: u64(b, 408), jv: u64(b, 416), seniorShares: u64(b, 424), jPending: u64(b, 432), jUnlock: u64(b, 440), lastSync: u64(b, 448),
    exitWindow: u64(b, 456), jclaim: u64(b, 464), jReqSlot: u64(b, 472) };
}
export function parsePins(b: Buffer) {
  if (b.length !== BT_PINS_SIZE || b.readUInt32LE(0) !== 0x4e495042) throw new Error("not a tranche Pins account");
  return { bump: b[4], percProg: pk(b, 8), imProg: pk(b, 40), launcherProg: pk(b, 72) };
}
export type TrCfg = ReturnType<typeof parseTrCfg>;
export function parseTrReceipt(b: Buffer) {
  if (b.length !== BT_REC_SIZE || b.readUInt32LE(0) !== 0x52525442) throw new Error("not a TrancheReceipt");
  return { cfg: pk(b, 8), owner: pk(b, 40), shares: u64(b, 72), pending: u64(b, 80), unlock: u64(b, 88), capVal: u64(b, 96) };
}

// ------------------------------------------------------------------ BigInt mirror of the proven model (Companions/BufferTranche.lean)
export interface Led { sv: bigint; claim: bigint; jv: bigint; jclaim: bigint }
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const sub0 = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
/** the runtime's `hasSenior`: REAL senior shares exist (more than the dead shares; council r1 #7) */
export const hasRealSenior = (seniorShares: bigint) => seniorShares > BT_DEAD_SHARES;
/** `settle` v2 (theorems settle_conserves, settle_junior_first, settle_loss_within_junior, settle_round_trip_restores_junior, ...):
 *  gain order = senior deficit, junior deficit, then the gBps split. */
export function settle(hasSenior: boolean, gBps: bigint, L: Led, V: bigint): Led {
  if (V < L.sv + L.jv) {
    const loss = L.sv + L.jv - V, dj = min(L.jv, loss);
    return { sv: L.sv - (loss - dj), claim: L.claim, jv: L.jv - dj, jclaim: L.jclaim };
  }
  const gain = V - (L.sv + L.jv);
  if (!hasSenior) { const r2 = min(gain, sub0(L.jclaim, L.jv)); return { sv: L.sv, claim: L.claim, jv: L.jv + gain, jclaim: L.jclaim + (gain - r2) }; }
  const r1 = min(gain, sub0(L.claim, L.sv)), r2 = min(gain - r1, sub0(L.jclaim, L.jv)), rem = gain - r1 - r2, sg = (rem * gBps) / 10_000n;
  return { sv: L.sv + r1 + sg, claim: L.claim + sg, jv: L.jv + r2 + (rem - sg), jclaim: L.jclaim + (rem - sg) };
}
export const seniorMint = (SS: bigint, sv: bigint, credit: bigint) => (credit * SS) / sv;
/** v7 deposit price guard, exact mirror of the model `mintGuardOk` (theorems mint_guard_split_iff, mint_guard_loss_bound, mint_guard_value_loss) */
export const mintGuardOk = (credit: bigint, SS: bigint, sv: bigint, m: bigint) => credit * SS * 9999n <= m * sv * 10000n;
/** default slippage of the staker path: minShares = quoted shares less this many bps */
export const MINT_SLIPPAGE_BPS = 50n;
/** The senior books a deposit is priced against: the ledger after the program's own settle to the live NAV `V` (null: the cfg's books as stored). */
export interface MintBooks { L: Led; seniorShares: bigint; decimals: number | null;
  /** the junior that stays (`juniorKept` of the settled books) and `juniorMinBps`, for the cushion rule (1069); absent: not checked */
  cushion?: { kept: bigint; minBps: bigint };
  /** the InsuranceModule pool of the deposit; absent: the credit is taken as the amount */
  pool?: PoolState }
/** the tranche's InsuranceModule shares, the pool's shares, and the market's buffer (0 when the market is not the pool's live Core market) */
export interface PoolState { imShares: bigint; totalShares: bigint; buffer: bigint }
export type MintRefusal = null | "zero-shares" | "wiped-out" | "deficit-open" | "price-guard" | "below-dead-shares" | "junior-cushion" | "pool-rounding";
/** The credit the program measures for a deposit of `amount` (`depositIm`): the InsuranceModule mints floor(amount * totalShares / buffer) shares (its
 *  first deposit: amount - 1000, and the pool then counts buffer + amount shares), and the credit is the live value of the tranche's receipt after it less
 *  the live value before it. What the rounding takes off stays in the buffer and is shared by the pool's shares: the tranche's part of it is in the credit, the
 *  part of the dead shares and of direct depositors is not. 0: the InsuranceModule or the program refuses. */
export function creditOf(p: PoolState, amount: bigint): bigint {
  const first = p.totalShares === 0n;
  if (!first && p.buffer === 0n) return 0n;
  const m = first ? sub0(amount, IM_DEAD_SHARES) : (amount * p.totalShares) / p.buffer;
  if (m === 0n) return 0n;
  return liveNavOf(p.imShares + m, p.buffer + amount, first ? p.buffer + amount : p.totalShares + m) - liveNavOf(p.imShares, p.buffer, p.totalShares);
}
/** What the program would mint for a deposit of `amount` on these books: the credit is `creditOf` (with no `pool` in the books: the amount), and what a
 *  deposit would ask for: `minShares` = the shares `amount` would mint with no InsuranceModule rounding, less `slippageBps`. When that rounding alone
 *  takes more than the slippage, the quote refuses (`pool-rounding`): the deposit would carry a `minShares` above what it mints (1079).
 *  Mirrors `handleDepositSenior`: a re-seed (the senior value is 0 and at most the 1000
 *  dead shares exist: the first deposit, or after the last real staker of a wiped-out class has left) mints `credit - 1000` at price 1; senior value 0 with
 *  real stakers' shares left is refused (`wiped-out`, 1075); later deposits mint `seniorMint` and must pass `mintGuardOk`. Then (on each branch, re-seed
 *  included) the cushion: the senior value after the deposit must be at most floor(kept * 10000 / juniorMinBps) (`junior-cushion`, 1069). */
export function mintQuote(b: MintBooks, amount: bigint, slippageBps: bigint = MINT_SLIPPAGE_BPS) {
  const { L, seniorShares: ss } = b, credit = b.pool ? creditOf(b.pool, amount) : amount;
  const reseed = ss <= BT_DEAD_SHARES && L.sv === 0n;
  let shares = 0n, refusal: MintRefusal = null;
  if (reseed) { if (credit > BT_DEAD_SHARES) shares = credit - BT_DEAD_SHARES; else refusal = "below-dead-shares"; }
  else if (L.sv === 0n) refusal = "wiped-out";
  else if (ss > BT_DEAD_SHARES && L.claim > L.sv) refusal = "deficit-open";
  else {
    shares = seniorMint(ss, L.sv, credit);
    if (shares === 0n) refusal = "zero-shares"; else if (!mintGuardOk(credit, ss, L.sv, shares)) refusal = "price-guard";
  }
  const value = reseed ? shares : ss === 0n ? 0n : (shares * L.sv) / ss;
  const full = shares === 0n ? 0n : reseed ? amount - BT_DEAD_SHARES : seniorMint(ss, L.sv, amount);   // the shares with no InsuranceModule rounding
  const floorShares = (full * (10_000n - slippageBps)) / 10_000n;
  const minShares = shares > 0n && floorShares === 0n ? 1n : floorShares;   // 0 when the quote mints no shares (stakerDeposit refuses those unless the caller passes minShares)
  if (refusal === null && shares < minShares) refusal = "pool-rounding";
  if (refusal === null && b.cushion && b.cushion.minBps > 0n && L.sv + credit > (b.cushion.kept * 10_000n) / b.cushion.minBps) refusal = "junior-cushion";
  return { reseed, shares, value, credit, lossAtoms: amount > value ? amount - value : 0n, minShares, slippageBps, refusal,
    priceE6: ss === 0n || L.sv === 0n ? null : (L.sv * 1_000_000n) / ss, books: b };
}
export const seniorRedeem = (x: bigint, SS: bigint, sv: bigint) => (x * sv) / SS;
export const claimOut = (x: bigint, SS: bigint, claim: bigint) => (x * claim) / SS;
/** `seniorExit` (theorem senior_exit_capped): pays min(live, claim share at request); returns [out, sv', claim'] */
export function seniorExit(x: bigint, SS: bigint, sv: bigint, claim: bigint, cap: bigint): [bigint, bigint, bigint] {
  const out = min((x * sv) / SS, cap), sv2 = sv - out;
  return [out, sv2, max(claim - (x * claim) / SS, sv2)];
}
/** junior withdrawal (op 7, after the gate and `amount <= jv`): pays `amount`; jclaim cut pro rata, kept at or above jv'.
 *  v5 (`version >= 5`) rounds the cut UP (council r4 LOW: the junior deficit does not grow relative to jv); v4 rounded it down. */
export function juniorExit(amount: bigint, jv: bigint, jclaim: bigint, version = 4): [bigint, bigint, bigint] {
  const out = min(amount, jv), jv2 = jv - out;
  const jc = jv === 0n ? 0n : version >= 5 ? (out * jclaim + jv - 1n) / jv : (out * jclaim) / jv;
  return [out, jv2, max(sub0(jclaim, jc), jv2)];
}
/** v5: the junior that stays after the announced release, `jv - min(jPending, jv)` (what new deposits are checked against) */
export const juniorKept = (jv: bigint, jPending: bigint) => sub0(jv, jPending);
/** slot a notice posted at `now` becomes usable (model `noticeUnlock`): v6 `now + 2D + 2W`, v5 `now + D + W` */
export const noticeUnlockOf = (version: number, now: bigint, D: bigint, W: bigint) => (version >= 6 ? now + 2n * D + 2n * W : now + D + W);
/** v6: an announced release is usable at `now` (then no senior deposit lands, 1086; model `depositAllowed`) */
export const releaseUsableAt = (c: { jPending: bigint; jUnlock: bigint; exitDelay: bigint; exitWindow: bigint }, now: bigint) =>
  c.jPending > 0n && c.jUnlock > 0n && now >= c.jUnlock && now <= c.jUnlock + c.exitDelay + c.exitWindow;
/** last slot a matured notice can be used (model `noticeUsable`): v6 `jUnlock + D + W`; v5 never expired */
export const noticeExpiryOf = (version: number, jUnlock: bigint, D: bigint, W: bigint) => (version >= 6 ? jUnlock + D + W : 2n ** 64n - 1n);
/** v4 market gate mirror (BufferTranche.lean `gateCode`, theorems gate_open_iff / gate_nonzero_no_open_position / gate_final_only) */
export const GATE = { open: 0, flat: 1, final: 2 } as const;
export const STATUS_RESOLVED = 2;
export function gateOf(live: boolean, m: { status: number; oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint; activeLegs: bigint }) {
  if (!live || m.status === STATUS_RESOLVED) return GATE.final;
  return m.oiLong === 0n && m.oiShort === 0n && m.rawBasisLong === 0n && m.rawBasisShort === 0n && m.activeLegs === 0n ? GATE.flat : GATE.open;
}
/** largest junior amount op 7 accepts now: a BigInt mirror of the release rule (docs/btranche-design.md section 7.1, JUNIOR-RELEASE);
 *  `version >= 5` also takes the notice fields (`jPending`, `jUnlock`). */
export function juniorWithdrawable(gate: number, jv: bigint, sv: bigint, seniorShares: bigint, minBps: bigint,
    v5?: { version: number; jPending: bigint; jUnlock: bigint; now: bigint; exitDelay?: bigint; exitWindow?: bigint }) {
  if (v5 !== undefined && v5.version >= 6) {
    if (gate === GATE.final) return jv;
    const exp = noticeExpiryOf(6, v5.jUnlock, v5.exitDelay ?? 0n, v5.exitWindow ?? 0n);
    const noticed = v5.jPending > 0n && v5.jUnlock > 0n && v5.now >= v5.jUnlock && v5.now <= exp ? min(v5.jPending, jv) : 0n;
    if (!hasRealSenior(seniorShares)) return noticed;
    if (gate === GATE.open) return 0n;
    const keep6 = (minBps * sv + 9_999n) / 10_000n;
    return min(noticed, jv > keep6 ? jv - keep6 : 0n);
  }
  const isV5 = v5 !== undefined && v5.version >= 5;
  if (isV5 && !hasRealSenior(seniorShares)) return jv;
  if (gate === GATE.open) return 0n;
  if (gate === GATE.final || !hasRealSenior(seniorShares)) return jv;
  const keep = (minBps * sv + 9_999n) / 10_000n;
  const cushionCap = jv > keep ? jv - keep : 0n;
  if (!isV5) return cushionCap;
  return v5!.jPending > 0n && v5!.now >= v5!.jUnlock ? min(cushionCap, v5!.jPending) : 0n;
}
/** the live NAV the program reads: floor(receiptShares * Market.buffer / pool.totalShares) */
export const liveNavOf = (recShares: bigint, buffer: bigint, totSh: bigint) => (totSh === 0n || recShares === 0n ? 0n : (recShares * buffer) / totSh);

/** What `exitIm` pays for a ledger debit: IM shares burned = floor(debit * totalShares / buffer), then the InsuranceModule pays
 *  floor(ims * buffer / totalShares). A debit of 0 lands and pays 0; a debit above 0 that pays 0 is refused (1077). */
export function imPayout(debit: bigint, totalShares: bigint, buffer: bigint): { ims: bigint; paid: bigint } {
  if (debit === 0n || buffer === 0n || totalShares === 0n) return { ims: 0n, paid: 0n };
  const ims = (debit * totalShares) / buffer;
  return { ims, paid: (ims * buffer) / totalShares };
}
/** The chain state a payout is worked out from. `buffer` is 0 when the market is not the pool's live Core market (`liveNav`). */
export interface PayoutState { led: Led; hasSenior: boolean; seniorShares: bigint; gBps: bigint; imShares: bigint; totalShares: bigint; buffer: bigint }
export interface Payout { debit: bigint; ims: bigint; paid: bigint }
/** CompleteExit on this state (`handleCompleteExit`): settle to the live NAV, debit = the smaller of the live value and the cap, then `imPayout` */
export function exitPayout(s: PayoutState, t: { pending: bigint; capVal: bigint }): Payout {
  const L = settle(s.hasSenior, s.gBps, s.led, liveNavOf(s.imShares, s.buffer, s.totalShares));
  const debit = s.seniorShares === 0n ? 0n : seniorExit(t.pending, s.seniorShares, L.sv, L.claim, t.capVal)[0];
  return { debit, ...imPayout(debit, s.totalShares, s.buffer) };
}
/** JuniorWithdraw on this state (`handleJuniorWithdraw`): the debit is the amount asked for (the program refuses more than the settled junior, 1076) */
export const juniorPayout = (s: PayoutState, amount: bigint): Payout => ({ debit: amount, ...imPayout(amount, s.totalShares, s.buffer) });
/** `completeExit` on a state already read. Throws when the payout on that state is 0. */
export function completeExitOn(s: PayoutState, t: { pending: bigint; capVal: bigint }, e: TrEnv, a: CompleteExitArgs): { ix: TransactionInstruction; payout: Payout } {
  if (t.pending === 0n) throw new Error("completeExit: this receipt has no exit request to pay out");
  const payout = exitPayout(s, t);
  if (payout.paid === 0n) throw new Error(payout.debit > 0n
    ? `completeExit: not sent, the payout would be 0. The exit is worth ${payout.debit} atoms now and pays 0 after the InsuranceModule's rounding; the program refuses that (1077). Cancel the request or let the ticket expire: you keep the shares.`
    : `completeExit: not sent, the payout would be 0. On the chain state just read this exit would burn the shares in your ticket (${t.pending}) and pay 0 (ledger amount 0 atoms). Cancel the request or let the ticket expire: you keep the shares.`);
  return { ix: completeExitUnsafe(e, a), payout };
}
/** `juniorWithdraw` on a state already read. Throws when the payout on that state is 0. */
export function juniorWithdrawOn(s: PayoutState, e: TrEnv, a: JuniorWithdrawArgs): { ix: TransactionInstruction; payout: Payout } {
  const payout = juniorPayout(s, a.amount);
  if (payout.paid === 0n) throw new Error(`juniorWithdraw: not sent, the payout would be 0. On the chain state just read a withdrawal of ${a.amount} atoms pays 0 after the payout rounding, and the program refuses that (1077). Ask for a larger amount, or keep the junior in the tranche.`);
  return { ix: juniorWithdrawUnsafe(e, a), payout };
}
/** the pool's live Core market, or null: owned by the pool's Core, a Market, the pool's marketId (the test of `liveNav`, `marketGate` and the InsuranceModule) */
function liveMarketOf(mi: { owner: PublicKey; data: Uint8Array } | null, pool: ReturnType<typeof parseInsPool>): ReturnType<typeof parseMarket> | null {
  try { if (mi && mi.owner.equals(pool.percolator)) { const m = parseMarket(Buffer.from(mi.data)); return m.marketId === pool.marketId ? m : null; } } catch { return null; }
  return null;
}
/** the InsuranceModule receipt at the tranche's receipt key, or null when it is not the tranche's own: the test of the program's `ownReceipt`. Until the first
 *  deposit the creator holds that key and can put a receipt of their own, or any account, there; the program counts none of it */
function ownReceiptOf(ri: { owner: PublicKey; data: Uint8Array } | null, prog: PublicKey, cfgKey: PublicKey, c: TrCfg): ReturnType<typeof parseModuleInsReceipt> | null {
  if (!ri || !ri.owner.equals(c.imProg) || ri.data.length < MODULE_INS_RECEIPT_SIZE) return null;
  const b = Buffer.from(ri.data).subarray(0, MODULE_INS_RECEIPT_SIZE);
  if (b.readUInt32LE(0) !== MAGIC.INS_RECEIPT) return null;
  const r = parseModuleInsReceipt(b);
  return r.pool.equals(c.pool) && r.owner.equals(deriveTranchePda(prog, cfgKey)[0]) ? r : null;
}
/** Read the payout state in one RPC call (so from one slot), and `receipt` with it. Throws when an account is missing or is not the cfg's own. */
async function readPayoutState(conn: Connection, e: TrEnv, receipt?: PublicKey): Promise<{ s: PayoutState; rec: ReturnType<typeof parseTrReceipt> | null }> {
  const [ci, pi, mi, ii, ri] = await conn.getMultipleAccountsInfo([e.cfg, e.pool, e.market, e.imReceipt, ...(receipt ? [receipt] : [])], "confirmed");
  if (!ci || !pi || !ii) throw new Error("payout check: the tranche cfg, its pool or its InsuranceModule receipt is missing");
  if (!ci.owner.equals(e.prog)) throw new Error("payout check: the tranche cfg is not an account of the tranche program");
  const c = parseTrCfg(Buffer.from(ci.data));
  if (!c.pool.equals(e.pool) || !c.market.equals(e.market) || !c.imReceipt.equals(e.imReceipt)) throw new Error("payout check: the pool, market or InsuranceModule receipt is not the one in the tranche cfg");
  const pool = parseInsPool(Buffer.from(pi.data)), m = liveMarketOf(mi, pool);
  const s: PayoutState = { led: { sv: c.sv, claim: c.claim, jv: c.jv, jclaim: c.jclaim }, hasSenior: hasRealSenior(c.seniorShares), seniorShares: c.seniorShares, gBps: c.seniorGainBps,
    imShares: ownReceiptOf(ii, e.prog, e.cfg, c)?.shares ?? 0n, totalShares: pool.totalShares, buffer: m ? m.buffer : 0n };
  if (!receipt) return { s, rec: null };
  if (!ri) throw new Error("payout check: the staker receipt is missing");
  const rec = parseTrReceipt(Buffer.from(ri.data));
  if (!rec.cfg.equals(e.cfg)) throw new Error("payout check: the receipt is for another tranche");
  return { s, rec };
}
/** Op 5 CompleteExit for apps: reads the chain, works out the payout as the program does (settle, cap, InsuranceModule rounding) and throws when it is 0.
 *  LIMITS: it speaks for the state read here. A change that lands between this read and the completion (a charge, or an earlier instruction of the same
 *  transaction) can still make the payout 0, because the program has no minimum payout; so build it right before sending. Another client may not check.
 *  Ticket slots, freezes and the other refusals are left to the program: docs/btranche-design.md section 8.1 (EXIT-LIVENESS). */
export async function completeExit(conn: Connection, e: TrEnv, a: CompleteExitArgs): Promise<TransactionInstruction> {
  const { s, rec } = await readPayoutState(conn, e, a.receipt);
  return completeExitOn(s, rec!, e, a).ix;
}
/** Op 7 JuniorWithdraw for apps: the same check as `completeExit`, with the same limits. */
export async function juniorWithdraw(conn: Connection, e: TrEnv, a: JuniorWithdrawArgs): Promise<TransactionInstruction> {
  return juniorWithdrawOn((await readPayoutState(conn, e)).s, e, a).ix;
}

/** read-only view: cfg + the live NAV from IM + Core, and whether the books are in sync with it. With `prog` it throws when the cfg is not an account of
 *  that program; without it, compare `program` in the result yourself (`verifyTranche` checks it too) */
export async function readTranche(conn: Connection, cfgKey: PublicKey, prog?: PublicKey) {
  const cfgI = await conn.getAccountInfo(cfgKey, "confirmed"); if (!cfgI) throw new Error("tranche cfg missing");
  if (prog && !cfgI.owner.equals(prog)) throw new Error("tranche cfg: not an account of the tranche program");
  const cfg = parseTrCfg(Buffer.from(cfgI.data));
  const [pi, mi, ri, di] = await conn.getMultipleAccountsInfo([cfg.pool, cfg.market, cfg.imReceipt, cfg.dex], "confirmed");
  let allowFreeze: number | null = null, decimals: number | null = null;   // the dex's allowFreeze byte, and the quote mint's decimals as Core stored them
  try { if (di) ({ allowFreeze, decimals } = parseDex(di.data)); } catch { /* not a Core dex: both stay unknown */ }
  const pool = parseInsPool(Buffer.from(pi!.data));
  // the program's liveness test (`liveNav` / `marketGate`): owned by the pool's Core, a Market, the pool's marketId
  let mkt: ReturnType<typeof parseMarket> | null = null;
  try { if (mi && mi.owner.equals(pool.percolator)) mkt = parseMarket(Buffer.from(mi.data)); } catch { mkt = null; }
  const live = mkt !== null && mkt.marketId === pool.marketId;
  const rec = ownReceiptOf(ri, cfgI.owner, cfgKey, cfg);
  const V = rec && live ? liveNavOf(rec.shares, mkt!.buffer, pool.totalShares) : 0n;
  const gate = live ? gateOf(true, mkt!) : GATE.final;
  // shares in the pool that are neither the tranche's nor IM's dead shares: direct IM stakers. They are NEVER counted in the
  // junior that stays (only jv is; theorem foreign_stakers_never_hurt: they can only add buffer while they stay) [CL-foreign].
  const foreignShares = sub0(pool.totalShares, (rec?.shares ?? 0n) + (pool.totalShares > 0n ? IM_DEAD_SHARES : 0n));
  const now = BigInt(await conn.getSlot("confirmed"));
  const poolState: PoolState = { imShares: rec?.shares ?? 0n, totalShares: pool.totalShares, buffer: live ? mkt!.buffer : 0n };
  return { program: cfgI.owner, cfg, pool, poolState, mkt, imReceipt: rec, decimals, V, inSync: cfg.sv + cfg.jv === V, foreignShares, gate, now, allowFreeze,
    ...juniorNow(cfg, settledOf(cfg, V), gate, now),   // a closed market: V is 0, as the program reads it
    // a market made again on another dex with the old number still counts for the books; the InsuranceModule refuses the pool's instructions there (127)
    ...(live && !mkt!.dex.equals(pool.dex) ? { juniorWithdrawable: 0n } : {}),
    stakerExitsOpen: cfg.version >= 5 || cfg.exitMode === 0n || gate !== GATE.open };
}

/** An amount in quote-token units, scaled by the quote mint's own decimals (exact bigint arithmetic); with no decimals read, raw atoms. */
export function fmtUnits(n: bigint, decimals: number | null | undefined): string {
  if (decimals === null || decimals === undefined) return `${n} atoms`;
  const s = 10n ** BigInt(decimals), w = n / s, f = (n % s).toString().padStart(decimals, "0");
  return decimals === 0 ? `${w}` : `${w}.${f}`;
}

/** The terms a staker or creator must see before depositing (council r4 G6: residuals and the creator lock in client output, not
 *  only in the Lean header). Plain lines, numbers from the live cfg. v6: shown by the staker path (`quoteStakerDeposit`), which binds
 *  the deposit to the junior these lines state. */
export function trancheDisclosure(t: Awaited<ReturnType<typeof readTranche>>): string[] {
  const c = t.cfg, U = (n: bigint) => fmtUnits(n, t.decimals);
  const kept = c.version >= 5 ? juniorKept(c.jv, c.jPending) : c.jv;
  const v6 = c.version >= 6, v7 = c.version >= 7;
  const lines = [
    t.decimals === null || t.decimals === undefined ? `Amounts below are raw token atoms: the quote mint's decimals could not be read.` : `Amounts below are in quote-token units (${t.decimals} decimals, as Core stored them for this dex).`,
    `Creator first-loss junior: ${U(c.jv)} (stays after announced releases: ${U(kept)}); senior (stakers) value ${U(c.sv)}, recorded senior claim ${U(c.claim)}. These are the values the tranche has stored: a loss that Core has charged to the buffer since the last settle (or a gain) is not in them until a deposit, an exit request, an exit completion, a junior withdrawal or a sync lands and settles it (the ledger takes a loss from the junior first; scope: docs/btranche-design.md section 8.1, STAKER-RISK), so the junior and the senior value can be lower than shown. First loss means the ledger's order for a loss that Core charges to the buffer; it is not protection against the issuer powers of docs/btranche-design.md section 8.1 (STAKER-RISK).`,
    v6
      ? `Your deposit is refused (1085) if the junior that stays has fallen below ${U(kept)} (minJunior), measured after the ledger settles the buffer's charged loss. What a junior release can take, and when: docs/btranche-design.md section 7.1 (JUNIOR-RELEASE).`
      : `A deposit may pass minJunior to refuse landing against less junior than it saw.`,
    `While real stakers are in, the junior is locked on a market with any open position: ANY single open position (anyone's, any size) plus a fresh oracle keeps it locked, possibly for the market's whole life. In the ledger, a loss that Core charges to the buffer is taken from the junior first; that is a statement about Core's accounting, not a promise that no staker loses anything: the issuer powers and the staging-account freeze of docs/btranche-design.md section 8.1 (STAKER-RISK) are outside it. Other cases: docs/btranche-design.md section 7.1 (JUNIOR-RELEASE).`,
    c.version >= 5
      ? `Your exit: request, wait ${c.exitDelay} slots, complete within ${c.exitWindow} slots. If you miss that window the ticket expires (1080) and you keep the shares: to exit you make a new request, which sets a new cap, and wait ${c.exitDelay} slots again, with the shares exposed to losses in that time. A completion can be refused or reverted, and on a dex created with allowFreeze 1 the quote-token issuer can freeze or move the tokens, which can be a loss as well as a delay. A freeze of the tranche's staging account (the account the payouts of this tranche pass through) blocks the exits and junior withdrawals of this tranche that pay more than 0. What can refuse a completion, and the issuer powers: docs/btranche-design.md section 8.1 (EXIT-LIVENESS).`
      : c.exitMode !== 0n
        ? `WARNING v4 strict cfg: your exit waits for the market to be flat or resolved; an open position owned by someone else can keep it refused for as long as it stays open.`
                : `Your exit: request, wait ${c.exitDelay} slots, complete within ${c.exitWindow} slots. If you miss that window you make a new request and wait ${c.exitDelay} slots again.`,
    `Your exit pays the smaller of two amounts, each rounded down to the atom, less the payout rounding stated below. The first is the value when it lands: the shares in your ticket times the recorded senior value (sv) divided by the senior shares, after the program settles the buffer (the senior shares include the 1000 dead shares). The second is the cap, fixed when you requested: the same shares times the recorded senior claim (claim) divided by the senior shares, after the settle of that request. The program stores the cap in your receipt (capVal) and claim in the tranche account: read them there, do not work them out from past losses and gains.`,
    `Exit refusals that move no value: the smaller amount of the line above is at least 1 atom but worth less than one InsuranceModule pool share, or pays 0 after the payout rounding (1077; a donation to the buffer by a third party can raise that floor), the ticket is early (1071) or expired (1080), the pool or Core refuses the withdraw, the token program refuses the transfer, or a settle gain would take a claim past 2^64 - 1. Your shares and the books stay as they were.`,
    `An amount of 0 is not one of those refusals: a completion that lands with an amount of 0 burns the shares in the ticket and pays 0. The amount is 0 when one of the two amounts rounds down to 0, for example when the buffer is empty. An amount of at least 1 atom that pays 0 after the payout rounding is refused (1077) and you keep the shares. The burned shares take no part in what the buffer receives later. A completion sets no minimum payout, so a loss that is charged first can make the amount 0. This client works out the payout of a completion from the chain state it has just read, the payout rounding included, and refuses to build a completion that would pay 0; a junior withdrawal gets the same check. The check does not see a loss or another change that lands after that read, and another client may not make it. If the payout would be 0, cancel the request or let the ticket expire, and you keep the shares.`,
    `Residual (inherited from the InsuranceModule delayed exits): your shares stay exposed from your request until your exit lands; a charge that lands after it does not change what you were paid. When the tranche's part of a charge is LARGER than the junior at the time of the charge (stored now, less the announced releases: ${U(kept)}), the senior value pays the rest. A staker whose exit completes before such a charge escapes at most their pro-rata share of that rest plus 1 atom, both taken as if they had stayed (and before the payout rounding), and the last stakers to stay can lose everything. Example (no direct InsuranceModule depositors, dead shares left out): stakers A 50 + B 50, junior 20, loss 60: if A's exit lands before the charge, A gets 50 (fair 30) and B keeps 10 (fair 30).`,
    `A deposit that is not a re-seed is priced at the value Core has charged: the recorded senior value divided by the senior shares, after the program settles the buffer. A loss already visible on chain that Core has not yet charged is not in the price: when Core charges it, the ledger takes it from the junior first (scope: docs/btranche-design.md section 8.1, STAKER-RISK) and spreads the part the junior does not cover over the senior shares, yours included.`,
    v7
      ? `Deposit price rule: a deposit that is not a re-seed is refused (1090) when the shares it mints would be worth more than 1 bp (0.01%) less than the amount credited, and when it mints 0 shares (1074). A re-seed is the first deposit, or a deposit when the senior value is 0 and no real staker holds shares; it is priced at 1 atom per share and costs the 1000 atoms of the dead shares. Up to that 1 bp of the credit (plus 1 atom) stays in the senior value, which the senior shares after your deposit share pro rata: your new shares get back their part of it, and the rest goes to the holders before your deposit (the dead shares, whose value goes to the creator at FINAL once no real staker is left, and earlier stakers). A credit of at least 10000 times the share price passes this rule; with a smaller one the deposit passes or is refused, depending on how its share count rounds. A donation to the market's buffer, from a third party or the creator, can raise the share price, and on a quote mint with few decimals 10000 atoms can be a large amount of tokens, so small deposits can be refused for as long as the price stays high; a refusal moves no value. The InsuranceModule leg rounds down too: up to one InsuranceModule share's value of the amount, give or take 1 atom, can stay in the pool, and the 1 bp rule is measured after that. A deposit, a re-seed included, is also refused (1069) when the junior that stays would be less than ${Number(c.juniorMinBps) / 100}% (juniorMinBps ${c.juniorMinBps}) of the senior value after it. While real stakers hold shares (the senior shares are above the 1000 dead shares), a deposit is refused with 1075 when the recorded senior value is 0 after the settle, and with 1081 when it is above 0 and below the recorded senior claim. When no real staker holds shares, neither of the two applies: the deposit is a re-seed if the senior value is 0, and otherwise it is priced at the value left to the dead shares. The senior value is 0 after a loss that leaves the tranche's InsuranceModule receipt with a live value of 0. That value is the receipt's shares times the buffer divided by the pool's shares, rounded down, so it is 0 while the receipt's shares times the buffer are below the pool's shares: for an empty buffer, for a buffer of 1 atom, and for a larger buffer when the receipt is a small part of the pool (the pool's shares include the 1000 dead shares and the direct InsuranceModule shares, if there are some). Core winds the market down when a charge empties the buffer of an ACTIVE market, a step that is final, and the InsuranceModule refuses deposits on a market that is not ACTIVE (101); a charge that leaves a nonzero buffer does not by itself cause that step. If more than one rule refuses a deposit, the error code is that of the rule the program checks first. The staker path sets minShares from a live quote (0.5% slippage by default) and prints the share price.`
      : `This tranche's cfg is version ${c.version}, not ${BT_VERSION}: verifyTranche refuses it and the staker path does not run on it. The program does not read the version byte, so the byte says which program created the tranche, not which program runs now.`,
    `Gains: while a real staker holds shares, a settle adds a gain to the senior value up to the recorded senior claim first, then to the junior up to its recorded claim (jclaim), and splits the rest: the senior shares get ${Number(c.seniorGainBps) / 100}% of it (seniorGainBps ${c.seniorGainBps}), rounded down to the atom, and the creator's junior gets what remains. The depositor of a re-seed (the first deposit, or one when the senior value is 0 and no real staker holds shares) pays 1000 atoms to 1000 dead shares: they share in senior gains like other shares while a real staker holds shares, a gain that lands with just the dead shares goes to the creator's junior, and the creator gets their value when the market is final and no real staker is left.`,
    `Program upgrade authority: BufferTranche is upgradeable and the tranche PDA owns the tranche's single InsuranceModule receipt, so its upgrade authority can take the stakers' value and the junior together; the InsuranceModule and Core upgrade authorities are a trust dependency if upgradeable. verifyTranche does not check them. docs/btranche-design.md section 8.1 (STAKER-RISK, X9).`,
    `Payout rounding: a payout can be less than the ledger debits by less than one InsuranceModule share's value plus 1 atom (the buffer divided by the pool's shares, plus 1 atom); the difference stays in the buffer. The same rounding applies to the credit of a deposit.`,
    `Core closes a market only when its buffer is 0 (then anybody can close it), so the stakers' value is 0 when one is closed; a market re-created on another dex can make later payouts revert while its buffer is nonzero (docs/btranche-design.md section 8.1, EXIT-LIVENESS, X3).`,
    `Direct InsuranceModule depositors on this pool (${t.foreignShares} shares, instant exits) can leave ahead of a charge and raise the tranche's share of it; they are never counted in the junior.`,
  ];
  if (c.sv + c.jv !== t.V) {
    const L = booksOf(t).L;
    lines.splice(2, 0, `The stored books do not match the buffer now: the live value of the tranche's InsuranceModule receipt is ${U(t.V)} against ${U(c.sv + c.jv)} stored. Settled to the live value, the junior would be ${U(L.jv)} and the senior value ${U(L.sv)}; a deposit, an exit request, an exit completion, a junior withdrawal or a sync settles them when it lands, and a deposit is checked against the settled junior.`);
  }
  if (v6) {
    const D = c.exitDelay, W = c.exitWindow, exp = noticeExpiryOf(6, c.jUnlock, D, W);
    lines.push(c.jPending > 0n
      ? `Announced junior release: ${U(c.jPending)}, usable only from slot ${c.jUnlock} to slot ${exp} (now ${t.now})${t.now > exp ? " - EXPIRED, it is not usable now" : ""}; it is not counted in the junior that stays. No staker deposit lands while it is usable (1086)${releaseUsableAt(c, t.now) ? " - staker deposits are refused NOW, try after slot " + exp : ""}. Which markets and amounts it can be used on: docs/btranche-design.md section 7.1 (JUNIOR-RELEASE). On a final market the creator can take the junior in one step, with no notice.`
      : `No junior release announced. On a market that is not final, a notice, once posted, can be used only from ${2n * D + 2n * W} slots after the notice (so you can request your exit at any of the ${D + W} slots after it and still have your whole exit window first) and for ${D + W} slots after that; no staker deposit lands while it is usable (1086). On a final market the creator can take the junior in one step, with no notice.`);
    lines.push(`When the exit of the last real staker leaves senior value behind (a value above the cap, or rounding), it stays on the 1000 dead shares, and what is left of it goes to the creator once the market is final and no real staker is left.`);
  } else if (c.version >= 5) lines.push(c.jPending > 0n
    ? `Announced junior release: ${U(c.jPending)}, usable from slot ${c.jUnlock} (now ${t.now}); which markets and amounts: docs/btranche-design.md section 7.1 (JUNIOR-RELEASE).`
    : `No junior release announced. The release rule: docs/btranche-design.md section 7.1 (JUNIOR-RELEASE); this branch is for v5 cfgs, which verifyTranche refuses.`);
  lines.push(t.allowFreeze === 1
    ? `This tranche's dex was created with allowFreeze 1: the issuer powers above (freeze, move or burn, and a freeze of the staging account) apply to it; a move or burn out of the dex vault does not pass the ledger and is borne by the last to withdraw from that vault.`
    : t.allowFreeze === 0
      ? `This tranche's dex was created with allowFreeze 0: Core admits a quote mint with no freeze authority for it, so the issuer powers above are not expected to apply; check the quote mint yourself.`
      : `The dex's allowFreeze byte could not be read: assume the issuer powers above apply.`);
  return lines;
}

/** What a staker sees and signs against (v6 staker path). `minJunior` = the junior the disclosure states (`juniorKept`). */
export interface StakerQuote {
  cfgKey: PublicKey; version: number; slot: bigint; problems: string[]; disclosure: string[];
  jv: bigint; jPending: bigint; sv: bigint; minJunior: bigint; gate: number;
  /** v6: an announced release is usable at the quote slot, so the program refuses deposits now (1086) */
  depositsBlocked: boolean;
  /** v7: the books a deposit is priced against (the ledger settled to the live NAV), for `mintQuote` */
  books: MintBooks;
}
/** the ledger as the program settles it to the live NAV `V`, before it does anything else */
export const settledOf = (c: TrCfg, V: bigint): Led => settle(hasRealSenior(c.seniorShares), c.seniorGainBps, { sv: c.sv, claim: c.claim, jv: c.jv, jclaim: c.jclaim }, V);
/** what of the junior can leave now, and what stays after announced releases, on the books `L` (settled: a loss that Core has charged and the stored books do not show yet is off both) */
export const juniorNow = (c: TrCfg, L: Pick<Led, "jv" | "sv">, gate: number, now: bigint) => ({
  juniorWithdrawable: juniorWithdrawable(gate, L.jv, L.sv, c.seniorShares, c.juniorMinBps,
    c.version >= 5 ? { version: c.version, jPending: c.jPending, jUnlock: c.jUnlock, now, exitDelay: c.exitDelay, exitWindow: c.exitWindow } : undefined),
  juniorKept: c.version >= 5 ? juniorKept(L.jv, c.jPending) : L.jv });
/** the books a deposit is priced against: the ledger settled to the live NAV `V`, the junior that stays on those books for the cushion, and the pool */
function booksOf(t: Awaited<ReturnType<typeof readTranche>>): MintBooks {
  const c = t.cfg, L = settledOf(c, t.V);
  return { L, seniorShares: c.seniorShares, decimals: t.decimals, pool: t.poolState, cushion: { kept: c.version >= 5 ? juniorKept(L.jv, c.jPending) : L.jv, minBps: c.juniorMinBps } };
}
/** Pure part of the quote (unit-testable): from a `readTranche` view and the `verifyTranche` problems. */
export function stakerQuoteOf(cfgKey: PublicKey, t: Awaited<ReturnType<typeof readTranche>>, problems: string[]): StakerQuote {
  const c = t.cfg;
  return { cfgKey, version: c.version, slot: t.now, problems, disclosure: trancheDisclosure(t), jv: c.jv, jPending: c.jPending, sv: c.sv,
    minJunior: c.version >= 5 ? juniorKept(c.jv, c.jPending) : c.jv, gate: t.gate,
    depositsBlocked: c.version >= 6 && releaseUsableAt(c, t.now),
    books: booksOf(t) };
}
/** THE STAKER PATH, step 1: verify the tranche against the cluster pins and the ids the app expects, read it, and render the
 *  disclosure with the live numbers. Show `quote.disclosure` to the staker; refuse if `quote.problems` is not empty. */
export async function quoteStakerDeposit(conn: Connection, prog: PublicKey, cfgKey: PublicKey, expect: { percProg: PublicKey; imProg: PublicKey; launcherProg: PublicKey }) {
  const problems = await verifyTranche(conn, prog, cfgKey, expect);
  return stakerQuoteOf(cfgKey, await readTranche(conn, cfgKey, prog), problems);
}
/** The lines a staker sees for one deposit amount (v7): the share price, the shares the program would mint, their value at that price,
 *  and the `minShares` the deposit will carry. `atoms` = the amount in quote-token atoms. */
export function mintLines(m: ReturnType<typeof mintQuote>, atoms: bigint): string[] {
  const U = (n: bigint) => fmtUnits(n, m.books.decimals);
  const price = m.priceE6 === null ? (m.refusal === "wiped-out" ? "n/a (no senior value is left)" : "1 atom per share (first deposit or re-seed)") : `${fmtUnits(m.priceE6, 6)} atoms per share (senior value ${U(m.books.L.sv)} over ${m.books.seniorShares} shares)`;
  if (m.refusal !== null) return [`Share price: ${price}. A deposit of ${U(atoms)} would be refused now (${m.refusal}).`];
  return [`Share price: ${price}.`,
    `Your ${U(atoms)} mints about ${m.shares} shares, worth ${U(m.value)} at that price (${m.lossAtoms} atoms of rounding${m.reseed ? ", the 1000 dead shares of a re-seed" : ""}); the deposit asks for at least ${m.minShares} shares (${m.slippageBps} bps slippage).`];
}
/** THE STAKER PATH, step 2: the deposit, bound to the quote. Refuses a quote with problems or for another cfg; the instruction
 *  carries `minJunior = quote.minJunior`, so it lands against at least the junior the disclosure stated (else 1085), and (v7)
 *  `minShares` from the live quote: the shares the quote shows less `slippageBps` (default 50 = 0.5%), not 0 unless the caller passes
 *  `minShares` itself. A deposit the quote shows the program would refuse (price guard, 0 shares, wiped-out, junior cushion) throws; so does one against an open senior deficit,
 *  which has no quoted price, unless the caller passes `minShares`. Returns the instruction, the
 *  disclosure lines it was bound to (`disclosure`, the quote's own array) and `mintLines`: the share price and the minted value. */
export function stakerDeposit(e: TrEnv, q: StakerQuote, a: { receipt: PublicKey; freshReceipt: boolean; owner: PublicKey; sourceToken: PublicKey; amount: bigint; minShares?: bigint; slippageBps?: bigint; imReceiptSigner?: boolean }) {
  if (q.problems.length) throw new Error(`stakerDeposit: tranche failed verification: ${q.problems.join("; ")}`);
  if (!q.cfgKey.equals(e.cfg)) throw new Error("stakerDeposit: quote is for another tranche");
  if (q.disclosure.length === 0) throw new Error("stakerDeposit: no disclosure in the quote");
  if (q.depositsBlocked) throw new Error("stakerDeposit: an announced junior release is usable now; deposits are refused until it expires or is used");
  const slip = a.slippageBps ?? MINT_SLIPPAGE_BPS;
  if (slip < 0n || slip >= 10_000n) throw new Error("stakerDeposit: slippageBps must be in [0, 10000)");
  const mq = mintQuote(q.books, a.amount, slip);
  if (mq.refusal === "pool-rounding" && a.minShares === undefined)
    throw new Error(`stakerDeposit: the InsuranceModule rounds this amount down to full pool shares and would credit ${mq.credit} of ${a.amount} atoms, more than ${slip} bps less: deposit a larger amount, or pass minShares yourself`);
  if (mq.refusal === "price-guard" || mq.refusal === "zero-shares" || mq.refusal === "below-dead-shares" || mq.refusal === "wiped-out" || mq.refusal === "junior-cushion")
    throw new Error(`stakerDeposit: the program would refuse this deposit now (${mq.refusal}; share price ${mq.priceE6 === null ? "n/a" : fmtUnits(mq.priceE6, 6) + " atoms per share"}); see the deposit rule in the disclosure`);
  if (mq.refusal === "deficit-open" && a.minShares === undefined)
    throw new Error("stakerDeposit: the recorded senior claim is above the senior value while real stakers hold shares, so the program refuses a deposit now (1081) and the quote has no share count: pass minShares yourself, or wait");
  const minShares = a.minShares ?? mq.minShares;
  return { ix: depositSenior(e, { ...a, minShares, minJunior: q.minJunior }), disclosure: q.disclosure, mintLines: mintLines(mq, a.amount), minJunior: q.minJunior, minShares, mint: mq };
}

/** Client-side check before any deposit into a tranche (council r1 #4): the cfg belongs to `prog`, its Core / IM / launcher ids
 *  equal the cluster pins (PDA ["btpn"], written once by the upgrade authority) AND the ids the app expects, and the v2 floors
 *  hold. Returns the list of problems (empty = genuine). */
export async function verifyTranche(conn: Connection, prog: PublicKey, cfgKey: PublicKey, expect: { percProg: PublicKey; imProg: PublicKey; launcherProg: PublicKey }) {
  const problems: string[] = [];
  const ci = await conn.getAccountInfo(cfgKey, "confirmed");
  if (!ci) return ["cfg missing"];
  if (!ci.owner.equals(prog)) problems.push("cfg not owned by the tranche program");
  let cfg: TrCfg; try { cfg = parseTrCfg(Buffer.from(ci.data)); } catch { return [...problems, "not a v2 TrancheCfg"]; }
  const pi = await conn.getAccountInfo(derivePinsPda(prog)[0], "confirmed");
  if (!pi || !pi.owner.equals(prog)) problems.push("pins singleton missing");
  else {
    const pins = parsePins(Buffer.from(pi.data));
    for (const k of ["percProg", "imProg", "launcherProg"] as const) {
      if (!pins[k].equals(expect[k])) problems.push(`pins.${k} != expected`);
      if (!cfg[k].equals(expect[k])) problems.push(`cfg.${k} != expected`);
    }
  }
  if (cfg.version !== BT_VERSION) problems.push(`cfg version ${cfg.version} != ${BT_VERSION}: the staker path needs a v${BT_VERSION} cfg, written by a program with the deposit price guard (council r12 veto A5) and with minJunior binding the deposit to the junior it was shown (v5 lets the creator take the junior while no real staker is in, council r5 veto; v4 ignores minJunior). The program does not read the version byte: this client refuses another version, the program does not`);
  if (cfg.exitMode !== 0n) problems.push("strict exitMode (v4): an open position owned by someone else can keep staker exits refused");
  if (cfg.juniorMinBps < BT_MIN_JUNIOR_BPS || cfg.exitDelay < BT_MIN_EXIT_DELAY || cfg.exitWindow < 1n || cfg.exitWindow * 4n > cfg.exitDelay) problems.push("params below the v2 floors");
  problems.push(...(await trancheIdentityProblems(conn, cfg)));
  return problems;
}

function recordIdentity(rec: ReturnType<typeof parseLauncherRecord>, mi: { owner: PublicKey; data: Uint8Array }, lc: Buffer | null): string | null {
  if (rec.oracleClass !== 1) return `the record is of oracle class ${rec.oracleClass}, a tranche takes class 1`;
  if (!lc || lc.length !== LCFG.size || lc.readUInt32LE(0) !== LCFG.magic || lc[4] !== LCFG.version) return "not checked: the launcher cfg is missing or does not parse";
  if (!mi.owner.equals(pk(lc, 8))) return "the market account's owner is not the launcher's Core";
  let m: ReturnType<typeof parseMarket>; try { m = parseMarket(mi.data); } catch { return "not a Core market"; }
  if (!m.dex.equals(pk(lc, 40))) return "the market is on another dex";
  if (m.marketId !== rec.marketId) return `the market's marketId ${m.marketId} differs from the recorded ${rec.marketId}`;
  let want: PublicKey | null = null;
  try { want = PublicKey.createProgramAddressSync([Buffer.from("frly"), rec.oracleCfg.toBuffer(), Buffer.from([rec.oracleBump])], pk(lc, 376)); } catch { want = null; }
  return want && m.oracleAuth.equals(want) ? null : "the market's oracle authority is not the one of the record's relay";
}
/** The market, record and pool of a tranche, read at call time. Market identity: the same clauses as `instanceBound` in
 *  Companions/BufferTrancheLink.lean (copied from the launcher), for a record of oracle class 1; the pool checks are docs/btranche-design.md 8.1
 *  and InitTranche's `requireCanonicalBufPool`. Each string says what was observed; a missing market, a missing record or a record that does
 *  not parse returns at once. */
export async function trancheIdentityProblems(conn: Connection, cfg: TrCfg): Promise<string[]> {
  const out: string[] = [];
  const [mi, ri, pi] = await Promise.all([cfg.market, cfg.record, cfg.pool].map((k) => conn.getAccountInfo(k, "confirmed")));
  if (!mi) return ["market account missing"];
  if (!ri) return ["launcher record missing"];
  let rec: ReturnType<typeof parseLauncherRecord>; try { rec = parseLauncherRecord(Buffer.from(ri.data)); } catch { return ["not a launcher MarketRecord"]; }
  if (!rec.market.equals(cfg.market)) out.push("the launcher record is not this market's");
  const lc = await conn.getAccountInfo(rec.cfg, "confirmed");
  const why = recordIdentity(rec, mi, lc ? Buffer.from(lc.data) : null);
  if (why) out.push(`market identity: ${why}`);
  if (!deriveInsPool(cfg.imProg, cfg.market, 0n, 0n, 1)[0].equals(cfg.pool)) out.push("the pool is not the market's canonical buffer pool");
  if (!pi) out.push("buffer pool missing");
  else { try { const pool = parseInsPool(Buffer.from(pi.data)); const m = parseMarket(Buffer.from(mi.data));
    if (pool.marketId !== m.marketId) out.push(`pool marketId ${pool.marketId} != market ${m.marketId}`); } catch { out.push("pool / market unreadable"); } }
  return out;
}
