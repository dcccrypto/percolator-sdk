/**
 * Client for Companions.BufferTranche (percolator_buffer_tranche.so): instruction builders, account parsers and a
 * BigInt mirror of the proven ledger model (`settle`, `seniorRedeem`, ...). Account orders and layouts mirror
 * Companions/BufferTranche.lean (CfgOff, RecOff, handler docstrings). The tranche sits ABOVE Toly's InsuranceModule
 * kind-1 buffer pool (UNMODIFIED) as its single depositor.
 */
import { PublicKey, TransactionInstruction, AccountMeta, Connection } from "@solana/web3.js";
import { parseInsPool, parseModuleInsReceipt } from "../percolator-cli/lean/insurance-module.js";
import { parseMarket } from "../percolator-cli/lean/parsers.js";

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
} as const;
export const BIX = { Init: 0, DepositSenior: 1, DepositJunior: 2, Sync: 3, RequestExit: 4, CompleteExit: 5, CancelExit: 6, JuniorRequest: 7, JuniorComplete: 8, JuniorCancel: 9, CloseReceipt: 10, InitPins: 11 } as const;
const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM = new PublicKey("11111111111111111111111111111111");

export function deriveTranchePda(prog: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([BT_TAG, cfg.toBuffer()], prog);
}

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

export interface TrParams { seniorGainBps: bigint; juniorMinBps: bigint; exitDelay: bigint; juniorDelay: bigint; minDeposit: bigint; exitWindow: bigint }

/** the accounts every IM-touching op shares */
export interface TrEnv {
  prog: PublicKey; cfg: PublicKey; staging: PublicKey; imReceipt: PublicKey; pool: PublicKey; dex: PublicKey; market: PublicKey;
  mint: PublicKey; dexVault: PublicKey; tokenProgram: PublicKey; imProg: PublicKey; percProg: PublicKey;
}
const trailer = (e: TrEnv, pda: PublicKey, imRecSigner: boolean) => [
  w(e.staging), r(pda), w(e.imReceipt, imRecSigner), w(e.pool), w(e.dex), w(e.market), r(e.mint), w(e.dexVault), r(e.tokenProgram), r(e.imProg), r(e.percProg),
];

export function initTranche(a: {
  prog: PublicKey; cfg: PublicKey; percProg: PublicKey; imProg: PublicKey; pool: PublicKey; market: PublicKey; dex: PublicKey; mint: PublicKey;
  launcherProg: PublicKey; record: PublicKey; juniorOwner: PublicKey; staging: PublicKey; imReceipt: PublicKey; tokenProgram: PublicKey; params: TrParams; pins?: PublicKey;
}) {
  const [pda, bump] = deriveTranchePda(a.prog, a.cfg);
  const d = Buffer.alloc(56);
  d.writeUInt8(BIX.Init, 0); d.writeUInt8(bump, 1);
  [a.params.seniorGainBps, a.params.juniorMinBps, a.params.exitDelay, a.params.juniorDelay, a.params.minDeposit, a.params.exitWindow].forEach((v, i) => d.writeBigUInt64LE(v, 8 + 8 * i));
  return new TransactionInstruction({ programId: a.prog, data: d, keys: [
    w(a.cfg, true), r(a.percProg), r(a.imProg), r(a.pool), r(a.market), r(a.dex), r(a.mint), r(a.launcherProg), r(a.record), r(a.juniorOwner, true),
    w(a.staging), w(a.imReceipt, true), r(pda), r(a.tokenProgram), r(a.pins ?? derivePinsPda(a.prog)[0])] });
}

/** `receipt`: fresh 96 B program-owned account (signs) or the owner's own; `imReceiptSigner`: true only for the tranche's very first IM deposit. */
export function depositSenior(e: TrEnv, a: { receipt: PublicKey; freshReceipt: boolean; owner: PublicKey; sourceToken: PublicKey; amount: bigint; minShares?: bigint; imReceiptSigner?: boolean }) {
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  const d = Buffer.alloc(17); d.writeUInt8(BIX.DepositSenior, 0); d.writeBigUInt64LE(a.amount, 1); d.writeBigUInt64LE(a.minShares ?? 0n, 9);
  return new TransactionInstruction({ programId: e.prog, data: d, keys: [w(e.cfg), w(a.receipt, a.freshReceipt), r(a.owner, true), w(a.sourceToken), ...trailer(e, pda, a.imReceiptSigner === true)] });
}
export function depositJunior(e: TrEnv, a: { owner: PublicKey; sourceToken: PublicKey; amount: bigint; imReceiptSigner?: boolean }) {
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  const d = Buffer.alloc(9); d.writeUInt8(BIX.DepositJunior, 0); d.writeBigUInt64LE(a.amount, 1);
  return new TransactionInstruction({ programId: e.prog, data: d, keys: [w(e.cfg), r(a.owner, true), w(a.sourceToken), ...trailer(e, pda, a.imReceiptSigner === true)] });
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
export function completeExit(e: TrEnv, a: { receipt: PublicKey; owner: PublicKey; destToken: PublicKey }) {
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  return new TransactionInstruction({ programId: e.prog, data: Buffer.from([BIX.CompleteExit]), keys: [w(e.cfg), w(a.receipt), r(a.owner, true), w(a.destToken), ...trailer(e, pda, false)] });
}
export function juniorRequest(e: TrEnv, a: { owner: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(9); d.writeUInt8(BIX.JuniorRequest, 0); d.writeBigUInt64LE(a.amount, 1);
  return new TransactionInstruction({ programId: e.prog, data: d, keys: [w(e.cfg), r(a.owner, true), r(e.imReceipt), r(e.pool), r(e.market)] });
}
export const juniorCancel = (prog: PublicKey, cfg: PublicKey, a: { owner: PublicKey }) =>
  new TransactionInstruction({ programId: prog, data: Buffer.from([BIX.JuniorCancel]), keys: [w(cfg), r(a.owner, true)] });
export function juniorComplete(e: TrEnv, a: { owner: PublicKey; destToken: PublicKey }) {
  const [pda] = deriveTranchePda(e.prog, e.cfg);
  return new TransactionInstruction({ programId: e.prog, data: Buffer.from([BIX.JuniorComplete]), keys: [w(e.cfg), r(a.owner, true), w(a.destToken), ...trailer(e, pda, false)] });
}
export const closeReceipt = (prog: PublicKey, a: { receipt: PublicKey; owner: PublicKey }) =>
  new TransactionInstruction({ programId: prog, data: Buffer.from([BIX.CloseReceipt]), keys: [w(a.receipt), w(a.owner, true)] });

const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
export function parseTrCfg(b: Buffer) {
  if (b.length !== BT_CFG_SIZE || b.readUInt32LE(0) !== 0x46435442) throw new Error("not a TrancheCfg");
  return { bump: b[4], version: b[5], percProg: pk(b, 8), imProg: pk(b, 40), pool: pk(b, 72), market: pk(b, 104), dex: pk(b, 136), mint: pk(b, 168),
    juniorOwner: pk(b, 200), launcherProg: pk(b, 232), record: pk(b, 264), staging: pk(b, 296), imReceipt: pk(b, 328),
    seniorGainBps: u64(b, 360), juniorMinBps: u64(b, 368), exitDelay: u64(b, 376), juniorDelay: u64(b, 384), minDeposit: u64(b, 392),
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
export const seniorRedeem = (x: bigint, SS: bigint, sv: bigint) => (x * sv) / SS;
export const claimOut = (x: bigint, SS: bigint, claim: bigint) => (x * claim) / SS;
/** `seniorExit` (theorem senior_exit_capped): pays min(live, value at request); returns [out, sv', claim'] */
export function seniorExit(x: bigint, SS: bigint, sv: bigint, claim: bigint, cap: bigint): [bigint, bigint, bigint] {
  const out = min((x * sv) / SS, cap), sv2 = sv - out;
  return [out, sv2, max(claim - (x * claim) / SS, sv2)];
}
/** junior exit: pays min(pending, jv); jclaim cut pro rata, never below jv' */
export function juniorExit(pend: bigint, jv: bigint, jclaim: bigint): [bigint, bigint, bigint] {
  const out = min(pend, jv), jv2 = jv - out, jc = jv === 0n ? 0n : (out * jclaim) / jv;
  return [out, jv2, max(jclaim - jc, jv2)];
}
/** the live NAV the program reads: floor(receiptShares * Market.buffer / pool.totalShares) */
export const liveNavOf = (recShares: bigint, buffer: bigint, totSh: bigint) => (totSh === 0n || recShares === 0n ? 0n : (recShares * buffer) / totSh);

/** read-only view: cfg + the live NAV from IM + Core, and whether the books are in sync with it */
export async function readTranche(conn: Connection, cfgKey: PublicKey) {
  const cfgI = await conn.getAccountInfo(cfgKey, "confirmed"); if (!cfgI) throw new Error("tranche cfg missing");
  const cfg = parseTrCfg(Buffer.from(cfgI.data));
  const [pi, mi, ri] = await conn.getMultipleAccountsInfo([cfg.pool, cfg.market, cfg.imReceipt], "confirmed");
  const pool = parseInsPool(Buffer.from(pi!.data)), mkt = parseMarket(Buffer.from(mi!.data));
  const rec = ri && Buffer.from(ri.data).readUInt32LE(0) !== 0 ? parseModuleInsReceipt(Buffer.from(ri.data)) : null;
  const V = rec ? liveNavOf(rec.shares, mkt.buffer, pool.totalShares) : 0n;
  // shares in the pool that are neither the tranche's nor IM's dead shares: direct IM stakers. They are NEVER part of the
  // seniors' protection (only jv is; theorem foreign_stakers_never_hurt: they can only add buffer while they stay).
  const foreignShares = sub0(pool.totalShares, (rec?.shares ?? 0n) + (pool.totalShares > 0n ? IM_DEAD_SHARES : 0n));
  return { cfg, pool, mkt, imReceipt: rec, V, inSync: cfg.sv + cfg.jv === V, foreignShares };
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
  if (cfg.version < 2) problems.push("cfg version < 2");
  if (cfg.juniorMinBps < BT_MIN_JUNIOR_BPS || cfg.exitDelay < BT_MIN_EXIT_DELAY || cfg.juniorDelay < cfg.exitDelay || cfg.exitWindow < 1n || cfg.exitWindow * 4n > cfg.exitDelay) problems.push("params below the v2 floors");
  return problems;
}
