/**
 * Client for Companions.LongTailVault (long_tail_vault.so): instruction builders, cfg / share-account parsers and the pure
 * waterfall model (same formulas as the Lean `Nat` model in Companions/LongTailVault.lean) used by the e2e to predict outcomes.
 * Account orders / data layouts mirror the op table in the Lean file header and `CfgOff` / `ShOff`.
 */
import { PublicKey, TransactionInstruction, AccountMeta, SystemProgram } from "@solana/web3.js";
import { syncRec, lpModel, nCap, RC_CFG_VERSION, RC_CFG_SIZE, type RiskCfg } from "./risk.js";
import { SIDE, STATUS, simulateRefresh, withdrawable, type Market, type Portfolio } from "../core2/index.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);

export const LTV_CFG_SIZE = 320;
export const ROOT_SIZE = 312; // v5 (council lean-ltv-r3): + exitLane byte @304 (v3: 304 B, + oracle guardian, RC dial authority, source-owner allowlist)
export const ROOT_VERSION = 3;
export const CFG_VERSION = 4; // v8: the rewritten Core
/** the vault reads the RC cfg up to byte 456 and wants version byte @7 == RC_VERSION (RC v9) */
export const RC_HDR_MIN = 456;
export const RC_VERSION = RC_CFG_VERSION;
export const RC_LONG_OFF = 440, RC_SHORT_OFF = 448, RC_VERSION_OFF = 7;
/** Core market account: status byte @4 (0 ACTIVE, 1 WINDDOWN, 2 RESOLVED; 3 is never written). */
export const MKT_STATUS_OFF = 4, STATUS_RESOLVED = 2, STATUS_TOMBSTONED = 3;
export const MAX_RELAY_ALPHA = 5000n;
export const SHARE_SIZE = 128;
export const LTV_SEED = Buffer.from("pltv");
export const KEY_SEED = Buffer.from("pltk");
export const DEAD_SHARES = 1000n;
export const MIN_COOLDOWN = 150n;
export const LERR = {
  progMismatch: 1040, bindMismatch: 1041, badPda: 1042, badParams: 1043, unauthorized: 1044, impaired: 1045, outsideClosed: 1046,
  juniorCover: 1047, notFresh: 1048, cooldown: 1049, noRequest: 1050, pendingRequest: 1051, noShares: 1052, ioMismatch: 1053,
  minJunior: 1054, badToken: 1055, zeroShares: 1056, genesis: 1057, badOracle: 1058, notAuthorized: 1059,
  /** v3: relay source owner not on the root's allowlist / source type; relay guardian != root guardian; source age / confidence terms. */
  badSource: 1120, badGuardian: 1121, badTerms: 1122, badDialAuth: 1123, badRelayVer: 1124,
  /** v5: allowOutside = 1 on a root whose pinned RC has no exit lane. */
  noExitLane: 1125,
  staleHold: 1126,
  /** v6 (council lean-ltv-r4 veto A6, PROD-017): the exit lane is off for the creator-only beta (InitRoot exitLane = 1; InitVault on a root carrying it). */
  laneOff: 1127,
  /** v7 (council lean-ltv-r6 veto A2, PROD-027): creator-side withdrawal (WithdrawJunior, ExecRedeem) while the RC cfg has open holder records (rcLong + rcShort > 0) and the market is not RESOLVED / TOMBSTONED. */
  rcRecordsOpen: 1128,
  /** v7 (PROD-027): the bound RC cfg is not an RC v9 cfg (version byte @7 != 7). */
  rcVersion: 1129,
} as const;
export const CANON_MAX_AGE_SECS = 60n, CANON_MAX_AGE_SLOTS = 150n, CANON_MAX_CONF_BPS = 200n;

export function deriveLtvPda(program: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([LTV_SEED, cfg.toBuffer()], program);
}

/** the one vault cfg of an RC cfg and a junior owner: canonical PDA ["pltk", riskCfg, juniorOwner]. Known before the RC is made, because
 *  `riskCfg` is a PDA too (`deriveRiskCfg`): give `deriveLtvPda(program, deriveLtvCfg(..)[0])[0]` as `lpAuth` to InitRisk. */
export function deriveLtvCfg(program: PublicKey, riskCfg: PublicKey, juniorOwner: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([KEY_SEED, riskCfg.toBuffer(), juniorOwner.toBuffer()], program);
}
/** Op 8 PrepareCfg `[cfg(W), riskCfg, juniorOwner, systemProgram]`, anybody: Allocate, then Assign, then nothing. */
export function prepareCfg(program: PublicKey, a: { riskCfg: PublicKey; juniorOwner: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([8]), keys: [w(deriveLtvCfg(program, a.riskCfg, a.juniorOwner)[0]), r(a.riskCfg), r(a.juniorOwner), r(SystemProgram.programId)] });
}
/** What goes before InitVault in the same transaction, always these three. `lamports` = rent of `LTV_CFG_SIZE` bytes. */
export function prepareCfgIxs(program: PublicKey, a: { riskCfg: PublicKey; juniorOwner: PublicKey; payer: PublicKey; lamports: number }) {
  const step = prepareCfg(program, a);
  return [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: step.keys[0].pubkey, lamports: a.lamports }), step, step];
}

/** Op 0 InitVault. The junior owner signs; `cfg` = `deriveLtvCfg(program, riskCfg, juniorOwner)`, made by `prepareCfgIxs` just before. Works once. */
export function initVault(program: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey;
  riskProgram: PublicKey; riskCfg: PublicKey; ltvPda: PublicKey; bump: number; allowOutside: boolean;
  cooldown: bigint; floorBps: bigint; minJunior: bigint; juniorOwner: PublicKey;
  /** v2: the upgrade-authority root (canonical Core / RC / FeedRelay ids) and the market's FeedRelay mode-1 cfg. */
  root: PublicKey; relayCfg: PublicKey;
}) {
  const d = Buffer.alloc(64); d.writeUInt8(0, 0); d.writeUInt8(a.bump, 1); d.writeUInt8(a.allowOutside ? 1 : 0, 2);
  u64(d, 8, a.cooldown); u64(d, 16, a.floorBps); u64(d, 24, a.minJunior); a.juniorOwner.toBuffer().copy(d, 32);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), r(a.juniorOwner, true), r(a.percolator), r(a.dex), r(a.market), r(a.lpPortfolio), r(a.riskProgram), r(a.riskCfg), r(a.ltvPda),
    r(a.root), r(a.relayCfg),
  ] });
}

export interface CoreAccts { percolator: PublicKey; dex: PublicKey; lpPortfolio: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey }

/** v2 appends the bound `market` (post-oracle freshness + oracle age are checked against it). */
export function depositSenior(program: PublicKey, a: CoreAccts & { cfg: PublicKey; holder: PublicKey; holderSigns?: boolean; depositor: PublicKey; depositorTok: PublicKey; amount: bigint; market: PublicKey }) {
  const d = Buffer.alloc(16); d.writeUInt8(1, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), w(a.holder, a.holderSigns ?? false), r(a.depositor, true), w(a.depositorTok), r(a.percolator), r(a.dex), w(a.lpPortfolio), r(a.mint), w(a.vault), r(a.tokenProgram),
    r(a.market),
  ] });
}

export function depositJunior(program: PublicKey, a: CoreAccts & { cfg: PublicKey; juniorOwner: PublicKey; tok: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(2, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), r(a.juniorOwner, true), w(a.tok), r(a.percolator), r(a.dex), w(a.lpPortfolio), r(a.mint), w(a.vault), r(a.tokenProgram),
  ] });
}

export function requestRedeem(program: PublicKey, a: { cfg: PublicKey; holder: PublicKey; owner: PublicKey; lpPortfolio: PublicKey; shares: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(3, 0); u64(d, 8, a.shares);
  return new TransactionInstruction({ programId: program, data: d, keys: [w(a.cfg), w(a.holder), r(a.owner, true), r(a.lpPortfolio)] });
}

export function cancelRedeem(program: PublicKey, a: { cfg: PublicKey; holder: PublicKey; owner: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([4]), keys: [r(a.cfg), w(a.holder), r(a.owner, true)] });
}

export interface OutAccts extends CoreAccts { cfg: PublicKey; ltvPda: PublicKey; riskProgram: PublicKey; riskCfg: PublicKey; rcPda: PublicKey; market: PublicKey; destTok: PublicKey }

/** Op 5 ExecRedeem: the RC withdraws from the LP for the vault. With an open LP a Core Refresh of the LP goes before it. */
export function execRedeem(program: PublicKey, a: OutAccts & { holder: PublicKey; owner: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([5]), keys: [
    w(a.cfg), w(a.holder), r(a.owner, true), r(a.ltvPda), r(a.riskProgram), r(a.riskCfg), r(a.rcPda), r(a.percolator), r(a.dex), w(a.lpPortfolio),
    w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), r(a.market),
  ] });
}

/** Op 6 WithdrawJunior. With an open LP a Core Refresh of the LP goes before it. */
export function withdrawJunior(program: PublicKey, a: OutAccts & { juniorOwner: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(6, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), r(a.juniorOwner, true), r(a.ltvPda), r(a.riskProgram), r(a.riskCfg), r(a.rcPda), r(a.percolator), r(a.dex), w(a.lpPortfolio),
    w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), r(a.market),
  ] });
}

/**
 * Op 7 InitRoot (v3): only the LTV program's upgrade authority; `root` = fresh 304 B account owned by the LTV program (signs).
 * `oracleGuardian` is the one guardian (halt key; production: the protocol's Squads vault) every vault's FeedRelay must have;
 * `dialAuth` is the one `riskAuth` (RC dial setter) every vault's RC must have (PublicKey.default = RC dials frozen);
 * `feedOwners` (1..3) are the programs allowed to own a relay's source account (Pyth receiver, Switchboard).
 */
export function initRoot(program: PublicKey, a: { root: PublicKey; authority: PublicKey; programData: PublicKey; percolator: PublicKey; riskProgram: PublicKey; feedRelay: PublicKey;
  oracleGuardian: PublicKey; dialAuth: PublicKey; feedOwners: PublicKey[];
  /** v5: the authority declares that `riskProgram` implements the RC-LTV-1 exit lane (docs/ltv-spec.md section 2). v6 (PROD-017): the program refuses 1 (1127); the beta is creator-only. Raw byte for tests: `exitLaneByte`. */
  exitLane?: boolean; exitLaneByte?: number }) {
  if (a.feedOwners.length < 1 || a.feedOwners.length > 3) throw new Error("InitRoot: 1..3 feed owners");
  const d = Buffer.alloc(176); d.writeUInt8(7, 0); a.oracleGuardian.toBuffer().copy(d, 8); a.dialAuth.toBuffer().copy(d, 40);
  a.feedOwners.forEach((k, i) => k.toBuffer().copy(d, 72 + 32 * i));
  d.writeUInt8(a.exitLaneByte ?? (a.exitLane ? 1 : 0), 168);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.root, true), r(a.authority, true), r(program), r(a.programData), r(a.percolator), r(a.riskProgram), r(a.feedRelay),
  ] });
}
/** ProgramData address of an upgradeable-loader program. */
export function programDataOf(program: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([program.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"))[0];
}
export interface LtvRoot { version: number; percolator: PublicKey; riskProgram: PublicKey; feedRelay: PublicKey; authority: PublicKey; createdSlot: bigint;
  oracleGuardian: PublicKey; dialAuth: PublicKey; feedOwners: PublicKey[]; exitLane?: boolean }
export function parseRoot(b: Buffer): LtvRoot {
  if (b.length !== ROOT_SIZE || b.readUInt32LE(0) !== 0x52544c50) throw new Error("not an LtvRoot (v5: 312 B)");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32));
  const owners = [208, 240, 272].map(pk).filter((k) => !k.equals(PublicKey.default));
  return { version: b.readUInt8(4), percolator: pk(8), riskProgram: pk(40), feedRelay: pk(72), authority: pk(104), createdSlot: b.readBigUInt64LE(136),
    oracleGuardian: pk(144), dialAuth: pk(176), feedOwners: owners, exitLane: b.readUInt8(304) === 1 };
}

export interface LtvCfg {
  bump: number; allowOutside: number; version: number; /** v5: 1 = seniors exit on the RC's exit lane */ exitLane: number; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey;
  riskProgram: PublicKey; riskCfg: PublicKey; juniorOwner: PublicKey; marketId: bigint; cooldown: bigint; floorBps: bigint; minJunior: bigint;
  seniorClaim: bigint; shares: bigint; juniorNet: bigint; cumSeniorPaid: bigint; cumJuniorPaid: bigint;
}
export function parseLtvCfg(b: Buffer): LtvCfg {
  if (b.length !== LTV_CFG_SIZE || b.readUInt32LE(0) !== 0x56544c50) throw new Error("not an LtvCfg");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32)); const q = (o: number) => b.readBigUInt64LE(o);
  return { bump: b.readUInt8(4), allowOutside: b.readUInt8(5), version: b.readUInt8(6), exitLane: b.readUInt8(7), percolator: pk(8), dex: pk(40), market: pk(72), lpPortfolio: pk(104),
    riskProgram: pk(136), riskCfg: pk(168), juniorOwner: pk(200), marketId: q(232), cooldown: q(240), floorBps: q(248), minJunior: q(256),
    seniorClaim: q(264), shares: q(272), juniorNet: q(280), cumSeniorPaid: q(304), cumJuniorPaid: q(312) };
}

export interface ShareAcct { cfg: PublicKey; owner: PublicKey; shares: bigint; reqShares: bigint; reqSlot: bigint; reqValue: bigint }
export function parseShare(b: Buffer): ShareAcct {
  if (b.length !== SHARE_SIZE || b.readUInt32LE(0) !== 0x48534c50) throw new Error("not a ShareAcct");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32)); const q = (o: number) => b.readBigUInt64LE(o);
  return { cfg: pk(8), owner: pk(40), shares: q(72), reqShares: q(80), reqSlot: q(88), reqValue: q(96) };
}

// ---------------- pure model (mirrors the Lean `Nat` model; used to PREDICT, the chain decides) ----------------
const min = (a: bigint, b: bigint) => (a < b ? a : b);
export const seniorVal = (v: bigint, c: bigint) => min(v, c);
export const juniorVal = (v: bigint, c: bigint) => v - min(v, c);
export const depShares = (x: bigint, s: bigint, c: bigint) => (s === 0n ? x : (x * s) / c);
export const payoutOf = (sh: bigint, v: bigint, c: bigint, s: bigint) => (sh * min(v, c)) / s;
export const claimOf = (sh: bigint, c: bigint, s: bigint) => (sh * c) / s;
export const floorReq = (c: bigint, fl: bigint) => (c * fl + 9999n) / 10000n;

/** v2 (veto B): claim of the live senior shares, C - min(C, floor(1000*C/S)); 0 when S = 0. */
export const liveClaim = (c: bigint, s: bigint) => (s === 0n ? 0n : c - min(c, (DEAD_SHARES * c) / s));
/** v2: what a junior withdrawal must leave: floor on the live claim + the LP's Core IM while it is open. */
export const juniorNeed = (c: bigint, s: bigint, fl: bigint, lpTotalIm: bigint) => floorReq(liveClaim(c, s), fl) + lpTotalIm;

/**
 * Client-side pin (council lean-ltv-r1 #5): refuse a vault whose Core / RiskController ids are not the canonical ones the app ships,
 * or that is not a v2 cfg. On chain, v2 InitVault already refuses any id that differs from the upgrade-authority root; this check
 * also catches a cfg of a different (non-canonical) LTV deployment. Throws on mismatch.
 */
export function assertVaultBound(c: LtvCfg, canon: { percolator: PublicKey; riskProgram: PublicKey }) {
  if (c.version !== CFG_VERSION) throw new Error(`LTV cfg version ${c.version}, expected ${CFG_VERSION}`);
  if (!c.percolator.equals(canon.percolator)) throw new Error(`LTV cfg Core ${c.percolator.toBase58()} is not the canonical Core ${canon.percolator.toBase58()}`);
  if (!c.riskProgram.equals(canon.riskProgram)) throw new Error(`LTV cfg RiskController ${c.riskProgram.toBase58()} is not the canonical RC ${canon.riskProgram.toBase58()}`);
}
/** The market's oracle authority must be PDA["frly", relayCfg] of the canonical FeedRelay (Core market, `oracleAuth` @48). */
export function assertMarketOnRelay(marketData: Buffer, feedRelay: PublicKey, relayCfg: PublicKey) {
  const auth = new PublicKey(marketData.subarray(48, 80));
  const [pda] = PublicKey.findProgramAddressSync([Buffer.from("frly"), relayCfg.toBuffer()], feedRelay);
  if (!auth.equals(pda)) throw new Error(`market oracleAuth ${auth.toBase58()} is not the FeedRelay PDA ${pda.toBase58()}`);
}

/**
 * v3 (council lean-ltv-r2 #1, client side): the relay behind a vault's market must have a source owner on the root's allowlist, the root's
 * guardian and canonical age / confidence terms (the program refuses anything else at InitVault; this lets an app check a vault it
 * did not create). `relay` = the FeedRelay cfg bytes (352 B), offsets as FeedRelay.CfgOff. Throws on mismatch.
 */
export function assertRelayPinned(relay: Buffer, root: LtvRoot) {
  const pk = (o: number) => new PublicKey(relay.subarray(o, o + 32));
  const owner = pk(104), guardian = pk(168), sType = relay.readUInt8(5), ver = relay.readUInt8(4);
  // v5 (council lean-ltv-r3 veto 2, client side of LTV v4): the relay's current cfg version and a Pyth source ONLY (Switchboard has no feed pin)
  if (ver !== 3) throw new Error(`relay cfg version ${ver} is not the current FeedRelay version 3`);
  if (sType !== 1) throw new Error(`relay source type ${sType} is not Pyth V2 (Switchboard and other sources are refused: no per-feed pin)`);
  if (!root.feedOwners.some((k) => k.equals(owner))) throw new Error(`relay source owner ${owner.toBase58()} is not on the root's allowlist`);
  if (!guardian.equals(root.oracleGuardian)) throw new Error(`relay guardian ${guardian.toBase58()} is not the root's oracle guardian`);
  const age = relay.readBigUInt64LE(200), conf = relay.readBigUInt64LE(208);
  if (age < 1n || age > CANON_MAX_AGE_SECS) throw new Error(`relay maxSourceAge ${age} outside canonical bounds`);
  if (conf > CANON_MAX_CONF_BPS) throw new Error(`relay maxConfBps ${conf} > ${CANON_MAX_CONF_BPS}`);
}

/** v5: V - min(V, totalIm), the value the stale gate compares against min(V, C) (docs/ltv-spec.md R27). */
export const staleVal = (v: bigint, im: bigint) => v - (v < im ? v : im);
/** v5 (self-attack SA3): on a stale / non-ACTIVE mark with an open LP, ExecRedeem lands only when `V - min(V, IM) >= min(V, C)`
 *  (the junior covers the LP's whole IM); otherwise it is refused 1126 and the request waits for a fresh mark or a flat LP
 *  (anyone may StartWindDown the stale market, then ClearDeadLeg the LP's leg). `stale` = oracle age > maxStaleness or status != 0. */
export const staleExitAllowed = (stale: boolean, v: bigint, im: bigint, c: bigint) => !stale || staleVal(v, im) >= (v < c ? v : c);

// ---- v7 (PROD-027, docs/ltv-spec.md section 1 and R30d): the creator lock 1128 -------------------------------------------------------
/**
 * Would the LTV refuse a creator withdrawal (WithdrawJunior, ExecRedeem) with 1128 right now? Reads rcfg `rcLong` @440 / `rcShort` @448 and the
 * Core market status byte @4: locked when either record sum is nonzero and the market is not RESOLVED / TOMBSTONED (WINDDOWN is not final).
 * Mirrors `requireRcRecordsClosed` for a LIVE bound market only: throws when the rcfg is shorter than RC_HDR_MIN (456 B) or its version byte @7 is
 * not RC_VERSION (the program refuses those with invalid account data / 1129). Not modelled: a CLOSED bound market (deleted, re-created or another
 * account at the key), which the program reads as RESOLVED (docs/ltv-spec.md section 1, "Closed market"); this helper throws on an account with no status byte. Pure; the chain decides.
 */
export function rcLockOpen(rcfgBytes: Uint8Array, mktBytes: Uint8Array): boolean {
  const rc = Buffer.from(rcfgBytes), mk = Buffer.from(mktBytes);
  if (rc.length < RC_HDR_MIN) throw new Error(`RC cfg is ${rc.length} B, shorter than ${RC_HDR_MIN} B: not an RC v9 cfg (refused on chain: invalid account data)`);
  if (rc.readUInt8(RC_VERSION_OFF) !== RC_VERSION) throw new Error(`RC cfg version byte ${rc.readUInt8(RC_VERSION_OFF)} is not ${RC_VERSION} (RC v9): refused on chain with ${LERR.rcVersion}`);
  if (mk.length <= MKT_STATUS_OFF) throw new Error(`market account is ${mk.length} B: no status byte @${MKT_STATUS_OFF}`);
  const st = mk.readUInt8(MKT_STATUS_OFF);
  const open = rc.readBigUInt64LE(RC_LONG_OFF) !== 0n || rc.readBigUInt64LE(RC_SHORT_OFF) !== 0n;
  return open && st !== STATUS_RESOLVED && st !== STATUS_TOMBSTONED;
}

// ---- r2 #2 (named residual R26, docs/ltv-spec.md; v6 hedged-pair hold) / #4 ----------------------------------------------------------
/** the vault (`parseLtvCfg`), its RC cfg (`parseRiskCfg`), the bound market and the LP portfolio (core2 parsers), read together with `slot` */
export interface LpExit { vault: LtvCfg; rcfg: RiskCfg; market: Market; lp: Portfolio; slot: bigint }
/** atoms: `junior` = the largest WithdrawJunior that lands; `redeem` = the largest payment an ExecRedeem can make */
export interface ExitHeadroom { junior: bigint; redeem: bigint }
/**
 * What may leave the LP now, for a transaction that refreshes the LP first. Everything the programs ask is in it:
 *   - both: 0 while the RC holds an open record and the market is not RESOLVED (1128); Core's own withdrawal rule (`withdrawable`);
 *     the RC's size limit W <= N and its LP lock (`lpModel`), each on what stays (both refuse 1029);
 *   - junior: with an open LP the market must be ACTIVE and its price young (106 / 101); what stays of the junior covers the floor on the
 *     live senior claim plus the LP's initial margin (1047), and is 0 or at least `minJunior` (1054). A smaller amount than `junior` can
 *     still be refused 1054: only when `junior` is everything.
 *   - redeem: with an open LP and an old price or a market that is not ACTIVE, only if the junior covers the LP's initial margin (1126).
 *     An ExecRedeem pays `min(requested value, shares * min(V, C) / S)`, all or nothing: it lands on amount if that is <= `redeem`.
 * Not modelled: a bound market that was closed (there is no market account to read). Pure; the chain decides.
 */
export function lpExitHeadroom(a: LpExit): ExitHeadroom {
  const none = { junior: 0n, redeem: 0n };
  const { vault: c, rcfg, slot } = a, key = c.market;
  if ((rcfg.rcLong !== 0n || rcfg.rcShort !== 0n) && a.market.status !== STATUS_RESOLVED) return none;
  if (a.lp.legs.some((l) => !l.market.equals(key))) return none; // the LP only ever trades in its own market
  const markets = new Map([[key.toBase58(), a.market]]);
  const core = withdrawable(a.lp, markets, slot).amount, r = simulateRefresh(a.lp, markets, slot);
  if (!r.ok) return none;
  const lp = r.portfolio, m = r.markets.get(key.toBase58())!;
  const rcAllows = (x: bigint) => {
    const q = lpModel(m, rcfg, { ...lp, capital: lp.capital - x }, key);
    return q.W <= nCap(q.eq, rcfg.lambdaBps, m.markPrice) && q.ok;
  };
  if (core === 0n || !rcAllows(0n)) return none;
  let most = 0n, hi = core; // both RC rules only get harder as more leaves
  while (most < hi) { const mid = (most + hi + 1n) / 2n; if (rcAllows(mid)) most = mid; else hi = mid - 1n; }
  const held = lp.legs.some((l) => l.side !== SIDE.FLAT);
  const old = m.status !== STATUS.ACTIVE || m.markPrice === 0n || (slot > m.lastOracleSlot && slot - m.lastOracleSlot > m.maxStaleness);
  const v = lp.capital + lp.totalLockedMm, sv = seniorVal(v, c.seniorClaim);
  const redeem = held && old && !staleExitAllowed(true, v, lp.totalIm, c.seniorClaim) ? 0n : most;
  let junior = 0n;
  const j = v - sv, need = juniorNeed(c.seniorClaim, c.shares, c.floorBps, lp.totalIm);
  if (!(held && old) && need <= j) {
    junior = min(most, j - need);
    if (junior !== j && j - junior < c.minJunior) junior = j > c.minJunior ? min(junior, j - c.minJunior) : 0n;
  }
  return { junior, redeem };
}

/**
 * r2 #4 (client never called SyncRec): SyncRec (RC op 6) is permissionless and clamps a taker's coverage record to its live Core leg.
 * A stale record (the holder moved or closed the leg P2P, or the market wound down) still counts in rcLong / rcShort, so the LTV refuses
 * a withdrawal with 1128 (and the RC with 1036) until it is synced. Prefix every ExecRedeem / WithdrawJunior with one SyncRec per taker
 * portfolio the app knows the RC has a record for (the vault's indexer lists them). A record whose holder still has a live leg is not
 * cleared by this; only a stale one is.
 */
export function syncStaleRecords(riskProgram: PublicKey, a: { riskCfg: PublicKey; market: PublicKey; takerPortfolios: PublicKey[] }): TransactionInstruction[] {
  return a.takerPortfolios.map((takerPortfolio) => syncRec(riskProgram, { cfg: a.riskCfg, market: a.market, takerPortfolio }));
}

/**
 * r2 #4 (RC riskAuthority): the RiskController's `riskAuth` can move λ, kink, utilMax and the leverage tiers with `SetDials` (RC op 4),
 * which changes the LP's worst-case exposure N = λ·V/P under the seniors (docs/ltv-spec.md R28). v3 InitVault refuses an RC whose `riskAuth`
 * differs from the root's `dialAuth` (1123); this is the same check for an app that did not create the vault. Throws on mismatch.
 */
export function assertDialAuthority(riskCfgBytes: Buffer, root: LtvRoot) {
  if (riskCfgBytes.length !== RC_CFG_SIZE || riskCfgBytes.readUInt32LE(0) !== 0x43524c50) throw new Error("not a RiskCfg");
  const a = new PublicKey(riskCfgBytes.subarray(136, 168));
  if (!a.equals(root.dialAuth)) throw new Error(`RiskController dial authority ${a.toBase58()} is not the protocol's (root dialAuth ${root.dialAuth.toBase58()}): it can raise lambda under the seniors`);
}
