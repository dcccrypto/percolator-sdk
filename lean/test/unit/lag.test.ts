/** Nothing that is read is older than an own transaction, also when a node behind the RPC address lags. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import { LeanClient, discoverPortfolios, noOlderThan, readTogether, sendIxs } from "../../src/index.js";
import { recordsOf } from "../../src/companions/records.js";

const key = () => Keypair.generate().publicKey, clock = (slot: number) => { const data = Buffer.alloc(40); data.writeBigUInt64LE(BigInt(slot)); return { data, owner: PublicKey.default, lamports: 1 }; };
/** answers with the slots of `at`, one after the other */
const node = (at: number[]) => {
  const lists: unknown[] = [], next = () => (at.length > 1 ? at.shift()! : at[0]);
  return { lists, conn: {
    getMultipleAccountsInfo: async (k: PublicKey[]) => { const c = clock(next()); return k.map((_, i) => (i === k.length - 1 ? c : null)); },
    getProgramAccounts: async (_: PublicKey, o: { minContextSlot?: number }) => { lists.push(o.minContextSlot); if (next() < (o.minContextSlot ?? 0)) throw Object.assign(new Error("failed to get accounts"), { code: -32016 }); return []; },
    getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 1 }), sendRawTransaction: async () => "sig", confirmTransaction: async () => ({ context: { slot: 100 }, value: { err: null } }),
  } as unknown as Connection };
};
describe("a node that lags", () => {
  it("accounts: asked again until the answer is not older than the transaction", async () => {
    const { conn } = node([90, 99, 100]), me = Keypair.generate();
    expect((await readTogether(node([90]).conn, [key()])).slot).toBe(90n); // nothing sent: any state is a state
    await sendIxs(conn, me, [SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: key(), lamports: 1 })]);
    expect((await readTogether(conn, [key()])).slot).toBe(100n);
  });
  it("the slot too", async () => {
    const { conn } = node([90, 100]); noOlderThan(conn, 100n);
    expect(await new LeanClient(conn, { programs: {} } as never).getSlot()).toBe(100n);
  });
  it("lists: the node is told the slot, and asked again when it is behind", async () => {
    for (const list of [(c: Connection) => discoverPortfolios(c, key()), (c: Connection) => recordsOf(c, key(), key())]) {
      const { conn, lists } = node([90, 100]); noOlderThan(conn, 100n); noOlderThan(conn, 50n);
      expect(await list(conn)).toEqual([]); expect(lists).toEqual([100, 100]);
    }
  });
  it("any other refusal of a list is not asked again; a node that stays behind ends in an error", async () => {
    const { conn } = node([90]); noOlderThan(conn, 100n); let n = 0;
    await expect(discoverPortfolios(Object.assign(conn, { getProgramAccounts: async () => { n++; throw new Error("too many requests"); } }) as Connection, key())).rejects.toThrow(/too many/); expect(n).toBe(1);
    vi.useFakeTimers();
    try { const bad = expect(readTogether(conn, [key()])).rejects.toThrow(/the node is behind: it answers for slot 90/); await vi.runAllTimersAsync(); await bad; } finally { vi.useRealTimers(); }
  });
});
