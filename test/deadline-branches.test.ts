/**
 * Branch coverage + liveness for src/runtime/deadline.ts: already-aborted caller signal, bad timeouts,
 * caller signal racing a timeout, fetch rejecting after the deadline fired, timer/listener cleanup.
 * Fake timers only.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  startDeadline,
  raceSignal,
  withRpcDeadline,
  createTimeoutFetch,
  createTimeoutConnection,
  RpcDeadlineError,
} from "../src/runtime/deadline.js";

afterEach(() => {
  vi.useRealTimers();
});

function trackUnhandled() {
  const seen: unknown[] = [];
  const h = (e: unknown) => seen.push(e);
  process.on("unhandledRejection", h);
  return { seen, stop: () => process.off("unhandledRejection", h) };
}

describe("RpcDeadlineError", () => {
  it("aborted reason has no timeout and keeps cause non-enumerable", () => {
    const e = new RpcDeadlineError("L", "aborted", undefined, "why");
    expect(e.message).toBe("L: aborted by the caller's signal");
    expect((e as { cause?: unknown }).cause).toBe("why");
    expect(Object.keys(e)).not.toContain("cause");
    expect(new RpcDeadlineError("L", "timeout", 5).message).toBe("L: RPC deadline of 5 ms passed");
    expect("cause" in new RpcDeadlineError("L", "timeout", 5)).toBe(false);
  });
});

describe("startDeadline", () => {
  it("returns no signal and sets no timer with neither option", () => {
    vi.useFakeTimers();
    const d = startDeadline("x", undefined);
    expect(d.signal).toBeUndefined();
    d.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(startDeadline("x", {}).signal).toBeUndefined();
  });

  it.each([0, -5, Number.NaN, Infinity, "5" as unknown as number])("rejects timeoutMs %s", (ms) => {
    vi.useFakeTimers();
    expect(() => startDeadline("x", { timeoutMs: ms })).toThrow(/timeoutMs must be a positive finite number/);
    expect(() => startDeadline("x", { timeoutMs: ms }, "confirmTimeoutMs")).toThrow(/confirmTimeoutMs must be/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("already-aborted caller signal aborts at once as 'aborted' and starts no timer", () => {
    vi.useFakeTimers();
    const c = new AbortController();
    c.abort("boom");
    const d = startDeadline("lbl", { signal: c.signal, timeoutMs: 1000 });
    expect(d.signal!.aborted).toBe(true);
    const r = d.signal!.reason as RpcDeadlineError;
    expect(r).toBeInstanceOf(RpcDeadlineError);
    expect(r.reason).toBe("aborted");
    expect((r as { cause?: unknown }).cause).toBe("boom");
    expect(vi.getTimerCount()).toBe(0);
    d.dispose();
  });

  it("passes a parent RpcDeadlineError through as is", () => {
    const parent = new RpcDeadlineError("parent", "timeout", 7);
    const c = new AbortController();
    const d = startDeadline("child", { signal: c.signal });
    c.abort(parent);
    expect(d.signal!.reason).toBe(parent);
    d.dispose();
  });

  it("timeout alone fires as 'timeout' and dispose before fire clears the timer", () => {
    vi.useFakeTimers();
    const d = startDeadline("t", { timeoutMs: 100 });
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(99);
    expect(d.signal!.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect((d.signal!.reason as RpcDeadlineError).reason).toBe("timeout");
    expect((d.signal!.reason as RpcDeadlineError).timeoutMs).toBe(100);
    d.dispose();

    const d2 = startDeadline("t", { timeoutMs: 100 });
    d2.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(d2.signal!.aborted).toBe(false);
  });

  it("caller signal wins a race with a longer timeout; dispose removes the listener", () => {
    vi.useFakeTimers();
    const c = new AbortController();
    const d = startDeadline("race", { signal: c.signal, timeoutMs: 100 });
    vi.advanceTimersByTime(50);
    c.abort("early");
    expect((d.signal!.reason as RpcDeadlineError).reason).toBe("aborted");
    vi.advanceTimersByTime(500); // late timer abort is a no-op on an aborted controller
    expect((d.signal!.reason as RpcDeadlineError).reason).toBe("aborted");
    d.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("timeout wins a race with a later caller abort", () => {
    vi.useFakeTimers();
    const c = new AbortController();
    const d = startDeadline("race", { signal: c.signal, timeoutMs: 100 });
    vi.advanceTimersByTime(100);
    c.abort("late");
    expect((d.signal!.reason as RpcDeadlineError).reason).toBe("timeout");
    d.dispose();
  });

  it("dispose detaches from the caller signal", () => {
    const c = new AbortController();
    const d = startDeadline("x", { signal: c.signal });
    d.dispose();
    c.abort("after");
    expect(d.signal!.aborted).toBe(false);
  });
});

describe("raceSignal", () => {
  it("returns p itself with no signal", async () => {
    const p = Promise.resolve(1);
    expect(raceSignal(p, undefined)).toBe(p);
  });

  it("resolves and rejects through, removing its abort listener", async () => {
    const c = new AbortController();
    const rm = vi.spyOn(c.signal, "removeEventListener");
    await expect(raceSignal(Promise.resolve(3), c.signal)).resolves.toBe(3);
    await expect(raceSignal(Promise.reject(new Error("e")), c.signal)).rejects.toThrow("e");
    expect(rm).toHaveBeenCalledTimes(2);
  });

  it("already-aborted signal rejects with its reason and swallows p", async () => {
    const u = trackUnhandled();
    try {
      const c = new AbortController();
      c.abort("pre");
      await expect(raceSignal(Promise.reject(new Error("x")), c.signal)).rejects.toBe("pre");
      await new Promise((r) => setTimeout(r, 10));
      expect(u.seen).toEqual([]);
    } finally {
      u.stop();
    }
  });

  it("p rejecting after the abort is not an unhandled rejection", async () => {
    vi.useFakeTimers();
    const u = trackUnhandled();
    try {
      const c = new AbortController();
      let rejectP!: (e: unknown) => void;
      const p = new Promise<number>((_, rej) => { rejectP = rej; });
      const raced = raceSignal(p, c.signal);
      const assertion = expect(raced).rejects.toBe("stop");
      c.abort("stop");
      await assertion;
      rejectP(new Error("late failure"));
      await vi.advanceTimersByTimeAsync(10);
      await Promise.resolve();
      expect(u.seen).toEqual([]);
    } finally {
      u.stop();
    }
  });
});

describe("withRpcDeadline", () => {
  it("passes undefined to fn with no deadline", async () => {
    const fn = vi.fn(async (s: AbortSignal | undefined) => s);
    await expect(withRpcDeadline("x", undefined, fn)).resolves.toBeUndefined();
  });

  it("an already-aborted signal rejects without calling fn", async () => {
    vi.useFakeTimers();
    const c = new AbortController();
    c.abort();
    const fn = vi.fn(async () => 1);
    await expect(withRpcDeadline("x", { signal: c.signal, timeoutMs: 100 }, fn)).rejects.toMatchObject({ reason: "aborted" });
    expect(fn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("timer is cleared on success and on fn failure", async () => {
    vi.useFakeTimers();
    await expect(withRpcDeadline("x", { timeoutMs: 100 }, async () => 5)).resolves.toBe(5);
    expect(vi.getTimerCount()).toBe(0);
    await expect(withRpcDeadline("x", { timeoutMs: 100 }, async () => { throw new Error("bad"); })).rejects.toThrow("bad");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("timeout rejects a hung fn; its later rejection is not unhandled", async () => {
    vi.useFakeTimers();
    const u = trackUnhandled();
    try {
      let rejectFn!: (e: unknown) => void;
      const hung = withRpcDeadline("hung", { timeoutMs: 100 }, () => new Promise<void>((_, rej) => { rejectFn = rej; }));
      const assertion = expect(hung).rejects.toMatchObject({ reason: "timeout", timeoutMs: 100 });
      await vi.advanceTimersByTimeAsync(100);
      await assertion;
      rejectFn(new Error("after deadline"));
      await vi.advanceTimersByTimeAsync(10);
      expect(u.seen).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      u.stop();
    }
  });

  it("a synchronous throw in fn rejects and clears the timer", async () => {
    vi.useFakeTimers();
    await expect(withRpcDeadline("x", { timeoutMs: 100 }, (() => { throw new Error("sync"); }) as never)).rejects.toThrow("sync");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("createTimeoutFetch", () => {
  it.each([0, -1, Number.NaN, Infinity])("rejects timeout %s", (ms) => {
    expect(() => createTimeoutFetch(ms)).toThrow(/positive finite/);
  });

  it("uses the global fetch by default and the default timeout", async () => {
    const g = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));
    const res = await createTimeoutFetch()("http://x.invalid");
    expect(await res.text()).toBe("ok");
    expect(g).toHaveBeenCalledTimes(1);
    g.mockRestore();
  });

  it("clears its timer on success and on failure", async () => {
    vi.useFakeTimers();
    const ok = createTimeoutFetch(100, async () => new Response("x"));
    await ok("http://x.invalid");
    expect(vi.getTimerCount()).toBe(0);
    const bad = createTimeoutFetch(100, async () => { throw new Error("net"); });
    await expect(bad("http://x.invalid")).rejects.toThrow("net");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts the base fetch at the deadline with a timeout RpcDeadlineError", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const f = createTimeoutFetch(100, (_i, init) => new Promise((_, rej) => {
      seen = init!.signal!;
      seen.addEventListener("abort", () => rej(seen!.reason));
    }));
    const assertion = expect(f("http://x.invalid")).rejects.toMatchObject({ reason: "timeout", label: "fetch", timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a stalled body times out too (body read is inside the deadline)", async () => {
    vi.useFakeTimers();
    const f = createTimeoutFetch(100, async (_i, init) => ({
      status: 200, statusText: "OK", headers: new Headers(),
      arrayBuffer: () => new Promise<ArrayBuffer>((_, rej) => {
        init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason));
      }),
    }) as unknown as Response);
    const assertion = expect(f("http://x.invalid")).rejects.toMatchObject({ reason: "timeout" });
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an already-aborted caller signal aborts the request with the caller's reason", async () => {
    vi.useFakeTimers();
    const c = new AbortController();
    c.abort("caller-gone");
    const f = createTimeoutFetch(100, (_i, init) => {
      expect(init!.signal!.aborted).toBe(true);
      return Promise.reject(init!.signal!.reason);
    });
    await expect(f("http://x.invalid", { signal: c.signal })).rejects.toBe("caller-gone");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a caller abort mid-flight propagates; listener removed after completion", async () => {
    vi.useFakeTimers();
    const c = new AbortController();
    const rm = vi.spyOn(c.signal, "removeEventListener");
    const f = createTimeoutFetch(1000, (_i, init) => new Promise((_, rej) => {
      init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason));
    }));
    const assertion = expect(f("http://x.invalid", { signal: c.signal })).rejects.toBe("mid");
    c.abort("mid");
    await assertion;
    expect(rm).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("base fetch that rejects after the deadline fired surfaces its own error, no unhandled rejection", async () => {
    vi.useFakeTimers();
    const u = trackUnhandled();
    try {
      const f = createTimeoutFetch(100, (_i, init) => new Promise((_, rej) => {
        init!.signal!.addEventListener("abort", () => setTimeout(() => rej(new Error("late")), 50));
      }));
      const assertion = expect(f("http://x.invalid")).rejects.toThrow("late");
      await vi.advanceTimersByTimeAsync(200);
      await assertion;
      expect(u.seen).toEqual([]);
    } finally {
      u.stop();
    }
  });
});

describe("createTimeoutConnection", () => {
  it("builds a Connection and wraps a caller fetch with the default timeout", async () => {
    const base = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: "1", result: 7 })));
    const conn = createTimeoutConnection("http://x.invalid", { fetch: base as never });
    expect(conn.rpcEndpoint).toBe("http://x.invalid");
    await conn.getSlot().catch(() => {});
    expect(base).toHaveBeenCalled();
  });

  it("honours requestTimeoutMs and validates it", () => {
    expect(() => createTimeoutConnection("http://x.invalid", { requestTimeoutMs: 0 })).toThrow(/positive finite/);
    expect(createTimeoutConnection("http://x.invalid", { requestTimeoutMs: 50 }).rpcEndpoint).toBe("http://x.invalid");
    expect(createTimeoutConnection("http://x.invalid").rpcEndpoint).toBe("http://x.invalid");
  });
});
