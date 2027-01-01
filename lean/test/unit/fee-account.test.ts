/** Which account takes the creator's part, held against the program's rule (Launcher.lean `checkDestTok`). No programs here: e2e/payout-account.test.ts pays on them. */
import { describe, expect, it, vi } from "vitest";
import { Connection, PublicKey, SystemInstruction, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { OTHER_FEE_ACCOUNTS, canTakeFees, creatorFeeAccount } from "../../src/companions/public/launcher.js";

const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, () => n));
const payer = key(1), creator = key(2), mint = key(3), stranger = key(4), RENT = 2_039_280;
const usual = getAssociatedTokenAddressSync(mint, creator, true);
/** the first further account of `payer` for `creator`: the app and the keeper hold the same address against their own code */
const FIRST = "AZTB3TkcS757WN7yefE5oA9dBp2TonmP6FJnK2P2VZMk";
type A = { owner: PublicKey; data: Buffer; lamports: number };
const token = (owner = creator, state = 1, of = mint): A => { const data = Buffer.alloc(165); of.toBuffer().copy(data, 0); owner.toBuffer().copy(data, 32); data[108] = state; return { owner: TOKEN_PROGRAM_ID, data, lamports: RENT }; };
const sol = (lamports: number): A => ({ owner: SystemProgram.programId, data: Buffer.alloc(0), lamports });
const chain = (at: Record<string, A>) => ({
  getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => (at[k.toBase58()] ?? null) as never), getMinimumBalanceForRentExemption: async () => RENT,
  // the token accounts that the node lists for an owner
  getTokenAccountsByOwner: async (owner: PublicKey) => ({ value: Object.entries(at).filter(([, a]) => a.owner.equals(TOKEN_PROGRAM_ID) && a.data.subarray(32, 64).equals(owner.toBuffer())).map(([k, account]) => ({ pubkey: new PublicKey(k), account })) }) as never,
});
const further = async () => Promise.all(Array.from({ length: OTHER_FEE_ACCOUNTS }, (_, i) => PublicKey.createWithSeed(payer, `fees${i}:${creator.toBase58()}`.slice(0, 32), TOKEN_PROGRAM_ID)));
const ask = (at: Record<string, A>) => creatorFeeAccount(chain(at), { payer, creator, mint });

/** a real `Connection` whose node answers what a test says: what web3.js itself lets through */
function node(at: Record<string, A>): Connection {
  const value = (a?: A) => (a ? { lamports: a.lamports, owner: a.owner.toBase58(), data: [a.data.toString("base64"), "base64"], executable: false, rentEpoch: 0 } : null);
  const fetch = async (_: unknown, init?: { body?: unknown }) => {
    const { id, method, params } = JSON.parse(String(init!.body)) as { id: string; method: string; params: [string[]] };
    const result = method === "getMinimumBalanceForRentExemption" ? RENT : { context: { slot: 1 }, value: method === "getMultipleAccounts" ? params[0].map((k) => value(at[k])) : [] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return new Connection("http://node.invalid", { fetch: fetch as never });
}

describe("canTakeFees", () => {
  it("a token account of this mint and this owner that is not frozen, and nothing else", () => {
    expect(canTakeFees(token(), mint, creator)).toBe(true);
    for (const a of [null, undefined, token(stranger), token(creator, 2), token(creator, 0), token(creator, 1, stranger), sol(RENT), { ...token(), owner: stranger }, { ...token(), data: token().data.subarray(0, 164) }]) expect(canTakeFees(a, mint, creator)).toBe(false);
  });
});

describe("creatorFeeAccount", () => {
  it("the usual account when it can take them, and made first when it is not there", async () => {
    // also when it is there: the instruction does nothing then, and makes it again when the creator closed it after the read
    for (const at of [{ [usual.toBase58()]: token() }, {}, { [usual.toBase58()]: sol(1) }] as Record<string, A>[]) { const r = (await ask(at))!; expect(r.account).toEqual(usual); expect(r.once).toBeUndefined(); expect(r.setup).toHaveLength(1); expect(r.setup[0]!.keys[1]!.pubkey).toEqual(usual); }
  });
  it.each([["belongs to somebody else", token(stranger)], ["is frozen", token(creator, 2)]])("the usual account %s: a further one of the creator's is made", async (_, spoiled) => {
    const [first] = await further(), r = (await ask({ [usual.toBase58()]: spoiled }))!;
    expect(first!.toBase58()).toBe(FIRST);
    expect([r.account, r.once]).toEqual([first, first]); expect(r.setup).toHaveLength(3);
    const [pays, makes, init] = r.setup;
    expect(SystemInstruction.decodeTransfer(pays!)).toMatchObject({ fromPubkey: payer, toPubkey: first, lamports: BigInt(RENT) });
    expect(SystemInstruction.decodeAllocateWithSeed(makes!)).toMatchObject({ accountPubkey: first, basePubkey: payer, space: 165, programId: TOKEN_PROGRAM_ID });
    expect(init!.keys.map((k) => k.pubkey)).toEqual([first, mint]); expect(new PublicKey(init!.data.subarray(1))).toEqual(creator);
  });
  it("an account of the creator's that takes them already is used, whoever made it: the fullest, and none is made", async () => {
    const holding = (n: bigint, a = token()): A => { a.data.writeBigUInt64LE(n, 64); return a; };
    const at = { [usual.toBase58()]: token(stranger), [key(20).toBase58()]: holding(5n), [key(21).toBase58()]: holding(9n), [key(22).toBase58()]: holding(100n, token(creator, 2)), [key(23).toBase58()]: holding(100n, token(creator, 1, stranger)) };
    expect(await ask(at)).toEqual({ account: key(21), setup: [] });
  });
  it("one that a stranger may close is not taken; one that only the creator may close is", async () => {
    const closer = (who: PublicKey): A => { const a = token(); a.data.writeUInt32LE(1, 129); who.toBuffer().copy(a.data, 133); a.data.writeBigUInt64LE(100n, 64); return a; };
    const at = { [usual.toBase58()]: token(stranger), [key(20).toBase58()]: closer(stranger) };
    expect((await ask(at))!.account.toBase58()).toBe(FIRST);
    expect(await ask({ ...at, [key(21).toBase58()]: closer(creator) })).toEqual({ account: key(21), setup: [] });
  });
  it("a node that does not list them: a further one is made as before", async () => {
    const c = { ...chain({ [usual.toBase58()]: token(stranger), [key(20).toBase58()]: token() }), getTokenAccountsByOwner: async () => { throw new Error("method not found"); } };
    expect((await creatorFeeAccount(c, { payer, creator, mint }))!.account.toBase58()).toBe(FIRST);
  });
  it("a node that names far more than the known rent moves nothing: the call is refused", async () => {
    const c = { ...chain({ [usual.toBase58()]: token(stranger) }), getMinimumBalanceForRentExemption: async () => 5_000_000_000 };
    await expect(creatorFeeAccount(c, { payer, creator, mint })).rejects.toThrow(/ask another node/);
  });
  it("through a real Connection: the missing rent is sent, and a balance below nothing is refused, not added to it", async () => {
    const [first] = await further(), spoiled = { [usual.toBase58()]: token(stranger) };
    const honest = (await creatorFeeAccount(node({ ...spoiled, [first!.toBase58()]: sol(7) }), { payer, creator, mint }))!;
    expect(SystemInstruction.decodeTransfer(honest.setup[0]!).lamports).toBe(BigInt(RENT - 7));
    await expect(creatorFeeAccount(node({ ...spoiled, [first!.toBase58()]: sol(-5_000_000_000) }), { payer, creator, mint })).rejects.toThrow(/ask another node/);
  });
  it("a list of accounts that never comes holds up nothing", async () => {
    vi.useFakeTimers();
    try {
      const c = { ...chain({ [usual.toBase58()]: token(stranger) }), getTokenAccountsByOwner: () => new Promise<never>(() => {}) };
      const r = creatorFeeAccount(c, { payer, creator, mint }); await vi.advanceTimersByTimeAsync(5_000);
      expect((await r)!.account.toBase58()).toBe(FIRST);
    } finally { vi.useRealTimers(); }
  });
  it.each<[string, () => Promise<number>]>([["says 0", async (): Promise<number> => 0], ["answers with an error", async (): Promise<number> => { throw new Error("429"); }], ["does not answer", (): Promise<number> => new Promise<number>(() => {})]])("a node that %s when asked for the rent: the account is funded at the known price", async (_, rent) => {
    vi.useFakeTimers();
    try {
      const c = { ...chain({ [usual.toBase58()]: token(stranger) }), getMinimumBalanceForRentExemption: rent };
      const r = creatorFeeAccount(c, { payer, creator, mint }); r.catch(() => {});
      await vi.advanceTimersByTimeAsync(5_000);
      const got = await Promise.race([r, Promise.resolve("still waiting" as const)]);
      expect(got).not.toBe("still waiting");
      expect(SystemInstruction.decodeTransfer((await r)!.setup[0]!).lamports).toBe(BigInt(RENT));
    } finally { vi.useRealTimers(); }
  });
  it.each([["the usual account", 1], ["the further accounts", 2]] as const)("a node that does not answer for %s: the call ends", async (_, n) => {
    vi.useFakeTimers();
    try {
      const c = chain({ [usual.toBase58()]: token(stranger) });
      let asked = 0;
      const silent = { ...c, getMultipleAccountsInfo: (ks: PublicKey[]): Promise<never[]> => (++asked === n ? new Promise<never>(() => {}) : c.getMultipleAccountsInfo(ks)) };
      let end = "still waiting";
      creatorFeeAccount(silent, { payer, creator, mint }).then(() => { end = "answered"; }, (e: Error) => { end = e.message; });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(end).toMatch(/has not answered/);
    } finally { vi.useRealTimers(); }
  });
  it("only the rent that is missing is sent", async () => {
    const [first] = await further(), spoiled = { [usual.toBase58()]: token(stranger) };
    expect(SystemInstruction.decodeTransfer((await ask({ ...spoiled, [first!.toBase58()]: sol(RENT - 7) }))!.setup[0]!).lamports).toBe(7n);
    expect((await ask({ ...spoiled, [first!.toBase58()]: sol(RENT) }))!.setup).toHaveLength(2);
  });
  it("a further one that is there is used before any is made; one handed on leads to the next; after the last there is none", async () => {
    const l = await further(), at: Record<string, A> = { [usual.toBase58()]: token(stranger) };
    expect(await ask({ ...at, [l[2]!.toBase58()]: token() })).toEqual({ account: l[2], setup: [] });
    expect((await ask({ ...at, [l[0]!.toBase58()]: token(stranger) }))!.account).toEqual(l[1]);
    for (const k of l) at[k.toBase58()] = token(stranger);
    expect(await ask(at)).toBeNull();
  });
});
