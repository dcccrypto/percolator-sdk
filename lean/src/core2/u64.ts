/** u64 arithmetic with the program's rounding and the program's refusals (a result that does not fit throws). */
import { U64_MAX } from "./constants.js";
import { leanErrorName } from "./errors.js";

/** The program would refuse here. `code` is its custom error number; null for a runtime error (bad account, overflow). */
export class Refused extends Error {
  constructor(readonly code: number | null, readonly reason: string = code === null ? "refused" : leanErrorName(code)) {
    super(`the program would refuse: ${reason}${code === null ? "" : ` (${code})`}`);
    this.name = "Refused";
  }
}
export function need(ok: boolean, code: number | null, reason?: string): asserts ok {
  if (!ok) throw new Refused(code, reason);
}
export const MOST = U64_MAX;
const fits = (x: bigint): bigint => { need(x >= 0n && x <= U64_MAX, null, "arithmeticOverflow"); return x; };
export const add = (a: bigint, b: bigint): bigint => fits(a + b);
export const sub = (a: bigint, b: bigint, code: number | null = null): bigint => { need(a >= b, code, code === null ? "arithmeticOverflow" : undefined); return a - b; };
export const mul = (a: bigint, b: bigint): bigint => fits(a * b);
export const min = (a: bigint, b: bigint): bigint => (a <= b ? a : b);
export const max = (a: bigint, b: bigint): bigint => (a <= b ? b : a);
/** a - b, or 0 if b is larger */
export const excess = (a: bigint, b: bigint): bigint => (b <= a ? a - b : 0n);
/** a + b, or the largest number */
export const plus = (a: bigint, b: bigint): bigint => a + min(b, MOST - a);
export const mulDivFloor = (a: bigint, b: bigint, d: bigint): bigint => { need(d > 0n, null, "divideByZero"); return fits((a * b) / d); };
export const mulDivCeil = (a: bigint, b: bigint, d: bigint): bigint => { need(d > 0n, null, "divideByZero"); return fits((a * b + d - 1n) / d); };
/** a * b / d rounded down, or the largest number */
export const shareDown = (a: bigint, b: bigint, d: bigint): bigint => (d === 0n ? MOST : min((a * b) / d, MOST));
/** a * b / d rounded up, or the largest number */
export const shareUp = (a: bigint, b: bigint, d: bigint): bigint => {
  const q = shareDown(a, b, d);
  return q === MOST || q * d === a * b ? q : q + 1n;
};
