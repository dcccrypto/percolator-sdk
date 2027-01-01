import { describe, it, expect, vi } from "vitest";
import { Keypair, Connection, TransactionInstruction, PublicKey, ComputeBudgetProgram } from "@solana/web3.js";
import { simulateOrSend, buildIx, formatResult, TxResult } from "../src/runtime/tx.js";
import recorded from "./fixtures/tx-v1-devnet.json";

const dummyIx = new TransactionInstruction({
  programId: PublicKey.unique(),
  keys: [],
  data: Buffer.from([0]),
});

function makeMockConnection(overrides: Record<string, unknown> = {}): Connection {
  return {
    getLatestBlockhash: vi.fn().mockResolvedValue({
      blockhash: "GHtXQBpHnMXhoLGsryeDY7i6bGqTC2LGqS11Kf3rKmFS",
      lastValidBlockHeight: 100,
    }),
    simulateTransaction: vi.fn().mockResolvedValue({
      context: { slot: 42 },
      value: { err: null, logs: ["Program log: ok"], unitsConsumed: 100 },
    }),
    sendTransaction: vi.fn().mockResolvedValue("fakeSig123"),
    confirmTransaction: vi.fn().mockResolvedValue({ value: { err: null } }),
    getTransaction: vi.fn().mockResolvedValue({
      slot: 42,
      meta: { logMessages: ["Program log: ok"] },
    }),
    getSignatureStatus: vi.fn().mockResolvedValue({ context: { slot: 0 }, value: null }),
    ...overrides,
  } as unknown as Connection;
}

describe("simulateOrSend", () => {
  it("returns TxResult on successful simulation", async () => {
    const conn = makeMockConnection();
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: true,
    });
    expect(result.signature).toBe("(simulated)");
    expect(result.err).toBeNull();
    expect(result.slot).toBe(42);
  });

  it("returns TxResult (not throws) when simulation network error occurs", async () => {
    const conn = makeMockConnection({
      simulateTransaction: vi.fn().mockRejectedValue(new Error("RPC timeout")),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: true,
    });
    expect(result.signature).toBe("(simulated)");
    expect(result.err).toBe("RPC timeout");
    expect(result.logs).toEqual([]);
  });

  it("returns TxResult (not throws) when send network error occurs", async () => {
    const conn = makeMockConnection({
      sendTransaction: vi.fn().mockRejectedValue(new Error("connection refused")),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: false,
    });
    expect(result.signature).toBe("");
    expect(result.err).toBe("connection refused");
    expect(result.logs).toEqual([]);
  });

  it("requires callers to explicitly choose simulate or send mode", async () => {
    const conn = makeMockConnection();
    await expect(
      simulateOrSend({
        connection: conn,
        ix: dummyIx,
        signers: [Keypair.generate()],
      } as Parameters<typeof simulateOrSend>[0]),
    ).rejects.toThrow("simulate must be explicitly set");

    expect(conn.getLatestBlockhash).not.toHaveBeenCalled();
    expect(conn.simulateTransaction).not.toHaveBeenCalled();
    expect(conn.sendTransaction).not.toHaveBeenCalled();
  });

  // Regression: confirmTransaction throwing (e.g. blockhash expiry on an
  // ordinary RPC timeout) does NOT mean the transaction failed to land. The
  // real signature from sendTransaction must never be discarded, and the
  // actual on-chain status must be checked before reporting failure — a
  // caller who sees signature:"" and retries a non-idempotent operation
  // (deposit/withdraw/trade) could otherwise double-submit one that already landed.

  it("recovers the real signature and success status when confirmTransaction times out but the tx actually landed", async () => {
    const conn = makeMockConnection({
      confirmTransaction: vi.fn().mockRejectedValue(
        new Error("TransactionExpiredBlockheightExceededError"),
      ),
      // Sends default to "finalized" (#311), so the fallback status must be
      // finalized before it may be reported as settled.
      getSignatureStatus: vi.fn().mockResolvedValue({
        context: { slot: 999 },
        value: { slot: 77, confirmations: null, err: null, confirmationStatus: "finalized" },
      }),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: false,
    });
    expect(result.signature).toBe("fakeSig123");
    expect(result.err).toBeNull();
  });

  it("recovers the real signature and the on-chain error when confirmTransaction times out but the tx landed with an error", async () => {
    const conn = makeMockConnection({
      confirmTransaction: vi.fn().mockRejectedValue(
        new Error("TransactionExpiredBlockheightExceededError"),
      ),
      getSignatureStatus: vi.fn().mockResolvedValue({
        context: { slot: 999 },
        value: {
          slot: 77,
          confirmations: null,
          err: { InstructionError: [0, { Custom: 1 }] },
          confirmationStatus: "finalized",
        },
      }),
      getTransaction: vi.fn().mockResolvedValue({
        slot: 77,
        meta: { logMessages: ["Program log: custom program error: 0x1"] },
      }),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: false,
    });
    expect(result.signature).toBe("fakeSig123");
    expect(result.err).toContain("0x1");
  });

  // Regression: a status weaker than the requested commitment must NOT be
  // reported as settled. Sends default to "finalized" (#311); a merely
  // "processed" or "confirmed" transaction can still be dropped or rolled back.
  it.each(["processed", "confirmed"] as const)(
    'does not report success when the tx is only "%s" but "finalized" was required',
    async (observed) => {
      const conn = makeMockConnection({
        confirmTransaction: vi.fn().mockRejectedValue(
          new Error("TransactionExpiredBlockheightExceededError"),
        ),
        getSignatureStatus: vi.fn().mockResolvedValue({
          context: { slot: 999 },
          value: { slot: 77, confirmations: 1, err: null, confirmationStatus: observed },
        }),
      });
      const result = await simulateOrSend({
        connection: conn,
        ix: dummyIx,
        signers: [Keypair.generate()],
        simulate: false,
      });
      expect(result.signature).toBe("fakeSig123");
      expect(result.err).not.toBeNull();
      expect(result.err).toContain(observed);
      expect(result.err).toContain("finalized");
      // Still the real landing slot, not the RPC head slot.
      expect(result.slot).toBe(77);
    },
  );

  // The deprecated Commitment aliases must bucket exactly as @solana/web3.js
  // buckets them (lib/index.cjs.js:6602-6614, :6799-6812). An earlier revision put
  // single/singleGossip in the PROCESSED bucket, so asking for singleGossip and
  // observing only `processed` reported the tx as settled — the very bug this
  // gate exists to stop.
  it.each(["single", "singleGossip"] as const)(
    'treats "%s" as confirmed-strength, so a merely-processed status is NOT settled',
    async (alias) => {
      const conn = makeMockConnection({
        confirmTransaction: vi.fn().mockRejectedValue(
          new Error("TransactionExpiredBlockheightExceededError"),
        ),
        getSignatureStatus: vi.fn().mockResolvedValue({
          context: { slot: 999 },
          value: { slot: 77, confirmations: 1, err: null, confirmationStatus: "processed" },
        }),
      });
      const result = await simulateOrSend({
        connection: conn,
        ix: dummyIx,
        signers: [Keypair.generate()],
        simulate: false,
        commitment: alias,
      });
      expect(result.err).not.toBeNull();
      expect(result.err).toContain("processed");
    },
  );

  it.each(["single", "singleGossip"] as const)(
    'treats "%s" as satisfied by a confirmed status',
    async (alias) => {
      const conn = makeMockConnection({
        confirmTransaction: vi.fn().mockRejectedValue(
          new Error("TransactionExpiredBlockheightExceededError"),
        ),
        getSignatureStatus: vi.fn().mockResolvedValue({
          context: { slot: 999 },
          value: { slot: 77, confirmations: 1, err: null, confirmationStatus: "confirmed" },
        }),
      });
      const result = await simulateOrSend({
        connection: conn,
        ix: dummyIx,
        signers: [Keypair.generate()],
        simulate: false,
        commitment: alias,
      });
      expect(result.err).toBeNull();
    },
  );

  it.each(["max", "root"] as const)(
    'treats "%s" as finalized-strength',
    async (alias) => {
      const conn = makeMockConnection({
        confirmTransaction: vi.fn().mockRejectedValue(
          new Error("TransactionExpiredBlockheightExceededError"),
        ),
        getSignatureStatus: vi.fn().mockResolvedValue({
          context: { slot: 999 },
          value: { slot: 77, confirmations: 1, err: null, confirmationStatus: "confirmed" },
        }),
      });
      const result = await simulateOrSend({
        connection: conn,
        ix: dummyIx,
        signers: [Keypair.generate()],
        simulate: false,
        commitment: alias,
      });
      expect(result.err).not.toBeNull();
    },
  );

  it("honours an explicitly weaker commitment in the timeout fallback", async () => {
    const conn = makeMockConnection({
      confirmTransaction: vi.fn().mockRejectedValue(
        new Error("TransactionExpiredBlockheightExceededError"),
      ),
      getSignatureStatus: vi.fn().mockResolvedValue({
        context: { slot: 999 },
        value: { slot: 77, confirmations: 1, err: null, confirmationStatus: "confirmed" },
      }),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: false,
      commitment: "confirmed",
    });
    expect(result.signature).toBe("fakeSig123");
    expect(result.err).toBeNull();
  });

  it("reports the transaction's landing slot, not the RPC head slot, when getTransaction is unavailable", async () => {
    const conn = makeMockConnection({
      confirmTransaction: vi.fn().mockRejectedValue(
        new Error("TransactionExpiredBlockheightExceededError"),
      ),
      getSignatureStatus: vi.fn().mockResolvedValue({
        // context.slot (the RPC head) deliberately differs from value.slot
        // (where the tx actually landed) so the assertion can tell them apart.
        context: { slot: 999 },
        value: { slot: 77, confirmations: null, err: null, confirmationStatus: "finalized" },
      }),
      getTransaction: vi.fn().mockResolvedValue(null),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: false,
    });
    expect(result.slot).toBe(77);
    expect(result.err).toBeNull();
  });

  it("returns the real signature with an explicit unknown-status message when confirmTransaction times out and status lookup can't confirm it landed", async () => {
    const conn = makeMockConnection({
      confirmTransaction: vi.fn().mockRejectedValue(
        new Error("TransactionExpiredBlockheightExceededError"),
      ),
      getSignatureStatus: vi.fn().mockResolvedValue({ context: { slot: 0 }, value: null }),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: false,
    });
    // The real signature must never be discarded just because confirmation timed out.
    expect(result.signature).toBe("fakeSig123");
    expect(result.err).toContain("fakeSig123");
  });

  it("parses on-chain error from simulation logs", async () => {
    const conn = makeMockConnection({
      simulateTransaction: vi.fn().mockResolvedValue({
        context: { slot: 10 },
        value: {
          err: { InstructionError: [0, { Custom: 1 }] },
          logs: [
            "Program log: custom program error: 0x1",
          ],
          unitsConsumed: 50,
        },
      }),
    });
    const result = await simulateOrSend({
      connection: conn,
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: true,
    });
    expect(result.err).toContain("0x1");
    expect(result.slot).toBe(10);
  });
});

describe("heap frame (#176)", () => {
  function captureTx() {
    let captured: { instructions: TransactionInstruction[] } | undefined;
    const conn = makeMockConnection({
      simulateTransaction: vi.fn().mockImplementation((tx: { instructions: TransactionInstruction[] }) => {
        captured = tx;
        return Promise.resolve({ context: { slot: 42 }, value: { err: null, logs: [], unitsConsumed: 0 } });
      }),
    });
    return { conn, get: () => captured };
  }
  // ComputeBudget RequestHeapFrame is instruction index 1.
  const heapIx = (tx: { instructions: TransactionInstruction[] } | undefined) =>
    tx?.instructions.find(
      (i) => i.programId.equals(ComputeBudgetProgram.programId) && i.data[0] === 1,
    );

  it("requests a 128KB heap frame by default (v17 wrapper requirement)", async () => {
    const { conn, get } = captureTx();
    await simulateOrSend({ connection: conn, ix: dummyIx, signers: [Keypair.generate()], simulate: true });
    const hf = heapIx(get());
    expect(hf).toBeDefined();
    const bytes = new DataView(hf!.data.buffer, hf!.data.byteOffset + 1, 4).getUint32(0, true);
    expect(bytes).toBe(128 * 1024);
  });

  it("omits the heap frame when heapFrameBytes is 0 (non-wrapper txs)", async () => {
    const { conn, get } = captureTx();
    await simulateOrSend({
      connection: conn, ix: dummyIx, signers: [Keypair.generate()], simulate: true, heapFrameBytes: 0,
    });
    expect(heapIx(get())).toBeUndefined();
  });

  it("rejects an invalid heapFrameBytes (not a multiple of 1024 / out of range)", async () => {
    const conn = makeMockConnection();
    await expect(
      simulateOrSend({
        connection: conn, ix: dummyIx, signers: [Keypair.generate()], simulate: true, heapFrameBytes: 1000,
      }),
    ).rejects.toThrow(/heapFrameBytes/);
  });
});

describe("buildIx", () => {
  it("creates TransactionInstruction with correct fields", () => {
    const programId = PublicKey.unique();
    const data = new Uint8Array([1, 2, 3]);
    const ix = buildIx({ programId, keys: [], data });
    expect(ix.programId.equals(programId)).toBe(true);
    expect(ix.keys).toEqual([]);
    expect(ix.data.length).toBe(3);
  });
});

describe("formatResult", () => {
  const okResult: TxResult = {
    signature: "abc123",
    slot: 99,
    err: null,
    logs: ["Program log: ok"],
  };

  const errResult: TxResult = {
    signature: "",
    slot: 0,
    err: "timeout",
    logs: [],
  };

  it("formats successful result in text mode", () => {
    const text = formatResult(okResult, false);
    expect(text).toContain("Signature: abc123");
    expect(text).toContain("Slot: 99");
    expect(text).toContain("explorer.solana.com");
  });

  it("formats error result in text mode", () => {
    const text = formatResult(errResult, false);
    expect(text).toContain("Error: timeout");
  });

  it("formats result in JSON mode", () => {
    const json = formatResult(okResult, true);
    const parsed = JSON.parse(json);
    expect(parsed.signature).toBe("abc123");
    expect(parsed.slot).toBe(99);
  });

  it("does not show explorer link for simulated results", () => {
    const simResult: TxResult = { ...okResult, signature: "(simulated)" };
    const text = formatResult(simResult, false);
    expect(text).not.toContain("explorer");
  });
});

// `tx-v1-devnet.json`: one version 1 answer of getTransaction and the refusal for a lower maximum (-32015), recorded on devnet.
describe("reading back a version 1 transaction", () => {
  const node = new Connection("http://127.0.0.1:1", {
    fetch: (async (_url: unknown, init: { body: string }) => {
      const { id, params } = JSON.parse(init.body);
      const max = params[1].maxSupportedTransactionVersion;
      const body = max >= 1 ? { result: recorded.result } : { error: recorded.refusedAt0 };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, ...body }), { status: 200 });
    }) as never,
  });
  const send = (overrides: Record<string, unknown> = {}) =>
    simulateOrSend({
      connection: makeMockConnection({ getTransaction: node.getTransaction.bind(node), ...overrides }),
      ix: dummyIx,
      signers: [Keypair.generate()],
      simulate: false,
    });

  it("gives its slot and logs after the confirmation", async () => {
    const result = await send();
    expect(result.err).toBeNull();
    expect(result.slot).toBe(recorded.result.slot);
    expect(result.logs).toEqual(recorded.result.meta.logMessages);
  });

  it("gives them too when only the status says that it landed", async () => {
    const result = await send({
      confirmTransaction: vi.fn().mockRejectedValue(new Error("TransactionExpiredBlockheightExceededError")),
      getSignatureStatus: vi.fn().mockResolvedValue({
        context: { slot: 999 },
        value: { slot: recorded.result.slot, confirmations: null, err: null, confirmationStatus: "finalized" },
      }),
    });
    expect(result.err).toBeNull();
    expect(result.logs).toEqual(recorded.result.meta.logMessages);
  });
});
