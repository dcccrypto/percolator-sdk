/**
 * Client for Companions.FeedRelay (percolator_feed_relay.so): instruction builders + account parsers.
 * Account orders and data layouts mirror Companions/FeedRelay.lean (CfgOff, InitIx).
 */
import { PublicKey, TransactionInstruction, AccountMeta, SystemProgram } from "@solana/web3.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });

export const RELAY_CFG_SIZE = 352;
/** cfg version written by InitRelay (2 = identity-pinned source, fix round 3; 3 = Pyth-only, fix round 5); Push / SetHalt / Crank refuse any other
 *  version, so a cfg an earlier build created (which may name Chainlink / Switchboard) is never served. Consumers (LTV, launcher) must require 3. */
export const RELAY_VERSION = 3;
/** `InitRelay` (mode 1) refuses a market whose Core `maxMoveBps` is below this (fix round 5; the launcher's `CANON_MIN_MOVE_BPS`). */
export const MIN_MOVE_BPS = 2n;
/** Spec default for `minFundDt` (slots between price-unchanged cranks). InitRelay (mode 1) requires `1 <= minFundDt <= maxStaleness / 2`
 *  (`minFundDtOk`, councils lean-feedrelay-r1 #2 / r2 #1). Launcher v7/v8 does not call minFundDtOk: it checks `minFundDt in [1, 600]` and
 *  `2 * minFundDt <= maxStaleness` at Activate (the same bound, plus its own 600 cap; Lean `minFundDtOk_eq_launcher`). */
export const DEFAULT_MIN_FUND_DT = 10n;
/** Largest `minFundDt` InitRelay accepts for a Core market with this `maxStaleness` (so a flat source can always be kept fresh). */
export const maxMinFundDt = (maxStaleness: bigint): bigint => maxStaleness / 2n;
/** `minFundDtOk` mirror: the range InitRelay (mode 1) accepts. */
export const minFundDtOk = (minFundDt: bigint, maxStaleness: bigint): boolean => minFundDt >= 1n && minFundDt <= maxStaleness / 2n;
/** Fix round 4 (council r4 #2): a crank at dt = 1 (Core halves the price-move budget to `maxMove >>> 1`) is held unless Core's per-update cap pays
 *  all its new whole funding units, and (round 7, council r7 #4) whenever its source is at least one HALF-clamp room away: it lands one slot
 *  later with the full clamp (see `pricePlan`; theorem T1R `trk_gate_run_bound`, G10: spec §Theorems). At rate = cap the hold is the steady state:
 *  (round 5: most every-slot attempts were refused at rate = cap; round 6 ends a hold as soon as the source is one reserved step away).
 *  Fix round 5 (council r5 #1): the price step leaves room for the funding (the relay pulls the target back by `min(pCap, owedWhole)` atoms), so the
 *  landing crank pays what Core's cap allows instead of being starved by a full-clamp price step. Fix round 8 (council r8 #2): that reserve is cut
 *  by the lag budget `min(5 bp, clamp / 2)` (`pricePlan`), and is 0 once the source is further than the clamp + that
 *  budget (the price then takes Core's whole budget, as Core alone; the units carry up to `capHold`, the rest is dropped): `pricePlan`. */
/** The OUTER hold window (fix round 3, Lean `holdDtOf` / `holdDtNat`): `maxStaleness - max(1, maxStaleness / 8)`. The launcher's relay class reads
 *  this (`holdHorizonU`); since fix round 9 the relay stops holding earlier (`holdSlots`), so it is an upper bound. */
export const holdWindowSlots = (maxStaleness: bigint): bigint => { const w = maxStaleness / 8n < 1n ? 1n : maxStaleness / 8n; return maxStaleness > w ? maxStaleness - w : 0n; };
/** Bad-source tolerance the hold leaves (fix round 9, Lean `HOLD_TOL_SLOTS`): 300 slots = 120 s at 0.4 s slots, the launcher's relay grace. */
export const HOLD_TOL_SLOTS = 300n;
/** Crank hold horizon (Lean `holdHznOf`): at a gap of `maxStaleness - max(max(1, maxStaleness / 8), min(maxStaleness / 2, 300))` slots or
 *  more after the last oracle update the gate does not hold a crank (G2h `relay_heartbeat_window_hzn`, L9 `holdHznOf_eq`); the tolerance theorem
 *  is G16 `hold_tolerance` (spec §Theorems G16). Cost: Core pays a whole unit only on a gap >= G slots (`fundingGapSlots`), so a
 *  market with G between this horizon and the old window collects 0 (sim HZ2/HZ3; `fundingRegime` "residual"). Horizons: 150 (ms 300),
 *  300 (ms 600), 1200 (ms 1500). */
export const holdSlots = (maxStaleness: bigint): bigint => {
  const w8 = maxStaleness / 8n < 1n ? 1n : maxStaleness / 8n, h = maxStaleness / 2n, t = h < HOLD_TOL_SLOTS ? h : HOLD_TOL_SLOTS, w = w8 < t ? t : w8;
  return maxStaleness > w ? maxStaleness - w : 0n;
};
/** Core's per-update funding cap in whole units over `dt` slots: floor(oldP * maxFundE6 * min(dt, 720000) / (1e6 * 72000)). */
export const coreFundCapUnits = (oldP: bigint, maxFundE6: bigint, dt: bigint): bigint => (oldP * maxFundE6 * (dt < 720_000n ? dt : 720_000n)) / (1_000_000n * 72_000n);
/** Slots Core needs to pay ONE whole funding unit at this price and funding cap: `G = ceil(DEN / (oldP * maxFundE6))` (0 when the cap is 0). Core's per-update
 *  cap is `floor(oldP * maxFundE6 * dt / DEN)`, so it pays a unit only on a gap of at least G slots (and only if the price step left move budget). */
export const fundingGapSlots = (oldP: bigint, maxFundE6: bigint): bigint => {
  const d = oldP * maxFundE6; return d === 0n ? 0n : (FUND_CARRY_DEN + d - 1n) / d;
};
/** Gate (Lean `gateRefusesU`, L1): no cap hold once Core's cap over the gap is `HOLD_UNITS` whole units or more (`gateExempt`). The whole
 *  hold rule is `crankHoldsU` (L6): dt = 0, or the target near the mark (`holdAllowed`) or the far tracking hold (`farTrack`), and the gate
 *  refuses. What that gives for the mark is stated at `pricePlan` below. */
export const HOLD_UNITS = 256n;
/** The hold distance in bp of the mark (Lean `HOLD_DIST_BPS`): `holdDistAtoms(oldP)` (ceil 5 bp; 10 bp at 1000 atoms) is the distance the hold-distance
 *  rule uses (`farTrack`; Lean G15 `crankHolds_near`, spec §Theorems G15). */
export const HOLD_DIST_BPS = 5n;
/** The hold distance in atoms at mark `oldP`: ceil(oldP * 5 / 1e4) (Lean `mulDiv64Ceil oldP HOLD_DIST_BPS BPS_DEN`). */
export const holdDistAtoms = (oldP: bigint): bigint => (oldP * HOLD_DIST_BPS + 9_999n) / 10_000n;
/** Lean `nearU`: the target is less than the hold distance from the mark (with `farTrack`, the `near` condition of a hold at dt >= 1). */
export const holdAllowed = (oldP: bigint, dist: bigint): boolean => dist < holdDistAtoms(oldP);
/** Lean `farTrackU` (L10): a halved (dt = 1) tracking-limited crank may be held (it lands a slot later with Core's FULL clamp) when the
 *  target is beyond the hold distance plus one full clamp (`holdCap + maxFull < dist`), where `2 maxAllowed < maxFull` and
 *  `maxAllowed < holdCap`. What a held slot costs: `far_hold_cost` (spec §Theorems). Not claimed: spec §Named-row facts. `maxAllowed` = the
 *  halved budget. */
export const farTrack = (oldP: bigint, dist: bigint, maxAllowed: bigint, maxFull: bigint, halved: boolean, trackLim: boolean): boolean => {
  const h = holdDistAtoms(oldP); return halved && trackLim && 2n * maxAllowed < maxFull && maxAllowed < h && h + maxFull < dist;
};
/** Lean `reserveOfU`: the funding reserve before the round-8 cut, min(pCap, owedWhole, maxAllowed / 2). */
export const reserveOf = (pCap: bigint, owedWhole: bigint, maxAllowed: bigint): bigint => { const r = pCap < owedWhole ? pCap : owedWhole, h = maxAllowed / 2n; return r < h ? r : h; };
/** Fix round 8, Lean `pricePlanU` (non-empty market): one crank's price plan at source distance `dist` from the mark `oldP`, Core's budget
 *  `maxAllowed` (halved at dt = 1), Core's cap `pCap` and the owed whole units. `holdCap = ceil(oldP * 5 bp)`, lag budget `lc = min(holdCap, maxAllowed / 2)`;
 *  `reserve` = 0 beyond `maxAllowed + lc`, else min(reserveOf, maxAllowed + lc - dist); `step` = min(dist, maxAllowed - reserve); `trackLim` = dist >= the hold threshold (halved: the reserved room; else min(holdCap, room)).
 *  The gate rules G7 `gate_tracking_lands` and G15 `crankHolds_near` (spec §Theorems G15) govern when a crank holds. Theorems about this plan in the run model: T1H `trk_hold_dist_bound`, T1H-C `relay_vs_core_alone`, T1R
 *  `trk_gate_run_bound`. Their statements, premises and scope are in the spec, §Theorems, and nowhere else. What is not claimed, and the
 *  named rows: spec §Named-row facts. */
export function pricePlan(oldP: bigint, dist: bigint, maxAllowed: bigint, pCap: bigint, owedWhole: bigint, halved: boolean, maxFull?: bigint) {
  const holdCap = (oldP * HOLD_DIST_BPS + 9_999n) / 10_000n, half = maxAllowed / 2n, lc = holdCap < half ? holdCap : half;
  const r0 = reserveOf(pCap, owedWhole, maxAllowed), reserve = dist > maxAllowed + lc ? 0n : (r0 < maxAllowed + lc - dist ? r0 : maxAllowed + lc - dist);
  const room = maxAllowed > reserve ? maxAllowed - reserve : 0n, thr = halved ? room : (holdCap < room ? holdCap : room);
  // fix round 9b: `near` includes the bounded far tracking hold (`farTrack`) when the caller passes Core's full clamp `maxFull`
  const far = maxFull !== undefined && farTrack(oldP, dist, maxAllowed, maxFull, halved, dist >= thr);
  return { reserve, room, lagBudget: lc, holdThreshold: thr, trackLim: dist >= thr, step: dist < room ? dist : room, near: dist < holdCap || far };
}
/** Where a market sits for funding (fix rounds 3, 5 and 6; Lean `pCap_zero_below_G`, `pCap_unfundable`, `held_landing_grow`), in units, with
 *  `G = fundingGapSlots` (Core pays a whole unit only on an update at least G slots after the previous one, whoever sends it):
 *  "pays"       - G = 1: Core's cap pays a unit every slot; the relay sends everything Core allows (reserve in the price step); units a landing
 *                 can leave unpaid: `held_landing_grow` (spec §Theorems R2);
 *  "held"       - 1 < G <= holdSlots: the relay holds a crank until Core can pay its new units, but only while the source stays within one
 *                 reserved clamp step. A source that leaves that band in fewer than G slots lands at a gap Core pays 0 for: that funding is not
 *                 collected. This is the RELAY's choice (price priority), not Core-inherent: a patient keeper updating every G slots would collect
 *                 it with a G-slot-stale mark. See `fundingTrackingPriority`;
 *  "residual"   - holdSlots < G <= maxStaleness: Core would pay on a gap in [G, maxStaleness], but the relay's heartbeat window opens at holdSlots < G
 *                 and a crank landing there pays 0 and resets the gap. Also the relay's choice (freshness before Op 14), not Core-inherent: a keeper
 *                 that waits until dt >= G collects;
 *  "unfundable" - G > maxStaleness: no update at a gap dt <= maxStaleness pays a whole unit (Core-inherent, `pCap_unfundable`). Only an update at a
 *                 gap > maxStaleness could, i.e. one that lets the market go stale and risks Core's Op 14 wind-down first; the relay never waits
 *                 that long (its heartbeat window lands every crank by maxStaleness), so it collects nothing here.
 *  Core-inherent zeros in every regime (no keeper collects these): an empty market (no open interest), `fundingCfg == 0`, and a market that
 *  is not ACTIVE (WINDDOWN / resolved: Core takes no oracle update). A source further than one clamp step + the lag budget from the mark also
 *  pays 0 on that landing (fix round 8: price first; the units carry up to the carry bound `capHold`, the rest is dropped and counted;
 *  only with the source at or past Core's own clamp speed). At Core's own speed limit (sim G8X, 128 rows: $100 / $1.37 x maxMove 2/4/20/100
 *  x cap 1% / 5 bp x fall / rise x 4 run lengths) the relay collects at least what Core alone collects on every row, from 0% to 99.9% of
 *  the formula by row (the per-row table is the sim's G8X SWEEP output).
 *  A launcher / UI should refuse or label every term set that is not "pays"; for "held" show `fundingTrendLimitBps`. */
export function fundingRegime(oldP: bigint, maxFundE6: bigint, maxStaleness: bigint): "pays" | "held" | "residual" | "unfundable" {
  const g = fundingGapSlots(oldP, maxFundE6);
  if (g === 1n) return "pays";
  if (coreFundCapUnits(oldP, maxFundE6, holdSlots(maxStaleness)) > 0n) return "held";
  return coreFundCapUnits(oldP, maxFundE6, maxStaleness) > 0n ? "residual" : "unfundable";
}
/** The fastest steady source drift (bps of the price per slot) that still lets the relay land a crank at a gap where Core's cap pays a unit: one Core clamp step
 *  (`maxMoveBps`) over the `G` slots Core needs (`fundingGapSlots`). A source that drifts faster makes the relay land at a gap Core pays 0 for (tracking priority,
 *  above). 0 when Core never pays (G = 0). */
export const fundingTrendLimitBps = (maxMoveBps: bigint, g: bigint): number => (g === 0n ? 0 : Number(maxMoveBps) / Number(g));
/** Fix round 6 (council r6 #3): true when the relay's price priority can zero funding on a moving source: Core needs G > 1 slots per unit and the
 *  trend it can follow while paying, `maxMoveBps / G`, is below 1 bp per slot (a +-1 bp/slot walk then collects about 0-25%, sim Z1/Z2). */
export const fundingTrackingPriority = (oldP: bigint, maxFundE6: bigint, maxMoveBps: bigint): boolean => {
  const g = fundingGapSlots(oldP, maxFundE6); return g > 1n && fundingTrendLimitBps(maxMoveBps, g) < 1;
};
/** The units the relay may leave unpaid over a run of landed cranks: this returns `lossyLandings + startCarryUnits`. The theorems behind it are
 *  `fundRunB_gap_le` and `held_landing_grow` (spec §Theorems R-GAP, R2). A lossy landing is one that was exempt from the hold:
 *  tracking, heartbeat, fit, >= 256 units, capHold = 0 or pCap = 0. Heartbeat landings are at most `fundingHeartbeatLandings`. */
export const fundingGapBound = (lossyLandings: bigint, startCarryUnits = 0n): bigint => lossyLandings + startCarryUnits;
/** At most `floor(slots / holdSlots)` landings over `slots` slots follow a gap of at least `holdSlots` (`holdover_count_le`). */
export const fundingHeartbeatLandings = (slots: bigint, maxStaleness: bigint): bigint => { const h = holdSlots(maxStaleness); return h === 0n ? 0n : slots / h; };
/** Funding carry denominator: `POS_SCALE * SLOTS_PER_8H` (Core units). `fundCarry / FUND_CARRY_DEN` = carried whole units
 *  (at most Core's cap over the hold window), `fundCarry % FUND_CARRY_DEN` = the fraction. */
export const FUND_CARRY_DEN = 1_000_000n * 72_000n;
export const FEED_SIZE = 32;
export const RELAY_SEED = Buffer.from("frly");
export const SOURCE_PYTH_V2 = 1;
/** Chainlink / Switchboard: refused by RegisterSource and InitRelay (notPinnable 981) since fix round 4, like launcher v8. Kept only so tests can name them. */
export const SOURCE_CHAINLINK = 2;
export const SOURCE_SWITCHBOARD = 3;
/** The only source type the relay (and launcher v8) accepts. */
export const relayAcceptsType = (t: number): boolean => t === SOURCE_PYTH_V2;
/** Relay root (fix round 3): canonical PDA ["frrt"] of the relay program, 10,048 B, up to 56 source entries of 176 B. */
export const ROOT_SEED = Buffer.from("frrt");
export const ROOT_SIZE = 10_048;
export const ROOT_MAX = 56;
export const deriveRelayRoot = (relayProgram: PublicKey): [PublicKey, number] => PublicKey.findProgramAddressSync([ROOT_SEED], relayProgram);
const BPF_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const programDataOf = (prog: PublicKey): PublicKey => PublicKey.findProgramAddressSync([prog.toBuffer()], BPF_UPGRADEABLE)[0];
/** Pyth push-oracle price-feed PDA [shard u16 LE, feed_id] (Toly percolator-cli src/lean/pyth.ts:62-66; same as client/launcher.ts). */
export function derivePushFeed(pushProg: PublicKey, shard: number, feedId: Buffer): [PublicKey, number] {
  const sh = Buffer.alloc(2); sh.writeUInt16LE(shard, 0);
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
} as const;
/** Toly's OracleAdapter error codes the relay surfaces through `parseOracleFeed` (OracleAdapter.lean:65-70). */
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

/** Op 0. mode 0: `feedOrMarket` is the fresh 32 B FEED (signs); mode 1: the Core market whose oracleAuth is the relay PDA.
 *  v2: account 5 is the relay root (derived from the program id unless given); `params.rootIdx` is the source's root entry. */
export function initRelay(rp: PublicKey, a: {
  cfg: PublicKey; percolator: PublicKey; source: PublicKey; guardian: PublicKey; feedOrMarket: PublicKey; params: InitRelayParams; root?: PublicKey;
}) {
  const p = a.params, d = Buffer.alloc(96);
  d.writeUInt8(0, 0);
  d.writeUInt8(p.sourceType, 1);
  d.writeUInt8(p.mode, 2);
  d.writeUInt8(p.pdaBump ?? 0, 3);
  d.writeBigUInt64LE(p.maxSourceAge, 8);
  d.writeBigUInt64LE(p.maxConfBps, 16);
  if (p.feedId) { if (p.feedId.length !== 32) throw new Error("feedId must be 32 bytes"); p.feedId.copy(d, 24); }
  d.writeBigUInt64LE(p.ewmaAlphaBps ?? 0n, 56);
  d.writeBigUInt64LE(p.ewmaMaxDevBps ?? 0n, 64);
  d.writeBigUInt64LE(p.multBps ?? 0n, 72);
  d.writeBigUInt64LE(p.minFundDt ?? DEFAULT_MIN_FUND_DT, 80);
  d.writeUInt8(p.rootIdx ?? 0, 88);
  return new TransactionInstruction({ programId: rp,
    keys: [w(a.cfg, true), r(a.percolator), r(a.source), r(a.guardian), w(a.feedOrMarket, p.mode === 0), r(a.root ?? deriveRelayRoot(rp)[0])], data: d });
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
 *  Fix round 9 (council r9 #4): a crank on a market that is not ACTIVE (Core Op 14 WINDDOWN, or any other non-ACTIVE status) is a hold: it
 *  succeeds without calling Core and writes nothing (`EVT_HOLD` with target 0 and the market status, see `holdNotActive`), after every account
 *  check, before the source is read. So a bundled [crank, close] after a wind-down no longer fails with notActive 972. Still FAILING (send the
 *  user transaction again without the crank): a halted relay (halted 961), a stale source (Toly feedStale 300), a wide
 *  confidence (wideConf 965), a source that left the root or changed (sourceRetired 977 / sourceDrift 978), and any refusal of the update by
 *  Core's UpdateOracle itself (fix round 10, council r10 #6), e.g. oiLimitExceeded 114 (open interest x the new price above Core's $100B
 *  per-market notional cap MAX_MKT_NOTIONAL, Toly SimpleOps.lean:232-234) or invalidParams 103 (a price above Core's MAX_PRICE $1,000,000,
 *  SimpleOps.lean:197); Core alone refuses those updates too. The transaction fails as a whole, so Core takes no oracle update and the mark
 *  ages as if the crank had not been sent.
 *  Fix round 7 (council r7 veto): a crank the gate refuses is a HOLD, not a failure. It succeeds without calling Core, logs `EVT_HOLD`
 *  (127) and writes only the EWMA (once per slot, `ewmaTag`), so the smoothing advances on every crank, held or landed. A held crank leaves
 *  `crankCount` and Core's `lastOracleSlot` unchanged (use `crankLanded`). A crank still FAILS on a real error (stale or wide source, halt,
 *  identity). Fix round 8 (council r8 #1): a crank in a slot where Core already took an update (dt = 0, e.g. a keeper or another user cranked
 *  first) is a hold too, so it never reaches Core's same-slot refusal (126). Bundling a crank into a user's transaction is therefore safe
 *  against holds and same-slot cranks: only a real error above fails it (r6/r7: a hold failed it with tooSoon 971; r8: a second crank in a
 *  slot failed it with Core 126). */
export function crank(rp: PublicKey, a: { cfg: PublicKey; market: PublicKey; source: PublicKey; relayPda: PublicKey; percolator: PublicKey; root?: PublicKey }) {
  return new TransactionInstruction({ programId: rp,
    keys: [w(a.cfg), w(a.market), r(a.source), r(a.relayPda), r(a.percolator), r(a.root ?? deriveRelayRoot(rp)[0])], data: Buffer.from([3]) });
}

/** Op 4 (InitRoot, fix round 3): creates THE relay root PDA ["frrt"]; `authority` must be the relay program's upgrade authority and sign.
 *  A zero owner disables that source type; a zero `pythPushProg` disables Pyth. */
export function initRoot(rp: PublicKey, a: { authority: PublicKey; registrar: PublicKey; pythPushProg?: PublicKey; ownerPyth?: PublicKey; ownerChainlink?: PublicKey; ownerSwitchboard?: PublicKey; root?: PublicKey; programData?: PublicKey }) {
  const d = Buffer.alloc(168); d.writeUInt8(4, 0);
  a.registrar.toBuffer().copy(d, 8);
  (a.pythPushProg ?? PublicKey.default).toBuffer().copy(d, 40);
  (a.ownerPyth ?? PublicKey.default).toBuffer().copy(d, 72);
  (a.ownerChainlink ?? PublicKey.default).toBuffer().copy(d, 104);
  (a.ownerSwitchboard ?? PublicKey.default).toBuffer().copy(d, 136);
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), w(a.authority, true), r(SystemProgram.programId), r(rp), r(a.programData ?? programDataOf(rp))], data: d });
}

/** Op 5 (RegisterSource): the registrar adds one exact source account. Pyth: `shard` + `bump` of its push-oracle PDA. */
export function registerSource(rp: PublicKey, a: { registrar: PublicKey; source: PublicKey; sourceType: number; shard?: number; bump?: number; root?: PublicKey }) {
  const d = Buffer.alloc(5); d.writeUInt8(5, 0); d.writeUInt8(a.sourceType, 1); d.writeUInt16LE(a.shard ?? 0, 2); d.writeUInt8(a.bump ?? 0, 4);
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), r(a.registrar, true), r(a.source)], data: d });
}

/** Op 6 (RetireSource): the registrar retires root entry `idx` for good. */
export function retireSource(rp: PublicKey, a: { registrar: PublicKey; idx: number; root?: PublicKey }) {
  return new TransactionInstruction({ programId: rp, keys: [w(a.root ?? deriveRelayRoot(rp)[0]), r(a.registrar, true)], data: Buffer.from([6, a.idx]) });
}

/** Relay root (RootOff / EntOff in FeedRelay.lean). */
export function parseRelayRoot(b: Buffer) {
  if (b.length !== ROOT_SIZE || b.readUInt32LE(0) !== 0x54525246) throw new Error("not a relay root");
  const count = Number(b.readBigUInt64LE(8));
  const entries = Array.from({ length: count }, (_, i) => { const e = 192 + i * 176;
    return { feedAccount: pk(b, e), feedOwner: pk(b, e + 32), feedId: b.subarray(e + 64, e + 96), ctl1: b.subarray(e + 96, e + 128), ctl2: b.subarray(e + 128, e + 160),
      feedType: b[e + 160], status: b[e + 161], shard: b.readUInt16LE(e + 162), regSlot: b.readBigUInt64LE(e + 168) }; });
  return { version: b[4], bump: b[5], count, registrar: pk(b, 16), pythPushProg: pk(b, 48), ownerPyth: pk(b, 80), ownerChainlink: pk(b, 112), ownerSwitchboard: pk(b, 144), entries };
}

const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
/** Crank event ids in the program log (`log64`): a landed crank logs `EVT_CRANK` (123), a held one `EVT_HOLD` (127, fix round 7). */
export const EVT_CRANK = 123n;
export const EVT_HOLD = 127n;
/** Fix round 9: an EVT_HOLD log `[127, target, dt, need, fundE6]` with target 0 is the not-ACTIVE hold (`[127, 0, 0, 0, status]`; a live hold has
 *  target > 0 since the source price must be positive). */
export const holdNotActive = (log: readonly bigint[]): boolean => log.length >= 5 && log[0] === EVT_HOLD && log[1] === 0n;
/** A crank landed iff the cfg's `crankCount` grew (a hold leaves it unchanged). */
export const crankLanded = (before: { crankCount: bigint }, after: { crankCount: bigint }): boolean => after.crankCount > before.crankCount;
/** Toly's `ewmaBlendU64` (OracleAdapter.lean:386-399 @ d8dee78): move `prev` toward `spot` by `ceil(|spot - prev| * alpha / 1e4)`, never past it. */
export function ewmaBlend(prev: bigint, spot: bigint, alphaBps: bigint): bigint {
  if (prev === 0n || alphaBps === 0n || alphaBps >= 10_000n) return spot;
  const d = spot > prev ? spot - prev : prev - spot, st = (d * alphaBps + 9_999n) / 10_000n, m = st < d ? st : d;
  return spot > prev ? prev + m : prev - m;
}
/** The relay's `smoothSource` (FeedRelay.lean): outlier clamp by `maxDevBps` around the previous EWMA (ceil), then `ewmaBlend`; alpha 0 = the raw source. */
export function smoothSource(prev: bigint, raw: bigint, alphaBps: bigint, maxDevBps: bigint): bigint {
  if (alphaBps === 0n) return raw;
  let c = raw;
  if (maxDevBps > 0n && prev > 0n) {
    const md = (prev * maxDevBps + 9_999n) / 10_000n;
    if (raw > prev) c = raw - prev > md ? prev + md : raw; else c = prev - raw > md ? (prev > md ? prev - md : 1n) : raw;
  }
  return ewmaBlend(prev, c, alphaBps);
}
/** The EWMA's lag behind a raw source that moves at most `v` atoms per slot (Lean `ewma_step`, spec §Theorems E1; T1S `trk_raw_bound`): `L = ceil((1e4 - alpha) * v / alpha)`
 *  (0 at alpha 0 or >= 1e4). This is Toly's smoothing lag, not the relay's. */
export const ewmaLagAtoms = (alphaBps: bigint, v: bigint): bigint => (alphaBps === 0n || alphaBps >= 10_000n ? 0n : ((10_000n - alphaBps) * v + alphaBps - 1n) / alphaBps);
export function parseRelayCfg(b: Buffer) {
  if (b.length !== RELAY_CFG_SIZE || b.readUInt32LE(0) !== 0x594c5246) throw new Error("not a RelayCfg");
  return { version: b[4], sourceType: b[5], mode: b[6], halt: b[7], percolator: pk(b, 8), feed: pk(b, 40),
    sourceAccount: pk(b, 72), sourceOwner: pk(b, 104), sourceFeedId: b.subarray(136, 168), guardian: pk(b, 168),
    maxSourceAge: u64(b, 200), maxConfBps: u64(b, 208), lastPushSlot: u64(b, 216), pushCount: u64(b, 224),
    market: pk(b, 232), marketId: u64(b, 264), pdaBump: b[272], ewmaAlphaBps: u64(b, 280), ewmaMaxDevBps: u64(b, 288),
    ewmaPrice: u64(b, 296), multBps: u64(b, 304), minFundDt: u64(b, 312), crankCount: u64(b, 320), cumFundE6: u64(b, 328),
    /** mode 1: unpaid funding numerator in 1/FUND_CARRY_DEN units (whole units + fraction, fix round 2) and its direction (0 = longs pay). */
    fundCarry: u64(b, 336), carrySign: b[344], /** v2: the source's relay-root entry */ rootIdx: b[346],
    /** fix round 7: low 32 bits of (slot + 1) of the slot whose crank last blended the EWMA (0 = none) */ ewmaTag: b.readUInt32LE(348) };
}
/** Toly's Custom FEED (OracleAdapter.lean FeedOff): magic "FEED"@0, price@8, conf@16, publishSlot@24. */
export function parseFeed(b: Buffer) {
  if (b.length !== FEED_SIZE || b.readUInt32LE(0) !== 0x44454546) throw new Error("not a FEED");
  return { price: u64(b, 8), conf: u64(b, 16), publishSlot: u64(b, 24) };
}
