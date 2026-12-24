# Where the client's rules come from

This branch vendors nothing of `aeyakovenko/percolator-cli`: his TypeScript client speaks the older Core. The map of that client is in the
history of this file and in the SDK on the main branch.

| here | written from |
|---|---|
| `src/core2/` | the rewritten Core's Lean source, Toly `percolator-lean` 78333d06 + our `rw/devnet-pin2` (a gain that is not paid yet counts 0 towards an opening's margin) |
| `src/companions/{launcher,feedrelay,betagate,risk,risk-exit,risk-exit-fallback,risk-keeper,ltv,custody,btranche}.ts` | copied byte for byte from `percolator-lean`, `companions/client`; commit and sha256 of each in `src/companions/PINS.json` |
| `src/companions/custody-public.ts` (which part of `custody.ts` is exported), `src/companions/custody-nft.ts`, `src/companions/index.ts`, `src/client.ts` | written here |

Checked by: `pnpm vendor:check` (the copies), `pnpm test:e2e` (every Core call, the money math and the programs against real builds).
