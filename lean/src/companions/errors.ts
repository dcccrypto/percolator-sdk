/**
 * Error codes of the add-on programs. Launcher 900-919, 1090-1099 and 1130-1135; feed relay 960-983; risk controller 1020-1039; push feed 1300-1318.
 * No code belongs to two of them. Toly's own codes (Core 100-131, 200-820): `explainLeanError`.
 */
import { LERR as LAUNCHER } from "./launcher.js";
import { RERR as RELAY } from "./feedrelay.js";
import { PFERR } from "./pushfeed.js";
import { RERR as RISK } from "./risk.js";
import type { CompanionName } from "./programs.js";

export interface CompanionErrorBand { ranges: readonly (readonly [number, number])[]; names: Readonly<Record<string, number>> }
export const COMPANION_ERROR_BANDS: Readonly<Record<CompanionName, CompanionErrorBand>> = {
  launcher: { ranges: [[900, 919], [1090, 1099], [1130, 1135]], names: LAUNCHER },
  feedRelay: { ranges: [[960, 983]], names: RELAY },
  pushFeed: { ranges: [[1300, 1318]], names: PFERR },
  riskController: { ranges: [[1020, 1039]], names: RISK },
};

export interface CompanionError { companion: CompanionName; code: number; name: string }

/** The add-on error behind a code, or null. `companion`: the program that failed; then only its own codes count. */
export function describeCompanionError(code: number, companion?: CompanionName): CompanionError | null {
  for (const [c, b] of Object.entries(COMPANION_ERROR_BANDS) as [CompanionName, CompanionErrorBand][]) {
    if ((companion !== undefined && c !== companion) || !b.ranges.some(([lo, hi]) => code >= lo && code <= hi)) continue;
    const names = Object.entries(b.names).filter(([, v]) => v === code).map(([k]) => k);
    return { companion: c, code, name: names.join(" | ") || `unnamed(${code})` };
  }
  return null;
}
