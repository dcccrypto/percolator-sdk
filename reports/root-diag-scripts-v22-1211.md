# deep-check.ts, full-state.ts, scripts/diag-slab.ts vs live v2.2 devnet (SDK cc45cc4d, 2026-12-11)

**Verdict:** none of the three can report on a v2.2 market.
- full-state.ts and diag-slab.ts are **dead**. They crash on the v2.2 magic in `parseHeader` before they print anything, so no wrong number reaches the screen.
- deep-check.ts is **wrong numbers (field `tag`)**. It never decodes account bytes. As shipped it prints `tag=-1` for every v2.2 transaction, because the program id is hard-coded to the v1 canonical wrapper (`getProgramId(<canonical>)`, :7). Its crank and user branches look for a v12 log marker and v12 wallets, and they never fire on v2.2. It also exits 0 on any error.
- The decoders themselves have no bug. Recommendation: **delete all three** (below). This run was report-only, so no PR was opened.

## Setup (read only)
- Base feat/v22-sdk-growth = cc45cc4d (the worktree HEAD).
- Slabs, public devnet RPC, slot 532,064,669:
  - 2xM857tp… (5NGg, live SOL market, 4107 B, variant D)
  - 2xhsLP9N… (6kpg, the SDK's devnet v2.2 id, 14703 B, variant B)
- Each script ran once as shipped. It then ran per slab as a copy where only the `const SLAB` line changed, to `process.env.PROBE_SLAB`. For deep-check there was also a second copy whose `PROGRAM` took the slab's owner program from `PROBE_PROGRAM`. The runner set `PERCOLATOR_RPC_URL` to public devnet. RPC calls were getAccountInfo, getMultipleAccounts, getSignaturesForAddress, getTransaction and getTokenAccountBalance. No transaction was sent and no key was read. The probe copies were deleted afterwards.

## Type-check
| script | `tsc -p` (tsconfig.ops-scripts.json, all 3) | per-file tsconfig extending the repo tsconfig |
|---|---|---|
| deep-check.ts | exit 0, 0 diagnostics | exit 0, 0 diagnostics |
| full-state.ts | exit 0 | exit 0, 0 diagnostics |
| scripts/diag-slab.ts | exit 0 | exit 0, 0 diagnostics |

The type-check passes because #621 (c2e109eb) kept them compiling, and test/ops-scripts-compile.test.ts enforces it. Compiling says nothing about v2.2 correctness.

## SDK APIs and offsets used
| script | APIs | what they assume |
|---|---|---|
| deep-check.ts | `getProgramId(<canonical v1>)` :7; web3 getSignaturesForAddress(limit 50), getTransaction | tag = `data[0]` of the first **top-level** ix whose program equals the v1 wrapper (:33-40). Crank numbers come from the v12 log `0xc8a4c5, a, b, c, d` (:43, :58). tag 1 = "USER" (v12 InitUser, now InitPortfolio). Hard-coded slab 6akN, wallets GnjCwH/EzuosB, log filter "ESa89" |
| full-state.ts | fetchSlab, detectSlabLayout, parseHeader, parseConfig(buf, layout), parseEngine, parseAllAccounts (src/solana/slab.ts) | v12 slab: magic `PERCOLAT` (504552434f4c4154), engine and account arrays inside the slab, `collateralMint`/`vaultPubkey`/`dexPool` in MarketConfig, decimals 1e6 labelled "USDC". Hard-coded slab 5RfU and stake pool 5J6F |
| scripts/diag-slab.ts | parseHeader, parseConfig(data) | v12 MarketConfig `oracleAuthority`/`authorityPriceE6`/`authorityTimestamp`. Hard-coded slab F8Bb |

## Results (out/*.txt)
**As shipped.** None of the hard-coded accounts exist on devnet: 6akN, 5RfU, F8Bb and the stake pool 5J6F are all MISSING (slabs-pre.json).
| script | output | exit |
|---|---|---|
| deep-check.ts | `Total slab transactions: 0` | 0 |
| full-state.ts | `Slab account not found: 5RfU…` (slab.ts:2600) | 1 |
| diag-slab.ts | `Slab not found` (:9) | 1 |

**Probe copies on the 2 v2.2 slabs.**
| script | 2xM857 (5NGg D) | 2xhsLP9N (6kpg B) |
|---|---|---|
| full-state | `Invalid slab magic: expected 504552434f4c4154, got 5045524356313600` at parseHeader slab.ts:2670 (script :13), exit 1, nothing printed | same |
| diag-slab | same throw (script :11), exit 1, nothing printed | same |
| deep-check, shipped program | every printed line is `OTHER tag=-1` | same |
| deep-check, owner program | 50 lines: tag 63 ×32 and tag 5 ×18, all `OTHER` | 50 lines: tag 63 ×20 and tag 5 ×30, all `OTHER` |

- Shipped-program runs: across 8 attempts, 63 distinct signatures were printed and all were `tag=-1`.
- Public RPC rate limit: **11 of 13** deep-check slab runs stopped early with `Error: 429 Too Many Requests` and still **exited 0**. That is 8/8 shipped-program runs (7-33 lines each) and 3/5 owner-program runs (49 lines at most). The 50 getTransaction calls have no pacing, and `main().catch(console.error)` at :73 swallows the error, so the output is silently truncated.
- Owner-program runs: the CRANK branch never fired. The v12 marker `0xc8a4c5` appears in **0/100** transactions; in the prog repo it only exists in tests/_legacy_v12_disabled. The USER branch never fired either: no tag 1 and no hard-coded wallet.

## Every printed number vs the SDK on the same bytes
- deep-check (owner-program copy): xcheck.mts re-fetched each printed signature and named the wrapper tag with the SDK `IX_TAG` table. **slot, time and tag match on 100/100 lines, 0 mismatches** (PushAuthMark 63, PermissionlessCrank 5). The shipped script prints `tag=-1` where the SDK reads 63 or 5. That is wrong on **63/63** distinct printed lines, field `tag`.
- full-state / diag-slab print no number, so there are 0 mismatches. What they would need to show, decoded by the SDK v2.2 path (decode.json: resolveMarketGeometry, parseWrapperConfigV17, group offsets, deriveMarketVaultAccounts):

| field (script) | v12 call the script makes | SDK v2.2 value 2xM857 | SDK v2.2 value 2xhsLP9N |
|---|---|---|---|
| layout | detectSlabLayout → **null** | variant D (514e416d) | variant B |
| admin (both) | parseHeader → throws | marketauth FbTbDeGW… | FbTbDeGW… |
| mint (full-state) | parseConfig → throws | DJ54k4wH… | ERe2nVet… |
| vault (full-state) | config.vaultPubkey | vault PDA 4rtgmhsL… | 3zv4418W… |
| vault balance / ATA balance | parseEngine → throws | engine 1,715,022,265 = token 1,715,022,265 | 2,322,670,288 = 2,322,670,288 |
| insurance | parseEngine | 101,523,313 | 21,685,912 |
| c_tot | parseEngine | 1,339,579,581 | 1,894,935,079 |
| market mode | parseEngine | 0 (live) | 0 |
| used accounts | parseEngine / parseAllAccounts (throws: "Unrecognized slab data length") | materialized portfolios 9 (separate accounts, not in the slab) | 10 |
| oracle price | parseEngine / diag `authorityPriceE6` | oracleTargetPriceE6 57,232,811 (AuthMark mode 3) | 78,685,884 |
| diag `oracleAuthority`, `authorityTimestamp` | parseConfig | no v2.2 field; oracleTargetPublishTime 0, lastGoodOracleSlot 532,064,650 | 0, 521,701,959 |
| dexPool, pnl_pos_tot, nextAccountId, stake pool 5J6F | v12 only | no v2.2 counterpart in the market account | |

The v12 decoders fail closed: every call throws on the v2.2 magic, and detectSlabLayout returns null for 4107 and 14703 B. There is no size collision and no silent misread.

## Recommendations
1. **full-state.ts: delete.** It is a one-off v12 incident dump: hard-coded v12 slab, stake pool and "USDC". Every API it calls is v12-only, and the v2.2 market holds no account array. Replace it with the single v2.2 `inspect-market` script that SDK-REPORT-INSPECTSLABSCRIPTSDEVNET already recommended, built on resolveMarketGeometry + parseWrapperConfigV17 + deriveMarketVaultAccounts. The table above lists its fields.
2. **scripts/diag-slab.ts: delete.** It is v12 oracle-authority diagnostics, and the fields it reads do not exist in v2.2. The inspect-market script covers marketauth, oracleTargetPriceE6 and lastGoodOracleSlot.
3. **deep-check.ts: delete.** It is a one-off investigation of v1 slab 6akN and wallet GnjCwH; the slab is absent on devnet. Its only v2.2-portable part, tag per transaction, is wrong as shipped, and making it right means editing the line that test/ops-scripts-compile.test.ts:20 pins ("no devnet swap"). If a tx tagger is wanted, add one that takes `--program` and pages with pacing, and skip this file.
4. With the deletion, drop the three entries from tsconfig.ops-scripts.json:4, and drop `deep-check.ts` from test/ops-scripts-compile.test.ts:20. Keep scripts/inspect-slab.ts until its own deletion lands. No package.json script or doc references them (grep).

## Evidence
- `h/` (fetch.mts, run.sh, decode.mts, xcheck.mts)
- `out/` (every run plus `.exit`; `.prevN` = earlier 429-truncated attempts; overwritten-deep-check.txt is a first run whose file name a harness quoting bug collided)
- `tsc/`, `slabs-pre.json`, `decode.json`, `xcheck-<slab>.json`
