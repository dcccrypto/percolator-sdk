/**
 * What this package offers for pools that take signed orders (`../orders.ts`), for an app and a keeper: the trader's seat, the order that a trading key
 * signs, the way to the price servers (`OrderServers`), and what a wallet or a keeper sends itself. The fill is the price servers' transaction and is not offered here. A pool: `getRiskPool`.
 * Errors: `orderErrorText`.
 *
 * Getting out while the price servers are away is not in this library yet. The raw calls are: `askClose`, `settleClose`, `dropClose`, `closeWinner`, `closeUnder`, and `look` in front of `feedRelay.crank`.
 * Each is one instruction, and what the program refuses it says by its number (docs/pool-orders.md in percolator-lean). One that lands can have closed nothing: read the seat afterwards.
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
