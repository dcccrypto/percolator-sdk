# NFT decode devnet census: src/abi/nft.ts (sdk feat/v22-sdk-growth 6ab989c)

Verdict: no decode bug found, so no PR. Read-only, with no keys and no writes.

## Rerun
    ~/agent-work/J-20261209-SDK-REPORT-NFTDECODEDEVNETCENSUS-census/run.sh out
(The env vars SDK_DIR and PERCOLATOR_RPC_URL override the defaults. The defaults are this job's worktree and https://api.devnet.solana.com.)
- fetch.mts: runs getProgramAccounts on each NFT program id. It lists pubkeys only (dataSlice 0) and then pages the data through getMultipleAccountsInfo, 100 at a time. It then fetches every key the PositionNft accounts point at (portfolio @10, mint @42, and market group @199 on v3), and each live portfolio's market group (@16).
- analyze.mts: offline. It runs parsePositionNftAccount, deriveNftPda, deriveExtraAccountMetas, deriveMintAuthority, isNftCurrentForPortfolio and parsePortfolioV17.

Final run: fetched 2026-12-10T12:52:22Z, slots 531548596..531548823. An earlier run at 2026-12-09 22:36Z (slots 531335261..531335371) gave the same accounts.

## Census
| program | accounts | PositionNft | decoded ok | throws | sanity failures |
|---|---|---|---|---|---|
| 27LWmR72… (PROGRAM_IDS_DEVNET_V22.nft = SDK default NFT_PROGRAM_ID) | 0 | 0 | 0 | 0 | 0 |
| EMYT15LZ… (PROGRAM_IDS_DEVNET_V1.nft, allowlisted) | 16 | 8 (all 199 B, v2) | 8 | 0 | 0 |

- 8 ExtraAccountMetaList (261 B, TLV disc 692565c5…). The decoder correctly refuses each one with "invalid magic". e.g. 5f6BjA6CezJcULm2zgajnz3vppUGgMNJDiQLPoNQmWdA, 8zvesoLoxZRYt11EoKXpPcWjMSbFU5HR2sNzyPMpE8Un, BKCGJF94Mf6hcaQ7uGXaoDZRnbP3hG9zQLazkLe6pYRd
- 8 PositionNft decode ok, all with isLegacyV2=true. e.g. 3XprVPHutJGeHKNXpM1LQAaCE2RXcEpcETFbYZNzezc1, A1FUdhEBm1ZeKFo9SBrrH5bK5TUuGDmYoLtgbcepM935, AHLZocSJ1sn99MM1qLKkaN3bNNa1jmAkDGRrU9ZUxCPd
- Throws by reason: none.
- Sanity checks, each 0 failures out of 8:
  - zero keys (portfolio, mint, owner, lastHolder)
  - impossible size
  - legacy flag vs length
  - side > 1
  - basis sign vs side
  - mintedAt not plausible (all fall between 2026-10-02 and 2026-10-16)
  - deriveNftPda(portfolio, marketIdAtMint) differs from the address
  - stored bump differs from the derived bump
  - mint not owned by Token-2022, or decimals not 0
  - mint authority differs from the mint_authority PDA
  - extra-metas PDA missing
  - portfolio not owned by the paired wrapper ETDLAd…
  - the portfolio's market group missing, or owned by a different wrapper
  - legacy v2 reported current
  - live leg assetIndex differs from the NFT's assetIndex
- Cross-checks against wrapper accounts:
  - all 8 portfolios are live (9,563 B) and parsePortfolioV17 reads them
  - their 6 market groups are live and owned by ETDLAd…
  - all 8 mints are live with supply 1
  - 2 of 8 still have an active leg with the same marketId and assetIndex (CeZkFMvG7ztKg37RPDTJHsRpSG6strxrifWevitmAtvv, d32xYZZ31j4eZnyLnckkWvsmRKFYA7us4Pe7kp1PECv)
  - 6 of 8 have no active leg with marketIdAtMint, because the position was closed under the NFT (3XprVP…, A1FUdh…, AHLZoc…)

## Coverage gap
The SDK's default NFT program, 27LWmR72…, owns 0 accounts on devnet, so no v3 (239 B) PositionNft exists to check. The v3-only fields (portfolioMarketGroup, portfolioIdAtMint) and the v3 path of isNftCurrentForPortfolio have no live data. The live v2.2 traffic runs on wrapper 5NGg. Its ELF holds the NFT id as an inline immediate, and no 6kpg or 5NGg market account contains the bytes of 27LWmR72 or EMYT15LZ. This census does not establish which NFT program 5NGg is paired with.

## Bench: `npx vitest bench --run --maxWorkers=4 bench/nft-parse.bench.ts` (load ~9.8)
| bench (x1000 per op) | run 1 hz | run 2 hz | run 1 mean ms | run 2 mean ms |
|---|---|---|---|---|
| parsePositionNftAccount | 375.33 | 332.22 | 2.66 | 3.01 |
| deriveNftPda | 171.55 | 163.62 | 5.83 | 6.11 |
| deriveExtraAccountMetas | 188.04 | 233.63 | 5.32 | 4.28 |
| deriveMintAuthority | 342.26 | 329.12 | 2.92 | 3.04 |
That is about 2.7–3.0 µs per account parse. The PDA benches hit the memo cache after the first iteration.
