# @percolator/lean release checklist (human steps)

Never publish from a laptop and never with a long-lived token. Nothing below is done by the dry run.

## Before (decisions and access)
- [ ] Scope owner: the `@percolator` npm scope/org exists and is owned by an account Khubair controls (as of 2026-12-21 `npm view @percolator/lean` is 404 and the scope could not be confirmed either way without logging in). Org name squatted or owned by someone else = rename the package before anything else.
- [ ] Every maintainer has npm 2FA (auth-and-writes) on.
- [ ] Trusted publishing: on npmjs.com, package settings, add a trusted publisher: GitHub `dcccrypto/percolator-sdk`, workflow file name of the release workflow (there is none for `lean/` yet: write it first). (A package must exist once before a trusted publisher can be added: either publish the first version once by hand from a 2FA account, or use a granular token limited to that package for the first publish and delete it afterwards.) The release job needs `permissions: id-token: write`; `publishConfig.provenance` is already true.
- [ ] Final program set and ELF hashes decided; the tests on the real programs (`pnpm test:e2e`, README "Tests") ran on exactly those files; `src/companions/PINS.json` names the companion commits (`pnpm vendor:check`), and the CHANGELOG entry the Core revision.
- [ ] License decision confirmed (Apache-2.0; LICENSE and NOTICE are in the package).

## Release
- [ ] Branch from main. `cd lean && pnpm install --frozen-lockfile && pnpm vendor:check && pnpm lint && pnpm build && pnpm test`.
- [ ] `pnpm release:dryrun` is green (all checks PASS; it publishes nothing).
- [ ] Bump `lean/package.json` version (`0.2.0-beta.N`); re-run `pnpm sync:companions` if the add-on clients moved. PR, CI green, merge.
- [ ] Tag the merge commit `lean-v<version>` (annotated, signed if possible) and push the tag.
- [ ] Export `PERCOLATOR_LEAN_RELEASE=<version>` (only for an approved release; `scripts/prepublish-guard.mjs` refuses any other `npm publish`; dry runs are not blocked). Per the ops rule, releases go through the /deploy flow (unused semver check, dist + full vitest, git tag, lockstep repin of consumers, entry in ledger/releases.md).
- [ ] Publish from CI (trusted publishing, provenance) with the beta tag: `npm publish --tag beta --provenance --access public` inside `lean/`. The `publishConfig.tag` is `beta`, but still pass `--tag beta`. Never `latest`.
- [ ] Do not move the `latest` dist-tag for a beta. (The first publish of a package may make npm point `latest` at it if no other version exists; if so, after publishing run `npm dist-tag rm @percolator/lean latest` or decide it explicitly.)

## After
- [ ] `npm view @percolator/lean dist-tags versions --json` shows the version under `beta`.
- [ ] In an empty directory: `npm install @percolator/lean@beta @solana/web3.js`, then `node --input-type=module -e "import('@percolator/lean').then(m=>console.log(Object.keys(m).length))"` and `node -e "require('@percolator/lean')"`.
- [ ] `npm audit signatures` shows the provenance attestation; the package page shows the GitHub provenance badge.
- [ ] GitHub release notes: Core rev, companion commit, ELF hash table, status (beta, not audited).

## Rollback
- Never `npm unpublish` (it breaks consumers and the version number cannot be reused).
- Bad release: `npm deprecate @percolator/lean@<version> "<reason, use <fixed version>>"`, publish a fixed `beta.N+1`, and if `beta` points at the bad one move it: `npm dist-tag add @percolator/lean@<good> beta`.
- Leaked token: revoke it on npmjs.com, rotate, check the publish history.
