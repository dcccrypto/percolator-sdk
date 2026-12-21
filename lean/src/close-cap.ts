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
