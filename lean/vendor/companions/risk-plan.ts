/**
 * Exit-case model for Companions.RiskController v8 (one LP + two receivers, DESIGN.md §3). A line-by-line port of the Lean
 * `simCap`, `simCapRed`, `simM1` (Toly's Core a653dcf `legCloseCap` K:246, `sideCapAndRedU64` K:889, mode 1
 * `bilateralReduceCore` K:901) and of `exitCase` / `splitJ` / handleTrade's close-all sizing. The theorem behind it is
 * `ExitV8.solo_exit_v8` (Companions/RiskControllerExitV8.lean): every case has a route that leaves the holder flat.
 * The on-chain program decides; this model is for clients and the e2e.
 */
export type Side = 0 | 1 | 2; // Core: 0 flat, 1 long, 2 short
export interface SimState { oiL: bigint; oiS: bigint; rawL: bigint; rawS: bigint; t: { side: Side; raw: bigint }; lp: { side: Side; raw: bigint } }
type Party = "t" | "lp";
const clone = (s: SimState): SimState => ({ ...s, t: { ...s.t }, lp: { ...s.lp } });
const oiOf = (s: SimState, side: Side) => (side === 1 ? s.oiL : s.oiS);
const rawOf = (s: SimState, side: Side) => (side === 1 ? s.rawL : s.rawS);
const setSide = (s: SimState, side: Side, oi: bigint, raw: bigint) => { if (side === 1) { s.oiL = oi; s.rawL = raw; } else { s.oiS = oi; s.rawS = raw; } };
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** Core `legCloseCap` (K:246). */
export const legCloseCap = (rawB: bigint, oi: bigint, raw: bigint) => (raw === 0n ? 0n : oi >= raw ? rawB : (rawB * oi) / raw);
/** Core `legCloseCapU64` (K:1128) of a party on `side`. */
export function simCap(s: SimState, p: Party, side: Side): bigint {
  const l = s[p]; if (side === 0 || l.side !== side || l.raw === 0n) return 0n;
  const oi = oiOf(s, side), raw = rawOf(s, side); if (oi === 0n || raw === 0n) return 0n;
  if (oi === raw) return min(l.raw, oi);
  return min((l.raw * oi) / raw, oi);
}
/** Core `proportionalRawRedU64` (K:514). */
const propRed = (qty: bigint, rLeg: bigint, rM: bigint, oi: bigint) => { if (oi === 0n || rM === 0n) return rLeg; if (oi === rM) return min(qty, rLeg);
  const c = cdiv(qty * rM, oi); return min(c === 0n ? 1n : c, rLeg); };
/** Core `sideCapAndRedU64` (K:888): raw burn, 0 where Core refuses. */
export function simCapRed(oi: bigint, rM: bigint, rLeg: bigint, qty: bigint): bigint {
  if (!(qty <= oi && rLeg > 0n && rM > 0n)) return 0n;
  const cap = oi === rM ? min(rLeg, oi) : min((rLeg * oi) / rM, oi);
  if (qty > cap) return 0n;
  const red = qty === cap ? rLeg : propRed(qty, rLeg, rM, oi);
  return red > 0n && rLeg >= red && rM >= red ? red : 0n;
}
const debit = (s: SimState, p: Party, r: bigint) => { s[p].raw -= r; if (s[p].raw === 0n) s[p].side = 0; };
const credit = (s: SimState, p: Party, side: Side, r: bigint) => { s[p].side = side; s[p].raw += r; };
/** Core mode 1 (K:1012-1050, `bilateralReduceCore` K:900-934). Error code on refusal, null on success. */
export function m1(s: SimState, pL: Party, pS: Party, qty: bigint): number | null {
  if (qty === 0n) return 103;
  if (s[pL].side !== 1 || s[pS].side !== 2) return 121;
  const redL = simCapRed(s.oiL, s.rawL, s[pL].raw, qty), redS = simCapRed(s.oiS, s.rawS, s[pS].raw, qty);
  if (redL === 0n || redS === 0n) return 103;
  const oiL = s.oiL - qty, oiS = s.oiS - qty, rML = s.rawL - redL, rMS = s.rawS - redS;
  if (!(oiL <= rML && oiS <= rMS)) return 103;
  if (s[pL].raw - redL > 0n && legCloseCap(s[pL].raw - redL, oiL, rML) === 0n) return 103;
  if (s[pS].raw - redS > 0n && legCloseCap(s[pS].raw - redS, oiS, rMS) === 0n) return 103;
  s.oiL = oiL; s.oiS = oiS; s.rawL = rML; s.rawS = rMS; debit(s, pL, redL); debit(s, pS, redS); return null;
}
/** v8 exit case (Lean `exitCase`): 0 hand-off into a flat / same-side LP; 1 the LP's opposite leg is Core dust (ClearDeadLeg it
 *  first); 3 mode 1 of q (c = q or c ≥ q + 2); 4 mode 4 of c + q2 (c ≤ q − 2); 5 |q − c| = 1 (Split first). */
export const exitCase = (lpOpp: boolean, q: bigint, c: bigint) => (!lpOpp ? 0 : c === 0n ? 1 : c === q || c >= q + 2n ? 3 : c + 2n <= q ? 4 : 5);
/** v8 Split size (Lean `splitJ`): q − c + 2 when c ≥ 4, else q. */
export const splitJ = (q: bigint, c: bigint) => (c >= 4n ? q + 2n - c : q);
/** handleTrade's close-all for the holder `s.t` against the LP `s.lp`: the exit case and the qty the RC sends (null = refused). */
export function closeAllPlan(s: SimState) {
  const side = s.t.side; if (side === 0) return { ec: 9, q: 0n, c: 0n, qty: null as bigint | null, j: 0n };
  const q = simCap(s, "t", side); const lpOpp = s.lp.side !== 0 && s.lp.side !== side; const c = lpOpp ? simCap(s, "lp", side === 1 ? 2 : 1) : 0n;
  const ec = q === 0n ? 9 : exitCase(lpOpp, q, c); let qty: bigint | null = null;
  const pL: "t" | "lp" = side === 1 ? "t" : "lp", pS: "t" | "lp" = side === 1 ? "lp" : "t";
  if (ec === 0 || ec === 3) qty = q;
  else if (ec === 4) { const w = clone(s); if (m1(w, pL, pS, c) === null) qty = c + simCap(w, "t", side); }
  else if (ec === 5) { const mm = min(c, q); const w = clone(s); if (m1(w, pL, pS, mm) === null && simCap(w, "t", side) === q - mm) qty = q; }
  return { ec, q, c, qty, j: ec === 5 ? splitJ(q, c) : 0n };
}
/** Build the simulated state from parsed Core accounts. */
export function simFrom(m: { oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint },
  tLeg: { sideName: string; rawBasis: bigint } | undefined, lpLeg: { sideName: string; rawBasis: bigint } | undefined): SimState {
  const leg = (l: { sideName: string; rawBasis: bigint } | undefined) => (!l || l.rawBasis === 0n || l.sideName === "flat" ? { side: 0 as Side, raw: 0n } : { side: (l.sideName === "long" ? 1 : 2) as Side, raw: l.rawBasis });
  return { oiL: m.oiLong, oiS: m.oiShort, rawL: m.rawBasisLong, rawS: m.rawBasisShort, t: leg(tLeg), lp: leg(lpLeg) };
}
