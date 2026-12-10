# specs/matcher-parity.json vs percolator-match — drift report (2026-12-10)

SDK base: feat/v22-sdk-growth dbe129c (spec unchanged since be751b8, 2026-08-28).
Matcher: `4bf1410` = `release/v22-matcher` head (checked with `git ls-remote`; the v2.2 head **is** 4bf1410).
No cargo run. Each value was read from the Rust source. For comparison, `main` 570d4c4 has no v2 code.

## Headline

1. The committed spec is byte-for-byte what the `main` / d4d4f1c-era generator emits. It is **not** what
   `release/v22-matcher` emits. The v2.2 generator (`src/bin/sdk_parity_fixtures.rs` @4bf1410) has had
   backing-fee-cap entries since 12bd671 (2026-09-21). The spec has none of them (7 entries missing, 1 stale).
2. The second generator, `src/bin/sdk_parity_fixtures_v2.rs` @4bf1410 (call ext v1/v2/v3, ctx v2 block,
   tag 5, requested-fee flags, errors), has **no spec file in the SDK**. The only check is hard-coded hex in
   test/matcher-v2.test.ts, pinned to 4a0f696.
3. Parity Gate (`.github/workflows/parity-gate.yml:97-101`) checks out percolator-match's **default branch
   (main)** and runs only on PRs into SDK main plus a nightly cron. The 2026-12-10 nightly run 48608579937
   printed `[percolator-match] parity OK` against main. That gate cannot see v2.2 drift.
4. The SDK's own encoders and decoders match 4bf1410 byte-for-byte on every layout entry (below). The one
   SDK semantic drift is on the trading path: fee quoting (item T1).

## Entry-by-entry (spec value | Rust 4bf1410 file:line | SDK consumer | status)

### tags
| entry | spec | Rust | SDK | status |
|---|---|---|---|---|
| MatcherCall | 0 | lib.rs:49 | wrapper builds tag 0 (trade CPI); `decodeMatcherCallExt` slices it | OK |
| InitMatcherCtx | 2 | lib.rs:51 | `encodeMatcherInitPassive` instructions.ts:5141 (buf[0]=2) | OK |
| BatchMatcherCall | 3 | lib.rs:53 | `encodeMatcherBatchCall` matcher-v2.ts:682 | OK |
| ConfigureBackingFeeCap | **missing** | 4 — lib.rs:62, fixture.rs:105 | none on purpose (tag 4 unreachable; SDK uses tag 5 op 0) | MISSING in spec |
| Configure (v2) | **missing** | 5 — vamm.rs:1716 (v2 fixture) | `MATCHER_CONFIGURE_TAG` matcher-v2.ts:37 | MISSING (no v2 spec) |

### sizes / constants / flags
| entry | spec | Rust 4bf1410 | SDK | status |
|---|---|---|---|---|
| MATCHER_RETURN_LEN | 64 | lib.rs:29 | instructions.ts:2770 | OK |
| MATCHER_CALL_LEN | 67 | lib.rs:84 | instructions.ts:2949 | OK |
| MATCHER_CONTEXT_LEN | 320 | lib.rs:35 | instructions.ts:2776 | OK |
| CTX_RETURN_OFFSET / CTX_VAMM_OFFSET / CTX_VAMM_LEN | 0/64/256 | lib.rs:27/31/33 | instructions.ts:2768/2772/2774 | OK |
| INIT_CTX_LEN | 78 | vamm.rs:366 | instructions.ts:2957 | OK |
| MATCHER_BATCH_HEADER_LEN / LEG_LEN / MAX_LEGS | 18/26/16 | lib.rs:77-79 | matcher-v2.ts:621/623, `encodeMatcherBatchCall` caps at 16 | OK |
| MatcherCtx_size | 256 | vamm.rs:87-148 (repr(C), computed) | — | OK |
| CTX_BACKING_FEE_CAP_OFFSET | **missing** | 240 — lib.rs:42 | none | MISSING |
| CONFIGURE_BACKING_FEE_CAP_LEN | **missing** | 3 — vamm.rs:572 | none (tag 4 not built) | MISSING |
| MATCHER_CALL_V2_LEN / V3_LEN | **missing** (v2 fixture only) | 83/115 — lib.rs:86/88 | no SDK constant; ext lens 40/72 growth-v19.ts:126/128 | MISSING |
| MATCHER_ABI_VERSION / MATCHER_VERSION | 3 / 4 | lib.rs:97 / vamm.rs:55 | not exported by SDK | OK (unread) |
| MATCHER_MAGIC_hex | 0x504552434d415443 | vamm.rs:54 | instructions.ts:2763 | OK |
| KIND_PASSIVE / VAMM | 0 / 1 | vamm.rs:30/31 | matcher-v2.ts:56 | OK; kind 2 Adaptive (vamm.rs:35) MISSING |
| BACKING_FEE_CAP_BPS_MAX | **missing** | 10000 — lib.rs:113 | matcher-v2.ts:53 | MISSING |
| FLAG_VALID / PARTIAL_OK / REJECTED | 1/2/4 | lib.rs:94-96 | instructions.ts:2787-2791 | OK |
| FLAG_BACKING_FEE_CAP_SHIFT / MASK | **missing** | 8 / 0x3fff00 — lib.rs:110-111 | instructions.ts:2802/2804 | MISSING (SDK value correct, unpinned) |
| REQUESTED_FEE_SHIFT / MASK / MAX | **missing** (v2 fixture) | 22 / 0x3ff<<22 / 1023 — lib.rs:118-120 | matcher-v2.ts:77/79/81 | MISSING (SDK correct) |

### ctx_field_offsets (relative to account byte 64)
All 21 spec offsets from magic 0 through insurance_fee_remainder_e6 168 match vamm.rs:91-135. The SDK reads only
`max_total_bps` @56 (`MATCHER_CTX_MAX_TOTAL_BPS_OFF` v22-trade-fee.ts:29, `readTradeFeeInputsV22`) and magic @0 — OK.
| entry | spec | Rust | status |
|---|---|---|---|
| backing_fee_cap_bps | **missing** | 176 (u16) — vamm.rs:145, fixture.rs:50 | MISSING |
| _reserved | **176** | **178** ([u8;78]) — vamm.rs:148, fixture.rs:51 | STALE |
| v2 block (ctx 178 / acct 242, len 78, marker 1) | **missing** | v2.rs:435-437 | MISSING; SDK `isMatcherCtxV2` matcher-v2.ts:610 correct |

### return_field_offsets
All 8 (abi_version 0 … asset_index 56) match lib.rs:200-207 and `decodeMatcherReturn` instructions.ts:2860 — OK.

### call_field_offsets (tag 0)
tag 0, req_id 1, asset_index 9, lp_account_id 11, oracle_price_e6 19, req_size 27 match lib.rs:287-295 — OK.
`_pad: 43` is semantically **STALE**: bytes 43..67 are the call extension now (v2.rs:45-46 `CALL_EXT_OFFSET`/`LEN`),
not must-be-zero padding (fixture.rs:74 still says "must be zero"). SDK `MATCHER_CALL_EXT_OFFSET` 43, the ext v1 layout
(`encodeMatcherCallExt` matcher-v2.ts:525: ver 0, flags 1, band 2, mark_slot 4, headroom 12, reserved 20) and
ext v2/v3 (growth-v19.ts:3451/3501: pos @24, inv cap @40, liq @56) match v2.rs parse at the offsets shown by
`CallExt::parse/parse_v2/parse_v3` — OK.

### init_field_offsets (tag 2)
All 12 match `InitParams::parse` vamm.rs:387-420 and `encodeMatcherInitPassive` (10, 34, 70) — OK.

### account orders and flags (not in spec; checked anyway)
- tag 0 / 3 / 2 / 4: `[lp_pda signer, ctx writable]` lib.rs:427-447, lib.rs:394-408, vamm.rs:453-469, vamm.rs:622-638.
  The SDK never builds these directly. The wrapper does the CPI; the SDK's job is only the trade-CPI tail account order. OK.
- tag 5: `[authority signer, ctx writable]` vamm.rs:1864-1877; owner-proof seeds vamm.rs:1913-1923 =
  `matcherConfigureOwnerProofAccounts` + `deriveProof` matcher-v2.ts:422/444 — OK. Header lens 2/99, SET_PARAMS_LEN 105 OK.

### self_checks
5 present ones are true at 4bf1410. 2 **missing**: `ctx_backing_fee_cap_offset_eq_ctx_vamm_offset_plus_176` and
`configure_backing_fee_cap_len_eq_3` (fixture.rs:160/162).

## Trading-path drift with a real SDK effect

**T1 — requested_fee_bps rounding (fill quoting / fee to sign).** At 4bf1410 the matcher returns
`floor(|exec-oracle|*1e4/oracle)` (v2.rs:408-426, GH#36). Before that it was `ceil` (2b08537a). SDK
`matcherFeeWorstCaseBpsV22` (src/abi/v22-trade-fee.ts:93-105) still assumes ceil: worst = `max_total_bps + 1`, and the
doc at v22-trade-fee.ts:11-14 says ceil. Effect: `computeTradeFeeBpsToSignV22` signs a ceiling 1 bp too high and
reports `matcherFeeWorstCaseBps` 1 bp too high. The taker is charged the actual request, and the result is clamped at
`max_trading_fee_bps`. So this is conservative, not a loss path. It is also the right bound for any deployed pre-GH#36
matcher. Test: test/v22-qa-fixes.test.ts:374-375 pins `61` for max_total 60, so the test encodes the old rule and
would **not** catch this. Matcher v2 fixture/test hex is pinned to 4a0f696 (test/matcher-v2.test.ts:3,39). The
`CallExt::encode` refactor (4a0f696..4bf1410) keeps v1 bytes identical, and those tests pass.

## Which tests read each entry

- test/parity-fixtures.test.ts:322-345 reads only `constants.MATCHER_MAGIC_hex`, 7 `sizes`, and every `self_checks`.
  It does **not** read tags, flags, other constants, batch sizes, MatcherCtx_size, or any *_field_offsets.
  A wrong value in those spec sections would pass vitest. Only `pnpm parity:check` (cargo) would catch it, and
  only if it points at the v2.2 branch.
- test/abi.test.ts:1589-1620 (tsx script) hard-codes the init offsets that the comment cites from the spec. It does not load the JSON.
- Hard-coded SDK-vs-Rust checks (not via the spec): test/matcher-v2.test.ts, matcher-v2-guards, matcher-v2-proof-memo,
  growth-v19(.branches), encoder-guards, instructions-wire-coverage, p3-final, v22-qa-fixes.

## Runs (this job, base dbe129c)

```
npx vitest run --maxWorkers=4 test/parity-fixtures.test.ts test/encoder-guards.test.ts test/growth-v19-branches.test.ts \
  test/growth-v19.test.ts test/instructions-wire-coverage.test.ts test/matcher-v2-guards.test.ts \
  test/matcher-v2-proof-memo.test.ts test/matcher-v2.test.ts test/p3-final.test.ts test/v22-qa-fixes.test.ts
# 10 files, 417/417 pass
npx tsx test/abi.test.ts      # exit 0, "All tests passed"
```
Rerun the cargo diff against v2.2 (needs cargo, sibling clone at release/v22-matcher):
`git -C ../percolator-match checkout 4bf1410 && pnpm parity:check`

## One-line follow-up specs (trading path)

1. T1: change `matcherFeeWorstCaseBpsV22` to `total` (floor, GH#36) when the matcher ctx is v2.2 4bf1410+, or keep
   `+1` and fix the doc to say it is pre-GH#36 slack. Update v22-qa-fixes.test.ts:375 with a floor-vs-ceil
   differential over 10k (oracle, total) pairs from `price_with_total_bps`.
2. Refresh specs/matcher-parity.json from `sdk_parity_fixtures` @4bf1410 (+backing_fee_cap_bps 176, _reserved 178,
   tag 4, FLAG_BACKING_FEE_CAP_SHIFT/MASK, CTX_BACKING_FEE_CAP_OFFSET 240, CONFIGURE_BACKING_FEE_CAP_LEN 3,
   BACKING_FEE_CAP_BPS_MAX, 2 self_checks). Extend parity-fixtures.test.ts to assert flags (incl. the backing-fee-cap
   shift/mask used when decoding the trade CPI return) and return/call/ctx offsets against the SDK constants.
3. Add specs/matcher-v2-parity.json from `sdk_parity_fixtures_v2` @4bf1410 (call_ext v1/v2/v3 example hex =
   the trade CPI tail, REQUESTED_FEE_* flags, ctx_v2_block, tag 5, errors 8002-8005). Make matcher-v2.test.ts and
   growth-v19.test.ts read it instead of hard-coded 4a0f696 hex.
4. Parity Gate: add a v2.2 job that checks out percolator-match `ref: release/v22-matcher` and triggers on PRs into
   feat/v22-sdk-growth. Nightly is green against main today, and that hides all of the above.
