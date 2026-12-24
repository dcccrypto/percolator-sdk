/**
 * Error codes of the add-on programs. Launcher 900-919, 1090-1099 and 1130-1135; feed relay 960-983; risk controller 1020-1054 (1040-1054: signed orders); push feed 1300-1318.
 * No code belongs to two of them. Toly's own codes (Core 100-131, 200-820): `explainLeanError`.
 */
import { LERR as LAUNCHER } from "./launcher.js";
import { RERR as RELAY } from "./feedrelay.js";
import { PFERR } from "./pushfeed.js";
import { RERR as RISK } from "./risk.js";
import { OERR } from "./orders.js";
import type { CompanionName } from "./programs.js";

export interface CompanionErrorBand { ranges: readonly (readonly [number, number])[]; names: Readonly<Record<string, number>> }
export const COMPANION_ERROR_BANDS: Readonly<Record<CompanionName, CompanionErrorBand>> = {
  launcher: { ranges: [[900, 919], [1090, 1099], [1130, 1135]], names: LAUNCHER },
  feedRelay: { ranges: [[960, 983]], names: RELAY },
  pushFeed: { ranges: [[1300, 1318]], names: PFERR },
  riskController: { ranges: [[1020, 1054]], names: { ...RISK, ...OERR } },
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

const WRONG_ORDER = "Something is wrong with this order. Nothing happened.";
/** the sentence for the trader, by the number of a signed order's error */
const ORDER_TEXT: Readonly<Record<(typeof OERR)[keyof typeof OERR], string>> = {
  1040: "This pool takes signed orders only.", // to an app: a bug in it, the program's Trade does not work in this pool
  1041: WRONG_ORDER, 1043: WRONG_ORDER, 1047: WRONG_ORDER, 1053: WRONG_ORDER,
  1042: "You asked for a close. Wait for it, or cancel it after 10 seconds.",
  1044: "This device may no longer trade. Sign once with your wallet.",
  1045: "Another device was faster. Look at your position and try again.",
  1046: "Too slow. Nothing happened, try again.",
  1048: "The price is moving fast. Openings wait a moment.", 1050: "The price is moving fast. Openings wait a moment.",
  1049: "The price passed your limit. Nothing happened.",
  1051: "This market is full. Try a smaller order.",
  1052: "Not yet.", // settle or cancel came too early or too late
  1054: "The trigger price has not been reached.",
};
/** What to tell a trader for an error of `companions.poolOrders` (1040 to 1054), or null: another number (1022 to 1039: `describeCompanionError`). */
export const orderErrorText = (code: number): string | null => (ORDER_TEXT as Readonly<Record<number, string>>)[code] ?? null;
