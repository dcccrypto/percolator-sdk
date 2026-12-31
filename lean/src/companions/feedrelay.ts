/**
 * Client for Companions.FeedRelay (feed_relay.so), for the rewritten Core: instruction builders + account parsers.
 * Account orders and data layouts mirror Companions/FeedRelay.lean (CfgOff, InitIx).
 */
import { PublicKey, TransactionInstruction, AccountMeta, SystemProgram } from "@solana/web3.js";
import { pack } from "../core2/bytes.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
/** a u16 as two bytes of `pack`, so that it gets the same range check as a u8: a RangeError instead of a value cut to fit */
const le16 = (v: number) => [{ u8: v % 256 }, { u8: Math.floor(v / 256) }] as const;

export const RELAY_CFG_SIZE = 352;
/** cfg version written by InitRelay (2 = identity-pinned source, fix round 3; 3 = Pyth-only, fix round 5); Push / SetHalt / Crank refuse any other
 *  version. Consumers (LTV, launcher) require 3. */
export const RELAY_VERSION = 3;
/** `InitRelay` (mode 1) refuses a market whose Core `maxMoveBps` is below this (fix round 5; the launcher's `CANON_MIN_MOVE_BPS`). */
export const MIN_MOVE_BPS = 2n;
/** Client default for `minFundDt` (slots between price-unchanged cranks). The accepted range is `minFundDtOk` (Lean `minFundDtOk_eq_launcher`). */
export const DEFAULT_MIN_FUND_DT = 10n;
/** `maxStaleness / 2`, the upper end of the `minFundDtOk` range (the range is empty when this is 0, i.e. `maxStaleness < 2`). */
export const maxMinFundDt = (maxStaleness: bigint): bigint => maxStaleness / 2n;
/** Core counts funding in K units: 1/10,000 of a price unit (`K_SCALE`); `FUND_DEN_K = POS_SCALE * SLOTS_PER_8H / K_SCALE`. */
export const K_SCALE = 10_000n, FUND_DEN_K = 7_200_000n;
/** Mirror of the Lean `minFundDtOk` (the range InitRelay mode 1 accepts). */
export const minFundDtOk = (minFundDt: bigint, maxStaleness: bigint): boolean => minFundDt >= 1n && minFundDt <= maxStaleness / 2n;
/** Hold rule and price plan: see `pricePlan` below. Theorems `trk_gate_run_bound` (spec §Theorems T1R) and `gate_halved_tracking_held` (spec §Theorems G10). */
/** The outer hold window (Lean `holdDtOf` / `holdDtNat`): `maxStaleness - max(1, maxStaleness / 8)`. The launcher's relay class reads
 *  this (`holdHorizonU`); the relay's own hold horizon is `holdSlots`. */
export const holdWindowSlots = (maxStaleness: bigint): bigint => { const w = maxStaleness / 8n < 1n ? 1n : maxStaleness / 8n; return maxStaleness > w ? maxStaleness - w : 0n; };
/** Bad-source tolerance (Lean `HOLD_TOL_SLOTS`): 300 slots. */
export const HOLD_TOL_SLOTS = 300n;
/** Crank hold horizon (Lean `holdHznOf`, L9 `holdHznOf_eq`; G2h `relay_heartbeat_window_hzn`). Its tolerance theorem is `hold_tolerance` (spec §Theorems G16). */
export const holdSlots = (maxStaleness: bigint): bigint => {
  const w8 = maxStaleness / 8n < 1n ? 1n : maxStaleness / 8n, h = maxStaleness / 2n, t = h < HOLD_TOL_SLOTS ? h : HOLD_TOL_SLOTS, w = w8 < t ? t : w8;
  return maxStaleness > w ? maxStaleness - w : 0n;
};
/** Mirror of Lean `pCapNat` (the time term `maxFundDelta`, K units over `dt` slots). Core's per-update cap: spec §Price-move budget interaction. */
export const coreFundCapUnits = (oldP: bigint, maxFundE6: bigint, dt: bigint): bigint => (oldP * maxFundE6 * (dt < 720_000n ? dt : 720_000n)) / FUND_DEN_K;
/** `G` is `ceil(FUND_CARRY_DEN / (oldP * maxFundE6))`, and 0 when `oldP * maxFundE6` is 0. Theorems: `pCap_zero_below_G`, `pCap_unfundable` (see `fundingRegime`). */
export const fundingGapSlots = (oldP: bigint, maxFundE6: bigint): bigint => {
  const d = oldP * maxFundE6; return d === 0n ? 0n : (FUND_CARRY_DEN + d - 1n) / d;
};
/** Core Op 4 (NewPrice.lean `withinBudget`): what a price may move `dt` slots after the last one, in bps. In the very next slot only half of
 *  `maxMoveBps`, rounded down before the division (Lean `OldOracle.stepBps`). */
export const stepBps = (maxMoveBps: bigint, dt: bigint): bigint => (dt === 1n && maxMoveBps > 1n ? maxMoveBps >> 1n : maxMoveBps);
/** The same in price units at mark `oldP` (the `maxAllowed` of `pricePlan`). */
export const maxAllowedAt = (oldP: bigint, maxMoveBps: bigint, dt: bigint): bigint => (oldP * stepBps(maxMoveBps, dt)) / 10_000n;
/** Mirror of Lean `HOLD_UNITS_NAT` (gate exemption, `gateExempt`). The hold rule is `crankHoldsU` (L6), with `holdAllowed`, `farTrack` and `gateRefusesU` (L1). */
export const HOLD_UNITS = 256n; // K units
/** The hold distance in bp of the mark (Lean `HOLD_DIST_BPS`); `holdDistAtoms(oldP)` is the distance the hold-distance rule uses
 *  (`farTrack`; Lean G15 `crankHolds_near`, spec §Theorems G15). */
export const HOLD_DIST_BPS = 5n;
/** The hold distance in atoms at mark `oldP`: ceil(oldP * 5 / 1e4) (Lean `mulDiv64Ceil oldP HOLD_DIST_BPS BPS_DEN`). */
export const holdDistAtoms = (oldP: bigint): bigint => (oldP * HOLD_DIST_BPS + 9_999n) / 10_000n;
/** Lean `nearU`: the target is less than the hold distance from the mark. */
export const holdAllowed = (oldP: bigint, dist: bigint): boolean => dist < holdDistAtoms(oldP);
/** Mirror of Lean `farTrackU` (L10 `farTrackU_eq`). The cost of a held slot: `far_hold_cost` (spec §Theorems far_hold_cost). Named rows: spec §Named-row facts. */
export const farTrack = (oldP: bigint, dist: bigint, maxAllowed: bigint, maxFull: bigint, halved: boolean, trackLim: boolean): boolean => {
  const h = holdDistAtoms(oldP); return halved && trackLim && 2n * maxAllowed < maxFull && maxAllowed < h && h + maxFull < dist;
};
/** Mirror of Lean `unitsCeil`: the whole price units that hold `k` K units. */
export const unitsCeil = (k: bigint): bigint => (k + K_SCALE - 1n) / K_SCALE;
/** Mirror of Lean `reserveOfU` (price units). */
export const reserveOf = (pCap: bigint, owedWhole: bigint, maxAllowed: bigint): bigint => { const r = pCap < owedWhole ? pCap : owedWhole, h = maxAllowed / 2n; return r < h ? r : h; };
/** Mirror of Lean `pricePlanU` (non-empty market): one crank's price plan (reserve, room, lag budget, hold threshold, step), in price units.
 *  `pCap` and `owedWhole` are K units, rounded up here as `handleCrank` does.
 *  Gate rules: G7 `gate_tracking_lands`; G15 `crankHolds_near` (spec §Theorems G15).
 *  Run-model theorems: `trk_hold_dist_bound` (spec §Theorems T1H); `relay_vs_core_alone` (spec §Theorems T1H-C); `trk_gate_run_bound` (spec §Theorems T1R).
 *  Named rows: spec §Named-row facts. */
export function pricePlan(oldP: bigint, dist: bigint, maxAllowed: bigint, pCap: bigint, owedWhole: bigint, halved: boolean, maxFull?: bigint) {
  const holdCap = (oldP * HOLD_DIST_BPS + 9_999n) / 10_000n, half = maxAllowed / 2n, lc = holdCap < half ? holdCap : half;
  const r0 = reserveOf(unitsCeil(pCap), unitsCeil(owedWhole), maxAllowed), reserve = dist > maxAllowed + lc ? 0n : (r0 < maxAllowed + lc - dist ? r0 : maxAllowed + lc - dist);
  const room = maxAllowed > reserve ? maxAllowed - reserve : 0n, thr = halved ? room : (holdCap < room ? holdCap : room);
  // `near` includes the far tracking hold (`farTrack`) when the caller passes Core's full clamp `maxFull`, and the slot with no room at
  // all: at the halved rate with `maxAllowed` 0 the program holds before it plans (FeedRelay.lean `handleCrank`; non-empty market)
  const far = maxFull !== undefined && farTrack(oldP, dist, maxAllowed, maxFull, halved, dist >= thr);
  return { reserve, room, lagBudget: lc, holdThreshold: thr, trackLim: dist >= thr, step: dist < room ? dist : room, near: (halved && maxAllowed === 0n) || dist < holdCap || far };
}
/** Funding regimes: the branches of this function, by `G = fundingGapSlots`, `holdSlots` and `maxStaleness`.
 *  Allow-listed facts: spec §Funding-claim allow-list.
 *  [FC-1] `pCap_zero_below_G`: if `dt * (oldP * mf) < FUND_DEN_NAT`, then `pCapNat oldP mf dt = 0`.
 *  [FC-2] `pCap_unfundable`: if `maxStal * (oldP * mf) < FUND_DEN_NAT`, then `∀ dt, dt ≤ maxStal → pCapNat oldP mf dt = 0`.
 *  The label "pays" is the branch `G = 1`; it is a label of the branch, not a statement of what a market is paid.
 *  Unpaid units of a landing on the full reserve: `held_landing_grow` (spec §Theorems R2).
 *  Funding of named rows: spec §Named-row facts. A launcher / UI should show the regime, and for "held" `fundingTrendLimitBps`. */
export function fundingRegime(oldP: bigint, maxFundE6: bigint, maxStaleness: bigint): "pays" | "held" | "residual" | "unfundable" {
  const g = fundingGapSlots(oldP, maxFundE6);
  if (g === 1n) return "pays";
  if (coreFundCapUnits(oldP, maxFundE6, holdSlots(maxStaleness)) > 0n) return "held";
  return coreFundCapUnits(oldP, maxFundE6, maxStaleness) > 0n ? "residual" : "unfundable";
}
/** `maxMoveBps / G` in bps per slot, with `G` from `fundingGapSlots`; 0 when `G` is 0. */
export const fundingTrendLimitBps = (maxMoveBps: bigint, g: bigint): number => (g === 0n ? 0 : Number(maxMoveBps) / Number(g));
/** The price-priority flag `g > 1 && maxMoveBps / g < 1` (meant for the "held" band of `fundingRegime`; the function does not check the band). */
export const fundingTrackingPriority = (oldP: bigint, maxFundE6: bigint, maxMoveBps: bigint): boolean => {
  const g = fundingGapSlots(oldP, maxFundE6); return g > 1n && fundingTrendLimitBps(maxMoveBps, g) < 1;
};
/** `floor(slots / holdSlots)`, 0 when `holdSlots` is 0. Related theorem: `holdover_count_le` (R-COUNT). */
export const fundingHeartbeatLandings = (slots: bigint, maxStaleness: bigint): bigint => { const h = holdSlots(maxStaleness); return h === 0n ? 0n : slots / h; };
/** Funding carry denominator (Core `FUND_DEN_K`): `fundCarry / FUND_CARRY_DEN` is the whole K units, `fundCarry % FUND_CARRY_DEN` the fraction. */
export const FUND_CARRY_DEN = FUND_DEN_K;
export const FEED_SIZE = 32;
export const RELAY_SEED = Buffer.from("frly");
export const SOURCE_PYTH_V2 = 1;
/** Chainlink / Switchboard: refused by RegisterSource and InitRelay (notPinnable 981) since fix round 4, like launcher v8. Kept only so tests can name them. */
export const SOURCE_CHAINLINK = 2;
export const SOURCE_SWITCHBOARD = 3;
/** A feed of our PushFeed program: tokens without a Pyth feed ("user markets"). Not in the root's list; the root names the program and the pusher set (`setPush`). */
export const SOURCE_PUSH = 4;
/** What a relay with `SOURCE_PUSH` asks of its market (Lean `userTermsU`) and of its own numbers. `maxMoveBps` is also the marker by which the RiskController knows such a market. */
export const USER_MARKET = { maxMoveBps: 90n, minImBps: 2000n, minMmBps: 1000n, minStaleness: 1500n, maxStaleness: 9000n, maxFund8hBps: 100n,
  relay: { sourceType: SOURCE_PUSH, mode: 1, maxSourceAge: 150n, maxConfBps: 200n, ewmaAlphaBps: 0n, ewmaMaxDevBps: 0n } } as const;
export const userTermsOk = (t: { maxMoveBps: bigint; imBps: bigint; mmBps: bigint; maxStaleness: bigint; fundingCfg: bigint }): boolean =>
  t.maxMoveBps === USER_MARKET.maxMoveBps && t.imBps >= USER_MARKET.minImBps && t.mmBps >= USER_MARKET.minMmBps && t.maxStaleness >= USER_MARKET.minStaleness &&
  t.maxStaleness <= USER_MARKET.maxStaleness && ((t.fundingCfg >> 32n) & 0xffffn) <= USER_MARKET.maxFund8hBps;
/** The largest `maxOi` (contract atoms) that a market may have at the feed's limited price and cap. */
export const userMaxOi = (capUsd: bigint, limPrice: bigint): bigint => (limPrice === 0n ? 0n : (capUsd * 1_000_000n) / limPrice);
/** The source type that RegisterSource, Push and the launcher's Activate accept. */
export const relayAcceptsType = (t: number): boolean => t === SOURCE_PYTH_V2;
/** Relay root (fix round 3): canonical PDA ["frrt"] of the relay program, 10,048 B, up to 55 source entries of 176 B, then the address of our RiskController. */
export const ROOT_SEED = Buffer.from("frrt");
export const ROOT_SIZE = 10_048;
export const ROOT_MAX = 55;
/** (128 + 10,048) * 3480 * 2: the rent-exempt minimum of the relay root (FeedRelay.lean `ROOT_RENT`). */
export const ROOT_RENT = 70_824_960n;
export const deriveRelayRoot = (relayProgram: PublicKey): [PublicKey, number] => PublicKey.findProgramAddressSync([ROOT_SEED], relayProgram);
const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const programDataOf = (prog: PublicKey): PublicKey => PublicKey.findProgramAddressSync([prog.toBuffer()], BPF_UPGRADEABLE)[0];
/** Pyth push-oracle price-feed PDA [shard u16 LE, feed_id] (Toly percolator-cli src/lean/pyth.ts:62-66; same as client/launcher.ts). */
export function derivePushFeed(pushProg: PublicKey, shard: number, feedId: Buffer): [PublicKey, number] {
  const sh = pack(...le16(shard));
  return PublicKey.findProgramAddressSync([sh, feedId], pushProg);
}
export const RERR = {
  progMismatch: 960, halted: 961, notGuardian: 962, badParams: 963, sourceMismatch: 964, wideConf: 965,
  feedMismatch: 966, badPda: 967, cfgMismatch: 968, marketMismatch: 969, wrongMode: 970, tooSoon: 971,
  notActive: 972, badSource: 973,
  // fix round 3 (source identity)
  notRegistrar: 974, badRoot: 975, notRegistered: 976, sourceRetired: 977, sourceDrift: 978, notPushFeed: 979, notUpgradeAuth: 980,
  // fix round 4 (Chainlink / Switchboard cannot be pinned: Pyth push feeds only, like launcher v8)
  notPinnable: 981,
  /** user markets (source type 4) */ userTerms: 982, oiCap: 983,
} as const;
/** Toly's OracleAdapter error codes (Oracle/Impl/Formats.lean); `parseOracleFeed` raises 300, 302, 304 and 305 (301 is the adapter crank's own, not raised through the relay). */
export const OERR = { feedStale: 300, feedWideConf: 301, feedMismatch: 302, badFeedFormat: 304, badFeedId: 305 } as const;

/** PDA `["frly", cfg]` of the relay program (mode 1: the market's oracleAuth). */
export function deriveRelayPda(relayProgram: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([RELAY_SEED, cfg.toBuffer()], relayProgram);
}

export interface InitRelayParams {
  sourceType: number; mode: 0 | 1; maxSourceAge: bigint; maxConfBps: bigint; feedId?: Buffer;
  pdaBump?: number; ewmaAlphaBps?: bigint; ewmaMaxDevBps?: bigint; multBps?: bigint; minFundDt?: bigint;
  /** v2: index of the source's entry in the relay root (RegisterSource order). */
  rootIdx?: number;
}

/** Op 0. mode 0: `feedOrMarket` is the fresh 32 B FEED (signs, writable); mode 1: the Core market whose oracleAuth is the relay PDA (read only).
 *  `params.pdaBump` defaults to that PDA's bump.
 *  v2: account 5 is the relay root (derived from the program id unless given); `params.rootIdx` is the source's root entry. */
export function initRelay(rp: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; source: PublicKey; guardian: PublicKey; feedOrMarket: PublicKey; params: InitRelayParams; root?: PublicKey;
}) {
  const p = a.params;
  if (p.feedId && p.feedId.length !== 32) throw new Error("feedId must be 32 bytes");
  // mode 1: the program checks the bump against PDA ["frly", cfg], the market's oracleAuth
  const bump = p.pdaBump ?? (p.mode === 1 ? deriveRelayPda(rp, a.cfg)[1] : 0);
  const d = pack({ u8: 0 }, { u8: p.sourceType }, { u8: p.mode }, { u8: bump }, { zero: 4 }, { u64: p.maxSourceAge }, { u64: p.maxConfBps },
    { bytes: p.feedId ?? new Uint8Array(32) }, { u64: p.ewmaAlphaBps ?? 0n }, { u64: p.ewmaMaxDevBps ?? 0n }, { u64: p.multBps ?? 0n },
    { u64: p.minFundDt ?? DEFAULT_MIN_FUND_DT }, { u8: p.rootIdx ?? 0 }, { zero: 7 });
  return new TransactionInstruction({ programId: rp,
    keys: [w(a.cfg, true), r(a.percolator), r(a.source), r(a.guardian), p.mode === 0 ? w(a.feedOrMarket, true) : r(a.feedOrMarket), r(a.root ?? deriveRelayRoot(rp)[0])], data: d });
}

/** Op 1 (mode 0, permissionless). v2: account 3 is the relay root. */
export function push(rp: PublicKey, a: { cfg: PublicKey; feed: PublicKey; source: PublicKey; root?: PublicKey }) {
  return new TransactionInstruction({ programId: rp, keys: [w(a.cfg), w(a.feed), r(a.source), r(a.root ?? deriveRelayRoot(rp)[0])], data: Buffer.from([1]) });
}

/** Op 2 (guardian only). */
export function setHalt(rp: PublicKey, a: { cfg: PublicKey; guardian: PublicKey; halt: boolean }) {
  return new TransactionInstruction({ programId: rp, keys: [w(a.cfg), r(a.guardian, true)], data: Buffer.from([2, a.halt ? 1 : 0]) });
}

/** Op 3 (mode 1, permissionless): price + premium funding CPI into Core UpdateOracle. v2: account 5 is the relay root.
 *  A crank on a market that is not ACTIVE (Core Op 14 WINDDOWN, ...) is a hold only after the earlier checks pass: account, cfg (968), source type (981), mode,
 *  halted (961), program (960), market and PDA checks fail the crank first (FR:2494-2522), then the status hold (FR:2525): success, no CPI, nothing written (`EVT_HOLD` with target 0 and the market status, see
 *  `holdNotActive`). So a bundled [crank, close] after halt-then-WINDDOWN fails, and a close alone works. A crank the gate refuses is a hold: no Core call, only the EWMA is written (once per slot, `ewmaTag`); `crankCount` and
 *  Core's `lastOracleSlot` are left as they are (see `crankLanded`). On an ACTIVE market whose source passes the checks, a crank in a slot where Core already
 *  took an update (dt = 0) is a hold. Failures include: the checks above, Toly's parser (e.g. stale 300), 975-978 (root / identity), 973, wide confidence 965,
 *  and any refusal by Core's UpdateOracle (spec §Instructions, op 3).
 *  **On a market with `SOURCE_PUSH` pass `pool`** (its RiskController config and the pool's portfolio; an `orders.Pool` fits): once the market has had positions the crank is refused
 *  without them (984). While the pool is at its stop the mark does not move further against it (`orders.markWaits`): the crank succeeds and the mark stays. Send `orders.look(pool)` right before it, in the same transaction: if somebody has
 *  cut the pool's position in Core past the controller, the mark waits for that look (`orders.needsLook`). */
export function crank(rp: PublicKey, a: { cfg: PublicKey; market: PublicKey; source: PublicKey; relayPda: PublicKey; percolator: PublicKey; root?: PublicKey; pool?: { cfg: PublicKey; lpPortfolio: PublicKey } }) {
  return new TransactionInstruction({ programId: rp,
    keys: [w(a.cfg), w(a.market), r(a.source), r(a.relayPda), r(a.percolator), r(a.root ?? deriveRelayRoot(rp)[0]), ...(a.pool ? [r(a.pool.cfg), r(a.pool.lpPortfolio)] : [])], data: Buffer.from([3]) });
}

/** Op 4 (InitRoot; `ownerChainlink` and `ownerSwitchboard` are today `pushProg` and `pushSet`): creates THE relay root PDA ["frrt"] (an address that already holds lamports: Allocate in one call, Assign and initialise in the next); `authority` must be the relay program's upgrade authority and sign.
 *  A zero owner disables that source type; a zero `pythPushProg` disables Pyth. To create it, send `initRootIxs`: one `initRoot` alone does
 *  not do it when somebody has sent lamports to the address. */
export function initRoot(rp: PublicKey, a: { authority: PublicKey; registrar: PublicKey; pythPushProg?: PublicKey; ownerPyth?: PublicKey; ownerChainlink?: PublicKey; ownerSwitchboard?: PublicKey; root?: PublicKey; programData?: PublicKey }) {
  const d = Buffer.alloc(168); d.writeUInt8(4, 0);
  a.registrar.toBuffer().copy(d, 8);
  (a.pythPushProg ?? PublicKey.default).toBuffer().copy(d, 40);
  (a.ownerPyth ?? PublicKey.default).toBuffer().copy(d, 72);
  (a.ownerChainlink ?? PublicKey.default).toBuffer().copy(d, 104);
  (a.ownerSwitchboard ?? PublicKey.default).toBuffer().copy(d, 136);
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), w(a.authority, true), r(SystemProgram.programId), r(rp), r(a.programData ?? programDataOf(rp))], data: d });
}

/** The relay root in one transaction, also when the address already holds lamports (anybody can send some there): the authority brings it to
 *  `ROOT_RENT`, then two `initRoot` calls (Allocate; Assign and initialise). `rootLamports` = what the address holds now, if known: only the
 *  rest is transferred. With the default 0 the full rent is transferred, so it also lands when lamports arrive before it does. */
export function initRootIxs(rp: PublicKey, a: Parameters<typeof initRoot>[1], rootLamports = 0n): TransactionInstruction[] {
  // (the balance is a node's word: one below nothing is refused, else more than the rent would leave the authority)
  if (rootLamports < 0n) throw new Error(`the node says that the relay root's address holds ${rootLamports} lamports: ask another node`);
  const ix = initRoot(rp, a), missing = ROOT_RENT - rootLamports;
  return [...(missing > 0n ? [SystemProgram.transfer({ fromPubkey: a.authority, toPubkey: a.root ?? deriveRelayRoot(rp)[0], lamports: Number(missing) })] : []), ix, ix];
}

/** Op 5 (RegisterSource): the registrar adds one exact source account. Pyth: `shard` + `bump` of its push-oracle PDA. */
export function registerSource(rp: PublicKey, a: { registrar: PublicKey; source: PublicKey; sourceType: number; shard?: number; bump?: number; root?: PublicKey }) {
  const d = pack({ u8: 5 }, { u8: a.sourceType }, ...le16(a.shard ?? 0), { u8: a.bump ?? 0 });
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), r(a.registrar, true), r(a.source)], data: d });
}

/** Op 6 (RetireSource): the registrar retires root entry `idx` for good. */
export function retireSource(rp: PublicKey, a: { registrar: PublicKey; idx: number; root?: PublicKey }) {
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), r(a.registrar, true)], data: pack({ u8: 6 }, { u8: a.idx }) });
}

/** Op 7 (SetPush): the registrar names the PushFeed program and the pusher set for new relays of source type 4. Existing relays keep theirs. */
export function setPush(rp: PublicKey, a: { registrar: PublicKey; pushProg: PublicKey; pushSet: PublicKey; root?: PublicKey }) {
  const d = pack({ u8: 7 }, { zero: 7 }, { key: a.pushProg }, { key: a.pushSet });
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), r(a.registrar, true)], data: d });
}

/** Op 8 (SetControl): the registrar names our RiskController, once and for all. Before that no market of `SOURCE_PUSH` can be made and none with positions can be cranked. */
export function setControl(rp: PublicKey, a: { registrar: PublicKey; control: PublicKey; root?: PublicKey }) {
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), r(a.registrar, true)], data: pack({ u8: 8 }, { zero: 7 }, { key: a.control }) });
}

/** Relay root (RootOff / EntOff in FeedRelay.lean). */
export function parseRelayRoot(b: Buffer) {
  if (b.length !== ROOT_SIZE || b.readUInt32LE(0) !== 0x54525246) throw new Error("not a relay root");
  const count = Number(b.readBigUInt64LE(8));
  if (count > ROOT_MAX) throw new Error(`relay root count ${count} out of range (at most ${ROOT_MAX})`);
  const entries = Array.from({ length: count }, (_, i) => { const e = 192 + i * 176;
    return { feedAccount: pk(b, e), feedOwner: pk(b, e + 32), feedId: b.subarray(e + 64, e + 96), ctl1: b.subarray(e + 96, e + 128), ctl2: b.subarray(e + 128, e + 160),
      feedType: b[e + 160], status: b[e + 161], shard: b.readUInt16LE(e + 162), regSlot: b.readBigUInt64LE(e + 168) }; });
  return { version: b[4], bump: b[5], count, registrar: pk(b, 16), pythPushProg: pk(b, 48), ownerPyth: pk(b, 80), ownerChainlink: pk(b, 112), ownerSwitchboard: pk(b, 144), /** the same bytes, as they are used */ pushProg: pk(b, 112), pushSet: pk(b, 144), /** our RiskController (`setControl`) */ control: pk(b, 9872), entries };
}

const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
/** Crank event ids in the program log (`log64`): a crank that calls Core logs `EVT_CRANK` (123), a held one `EVT_HOLD` (127, fix round 7). */
export const EVT_CRANK = 123n;
export const EVT_HOLD = 127n;
/** Fix round 9: an `EVT_HOLD` log with target 0 is the not-ACTIVE hold (a live hold has target > 0 since the source price must be positive). */
export const holdNotActive = (log: readonly bigint[]): boolean => log.length >= 5 && log[0] === EVT_HOLD && log[1] === 0n;
/** The mark of a user's market waits: its pool is at its stop, and its winners are closed first (`orders.closeWinner`, `settleClose`). Logged with the price that it would go to. */
export const EVT_WAIT = 129n;
/** Whether a crank executed: the cfg's `crankCount` grew (a hold leaves it unchanged). */
export const crankLanded = (before: { crankCount: bigint }, after: { crankCount: bigint }): boolean => after.crankCount > before.crankCount;
/** Toly's `ewmaBlendU64` (OracleAdapter.lean:386-399 @ d8dee78): move `prev` toward `spot` by `ceil(|spot - prev| * alpha / 1e4)`, never past it. */
export function ewmaBlend(prev: bigint, spot: bigint, alphaBps: bigint): bigint {
  if (prev === 0n || alphaBps === 0n || alphaBps >= 10_000n) return spot;
  const d = spot > prev ? spot - prev : prev - spot, st = (d * alphaBps + 9_999n) / 10_000n, m = st < d ? st : d;
  return spot > prev ? prev + m : prev - m;
}
/** The relay's `smoothSource` (FeedRelay.lean) for the first crank in a slot: outlier clamp by `maxDevBps` around the previous EWMA (ceil), then `ewmaBlend`; alpha 0 = the raw source.
 *  A later crank in the same slot reuses the stored EWMA (`ewmaTag`), which this mirror does not model. */
export function smoothSource(prev: bigint, raw: bigint, alphaBps: bigint, maxDevBps: bigint): bigint {
  if (alphaBps === 0n) return raw;
  let c = raw;
  if (maxDevBps > 0n && prev > 0n) {
    const md = (prev * maxDevBps + 9_999n) / 10_000n;
    if (raw > prev) c = raw - prev > md ? prev + md : raw; else c = prev - raw > md ? (prev > md ? prev - md : 1n) : raw;
  }
  return ewmaBlend(prev, c, alphaBps);
}
/** Mirror of the EWMA lag term of Lean `ewma_step`, `trk_raw_bound` (spec §Theorems E1, T1S). */
export const ewmaLagAtoms = (alphaBps: bigint, v: bigint): bigint => (alphaBps === 0n || alphaBps >= 10_000n ? 0n : ((10_000n - alphaBps) * v + alphaBps - 1n) / alphaBps);
export function parseRelayCfg(b: Buffer) {
  if (b.length !== RELAY_CFG_SIZE || b.readUInt32LE(0) !== 0x594c5246) throw new Error("not a RelayCfg");
  return { version: b[4], sourceType: b[5], mode: b[6], halt: b[7], percolator: pk(b, 8), /** mode 0: the feed that it writes; mode 1: the market's dex, zero in a relay from before that */ feed: pk(b, 40),
    sourceAccount: pk(b, 72), sourceOwner: pk(b, 104), sourceFeedId: b.subarray(136, 168), guardian: pk(b, 168),
    maxSourceAge: u64(b, 200), maxConfBps: u64(b, 208), lastPushSlot: u64(b, 216), pushCount: u64(b, 224),
    market: pk(b, 232), marketId: u64(b, 264), pdaBump: b[272], ewmaAlphaBps: u64(b, 280), ewmaMaxDevBps: u64(b, 288),
    ewmaPrice: u64(b, 296), multBps: u64(b, 304), minFundDt: u64(b, 312), crankCount: u64(b, 320), /** running total, K units (1/10,000 price unit) */ cumFundK: u64(b, 328),
    /** mode 1: the carry numerator over `FUND_CARRY_DEN` (fix round 2) and its direction (`carrySign`). */
    fundCarry: u64(b, 336), carrySign: b[344], /** v2: the source's relay-root entry */ rootIdx: b[346],
    /** `SOURCE_PUSH`: the slot of the crank that paid last, what was left then, and which agreement it was (`paceRoom`) */ paceSlot: u64(b, 216), paceLeft: u64(b, 224), paceAgg: b.readUInt32LE(276),
    /** fix round 7: low 32 bits of (slot + 1) of the slot whose crank last blended the EWMA (0 = none) */ ewmaTag: b.readUInt32LE(348) };
}
/**
 * How far the mark of a user's market may go at a crank in slot `now`, in price units (Lean `paidNow`, `paceRoomU`): when the feed's `aggCount` says that the pushers have agreed anew since the last payment, a 1500th for each slot since the
 * crank that paid last, 25 of them at most.
 */
export const paceRoom = (c: { paceSlot: bigint; paceLeft: bigint; paceAgg: number }, mark: bigint, feed: { aggCount: bigint }, now: bigint): bigint => { const d = Number(BigInt.asUintN(32, feed.aggCount)) !== c.paceAgg && now > c.paceSlot ? now - c.paceSlot : 0n, got = c.paceLeft + mark * (d < 25n ? d : 25n), most = mark * 25n + 1500n; return (got < most ? got : most) / 1500n; };
/** Toly's Custom FEED (OracleAdapter.lean FeedOff): magic "FEED"@0, price@8, conf@16, publishSlot@24. */
export function parseFeed(b: Buffer) {
  if (b.length !== FEED_SIZE || b.readUInt32LE(0) !== 0x44454546) throw new Error("not a FEED");
  return { price: u64(b, 8), conf: u64(b, 16), publishSlot: u64(b, 24) };
}
