/**
 * J-20261210-SDK-BUG-ATOMICREADTOKENOWNER: what the one-slot quote helpers accept as account input.
 *
 * Lead 1: `fetchStakeWithdrawQuoteV5` read the user LP amount from ANY account of >= 72 bytes (owner and mint unchecked),
 *         so a wrong-mint token account, a mint, or a System-owned blob priced a `maxLpNow` the program would never burn.
 * Lead 2: the non-bound Earn path learns `domain` from a first registry read; a domain change before the one-slot read
 *         must be refused, not priced on the old domain's ledgers.
 * Lead 3: null vs zero-length vs System-owned accounts.
 *
 * Mocked connection only (no RPC): each world maps a key to `{ data, owner }`, served at one slot per call.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import * as SDK from "../src/index.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../src/solana/spl-token-lite.js";
import { stampHeader } from "./helpers/stamp.js";

type Acct = { data: Uint8Array; owner: PublicKey };
type World = Map<string, Acct>;
class SlotConnection {
  calls: { slot: number; keys: string[] }[] = [];
  private i = 0;
  constructor(private readonly worlds: Map<number, World>, private readonly schedule: number[]) {}
  async getMultipleAccountsInfoAndContext(pks: PublicKey[]) {
    const s = this.schedule[Math.min(this.i++, this.schedule.length - 1)]!;
    this.calls.push({ slot: s, keys: pks.map((p) => p.toBase58()) });
    const w = this.worlds.get(s)!;
    return {
      context: { slot: s },
      value: pks.map((p) => {
        const a = w.get(p.toBase58());
        return a ? { data: Buffer.from(a.data), owner: a.owner, lamports: 1, executable: false, rentEpoch: 0 } : null;
      }),
    };
  }
}
const N = 1_000, K = 1_002;
const u64 = (b: Uint8Array, o: number, v: bigint) => new DataView(b.buffer, b.byteOffset, b.byteLength).setBigUint64(o, v, true);
const u128 = (b: Uint8Array, o: number, v: bigint) => { u64(b, o, v & ((1n << 64n) - 1n)); u64(b, o + 8, v >> 64n); };
const header = (len: number, kind: number) => { const b = new Uint8Array(len); u64(b, 0, 0x5045_5243_5631_3600n); new DataView(b.buffer).setUint16(8, 19, true); b[10] = kind; return b; };
/** SPL token account: mint @0, owner @32, amount @64, state @108 (1 = initialized). */
const tokenAcct = (mint: PublicKey, amount: bigint, len = 165) => { const b = new Uint8Array(len); b.set(mint.toBytes(), 0); u64(b, 64, amount); b[108] = 1; return b; };
const tok = (data: Uint8Array, owner = TOKEN_PROGRAM_ID): Acct => ({ data, owner });

// ------------------------------------------------------------------------------------------------------------------
describe("lead 1 + 3: fetchStakeWithdrawQuoteV5 user LP account", () => {
  const LP_MINT = Keypair.generate().publicKey;
  const OTHER_MINT = Keypair.generate().publicKey;
  const k = { pool: Keypair.generate().publicKey, insuranceUnits: Keypair.generate().publicKey, vault: Keypair.generate().publicKey, userLp: Keypair.generate().publicKey };
  // 20M deposited, 20M LP supply, nothing deployed: 1 LP = 1 atom, everything liquid.
  const pool = () => {
    const d = new Uint8Array(SDK.STAKE_POOL_SIZE_V5);
    d.set(Buffer.from("SPOOL_V1"), 320); d[328] = 5; d[408] = 1;
    u64(d, 168, 20_000_000n); u64(d, 176, 20_000_000n);
    d.set(LP_MINT.toBytes(), 104);
    d.set(k.vault.toBytes(), SDK.STAKE_POOL_FIELD_OFF_V5.vault);
    return d;
  };
  const units = () => { const d = header(208, 13); d.fill(7, 16, 48); u128(d, 48, 40_000_000n); u128(d, 80, 40_000_000n); u128(d, 112, 40_000_000n); u128(d, 128, 40_000_000n); d[152] = 1; return d; };
  const STAKE_PROGRAM = Keypair.generate().publicKey;
  const WRAPPER = Keypair.generate().publicKey;
  const base = (): [string, Acct][] => [
    [k.pool.toBase58(), { data: pool(), owner: STAKE_PROGRAM }],
    [k.insuranceUnits.toBase58(), { data: units(), owner: WRAPPER }],
    [k.vault.toBase58(), tok(tokenAcct(Keypair.generate().publicKey, 20_000_000n))],
  ];
  const quote = (userLp: Acct | null) => {
    const w: World = new Map(base());
    if (userLp) w.set(k.userLp.toBase58(), userLp);
    return SDK.fetchStakeWithdrawQuoteV5(new SlotConnection(new Map([[N, w]]), [N]), k);
  };

  it("control: a real LP token account (classic or Token-2022) is priced", async () => {
    expect((await quote(tok(tokenAcct(LP_MINT, 5_000_000n))))!.maxLpNow).toBe(5_000_000n);
    expect((await quote(tok(tokenAcct(LP_MINT, 5_000_000n, 170), TOKEN_2022_PROGRAM_ID)))!.maxLpNow).toBe(5_000_000n);
  });

  it("refuses a token account of another mint (base: prices its 9M as LP)", async () => {
    await expect(quote(tok(tokenAcct(OTHER_MINT, 9_000_000n)))).rejects.toThrow(/user LP.*mint/);
  });

  it("refuses an account not owned by a token program (base: prices a System-owned 165 B blob as 9M LP)", async () => {
    await expect(quote({ data: tokenAcct(LP_MINT, 9_000_000n), owner: SystemProgram.programId })).rejects.toThrow(/user LP.*owned by/);
    await expect(quote({ data: tokenAcct(LP_MINT, 9_000_000n), owner: STAKE_PROGRAM })).rejects.toThrow(/user LP.*owned by/);
  });

  it("refuses a token-program account shorter than a token account, e.g. the LP mint itself (base: reads 82 B mint bytes 64..72 as LP)", async () => {
    const mint = new Uint8Array(82); mint.fill(0xab, 46 + 4, 82); // freeze authority bytes land on 64..72
    await expect(quote(tok(mint))).rejects.toThrow(/user LP.*not a token account/);
  });

  it("lead 3: missing (null) and a lamports-only System account both read as 0 LP (base: the 0-byte account throws)", async () => {
    expect((await quote(null))!.maxLpNow).toBe(0n);
    // A closed LP account that someone sent lamports to: exists, System-owned, no data. The program sees no LP there.
    const q = (await quote({ data: new Uint8Array(0), owner: SystemProgram.programId }))!;
    expect([q.userLp, q.maxLpNow, q.redeemable]).toEqual([0n, 0n, 0n]);
  });

  it("lead 3: a zero-length pool / units / vault is refused, not read as zeros (holds on base)", async () => {
    for (const [key, re] of [[k.pool, /decodeStakePoolV5: data too short/], [k.insuranceUnits, /./], [k.vault, /pool vault: not a token account/]] as const) {
      const w: World = new Map(base());
      w.set(k.userLp.toBase58(), tok(tokenAcct(LP_MINT, 1n)));
      w.set(key.toBase58(), { data: new Uint8Array(0), owner: SystemProgram.programId });
      await expect(SDK.fetchStakeWithdrawQuoteV5(new SlotConnection(new Map([[N, w]]), [N]), k)).rejects.toThrow(re);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------
describe("lead 2: fetchNonboundVaultPricingP2b refuses a domain change between the registry pre-read and the one-slot read", () => {
  const FX = JSON.parse(readFileSync(new URL("./fixtures/v22-q7-devnet-2026-10-12.json", import.meta.url), "utf8")) as { market: string; accounts: { market: string } };
  const MARKET = new PublicKey(FX.market);
  const MARKET_BYTES = new Uint8Array(Buffer.from(FX.accounts.market, "base64"));
  const PROGRAM_ID = new PublicKey(SDK.PROGRAM_IDS_DEVNET_V22.percolator);
  const [REG] = SDK.deriveLpVaultRegistry(PROGRAM_ID, MARKET);
  const registry = (domain: number) => {
    const d = stampHeader(new Uint8Array(176), 5, 19);
    d.set(MARKET.toBytes(), 16); d.fill(4, 48, 80);
    u128(d, 16 + 64, 1_000n);
    new DataView(d.buffer).setUint16(16 + 132, domain, true);
    d[16 + 135] = 1;
    return d;
  };
  const w = (domain: number): World => new Map([[MARKET.toBase58(), { data: MARKET_BYTES, owner: PROGRAM_ID }], [REG.toBase58(), { data: registry(domain), owner: PROGRAM_ID }]]);

  it("pre-read sees domain 0, the one-slot read sees domain 2: throws (fetchNonboundVaultPricingP2b domain re-check), never prices domain 0's ledgers", async () => {
    const conn = new SlotConnection(new Map([[N, w(0)], [K, w(2)]]), [N, K]);
    await expect(SDK.fetchNonboundVaultPricingP2b(conn, PROGRAM_ID, MARKET)).rejects.toThrow(/registry domain 2 != expected 0/);
    // The second read fetched domain 0's ledgers (keys 3, 4) and was refused because the registry in that same slot disagrees.
    expect(conn.calls.map((c) => c.slot)).toEqual([N, K]);
    expect(conn.calls[1]!.keys.slice(2)).toEqual([0, 1].map((d) => SDK.deriveLpBackingLedger(PROGRAM_ID, MARKET, d)[0].toBase58()));
  });

  it("registry closed between the two reads: throws, not priced", async () => {
    const gone: World = new Map([[MARKET.toBase58(), { data: MARKET_BYTES, owner: PROGRAM_ID }]]);
    const conn = new SlotConnection(new Map([[N, w(0)], [K, gone]]), [N, K]);
    await expect(SDK.fetchNonboundVaultPricingP2b(conn, PROGRAM_ID, MARKET)).rejects.toThrow(/LP-vault registry account .* does not exist/);
  });

  it("same domain in both reads prices from the second slot (control)", async () => {
    const p = await SDK.fetchNonboundVaultPricingP2b(new SlotConnection(new Map([[N, w(0)], [K, w(0)]]), [N, K]), PROGRAM_ID, MARKET);
    expect([p.slot, p.domain]).toEqual([K, 0]);
  });
});
