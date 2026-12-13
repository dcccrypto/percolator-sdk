# Growth-curve parity pin drift: 21b8ccfd -> rc23 head 6dc0c019 (2026-12-13)

Static check only: git diffs and the committed-fixture vitest. No cargo was run.

- SDK base: `feat/v22-sdk-growth` 34ee809. The parity generator is `scripts/growth-curve-parity` and the fixture `test/fixtures/growth-curve-parity.json` has `wrapper_commit` 21b8ccfd.
- Prog head: `origin/feat/v22-rc23-2026-10-22` = 6dc0c019 (2026-12-13 14:50 UTC), fetched today.
- 21b8ccfd is **not** an ancestor of rc23. Its 5 contlev commits were cherry-picked as 590944a1..cbf5dcf9 (merge-base caf062bd). The diff below is the direct 21b8ccfd -> 6dc0c019 tree diff.

## Method

1. Closure: start from every `g::` item `main.rs` calls (22 roots), then follow every name used in a top-level `growth_v19.rs` body. The result is 67 items (plus a test-only `up` helper the name scan also picked up) and 7 `crate::vault_lp_v18` externals (`closure.mjs`).
2. For each item in the closure, take its whole body at both revs (bracket-aware) and compare with comments stripped (`fndiff.mjs` -> `closure-diff3.tsv`).
3. Cross-check against raw `git diff -U0` hunks: of the 20 hunks in `growth_v19.rs`, only 3 touch a closure item, and they are the same 3 found in step 2.

## Changed / unchanged (rc23 line numbers in `src/growth_v19.rs` at 6dc0c019)

| Item | Status | 21b8ccfd | 6dc0c019 | Change | Reached by the generator's inputs? |
|---|---|---|---|---|---|
| `log2_frac_q16` | CHANGED | 1885-1904 | 1922-1951 | 1625d050 (#597): input clamped to [2^31, 2^32) before squaring, so the function is defined for every input; the rest of the body is unchanged | Only through `log2_q16` (:1899, unchanged), which always normalises m into [2^31, 2^32), so the output is bit-identical (kani `gh596_log2_q16_is_unchanged`) |
| `n_cap_g8_q_dials` | CHANGED | 2236-2253 | 2288-2308 | c9828787 (j45): off-band (`!clamp`) now returns `min(n_cap_q(stored λ), depth_cap_q_kappa(κ, cap_depth))` instead of plain `n_cap_q` | No: `main.rs` passes `clamp = true` only. The clamp branch is unchanged |
| `growth_matcher_caps_g8_dials` | CHANGED | 2364-2409 | 2463-2511 | c9828787 (j45): the growth-1 early return now applies only when off-band **and** `cap_depth = None`. Off-band with a depth runs the clamp path with λ_depth := stored λ | No: `main.rs` passes `(hlock=false, clamp=true)`. With clamp the new line `lambda_depth_bps = if clamp {..}` is the identity |
| `const _` asserts | CHANGED | - | 2350-2355 (+) | #594 κ-cap compile-time asserts | No runtime effect |
| `KAPPA_TABLE_BPS` | SAME | 2160 | 2212 | `[5000, 10000, 10000, 20000]` | - |
| `LAMBDA_DEPTH_TABLE_BPS` | SAME | 2162 | 2214 | `[10000, 10000, 20000, 30000]` | - |
| `KAPPA_LAG_TOP_MUL` / `CURVE_ANCHOR0_DIV` / `LOG2_FRAC_BITS` / `CURVE_POS_FAIL` | SAME | 2019 / 1861 / 1854 / 1924 | 2066 / 1890 / 1883 / 1971 | | - |
| `log2_q16` | SAME | 1870-1878 | 1899-1907 | | - |
| `curve_anchors` / `curve_pos` / `curve_interp` / `curve_value` / `curve_u64` | SAME | 1907 / 1931-1964 / 1997 / 1971 / 2007 | 1954 / 1978-2011 / 2044 / 2018 / 2054 | | - |
| `curve_pos_lag` / `curve_lag_u64` | SAME | 2028 / 2054 | 2075 / 2101 | | - |
| `smooth_dials_and_venue_l` / `smooth_dials` | SAME | 2205 / 2227 | 2257 / 2279 | | - |
| `combined_tier` / `depth_tier_for` / `tier_leverage` / `l_table_x100` | SAME | 1717 / 1599 / 1729-1751 / 1754 | 1746 / 1628 / 1758-1780 / 1783 | | - |
| `stress_cap_x100` / `target_ceiling_x100` / `graduation_on` / `graduation_allowed` | SAME | 187-196 / 2432-2459 / 911 / 881 | 187-196 / 2534-2561 / 911 / 881 | | - |
| `venue_depth_capped` / `attested_max_tier_eff` / depth helpers (`cap_depth_e6`, `sticky_depth_e6`, `fresh_depth_e6`, `effective_depth_e6`, `book_depth_e6`, `book_depth_from_pins`, `book_capacity_e6`, `depth_source_of`, `depth_ever`) | SAME | see tsv | see tsv | | - |
| `n_cap_q` / `depth_cap_q_kappa` / `lambda_depth_bps` / `liquidity_notional_e6` / `growth_matcher_caps` | SAME | 252 / 2256 / 2264 / 272 / 648 | 252 / 2311 / 2319 / 272 / 648 | | - |
| `vault_lp_v18::mul_div_floor`, `PIN_*`, `ENGINE_MAX_POSITION_ABS_Q` | SAME | vault_lp_v18.rs:20, 612-624 | :20, 637-649 | | - |
| `CurvePos` / `SmoothDials` structs | SAME | | 1964 / 2247 | | - |

The full per-item table, 67 rows, is in `closure-diff3.tsv`.

## SDK side since the pin (`git log 3a435f0..34ee809 -- src/abi/growth-v19.ts`)

| SDK commit | Effect on the parity-covered functions |
|---|---|
| 51e9980 F-3 DEX pin bit | Decode and depth-source flags only |
| ee0699c (#433) rc23 open limits | Adds `kappaEffBps` / `rc23CapDials` (growth-v19.ts:2646, :2689), used by `growthCeilingView` (:2805). Ports prog #594 κ cap and #599 λ fallback **at the ctx-view level**, not inside the parity functions |
| 59cccd4 (#719) perf | Rewrites `log2Q16` / `curvePos` / `curvePosLag` to use Number; "output identical", confirmed below by the fixture test |
| 362ebc4, cee81bd, b815397, 515dd5d, 186494d, 162f687 | Flags, decode, fee preview, equity and validateTierConfig changes. None of them touch the parity functions |
| — | **Not ported:** j45 c9828787. `nCapG8Q` (growth-v19.ts:1539) and `growthMatcherCapsG8` (:1589) still return growth-1 off-band. Known gap since 12-11 (4,707/20k over-quote rows); no SDK PR exists |

`npx vitest run test/growth-curve-parity.test.ts --maxWorkers=4` on 34ee809: **18/18 pass** against the 21b8ccfd fixture.

## Verdict

**The parity claim still holds at rc23 head 6dc0c019 for what the generator exercises.** Every Rust function, table and constant reachable from `scripts/growth-curve-parity` is either byte-identical in code (64 of 67 items) or changed only on inputs the generator never produces:
- the `!clamp` branch of `n_cap_g8_q_dials` and `growth_matcher_caps_g8_dials`;
- `log2_frac_q16` outside its domain.

A cargo run at 6dc0c019 should therefore reproduce the 21b8ccfd fixture byte for byte. That run is not done here; this is a static argument.

Caveats (outside the generator's scope, so not parity failures, but they limit the claim):
1. **j45 off-band gap (real, open).** The generator hard-codes `clamp = true`, so the fixture cannot see c9828787. The SDK still over-quotes N_cap and the matcher caps on off-band markets that have a cap depth. Fix: port j45 into `nCapG8Q` / `growthMatcherCapsG8` / the `growthCeilingView` capDepth, and add `clamp = false` rows (with and without cap_depth) to `main.rs`.
2. **Composition is not covered.** On rc23 the program rewrites the dials after `smooth_dials_and_venue_l`:
   - κ := `kappa_eff_bps(κ, None)`, i.e. ≤ 253 bps (v16_program.rs:49074);
   - λ_depth := `lambda_fallback_bps` (lev_guard_v22.rs:842);
   - L := `l_signal_with_vol`.
   The SDK mirrors these in `rc23CapDials` (#433), but the parity fixture computes N_cap from the uncapped κ. It proves the building blocks, not the on-chain N_cap.
3. The pin comments in `growth-curve-diff.ts:2` and `Cargo.toml` should say "valid through rc23 6dc0c019 (clamp path)" once a cargo regen confirms it.
