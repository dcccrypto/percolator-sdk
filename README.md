# Percolator TypeScript clients

Client code for [Percolator](https://devnet.percolator.trade), an exchange for perpetual futures on Solana, written in [Lean](https://lean-lang.org) around [Toly's Percolator engine](https://github.com/aeyakovenko/percolator-lean).

**Not audited. It runs on devnet with test money only.**

## Which package do I want?

| Package | Folder | For |
|---|---|---|
| **`@percolator/lean`** | [`lean/`](lean) on this branch, `rw/core-rewrite` | **What devnet runs today.** Not on npm yet. [How to use it](lean/README.md) |
| `@percolatorct/sdk` | [`src/`](src) | The earlier programs, not the ones devnet.percolator.trade uses. Published on npm from `main` |

Program ids: [devnet.percolator.trade/developers](https://devnet.percolator.trade/developers).

## Try it

Needs Node 20.19 or newer, pnpm and git. No keys.

```bash
git clone -b rw/core-rewrite https://github.com/dcccrypto/percolator-sdk
cd percolator-sdk/lean
pnpm install --frozen-lockfile && pnpm lint && pnpm build && pnpm test
```

These are the offline tests. The tests against the real program files need builds of those files; see [`lean/README.md`](lean/README.md#tests).

## The other repositories

| Repository | What it is | Branch devnet runs |
|---|---|---|
| [percolator-lean](https://github.com/dcccrypto/percolator-lean/tree/rw/launch) | Programs and proofs | `rw/launch` |
| [percolator-launch](https://github.com/dcccrypto/percolator-launch/tree/longtail/ux-1226) | The website | `longtail/ux-1226` |
| **percolator-sdk** (here) | TypeScript client (`lean/`) | `rw/core-rewrite` |
| [percolator-oracle-keeper](https://github.com/dcccrypto/percolator-oracle-keeper/tree/rw/longtail-keeper) | Keeper, and [price robots](https://github.com/dcccrypto/percolator-oracle-keeper/tree/rw/feed-room-devnet) | `rw/longtail-keeper`, `rw/feed-room-devnet` |
| [percolator-indexer](https://github.com/dcccrypto/percolator-indexer/tree/idx/pool-closes) | Trade history and public data | `idx/pool-closes` |
| [percolator-infra](https://github.com/dcccrypto/percolator-infra) | Hosting | `main` |

Devnet's servers run pinned commits of these branches (named in percolator-infra's [`images.yml`](https://github.com/dcccrypto/percolator-infra/blob/main/.github/workflows/images.yml)), so a branch can be ahead of what runs.

## Found a bug?

Thank you, please tell us. [Open an issue](https://github.com/dcccrypto/percolator-sdk/issues) with what you did, what you expected and what you saw; a transaction signature helps a lot.

If it could lose someone money, or let someone do what they should not, please **report it privately** instead: [report a vulnerability](https://github.com/dcccrypto/percolator-launch/security/advisories/new). That one form covers the website, the programs and the servers.

## Licence

[Apache-2.0](LICENSE).
