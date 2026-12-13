# Earn vault exit haircut on devnet (par vs E3), 2026-12-13

SDK `feat/v22-sdk-growth` 17875fb. Script: `scripts/p2b-earn-nav-gap-devnet.ts` (read-only: getProgramAccounts + one
getMultipleAccountsInfoAndContext per registry for [market, registry, own ledger, sibling ledger] at one slot).
Command: `node --import tsx scripts/p2b-earn-nav-gap-devnet.ts --cluster devnet --out <dir>`.
Programs: 6kpg (SDK `PROGRAM_IDS_DEVNET_V22`, prog aca02ba6) and 5NGg (live, prog 30081c90). Both contain the same
non-bound pricing (`lp_vault_domain_nav_atoms`: entry = par, exit = E3) and the same ledger gates.

| run | started (UTC) | slots | registries | throws | raw != SDK | SDK != program port |
|---|---|---|---|---|---|---|
| A | 02:22:21 | 532471157..532472567 | 77 (55 6kpg + 22 5NGg) | 0 | 0 | 0 |
| B | 02:38:24 | 532475163..532476413 | 77 | 0 | 0 | 0 |

The full per-market tables are `nav-gap-*.md`; the raw per-pot numbers are in `nav-gap-*.json`.

## Result

- **Non-bound vaults (the only ones the program prices on par vs E3): 14, all on 6kpg. The gap is 0 atoms / 0 bps on 14/14 in both runs, so max = median = 0 bps,
  and the 1% haircut is 0.** All 14 are untouched pots: held backing = ledger principal (1.0e9..2.7e9 atoms per pot), zero winner claims, zero earnings.
  The 6kpg wrapper has had no traffic since 2026-11-13. A 0 gap here means nobody has traded against these vaults, not that E3 has been tested.
- **Bound vaults: 63 (41 on 6kpg, all 22 on 5NGg).** The program prices both entry and exit on the P3 path (`lp_vault_combined_nav_parts_p3`,
  `min(principal, held)` per pot), so on chain these vaults have no par-vs-E3 gap. The script still applies the non-bound E3 reading to them to show
  what the claims would cost if the vault were non-bound. That E3 gap is non-zero on 18/63 in run B: max 9186 bps (6kpg 5DWaFGSE, where own-pot claims of
  1.33e9 atoms exceed the 1.33e9 held), then 2122 (4o9q6hYs), 266, 181 and 106 bps (5NGg 2xM857, the live SOL market). The median is 0.
  The P3 NAV equals par on 62/63. The exception is 25xGmJg5, where (run B) own held 1,684,239,002 < principal 1,684,367,576, giving a 128,574-atom P3 haircut.
- **Between runs** only 5NGg 2xM857 moved: exit E3 went from 249,987,078 to 249,464,175, and its informational gap from 84.8 to 105.6 bps, as winner claims grew.
  The other 76 rows are identical.

## Cross-checks

- **Raw vs SDK, 0 mismatches.** Every pricing input was re-read from raw bytes using the module's exported offsets (`BACKING_DOMAIN_LEDGER_FIELD_OFF_P2B` at +16,
  `BACKING_BUCKET_FIELD_OFF_P2B` / `SOURCE_CREDIT_FIELD_OFF_P2B` at the resolved engine slot) and compared with `decodeBackingDomainLedgerP2b` and
  `readPotEngineRecordsP2b` on 154 pots. Layout resolution: 6kpg is variant B (4059 B); 5NGg is 10 × variant B and 12 × variant D (4107 B).
- **An independent offset check, 154/154.** The ledger `market_id` (generation, body +216) equals the bucket `market_id` (bucket +0) read through the resolved engine
  slot. Both ledger accounts exist for every registry, so no pot was priced as absent.
- **Program port, 0 differences.** A port of `read_or_new_backing_domain_ledger` + `sync_backing_domain_ledger` (30081c90 v16_program.rs:22772 / :22277)
  covers the market/domain identity, the W-GEN-L generation re-seed and the GH#453 authority check. It gave the same entry and exit NAV as
  `nonboundVaultPricingFromAccountsP2b` on 77/77.

## Throws and odd values

- **Throws: none.** `earnings < withdrawn` (Custom 25) cannot occur on devnet today: net LP earnings are 0 on all 154 pots, because no utilization fee has accrued.
- **`principal > deposited - principal_withdrawn`** on 63 of 154 pots, always principal above, never below (e.g. 6kpg 68Jqwvd7: 1,508,968,717 vs 1,220,936,354). This is expected. Principal also moves
  without a deposit: tag 91 rebalance (`to.total_principal += amount`, v16_program.rs:33741), tag 77 cross-pot netting (:33368) and the tag 78 terminal stray
  absorb (:35412). None of these touch `total_deposited_atoms`.
- **The informational 9186 bps on 5DWaFGSE** is not a decode error. Own-pot `positive_claim_bound_num` = 1.332e21 (1.33e9 atoms) against 1.3296e9 held, so the
  physical net floors at 0. The vault is bound, and the program prices it on P3 (= par).

## SDK findings (no PR: none is a proven decode or math bug on live accounts)

1. **Stale exported constant.** `SOURCE_CREDIT_REL_P2B = { long: 595, short: 779 }` (`src/abi/p2b-earn.ts:624`) and the "bucket at 963 / 1060" doc
   (`:623`, `:633`) are v2.1 (VERSION 18) offsets. On v2.2 the offsets are 707/891 and 1075/1172 (variant B) and 739/923 and 1107/1204 (variant D).
   No SDK reader uses the constant: `readPotEngineRecordsP2b` takes the offsets from `resolveMarketGeometry`, which is why the census reads correctly. A
   consumer that adds the constant to `engineOff` on a v2.2 market would read the wrong bytes. Suggested fix: mark it v2.1-only or replace it with a layout
   lookup. It is not filed, because nothing decodes wrong today.
2. **Latent divergence.** `nonboundPotFromRecordsP2b` (`src/solana/p2b-earn.ts`) says it reads "exactly as `lp_vault_domain_nav_atoms` sees them", but it skips
   `read_or_new_backing_domain_ledger`'s gates. These are a stale-generation ledger (W-GEN-L: the program re-seeds it to zero, while the SDK prices the old
   counters), a funded ledger under another authority (the program fails Unauthorized, while the SDK prices it) and a spent ledger under another authority
   (the program adopts it fresh). Devnet has 0/154 such pots, so this is not proven on chain. It becomes reachable after a tag-40 asset-slot reuse. The port in
   the script (`programPot`) is a ready reference for a fix.
3. **Pricing reminder, not a bug.** Tag 75 entry also adds `lp_vault_harvestable_fee_atoms`. The census reports `entryNavAtoms` alone, as the module documents.
