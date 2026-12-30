import { MktOff, moveCounters } from "../../../src/index.js";
import type { S } from "./r7-kit.js";
/** the market as one update to `price` leaves it, and the pushers at the same price */
export const jump = (s: S, price: bigint) => {
  s.w.warp(2n); s.w.post(s.x, price); const k = moveCounters(s.w.market(s.x.market), price, false, 0n), d = s.w.data(s.x.market);
  for (const [at, v] of [[MktOff.markPrice, price], [MktOff.kLong, k.kLong], [MktOff.kShort, k.kShort], [MktOff.lastOracleSlot, s.w.slot]] as const) d.writeBigUInt64LE(v, at);
  s.w.setData(s.x.market, s.w.programs.percolator, d);
};
