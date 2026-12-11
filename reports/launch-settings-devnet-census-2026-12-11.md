# SDK-REPORT-LAUNCHSETTINGSDEVNETCENSUS: V22_LAUNCH_SETTINGS vs live v2.2 devnet markets

Job J-20261211-SDK-REPORT-LAUNCHSETTINGSDEVNETCENSUS, 2026-12-11. SDK `feat/v22-sdk-growth` @ 7b18ba6f. `src/abi/v22-launch-settings.ts`: table :39 (major rows :41-44, meme rows :47-50), `V22_MAJOR_MINTS` :58, `classifyV22Asset` :88.

**Verdict: no SDK bug proven. No PR.** The table and the classifier match what the seed kit writes on chain. Every mismatch is a pre-table market, a devnet test or harness market, or the app's own flat 18,000. The one real gap is about the classifier's input: called with the **collateral** mint, it calls the live SOL market `meme`. The seed kit calls it with the **base** mint and gets the right answer.

## Run

- RPC: free public devnet (`api.devnet.solana.com`), read-only. Calls used: getProgramAccounts, getMultipleAccountsInfo, getSignaturesForAddress, getTransaction. No signing.
- Slots: census at 532,021,756..532,021,837 (2026-12-11T20:23Z). Creation and tag-38 passes ran after that, up to about slot 532.03M.
- Discovery is the SDK's own `discoverMarkets(conn, pid, { maxTierQueries: 0 })`.
  - 6kpg (`PROGRAM_IDS_DEVNET_V22.percolator`): 71 markets, all VERSION 19.
  - 5NGg (the live wrapper, prog 30081c90): 34 markets, all VERSION 19.
  - **105 markets in total.**
- Stake pools come from a getProgramAccounts scan of 7Jrg (the SDK vault: 52 v5 pools) and A6DV (v2.1 RC stake: 8 v5 pools), mapped to markets by `pool.slab`. Decoded with `decodeStakePoolV5`.
- The earn registry is `deriveLpVaultRegistry(pid, market)`, decoded with `parseLpVaultRegistry`.
- The stale window is `parseWrapperConfigV17(...).permissionlessResolveStaleSlots`.
- Harness (not in the repo): `~/agent-worker/reports/SDK-REPORT-LAUNCHSETTINGSDEVNETCENSUS-harness/`. Files: `census.mts` (census), `created.mts` (oldest signature per market), `tag38.mts` (decodes tag-38 writes in the earliest txs), `table.cjs` (builds the table below), `out/census.json` (raw).

## Fields compared

The table holds only four fields: `staleWindowSlots`, `stakeCooldownSlots`, `stakePoolMode` and `earnRedemptionCooldownSlots`. Risk limits, fees and caps are **not** in the table: the file says "Only DECIDED values live here". So the goal's "risk limits, fees, caps" have no table value to compare against. The live risk limits were already censused in J-20261209-SDK-REPORT-RISKLIMITSDEVNETCENSUS.

Each market gives 4 rows, so 420 rows in total: **159 match and 261 mismatch.**

| wrapper | field | class (by collateral) | table | on-chain : markets |
|---|---|---|---|---|
| 6kpg | staleWindowSlots | meme ×71 | 54000 | 18000:55, 0:15, 9000:1 |
| 6kpg | stakeCooldownSlots | meme | 150 | 5:34, 150:18, no pool:19 |
| 6kpg | stakePoolMode | meme | 2 | 2:29, 1:23, no pool:19 |
| 6kpg | earnRedemptionCooldownSlots | meme | 150 | 150:55, no registry:16 |
| 5NGg | staleWindowSlots | meme ×26 | 54000 | **54000:21**, 18000:5 |
| 5NGg | staleWindowSlots | major ×8 (wSOL collateral) | 18000 | 0:8 |
| 5NGg | stakeCooldownSlots | meme/major | 150 | 150:8, no pool:26 |
| 5NGg | stakePoolMode | meme/major | 2 | 2:6, 1:2, no pool:26 |
| 5NGg | earnRedemptionCooldownSlots | meme/major | 150 | 150:22, no registry:12 |

Mismatch labels across the 261 rows:

| label | rows |
|---|---|
| expected (pre-table market) | 148 (48 of them have no pool or registry) |
| devnet-only | 112 (70 not launched; 14 are the app's flat 18000) |
| expected (SOL base mint) | 1 |
| SDK bug | 0 |

## Findings

**(a) Majors classified `meme`.**

- **Collateral mints.** There are three collateral mints:
  - `ERe2nV…` is the 6kpg test USDC, on 71 markets.
  - `DJ54k4…` is the 5NGg test USDC, on 26 markets.
  - `So111…` is wSOL, on 8 markets.
  - The two test USDC mints are not in `V22_MAJOR_MINTS` (:58), so the classifier returns `meme` for them.
  - wSOL has the same address on devnet and in production, so it correctly classifies as `major`. Devnet needs no extra wSOL entry.
- **The SOL market reads as `meme`.** The live 5NGg SOL market `2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT` is margined in test USDC. `classifyV22Asset(collateralMint)` returns `meme`, so the table says 54,000. The chain holds **18,000**, the major row. The kit's market registry lists its base mint as `So111…` (symbol SOL), and `classifyV22Asset(baseMint)` returns `major` = 18,000, which is a match.
- **The seed kit uses the base mint.** It calls `classifyV22Asset(plan.mainnetCa)` (kit `~/jobs-1209/lpseed/kit/v22/plan22.ts:255`, `:302`, `:305`). Its 11 kit markets classify as: SOL and cbBTC `major`, the other 9 `meme`. That is correct.
- **No SDK caller exists.** No code in the SDK `src/` calls `classifyV22Asset`, and neither does the app (`feat/v22-app` 111c059a; `git grep` finds no hits). So no shipped code passes a collateral mint. **Not an SDK bug.** It is a doc trap: :86 says "a collateral/base mint", and on a USDC-margined market only the base mint gives the right class.
- **The 8 wSOL-collateral `major` markets** on 5NGg have stale window **0**, no stake pool and no registry. They were created 2026-11-10 by several throwaway payers (Hs82H9, 17oRjf, ...) and have 1-59 sigs each. They are all variant B (4059 B), which is stranded since the 5NGg upgrade on 2026-12-05: every instruction fails with InvalidAccountData. So tag 38 can never set their window now. **devnet-only**: test markets, never resolvable permissionlessly.

**(b) Markets the app would show with settings they do not have: 0.**

- The app never reads the table. It reads the stale window from the market itself (`app/lib/oracle-stale-gate.ts:123`, `cfg.permissionlessResolveStaleSlots`), so it shows what the chain holds.
- The real app gap is on the write side, and it is already known from the 2026-11-23 report. Every app launch sends a flat `PERMISSIONLESS_RESOLVE_STALE_SLOTS_V22 = 18_000n` (`app/lib/v22/launch-wire.ts:96`, used at :126). The single-tx shape check rejects any other value (`app/lib/launch-single-tx/shape.ts:465`). So an app-launched meme market gets the major window, 18,000 instead of 54,000. 14 post-table 6kpg markets carry this.
- This is outside the SDK. It is an app follow-up: use `v22LaunchSettings(classifyV22Asset(baseMint))` in launch-wire and shape.ts.

**Who wrote 54,000 on 5NGg.** The tag-38 decode of the earliest txs is partial: the run hit its 10-minute cap after 23 of 34 markets. Every 54,000 market whose creation tx was in range shows `ConfigurePermissionlessResolve stale=54000`, signed by FbTbDe (the seed/QA marketauth): 2CeEvwTX, 45T5nxqn, 7r63GLMd, 8Q7pdNVE, 8Tkv1x6S, AAgN9iJc. So the seed kit follows the table. The five 18,000 markets on 5NGg break down as:
- 2xM857 is the SOL market (major by base mint), so 18,000 is correct.
- G2wipz3k, EHryvvS8, AfWhFTKX and Erqe6gDv are test markets with no kit row. Their base mint is unknown, so they are labelled devnet-only.

**Stake and earn.**
- The table's `stakePoolMode` = FEE_ONLY (2) is a default, not a rule. The kit overrides it per market (`markets.v22.json`: Percolator and SOL use `stake.riskMode: "first-loss"`; `plan22.ts:302` spreads `stakeIn` over the defaults). The 2 FIRST_LOSS pools on 5NGg (2298qSZP, G2wipz3k) fit that pattern.
- 6kpg has 34 pools with cooldown 5 and 23 with FIRST_LOSS. These are pre-table or harness pools (6kpg has had no traffic since 2026-11-13). devnet-only.
- `earnRedemptionCooldownSlots` = 150 on every registry that exists (77/77). It never mismatches.

**Overlap.**
- The 6kpg half repeats J-20261123-SDK-REPORT-LAUNCHSETTINGSCLASSIFYDEVNET (same 71 markets, same counts). It is re-measured here at a new slot, with the pre/post-table split added: 56 pre, 15 post.
- The 5NGg half (34 markets) is new.
- No overlap with #800 (table vs prog bounds), the rc23 diff job, or #812 (program ids).

## Failing-test sketch (spec only; no bug proven, so no test is added)

If a later spec makes "collateral mint in" a misuse the SDK should catch, this is the test it would need. It passes today because the classifier only sees a mint string:

```ts
// test/v22-launch-settings.devnet-census.test.ts (sketch)
it("USDC-margined SOL market: class comes from the base mint, not the collateral", () => {
  const collateral = "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC"; // 5NGg test USDC
  const base = "So11111111111111111111111111111111111111112";       // 2xM857 base (registry)
  expect(classifyV22Asset(base)).toBe("major");                       // matches on-chain 18000
  expect(v22LaunchSettings(classifyV22Asset(base)).staleWindowSlots).toBe(18_000);
  // Proposed doc fix only: classifyV22Asset :86 "collateral/base mint" -> "base (underlying) mint".
});
```

## Per-market mismatch table (261 rows)

- `created` is the oldest signature seen. "(or older)" means paging stopped before the start of the history.
- The table landed at 124ba2b1, 2026-10-29T09:17Z.

| # | wrapper | market | collateral mint | class | field | table | on-chain | created (oldest sig) | label | ref |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 6kpg | `DZfeLdFFz3DMCKcBCtfpDSAq1Fnz4RHDoDtiNBFLc3o` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 2 | 6kpg | `DZfeLdFFz3DMCKcBCtfpDSAq1Fnz4RHDoDtiNBFLc3o` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 3 | 6kpg | `DZfeLdFFz3DMCKcBCtfpDSAq1Fnz4RHDoDtiNBFLc3o` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 4 | 6kpg | `K6xMbo6GUNhhAf2Krrm6pUCiFj1qbdZPSnrXig1scHi` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 5 | 6kpg | `K6xMbo6GUNhhAf2Krrm6pUCiFj1qbdZPSnrXig1scHi` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 6 | 6kpg | `QeZ3W7YF25Ms6yGpFqJuqV2yFMAysZUTzj1kMBRX9By` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 7 | 6kpg | `QeZ3W7YF25Ms6yGpFqJuqV2yFMAysZUTzj1kMBRX9By` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 8 | 6kpg | `QeZ3W7YF25Ms6yGpFqJuqV2yFMAysZUTzj1kMBRX9By` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 9 | 6kpg | `QeZ3W7YF25Ms6yGpFqJuqV2yFMAysZUTzj1kMBRX9By` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 10 | 6kpg | `Su3emGX1YuyfEevu4HB1ANMXrnGdxcjXcR2JbRvAoGC` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 11 | 6kpg | `Su3emGX1YuyfEevu4HB1ANMXrnGdxcjXcR2JbRvAoGC` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 12 | 6kpg | `Su3emGX1YuyfEevu4HB1ANMXrnGdxcjXcR2JbRvAoGC` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 13 | 6kpg | `VsKteRR8Ymfm3EuxZ7f5R1TPTMQcmoE21WxNabxA4h7` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 14 | 6kpg | `VsKteRR8Ymfm3EuxZ7f5R1TPTMQcmoE21WxNabxA4h7` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 15 | 6kpg | `VsKteRR8Ymfm3EuxZ7f5R1TPTMQcmoE21WxNabxA4h7` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 16 | 6kpg | `VsKteRR8Ymfm3EuxZ7f5R1TPTMQcmoE21WxNabxA4h7` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 17 | 6kpg | `YQggvbfeEoqpXp6AzHyiQuJB68uggmCKhXpEea7KcYe` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 18 | 6kpg | `YQggvbfeEoqpXp6AzHyiQuJB68uggmCKhXpEea7KcYe` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 19 | 6kpg | `YQggvbfeEoqpXp6AzHyiQuJB68uggmCKhXpEea7KcYe` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 20 | 6kpg | `YQggvbfeEoqpXp6AzHyiQuJB68uggmCKhXpEea7KcYe` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 21 | 6kpg | `25xGmJg5ZaAckSXCnnvhSwsvzJqi82UqpR82UFtsZiNC` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 22 | 6kpg | `25xGmJg5ZaAckSXCnnvhSwsvzJqi82UqpR82UFtsZiNC` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 23 | 6kpg | `25xGmJg5ZaAckSXCnnvhSwsvzJqi82UqpR82UFtsZiNC` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 24 | 6kpg | `294orabCvLGRKSfiiqxQT5F4owssHzHbuK4kqTuobmbb` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-19 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 25 | 6kpg | `294orabCvLGRKSfiiqxQT5F4owssHzHbuK4kqTuobmbb` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-19 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 26 | 6kpg | `2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 27 | 6kpg | `2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-11-13 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 28 | 6kpg | `2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-11-13 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 29 | 6kpg | `2xhsLP9NLkUMMsCsyzkHM9R1zsVU2V2vDo6v9WuPBzVw` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-11-13 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 30 | 6kpg | `3TbThULumCsxVwQHUu1kQyCG81EroyzHEDYE4SBw4MyB` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 31 | 6kpg | `3TbThULumCsxVwQHUu1kQyCG81EroyzHEDYE4SBw4MyB` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 32 | 6kpg | `3vW8VARnfB4y3QdJaWYebSv5WQvChnAHFL3MNLSH4JAy` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 33 | 6kpg | `3vW8VARnfB4y3QdJaWYebSv5WQvChnAHFL3MNLSH4JAy` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-11-13 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 34 | 6kpg | `3vW8VARnfB4y3QdJaWYebSv5WQvChnAHFL3MNLSH4JAy` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-11-13 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 35 | 6kpg | `3vW8VARnfB4y3QdJaWYebSv5WQvChnAHFL3MNLSH4JAy` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-11-13 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 36 | 6kpg | `4TWQUywtN4DGzAh49nCfjuReywpmUC1tvwoKLjSztLt7` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 37 | 6kpg | `4TWQUywtN4DGzAh49nCfjuReywpmUC1tvwoKLjSztLt7` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 38 | 6kpg | `4TWQUywtN4DGzAh49nCfjuReywpmUC1tvwoKLjSztLt7` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 39 | 6kpg | `4TWQUywtN4DGzAh49nCfjuReywpmUC1tvwoKLjSztLt7` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 40 | 6kpg | `4beVPGLpox1Amg2jRqF5feCPUGt8BCfH4bzYnCUnoAk9` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 41 | 6kpg | `4beVPGLpox1Amg2jRqF5feCPUGt8BCfH4bzYnCUnoAk9` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 42 | 6kpg | `4o9q6hYsycXGBAj5e9JnbenbTvyi8PxubDyZ3aVpgVtX` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 43 | 6kpg | `4o9q6hYsycXGBAj5e9JnbenbTvyi8PxubDyZ3aVpgVtX` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 44 | 6kpg | `4o9q6hYsycXGBAj5e9JnbenbTvyi8PxubDyZ3aVpgVtX` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 45 | 6kpg | `52Ug8mJM9VbUudto5ih4frY8HRHugshLTmW1H7H1G3Lu` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-03 | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 46 | 6kpg | `56pWj8zYeZMv6oHHf4nwAfWAunzixxknaVNEFY48oJ2Y` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 47 | 6kpg | `56pWj8zYeZMv6oHHf4nwAfWAunzixxknaVNEFY48oJ2Y` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 48 | 6kpg | `5DWaFGSEZ3VesmWuk2Rr2k35nios4R8zz5sx5B4FwFkf` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 49 | 6kpg | `5DWaFGSEZ3VesmWuk2Rr2k35nios4R8zz5sx5B4FwFkf` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 50 | 6kpg | `5DWaFGSEZ3VesmWuk2Rr2k35nios4R8zz5sx5B4FwFkf` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 51 | 6kpg | `5KDWvRc4iuHFuYh56zWuqU7VQup42KbB3kttjAZYoetn` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 52 | 6kpg | `5KDWvRc4iuHFuYh56zWuqU7VQup42KbB3kttjAZYoetn` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 53 | 6kpg | `5RLwX6TgSGcARyyvP7Mg578oKrDcfQ57weZGYwY85yjU` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 54 | 6kpg | `5RLwX6TgSGcARyyvP7Mg578oKrDcfQ57weZGYwY85yjU` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 55 | 6kpg | `5RLwX6TgSGcARyyvP7Mg578oKrDcfQ57weZGYwY85yjU` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 56 | 6kpg | `5RLwX6TgSGcARyyvP7Mg578oKrDcfQ57weZGYwY85yjU` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 57 | 6kpg | `5S7h2kKgsnHi4sNRFqMwmxnSUnCYfbBGq7khYu14jgPb` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-21 (or older) | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 58 | 6kpg | `5S7h2kKgsnHi4sNRFqMwmxnSUnCYfbBGq7khYu14jgPb` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-21 (or older) | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 59 | 6kpg | `63jCwsLasFSHB1cSgNbZaveKZnpZahxMUiMciMDFJoqL` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 60 | 6kpg | `63jCwsLasFSHB1cSgNbZaveKZnpZahxMUiMciMDFJoqL` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 61 | 6kpg | `68Jqwvd7o5gvsgG9y5d1W4WR141KkhmNNAkhsB5LGkPu` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-14 (or older) | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 62 | 6kpg | `68Jqwvd7o5gvsgG9y5d1W4WR141KkhmNNAkhsB5LGkPu` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-14 (or older) | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 63 | 6kpg | `6J3G1yNAo7bmGJjGNkmxL691JrfKUFvCtnZNosj9pnoX` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 64 | 6kpg | `6J3G1yNAo7bmGJjGNkmxL691JrfKUFvCtnZNosj9pnoX` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 65 | 6kpg | `6J3G1yNAo7bmGJjGNkmxL691JrfKUFvCtnZNosj9pnoX` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 66 | 6kpg | `6Ky4yqSvm74YWCZT16tgisp25mrfoo7PxawXKs8ivShB` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-15 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 67 | 6kpg | `6Ky4yqSvm74YWCZT16tgisp25mrfoo7PxawXKs8ivShB` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-15 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 68 | 6kpg | `6TfAsNSi8dNdNCr4FQnXUmV9aUHD8ciz25gLR1MVVpUa` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 69 | 6kpg | `6TfAsNSi8dNdNCr4FQnXUmV9aUHD8ciz25gLR1MVVpUa` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 70 | 6kpg | `6YppKdUiMmQSie7DrpJgQ9ofmCxvEhanKoRw6e9Yzh4T` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-05 | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 71 | 6kpg | `6YppKdUiMmQSie7DrpJgQ9ofmCxvEhanKoRw6e9Yzh4T` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-05 | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 72 | 6kpg | `6fonYScxUpeN8782wm1DQMPJVZj5vUGXnKg75GTRSBUF` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-14 (or older) | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 73 | 6kpg | `6fonYScxUpeN8782wm1DQMPJVZj5vUGXnKg75GTRSBUF` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-14 (or older) | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 74 | 6kpg | `6mqz4o7juaYYv78oQtrz5fNFPZtvYp8sC1UgdSmWvbNX` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-15 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 75 | 6kpg | `6mqz4o7juaYYv78oQtrz5fNFPZtvYp8sC1UgdSmWvbNX` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-15 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 76 | 6kpg | `7f52gFQcdhGBorp1DmuThCQ1wiPVMozEW7mTVq37ULbj` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 77 | 6kpg | `7f52gFQcdhGBorp1DmuThCQ1wiPVMozEW7mTVq37ULbj` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 78 | 6kpg | `7fU9teqRPQauqEykmQ9vszXvqu3GMcPXtCsM72LfEwoh` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 79 | 6kpg | `7fU9teqRPQauqEykmQ9vszXvqu3GMcPXtCsM72LfEwoh` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 80 | 6kpg | `7r7f2hGc9GbfDpRit514AurK3DEE3Lk2d97Cghxw1obP` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 81 | 6kpg | `7r7f2hGc9GbfDpRit514AurK3DEE3Lk2d97Cghxw1obP` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 82 | 6kpg | `7r7f2hGc9GbfDpRit514AurK3DEE3Lk2d97Cghxw1obP` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 83 | 6kpg | `7r7f2hGc9GbfDpRit514AurK3DEE3Lk2d97Cghxw1obP` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 84 | 6kpg | `7szMk5jm6piFEGLnowwbAVSBYiLY5RH7QMdnJ9Xjyoht` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 85 | 6kpg | `7szMk5jm6piFEGLnowwbAVSBYiLY5RH7QMdnJ9Xjyoht` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-23 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 86 | 6kpg | `819p1NhMJvG7sBV2XNnj3xfkF9gje5yy1UBWuMQtC6uE` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-16 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 87 | 6kpg | `819p1NhMJvG7sBV2XNnj3xfkF9gje5yy1UBWuMQtC6uE` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-16 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 88 | 6kpg | `869FCGZEEvqH56RN5KMBeGRL3QmerJ7d9Wniq1bstacd` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 89 | 6kpg | `869FCGZEEvqH56RN5KMBeGRL3QmerJ7d9Wniq1bstacd` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 90 | 6kpg | `869FCGZEEvqH56RN5KMBeGRL3QmerJ7d9Wniq1bstacd` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 91 | 6kpg | `869FCGZEEvqH56RN5KMBeGRL3QmerJ7d9Wniq1bstacd` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 92 | 6kpg | `8JAjikNFneRQXCXAfkEpXMHMX6wB5bXnFKhatwnw4277` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 93 | 6kpg | `8JAjikNFneRQXCXAfkEpXMHMX6wB5bXnFKhatwnw4277` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 94 | 6kpg | `8JAjikNFneRQXCXAfkEpXMHMX6wB5bXnFKhatwnw4277` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 95 | 6kpg | `9R5kYEkTUsR8nnpmyn9rYijebnUJtWyWrohVyD4twVW5` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 96 | 6kpg | `9R5kYEkTUsR8nnpmyn9rYijebnUJtWyWrohVyD4twVW5` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 97 | 6kpg | `9R5kYEkTUsR8nnpmyn9rYijebnUJtWyWrohVyD4twVW5` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 98 | 6kpg | `9nprHfroG2w4tJWsnBMy7SVPPr7Mxco9i3qZ56nsnMws` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-21 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 99 | 6kpg | `9nprHfroG2w4tJWsnBMy7SVPPr7Mxco9i3qZ56nsnMws` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-21 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 100 | 6kpg | `A8XsQeovaevpHLgkWQx3Yg2Q3DuCfjiRvmtagmr53kew` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 101 | 6kpg | `A8XsQeovaevpHLgkWQx3Yg2Q3DuCfjiRvmtagmr53kew` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 102 | 6kpg | `AG3cd7uHxUXTDKWQgYVZJYTU4pkyVRKa5K6mjfYCAtSt` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 103 | 6kpg | `AG3cd7uHxUXTDKWQgYVZJYTU4pkyVRKa5K6mjfYCAtSt` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 104 | 6kpg | `ALdzXdcRjbHfKyf3XKHDAGWPvDD1Dt1qHBjsaEdN76PA` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 105 | 6kpg | `ALdzXdcRjbHfKyf3XKHDAGWPvDD1Dt1qHBjsaEdN76PA` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 106 | 6kpg | `ARSMzcMZzgZT2f4GJVbyJsLSuvyuTHvkbaS3fYeoMrvK` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 107 | 6kpg | `ARSMzcMZzgZT2f4GJVbyJsLSuvyuTHvkbaS3fYeoMrvK` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 108 | 6kpg | `AXyQMrAENwUvaHRJkXHekF6T6VsyfYP2A3BpNjA6uvsJ` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 109 | 6kpg | `AXyQMrAENwUvaHRJkXHekF6T6VsyfYP2A3BpNjA6uvsJ` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 110 | 6kpg | `B5b7qwALa7bxS6ByDTYnZTkwkA5JqDGGpGKCEREGZ699` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-16 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 111 | 6kpg | `B5b7qwALa7bxS6ByDTYnZTkwkA5JqDGGpGKCEREGZ699` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-16 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 112 | 6kpg | `B7N9sksLRY75sNVzjK2w1im6BuXHXzskiGL9Y6MgcPuv` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-05 | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 113 | 6kpg | `B7N9sksLRY75sNVzjK2w1im6BuXHXzskiGL9Y6MgcPuv` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-05 | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 114 | 6kpg | `BDJMcmtGZNTNoHJgasm5LdVagW5pJQY4EsshX2Ybf7NF` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 115 | 6kpg | `BDJMcmtGZNTNoHJgasm5LdVagW5pJQY4EsshX2Ybf7NF` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 116 | 6kpg | `BDJMcmtGZNTNoHJgasm5LdVagW5pJQY4EsshX2Ybf7NF` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 117 | 6kpg | `BYFuWyuoUGhP1n8wpD8gXH2ciDsegyF1UJCQvBiVx7T5` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 118 | 6kpg | `BYFuWyuoUGhP1n8wpD8gXH2ciDsegyF1UJCQvBiVx7T5` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 119 | 6kpg | `BYFuWyuoUGhP1n8wpD8gXH2ciDsegyF1UJCQvBiVx7T5` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:43/49 |
| 120 | 6kpg | `C82Q1mgZ71YSMrAatyg2MqfBu2234so5XasU1QPi9bMj` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 121 | 6kpg | `C82Q1mgZ71YSMrAatyg2MqfBu2234so5XasU1QPi9bMj` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 122 | 6kpg | `C82Q1mgZ71YSMrAatyg2MqfBu2234so5XasU1QPi9bMj` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 123 | 6kpg | `C82Q1mgZ71YSMrAatyg2MqfBu2234so5XasU1QPi9bMj` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 124 | 6kpg | `CRC2sowKoJaMt388iovH3ZkLeHSEYAmHp15nokwrz9Zk` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 125 | 6kpg | `CRC2sowKoJaMt388iovH3ZkLeHSEYAmHp15nokwrz9Zk` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 126 | 6kpg | `CRC2sowKoJaMt388iovH3ZkLeHSEYAmHp15nokwrz9Zk` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 127 | 6kpg | `D9iNw6B3RJcA6cH8oL6GBquh2Hyp9sVYuZAhQtDv5SMU` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 128 | 6kpg | `D9iNw6B3RJcA6cH8oL6GBquh2Hyp9sVYuZAhQtDv5SMU` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 129 | 6kpg | `D9iNw6B3RJcA6cH8oL6GBquh2Hyp9sVYuZAhQtDv5SMU` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-17 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 130 | 6kpg | `DBm9EhroVbVPJyRjQUpje9DWHmm79Jds7YXPsQEPRrRi` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-10 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 131 | 6kpg | `DBm9EhroVbVPJyRjQUpje9DWHmm79Jds7YXPsQEPRrRi` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-10 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 132 | 6kpg | `DBm9EhroVbVPJyRjQUpje9DWHmm79Jds7YXPsQEPRrRi` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-10 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 133 | 6kpg | `DJM81s8hi5KnozZrgL5MzdJ8sN1mnxBzAY17VBTVkxwU` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-10 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 134 | 6kpg | `DJM81s8hi5KnozZrgL5MzdJ8sN1mnxBzAY17VBTVkxwU` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-10 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 135 | 6kpg | `DK7FJjVWsMvbriMwmC5ixpT9topuBzBfevD2hqrd3hZ2` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-25 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 136 | 6kpg | `DK7FJjVWsMvbriMwmC5ixpT9topuBzBfevD2hqrd3hZ2` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-25 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 137 | 6kpg | `EC9VKYTz4omiCPacX5hYrHoReETeTeWPX9rbU4ukYM48` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 138 | 6kpg | `EC9VKYTz4omiCPacX5hYrHoReETeTeWPX9rbU4ukYM48` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 139 | 6kpg | `EC9VKYTz4omiCPacX5hYrHoReETeTeWPX9rbU4ukYM48` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 140 | 6kpg | `ELaepc4xFuQKcMMr2B63iJhGhyKbzvjvKJ8C9ZcT4eVf` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-22 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 141 | 6kpg | `ELaepc4xFuQKcMMr2B63iJhGhyKbzvjvKJ8C9ZcT4eVf` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-22 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 142 | 6kpg | `FGYv3PzCLRjK7UT772UVZFPcLHjxw48MwhYkro4KNrmJ` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-13 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 143 | 6kpg | `FGYv3PzCLRjK7UT772UVZFPcLHjxw48MwhYkro4KNrmJ` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-13 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 144 | 6kpg | `FRVP35ujCY5bX4k5e5BWwpsJsiGaBeLZ6K3VckJNemEz` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 145 | 6kpg | `FRVP35ujCY5bX4k5e5BWwpsJsiGaBeLZ6K3VckJNemEz` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 146 | 6kpg | `G9aJKvwKf77g9RWTJUyiFNbQJ1c9u4NpuQYW6xakiX33` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 147 | 6kpg | `G9aJKvwKf77g9RWTJUyiFNbQJ1c9u4NpuQYW6xakiX33` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 148 | 6kpg | `G9aJKvwKf77g9RWTJUyiFNbQJ1c9u4NpuQYW6xakiX33` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 149 | 6kpg | `G9aJKvwKf77g9RWTJUyiFNbQJ1c9u4NpuQYW6xakiX33` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-20 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 150 | 6kpg | `GSJ5Z7CBYjCepi8HLE5DjwyTPCRiVVofptXFQZ4iM8on` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-10 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 151 | 6kpg | `GSJ5Z7CBYjCepi8HLE5DjwyTPCRiVVofptXFQZ4iM8on` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-10 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 152 | 6kpg | `GSJ5Z7CBYjCepi8HLE5DjwyTPCRiVVofptXFQZ4iM8on` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-10 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 153 | 6kpg | `GtUe5hYy8scuMsp2cmXt7WfCfqKVgTJ8RjuTyvz3MB8B` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-13 (or older) | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 154 | 6kpg | `GtUe5hYy8scuMsp2cmXt7WfCfqKVgTJ8RjuTyvz3MB8B` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-13 (or older) | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 155 | 6kpg | `H9uGY9QmeC6W9qsLF3fLxtgoMSz8Xd5sVFknr3zZNgiq` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-13 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 156 | 6kpg | `H9uGY9QmeC6W9qsLF3fLxtgoMSz8Xd5sVFknr3zZNgiq` | ERe2nV… | meme | stakeCooldownSlots | 150 | absent | 2026-10-13 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 157 | 6kpg | `H9uGY9QmeC6W9qsLF3fLxtgoMSz8Xd5sVFknr3zZNgiq` | ERe2nV… | meme | stakePoolMode | 2 | absent | 2026-10-13 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 158 | 6kpg | `HGcBU3LXdfQL3FtceKmHEWJCLKU4QxodJwUpyxCTvGgs` | ERe2nV… | meme | staleWindowSlots | 54000 | 9000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 159 | 6kpg | `HGcBU3LXdfQL3FtceKmHEWJCLKU4QxodJwUpyxCTvGgs` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 160 | 6kpg | `HKpBepzgPNXJmJjBXRDeAMPLbkyizM1q56gXBKqs7B3o` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 161 | 6kpg | `HKpBepzgPNXJmJjBXRDeAMPLbkyizM1q56gXBKqs7B3o` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-14 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 162 | 6kpg | `HNKzKtHurQtgxvEoPXRaifj6ucYECr2piW8k1DjPStdY` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-16 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 163 | 6kpg | `HNKzKtHurQtgxvEoPXRaifj6ucYECr2piW8k1DjPStdY` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-16 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 164 | 6kpg | `HqZ9ZhcC3vUsKFFENaE34jCXaiSqnrKsrcC4mmcsSzrh` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-15 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 165 | 6kpg | `HqZ9ZhcC3vUsKFFENaE34jCXaiSqnrKsrcC4mmcsSzrh` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-15 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 166 | 6kpg | `HqZ9ZhcC3vUsKFFENaE34jCXaiSqnrKsrcC4mmcsSzrh` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-15 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 167 | 6kpg | `HtaexRpm2aEJ79smhFVRbLDcj8KktreysjeUeaYVnrYE` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 168 | 6kpg | `HtaexRpm2aEJ79smhFVRbLDcj8KktreysjeUeaYVnrYE` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 169 | 6kpg | `HtaexRpm2aEJ79smhFVRbLDcj8KktreysjeUeaYVnrYE` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 170 | 6kpg | `HwFu3x4KwKjP8D3nGAcEvQQJ1Xjkez32TuAMgUd3DCkp` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 171 | 6kpg | `HwFu3x4KwKjP8D3nGAcEvQQJ1Xjkez32TuAMgUd3DCkp` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 172 | 6kpg | `HxmbddqVGpims4DAYx3nxiSeNfBCyfpngdojhz3yWGCJ` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-15 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 173 | 6kpg | `HxmbddqVGpims4DAYx3nxiSeNfBCyfpngdojhz3yWGCJ` | ERe2nV… | meme | stakePoolMode | 2 | 1 | 2026-10-15 | expected (pre-table market) | src/abi/v22-launch-settings.ts:43/49 |
| 174 | 6kpg | `HxmbddqVGpims4DAYx3nxiSeNfBCyfpngdojhz3yWGCJ` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-15 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 175 | 6kpg | `J1b5LxLKipxiM5QzXB5147poLxQneSF6c5F2HuPLQrec` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 176 | 6kpg | `J1b5LxLKipxiM5QzXB5147poLxQneSF6c5F2HuPLQrec` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-17 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 177 | 6kpg | `J2pz2HFpfjPqEwxxV7CiohPo14j3ifZWxR6qEKZQWVK7` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-05 | devnet-only (app flat 18000, launch-wire.ts:96) | src/abi/v22-launch-settings.ts:41/47 |
| 178 | 6kpg | `J2pz2HFpfjPqEwxxV7CiohPo14j3ifZWxR6qEKZQWVK7` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-11-05 | devnet-only | src/abi/v22-launch-settings.ts:42/48 |
| 179 | 6kpg | `J5vfVELevNZ5TUZjzPekB1czphR8W8tgVXZNQRBfSojs` | ERe2nV… | meme | staleWindowSlots | 54000 | 18000 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 180 | 6kpg | `J5vfVELevNZ5TUZjzPekB1czphR8W8tgVXZNQRBfSojs` | ERe2nV… | meme | stakeCooldownSlots | 150 | 5 | 2026-10-20 | expected (pre-table market) | src/abi/v22-launch-settings.ts:42/48 |
| 181 | 6kpg | `J7wb6DhRV1WdtQkYXwb5BqA1jBF2mPZ3F8F5XpEDJZbE` | ERe2nV… | meme | staleWindowSlots | 54000 | 0 | 2026-10-15 | expected (pre-table market) | src/abi/v22-launch-settings.ts:41/47 |
| 182 | 6kpg | `J7wb6DhRV1WdtQkYXwb5BqA1jBF2mPZ3F8F5XpEDJZbE` | ERe2nV… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-10-15 | expected (pre-table market) (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 183 | 5NGg | `2298qSZP3eRFEthxC35Vo24HLmQARsYztKg1PPYJNyVt` | DJ54k4… | meme | stakePoolMode | 2 | 1 | 2026-11-24 (or older) | devnet-only | src/abi/v22-launch-settings.ts:43/49 |
| 184 | 5NGg | `2CeEvwTXpW6Wi5qLUvA8EkKp6rXoJQ39bX2C5pwDFHLf` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-11-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 185 | 5NGg | `2CeEvwTXpW6Wi5qLUvA8EkKp6rXoJQ39bX2C5pwDFHLf` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-11-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 186 | 5NGg | `2EFzziwgfyV28c99FRG7NVyeUNyX2Yzja5CVUTABTsaP` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 187 | 5NGg | `2EFzziwgfyV28c99FRG7NVyeUNyX2Yzja5CVUTABTsaP` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 188 | 5NGg | `2EFzziwgfyV28c99FRG7NVyeUNyX2Yzja5CVUTABTsaP` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 189 | 5NGg | `2EFzziwgfyV28c99FRG7NVyeUNyX2Yzja5CVUTABTsaP` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 190 | 5NGg | `2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT` | DJ54k4… | meme | staleWindowSlots | 54000 | 18000 | 2026-12-11 (or older) | expected (base mint So11… is major: 18000 = major row; collateral-mint input gives meme) | src/abi/v22-launch-settings.ts:88 |
| 191 | 5NGg | `2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-11 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 192 | 5NGg | `2xM857tp7Epu4cinmd6hRZbwNR64iC3u94Eoxrote4fT` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-11 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 193 | 5NGg | `3Ko8RvSyRLj98QTnwTqXcVJSz9Poi4Bwn5ZJTZr38zQr` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 194 | 5NGg | `3Ko8RvSyRLj98QTnwTqXcVJSz9Poi4Bwn5ZJTZr38zQr` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 195 | 5NGg | `3Ko8RvSyRLj98QTnwTqXcVJSz9Poi4Bwn5ZJTZr38zQr` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 196 | 5NGg | `3Ko8RvSyRLj98QTnwTqXcVJSz9Poi4Bwn5ZJTZr38zQr` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 197 | 5NGg | `3gJZshLnzPKJGMBuXPKMo6kiYbEndB87H2BiiAuKyokF` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 198 | 5NGg | `3gJZshLnzPKJGMBuXPKMo6kiYbEndB87H2BiiAuKyokF` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 199 | 5NGg | `3gJZshLnzPKJGMBuXPKMo6kiYbEndB87H2BiiAuKyokF` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 200 | 5NGg | `3gJZshLnzPKJGMBuXPKMo6kiYbEndB87H2BiiAuKyokF` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 201 | 5NGg | `4DCkKRohWnLSP6DT7N21tQTHGSYCeg9LFnY4KdHtUYv4` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 202 | 5NGg | `4DCkKRohWnLSP6DT7N21tQTHGSYCeg9LFnY4KdHtUYv4` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 203 | 5NGg | `4DCkKRohWnLSP6DT7N21tQTHGSYCeg9LFnY4KdHtUYv4` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 204 | 5NGg | `4DCkKRohWnLSP6DT7N21tQTHGSYCeg9LFnY4KdHtUYv4` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 205 | 5NGg | `55oN84dtfNo6RELCifmycnnRFU7GCYWdswwueUimeqfD` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 206 | 5NGg | `55oN84dtfNo6RELCifmycnnRFU7GCYWdswwueUimeqfD` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 207 | 5NGg | `55oN84dtfNo6RELCifmycnnRFU7GCYWdswwueUimeqfD` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 208 | 5NGg | `55oN84dtfNo6RELCifmycnnRFU7GCYWdswwueUimeqfD` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 209 | 5NGg | `5B1ir2iBd5sxw9D1ZeCgwj3YisjXpqB6uzig3Lu1RG7y` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 210 | 5NGg | `5B1ir2iBd5sxw9D1ZeCgwj3YisjXpqB6uzig3Lu1RG7y` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 211 | 5NGg | `79Rs1cM9Hn4yVTAXc4kJZXg71KzE8iQKQopSv9CnHafy` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 212 | 5NGg | `79Rs1cM9Hn4yVTAXc4kJZXg71KzE8iQKQopSv9CnHafy` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 213 | 5NGg | `79Rs1cM9Hn4yVTAXc4kJZXg71KzE8iQKQopSv9CnHafy` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 214 | 5NGg | `79Rs1cM9Hn4yVTAXc4kJZXg71KzE8iQKQopSv9CnHafy` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 215 | 5NGg | `7oVZDUWpUQVBVjjzaTdHJzVb8vuuHzTtFqo8VJEPFsDC` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 216 | 5NGg | `7oVZDUWpUQVBVjjzaTdHJzVb8vuuHzTtFqo8VJEPFsDC` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 217 | 5NGg | `7oVZDUWpUQVBVjjzaTdHJzVb8vuuHzTtFqo8VJEPFsDC` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 218 | 5NGg | `7oVZDUWpUQVBVjjzaTdHJzVb8vuuHzTtFqo8VJEPFsDC` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 219 | 5NGg | `7r63GLMdD8x59XqUwecjUtdRFg7PeqNd6wqpz9EFnTer` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 220 | 5NGg | `7r63GLMdD8x59XqUwecjUtdRFg7PeqNd6wqpz9EFnTer` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 221 | 5NGg | `8GmcpdiuKbckJg35PQdGnVMiR2WrbLpvGfpQXfqnfLvC` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-10 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 222 | 5NGg | `8GmcpdiuKbckJg35PQdGnVMiR2WrbLpvGfpQXfqnfLvC` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-10 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 223 | 5NGg | `8Q7pdNVEgx1wLj212oUVCMAqcGKQZtkaPZhf9LxwmhvN` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 224 | 5NGg | `8Q7pdNVEgx1wLj212oUVCMAqcGKQZtkaPZhf9LxwmhvN` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 225 | 5NGg | `8Tkv1x6SuHBDjMGxpeydFfaf79TCA5b3P8kPq8CAoCkh` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 226 | 5NGg | `8Tkv1x6SuHBDjMGxpeydFfaf79TCA5b3P8kPq8CAoCkh` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 227 | 5NGg | `8Tkv1x6SuHBDjMGxpeydFfaf79TCA5b3P8kPq8CAoCkh` | DJ54k4… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-12-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 228 | 5NGg | `8xq6865XB8sTaVvq9SJ9w7He3YEKH45zHdC8ihfq3wXB` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 229 | 5NGg | `8xq6865XB8sTaVvq9SJ9w7He3YEKH45zHdC8ihfq3wXB` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 230 | 5NGg | `98ymywtvKDQZaMqMJBYAR58Szb9fkPzexRyPGC6kUqEN` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-10 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 231 | 5NGg | `98ymywtvKDQZaMqMJBYAR58Szb9fkPzexRyPGC6kUqEN` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-10 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 232 | 5NGg | `AAgN9iJcJjyXXHdyG8HJ39NXJXbYAtf4frpTwscpQsek` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 233 | 5NGg | `AAgN9iJcJjyXXHdyG8HJ39NXJXbYAtf4frpTwscpQsek` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 234 | 5NGg | `AAgN9iJcJjyXXHdyG8HJ39NXJXbYAtf4frpTwscpQsek` | DJ54k4… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-12-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 235 | 5NGg | `AfWhFTKXYXJ6wQpRksu8PTxxBE28GB496HHvLEQYpgdT` | DJ54k4… | meme | staleWindowSlots | 54000 | 18000 | 2026-12-09 (or older) | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 236 | 5NGg | `AfWhFTKXYXJ6wQpRksu8PTxxBE28GB496HHvLEQYpgdT` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 237 | 5NGg | `AfWhFTKXYXJ6wQpRksu8PTxxBE28GB496HHvLEQYpgdT` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 238 | 5NGg | `AfWhFTKXYXJ6wQpRksu8PTxxBE28GB496HHvLEQYpgdT` | DJ54k4… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 239 | 5NGg | `DQoJXcwcym9EwMGZszvE6YVJ1izFYr6UL42jcULXUTTm` | So1111… | major | staleWindowSlots | 18000 | 0 | 2026-11-10 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 240 | 5NGg | `DQoJXcwcym9EwMGZszvE6YVJ1izFYr6UL42jcULXUTTm` | So1111… | major | stakeCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 241 | 5NGg | `DQoJXcwcym9EwMGZszvE6YVJ1izFYr6UL42jcULXUTTm` | So1111… | major | stakePoolMode | 2 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 242 | 5NGg | `DQoJXcwcym9EwMGZszvE6YVJ1izFYr6UL42jcULXUTTm` | So1111… | major | earnRedemptionCooldownSlots | 150 | absent | 2026-11-10 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 243 | 5NGg | `EHryvvS8diktaJcARdBFk5oSuFJyy7K55QJVTmy1oEKQ` | DJ54k4… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-08 | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 244 | 5NGg | `Erqe6gDvsaXQKC7JCLnPFMpZiduvCEXMhv1m3M1nQG6i` | DJ54k4… | meme | staleWindowSlots | 54000 | 18000 | 2026-12-09 (or older) | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 245 | 5NGg | `Erqe6gDvsaXQKC7JCLnPFMpZiduvCEXMhv1m3M1nQG6i` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 246 | 5NGg | `Erqe6gDvsaXQKC7JCLnPFMpZiduvCEXMhv1m3M1nQG6i` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 247 | 5NGg | `Erqe6gDvsaXQKC7JCLnPFMpZiduvCEXMhv1m3M1nQG6i` | DJ54k4… | meme | earnRedemptionCooldownSlots | 150 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:44/50 |
| 248 | 5NGg | `Et6R8mXtUvTJkAu23ZVuLC3ifSMAgVVnrqefeJMvsNgU` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-11-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 249 | 5NGg | `Et6R8mXtUvTJkAu23ZVuLC3ifSMAgVVnrqefeJMvsNgU` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-11-08 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 250 | 5NGg | `FAR62Ws8u6xpTHeFAkuX1ALiqKUTQmwhHcV66wnePm3Z` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-11 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 251 | 5NGg | `FAR62Ws8u6xpTHeFAkuX1ALiqKUTQmwhHcV66wnePm3Z` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-11 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 252 | 5NGg | `FW9oknjD3kwkR9jF2kP8TFGNrwxZTMbgdzBCm8JqKPck` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 253 | 5NGg | `FW9oknjD3kwkR9jF2kP8TFGNrwxZTMbgdzBCm8JqKPck` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 254 | 5NGg | `G2wipz3k28TyVqdKnzpTcEGWkB4bHJXwNrCbi4DVgPez` | DJ54k4… | meme | staleWindowSlots | 54000 | 18000 | 2026-11-24 (or older) | devnet-only | src/abi/v22-launch-settings.ts:41/47 |
| 255 | 5NGg | `G2wipz3k28TyVqdKnzpTcEGWkB4bHJXwNrCbi4DVgPez` | DJ54k4… | meme | stakePoolMode | 2 | 1 | 2026-11-24 (or older) | devnet-only | src/abi/v22-launch-settings.ts:43/49 |
| 256 | 5NGg | `GvH6X6oNGG6DHAZHmBp2fY3GomDxLNxsfcnY4DLjevkB` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-10 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 257 | 5NGg | `GvH6X6oNGG6DHAZHmBp2fY3GomDxLNxsfcnY4DLjevkB` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-10 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 258 | 5NGg | `HLnyyKctgninPwXKjfEQXsr6wwbLMtW7toT9VA8hFb36` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 259 | 5NGg | `HLnyyKctgninPwXKjfEQXsr6wwbLMtW7toT9VA8hFb36` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
| 260 | 5NGg | `HmDNwiW68wUogboAirtm1jCTSfHs2eUbFUR4AyRJmDqV` | DJ54k4… | meme | stakeCooldownSlots | 150 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:42/48 |
| 261 | 5NGg | `HmDNwiW68wUogboAirtm1jCTSfHs2eUbFUR4AyRJmDqV` | DJ54k4… | meme | stakePoolMode | 2 | absent | 2026-12-09 (or older) | devnet-only (not launched) | src/abi/v22-launch-settings.ts:43/49 |
