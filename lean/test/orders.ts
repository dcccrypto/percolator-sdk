import type { TransactionInstruction } from "@solana/web3.js";
import { IX, type MatcherOrder } from "../src/index.js";

/** the orders that a built TradeWithMatcher instruction carries (market = the account after the seven fixed ones) */
export function decodeMatcherOrders(ix: TransactionInstruction): Required<MatcherOrder>[] | null {
  const d = ix.data;
  if (!d.length || d[0] !== IX.TradeWithMatcher || (d.length - 1) % 18 !== 0 || ix.keys.length !== 7 + (d.length - 1) / 18) return null;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return ix.keys.slice(7).map((k, i) => ({
    market: k.pubkey, onlyReduce: d[1 + 18 * i] !== 0, buy: d[2 + 18 * i] !== 0, qty: v.getBigUint64(3 + 18 * i, true), limit: v.getBigUint64(11 + 18 * i, true),
  }));
}
