/** Compare what the math says with what the chain holds. */
import { PublicKey } from "@solana/web3.js";
import { expect } from "vitest";
import type { Market, Portfolio } from "../../src/index.js";
import type { World } from "./world.js";

export const plain = (v: unknown): unknown => {
  if (v instanceof PublicKey) return v.toBase58();
  if (typeof v === "bigint") return `${v}n`;
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
};
export function samePortfolio(w: World, address: PublicKey, expected: Portfolio, what = "portfolio") {
  expect(plain(w.portfolio(address)), what).toEqual(plain(expected));
}
export function sameMarkets(w: World, expected: ReadonlyMap<string, Market>, what = "market") {
  for (const [k, m] of expected) expect(plain(w.market(new PublicKey(k))), `${what} ${k.slice(0, 6)}`).toEqual(plain(m));
}
