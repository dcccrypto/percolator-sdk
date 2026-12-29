/** What the README shows is the example that the tests run, what it names is there, and its two formulas are the limit that they say. */
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { companions } from "../../src/index.js";
import { ORDER_SIZE } from "../../src/companions/orders.js";
import { RC_CFG_ORDERS } from "../../src/companions/risk.js";
import { spansOf, wrongNames } from "./readme-names.js";

const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8"), all = read("README.md"), prose = all.replace(/```[\s\S]*?```/g, "");
it.each(["pool"])("the README shows examples/%s.mjs as it is", (name) => {
  const blocks = [...all.matchAll(/```(?:js|ts|javascript)\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  expect(blocks).toContain(read(`examples/${name}.mjs`).trim());
});
it("every name in the README is there, and every call takes the arguments that it shows", () => {
  expect(spansOf(all).length).toBeGreaterThan(100); expect(wrongNames(all)).toEqual([]);
  for (const f of ["src/core2/snapshot.ts", "src/client.ts", "src/pool.ts", "src/deployment.ts", "src/tx.ts", "src/companions/PINS.json", "src/companions/public"]) expect(existsSync(new URL(`../../${f}`, import.meta.url)), f).toBe(true);
}, 60_000);
it("its limits: 1 % and the pool's part above the price for a buyer, below it for a seller", () => {
  const sums = spansOf(all).filter((s) => s.startsWith("markPrice *")), of = (s: string) => new Function("markPrice", "ORDER_GAP", "costBps", `return ${s}`)(200_000_000n, companions.poolOrders.ORDER_GAP, 200n) as bigint;
  expect(sums.map(of)).toEqual([206_040_000n, 194_040_000n]); expect(ORDER_SIZE).toBe(96); expect(prose).toContain("You sign 96 bytes"); expect(prose).toContain(`(\`riskCfg.version\` ${RC_CFG_ORDERS - 1})`);
});
it("leaveWithoutServers: the numbers are the ones that it takes, the two tables name every argument and every result, and nothing else", () => {
  const src = read("src/companions/leave.ts"), call = spansOf(all).find((s) => s.startsWith("left = "))!, keys = (type: string) => [...new RegExp(`export type ${type} = \\{([\\s\\S]*?)\\n\\};`).exec(src)![1].matchAll(/\*\/ (\w+)\??:/g)].map((m) => m[1]);
  const table = (head: string) => prose.split(`| ${head} |`)[1].split("\n\n")[0].split("\n").slice(2).flatMap((l) => [...l.split("|")[1].matchAll(/`(\w+)`/g)].map((m) => m[1]));
  expect([/ms = ([\d_]+)/.exec(src)![1], /gapBps = (\d+n)/.exec(src)![1]]).toEqual([/ms: ([\d_]+)/.exec(call)![1], /gapBps: (\d+n)/.exec(call)![1]]);
  expect(table("Argument | What it is")).toEqual(keys("LeaveArgs")); expect(table("Result | What it says")).toEqual(keys("LeaveResult")); expect(keys("LeaveArgs").filter((k) => new RegExp(`\\*/ ${k}:`).test(src))).toEqual(["wallet", "pool"]);
});
// two addresses or two sides in the wrong places compile all the same. These words are what the named rows run on the programs: who changes one changes the other
it.each([
  ["poolOrders.findSeats(connection, addons.programs.riskController, wallet)", "r40-kit, `found`"], ["`buys: false` for a long, `buys: true` for a short", "r39: closing"], ["To buy: `markPrice * (10_000n + ORDER_GAP)", "r39: the price is at most"], ["To sell: `markPrice * (10_000n - ORDER_GAP)", "r39: the price is at most"],
  ["`holderPortfolio`: the seat's `portfolio`, `holderOwner`: its `address`", "r41: what seatWithdrawable says is paid"], ["`holderPortfolio: pool.lpPortfolio` and `holderOwner: pool.creator`", "r41: what seatWithdrawable says is paid"],
  ["Once `statusName` is \"Resolved\", `client.claimResolved({ portfolio, market })`", "r41: what seatWithdrawable says is paid"], ["the least a long takes for a contract, the most a short pays", "r42: with a limit"], ["| true: there is no position any more.", "r42"], ["| true: a wish of yours still stands", "r42: no position, but a wish"],
  ["On a user's market (`kind` \"user\"", "r42"], ["Not for Pyth markets yet (`kind` \"verified\")", "r42: a Pyth market"], ["`riskExit.buildExit` (below) leaves at the last price, and it ends the market for everybody", "r42: no price for more than maxStaleness"], ["A row's `kind` is `\"verified\"` (a Pyth feed, checked by the program), `\"user\"`\n(any token, priced by our own pushers", "r39: findMarketRecord"], ["goes at the worse one of the market's price and the pushers'", "r42: better, worse"],
])("%s (%s)", (words) => { expect(prose).toContain(words); });
it("no waiting time and no distance of a price: they differ from market to market, and the program's page has them", () => {
  expect(prose.match(/\d[\d.,]* ?(%|percent|slots?|s|ms|seconds?|minutes?|min)(?![\w-])/g)).toBeNull(); expect(prose.match(/\b(second|minute|quarter|half|tenth)s?\b/g)).toBeNull(); expect(prose.match(/\d[- ](slot|second|minute|percent|hour)/g)).toBeNull();
  expect(prose.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand)[- ](?:\w+[- ])?(slots?|percent|prices|tries|times|updates?|hours?|bps)\b/gi)).toBeNull();
  expect(prose).toContain("https://github.com/dcccrypto/percolator-lean/blob/rw/launch/companions/docs/pool-orders.md");
});
