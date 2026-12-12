# discoverMarkets: synthetic vs real devnet slabs, profile, devnet wall split (2026-12-12)

Measured on feat/v22-sdk-growth 17875fb. No src change. Mac mini load average 17-30 throughout.
The scratch harness and data are in `~/agent-worker/reports/SDK-PERF-REPORT-BENCHDISCOVERYREALSLABS/`. It follows the 12-10
real-mix report, with a fresh capture, line-accurate profiles and a new devnet wall split.

## Verdict

On the markets list, decode does not matter. Wall time is all RPC. Against public devnet, the default `discoverMarkets()` takes
65-75 s (median 68.8 s). RPC is in flight for 99.86-100% of that time. Decode is 0.8-2.0 ms. The cost is the 43 legacy
dataSize tier queries: all return 0 accounts on v2.2, and they trigger 148-176 HTTP 429 retries per scan. With those tiers
skipped (`maxTierQueries: 0`, an option that exists today), the same markets come back in 0.40-2.05 s (5NGg) and 0.45-8.9 s (6kpg).
In 1 of 5 default runs, the 429 storm also killed the PERCV16 memcmp call, and the scan returned **0 markets with no error**.

## 1. Bench as-is, 3 runs (`pnpm exec tsx scripts/bench-discovery.ts`)

| run | load (1m) | median CPU ms / 1,000 | min | max |
|---|---|---|---|---|
| 1 | 17.4 | 19.52 | 12.80 | 43.16 |
| 2 | 23.8 | 16.89 | 10.87 | 33.21 |
| 3 | 24.2 | 15.27 | 11.03 | 32.00 |

## 2. Real devnet set, same command shape

Capture: `fetch-devnet.ts` ran the SDK's own discoverMarkets() once per wrapper through a recording connection (read-only
public devnet gPA). It saved every gPA config and the returned (pubkey, 1940-byte slice) to
`devnet-v22-discovery-capture.json` (1.33 MB). 6kpg2wi7… slot 532428805: 588 accounts in census, 583 returned by the scan, 71 markets.
5NGgnU2j… slot 532430395: 252 accounts, 34 markets. Scan input: **835 accounts**. All of them come from the PERCV16 memcmp query (ver 19). The
43 tier queries per wrapper return 0. Mix: kind 2 portfolio 302, kind 3 155, **kind 1 market 105**, other kinds 273.

`bench-real.ts` uses the bench's timing (tsx, process.cpuUsage, 3 warmups, median of 20) and the same mock-connection shape,
keyed by filter. Runs are interleaved:

| round | synthetic (1,000) | real (835, per 1,000) | real1000 (tiled) |
|---|---|---|---|
| 1 (load 29.5) | 15.71 | 3.18 | 3.41 |
| 2 (load 29.5) | 16.79 | 3.10 | 3.47 |
| 3 (load 26.8) | 16.63 | 2.89 | 3.21 |

Real costs ~3.2 ms per 1,000 accounts and synthetic ~16.4, so the bench overstates the cost by ~5x. It walks the legacy-slab decoders
(parseEngineLight/parseConfig/parseParams), and those never run on v2.2. One full 2-wrapper scan decodes in ~2.6 ms of CPU.

## 3. CPU profile (`node --cpu-prof --cpu-prof-interval 100`, 600 runs)

`node --experimental-transform-types --import ./ts-resolve.mjs --cpu-prof …`. Frames and positionTicks are mapped back to
.ts lines through the transform's source map (`prof-lines.mjs`). I checked the mapping: discoverMarketsInner → discovery.ts:595, dv →
slab.ts:14 and parseWrapperConfigV17 → slab.ts:4445 all match the source. Whole process, so module load is included
(compileForInternalLoader 4.6%, excluded below).

Top 5 self time, real1000 (9,640 ms busy):

| self % | function (def) | hottest source line |
|---|---|---|
| 31.6 | discoverMarketsInner discovery.ts:595 | :913 `new Uint8Array(account.data)` (a 1940 B copy per account) = 65% of it; :911 dedup key 10% |
| 14.7 | dv slab.ts:14 | :15 cache check 71%, :17 `new DataView` 25% (each copied buffer is new, so the cache always misses) |
| 3.3 | Buffer toString node:buffer:864 | from the latin1 dedup key at discovery.ts:911 |
| 3.3 | bn.js _initArray bn.js:143 | PublicKey construction: 6 keys per market in parseWrapperConfigV17 (slab.ts:4456-4458, :4495) |
| 2.4 | parseWrapperConfigV17 slab.ts:4445 | :4494-4495 oracle-leg PublicKey loop |

Inclusive: parseWrapperConfigV17 18.8%, PublicKey 6.6%, unknownMarketVersion 4.6%, isV17MarketAccount 4.2%.
For contrast, the synthetic profile is led by GC 17.8%, dv 14.5%, discoverMarketsInner 13.3%, base58 encode, parseEngineLight discovery.ts:280,
parseParams slab.ts:3201 and parseHeader slab.ts:2663. Those are legacy paths.

## 4. End-to-end against public devnet (wall.ts; run 1 cold = new process, runs 2-5 warm in the same process)

Default Connection (web3.js retries 429). The RPC union is the time with ≥1 gPA in flight, including web3.js response parse.
Decode is the CPU of replaying the same responses through a mock connection.

5NGg (live wrapper), default options:

| run | wall s | RPC in flight s | outside RPC ms | decode ms | 429s | tier calls failed | markets |
|---|---|---|---|---|---|---|---|
| 1 cold | 66.9 | 66.86 | 27.5 | 2.04 | 148 | 36/44 | 34 |
| 2 warm | 74.7 | 74.67 | 0.3 | 0.07 | 170 | 42/45 | **0 (memcmp 429, swallowed)** |
| 3 warm | 65.2 | 65.16 | 19.4 | 0.90 | 156 | 37/44 | 34 |
| 4 warm | 73.2 | 73.21 | 1.1 | 1.11 | 176 | 43/44 | 34 |
| 5 warm | 68.8 | 68.71 | 99.1 | 0.80 | 172 | 42/44 | 34 |

Split: RPC 99.86-100%, decode ≤0.003%. Process CPU was 1.25-1.41 s per run, almost all of it web3.js handling ~190 HTTP
round-trips.

`maxTierQueries: 0` (memcmp only, 1 call), 5 runs each:

| wrapper | wall s (cold, warm×4) | decode ms | markets |
|---|---|---|---|
| 5NGg | 0.95, 2.02, 1.97, 2.05, 0.40 (2 runs hit one 429 retry) | 0.6-1.4 | 34 every run |
| 6kpg | 8.90 (3×429), 0.45, 0.74, 0.54, 1.30 | 1.5-1.8 | 71 every run |

## Cuts (expected saving)

1. **Skip the 43 legacy tier queries on v2.2 wrappers** (send the PERCV16 memcmp first, and send tiers only for legacy program ids,
   or default `maxTierQueries` to 0 for v2.2). Measured: 68.8 s → 0.4-2.0 s median on public devnet (~35-170x). It also
   removes the 429 storm that made run 2 return 0 markets. Callers can pass `{ maxTierQueries: 0 }` today with no SDK change.
2. **Add a server-side kind==1 memcmp (offset 10)** to the PERCV16 query. Measured (`kindfilter.ts`, both filters together):
   5NGg 252 → 34 accounts and 268 → 66 KB, 6kpg 583 → 71 accounts and 605 → 138 KB (−75-77% payload). Successful-call latency was
   167-840 → 113-355 ms (5NGg) and 236-673 → 147-412 ms (6kpg), with small n under 429 noise. Client parse CPU and decode drop
   by about the same ~85% of accounts. The result is equivalent: discoverMarkets already skips every non-kind-1 v17 account.
3. **CPU (decode only):** read `account.data` in place instead of copying it at discovery.ts:913, and check kind byte 10 before doing any
   other work. That removes ~20% (the copy) plus most of dv's 14.7% (the view is reused across reads of one buffer). Expected ~30-35% of
   ~3.2 ms per 1,000, which is ≈1 ms per 1,000 accounts. Not worth doing for the user flow: it is <0.01% of wall.

The 1000x aim on the markets list is reachable only on the RPC side. Cut 1 is ~35-170x. Beyond that you need fewer or cached
round-trips (cut 2, an indexer or snapshot), not decoder work.

Open discovery PRs: none touch discovery.ts as of this run (#822 is the hung-rpc test only).
The silent-empty result under memcmp 429 matches the 12-11 finding. It is not fixed here.
