// Refuses an accidental `npm publish` of @percolator/lean (PR 946 review note). A real publish needs the release
// operator to export PERCOLATOR_LEAN_RELEASE=<exact version from package.json> after Khubair's approval
// (release-checklist.md). `npm publish --dry-run` and `npm pack` are not blocked.
import { readFileSync } from "node:fs";
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (process.env.npm_config_dry_run === "true") process.exit(0);
if (process.env.PERCOLATOR_LEAN_RELEASE === pkg.version) process.exit(0);
console.error(`prepublish-guard: refusing to publish ${pkg.name}@${pkg.version}. Set PERCOLATOR_LEAN_RELEASE=${pkg.version} only for an approved release (see release-checklist.md).`);
process.exit(1);
