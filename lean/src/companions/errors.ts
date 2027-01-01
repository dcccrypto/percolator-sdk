/**
 * Error codes of the add-on programs. Launcher 900-919, 1090-1099 and 1130-1136; feed relay 960-984; risk controller 1020-1055 (1040-1055: signed orders); push feed 1300-1318.
 * No code belongs to two of them. Toly's own codes (Core 100-131, 200-820): `explainLeanError`.
 */
import { LERR as LAUNCHER } from "./launcher.js";
import { RERR as RELAY } from "./feedrelay.js";
import { PFERR } from "./pushfeed.js";
import { RERR as RISK } from "./risk.js";
import { ASK_LIFE, OERR } from "./orders.js";
import type { CompanionName } from "./programs.js";

export interface CompanionErrorBand { ranges: readonly (readonly [number, number])[]; names: Readonly<Record<string, number>> }
export const COMPANION_ERROR_BANDS: Readonly<Record<CompanionName, CompanionErrorBand>> = {
  launcher: { ranges: [[900, 919], [1090, 1099], [1130, 1136]], names: LAUNCHER },
  feedRelay: { ranges: [[960, 984]], names: { ...RELAY, /** Crank of a user market in which there are positions: its pool is missing (`crank(.., { pool })`) or is not its own */ noPool: 984 } },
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
  1042: `A close of this position is on its way. Wait for it. If you asked for it yourself, you can cancel it after ${ASK_LIFE} seconds.`,
  1044: "This device may no longer trade. Sign once with your wallet.",
  1045: "Another device was faster. Look at your position and try again.",
  1046: "Too slow. Nothing happened, try again.",
  1048: "The price is moving fast. Nothing happened, try again in a moment.", 1050: "The price is moving fast. Nothing happened, try again in a moment.",
  1049: "The price passed your limit. Nothing happened.",
  1051: "This market is full. Try a smaller order.",
  1052: `Not yet, try again in a moment. A close that was asked on the chain waits for a price made after it. It can be cancelled after ${ASK_LIFE} seconds, and one that the pool asked for only after a minute.`, // settleClose (too early, or too late: ask again), dropClose, closeSeat in the slot of openSeat
  1054: "The trigger price has not been reached.",
  1055: "There is nothing to close here now: the pool has not lost that much, the position is not against it, or neither side is too large for it.", // closeWinner and a keeper's closeTwo, up to controller c38: since then they succeed and change nothing
};
/** the same for the words of the price servers, and of `OrderServers.send` ("late") */
const SERVER_TEXT: Readonly<Record<string, string>> = {
  form: WRONG_ORDER, seat: WRONG_ORDER, pool: "The price servers do not serve this pool.",
  old: "The price servers have just started. Nothing happened, try again.", over: ORDER_TEXT[1046], long: WRONG_ORDER, late: ORDER_TEXT[1046],
  number: ORDER_TEXT[1045], key: ORDER_TEXT[1044], asked: ORDER_TEXT[1042], small: "This order is too small for this market.",
  price: "There is no live price right now. Nothing happened, try again.", far: ORDER_TEXT[1050], worst: ORDER_TEXT[1049],
  busy: "The price servers are busy. Nothing happened, try again.", flat: "There is no position to close.", twice: "Another order of yours may still fill. Try again in a few seconds.",
  spoil: "The price servers take no more orders from you for a while, because too many of them failed by your own doing. You can still close on the chain.",
};
/** What to tell a trader for an error of `companions.poolOrders` (1040 to 1055) or a refusal of the price servers, or null: another number (1022 to 1039: `describeCompanionError`). */
export const orderErrorText = (code: number | string): string | null => {
  for (const words of [ORDER_TEXT, SERVER_TEXT] as Readonly<Record<number | string, string>>[]) if (Object.hasOwn(words, code)) return words[code]!;
  return null;
};
