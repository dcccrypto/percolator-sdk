# Five operator probes on feat/v22-sdk-growth (sdk 6ab989c4): static + devnet check

Verdict: **delete all five.** Nothing to port. They were v12 account-count discovery probes
against the old v1 program `ESa89R5…` and the hard-coded slab `FkNmx…`. Every question they asked
(how many accounts do ResolveMarket, CloseSlab and CloseAccount take) is answered by the v2.2
`ACCOUNTS_*` specs. The working v2.2 close flow is `scripts/close-market-v3.ts` from #749
(still open). Nothing in the repo references them (grep is empty), and they are not in
`tsconfig.ops-scripts.json`, so `test/ops-scripts-compile.test.ts` never sees them.

## Method (no keys, nothing sent)
- tsc: one temporary tsconfig per script that extends `tsconfig.ops-scripts.json` and includes only
  that script. Baseline: `tsc -p tsconfig.ops-scripts.json` exits 0.
- Devnet run, as-is: `PERCOLATOR_RPC_URL=https://api.devnet.solana.com`, and `PERCOLATOR_ADMIN_KEYPAIR`
  set to a fresh **unfunded** throwaway keypair. The scripts only call `simulateTransaction`
  (no sendTransaction in any of the five).
- v2.2 harness `v22-harness.ts`: points the probes' SDK calls and wire bytes at the live 6kpg
  SOL market `BYFuWy…`, using `sigVerify:false` and an unsigned fee payer. Positive controls
  (well-formed v2.2 encodings) show that the simulation path reaches the handler.
  Output: `v22-harness.txt`, `raw.txt`.

## Chain facts (devnet)
- `ESa89R5Es3rJ5mnwGybVRG1GrNt9etP11Z5V2QWD4edv` (the SDK *mainnet* v1 id, src/config/program-id-strings.ts:41) — **missing on devnet**.
- `FkNmxZJUmr2bF7kwsBDtKoHeajrNdSEQokgGmmzn69vC` (slab) — **missing on devnet**.
- `EPjFWdd5…` (the mainnet USDC mint) — not a mint on devnet.
- The legacy parsers on a real v2.2 market: `parseConfig` and `parseEngine` throw `invalid slab magic` (src/solana/slab.ts:2955, :3345).

## Per script

| script | tsc errors | devnet run as-is | verdict |
|---|---|---|---|
| probe-resolve-live.ts (121) | **0** | exit 0*, `TypeError: Cannot read properties of null (reading 'data')` at :39 | delete |
| probe-resolve2.ts (91) | **1** (22:23 TS2554 `encodeResolveMarket()` needs args) | exit 0*, same TypeError at :40 | delete |
| probe-closeslab.ts (77) | **2** (46:18, 54:18 TS2554 `encodeCloseSlab()`/`encodeWithdrawInsurance()`) | exit 0*, same TypeError at :38 | delete |
| probe-closeslab2.ts (73) | **1** (24:23 TS2554 `encodeCloseSlab()`) | exit 0*, same TypeError at :46 | delete |
| probe-close-account.ts (194) | **7** (53:40 TS2345 `{userIdx}` not CloseAccountArgs; 69/87/105/123/140/156 TS2740 Uint8Array as Buffer) | exit 0*, same TypeError at :45 | delete |

\* `main().catch(console.error)` swallows the error, so a failed run still exits 0.

## Wire tags and layouts vs v2.2 (src/abi)

| probe use | v2.2 SDK | status |
|---|---|---|
| ResolveMarket sent as the bare byte `[19]` (resolve-live :56…:116) | tag 19 instructions.ts:66; 17 B `encodeResolveMarket({assetGenerationFrontier, authorityEpoch})` :2030-2038; 2 accts ACCOUNTS_RESOLVE_MARKET accounts.ts:569 | tag exists, **payload wrong**: the 1-byte form gets `InvalidInstructionData` on 6kpg (17 B control → Custom 65) |
| `encodeResolveMarket()` with no args (resolve2 :22) | same | throws `reading 'assetGenerationFrontier'` |
| 4–7 account resolve permutations with vault/ATA/keeperFund | 2 accounts only | permutations are moot |
| `deriveKeeperFund` (resolve2, closeslab, closeslab2, scripts/pda.mjs) | no keeper_fund in the v2.2 close path | dead |
| `encodeCloseSlab()` (closeslab :46, closeslab2 :24) | tag 13 :65; 9 B `encodeCloseSlab(authorityEpoch)` :1929 | throws `encU64`; the 1-byte form gets InvalidInstructionData (9 B control → Custom 7) |
| `buildAccountMetas(ACCOUNTS_CLOSE_SLAB, {admin, slab})` (closeslab :47) | 6 accts dest/slab/vault/vaultAuthority/destAta/tokenProgram accounts.ts:506 (8-acct secondary :495) | throws `missing key for account "dest"` |
| `encodeWithdrawInsurance()` (closeslab :54) | tag 41 :86; 17 B `{amount}` :2063; 6 accts accounts.ts:590 | throws `reading 'amount'` |
| `encodeCloseAccount({userIdx:0})` + 8 accounts with clock/oracle (close-account :53…) | tag 8 ClosePortfolio :56/:58; 25 B `{portfolioId, expectedSequence, positionEpoch}` :1441; **3** accts owner/market/portfolio accounts.ts:284 | throws `encU64`; the 8-acct v12 layout is gone (25 B control → Custom 7) |
| bare `[21]` "AdminForceClose", `[22]`, `[23]` (close-account :164-190) | :251/:253/:255 are v12-only RenounceAdmin / SetInsuranceWithdrawPolicy / WithdrawInsuranceLimited, "Removed in v17"; AdminForceClose was tag 17 (:245, removed) | no v2.2 meaning in the SDK; InvalidInstructionData on 6kpg |
| `parseConfig` / `parseEngine` (all five) | v12 PERCOLAT parsers | throw on v2.2 markets (slab.ts:2955/:3345) |

## Why delete, not port
A port would just rebuild close-market-v3 (#749): ResolveMarket 17 B, ClosePortfolio 25 B,
WithdrawInsurance 17 B, CloseSlab 9 B with live CAS reads, simulate-only by default. #749 already
simulated `[ResolveMarket, CloseSlab]` OK on devnet. These probes have no other purpose.

## For the follow-up job
- One PR deletes the five files. Do it after #748/#749 or alongside them (no file overlap).
  Keep `scripts/pda.mjs`: `scripts/inspect-slab.ts` and `scripts/close-market-v3.ts` still import it.
- Re-run: `npx tsx reports/ops-probes-v22-1209/v22-harness.ts https://api.devnet.solana.com`
