/** Rows of the hunt before the public review (HUNT6: L9). examples/quickstart.mjs: the node fails at its k-th call, for every k; then the program is run again. The money has to come back, and a stop has to say where the money is. */
import { afterEach, expect, it, vi } from "vitest";
import { type Connection } from "@solana/web3.js";
import { U, failed, po, setUp } from "./r7-kit.js";
afterEach(() => { vi.unstubAllGlobals(); });
const CALLS = ["getMultipleAccountsInfo", "getProgramAccounts", "getTokenAccountBalance", "getLatestBlockhash", "sendRawTransaction", "getSignatureStatuses", "getMinimumBalanceForRentExemption"] as const;
/** `after`: the call does its work and then the answer is lost */
for (const after of [false, true]) it(`stopped at every call of the node (${after ? "answer lost" : "call refused"}), run again: all money back`, async () => {
  const silent: string[] = [], stuck: string[] = []; let k = 0, stops = 0;
  for (const until = Date.now() + 40_000; Date.now() < until; k++) {
    const s = setUp(); let n = 0, at = "";
    for (const c of CALLS) { const f = (s.conn as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[c]; Object.assign(s.conn, { [c]: async (...a: unknown[]) => { if (n++ === k) { at = c; if (after) await f(...a); throw new Error("node down"); } return f(...a); } }); }
    const said = await failed(s.quick()); if (!at) break;
    if (said !== "it went through") stops++;
    if (said !== "it went through" && s.w.tokens(s.ata) < 99n * U && !/trading account \w+: run this program again/.test(said)) silent.push(`${k} ${at}: ${said}`);
    if (await po.readSeat(s.conn as Connection, s.x.keys, s.me)) { const again = await failed(s.quick()); if (again !== "it went through" || await po.readSeat(s.conn as Connection, s.x.keys, s.me)) stuck.push(`${k} ${at}: ${again}`); }
    if (s.w.tokens(s.ata) < 99n * U) stuck.push(`${k} ${at}: money ${s.w.tokens(s.ata)}`);
  }
  expect(stuck).toEqual([]); expect(silent).toEqual([]);
});
