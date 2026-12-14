# @percolator/lean

TypeScript SDK for Toly's **Lean Core** and its companion programs (oracle adapter, reward module, insurance module,
OracleAmm matcher, PercolatorVault). It is **not** a new encoder: it vendors the ABI that
[`aeyakovenko/percolator-cli`](https://github.com/aeyakovenko/percolator-cli) (`src/lean`) ships for the deployed build and puts a
thin, typed client on top, so the package tracks upstream instead of forking it.

* Pin: percolator-cli `e522b980f80628d49658a2a9d148f01bb2f65491` (`vendor/percolator-cli/UPSTREAM.json`), speaking percolator-lean
  `d8dee78` (`LEAN_REV`) whose six ELFs are fixed by `LEAN_CODE` (len + sha256, `abi.ts:59-66`).
* Status: **alpha, private** (`"private": true`; not published). Local-validator and fixture tested; not run on devnet or mainnet.

## Layout

| path | what |
|---|---|
| `vendor/percolator-cli/lean/*.ts` | upstream `src/lean`, byte-identical (31 files, sha256sum lines in `UPSTREAM.json`). **Never edit**; `pnpm vendor:check` fails on any difference. |
| `src/deployment.ts` | `deploymentFromManifest()` – program ids, dex, markets, pools, feeds, vault from the manifest format of his runbooks (mainnet `lean-mainnet-v9.json`, devnet, local e2e). |
| `src/decode.ts` | `decodeAccount(bytes)` – one entry point for Dex / Market / Portfolio / OracleAmm ctx / adapter cfg / reward cfg+epoch+bid / insurance pool+receipt / vault+receipt / Pyth PriceUpdateV2. |
| `src/client.ts` | `LeanClient`: typed reads and instruction bundles (below). |
| `src/tx.ts` | `sendIxs`, `buildLegacyTx`, `customErrorCode`, `describeLeanError` (his tooling keeps these in scripts/, not in `src/lean`). |
| `src/coverage.ts` | `CORE_OPS`: the 21 Core opcodes → encoder → client method. |

Everything upstream exports is re-exported flat from `@percolator/lean` **and** under `upstream`.

## Use

```ts
import { Connection, Keypair } from "@solana/web3.js";
import { LeanClient, deploymentFromManifest, sendIxs, signersOf } from "@percolator/lean";

const d = deploymentFromManifest(JSON.parse(fs.readFileSync("lean-mainnet-v9.json", "utf8")));  // public keys only
const c = new LeanClient(new Connection(rpc, "confirmed"), d);

const mkts = await c.getMarkets();                     // { BTC: {market, ref}, ETH: ... }
const pfls = await c.findPortfolios({ owner });        // decoded Portfolio rows
const pos  = await c.getPositions(pfls[0].address);    // [{symbol, side, rawBasis, ...}]
const orc  = await c.getOracle("BTC");                 // mark, staleness, adapter cfg, feed price
const vault = await c.getVault();                      // state, LP portfolio, NAV
const pool  = await c.getPool("BTC", "buffer");        // bad-debt buffer pool (insurance: "insurance")

// writes return instructions; you sign. signersOf(ixs) lists every key that must sign (fresh accounts included).
const pfl = Keypair.generate();
const ixs = [
  ...(await c.createPortfolio({ owner: user.publicKey, portfolio: pfl.publicKey })),
  ...(await c.deposit({ portfolio: pfl.publicKey, depositor: user.publicKey, sourceToken: ata, amount: 100_000_000n })),
];
await sendIxs(conn, user, ixs, [pfl]);
await sendIxs(conn, user, await c.openPosition({ portfolio: pfl.publicKey, taker: user.publicKey, symbol: "ETH", side: "long", qty: 40_000n }));
```

Behaviour you must know (all from upstream's own docs, verified by the integration test):
* `openPosition` / `closePosition` build **one fill** (NETTED, `Core op 23`) against the OracleAmm; the matcher clamps each fill to its
  `maxFillQty`, so a large position needs a loop. A close can leave a flat leg with PnL: use upstream `realizeFlatLegs`.
* The oracle must be fresh (`maxStaleness`). Vault deposits/requests also put the adapter `Crank` of every open leg into the transaction (LIVE MARK rule),
  so the adapter's persistent feed account must be fresh; `126 oracleSameSlot` / `106 oracleStale` / `122 stalePortfolioLeg` are transient: rebuild and resend (the integration test shows the pattern).
* A **fresh receipt** (vault, pool) is a fresh account whose key must sign (`signersOf`).
* Withdrawals from vault and pools with a delay need a queued request that matured (`300` slots on the local deploy).

## Core op coverage (21 opcodes of the deployed ABI)

`CORE_OPS` in `src/coverage.ts` (test: `test/unit/coverage.test.ts`). **encoder**: all 21 are exported (vendored). **client** = a `LeanClient`
bundle. **golden** = an instruction of that op that his tooling sent in the GREEN local e2e and the deployed program accepted is rebuilt
byte-identical (`test/unit/golden-txs.test.ts`). **live** = landed through this package in `test/integration/e2e-subset.test.ts`.

| op | name | encoder | client | golden | live |
|---|---|---|---|---|---|
| 0 | InitDex | ✓ | – (deployer) | – | – |
| 2 | CreateMarket | ✓ | – (deployer) | – | – |
| 4 | UpdateOracle | ✓ | – (oracle authority; adapter CPI) | – | – (via adapter Crank in vault bundles) |
| 5 | InitPortfolio | ✓ | `createPortfolio` | ✓ | ✓ |
| 6 | DepositCollateral | ✓ | `deposit` | ✓ | ✓ |
| 7 | WithdrawCollateral | ✓ | `withdraw` | ✓ | ✓ |
| 8 | DepositInsurance | ✓ | `poolDeposit` (module CPI) | – | – (buffer pool live; insurance pool = same builder, kind 0) |
| 9 | WithdrawInsurance | ✓ | `poolWithdraw` (module CPI) | – | – (same) |
| 10 | RefreshLeg | ✓ | inside `withdraw`/`openPosition`/`closePosition`/`vault*` | ✓ | ✓ |
| 11 | Trade (bilateral) | ✓ | – | – | – |
| 12 | Liquidate | ✓ | – (keeper: upstream `liquidator.ts`) | ✓ | – |
| 13 | ClearDeadLeg | ✓ | – (keeper) | – | – |
| 14 | StartWindDown | ✓ | – (keeper) | – | – |
| 16 | ResolveMarket | ✓ | – (keeper) | – | – |
| 17 | ClaimResolved | ✓ | – (keeper; `realizeFlatLegs`) | – | – |
| 19 | CloseAccount | ✓ | `closePortfolio` | ✓ | ✓ |
| 21 | ClaimReward | ✓ | – (reward module CPI) | – | – |
| 22 | SetPortfolioMatcher | ✓ | – (deployer) | – | – |
| 23 | TradeWithMatcher | ✓ | `openPosition`, `closePosition` | ✓ | ✓ |
| 24 | DepositBuffer | ✓ | `poolDeposit` (module CPI) | – | ✓ (buffer pool) |
| 25 | WithdrawBuffer | ✓ | `poolWithdraw` (module CPI) | – | ✓ (buffer pool) |

Companions: PercolatorVault ops 2 DepositVault, 3 WithdrawVault, 5 RequestWithdrawVault, 6 CancelWithdrawVault (client + golden + live for 2/3/5; 6 golden + unit);
InsuranceModule Deposit / RequestWithdraw / Withdraw / CancelWithdraw / CloseReceipt (client; Deposit/RequestWithdraw/Withdraw live on the buffer pool);
adapter Crank (golden, inside vault bundles). Reward module, governance, incentives and keeper tooling are vendored and re-exported but have no thin API.

## Tests

```
pnpm install --frozen-lockfile
pnpm vendor:check   # vendor/ == pinned upstream, byte for byte
pnpm lint && pnpm build
pnpm test           # unit: fixtures + golden bytes from the GREEN local e2e (test/fixtures/e2e-local)
pnpm test:integration   # needs a live stack, skipped without LEAN_IT_RPC / LEAN_IT_MANIFEST / LEAN_IT_FUNDER
```

Fixtures (`test/fixtures/e2e-local/*.json`) are raw account bytes (base64) of the six programs after deploy / open / move+liquidate / final,
plus every Lean instruction (data + accounts) of the journey; they hold public keys and account data only. Regenerate with
`scripts/capture-fixtures.mjs` and `scripts/capture-txs.mjs` against a running stack.

Integration stack (local, no devnet/mainnet): surfpool 1.10.0 with feature `5cC3foj7…` active + Agave CLI ≥ 4.4 + the six ELFs built from percolator-lean
`d8dee78`/lean-svm `4adb202`, deployed and price-driven by his own scripts (`scripts/_ub-deploy.ts`, `_r9-liq9-drive.ts`). Then:

```
LEAN_IT_RPC=http://127.0.0.1:18950 LEAN_IT_MANIFEST=<deploy manifest.json> LEAN_IT_FUNDER=<mint-authority keypair file> pnpm test:integration
```

## Updating the vendor

```
git -C <percolator-cli clone> checkout <sha>
PERCOLATOR_CLI_DIR=<clone> pnpm vendor:sync     # refuses a clone with local changes under src/
pnpm vendor:check && pnpm test
```
A changed `LEAN_CODE` (new deployed build) must be re-checked against the golden fixtures: regenerate them from a stack built from that revision.
