# Changelog

All notable changes to `@percolator/lean`. Each entry names the Core revision and the companion commit the client is written for.

## 0.1.0-beta.0 (unreleased)

- `classifyRiskCfgs` / `surveyRiskCfgs`: on a market with no launcher record, only a cfg listed by the deployment (`trusted`, the manifest's `risk.cfgs`) is selectable; status `untrusted` when none is. Before, a single cfg was selected as "unverified", which a stranger can create on an RC build without the InitRisk creator gate (audit B-1).
- First publishable beta of the Lean client (Toly's `percolator-cli` `src/lean` vendored byte-identical, plus the companion client layer).
- Core: percolator-lean a653dcf + lean-svm 24dcb46. Companions: percolator-lean 6d01bec8 (see `vendor/companions/UPSTREAM.json` for the file hashes).
- Status: beta, devnet-proven only. Not audited for mainnet. No mainnet program ids are shipped.
