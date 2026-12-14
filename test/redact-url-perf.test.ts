/**
 * redactUrl perf regression (src/solana/redact-url.ts). The query used to be masked with one
 * `searchParams.set` per hit, and each `set` re-serializes the whole query, so a URL with N masked
 * params cost O(N^2): a 100k-char URL took ~0.95 s in redactUrl and ~2.7-4.5 s in redactUrlError.
 * The one-pass version takes a few ms. Also pins the duplicate-name semantics the one-pass code
 * must keep.
 *
 * No timing at all: a wall-clock ratio flaked under load/coverage and cost ~5 s per run. Instead
 * the tests count the operations that made the old code quadratic (whole-query URLSearchParams
 * mutators called once per hit; one RegExp built and run over the whole text per part) on a small
 * and a SCALE-times bigger input. Linear code does the same constant number of those on both; the
 * old code did O(N) of them, so `big <= small` fails on it (the whole-query ops and RegExp builds). Counts do not depend on load.
 * (The key=v case was never quadratic in the old code; it is a generic check, not that guard.)
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { redactUrl, redactUrlError } from "../src/solana/redact-url.js";

const SCALE = 8;

/** n distinct names with 24-char (opaque, so masked) values. */
const distinctUrl = (n: number) =>
  `https://h.example/?${Array.from(
    { length: n },
    (_, i) => `p${i.toString().padStart(5, "0")}=${i.toString().padStart(24, "x")}&`,
  ).join("")}`;

/** ~100k chars. */
const N_PARAMS = 3200;
const BIG_URL = distinctUrl(N_PARAMS);
const SMALL_URL = distinctUrl(N_PARAMS / SCALE);

/** Each of these re-serializes or re-parses the whole query, so once per hit is quadratic. */
const WHOLE_QUERY_OPS = ["set", "delete", "sort"] as const;

afterEach(() => vi.restoreAllMocks());

/**
 * Run `f` and return how many times it (a) called a URLSearchParams mutator and (b) constructed a
 * RegExp. Each of the old quadratic paths bumped one of these once per masked part.
 */
function countWork(f: () => unknown): { query: number; append: number; regex: number } {
  const spies: { mock: { calls: unknown[] }; mockRestore(): void }[] = WHOLE_QUERY_OPS.map((m) =>
    vi.spyOn(URLSearchParams.prototype, m),
  );
  spies.push(vi.spyOn(URL.prototype, "search", "set"));
  const appendSpy = vi.spyOn(URLSearchParams.prototype, "append");
  const RealRegExp = globalThis.RegExp;
  let regex = 0;
  globalThis.RegExp = new Proxy(RealRegExp, {
    construct(target, args, nt) {
      regex++;
      return Reflect.construct(target, args, nt);
    },
    apply(target, thisArg, args) {
      regex++;
      return Reflect.apply(target, thisArg, args);
    },
  });
  try {
    f();
  } finally {
    globalThis.RegExp = RealRegExp;
  }
  const query = spies.reduce((n, s) => n + s.mock.calls.length, 0);
  const append = appendSpy.mock.calls.length;
  appendSpy.mockRestore();
  spies.forEach((s) => s.mockRestore());
  return { query, append, regex };
}

/** Linear means the per-part counters do not grow with the input: big does no more than small. */
function expectNoGrowth<T>(f: (x: T) => unknown, small: T, big: T) {
  const s = countWork(() => f(small));
  const b = countWork(() => f(big));
  expect(b.regex).toBeLessThanOrEqual(s.regex);
  expect(b.query).toBeLessThanOrEqual(s.query); // whole-query ops: a constant, never once per hit
  expect(b.append).toBeLessThanOrEqual(s.append * SCALE); // one append per name is linear and fine
  return { s, b };
}

const errFor = (url: string) => new Error(`Failed to fetch ${url}`, { cause: new Error(`at ${url}`) });

describe("redactUrl: linear in the number of masked query params", () => {
  it("100k-char URL with distinct opaque params: redactUrl scales linearly", () => {
    expect(BIG_URL.length).toBeGreaterThanOrEqual(100_000);
    const out = redactUrl(BIG_URL);
    // every value masked, every name kept once, in order
    expect(out).toBe(
      `https://h.example/?${Array.from({ length: N_PARAMS }, (_, i) => `p${i.toString().padStart(5, "0")}=***`).join("&")}`,
    );
    const { s, b } = expectNoGrowth(redactUrl, SMALL_URL, BIG_URL);
    // set re-serializes the whole query: never once per hit (old code: N_PARAMS sets)
    const setCalls = vi.spyOn(URLSearchParams.prototype, "set");
    redactUrl(BIG_URL);
    expect(setCalls).not.toHaveBeenCalled();
    expect(s.regex + b.regex).toBe(0);
  });

  it("100k-char URL through redactUrlError (message + cause): scales linearly, no secret left", () => {
    const err = errFor(BIG_URL);
    const out = redactUrlError(err, BIG_URL) as Error;
    expect(out.message).not.toContain("x".repeat(19) + "1");
    expect(out.message).not.toContain(BIG_URL.slice(19, 60));
    const run = ([e, u]: [Error, string]) => redactUrlError(e, u);
    expectNoGrowth(run, [errFor(SMALL_URL), SMALL_URL], [err, BIG_URL]);
    const setCalls = vi.spyOn(URLSearchParams.prototype, "set");
    run([err, BIG_URL]);
    expect(setCalls).not.toHaveBeenCalled();
  });

  it("opaque values with a non-plain char (`~`, matched by regex not split): redactUrlError scales linearly", () => {
    // Each such part used to build and run its own RegExp even after the whole URL was masked:
    // 400 parts took ~16 s. The plain-run prefilter skips parts no longer in the text.
    const tildeUrl = (n: number) => distinctUrl(n).replace(/=(x*)(\d+)&/g, "=$1$2~&");
    const big = tildeUrl(64);
    const small = tildeUrl(64 / SCALE);
    const err = errFor(big);
    const out = redactUrlError(err, big) as Error;
    expect(out.message).not.toContain("x".repeat(19) + "1~");
    const run = ([e, u]: [Error, string]) => redactUrlError(e, u);
    const { s, b } = expectNoGrowth(run, [errFor(small), small], [err, big]);
    // old code: one RegExp per part (64 here), each run over the whole text
    expect(b.regex).toBeLessThan(10);
    expect(s.regex).toBeLessThan(10);
  });

  it("10k credential-named params (key=v&...): scales linearly", () => {
    const keyUrl = (n: number) => `https://h.example/?${"key=v&".repeat(n)}`;
    const url = keyUrl(10_000);
    expect(redactUrl(url)).toBe("https://h.example/?key=***");
    const { b } = expectNoGrowth(redactUrl, keyUrl(10_000 / SCALE), url);
    expect(b.regex).toBe(0);
    expect(b.query).toBeLessThanOrEqual(2); // one masked name appended once
  });
});

describe("redactUrl: duplicate-name semantics kept by the one-pass mask", () => {
  it("a name with any hit collapses to one name=*** at its first position", () => {
    const opaque = "z".repeat(20);
    expect(redactUrl(`https://h.example/?a=1&b=2&a=${opaque}&c=3&a=4`)).toBe("https://h.example/?a=***&b=2&c=3");
    expect(redactUrl("https://h.example/?x=1&API_KEY=s1&y=2&api_key=s2")).toBe(
      "https://h.example/?x=1&API_KEY=***&y=2&api_key=***",
    );
  });

  it("non-hit duplicates are left as they were", () => {
    expect(redactUrl("https://h.example/?a=1&a=2&b=3")).toBe("https://h.example/?a=1&a=2&b=3");
  });

  it("nothing masked: the query is not re-serialized", () => {
    // URLSearchParams would turn %20 into + and ~ into %7E; an untouched query keeps its spelling.
    expect(redactUrl("https://h.example/?a=%20x&b=~q")).toBe("https://h.example/?a=%20x&b=~q");
  });

  it("masked query is re-serialized form-encoded, as the old per-hit set did", () => {
    expect(redactUrl("https://h.example/?a=%20x&key=s")).toBe("https://h.example/?a=+x&key=***");
  });
});
