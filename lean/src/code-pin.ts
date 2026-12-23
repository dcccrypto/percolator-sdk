/**
 * Which program builds this SDK expects, as a CONFIGURABLE table.
 *
 * The vendored percolator-cli `abi.ts` carries `LEAN_REV` = d8dee78 and `LEAN_CODE` = the six d8dee78 ELFs (length + sha256). Nothing in the
 * vendored client or in this SDK enforces them against a cluster: they are data for deployment checks (and for vendor.test.ts). The pinned
 * Core is a653dcf, whose account/instruction ABI (Layout.lean) is byte-identical to d8dee78, but whose ELFs differ, so a deployment check
 * written against `LEAN_CODE` would reject a653dcf programs. This module is the override: a deployment names its own pin, the vendored
 * table stays untouched and is the default.
 *
 *   const pin = codePinFromJson({ rev: "a653dcf", code: { percolator: { len, sha256 }, ... all six ... } });
 *   codeMatches(pin, "percolator", elfBytes)   // true when length and sha256 equal the pinned ones
 *
 * No hash is invented here: the a653dcf lengths and sha256 values must come from the build that is deployed (the integration owner's build log).
 */
import { sha256 } from "@noble/hashes/sha256";
import { PROGRAM_SETS } from "./program-sets.js";
import { LEAN_CODE, LEAN_PROGRAMS, LEAN_REV, type LeanProgram } from "../vendor/percolator-cli/lean/abi.js";

export interface CodeHash { len: number; sha256: string; since?: string }
export interface CodePin { rev: string; code: Readonly<Record<LeanProgram, CodeHash>> }

/** the vendored default: Toly's d8dee78 build (what the vendored percolator-cli was written for) */
export const DEFAULT_CODE_PIN: CodePin = { rev: LEAN_REV, code: LEAN_CODE };

/** Parse `{ rev, code: { <program>: { len, sha256 } } }`. All six programs are required (a half-overridden table would mix two builds); a bad hash or length throws. */
export function codePinFromJson(j: unknown): CodePin {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("code pin: expected an object { rev, code }");
  const o = j as Record<string, unknown>;
  for (const f of Object.keys(o)) if (f !== "rev" && f !== "code") throw new Error(`code pin: unknown field "${f}"`);
  if (typeof o.rev !== "string" || !/^[0-9a-f]{7,40}$/.test(o.rev)) throw new Error("code pin: rev must be a git commit hash (7-40 hex)");
  const c = o.code as Record<string, any> | undefined;
  if (!c || typeof c !== "object") throw new Error("code pin: missing code table");
  for (const f of Object.keys(c)) if (!LEAN_PROGRAMS.includes(f as LeanProgram)) throw new Error(`code pin: unknown program "${f}"`);
  const code = {} as Record<LeanProgram, CodeHash>;
  for (const p of LEAN_PROGRAMS) {
    const e = c[p];
    if (!e) throw new Error(`code pin: program "${p}" is missing (all six are required)`);
    if (!Number.isInteger(e.len) || e.len <= 0) throw new Error(`code pin: ${p}.len must be a positive integer`);
    if (typeof e.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.sha256)) throw new Error(`code pin: ${p}.sha256 must be 64 lowercase hex chars`);
    code[p] = { len: e.len, sha256: e.sha256, ...(typeof e.since === "string" ? { since: e.since } : {}) };
  }
  return { rev: o.rev, code };
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
/** true when `elf` has exactly the pinned length and sha256 for `program` */
export function codeMatches(pin: CodePin, program: LeanProgram, elf: Uint8Array): boolean {
  const e = pin.code[program];
  return !!e && elf.length === e.len && hex(sha256(elf)) === e.sha256;
}

/** The set ("release" | "track") whose build of `program` is exactly `elf`, or null. `program` is a key of PROGRAM_SETS (the six core programs and the add-ons). */
export function programSetOf(program: string, elf: Uint8Array): ProgramSetName | null {
  const h = hex(sha256(elf));
  for (const set of Object.keys(PROGRAM_SETS) as ProgramSetName[]) {
    const e = (PROGRAM_SETS[set] as Readonly<Record<string, CodeHash>>)[program];
    if (e && e.len === elf.length && e.sha256 === h) return set;
  }
  return null;
}
export type ProgramSetName = keyof typeof PROGRAM_SETS;
export { PROGRAM_SETS };
