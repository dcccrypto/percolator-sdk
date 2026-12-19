import type { PublicKey } from "@solana/web3.js";

/** `(program, ...rest) => T` becomes `(...rest) => T` */
export type DropProgram<F> = F extends (p: PublicKey, ...r: infer R) => infer T ? (...r: R) => T : never;
export type Bound<M, K extends keyof M> = { [P in K]: DropProgram<M[P]> };

/** Fix the program id (first parameter) of the named builders of a vendored client module. No behaviour is added. */
export function bindProgram<M extends object, K extends keyof M & string>(mod: M, program: PublicKey, names: readonly K[]): Bound<M, K> {
  const out: Record<string, unknown> = {};
  for (const n of names) {
    const f = mod[n] as unknown;
    if (typeof f !== "function") throw new Error(`bindProgram: ${n} is not a function`);
    out[n] = (...a: unknown[]) => (f as (...x: unknown[]) => unknown)(program, ...a);
  }
  return out as Bound<M, K>;
}
