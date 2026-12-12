# bench-discovery: synthetic vs real devnet slabs, profile and devnet wall split (2026-12-12)

WIP. Measured on feat/v22-sdk-growth 17875fb. No src change.

## 1. Bench as-is, 3 runs (`pnpm exec tsx scripts/bench-discovery.ts`)

| run | load (1m) | median CPU ms / 1,000 | min | max |
|---|---|---|---|---|
| 1 | 17.4 | 19.52 | 12.80 | 43.16 |
| 2 | 23.8 | 16.89 | 10.87 | 33.21 |
| 3 | 24.2 | 15.27 | 11.03 | 32.00 |
