# Changelog

All notable changes to `@percolator/lean`. Each entry names the Core revision and the companion commit the client is written for.

## 0.1.0-beta.0 (unreleased)

- Liquidator, two corrections over the byte-pinned vendor (`src/liquidator-fixes.ts`, replacing the vendored `isDeadLeg`, `planDeadLegs`, `planTick` on the root and `/node` entries; the vendored ones stay on `upstream` / `upstreamFull`): (1) a leg whose close cap is 0 on a side that still has open interest (the dust a partial ADL leaves, Core a653dcf / #192) is a dead leg and gets an op 13 clear plan (percolator-cli#153); new `simClearDeadLeg` / `simClearDeadLegBundle` carry the #192 rule the pinned `simWindDownCloseLeg` lacks. (2) `planTick(evals, markets, policy, canRefresh?)`: a leg the caller cannot refresh now (backing off) uses no slot of `maxRefreshesPerTick` (percolator-cli#155). Without `canRefresh` the plan is the vendored plan.
- `classifyRiskCfgs` / `surveyRiskCfgs`: on a market with no launcher record, only a cfg listed by the deployment (`trusted`, the manifest's `risk.cfgs`) is selectable; status `untrusted` when none is. Before, a single cfg was selected as "unverified", which a stranger can create on an RC build without the InitRisk creator gate (audit B-1).
- First publishable beta of the Lean client (Toly's `percolator-cli` `src/lean` vendored byte-identical, plus the companion client layer).
- Core: percolator-lean a653dcf + lean-svm 24dcb46. Companions: percolator-lean 6d01bec8 (see `vendor/companions/UPSTREAM.json` for the file hashes).
- Behaviour change (audit A-2): `LeanClient.vaultDeposit`, `poolDeposit` and `poolWithdraw` no longer default to no slippage floor. With `minSharesOut` / `minShares` / `minPayout` omitted they derive one from the vault / pool state (less `maxSlippageBps`, default 100) and throw when the state cannot price the call (shares but no value, a delay pool without a pending request). Pass `0n` for the old no-floor behaviour. New exports: `defaultMinSharesOut`, `defaultPoolMinShares`, `defaultPoolMinPayout`, `DEFAULT_MAX_SLIPPAGE_BPS`.
- Status: beta, devnet-proven only. Not audited for mainnet. No mainnet program ids are shipped.
