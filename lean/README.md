# @percolator/lean

TypeScript SDK for Toly's **Lean Core** and its companion programs (oracle adapter, reward module, insurance module,
OracleAmm matcher, PercolatorVault). It is **not** a new encoder: it vendors the ABI that
[`aeyakovenko/percolator-cli`](https://github.com/aeyakovenko/percolator-cli) (`src/lean`) ships for the deployed build and puts a
thin, typed client on top, so the package tracks upstream instead of forking it.

* Pin: percolator-cli `e522b980f80628d49658a2a9d148f01bb2f65491` (`vendor/percolator-cli/UPSTREAM.json`), speaking percolator-lean
  `d8dee78` (`LEAN_REV`) whose six ELFs are fixed by `LEAN_CODE` (len + sha256, `abi.ts:59-66`).
* Status: see the box below.

> **Status: beta, not audited.** `0.1.0-beta.0`, published (when it is) under the npm dist-tag `beta` only, never `latest`.
> * Not audited: neither this package nor the companion programs it builds instructions for have had an external audit. Toly's Lean Core is his code, pinned here as-is.
> * Networks: tested against fixtures and a local validator (surfpool); the companion programs run on devnet. **Nothing here has been run on mainnet.** A mainnet beta is planned but not launched; do not point this at mainnet funds you cannot lose.
> * The API may change between beta releases. The program set (below) is not final: the client version tells you which builds it was written for.

## Install

```
npm install @percolator/lean@beta @solana/web3.js
```

ESM-only package (`"type": "module"`). Node >= 20.19 (`require()` of the package works on those versions; older Node 20 needs `import`). TypeScript: `moduleResolution` `node16`/`nodenext`/`bundler` (not `node10`). Entries: `@percolator/lean` is browser-safe;
`@percolator/lean/node` adds the Node-only upstream modules (Hermes/Pyth posting, keeper, spend budget, secret files). Deep imports are not exported.
Runtime requirements: `@solana/web3.js` ^1.95 (a regular dependency, installed with the package) and, in a browser bundle, a `buffer` polyfill. API docs: `pnpm docs:api` (typedoc, output `docs/api`, not committed).

## Compatibility pin (what this client matches)

Read from the files, not from memory; re-check them when you bump the vendor:
* **Core**: vendored `aeyakovenko/percolator-cli` `e522b980` speaking percolator-lean `d8dee78` (`vendor/percolator-cli/UPSTREAM.json`, `LEAN_REV`/`LEAN_CODE` in `abi.ts`). The Beta Core build is a653dcf, whose ABI (Layout.lean) is byte-identical to d8dee78 but whose ELFs differ; `src/code-pin.ts` (`codePinFromJson`, `codeMatches`) lets a deployment name its own ELF table, and nothing in the client enforces `LEAN_CODE` against a cluster.
* **Companions**: clients vendored from `dcccrypto/percolator-lean` `6d01bec8` (`vendor/companions/UPSTREAM.json`). The certified ELF sha256 at that commit (`companions/ci/*elf-hashes.txt`, `companions/earn-tranche/ci/elf-hashes.txt`): Launcher `f8089e56`, BetaGate `5ea86b11`, FeedRelay `a9397645`, BufferTranche v6 `b12eb1bc`, PositionCustody `df831cf6`, LongTailVault `ad3be625`, EarnTranche `1798d50e`, RiskController `54f02ed6` (first 8 hex digits; full values are in those files). A deployed program whose hash differs is not covered by this client's goldens.

## Versioning

`0.x` while in beta: a minor bump may break the API; a prerelease bump (`beta.N`) changes the vendor pin or adds API. Each release states in its CHANGELOG/release notes the Core rev and companion commit above. A change to the program set or to any ELF hash is a new client version; the client version is the only link between a client and a program set, so check `vendor/*/UPSTREAM.json` in the installed package. Release steps: `release-checklist.md`; local check without publishing: `pnpm release:dryrun`.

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
  `closePosition` sends the leg's **effective close cap** (Core `legCloseCapU64`, = the raw basis on an unreduced side), never the raw basis, so a close cannot open a position the other way after ADL. While ADL is active and the AMM's own leg is the opposite one, the OracleAmm refuses a NETTED fill (600), so the close goes as `TRADE_MODE.CLOSE` with qty = min(your cap, the AMM leg's cap). A leg with cap 0 (ADL dust) cannot be traded off; Core `ClearDeadLeg` (op 13) removes it.
* **Slippage floors are on by default.** `vaultDeposit` (`minSharesOut`), `poolDeposit` (`minShares`) and `poolWithdraw` (`minPayout`) derive a floor from the
  vault / pool state they read (the program's own share formula, less `maxSlippageBps`, default 100 = 1%; helpers `defaultMinSharesOut`, `defaultPoolMinShares`,
  `defaultPoolMinPayout`) instead of sending 0. A vault / pool that holds shares but no value makes the builder throw. Pass `minSharesOut: 0n` / `minShares: 0n` /
  `minPayout: 0n` for no floor; an explicit floor is sent unchanged. A pool withdraw on a pool with a withdraw delay reads the receipt (its queued request caps the payout)
  and throws without a pending request. Flows with no floor in the ABI (`WithdrawVault`, `CompleteExit`, `ExecRedeem`) are not covered: show a simulated payout.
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

## Companion programs (add-ons)

The Percolator product on top of Toly's unmodified Core lives in companion programs (specs: `orch-lab/kb/lean/specs/`). This package
exposes **typed builders and decoders for each of them**, by vendoring the companions' own TypeScript clients (not rewriting them):

| companion | namespace | program (our code) | error band |
|---|---|---|---|
| Launcher + fee splitter (v5) | `companions.launcher` | yes | 900-919 |
| BetaGate (creator allowlist, launch caps) | `companions.betaGate` | yes | 920-939 |
| FeedRelay (oracle relay, premium funding) | `companions.feedRelay` | yes | 960-979 |
| PositionCustody (position NFTs) | `companions.positionCustody` | yes | 980-999 |
| EarnTranche (senior/junior over PercolatorVault) | `companions.earnTranche` | yes | 1000-1019 |
| RiskController (v2.2 growth controller) | `companions.riskController` | yes | 1020-1039 |
| LongTailVault (creator-junior waterfall) | `companions.longTailVault` | yes | 1040-1059 |
| BufferTranche (creator first loss inside the buffer) | `companions.bufferTranche` | yes | 1060-1090 (spec band 1060-1079; v7 `priceGuard` is 1090, shared with Launcher `oracleTerms`: name it with the program given) |
| Stake (first-loss staking) | `companions.stake` | **no**: Toly's InsuranceModule kind-1 buffer pool | (his codes) |

* `vendor/companions/*.ts`: the clients of `~/leanmig/companions` at the commit in `vendor/companions/UPSTREAM.json`, read from **git objects** (never a
  working tree). The only transformation is the import path of percolator-cli (`../../work/percolator-cli-local/src/lean/` -> `../percolator-cli/lean/`);
  the sha256 of every source and every vendored file is recorded and `pnpm vendor:check` fails on any edit. Re-pin: `COMPANIONS_DIR=<repo> COMPANIONS_REV=<sha> pnpm vendor:sync:companions` (for dcccrypto/percolator-lean, where the tree lives in `companions/`, add `COMPANIONS_SUBDIR=companions/`; current pin = percolator-lean int/lean-1217 `6d01bec8`)
  (then regenerate the fixtures, below).
* `src/companions/`: `CompanionClient` (program ids bound into the builders, reads: `findMarketRecord` with the `isOurMarket` verdict, `getLauncherCfg`, `getGateCfg`, `getPermit`,
  `findCustodyRecords`, `getRiskCfg`, `getLtvCfg`, `getEarnTrancheCfg`, `getBufferTrancheCfg`, `readBufferTranche`, `readStake`), `decodeCompanionAccount` (magic + exact size, optional owner check),
  `COMPANION_OPS` + `classifyCompanionInstruction` (program id + opcode -> name), `describeCompanionError` / `describeError` (bands above, then Toly's table), `companionDeploymentFromJson`.

```ts
import { CompanionClient, companionDeploymentFromJson, companions, describeError, customErrorCode } from "@percolator/lean";
const cc = new CompanionClient(conn, companionDeploymentFromJson({ launcher: "<id>", betaGate: "<id>", launcherCfgs: ["<canonical LauncherCfg>"], gateCfg: "<GateCfg>" }));
const [r] = await cc.findMarketRecord(market);          // { record, verdict: { ours, verified } }  (label a market "verified" only if verdict says so)
const ix = cc.launcher.activate({ cfg, record, market, adapterCfg, bufPool });   // program id bound; the same builder is companions.launcher.activate(programId, args)
try { await sendIxs(conn, payer, [ix]); } catch (e) { console.log(describeError(customErrorCode(e)!)); }   // "launcher.alreadyActive"
```

Not covered: instruction **decoders** exist only as `classifyCompanionInstruction` (name by opcode); there is no per-argument instruction parser. Builders that carry the program id inside an argument
(`bufferTranche.initTranche/depositSenior/depositJunior/sync/requestExit/completeExit/juniorRequest/juniorComplete`) stay unbound on `CompanionClient`.

### Companion tests

* **Unit (CI)**: `test/unit/companions-*.test.ts` on `test/fixtures/companions/*.json`, captured from each companion's own committed, GREEN e2e on a local validator
  (`scripts/companions-capture`: the e2e script of the companions repo, unchanged apart from port / QUIC flag / a capture preload; the client files of a throw-away snapshot are wrapped to record every builder call).
  Golden = every recorded call (393 builder calls over 9 runs) replayed through the vendored client must reproduce the recorded instruction byte for byte; the opcode of each is checked against `COMPANION_OPS`;
  captured accounts decode through `decodeCompanionAccount` with the owner check; every refusal code in the runs maps to a name. The coverage table is `test/fixtures/companions/COVERAGE.md` (regenerated by `WRITE_COVERAGE=1 pnpm test`, and the test fails if it is stale).
* **Integration (local validator, not in CI)**: `test/integration/companions-live.test.ts` (launcher + stake: InitLauncher, LaunchMarket, Activate, record read-back, refusals, a staker deposit/request/cancel through Toly's IM).
  `scripts/companions-capture/it-launcher.sh <port> <snapshot> <captures>` builds Toly's stack + the launcher ELF with the companions' own harness and runs it.
* Regenerate fixtures: `prep-snapshot.sh <companions repo> <sha> <snap>`, then `run-capture.sh <name> <port> <snap> <captures>` for launcher|betagate|feedrelay|custody|risk|earn|btranche|ltv|stake, then
  `node scripts/companions-capture/pack.mjs <captures> test/fixtures/companions <sha>`. Fixtures hold public keys, account bytes and instruction data only.

## Updating the vendor

```
git -C <percolator-cli clone> checkout <sha>
PERCOLATOR_CLI_DIR=<clone> pnpm vendor:sync     # refuses a clone with local changes under src/
pnpm vendor:check && pnpm test
```
A changed `LEAN_CODE` (new deployed build) must be re-checked against the golden fixtures: regenerate them from a stack built from that revision.

## Entries, companion revision, stale fixtures (Dec 2026 re-vendor)

- `@percolator/lean` is the browser-safe entry (no `node:*`, `fs`, `crypto`, `path` anywhere in its import graph, vendor included; `test/unit/browser-safety.test.ts`). It needs `buffer >= 6` in a browser bundle (the vendored clients use `Buffer.readBig*`/`writeBig*`; the guard ratchets their count).
- `@percolator/lean/node` adds Toly's Node-only modules (Hermes/Pyth posting, pyth-keeper, spend budget, secret files).
- Companion clients are vendored from the companions repo branch `int/lean-1217` (see `vendor/companions/UPSTREAM.json` for the commit); `pnpm vendor:sync:companions` rewrites them.
- Golden fixtures captured against older clients are marked stale (`test/unit/companions-stale-fixtures.test.ts`) and are not replayed until they are recaptured against the real ELFs.
- `companions.feedRelay.fundingGapBound(lossyLandings, startCarryUnits)` is gone on purpose: the companions repo removed it in 934478cc (audit-pin text fixes, r13 #1); it returned `lossyLandings + startCarryUnits` as a bound on "units the relay may leave unpaid". The only related export now is `fundingHeartbeatLandings(slots, maxStaleness)` = `floor(slots / holdSlots)`, a different, narrower quantity (a count of heartbeat landings, theorem `holdover_count_le`), not an unpaid-units bound. The SDK adds no alias: the vendored client is byte-checked and an alias would resurrect the deleted claim. `test/unit/companions-feedrelay-api.test.ts` pins both facts.
- `src/code-pin.ts`: configurable expected-ELF table for a Core build other than the vendored `LEAN_REV`.
