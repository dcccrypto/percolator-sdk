# Where the client's rules come from

This branch vendors nothing of `aeyakovenko/percolator-cli`: his TypeScript client speaks the older Core. The map of that client is in the
history of this file and in the SDK on the main branch.

| here | written from |
|---|---|
| `src/core2/` | the rewritten Core's Lean source, Toly `percolator-lean` 78333d06 + our `rw/devnet-pin2` (a gain that is not paid yet counts 0 towards an opening's margin) |
| `src/companions/{launcher,feedrelay,pushfeed,risk,risk-exit,risk-exit-fallback}.ts` | copied byte for byte from `percolator-lean`, `companions/client`; commit and sha256 of each in `src/companions/PINS.json` |
| `src/companions/public/*` (which names of each are offered), the other files of `src/companions/`, `src/client.ts`, `src/pool.ts` | written here |

Checked by: `pnpm vendor:check` (the copies), `pnpm test:e2e` (every Core call, the money math and the programs against real builds).
