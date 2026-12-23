/**
 * TEST-ONLY reference: a line-by-line transcription of the program's leverage-guard OPEN path into TypeScript, kept apart from
 * src/abi/lev-guard-limits-v22.ts so the differential in lev-guard-prog-diff-v22.test.ts compares two independent readings of the
 * Rust. Nothing here imports the SDK's guard math.
 *
 * Source: percolator-prog origin/feat/v22-rc23-2026-10-22 @ c7442467 (lev_guard_v22.rs, growth_v19.rs, vault_lp_v18.rs,
 * lev_profile_v22.rs, v16_program.rs) and percolator lib.rs @ 64cd8f24 (POS_SCALE). Citations are `file:line` on that commit.
 * Exception: the short cap (shortUsersCapNotional / shortBlockOk) is re-read at b7d02011 (prog #853 made it gross). The other #853
 * changes (size rule per side, LP stop round) are not ported here or in the SDK yet.
 * Widths follow the Rust types: u16 / u32 / u64 / u128 arithmetic saturates or fails exactly where the Rust does.
 */

const U16_MAX = 0xffffn;
const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
const I128_MAX = (1n << 127n) - 1n;
const satU64 = (x: bigint): bigint => (x > U64_MAX ? U64_MAX : x);
const satU128 = (x: bigint): bigint => (x > U128_MAX ? U128_MAX : x);
const subSat = (a: bigint, b: bigint): bigint => (a > b ? a - b : 0n);
const divCeil = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
const uabs = (x: bigint): bigint => (x < 0n ? -x : x);
const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);
const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);

// ── constants ─────────────────────────────────────────────────────────────────────────────────
export const BPS = 10_000n; // lev_guard_v22.rs:18
export const SLOTS_PER_HOUR = 9_000n; // lev_guard_v22.rs:22
export const SLOTS_PER_DAY = 216_000n; // lev_guard_v22.rs:23
export const AGE_NO_OPEN_SLOTS = 6n * SLOTS_PER_HOUR; // lev_guard_v22.rs:25
const AGE_DAY_SLOTS = SLOTS_PER_DAY; // :27
const AGE_WEEK_SLOTS = 7n * SLOTS_PER_DAY; // :29
const AGE_MONTH_SLOTS = 30n * SLOTS_PER_DAY; // :31
const REPORT_FRESH_SLOTS = 3n * SLOTS_PER_HOUR; // :76
const REPORT_HELD_SLOTS = SLOTS_PER_DAY; // :77
const HOLDER_PROOF_SLOTS = SLOTS_PER_DAY; // :150
const L_FLOOR_X100 = 200n; // :222
const Z_NUM = 233n; // :230
const Z_DEN = 100n; // :231
const PHI_OPEN_BPS = 30n; // :233
const N_FLOOR_USD = 200n; // :280
const BURST_VAR_FLOOR_DIV = 4n; // :335
export const BURST_HALF_LIFE_SLOTS = 7n * SLOTS_PER_DAY; // :337
const BREAKER_SAMPLE_BPS = 1_000n; // :375
const BREAKER_HOUR_BPS = 3_000n; // :376
const ABNORMAL_SIGMA_MULT = 4n; // :378
const FREEZE_SLOTS = SLOTS_PER_HOUR; // :379
const M_ORACLE_SLOTS = SLOTS_PER_DAY; // :380
const W1_ROUND_SLOTS = SLOTS_PER_HOUR; // :799
const MAX_IMR_BPS = 10_000n; // growth_v19.rs:35
const MAX_COLLATERAL_DECIMALS = 12; // growth_v19.rs (D-L1, above whole_token_atoms :1600)
export const POS_SCALE = 1_000_000n; // percolator lib.rs:15
const VOL_PROFILE_LIVE = false; // lev_profile_v22.rs:69

// ── lev_guard_v22.rs pure rules ───────────────────────────────────────────────────────────────
export type AgeBand = 0 | 1 | 2 | 3 | 4; // NoOpen, Day, Week, Month, Mature (derive(PartialOrd) order)
export const BAND_NAMES = ["NoOpen", "Day", "Week", "Month", "Mature"] as const;

/** age_band, lev_guard_v22.rs:51-65. */
export function ageBand(t0: bigint, now: bigint): AgeBand {
  const age = subSat(now, t0);
  if (now < t0 || age < AGE_NO_OPEN_SLOTS) return 0;
  if (age < AGE_DAY_SLOTS) return 1;
  if (age < AGE_WEEK_SLOTS) return 2;
  if (age < AGE_MONTH_SLOTS) return 3;
  return 4;
}
const young = (b: AgeBand): boolean => b <= 2; // :68-70

type ReportAge = "None" | "Fresh" | "Held" | "Stale";
/** report_age, lev_guard_v22.rs:117-133. */
function reportAge(slot: bigint, now: bigint): ReportAge {
  if (slot === 0n) return "None";
  if (now < slot) return "Stale";
  const a = now - slot;
  if (a <= REPORT_FRESH_SLOTS) return "Fresh";
  if (a <= REPORT_HELD_SLOTS) return "Held";
  return "Stale";
}

export interface Overlay { j: bigint; m: bigint; l: bigint; n: bigint }
const max16 = max; // :164
const min16 = min; // :167
const capBps = (x: bigint): bigint => min16(x, 10_000n); // :170

/** default_overlay, lev_guard_v22.rs:177-189. */
function defaultOverlay(band: AgeBand, rep: ReportAge): Overlay {
  let j = 0n;
  let m = 0n;
  if (band <= 1) [j, m] = [3_500n, 5_000n];
  else if (band === 2) [j, m] = [2_000n, 5_000n];
  else if (rep === "Stale") [j, m] = [1_000n, 2_500n];
  return { j, m, l: U16_MAX, n: 10_000n };
}

export interface Report { j: bigint; m: bigint; l: bigint; n: bigint; slot: bigint }
export interface Perm { mintLive: boolean; freezeLive: boolean; holderDumpBps: bigint; holderDumpSlot: bigint }

/** merge_overlay, lev_guard_v22.rs:192-219. */
function mergeOverlay(band: AgeBand, r: Report, p: Perm, now: bigint): Overlay {
  const rep = reportAge(r.slot, now);
  const o = defaultOverlay(band, rep);
  if (rep === "Fresh" || rep === "Held") {
    o.j = max16(o.j, capBps(r.j));
    o.m = max16(o.m, capBps(r.m));
    if (r.l !== 0n) o.l = min16(o.l, r.l);
    o.n = min16(o.n, capBps(r.n));
  }
  if (p.holderDumpSlot !== 0n && now >= p.holderDumpSlot && now - p.holderDumpSlot <= HOLDER_PROOF_SLOTS) {
    const d = capBps(p.holderDumpBps);
    o.j = max16(o.j, d);
    o.m = max16(o.m, d);
  }
  if (p.mintLive || p.freezeLive) {
    o.l = 1n;
    o.n = 0n;
  }
  return o;
}

const lFloorX100 = (lEng: bigint): bigint => min16(L_FLOOR_X100, lEng); // :223-225

/** isqrt_ceil_u128, growth_v19.rs:2171-2183 (Newton from above, exact). */
export function isqrtCeilU128(x: bigint): bigint {
  if (x < 2n) return x;
  let r = x;
  let y = x / 2n + (x & 1n);
  while (y < r) {
    r = y;
    y = (r + x / r) / 2n;
  }
  return r * r === x ? r : r + 1n;
}

/** l_trader_x100, lev_guard_v22.rs:238-249. */
function lTraderX100(mmr: bigint, sigma: bigint | null, jump: bigint): bigint {
  const zs = divCeil(satU64((sigma ?? 0n) * Z_NUM), Z_DEN);
  const cushion = isqrtCeilU128(satU128(satU128(zs * zs) + jump * jump));
  const den = satU128(satU128(mmr + PHI_OPEN_BPS) + cushion);
  if (den === 0n) return U16_MAX;
  const l = 1_000_000n / den;
  return l > U16_MAX ? U16_MAX : l;
}

/** l_overlay_x100, lev_guard_v22.rs:257-276. */
function lOverlayX100(existing: bigint, lTr: bigint, lCap: bigint, mOracle: boolean, frozen: bigint | null, lEng: bigint): bigint {
  let t = min16(lTr, lCap);
  if (mOracle) t = (t * 3n) / 4n; // (t as u32) * M_ORACLE_NUM / M_ORACLE_DEN, :251-252
  if (frozen !== null) t = min16(t, frozen);
  t = max16(lFloorX100(lEng), t);
  return min16(existing, t);
}

/** n_overlay_q, lev_guard_v22.rs:284-300. */
function nOverlayQ(nCap: bigint, band: AgeBand, nMult: bigint, nFloor: bigint, frozenQ: bigint | null): bigint {
  if (band === 0) return 0n;
  const m = capBps(nMult);
  const scaled = (nCap / BPS) * m + ((nCap % BPS) * m) / BPS;
  const floor = nFloor < nCap ? nFloor : nCap;
  let v = scaled > floor ? scaled : floor;
  if (frozenQ !== null && frozenQ < v) v = frozenQ;
  return v > nCap ? nCap : v;
}

const betaBps = (b: AgeBand): bigint => (young(b) ? 1_000n : 5_000n); // :306-308
const mTailBps = (b: AgeBand): bigint => (b < 4 ? 10_000n : 5_000n); // :311-313
/** m_dump_bps, lev_guard_v22.rs:317-320. */
const mDumpBps = (b: AgeBand, mInd: bigint): bigint => max16(max16(young(b) ? 10_000n : capBps(mInd), 100n), mTailBps(b));

/** mul_div_floor_sat, lev_guard_v22.rs:1158-1173. */
function mulDivFloorSat(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) return 0n;
  const p = a * b;
  if (p <= U128_MAX) return p / d;
  const hi = satU128((a / d) * b);
  const lo2 = (a % d) * b;
  const lo = lo2 <= U128_MAX ? lo2 / d : U128_MAX;
  return satU128(hi + lo);
}

/** short_users_cap_notional, lev_guard_v22.rs:332-335 @ b7d02011: gross β·C_m/m (prog #853 6dc0c019 dropped the long credit). */
function shortUsersCapNotional(cM: bigint, band: AgeBand, mInd: bigint): bigint {
  return mulDivFloorSat(cM, betaBps(band), mDumpBps(band, mInd));
}

/** burst_decay, lev_guard_v22.rs:342-353 (peak u32, elapsed u64). */
export function burstDecay(peak: bigint, elapsed: bigint): bigint {
  const halvings = elapsed / BURST_HALF_LIFE_SLOTS;
  if (halvings >= 32n) return 0n;
  const p = peak >> halvings;
  const rem = elapsed % BURST_HALF_LIFE_SLOTS;
  const cut = satU64(p * rem) / (2n * BURST_HALF_LIFE_SLOTS);
  return p - cut;
}
/** burst_update, lev_guard_v22.rs:357-364. */
function burstUpdate(peak: bigint, peakSlot: bigint, varNow: bigint, now: bigint): [bigint, bigint] {
  const eff = burstDecay(peak, subSat(now, peakSlot));
  return varNow >= eff ? [varNow, now] : [peak, peakSlot];
}
/** burst_var_eff, lev_guard_v22.rs:367-370. */
function burstVarEff(peak: bigint, peakSlot: bigint, varNow: bigint, now: bigint): bigint {
  const floor = burstDecay(peak, subSat(now, peakSlot)) / BURST_VAR_FLOOR_DIV;
  return floor > varNow ? floor : varNow;
}

export interface PriceBand { lastPx: bigint; lastSlot: bigint; refPx: bigint; refSlot: bigint; freezeUntil: bigint; oracleUntil: bigint }
export type Trip = "None" | "Freeze" | "Breaker";

/** move_bps, lev_guard_v22.rs:395-402. */
function moveBps(a: bigint, b: bigint): bigint {
  if (b === 0n) return U64_MAX;
  return satU64(divCeil(uabs(a - b) * BPS, b));
}

/** observe_price, lev_guard_v22.rs:416-455 (all u64). */
export function observePrice(b: PriceBand, px: bigint, now: bigint, sigma: bigint | null): [PriceBand, Trip] {
  const n = { ...b };
  if (px === 0n) return [n, "None"];
  if (n.lastPx === 0n || n.refPx === 0n) {
    n.lastPx = px;
    n.lastSlot = now;
    n.refPx = px;
    n.refSlot = now;
    return [n, "None"];
  }
  const sample = moveBps(px, n.lastPx);
  const hour = moveBps(px, n.refPx);
  let trip: Trip = "None";
  if (sample > BREAKER_SAMPLE_BPS || hour > BREAKER_HOUR_BPS) trip = "Breaker";
  else if (sigma !== null && sigma > 0n && hour > satU64(sigma * ABNORMAL_SIGMA_MULT)) trip = "Freeze";
  if (trip === "Breaker") {
    n.freezeUntil = max(n.freezeUntil, satU64(now + FREEZE_SLOTS));
    n.oracleUntil = max(n.oracleUntil, satU64(now + M_ORACLE_SLOTS));
  } else if (trip === "Freeze") {
    n.freezeUntil = max(n.freezeUntil, satU64(now + FREEZE_SLOTS));
  }
  n.lastPx = px;
  n.lastSlot = now;
  if (subSat(now, n.refSlot) >= SLOTS_PER_HOUR) {
    n.refPx = px;
    n.refSlot = now;
  }
  return [n, trip];
}
const frozenAt = (b: PriceBand, now: bigint): boolean => now < b.freezeUntil; // :457-459
const mOracleOn = (b: PriceBand, now: bigint): boolean => now < b.oracleUntil; // :460-462

/** w1_round_live, lev_guard_v22.rs:800-802 (round_active is the raw byte). */
const w1RoundLive = (roundActive: number, openSlot: bigint, now: bigint): boolean => roundActive === 1 && subSat(now, openSlot) <= W1_ROUND_SLOTS;

// ── growth_v19.rs / vault_lp_v18.rs helpers ─────────────────────────────────────────────────

/** imr_bps_for_leverage_x100, growth_v19.rs:66-72. */
const imrForLeverage = (l: bigint): bigint | null => (l < 100n ? null : divCeil(1_000_000n, l));
/** ceiling_imr_bps, growth_v19.rs:91-101. */
function ceilingImrBps(engineImr: bigint, l: bigint): bigint | null {
  if (engineImr > MAX_IMR_BPS) return null;
  const c = imrForLeverage(l);
  if (c === null) return null;
  return c > engineImr ? c : engineImr;
}
/** sigma_h_bps, growth_v19.rs:2186-2190. */
const sigmaHBps = (varX100: bigint, h: bigint): bigint => satU64(isqrtCeilU128(divCeil(varX100 * h, 100n)));
/** collateral_decimals_of, growth_v19.rs:1580-1586 (stored as decimals + 1). */
const collateralDecimalsOf = (p1: number): number => (p1 === 0 ? 6 : p1 - 1);
/** whole_token_atoms, growth_v19.rs:1600-1602 (u64, saturating). */
const wholeTokenAtoms = (d: number): bigint => satU64(10n ** BigInt(Math.min(d, MAX_COLLATERAL_DECIMALS)));
/** mul_div_floor, vault_lp_v18.rs:20-25 (checked). */
function mulDivFloor(a: bigint, b: bigint, d: bigint): bigint | null {
  if (d === 0n) return null;
  const p = a * b;
  return p > U128_MAX ? null : p / d;
}
/** n_cap_q, growth_v19.rs:252-259 (checked). */
function nCapQ(cM: bigint, lambda: bigint, price: bigint, ps: bigint): bigint | null {
  if (price === 0n) return null;
  const x = cM * lambda;
  if (x > U128_MAX) return null;
  return mulDivFloor(x, ps, BPS * price);
}
/** notional_atoms, vault_lp_v18.rs:42-45. */
export const notionalAtoms = (q: bigint, price: bigint, ps: bigint): bigint | null => mulDivFloor(q, price, ps);
/** bps_ceil, vault_lp_v18.rs:55-62 (overflow-free). */
function bpsCeil(x: bigint, bps: bigint): bigint | null {
  if (bps > BPS) return null;
  const rem = (x % BPS) * bps;
  return (x / BPS) * bps + rem / BPS + (rem % BPS !== 0n ? 1n : 0n);
}
/** leverage_gate_ok, vault_lp_v18.rs:344-352 (imr_bps cast to u16 only after the > BPS check). */
export function leverageGateOk(eq: bigint, notional: bigint, imr: bigint): boolean {
  if (imr > BPS) return false;
  const req = bpsCeil(notional, imr);
  return req !== null && eq >= req;
}
/** taker_risk_increasing, growth_v19.rs:323-328. */
export const takerRiskIncreasing = (b: bigint, a: bigint): boolean => a !== 0n && (b === 0n || b > 0n !== a > 0n || uabs(a) > uabs(b));
/** users_side_oi_q, growth_v19.rs:599-610. */
export function usersSideOiQ(oi: bigint, lp: bigint, longSide: boolean): bigint {
  const on = longSide ? lp > 0n : lp < 0n;
  return on ? subSat(oi, uabs(lp)) : oi;
}
/** open_gate_floor, lev_profile_v22.rs:98-101 with VOL_PROFILE_LIVE = false: (mmr, 0). */
function openGateFloor(mmr: bigint): [bigint, bigint] {
  if (VOL_PROFILE_LIVE) throw new Error("VOL_PROFILE_LIVE flipped: transcribe profile_mmr_imr_for_var");
  return [mmr, 0n];
}

// ── lev_trade_post (v16_program.rs:47867-47989) ─────────────────────────────────────────────

/** The guard account fields lev_trade_post reads (raw widths: u8 bytes, u16, u32, u64, u128). */
export interface RefGuard {
  t0Slot: bigint;
  flags: number; // bit 0 mint auth, bit 1 freeze auth, bit 2 PERM_PROVEN
  roundActive: number; // raw byte
  roundOpenSlot: bigint;
  rep: Report;
  holderDumpBps: bigint;
  holderDumpSlot: bigint;
  pb: PriceBand;
  frozenLX100: bigint;
  frozenNQ: bigint;
  burstPeak: bigint; // u32
  burstPeakSlot: bigint;
}

/** The market / growth record / LP numbers (what lev_market_numbers, lev_target_price and the config hand over). */
export interface RefMarket {
  guard: RefGuard | null; // null = account missing / unreadable / other asset (v16_program.rs:47898-47906 -> 132)
  now: bigint;
  lNowX100: bigint; // growth_ceiling_x100 (lev_market_numbers :47791-47815)
  nNowQ: bigint; // growth_n_cap_g8
  price: bigint; // engine effective_price
  targetPrice: bigint; // lev_target_price :47770-47788
  volHasData: boolean;
  volVarX100: bigint; // u32
  mmr: bigint;
  engineImr: bigint;
  lTierX100: bigint;
  collateralDecimalsP1: number;
  cM: bigint; // conservative_equity of the bound LP, vault_lp_v18.rs:361
  permProofRequired: boolean; // constants::LEV_GUARD_PERM_PROOF_REQUIRED, v16_program.rs:713
}

/** The taker-independent values lev_trade_post computes once a risk-increasing fill reaches them, in its order. */
export interface RefTrace {
  blocked: "guard_required" | "age_under_6h" | null;
  band: AgeBand;
  roundLive: boolean;
  pb: PriceBand;
  trip: Trip;
  frozen: boolean;
  mOracle: boolean;
  overlay: Overlay;
  lEff: bigint;
  imr: bigint | null; // None = EngineArithmeticOverflow (refused)
  nEff: bigint;
}

/** v16_program.rs:47908-47970 minus the per-fill branches (taker/LP before/after). */
export function refTrace(mk: RefMarket): RefTrace {
  const gd = mk.guard;
  const now = mk.now;
  const blank: Omit<RefTrace, "blocked" | "band" | "roundLive"> = {
    pb: gd?.pb ?? { lastPx: 0n, lastSlot: 0n, refPx: 0n, refSlot: 0n, freezeUntil: 0n, oracleUntil: 0n },
    trip: "None", frozen: false, mOracle: false, overlay: { j: 0n, m: 0n, l: 0n, n: 0n }, lEff: 0n, imr: null, nEff: 0n,
  };
  if (gd === null) return { ...blank, blocked: "guard_required", band: 0, roundLive: false };
  const band = ageBand(gd.t0Slot, now); // :47910
  const roundLive = w1RoundLive(gd.roundActive, gd.roundOpenSlot, now); // :47917
  if (band === 0) return { ...blank, blocked: "age_under_6h", band, roundLive };
  // lev_market_numbers σ_1h (:47809-47813)
  const sigma1h = mk.volHasData ? sigmaHBps(mk.volVarX100, SLOTS_PER_HOUR) : null;
  // lev_observe (:47839-47864)
  const before = gd.pb;
  const [pb, trip] = observePrice(before, mk.targetPrice, now, sigma1h);
  let frozenL = gd.frozenLX100;
  let frozenN = gd.frozenNQ;
  if (trip !== "None" && !frozenAt(before, now)) {
    frozenL = mk.lNowX100;
    frozenN = mk.nNowQ;
  }
  const frozen = frozenAt(pb, now); // :47932
  // merge_overlay with perm_for_gate (:47933; lev_guard_v22.rs:1021-1028)
  const proven = (gd.flags & 0x04) !== 0;
  const forceLive = mk.permProofRequired && !proven;
  const perm: Perm = {
    mintLive: forceLive || (gd.flags & 0x01) !== 0,
    freezeLive: forceLive || (gd.flags & 0x02) !== 0,
    holderDumpBps: gd.holderDumpBps,
    holderDumpSlot: gd.holderDumpSlot,
  };
  const overlay = mergeOverlay(band, gd.rep, perm, now);
  // lev_burst_sigma (:47820-47835)
  let sigmaLev: bigint | null = null;
  if (mk.volHasData) {
    const [p, t] = burstUpdate(gd.burstPeak, gd.burstPeakSlot, mk.volVarX100, now);
    sigmaLev = sigmaHBps(burstVarEff(p, t, mk.volVarX100, now), SLOTS_PER_HOUR);
  }
  const [mmrLev, imrFloor] = openGateFloor(mk.mmr); // :47938
  const lTr = lTraderX100(mmrLev, sigmaLev, overlay.j);
  const lEff = lOverlayX100(mk.lNowX100, lTr, overlay.l, mOracleOn(pb, now), frozen ? frozenL : null, mk.lTierX100); // :47940-47947
  const c = ceilingImrBps(mk.engineImr, lEff); // :47948
  const imr = c === null ? null : max(c, imrFloor);
  // size (:47962-47970)
  const unit = wholeTokenAtoms(collateralDecimalsOf(mk.collateralDecimalsP1));
  const floorQ = nCapQ(satU128(N_FLOOR_USD * unit), 10_000n, mk.price, POS_SCALE) ?? 0n;
  const nEff = nOverlayQ(mk.nNowQ, band, overlay.n, floorQ, frozen ? frozenN : null);
  return { blocked: null, band, roundLive, pb, trip, frozen, mOracle: mOracleOn(pb, now), overlay, lEff, imr, nEff };
}

export type RefVerdict = null | "guard_required" | "age_under_6h" | "lp_stop_round" | "overflow" | "leverage" | "size" | "short_dump_cap";

/** One fill as the engine leaves it: positions before/after and the side OI AFTER the fill (side_oi_snapshot_view). */
export interface RefFill {
  takerBefore: bigint;
  takerAfter: bigint;
  lpBefore: bigint;
  lpAfter: bigint;
  oiLongAfter: bigint;
  oiShortAfter: bigint;
  /** conservative_equity of the taker (u128). `null` = skip the leverage block (callers asking only about the size / short rules). */
  takerEq: bigint | null;
}

/** lev_trade_post (v16_program.rs:47867-47989): the refusal for one fill, or null when the program accepts it. */
export function refTradePost(mk: RefMarket, f: RefFill, tr: RefTrace = refTrace(mk)): RefVerdict {
  if (!takerRiskIncreasing(f.takerBefore, f.takerAfter)) return null; // :47893
  if (tr.blocked !== null) return tr.blocked; // :47898-47912
  if (tr.roundLive && uabs(f.lpAfter) > uabs(f.lpBefore)) return "lp_stop_round"; // :47917-47921
  if (f.takerEq !== null) {
    if (tr.imr === null) return "overflow"; // :47948 ok_or_else(overflow)
    const notional = notionalAtoms(uabs(f.takerAfter), mk.price, POS_SCALE); // :47949
    if (notional === null) return "overflow";
    if (!leverageGateOk(f.takerEq, notional, tr.imr)) return "leverage"; // :47957
  }
  if (uabs(f.lpAfter) > uabs(f.lpBefore) && uabs(f.lpAfter) > tr.nEff) return "size"; // :47971
  if (!shortBlockOk(mk, tr, f)) return "short_dump_cap";
  return null;
}

/** The short-side block (v16_program.rs:50171-50176 @ b7d02011): true when it passes or the taker does not end short. */
function shortBlockOk(mk: RefMarket, tr: RefTrace, f: RefFill): boolean {
  if (f.takerAfter >= 0n) return true;
  // v16_program.rs:50171-50176 @ b7d02011 (prog #853): users' short notional <= gross β·C_m/m.
  const usersShort = usersSideOiQ(f.oiShortAfter, f.lpAfter, false);
  const toN = (q: bigint): bigint => notionalAtoms(q, mk.price, POS_SCALE) ?? U128_MAX;
  const cap = shortUsersCapNotional(mk.cM, tr.band, tr.overlay.m);
  return toN(usersShort) <= cap;
}

/** The short-side block alone, as reached by a fill (never reached on a blocked market). */
export function refShortCapOk(mk: RefMarket, tr: RefTrace, f: RefFill): boolean {
  return tr.blocked !== null || shortBlockOk(mk, tr, f);
}

/** The leverage block alone (:47948-47959) for a fill reaching |after| = q, as the program reads it once it gets there. */
export function refLeverageOk(mk: RefMarket, tr: RefTrace, eq: bigint, q: bigint): boolean {
  if (tr.blocked !== null || tr.imr === null) return false;
  const n = notionalAtoms(q, mk.price, POS_SCALE);
  return n !== null && leverageGateOk(eq, n, tr.imr);
}

export { I128_MAX, U128_MAX, U64_MAX };
