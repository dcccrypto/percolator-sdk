# createTimeoutFetch body copy: perf report (2026-12-10)

Target: `src/runtime/deadline.ts` `createTimeoutFetch` (:149-178), which does `await res.arrayBuffer()` and
rebuilds a `Response`. Measured on base `feat/v22-sdk-growth` 2ee8fa6; `deadline.ts` is byte-identical to
8b1aa69 (last change #737 25b9f82). No source change, no PR.

## Verdict

- Time: the copy costs **more than 10%** at 10 MB and 50 MB. fetch+text p50 is +15% to +63% over plain fetch
  (two interleaved passes). At 1 MB the gap is within noise.
- Memory: at 50 MB, peak process RSS is **1.52x** plain (758 vs 497 MB), so it crosses the 1.5x bar. The part
  caused by the request (maxRSS minus a ~145 MB idle process) is ~1.74x. Peak `arrayBuffers` is **3.0x-3.3x**
  (370-392 vs 120-125 MB). At 10 MB it is 1.2x RSS; at 1 MB 1.0x.
- A streaming pass-through that keeps the deadline matches plain fetch on memory (within 2%) and on time
  (within noise, worst p50 +18% gpa-50mb pass 1 and +10% pass 2). It still aborts a stalled body with
  `RpcDeadlineError`.

**Recommendation:** replace the buffer-and-rebuild with a pass-through body that keeps the timer armed until
the body is done, errored or cancelled (prototype: `createStreamingTimeoutFetch` in `bench.ts`). Do it as a
separate fix job with tests for: stalled body aborts, outer signal abort before and after headers, timer and
listener cleared on done/error/cancel, null-body statuses (204/205/304). Low risk: web3.js 1.x always reads
the body with `res.text()` (index.cjs.js:5266), so the timer is always released.

## Table (30 runs per cell, after 1-3 warm-up runs; gc() before each run)

Time columns come from one process per payload with the 3 variants interleaved and the order rotated each
round. Memory columns come from a fresh process per (payload, variant) so `maxRSS` is that cell's high-water.
Each run = POST, `res.text()`, `JSON.parse` (what web3.js does).

| payload | variant | fetch+text p50 / p95 ms | +JSON.parse p50 / p95 ms | peak RSS MB (maxRSS) | peak heapUsed MB | peak arrayBuffers MB |
|---|---|---|---|---|---|---|
| gpa-1mb | plain | 17.0 / 44.9 | 22.3 / 53.7 | 178.2 | 32.0 | 5.8 |
| gpa-1mb | timeout | 24.0 / 93.0 | 29.0 / 93.9 | 180.9 | 31.6 | 17.1 |
| gpa-1mb | stream | 19.6 / 63.7 | 25.6 / 70.4 | 177.8 | 31.8 | 8.1 |
| gma-1mb | plain | 10.2 / 42.3 | 17.3 / 73.8 | 186.1 | 31.7 | 8.2 |
| gma-1mb | timeout | 21.1 / 66.8 | 27.9 / 81.6 | 183.3 | 31.6 | 17.2 |
| gma-1mb | stream | 10.0 / 110.1 | 12.7 / 119.1 | 177.8 | 31.8 | 5.2 |
| gpa-10mb | plain | 55.1 / 168.2 | 93.4 / 304.9 | 231.5 | 51.2 | 32.2 |
| gpa-10mb | timeout | 86.7 / 221.8 | 135.0 / 365.9 | 276.9 | 49.7 | 82.2 |
| gpa-10mb | stream | 58.2 / 336.4 | 95.1 / 504.5 | 225.6 | 51.6 | 32.2 |
| gma-10mb | plain | 20.3 / 50.8 | 33.8 / 74.5 | 230.3 | 51.1 | 32.2 |
| gma-10mb | timeout | 32.9 / 121.4 | 65.3 / 291.3 | 284.3 | 49.7 | 82.2 |
| gma-10mb | stream | 21.3 / 86.5 | 34.9 / 167.4 | 229.8 | 51.5 | 33.1 |
| gpa-50mb | plain | 123.6 / 393.4 | 224.9 / 858.6 | 497.1 | 130.2 | 120.1 |
| gpa-50mb | timeout | 202.0 / 610.2 | 300.8 / 1441.3 | 757.8 | 130.1 | 392.0 |
| gpa-50mb | stream | 146.4 / 453.6 | 279.1 / 729.0 | 491.8 | 130.4 | 135.9 |
| gma-50mb | plain | 239.4 / 520.8 | 402.4 / 729.6 | 487.3 | 129.5 | 124.7 |
| gma-50mb | timeout | 305.9 / 578.8 | 504.6 / 900.2 | 761.0 | 129.4 | 370.2 |
| gma-50mb | stream | 237.0 / 385.2 | 418.9 / 643.5 | 492.7 | 129.6 | 135.9 |

Second timing pass (fetch+text p50 / p95 ms, 30 interleaved rounds, `time-pass2.jsonl`):

| payload | plain | timeout | stream | timeout vs plain p50 |
|---|---|---|---|---|
| gpa-10mb | 46.7 / 75.7 | 65.6 / 111.8 | 48.4 / 92.3 | +40% |
| gma-10mb | 70.1 / 184.8 | 80.6 / 176.3 | 65.2 / 140.7 | +15% |
| gpa-50mb | 171.2 / 656.7 | 262.3 / 1392.5 | 188.0 / 540.5 | +53% |
| gma-50mb | 166.8 / 450.1 | 224.0 / 508.1 | 161.5 / 392.0 | +34% |

Pass 1 timeout vs plain p50: gpa-10mb +57%, gma-10mb +62%, gpa-50mb +63%, gma-50mb +28%.

`heapUsed` is the same for all variants: the body copies are ArrayBuffers (off-heap), and the decoded
base64 JSON is a one-byte string of the same size in every variant. The copy shows up in `arrayBuffers` and RSS.

## Environment

- Machine: Mac mini, Apple M4 Pro, 64 GB RAM, macOS (Darwin 25.3.0).
- Node v25.6.1, tsx 4.21.0, undici (Node built-in fetch), @solana/web3.js 1.99.0.
- Load average 19-35 while running (shared machine; `load1` per cell in `results.jsonl`). p95 values are noisy
  because of this; the p50 direction and all memory figures were consistent across both passes.
- Replay server is a separate process on 127.0.0.1 (keep-alive, `content-length`, no gzip). Real RPC adds
  network time, which dilutes the time % but not the memory figures.

## Payload source

Recorded from public devnet (`https://api.devnet.solana.com`) at 2026-12-10 ~22:33 GMT by `record.ts`:
- `getProgramAccounts` on the live v2.2 wrapper `5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe`, base64,
  confirmed: 251 accounts, 1,563,983 bytes.
- `getMultipleAccounts` on the 100 largest of those accounts, base64: 1,352,880 bytes.
- 1 / 10 / 50 MB payloads repeat the recorded entries in the same JSON-RPC shape until the target size
  (gpa: 1.05 / 10.49 / 52.43 MB; gma: 1.06 / 10.50 / 52.44 MB). Devnet does not hold 50 MB of v2.2 slabs, so
  the large sizes are tiled real records, not one live response. Payloads are not committed (122 MB).

## Rerun

```
cd perf-reports/timeout-fetch-body-copy
npx tsx record.ts /tmp/tfb-payloads                 # records devnet payloads, builds 1/10/50 MB files
npx tsx run.ts /tmp/tfb-payloads /tmp/tfb-out 30    # spawns: node --expose-gc --import tsx bench.ts ...
# single cells:
node server.mjs /tmp/tfb-payloads 47812 &
node --expose-gc --import tsx bench.ts time  http://127.0.0.1:47812/gpa-50mb 30
node --expose-gc --import tsx bench.ts mem   http://127.0.0.1:47812/gpa-50mb 30 timeout
node --expose-gc --import tsx bench.ts stall http://127.0.0.1:47812/stall
```

## Deadline sanity check (stalled body, 500 ms deadline)

Both `createTimeoutFetch(500)` and the streaming prototype rejected with
`RpcDeadlineError: fetch: RPC deadline of 500 ms passed` after about 1,000-1,050 ms. The ~500 ms overshoot is
the same for both variants and came from one run at load ~30. It is not caused by the body copy and was not
investigated here (timer behaviour belongs to SDK-BUG-DEADLINETIMEROVERFLOW and related jobs).
