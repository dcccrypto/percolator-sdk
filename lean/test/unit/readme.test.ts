/** What the README shows is the example that the tests run, what it names is there, and its two formulas are the limit that they say. */
import { createHash } from "node:crypto";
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
// two addresses or two sides in the wrong places compile all the same. These words are what the named rows run on the programs: who changes one changes the other
it.each([
  ["poolOrders.findSeats(connection, addons.programs.riskController, wallet)", "r40-kit, `found`"], ["`buys: false` for a long, `buys: true` for a short", "r39: closing"], ["To buy: `markPrice * (10_000n + ORDER_GAP)", "r39: the price is at most"], ["To sell: `markPrice * (10_000n - ORDER_GAP)", "r39: the price is at most"],
  ["`holderPortfolio`: the seat's `portfolio`, `holderOwner`: its `address`", "r41: what seatWithdrawable says is paid"], ["`holderPortfolio: pool.lpPortfolio` and `holderOwner: pool.creator`", "r41: what seatWithdrawable says is paid"],
  ["Once `statusName` is \"Resolved\", `client.claimResolved({ portfolio, market })`", "r41: what seatWithdrawable says is paid"], ["`relayCfg` and `cfg` are `pool.feedProof.relayCfg`, `price` and `source` are `pool.feedProof.feed`", "r43, r40: look and crank"],
  ["`relayPda` is `market.oracleAuth`, `percolator` is `pool.percolator`", "r40: look and crank"], ["(`seat`: its address)", "r43"], ["Getting out while the price servers are away is not in this library yet", "companions.test: the list of poolOrders"],
  ["at the worse one of the market's price and the one in the account `price`. Anybody can send it.", "r43: settleClose"], ["It can land and close nothing: when the worse one is past `worst`, or when the pool would have to take the position over at a price that Core refuses. Then the wish is over", "r43: past `worst`; r40: a fill landed and closed nothing"], ["then they end the market for everybody first. Anywhere else it throws for a position that an order can close", "r43: buildExit"],
])("%s (%s)", (words) => { expect(prose).toContain(words); });
it("README is, word for word, the text whose sentences were held against their rows; the raw calls are r43-calls, line by line: who changes a sentence looks for its row first, then changes the number here", () => {
  expect(all.split("\n").filter((l) => /^\| `(poolOrders\.(ask|settle|drop)Close|feedRelay\.crank|riskExit\.buildExit)\(/.test(l)).length).toBe(5); expect(createHash("sha256").update(all).digest("hex").slice(0, 16)).toBe("a8a22c5a153ef8e7");
});
it("users' markets only: no clause about another kind", () => { expect(prose.match(/[^.\n]*(pyth|public feed|verified"|both kinds)[^.\n]*/gi)).toEqual(["> Users' markets only; Pyth markets are not covered yet"]); });
it("no waiting time and no distance of a price: they differ from market to market, and the program's page has them", () => {
  expect(prose.match(/\d[\d.,]* ?(%|percent|slots?|s|ms|seconds?|minutes?|min)(?![\w-])/g)).toBeNull(); expect(prose.match(/\b(second|minute|quarter|half|tenth)s?\b/g)).toBeNull(); expect(prose.match(/\d[- ](slot|second|minute|percent|hour)/g)).toBeNull();
  expect(prose.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand)[- ](?:\w+[- ])?(slots?|percent|prices|tries|times|updates?|hours?|bps)\b/gi)).toBeNull();
  expect(prose).toContain("https://github.com/dcccrypto/percolator-lean/blob/rw/launch/companions/docs/pool-orders.md");
});
