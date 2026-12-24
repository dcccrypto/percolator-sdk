# @percolator/lean

TypeScript SDK for the **rewritten Percolator Core** (`coreRules: "rewrite-v1"`) and its programs: OracleAdapter,
InsuranceModule, Reward module, PropAmm, and the add-ons Launcher, BetaGate, FeedRelay, RiskController, PositionCustody,
BufferTranche and LongTailVault. The older Core rules are served by the SDK on the main branch, not by this one.

> Beta. Not audited. Nothing here has run on mainnet. This package's world tests run Core, OracleAdapter, InsuranceModule,
> Reward and PropAmm against the real program builds (LiteSVM). The add-on clients are tested next to their programs
> (percolator-lean `companions/e2e`), not here, and CI here runs only the offline tests.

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

An order against a RiskController pool that opens or grows a position names its worst price:
`companions.riskExit.buildTrade(conn, { ...pool, takerPortfolio, takerOwner, buys, qty, limitPx })`. Without `limitPx` it throws.
Such an order also needs the market's price accounts: put `feedProof: { relayCfg, feed }` in the pool keys (`relayCfg` = `oracleCfg` of the launch record,
`feed` = `sourceAccount` of that relay cfg). The program refuses new positions (1034) while its mark is behind the public price. Ask before the order:
`const { refusal, text } = await companions.riskExit.openGate(conn, pool)`; show `text`. Closing what was opened with the pool needs none of this.
Against a RiskController from before the open gate (the devnet stack of 27 Dec) say `feedProof: companions.riskController.NO_GATE`.

Before a wallet buys a position NFT, `companions.inspectSaleOffer` has to know whom the buyer trusts to set prices:
`trustedOracleAuths: await companions.trustedMarketAuths(conn, percolator, <the markets of your manifest>)`. A position in any other market is a
problem: whoever sets that market's price can take what the buyer paid. Show `problems`, and do not let him sign while there are any.

A transaction lists ALL markets that a call touches, in ascending market number: `marketsOf`, `openMarketsOf`,
`passedMarkets` collect them. New accounts (Dex, market, portfolio) are created by the client and sign their init call.

## Tests

```
pnpm lint && pnpm build && pnpm test                      # offline
LEAN_ELF_DIR=<folder with the *.so> pnpm test:e2e         # real programs: all 23 Core calls, the programs, random stories
#   and LEAN_ADDON_ELF_DIR=<folder with position_custody.so>  # the sale of a position NFT
pnpm release:dryrun                                       # pack, install, ESM / tsc / browser bundle smoke; never publishes
```
