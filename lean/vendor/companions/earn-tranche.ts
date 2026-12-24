/**
 * Client for Companions.EarnTranche v6 (earn_tranche.so; council lean-earn-r5: forward-priced exits).
 * RequestExit only ESCROWS class shares (no price); CancelExit returns them while the ticket is unlaunched; LaunchBatch
 * (scheduled windows, after a spot-aligned Sync in the same slot) prices each class's escrowed group at the class price
 * of that slot and queues the launched tickets' PV shares; Materialize gives a launched ticket its part of its group;
 * CompleteExit pays it from PV. If anyone settles the queue through upstream PV Op 9, the launched tickets become claims
 * on the settled cash (Sweep collects it into the pinned cashTok, ClaimSettled pays each ticket).
 * v10: on a PV vault WITHOUT a withdraw delay (the only kind that takes deposits) there are no batches (LaunchBatch 1117): the ticket's
 * owner signs CompleteExit `withdrawDelay` slots after the request and is paid the class value of that moment. The batch flow above is for
 * the tranches that already sit on a vault with a delay.
 * The reviewed v5 ELF f2bd50d2 is driven by client/tranche-v5.ts (fail-first rows).
 * Account orders and data layouts mirror Companions/EarnTranche.lean (CfgOff, TktOff, PinsOff, handler docs).
 *
 * The PV-facing part of Deposit / LaunchBatch / CompleteExit is Toly's own builder (`pvDeposit` / `pvRequestWithdraw` /
 * `pvWithdraw`) with the tranche PDA as depositor / owner, forwarded as the tail of the tranche instruction (the PDA signs
 * by seeds inside the program, so it is NOT a signer of the outer transaction).
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createApproveInstruction } from "@solana/spl-token";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const TRANCHE_CFG_SIZE = 768;
export const TICKET_SIZE = 128;
export const PINS_SIZE = 72;
export const TRANCHE_SEED = Buffer.from("etrn");
export const PINS_SEED = Buffer.from("etpn");
export const DEAD = 1_000n;
export const TERR = {
  progMismatch: 1000, dexMismatch: 1001, mintMismatch: 1002, pvMismatch: 1003, badPda: 1004, badParams: 1005,
  impaired: 1006, coverViolated: 1007, sharesZero: 1008, slippage: 1009, batchBusy: 1010, ticketMismatch: 1011,
  delayActive: 1012, badDestination: 1013, supplyMismatch: 1014, navMismatch: 1015, exitTooSmall: 1016,
  lastPvShare: 1017, badTail: 1018, notPending: 1019, depositWindow: 1100, notEligible: 1101, notUpgradeAuth: 1102,
  badPins: 1103, batchOpen: 1104, noTickets: 1105, queueShort: 1106, launchWindow: 1107, notCancelable: 1108,
  pvStateMismatch: 1109, extSettled: 1110, groupOpen: 1111, extNotFinal: 1112, notExt: 1113, notAligned: 1114, forfeitOpen: 1115, queuedVault: 1116, noBatch: 1117,
} as const;
export const Class = { senior: 0, junior: 1 } as const;
const BPF_UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM_PROGRAM = new PublicKey("11111111111111111111111111111111");

export function deriveTranchePda(prog: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([TRANCHE_SEED, cfg.toBuffer()], prog);
}
export function derivePins(prog: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([PINS_SEED], prog);
}
export function deriveProgramData(prog: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([prog.toBuffer()], BPF_UPGRADEABLE_LOADER)[0];
}

/** the PV instruction's account list with the tranche PDA turned into a non-signer (the program signs it by seeds) */
const pvTail = (pvIx: TransactionInstruction, pda: PublicKey): AccountMeta[] =>
  pvIx.keys.map((k) => (k.pubkey.equals(pda) ? { ...k, isSigner: false } : k));

/** op 8 InitPins: only the tranche program's upgrade authority; pins Toly's Core and PercolatorVault ids for this cluster. */
export function initPins(tp: PublicKey, a: { authority: PublicKey; percolator: PublicKey; pvProgram: PublicKey }) {
  const [pins, bump] = derivePins(tp);
  return new TransactionInstruction({ programId: tp, data: Buffer.from([8, bump]), keys: [
    w(pins), w(a.authority, true), r(tp), r(deriveProgramData(tp)), r(a.percolator), r(a.pvProgram), r(SYSTEM_PROGRAM)] });
}

/** op 0. v6: `cashTok` = a quote token account owned by the tranche PDA (e.g. its ATA, allowOwnerOffCurve), no delegate /
 *  close authority; v10: `launchWindow + the vault's lockup < launchEvery` (1005): deposits are taken only in the first `launchWindow` slots of a cycle (else 1100). */
export function initTranche(tp: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; pvProgram: PublicKey; pvVault: PublicKey;
  pvReceipt: PublicKey; seniorMint: PublicKey; juniorMint: PublicKey; pda: PublicKey; pvPortfolio: PublicKey; bump: number;
  seniorTargetBps: bigint; juniorMinBps: bigint; withdrawDelay: bigint; exitWindow: bigint; pins?: PublicKey;
  launchEvery: bigint; launchWindow: bigint; cashTok: PublicKey;
}) {
  const d = Buffer.alloc(56);
  d.writeUInt8(0, 0); d.writeUInt8(a.bump, 1);
  d.writeBigUInt64LE(a.seniorTargetBps, 8); d.writeBigUInt64LE(a.juniorMinBps, 16); d.writeBigUInt64LE(a.withdrawDelay, 24);
  d.writeBigUInt64LE(a.exitWindow, 32); d.writeBigUInt64LE(a.launchEvery, 40); d.writeBigUInt64LE(a.launchWindow, 48);
  return new TransactionInstruction({ programId: tp, data: d, keys: [
    w(a.cfg, true), r(a.percolator), r(a.dex), r(a.quoteMint), r(a.pvProgram), r(a.pvVault), r(a.pvReceipt),
    r(a.seniorMint), r(a.juniorMint), r(a.pda), r(a.pvPortfolio), r(a.pins ?? derivePins(tp)[0]), r(a.cashTok)] });
}

/** op 2. `spot`: an open vault's `ammCtx` + one live feed per market follow the markets; records the aligned slot that
 *  LaunchBatch needs (a flat vault needs no extra accounts: pass `spot: {}`). */
export function sync(tp: PublicKey, a: { cfg: PublicKey; vault: PublicKey; receipt: PublicKey; vaultPfl: PublicKey; percolator: PublicKey; markets: PublicKey[];
  seniorMint: PublicKey; juniorMint: PublicKey; spot?: { ammCtx?: PublicKey; feeds?: PublicKey[] } }) {
  const extra = a.spot?.ammCtx ? [r(a.spot.ammCtx), ...(a.spot.feeds ?? []).map((f) => r(f))] : [];
  return new TransactionInstruction({ programId: tp, data: Buffer.from(a.spot ? [2, 1] : [2]), keys: [
    w(a.cfg), r(a.seniorMint), r(a.juniorMint), r(a.vault), r(a.receipt), r(a.vaultPfl), r(a.percolator), ...a.markets.map((m) => r(m)), ...extra] });
}

/** op 1. `pvIx` = Toly's `pvDeposit(PV, ..., { owner: pda, sourceToken: <the user's own quote token account>, ... })`.
 *  Returns [Approve(userTok -> PDA, amount), Deposit]. */
export function deposit(tp: PublicKey, a: {
  cfg: PublicKey; user: PublicKey; userTok: PublicKey; shareMint: PublicKey; userShareTok: PublicKey; pvProgram: PublicKey; pvIx: TransactionInstruction; pda: PublicKey;
  cls: number; amount: bigint; minSharesOut?: bigint;
}): TransactionInstruction[] {
  const d = Buffer.alloc(24);
  d.writeUInt8(1, 0); d.writeUInt8(a.cls, 1); d.writeBigUInt64LE(a.amount, 8); d.writeBigUInt64LE(a.minSharesOut ?? 0n, 16);
  return [createApproveInstruction(a.userTok, a.pda, a.user, a.amount),
    new TransactionInstruction({ programId: tp, data: d, keys: [
      w(a.cfg), r(a.user, true), w(a.shareMint), w(a.userShareTok), r(a.pvProgram), ...pvTail(a.pvIx, a.pda)] })];
}

/** op 3. v6: escrow only. A junior request also passes the PV accounts + open legs' markets (cover check). */
export function requestExit(tp: PublicKey, a: {
  cfg: PublicKey; ticket: PublicKey; user: PublicKey; userShareTok: PublicKey; shareMint: PublicKey; cls: number; shares: bigint;
  vault?: PublicKey; receipt?: PublicKey; vaultPfl?: PublicKey; percolator?: PublicKey; markets?: PublicKey[];
}) {
  const d = Buffer.alloc(16);
  d.writeUInt8(3, 0); d.writeUInt8(a.cls, 1); d.writeBigUInt64LE(a.shares, 8);
  const pv = a.cls === Class.junior ? [r(a.vault!), r(a.receipt!), r(a.vaultPfl!), r(a.percolator!), ...(a.markets ?? []).map((m) => r(m))] : [];
  return new TransactionInstruction({ programId: tp, data: d, keys: [
    w(a.cfg), w(a.ticket, true), r(a.user, true), w(a.userShareTok), w(a.shareMint), r(TOKEN_PROGRAM_ID), ...pv] });
}

/** op 5. v6: returns an unlaunched ticket's escrow (exactly its shares). */
export function cancelExit(tp: PublicKey, a: { cfg: PublicKey; ticket: PublicKey; user: PublicKey; shareMint: PublicKey; userShareTok: PublicKey; pda: PublicKey }) {
  return new TransactionInstruction({ programId: tp, data: Buffer.from([5]), keys: [
    w(a.cfg), w(a.ticket), w(a.user, true), w(a.shareMint), w(a.userShareTok), r(TOKEN_PROGRAM_ID), r(a.pda)] });
}

/** op 6, only on a vault with a delay (v10: else 1117). `pvIx` = Toly's `pvRequestWithdraw(PV, { owner: pda, shares: <ignored>, ... })`. Needs a `sync(..., spot)` in the same slot. */
export function launchBatch(tp: PublicKey, a: { cfg: PublicKey; pvProgram: PublicKey; pvIx: TransactionInstruction; pda: PublicKey; seniorMint: PublicKey; juniorMint: PublicKey }) {
  return new TransactionInstruction({ programId: tp, data: Buffer.from([6]), keys: [w(a.cfg), r(a.seniorMint), r(a.juniorMint), r(a.pvProgram), ...pvTail(a.pvIx, a.pda)] });
}

/** op 7. v6b: `vaultPfl` (the vault's Core portfolio, pinned) for the forfeit check at expiry (1115) */
export function closeBatch(tp: PublicKey, a: { cfg: PublicKey; pvProgram: PublicKey; vault: PublicKey; receipt: PublicKey; pda: PublicKey; vaultPfl: PublicKey }) {
  return new TransactionInstruction({ programId: tp, data: Buffer.from([7]), keys: [w(a.cfg), r(a.pvProgram), w(a.vault), w(a.receipt), r(a.pda), r(a.vaultPfl)] });
}

/** op 4. `pvIx` = Toly's `pvWithdraw(PV, VA, { owner: pda, destToken: <ticket owner's token account>, burnShares: <ignored>, ... })`.
 *  `maxShares` > 0: an owner partial (the owner signs: `ownerSigns`), in PV shares; on a vault without a delay (v10) the owner always signs and it counts tranche shares.
 *  v7: `minOut` (atoms): fail with 1009 rather than pay less. Sent with maxShares (0 = all). */
export function completeExit(tp: PublicKey, a: { cfg: PublicKey; ticket: PublicKey; ownerWallet: PublicKey; shareMint: PublicKey; pvProgram: PublicKey; pvIx: TransactionInstruction; pda: PublicKey;
  maxShares?: bigint; minOut?: bigint; ownerSigns?: boolean }) {
  const d = Buffer.alloc(a.minOut !== undefined ? 17 : a.maxShares !== undefined ? 9 : 1);
  d.writeUInt8(4, 0);
  if (d.length > 1) d.writeBigUInt64LE(a.maxShares ?? 0n, 1);
  if (a.minOut !== undefined) d.writeBigUInt64LE(a.minOut, 9);
  return new TransactionInstruction({ programId: tp, data: d, keys: [
    w(a.cfg), w(a.ticket), w(a.ownerWallet, !!a.ownerSigns), r(a.shareMint), r(a.pvProgram), ...pvTail(a.pvIx, a.pda)] });
}

/** op 11 (permissionless): give a launched ticket its part of its group. */
/** op 11 (permissionless). v6b: for a junior ticket of a partially launched group, the rest is minted back to the
 *  owner: pass `back = { juniorMint, ownerShareTok (owner's junior token account), pda }` (ignored when nothing is owed). */
export function materialize(tp: PublicKey, a: { cfg: PublicKey; ticket: PublicKey; ownerWallet: PublicKey;
  back?: { juniorMint: PublicKey; ownerShareTok: PublicKey; pda: PublicKey } }) {
  const extra = a.back ? [w(a.back.juniorMint), w(a.back.ownerShareTok), r(TOKEN_PROGRAM_ID), r(a.back.pda)] : [];
  return new TransactionInstruction({ programId: tp, data: Buffer.from([11]), keys: [w(a.cfg), w(a.ticket), w(a.ownerWallet), ...extra] });
}

/** op 9: pay a launched ticket its share of a batch settled by others (upstream Op 9). Anybody may send it once at least
 *  9_999/10_000 of what is owed is in cashTok, or a week (1_512_000 slots) after the settle was seen (else 1112). Before that only
 *  the owner may: pass `minOut` (1009 below it) and let the owner sign. The owner then gives up what has not arrived yet. */
export function claimSettled(tp: PublicKey, a: { cfg: PublicKey; ticket: PublicKey; ownerWallet: PublicKey; destTok: PublicKey; cashTok: PublicKey; pda: PublicKey; quoteMint: PublicKey; minOut?: bigint }) {
  const d = Buffer.alloc(a.minOut !== undefined ? 9 : 1); d.writeUInt8(9, 0);
  if (a.minOut !== undefined) d.writeBigUInt64LE(a.minOut, 1);
  return new TransactionInstruction({ programId: tp, data: d, keys: [
    w(a.cfg), w(a.ticket), w(a.ownerWallet, a.minOut !== undefined), w(a.destTok), w(a.cashTok), r(a.pda), r(TOKEN_PROGRAM_ID), r(a.quoteMint)] });
}

/** op 10 (permissionless): move a stray PDA-owned quote account's balance into the pinned cashTok. */
export function sweep(tp: PublicKey, a: { cfg: PublicKey; receipt: PublicKey; srcTok: PublicKey; cashTok: PublicKey; pda: PublicKey; quoteMint: PublicKey }) {
  return new TransactionInstruction({ programId: tp, data: Buffer.from([10]), keys: [
    w(a.cfg), r(a.receipt), w(a.srcTok), w(a.cashTok), r(a.pda), r(TOKEN_PROGRAM_ID), r(a.quoteMint)] });
}

export interface TrancheCfg {
  version: number; pdaBump: number; percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; pvProgram: PublicKey; pvVault: PublicKey;
  pvReceipt: PublicKey; pvPortfolio: PublicKey; seniorMint: PublicKey; juniorMint: PublicKey;
  seniorTargetBps: bigint; juniorMinBps: bigint; withdrawDelay: bigint;
  seniorShares: bigint; juniorShares: bigint; seniorDead: bigint; juniorDead: bigint;
  seniorClaim: bigint; hwNav: bigint; navLast: bigint; lastSyncSlot: bigint;
  batchActive: bigint; batchLaunchSeq: bigint; batchUnlock: bigint; batchEligible: bigint; exitWindow: bigint; ticketSeq: bigint;
  tktPv: bigint; batchPv: bigint; openTickets: bigint; batchLaunchSlot: bigint; batchCount: bigint; openValue: bigint; launchEvery: bigint; launchWindow: bigint;
  pendS: bigint; pendJ: bigint; pendCntS: bigint; pendCntJ: bigint; grpSeqS: bigint; grpSeqJ: bigint;
  grpS: { sh: bigint; pv: bigint; val: bigint }; grpJ: { sh: bigint; pv: bigint; val: bigint };
  launchedOpen: bigint; recExp: bigint; pvQueued: bigint; exitCapExp: bigint;
  extActive: bigint; extOpen: bigint; extSharesRem: bigint; extCash: bigint; extCashRem: bigint; extCap: bigint; extSlot: bigint;
  jSkipSeq: bigint; cashTok: PublicKey; spotSlot: bigint; grpJFill: bigint; jBack: bigint;
  /** v10: 0, or the slot since which every Sync(spot) saw profit in the vault that is not paid (after a day a batch may start all the same) */ stuckSlot: bigint;
}
export function parseCfg(b: Buffer): TrancheCfg {
  if (b.length !== TRANCHE_CFG_SIZE || b.readUInt32LE(0) !== 0x4e525445) throw new Error("not a TrancheCfg v6");
  const k = (o: number) => new PublicKey(b.subarray(o, o + 32)), u = (o: number) => b.readBigUInt64LE(o);
  return {
    version: b[4], pdaBump: b[5], percolator: k(8), dex: k(40), quoteMint: k(72), pvProgram: k(104), pvVault: k(136), pvReceipt: k(168),
    pvPortfolio: k(200), seniorMint: k(232), juniorMint: k(264), seniorTargetBps: u(296), juniorMinBps: u(304), withdrawDelay: u(312),
    seniorShares: u(320), juniorShares: u(328), seniorDead: u(336), juniorDead: u(344), seniorClaim: u(352), hwNav: u(360),
    navLast: u(368), lastSyncSlot: u(376), batchActive: u(384), batchLaunchSeq: u(392), batchUnlock: u(400), batchEligible: u(408),
    exitWindow: u(416), ticketSeq: u(424), tktPv: u(432), batchPv: u(440), openTickets: u(448), batchLaunchSlot: u(456), batchCount: u(464),
    openValue: u(472), launchEvery: u(480), launchWindow: u(488),
    pendS: u(496), pendJ: u(504), pendCntS: u(512), pendCntJ: u(520), grpSeqS: u(528), grpSeqJ: u(536),
    grpS: { sh: u(544), pv: u(552), val: u(560) }, grpJ: { sh: u(568), pv: u(576), val: u(584) },
    launchedOpen: u(592), recExp: u(600), pvQueued: u(608), exitCapExp: u(616),
    extActive: u(624), extOpen: u(632), extSharesRem: u(640), extCash: u(648), extCashRem: u(656), extCap: u(664), extSlot: u(672),
    jSkipSeq: u(680), cashTok: k(688), spotSlot: u(720), grpJFill: u(728), jBack: u(736), stuckSlot: u(744),
  };
}
/** v6: `state` 0 = escrowed (unlaunched, or launched and not materialised), 1 = materialised; `claim` = launch value. */
export interface Ticket { cls: number; state: number; cfg: PublicKey; owner: PublicKey; shares: bigint; claim: bigint; paid: bigint; requestSlot: bigint; ticketNo: bigint; pvShares: bigint; back: bigint }
export function parseTicket(b: Buffer): Ticket | null {
  if (b.length !== TICKET_SIZE || b.readUInt32LE(0) !== 0x544b5445) return null;
  const k = (o: number) => new PublicKey(b.subarray(o, o + 32)), u = (o: number) => b.readBigUInt64LE(o);
  return { cls: b[4], state: b[5], cfg: k(8), owner: k(40), shares: u(72), claim: u(80), paid: u(88), requestSlot: u(96), ticketNo: u(112), pvShares: u(104), back: u(120) };
}
/** launched = materialised, or its class group was launched after its request */
export const isLaunched = (c: TrancheCfg, t: Ticket) => t.state === 1 || t.ticketNo <= (t.cls === Class.senior ? c.grpSeqS : c.grpSeqJ);
export interface Pins { bump: number; percolator: PublicKey; pvProgram: PublicKey }
export function parsePins(b: Buffer): Pins | null {
  if (b.length !== PINS_SIZE || b.readUInt32LE(0) !== 0x4e505445) return null;
  return { bump: b[4], percolator: new PublicKey(b.subarray(8, 40)), pvProgram: new PublicKey(b.subarray(40, 72)) };
}

/** Client-side check before any deposit (council r1 #6). */
export function verifyTranche(cfg: TrancheCfg, pins: Pins | null, expect: { percolator: PublicKey; pvProgram: PublicKey }): string[] {
  const p: string[] = [];
  if (cfg.version !== 6) p.push(`cfg version ${cfg.version} != 6`);
  if (!pins) p.push("no InitPins singleton for this tranche program");
  else {
    if (!pins.percolator.equals(expect.percolator)) p.push(`pinned Core ${pins.percolator.toBase58()} != expected ${expect.percolator.toBase58()}`);
    if (!pins.pvProgram.equals(expect.pvProgram)) p.push(`pinned PV ${pins.pvProgram.toBase58()} != expected ${expect.pvProgram.toBase58()}`);
  }
  if (!cfg.percolator.equals(expect.percolator)) p.push(`cfg Core ${cfg.percolator.toBase58()} != expected`);
  if (!cfg.pvProgram.equals(expect.pvProgram)) p.push(`cfg PV ${cfg.pvProgram.toBase58()} != expected`);
  if (cfg.exitWindow < 1n || cfg.exitWindow > cfg.withdrawDelay) p.push(`exitWindow ${cfg.exitWindow} outside 1..withdrawDelay`);
  if (cfg.launchWindow < 1n || cfg.launchWindow >= cfg.launchEvery) p.push(`launchWindow ${cfg.launchWindow} outside 1..launchEvery-1 (${cfg.launchEvery})`);
  return p;
}

const mn = (a: bigint, b: bigint) => (a < b ? a : b);
/** TS mirror of the pure model in EarnTranche.lean (v6). */
export const model = {
  seniorVal: (nav: bigint, claim: bigint) => mn(nav, claim),
  juniorVal: (nav: bigint, claim: bigint) => nav - mn(nav, claim),
  /** `bump6Nat`: `floor(floor(gain * C / hw) * bps / 1e4)`, 0 with only dead senior shares */
  bump6: (nav: bigint, hw: bigint, claim: bigint, bps: bigint, ss: bigint, sd: bigint) =>
    (ss <= sd || hw === 0n || nav <= hw ? 0n : ((((nav - hw) * claim) / hw) * bps) / 10_000n),
  /** `payNowNat`: what PV pays the whole open queue now */
  payNow: (snap: boolean, pend: bigint, cap: bigint, T: bigint, E: bigint) => { const l = T === 0n ? 0n : (pend * cap) / T; return snap ? mn(l, E) : l; },
  /** `ancNavNat` (D3): the classes' NAV with the open queue settled at `payNow` */
  ancNav: (snap: boolean, R: bigint, B: bigint, cap: bigint, T: bigint, pend: bigint, E: bigint) => {
    if (T === 0n) return 0n; const p = model.payNow(snap, pend, cap, T, E); return ((R - B) * (cap - p)) / (T - pend);
  },
  /** launch of a group (`sExitVal` / `jExitVal` of the group, `pvSharesFor`) */
  sExitVal: (s: bigint, S: bigint, nav: bigint, C: bigint) => (s * mn(nav, C)) / S,
  sExitClaim: (s: bigint, S: bigint, C: bigint) => (s * C) / S,
  jExitVal: (s: bigint, Sj: bigint, nav: bigint, C: bigint) => (s * (nav - mn(nav, C))) / Sj,
  pvShares: (v: bigint, T: bigint, cap: bigint) => (v * T) / cap,
  /** `matNat`: a ticket's part of its group (the last takes the rest) */
  mat: (s: bigint, remSh: bigint, rem: bigint) => (s === remSh ? rem : remSh === 0n ? 0n : (s * rem) / remSh),
  /** PV's payout for burning x queued shares (`pvPayNat`, PV:894-905) */
  pvPay: (snap: boolean, x: bigint, T: bigint, cap: bigint, P: bigint, E: bigint) => { const live = (x * cap) / T; if (!snap) return live; const c = (x * E) / P; return live < c ? live : c; },
  /** `strangerMayPay` (v6b): anyone may pay a ticket, in full or in part, exactly when PV pays its snapshot cap
   *  (`capLim <= live`, the most it will ever pay); x, b, v are accepted and ignored (older call sites) */
  strangerMayPay: (snap: boolean, live: bigint, capLim: bigint, _x?: bigint, _b?: bigint, _v?: bigint) => snap && capLim <= live,
  ceilBps: (x: bigint, bps: bigint) => (x * bps + 9_999n) / 10_000n,
  batchUnlock: (launch: bigint, pvDelay: bigint, wd: bigint, lastDep: bigint, lockup: bigint) => {
    const a = launch + (pvDelay > wd ? pvDelay : wd), b = lastDep + lockup, c = lastDep + 1n;
    const bc = b > c ? b : c; return a > bc ? a : bc;
  },
};
