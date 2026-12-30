/** what the rows of `leaveWithoutServers` share (r42, r44) */
import { vi } from "vitest";
import { companions } from "../../../src/index.js";
import { PRICE, world } from "./r40-kit.js";
import { still } from "./r7-kit.js";
const { poolOrders: po } = companions, realSet = setTimeout;
export type W = Awaited<ReturnType<typeof world>>; export type Args = Partial<Parameters<typeof po.leaveWithoutServers>[1]>;
export const pct = (long: boolean, x: bigint) => (PRICE * (long ? 1000n - x : 1000n + x)) / 1000n;
export class Stopped extends Error {}
/** The chain's clock is the only one, and nobody works but the pushers: they agree every `every` s on `px`. Every pause of the call lets that time pass. `kill`: after so many pauses the program is gone */
export const clock = (a: W, o: { every: (i: number) => number; px: () => bigint; kill?: number; onPause?: (n: number) => void }) => {
  still(a.s); const { w, x } = a, s0 = w.slot, t0 = Date.now(), at = () => Number(w.slot - s0) * 400; let next = o.every(0) * 1000, i = 1, n = 0;
  const pass = (ms: number) => { const to = at() + ms; while (next <= to) { const d = BigInt(Math.round((next - at()) / 400)); if (d > 0n) w.warp(d); w.post(x, o.px()); next += o.every(i++) * 1000; } const d = BigInt(Math.round((to - at()) / 400)); if (d > 0n) w.warp(d); };
  vi.spyOn(Date, "now").mockImplementation(() => t0 + at());
  vi.stubGlobal("setTimeout", (f: () => void, ms = 0) => { if (ms !== 2_000) return realSet(f, ms); if (o.kill === ++n) throw new Stopped(); pass(ms); o.onPause?.(n); return realSet(f, 0); });
  return { pass, s: () => at() / 1000, revive: (kill?: number) => { n = 0; o.kill = kill; } };
};
export const leave = async (a: W, o: Args = {}) => { const lines: string[] = [], r = await po.leaveWithoutServers(a.conn, { wallet: a.s.wallet, pool: a.pool, log: (l) => lines.push(l), ...o }); return { ...r, lines }; };
