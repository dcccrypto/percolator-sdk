// Scratch bench: plain fetch vs createTimeoutFetch (buffers body) vs streaming prototype (keeps deadline,
// passes body through). Each request is consumed the way web3.js 1.x does it: res.text() then JSON.parse.
//
//   node --expose-gc --import tsx bench.ts time  <url> <runs>            -> interleaved timing, 1 process
//   node --expose-gc --import tsx bench.ts mem   <url> <runs> <variant>  -> memory, fresh process per cell
//   node --expose-gc --import tsx bench.ts stall <url>                   -> deadline sanity on a stalled body
import { createTimeoutFetch, RpcDeadlineError } from "../../src/runtime/deadline.ts";

type FetchLike = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => Promise<Response>;

/** Prototype (scratch only): same deadline semantics, body is streamed through instead of buffered. */
export function createStreamingTimeoutFetch(
  timeoutMs = 30_000,
  baseFetch: FetchLike = (i, n) => fetch(i, n),
): FetchLike {
  return async (input, init) => {
    const controller = new AbortController();
    const outer = init?.signal ?? undefined;
    const onOuterAbort = () => controller.abort(outer?.reason);
    if (outer?.aborted) controller.abort(outer.reason);
    else outer?.addEventListener("abort", onOuterAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new RpcDeadlineError("fetch", "timeout", timeoutMs)), timeoutMs);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuterAbort);
    };
    let res: Response;
    try {
      res = await baseFetch(input, { ...init, signal: controller.signal });
    } catch (e) {
      cleanup();
      throw e;
    }
    if (!res.body) {
      cleanup();
      return res;
    }
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          const r = await reader.read();
          if (r.done) {
            cleanup();
            c.close();
          } else c.enqueue(r.value);
        } catch (e) {
          cleanup();
          c.error(e);
        }
      },
      cancel(reason) {
        cleanup();
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

const VARIANTS: Record<string, FetchLike> = {
  plain: (i, n) => fetch(i, n),
  timeout: createTimeoutFetch(30_000),
  stream: createStreamingTimeoutFetch(30_000),
};

const REQ = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: ["x", { encoding: "base64" }] });
const INIT = { method: "POST", headers: { "content-type": "application/json" }, body: REQ };
const gc = (globalThis as { gc?: () => void }).gc!;
const now = () => Number(process.hrtime.bigint()) / 1e6;

async function once(f: FetchLike, url: string) {
  const t0 = now();
  const res = await f(url, INIT);
  const text = await res.text();
  const t1 = now();
  const parsed = JSON.parse(text);
  const t2 = now();
  if (!parsed.result) throw new Error("bad payload");
  return { text: t1 - t0, total: t2 - t0 };
}

const [mode, url, runsArg, variant] = process.argv.slice(2);
const runs = Number(runsArg ?? 30);

if (mode === "time") {
  const names = Object.keys(VARIANTS);
  const res: Record<string, { text: number[]; total: number[] }> = {};
  for (const n of names) res[n] = { text: [], total: [] };
  for (const n of names) for (let w = 0; w < 3; w++) await once(VARIANTS[n], url); // warm-up
  for (let r = 0; r < runs; r++) {
    const order = names.map((_, k) => names[(k + r) % names.length]); // rotate order each round
    for (const n of order) {
      gc();
      const m = await once(VARIANTS[n], url);
      res[n].text.push(m.text);
      res[n].total.push(m.total);
    }
  }
  console.log(JSON.stringify({ mode, url, runs, res }));
} else if (mode === "mem") {
  const f = VARIANTS[variant];
  await once(f, url); // warm-up (connection, JIT)
  gc();
  gc();
  const base = process.memoryUsage();
  const peak = { rss: 0, heapUsed: 0, arrayBuffers: 0, external: 0 };
  const sample = () => {
    const m = process.memoryUsage();
    for (const k of Object.keys(peak) as (keyof typeof peak)[]) peak[k] = Math.max(peak[k], m[k]);
  };
  const iv = setInterval(sample, 1);
  const text: number[] = [];
  const total: number[] = [];
  const afterText: { heapUsed: number; arrayBuffers: number; rss: number }[] = [];
  for (let r = 0; r < runs; r++) {
    gc();
    const t0 = now();
    const res = await f(url, INIT);
    const s = await res.text();
    const t1 = now();
    const m = process.memoryUsage();
    sample();
    afterText.push({ heapUsed: m.heapUsed - base.heapUsed, arrayBuffers: m.arrayBuffers - base.arrayBuffers, rss: m.rss - base.rss });
    const p = JSON.parse(s);
    sample();
    total.push(now() - t0);
    text.push(t1 - t0);
    if (!p.result) throw new Error("bad payload");
  }
  clearInterval(iv);
  const maxRSS = process.resourceUsage().maxRSS * 1024; // KiB -> bytes
  console.log(JSON.stringify({ mode, url, runs, variant, base, peak, maxRSS, afterText, text, total }));
} else if (mode === "stall") {
  const out: Record<string, string> = {};
  for (const [n, f] of [["timeout", createTimeoutFetch(500)], ["stream", createStreamingTimeoutFetch(500)]] as const) {
    const t0 = now();
    try {
      const r = await f(url, INIT);
      await r.text();
      out[n] = "resolved (BAD)";
    } catch (e) {
      out[n] = `${(e as Error).name}: ${(e as Error).message} after ${(now() - t0).toFixed(0)} ms`;
    }
  }
  console.log(JSON.stringify({ mode, out }));
  process.exit(0);
}
