/**
 * Core `legCloseCapU64` (Kernels.lean, a653dcf): the EFFECTIVE (ADL-scaled) quantity a NETTED trade can close of one leg.
 * A NETTED trade works in effective units: it closes min(qty, cap) of the leg and opens the surplus as a FRESH position on the
 * other side, so a "close" that sends the raw basis on an ADL-reduced side (oi < raw) flips or reverts. Send at most this.
 *   0 when the leg is empty or the side has no OI / no raw basis; rLeg capped by oi when oi == raw;
 *   else min(floor(rLeg * oi / raw), oi).
 */
export function legCloseCapU64(rawBasis: bigint, oiSide: bigint, rawSide: bigint): bigint {
  if (rawBasis === 0n || oiSide === 0n || rawSide === 0n) return 0n;
  if (oiSide === rawSide) return rawBasis < oiSide ? rawBasis : oiSide;
  const q = (rawBasis * oiSide) / rawSide;
  return q < oiSide ? q : oiSide;
}

/** one leg of a mode-1 (CLOSE) trade: its raw basis and its market side's (oi, rawBasis) */
export interface CloseLeg { rawBasis: bigint; oiSide: bigint; rawSide: bigint }

/** Core `proportionalRawRedU64` (Kernels.lean, a653dcf) */
function proportionalRawRed(qty: bigint, rawLeg: bigint, rawSide: bigint, oiSide: bigint): bigint {
  if (oiSide === 0n || rawSide === 0n) return rawLeg;
  if (oiSide === rawSide) return qty < rawLeg ? qty : rawLeg;
  const c = (qty * rawSide + oiSide - 1n) / oiSide;
  const r1 = c === 0n ? 1n : c;
  return r1 < rawLeg ? r1 : rawLeg;
}

/**
 * Would Core's mode-1 trade (`sideCapAndRedU64` + `bilateralReduceCore` with requirePosRemEff) accept closing `qty` of BOTH legs?
 * Besides qty <= each leg's cap, a leg that is left non-empty must still have a close cap > 0 on the post-trade market, else Core reverts (invalidParams).
 * `a` and `b` sit on opposite market sides, so both sides' OI shrink by qty.
 */
export function closeModeQtyAccepted(qty: bigint, a: CloseLeg, b: CloseLeg): boolean {
  if (qty <= 0n) return false;
  for (const l of [a, b]) {
    if (qty > l.oiSide || qty > legCloseCapU64(l.rawBasis, l.oiSide, l.rawSide)) return false;
  }
  for (const l of [a, b]) {
    const red = qty === legCloseCapU64(l.rawBasis, l.oiSide, l.rawSide) ? l.rawBasis : proportionalRawRed(qty, l.rawBasis, l.rawSide, l.oiSide);
    if (red <= 0n || red > l.rawBasis || red > l.rawSide) return false;
    const oi2 = l.oiSide - qty, raw2 = l.rawSide - red, left = l.rawBasis - red;
    if (oi2 > raw2) return false;
    if (left > 0n) {
      const cap2 = raw2 === 0n ? 0n : oi2 >= raw2 ? left : (left * oi2) / raw2;
      if (cap2 === 0n) return false;
    }
  }
  return true;
}

/** the largest qty <= `max` that `closeModeQtyAccepted` (looks down at most `maxSteps` units, since acceptance is not monotone); 0n if none */
export function largestAcceptedCloseQty(max: bigint, a: CloseLeg, b: CloseLeg, maxSteps = 256n): bigint {
  for (let q = max, n = 0n; q > 0n && n <= maxSteps; q--, n++) if (closeModeQtyAccepted(q, a, b)) return q;
  return 0n;
}
