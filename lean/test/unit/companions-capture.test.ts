import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { revive, ReplayConnection } from "../helpers/companions.js";

// The capture tool (scripts/companions-capture) must record what the e2e builds through ASYNC builders (custody.transferPinnedNow) and through builders that return
// `{ ix, ... }` (btranche.stakerDeposit(...).ix); a tool that silently skips them makes a covered instruction look unbuilt.
const SCRIPTS = new URL("../../scripts/companions-capture/", import.meta.url);
const prog = Keypair.generate().publicKey, acct = Keypair.generate().publicKey;
const ix = (b: number) => new TransactionInstruction({ programId: prog, keys: [{ pubkey: acct, isSigner: false, isWritable: true }], data: Buffer.from([b]) });

describe("companions-capture tooling", () => {
  it("instrument.mjs wraps exported async builders as well as sync ones", () => {
    const snap = mkdtempSync(join(tmpdir(), "cap-instr-"));
    mkdirSync(join(snap, "client"));
    writeFileSync(join(snap, "client/custody.ts"), "export function a(x: number) { return x; }\nexport async function b(x: number) { return x; }\nexport const c = (x: number) => x;\n");
    execFileSync("node", [new URL("instrument.mjs", SCRIPTS).pathname, snap], { stdio: "pipe" });
    const out = readFileSync(join(snap, "client/custody.ts"), "utf8");
    expect(out).toContain("async function b(");
    for (const n of ["a", "b", "c"]) expect(out).toContain(`export { __w_${n} as ${n} };`);
    expect(out).not.toMatch(/^export (async )?function/m);
  });

  it("the preload records sync, async and { ix } results, with the RPC reads of an async builder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cap-rec-"));
    process.env.CAPTURE_DIR = dir;
    await import(pathToFileURL(new URL("capture-preload.mjs", SCRIPTS).pathname).href);
    const wrap = (globalThis as unknown as { __cap_wrap: (m: string, n: string, f: unknown) => (...a: unknown[]) => unknown }).__cap_wrap;
    const conn = new Connection("http://127.0.0.1:1");
    (conn as unknown as { getAccountInfo: unknown }).getAccountInfo = async () => ({ data: Buffer.from([1, 2, 3]), owner: prog, lamports: 5, executable: false });
    const sync = wrap("m", "syncB", (n: number) => ix(n));
    const asyncB = wrap("m", "asyncB", async (c: Connection, k: PublicKey) => { await c.getAccountInfo(k, "confirmed"); return ix(2); });
    const obj = wrap("m", "objB", (n: number) => ({ ix: ix(n), extra: 1 }));
    const none = wrap("m", "noIx", () => ({ a: 1 }));
    expect(sync(1)).toBeTruthy();
    expect(await asyncB(conn, acct)).toBeTruthy();
    expect((obj(3) as { extra: number }).extra).toBe(1);
    none();
    const rows = readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(rows.map((r) => r.fn)).toEqual(["syncB", "asyncB", "objB"]);
    expect(rows.map((r) => r.result.data)).toEqual(["01", "02", "03"]);
    const reads = rows[1].args[0].__conn;
    expect(reads).toHaveLength(1);
    expect(reads[0].m).toBe("getAccountInfo");
    // the golden test replays the async call against exactly these reads
    const rc = revive(rows[1].args[0]) as ReplayConnection;
    const info = await (rc as unknown as Connection).getAccountInfo(acct, "confirmed");
    expect(Buffer.from(info!.data)).toEqual(Buffer.from([1, 2, 3]));
    await expect((rc as unknown as Connection).getAccountInfo(acct, "confirmed")).rejects.toThrow(/unexpected RPC read/);
  });
});
