/**
 * Custom-error bands of the add-on programs: launcher 900-919 (+1090-1099, 1130-1135), beta-gate 920-939, feed-relay 960-983,
 * position custody 980-999, risk controller 1020-1039, long-tail vault 1040-1059 (+1120-1129), buffer tranche 1060-1090, push feed 1300-1318. FeedRelay and PositionCustody share 980-983, so a
 * code alone is ambiguous there and must be resolved by the failing program. Toly's own codes (Core 100-131, 200-820) are
 * described by `explainLeanError`.
 */
import { LERR as LAUNCHER } from "./launcher.js";
import { GERR } from "./betagate.js";
import { RERR as RELAY } from "./feedrelay.js";
import { PFERR } from "./pushfeed.js";
import { CERR } from "./custody.js";
import { RERR as RISK } from "./risk.js";
import { BERR } from "./btranche.js";
import { LERR as LTV } from "./ltv.js";
import { customErrorCode, leanErrorName } from "../core2/errors.js";
import type { CompanionName } from "./ops.js";
import type { CompanionDeployment } from "./deployment.js";

export type CompanionErrorBand = {
  ranges: readonly (readonly [number, number])[]; names: Readonly<Record<string, number>>;
  /** Codes of ANOTHER companion this program raises under its own program id (an inlined call, not a CPI). Consulted only when the failing program is given. */
  alsoRaises?: { from: CompanionName; names: Readonly<Record<string, number>> };
};
export type CompanionErrorBands = Readonly<Record<CompanionName, CompanionErrorBand>>;

/** the named entries of a vendored error table; a name the table does not have is an error (a re-vendor that renames one must not silently drop it) */
const pick = (t: Readonly<Record<string, number>>, keys: readonly string[]): Readonly<Record<string, number>> =>
  Object.fromEntries(keys.map((k) => { if (!(k in t)) throw new Error(`error table has no "${k}"`); return [k, t[k]]; }));

/** Data-driven: re-vendoring only changes the imported name tables; the ranges are the spec bands plus later non-contiguous additions. */
export const COMPANION_ERROR_BANDS: CompanionErrorBands = {
  launcher: { ranges: [[900, 919], [1090, 1099], [1130, 1135]], names: LAUNCHER },
  betaGate: { ranges: [[920, 939]], names: GERR },
  /** spec band 960-979; the relay's source-identity rounds also use 980 notUpgradeAuth and 981 notPinnable, and markets on a pusher feed 982 userTerms and
   *  983 oiCap (980 to 983 are shared with PositionCustody) */
  feedRelay: { ranges: [[960, 979], [980, 983]], names: RELAY },
  pushFeed: { ranges: [[1300, 1318]], names: PFERR },
  positionCustody: { ranges: [[980, 999]], names: CERR },
  riskController: { ranges: [[1020, 1039]], names: RISK },
  longTailVault: { ranges: [[1040, 1059], [1120, 1129]], names: LTV },
  /** spec band is 1060-1079; BufferTranche v6 also uses 1080-1086 and 1088-1089 (BERR), so the band is read as 1060-1089 here.
   *  v7 adds priceGuard 1090, which the Launcher also uses (oracleTerms): a refusal of 1090 is ambiguous unless the failing program is given. */
  bufferTranche: {
    ranges: [[1060, 1090]], names: BERR,
    /** InitTranche inlines Launcher.verifiedNow (Launcher.lean verifiedNow -> checkCfg, oracleReadNowInto -> legReadInto), so it can fail with these Launcher
     *  codes under the BufferTranche program id: cfgMismatch 904, badAdapter/badRelay 913, badVersion 1092, notPinnable 1131. Named only when the program is known. */
    alsoRaises: { from: "launcher", names: pick(LAUNCHER, ["cfgMismatch", "badAdapter", "badRelay", "badVersion", "notPinnable"]) },
  },
};

export interface CompanionError {
  /** null only for an ambiguous result (see `candidates`) */
  companion: CompanionName | null;
  code: number;
  name: string;
  /** present only when more than one companion defines the code and no companion was given */
  candidates?: CompanionError[];
}

const inRanges = (b: CompanionErrorBand, code: number): boolean => b.ranges.some(([lo, hi]) => code >= lo && code <= hi);
const nameIn = (b: CompanionErrorBand, code: number): string => {
  const names = Object.entries(b.names).filter(([, v]) => v === code).map(([k]) => k);
  return names.length ? names.join(" | ") : `unnamed(${code})`;
};

/**
 * Resolve a custom code against a band table. With `companion`, ONLY that companion's own ranges and names are consulted.
 * Without it, a code claimed by exactly one companion resolves to it; a code claimed by several (980 to 983: FeedRelay and
 * PositionCustody) returns `{ companion: null, name: "ambiguous: a.x | b.y", candidates }`.
 */
export function resolveCompanionError(bands: CompanionErrorBands, code: number, companion?: CompanionName): CompanionError | null {
  if (companion !== undefined) {
    const b = bands[companion];
    if (!b) return null;
    if (inRanges(b, code)) return { companion, code, name: nameIn(b, code) };
    const r = b.alsoRaises;
    const via = r ? Object.entries(r.names).filter(([, v]) => v === code).map(([k]) => `${r.from}.${k}`) : [];
    return via.length ? { companion, code, name: via.join(" | ") } : null;
  }
  const hits = (Object.entries(bands) as [CompanionName, CompanionErrorBand][])
    .filter(([, b]) => inRanges(b, code)).map(([c, b]): CompanionError => ({ companion: c, code, name: nameIn(b, code) }));
  if (hits.length === 0) return null;
  if (hits.length === 1) return hits[0];
  return { companion: null, code, name: `ambiguous: ${hits.map((h) => `${h.companion}.${h.name}`).join(" | ")}`, candidates: hits };
}

/** The companion error for a custom code, or null outside every companion range. Aliases (two names, one code) join with " | ". Pass `companion` (see companionForProgram) whenever the failing program is known. */
export function describeCompanionError(code: number, companion?: CompanionName): CompanionError | null {
  return resolveCompanionError(COMPANION_ERROR_BANDS, code, companion);
}

/** Any Lean-stack error code: a companion first (the given one only, if any), then Toly's tables ("custom:<n>" when unknown). */
export function describeError(code: number, companion?: CompanionName): string {
  const c = describeCompanionError(code, companion);
  if (c) return c.companion ? `${c.companion}.${c.name}` : c.name;
  return leanErrorName(code);
}

/** Which companion a program id belongs to in this deployment, or null (Toly's programs, unknown ids). */
export function companionForProgram(deployment: CompanionDeployment, programId: { toBase58(): string } | string): CompanionName | null {
  const id = typeof programId === "string" ? programId : programId.toBase58();
  for (const [name, pk] of Object.entries(deployment.programs) as [CompanionName, { toBase58(): string } | undefined][]) {
    if (pk && pk.toBase58() === id) return name;
  }
  return null;
}

/**
 * The program that raised a custom error, from "Program <id> failed: custom program error: 0x.." in a thrown error's logs / message.
 * An error inside a CPI is logged by the inner program first and then by every caller that passes it on with the same code, so the
 * origin is the FIRST failure line that carries the transaction's code (`code`, default: `customErrorCode(e)`); when no line carries
 * it (a caller returned a code of its own) the last failure line is used.
 */
export function failingProgramOf(e: unknown, code: number | null = customErrorCode(e)): string | null {
  const parts: string[] = [];
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; logs?: unknown };
    if (Array.isArray(o.logs)) parts.push(...o.logs.map(String));
    if (typeof o.message === "string") parts.push(o.message);
  } else if (e !== undefined && e !== null) parts.push(String(e));
  const fails = [...parts.join("\n").matchAll(/Program (\w{32,44}) failed: custom program error: 0x([0-9a-f]+)/gi)].map((m) => ({ id: m[1], code: parseInt(m[2], 16) }));
  if (fails.length === 0) return null;
  return (code === null ? undefined : fails.find((f) => f.code === code))?.id ?? fails[fails.length - 1].id;
}

/** Name the custom error carried by a failed transaction, dispatching on the failing program when the deployment knows it. Null when the error carries no custom code. */
export function describeTxFailure(e: unknown, deployment?: CompanionDeployment): string | null {
  const code = customErrorCode(e);
  if (code === null) return null;
  const pid = failingProgramOf(e, code);
  const companion = deployment && pid ? companionForProgram(deployment, pid) : null;
  return describeError(code, companion ?? undefined);
}
