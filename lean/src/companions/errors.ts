/**
 * Error codes of the add-on programs. Launcher 900-919, 1090-1099 and 1130-1135; feed relay 960-983; risk controller 1020-1055 (1040-1055: signed orders); push feed 1300-1318.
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
  riskController: { ranges: [[1020, 1055]], names: { ...RISK, ...OERR } },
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
  1042: "A close of this position is on its way. Wait for it, or cancel it after 10 seconds.",
  1044: "This device may no longer trade. Sign once with your wallet.",
  1045: "Another device was faster. Look at your position and try again.",
  1046: "Too slow. Nothing happened, try again.",
  1048: "The price is moving fast. Openings wait a moment.", 1050: "The price is moving fast. Openings wait a moment.",
  1049: "The price passed your limit. Nothing happened.",
  1051: "This market is full. Try a smaller order.",
  1052: "Not yet. A close that was asked on the chain waits for a price made after it, and can be cancelled after 10 seconds.", // settleClose (too early, or too late: ask again) and dropClose
  1054: "The trigger price has not been reached.",
  1055: "The pool has not lost that much, or this position is not against the pool.", // closeWinner only
};
/** the same for the words of the price servers, and of `OrderServers.send` ("late") */
const SERVER_TEXT: Readonly<Record<string, string>> = {
  form: WRONG_ORDER, seat: WRONG_ORDER, pool: "The price servers do not serve this pool.",
  old: "The price servers have just started. Nothing happened, try again.", over: ORDER_TEXT[1046], long: WRONG_ORDER, late: ORDER_TEXT[1046],
  number: ORDER_TEXT[1045], key: ORDER_TEXT[1044], asked: ORDER_TEXT[1042], small: "This order is too small for this market.",
  price: "There is no live price right now. Nothing happened, try again.", far: ORDER_TEXT[1050], worst: ORDER_TEXT[1049],
  busy: "The price servers are busy. Nothing happened, try again.", spoil: "Openings are stopped for you until tomorrow, because several of your orders failed by your own doing. Closing works.",
};
/** What to tell a trader for an error of `companions.poolOrders` (1040 to 1055) or a refusal of the price servers, or null: another number (1022 to 1039: `describeCompanionError`). */
export const orderErrorText = (code: number | string): string | null => (ORDER_TEXT as Readonly<Record<number, string>>)[code as number] ?? (Object.hasOwn(SERVER_TEXT, code) ? SERVER_TEXT[code] : null);
