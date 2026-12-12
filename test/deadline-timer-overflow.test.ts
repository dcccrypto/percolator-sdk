// J-20261210-SDK-BUG-DEADLINETIMEROVERFLOW. Node clamps any setTimeout delay above 2147483647 ms (2^31 - 1)
// to 1 ms. Before the fix, deadline.ts passed caller timeouts straight to setTimeout, so a long timeout
// (timeoutMs: 3e9, requestTimeoutMs: 30 days) aborted every request after ~1 ms with RpcDeadlineError "timeout".
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  createTimeoutConnection,
  createTimeoutFetch,
  RpcDeadlineError,
  startDeadline,
  withRpcDeadline,
} from "../src/runtime/deadline.js";

const MAX_TIMER_MS = 2 ** 31 - 1;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const LONG_TIMEOUTS = [2 ** 31, 3e9, THIRTY_DAYS_MS];
const SERVER_DELAY_MS = 50;

let server: http.Server;
let base = "";

beforeAll(async () => {
  // Answers every request (plain GET or JSON-RPC POST) after SERVER_DELAY_MS.
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      setTimeout(() => {
        res.setHeader("content-type", "application/json");
        if (body) {
          const msg = JSON.parse(body);
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: 4242 }));
        } else {
          res.end(JSON.stringify({ ok: true }));
        }
      }, SERVER_DELAY_MS);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("deadline timers above 2^31 - 1 ms", () => {
  for (const ms of LONG_TIMEOUTS) {
    it(`createTimeoutFetch(${ms}) completes a ${SERVER_DELAY_MS} ms request`, async () => {
      const f = createTimeoutFetch(ms);
      const res = await f(`${base}/x`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    });

    it(`withRpcDeadline timeoutMs ${ms} does not reject early`, async () => {
      const v = await withRpcDeadline("overflow", { timeoutMs: ms }, async (signal) => {
        await new Promise((r) => setTimeout(r, SERVER_DELAY_MS));
        signal?.throwIfAborted();
        return 7;
      });
      expect(v).toBe(7);
    });
  }

  it("createTimeoutConnection with requestTimeoutMs of 30 days serves an RPC call", async () => {
    const conn = createTimeoutConnection(`${base}/rpc`, { requestTimeoutMs: THIRTY_DAYS_MS });
    await expect(conn.getSlot()).resolves.toBe(4242);
  });

  it("startDeadline with a long timeout is not aborted after the server delay", async () => {
    const d = startDeadline("overflow", { timeoutMs: 2 ** 31 });
    try {
      await new Promise((r) => setTimeout(r, SERVER_DELAY_MS));
      expect(d.signal?.aborted).toBe(false);
    } finally {
      d.dispose();
    }
  });

  it("a long deadline still fires at its full length, not before (fake timers)", () => {
    vi.useFakeTimers();
    const ms = MAX_TIMER_MS + 5_000;
    const d = startDeadline("overflow", { timeoutMs: ms });
    try {
      vi.advanceTimersByTime(MAX_TIMER_MS);
      expect(d.signal?.aborted).toBe(false);
      vi.advanceTimersByTime(4_999);
      expect(d.signal?.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(d.signal?.aborted).toBe(true);
      const reason = d.signal?.reason;
      expect(reason).toBeInstanceOf(RpcDeadlineError);
      expect((reason as RpcDeadlineError).reason).toBe("timeout");
      expect((reason as RpcDeadlineError).timeoutMs).toBe(ms);
    } finally {
      d.dispose();
    }
  });

  it("dispose clears a long deadline mid-chain", () => {
    vi.useFakeTimers();
    const d = startDeadline("overflow", { timeoutMs: 3 * MAX_TIMER_MS });
    vi.advanceTimersByTime(MAX_TIMER_MS + 10);
    d.dispose();
    vi.advanceTimersByTime(3 * MAX_TIMER_MS);
    expect(d.signal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the exact max delay (2^31 - 1) behaves as before", async () => {
    const f = createTimeoutFetch(MAX_TIMER_MS);
    const res = await f(`${base}/x`);
    expect(res.status).toBe(200);
  });
});
