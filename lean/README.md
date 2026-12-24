# @percolator/lean

TypeScript SDK for the **rewritten Percolator Core** (`coreRules: "rewrite-v1"`) and its programs: OracleAdapter,
InsuranceModule, Reward module, PropAmm, and the add-ons Launcher, BetaGate, FeedRelay, RiskController, PositionCustody and
BufferTranche. The older Core rules are served by the SDK on the main branch, not by this one.

> Beta. Not audited. Tested against the real program builds in a local world (LiteSVM). Nothing here has run on mainnet.

```
npm install @percolator/lean@beta @solana/web3.js
```

ESM only, Node >= 20.19, browser safe (a browser bundle needs a `buffer` polyfill).

## Layout

| path | what |
|---|---|
| `src/core2/` | Core and its programs: constants, errors, parsers, PDAs, instruction builders, account creation, the money math in bigint |
| `src/client.ts`, `deployment.ts`, `tx.ts` | `LeanClient` (reads and instruction bundles), manifest reading, sending |
| `src/companions/` | add-on clients, copied unchanged from their programs (`PINS.json`; `pnpm vendor:check`) and `CompanionClient` |

## Use

```ts
import { Connection } from "@solana/web3.js";
import { LeanClient, deploymentFromManifest, sendIxs, signersOf } from "@percolator/lean";

const d = deploymentFromManifest(manifest);             // stack manifest or flat form; public keys only
const c = new LeanClient(new Connection(rpc, "confirmed"), d);

const markets = await c.getMarkets();
const health = await c.getHealth(portfolio);
const ixs = await c.closePosition({ portfolio, taker: owner, symbol: "BTC" });
// signersOf(ixs) names who must sign; sendIxs(connection, payer, ixs, extraSigners) sends
```

`LeanClient` builds bundles that refresh what the program wants refreshed first. It never signs and never sends.

A transaction lists ALL markets that a call touches, in ascending market number: `marketsOf`, `openMarketsOf`,
`passedMarkets` collect them. New accounts (Dex, market, portfolio) are created by the client and sign their init call.

## Tests

```
pnpm lint && pnpm build && pnpm test                      # offline
LEAN_ELF_DIR=<folder with the *.so> pnpm test:e2e         # real programs: all 23 Core calls, the programs, random stories
pnpm release:dryrun                                       # pack, install, ESM / tsc / browser bundle smoke; never publishes
```
