/**
 * What this package offers for pools that take signed orders (`../orders.ts`), for an app and a keeper: the trader's seat, the order that a trading key
 * signs, the way to the price servers (`OrderServers`), and what a wallet or a keeper sends itself. The fill is the price servers' transaction and is not offered here. A pool: `getRiskPool`.
 * Errors: `orderErrorText`.
 *
 * Closing without the price servers: no function here chooses a step. Each call is one instruction, and the program says by its code what it refuses:
 * - `askClose` (the owner): 1042 a wish is there already, 1044 a value that it does not take.
 * - `dropClose` (the owner): 1042 there is no wish, 1052 before `ASK_LIFE` seconds are over.
 * - `settleClose` (anybody, `fresh` of the seat's account and of the pool's in front, for each that holds a position): 1052 not yet or too late (a price that our pushers agreed on 15 slots after the wish or later, 60 slots old at most, until
 *   `PUSH_LIFE`; Pyth: `ASK_DELAY` to `ASK_LIFE`), or a `near` wish further than a tenth from the mark; 106 the market has had no price for `maxStaleness` slots, `crank` first; 108 the settled money of the seat does not pay the way from the mark to
 *   the price (it may be owed a gain: `fresh` of the seats that lost it); 107 what stays open would not have its margin, the pool has no room, or, from `fresh`, the seat has lost more than it has (`closeUnder`); 1041 the seat is closed. It can land
 *   without a close: there is no wish, or the wish ends because its worst price is missed, or because the price is further from the mark than Core trades and the pool does not hold all of the other side. Read the seat afterwards.
 * - `closeUnder` (anybody): 106 as above, `crank` first.
 */
export {
  SEAT_SIZE, KEYS, ORDER_SIZE, ORDER_TAG, ALL, MAX_PRICE, MOST_SLOTS, REST_BIT, FRESH_SLOTS, ASK_DELAY, ASK_LIFE, PUSH_DELAY, PUSH_AGE, PUSH_LIFE, ORDER_GAP, OERR,
  deriveSeat, parseSeat, seatFields, mayTrade, restFree, restOpen, fillEvent,
  orderMessage, parseOrder, orderIx, signOrderIx,
  prepareSeatIxs, openSeat, seatRecord, setKey, seatWithdraw, cancelResting, askClose, dropClose, closeSeat,
  settleClose, contractsOf, lossBook, markWaits, needsLook, look, closeWinner, closeUnder, fresh,
} from "../orders.js";
export type { Order, Pool, Seat } from "../orders.js";
export { closeLine, findSeats, readSeat, newSeatIxs, seatWithdrawable, type FoundSeat } from "../seat-read.js";
export { OrderServers, type Desk, type OrderSocket, type OrderResult, type TradingKey } from "../order-servers.js";
