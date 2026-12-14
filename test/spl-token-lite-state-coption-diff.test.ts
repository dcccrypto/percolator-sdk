/**
 * Named-edge differential: src/solana/spl-token-lite.ts vs @solana/spl-token@0.4.14 (devDependency)
 * for the token-account fields a deposit / withdrawal balance read depends on.
 *
 * Every input is built with spl-token's own encoders (AccountLayout.encode, MintLayout.encode), so
 * the bytes are what spl-token itself writes for that struct. Each case runs both decoders and
 * compares throw vs no-throw (error name + message) and, when both decode, every Account field.
 *
 * Cases (the gap left by the parity, fuzz-diff, devnet-capture, prog-layout and T22-extension tests):
 *   - state byte 0 (Uninitialized), 1 (Initialized), 2 (Frozen) and out-of-enum 3 / 0x7f / 0xff;
 *   - delegate / closeAuthority COption tags 0, 1, 2, 0x100, 0x0100_0000, 0xffff_ffff, with a zero
 *     or non-zero key behind them, and tag 0 over a non-zero key (must read as null);
 *   - isNative COption with rent-exempt reserve 0, 2_039_280 (165-byte rent), u64 max, odd tags,
 *     and tag 0 over non-zero reserve bytes (must read isNative false / reserve null);
 *   - the same through getAccount / ata.fetchTokenAccount over a stub Connection;
 *   - a mint with mintAuthority None and supply 0 (plus freezeAuthority None/Some, initialized
 *     true/false): spl-token-lite has no mint decoder, and the SDK's only mint read is
 *     dex-oracle fetchMintDecimals (byte 44), so that is compared with spl getMint().decimals.
 *
 * Note (not a lite mismatch): spl-token's JS decoder itself reads any non-zero COption tag as Some
 * and any state other than 0/2 as "initialized, not frozen". The on-chain token program refuses
 * those bytes (COption tag must be 0/1, AccountState must be 0..2), so such an account can never
 * exist on chain. The test pins that lite matches spl-token exactly here too.
 */
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import type { AccountInfo, Connection } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import * as lite from "../src/solana/spl-token-lite.js";
import { fetchTokenAccount } from "../src/solana/ata.js";
import { fetchMintDecimals, SPL_MINT_DECIMALS_OFFSET } from "../src/solana/dex-oracle.js";

const key = (fill: number) => new PublicKey(Buffer.alloc(32, fill));
const ZERO_KEY = PublicKey.default;
const MINT = key(0x11);
const OWNER = key(0x22);
const DELEGATE = key(0x33);
const CLOSE = key(0x44);
const ADDR = key(0x55);
const U64_MAX = 0xffff_ffff_ffff_ffffn;
const RENT_165 = 2_039_280n;

type RawAccount = Parameters<typeof spl.AccountLayout.encode>[0];

function encodeAccount(over: Partial<Omit<RawAccount, "state">> & { state?: number }): Buffer {
  const raw = {
    mint: MINT,
    owner: OWNER,
    amount: 1_000_000n,
    delegateOption: 0,
    delegate: ZERO_KEY,
    state: spl.AccountState.Initialized,
    isNativeOption: 0,
    isNative: 0n,
    delegatedAmount: 0n,
    closeAuthorityOption: 0,
    closeAuthority: ZERO_KEY,
    ...over,
  } as RawAccount;
  const b = Buffer.alloc(spl.ACCOUNT_SIZE);
  spl.AccountLayout.encode(raw, b);
  return b;
}

const info = (data: Buffer, owner: PublicKey): AccountInfo<Buffer> => ({
  data,
  owner,
  lamports: 2_039_280,
  executable: false,
  rentEpoch: 0,
});

/** Plain comparable form of a decoded Account (PublicKey -> "pk:"+base58, Buffer -> "hex:"+hex, so a type change still differs). */
function norm(a: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(a).sort()) {
    const v = a[k];
    out[k] =
      v instanceof PublicKey ? `pk:${v.toBase58()}` : Buffer.isBuffer(v) ? `hex:${v.toString("hex")}` : v;
  }
  return out;
}

type Outcome = { ok: true; value: Record<string, unknown> } | { ok: false; name: string; message: string };
function run(f: () => unknown): Outcome {
  try {
    return { ok: true, value: norm(f() as Record<string, unknown>) };
  } catch (e) {
    const err = e as Error;
    return { ok: false, name: err.name, message: err.message };
  }
}
async function runAsync(f: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { ok: true, value: norm((await f()) as Record<string, unknown>) };
  } catch (e) {
    const err = e as Error;
    return { ok: false, name: err.name, message: err.message };
  }
}

interface Case {
  label: string;
  data: Buffer;
  /** Expected decoded flags from spl-token (pins the named semantics, not just equality). */
  expect?: Partial<Record<"isInitialized" | "isFrozen" | "isNative", boolean>>;
}

const STATES: Array<[string, number, boolean, boolean]> = [
  ["Uninitialized", spl.AccountState.Uninitialized, false, false],
  ["Initialized", spl.AccountState.Initialized, true, false],
  ["Frozen", spl.AccountState.Frozen, true, true],
  ["out-of-enum 3", 3, true, false],
  ["out-of-enum 0x7f", 0x7f, true, false],
  ["out-of-enum 0xff", 0xff, true, false],
  ["out-of-enum 4 (&3 == 0)", 4, true, false],
  ["out-of-enum 6 (&3 == 2)", 6, true, false],
  ["out-of-enum 0x82 (&3 == 2)", 0x82, true, false],
];
const TAGS = [0, 1, 2, 0x100, 0x0100_0000, 0xffff_ffff];

function cases(): Case[] {
  const out: Case[] = [];
  for (const [name, state, init, frozen] of STATES) {
    out.push({ label: `state ${name}`, data: encodeAccount({ state }), expect: { isInitialized: init, isFrozen: frozen } });
    // Frozen / uninitialized with a live delegate + native reserve: flags still come only from the state byte.
    out.push({
      label: `state ${name} + delegate + native + close`,
      data: encodeAccount({
        state,
        delegateOption: 1,
        delegate: DELEGATE,
        delegatedAmount: 500n,
        isNativeOption: 1,
        isNative: RENT_165,
        closeAuthorityOption: 1,
        closeAuthority: CLOSE,
      }),
      expect: { isInitialized: init, isFrozen: frozen, isNative: true },
    });
  }
  for (const tag of TAGS) {
    for (const [kname, k] of [["zero key", ZERO_KEY], ["non-zero key", DELEGATE]] as const) {
      out.push({ label: `delegate tag 0x${tag.toString(16)} ${kname}`, data: encodeAccount({ delegateOption: tag, delegate: k, delegatedAmount: 7n }) });
      out.push({ label: `closeAuthority tag 0x${tag.toString(16)} ${kname}`, data: encodeAccount({ closeAuthorityOption: tag, closeAuthority: k === DELEGATE ? CLOSE : k }) });
    }
    for (const reserve of [0n, 1n, RENT_165, U64_MAX]) {
      out.push({
        label: `isNative tag 0x${tag.toString(16)} reserve ${reserve}`,
        data: encodeAccount({ isNativeOption: tag, isNative: reserve, amount: reserve + 5n > U64_MAX ? U64_MAX : reserve + 5n }),
        expect: { isNative: tag !== 0 },
      });
    }
  }
  // Both COption tags odd at once, frozen.
  out.push({
    label: "frozen, delegate tag 0xffffffff, close tag 2, native tag 0x100",
    data: encodeAccount({
      state: spl.AccountState.Frozen,
      delegateOption: 0xffff_ffff,
      delegate: DELEGATE,
      closeAuthorityOption: 2,
      closeAuthority: CLOSE,
      isNativeOption: 0x100,
      isNative: RENT_165,
    }),
    expect: { isInitialized: true, isFrozen: true, isNative: true },
  });
  return out;
}

const PROGRAMS = [
  ["Token", spl.TOKEN_PROGRAM_ID],
  ["Token-2022", spl.TOKEN_2022_PROGRAM_ID],
] as const;

describe("spl-token-lite unpackAccount: state byte + COption edges vs spl-token", () => {
  const all = cases();

  it("encoder sanity: the bytes at the hand-decoded offsets are what spl-token wrote", () => {
    const d = encodeAccount({
      state: spl.AccountState.Frozen,
      delegateOption: 0x0102_0304,
      isNativeOption: 0x0506_0708,
      isNative: RENT_165,
      closeAuthorityOption: 0x090a_0b0c,
    });
    // spl-token state.rs Account::unpack_from_slice: mint 0..32, owner 32..64, amount 64..72,
    // delegate COption 72..108 (u32 tag + key), state 108, is_native COption 109..121 (u32 tag + u64),
    // delegated_amount 121..129, close_authority COption 129..165.
    expect(d.readUInt32LE(72)).toBe(0x0102_0304);
    expect(d[108]).toBe(2);
    expect(d.readUInt32LE(109)).toBe(0x0506_0708);
    expect(d.readBigUInt64LE(113)).toBe(RENT_165);
    expect(d.readUInt32LE(129)).toBe(0x090a_0b0c);
  });

  it(`${all.length} cases x 2 programs: unpackAccount identical, named flags pinned`, () => {
    const mismatches: string[] = [];
    let compared = 0;
    for (const c of all) {
      for (const [pname, pid] of PROGRAMS) {
        const i = info(c.data, pid);
        const a = run(() => lite.unpackAccount(ADDR, i, pid));
        const b = run(() => spl.unpackAccount(ADDR, i, pid));
        compared++;
        if (JSON.stringify(a, bigintJson) !== JSON.stringify(b, bigintJson)) {
          mismatches.push(`${pname} ${c.label}: lite=${JSON.stringify(a, bigintJson)} spl=${JSON.stringify(b, bigintJson)}`);
          continue;
        }
        if (!b.ok) {
          mismatches.push(`${pname} ${c.label}: unexpected throw ${b.name}`);
          continue;
        }
        for (const [f, v] of Object.entries(c.expect ?? {})) {
          if (b.value[f] !== v) mismatches.push(`${pname} ${c.label}: spl ${f}=${b.value[f]} expected ${v}`);
        }
      }
    }
    expect(compared).toBe(all.length * 2);
    expect(mismatches).toEqual([]);
  });

  it("COption tag 0 hides a non-zero payload; any non-zero tag exposes it (both sides)", () => {
    const d = encodeAccount({
      delegateOption: 0,
      delegate: DELEGATE,
      delegatedAmount: 9n,
      isNativeOption: 0,
      isNative: RENT_165,
      closeAuthorityOption: 0,
      closeAuthority: CLOSE,
    });
    for (const [, pid] of PROGRAMS) {
      for (const acc of [lite.unpackAccount(ADDR, info(d, pid), pid), spl.unpackAccount(ADDR, info(d, pid), pid)]) {
        expect(acc.delegate).toBeNull();
        expect(acc.delegatedAmount).toBe(9n);
        expect(acc.isNative).toBe(false);
        expect(acc.rentExemptReserve).toBeNull();
        expect(acc.closeAuthority).toBeNull();
      }
    }
    const e = encodeAccount({ delegateOption: 0x0100_0000, delegate: ZERO_KEY, closeAuthorityOption: 2, closeAuthority: ZERO_KEY, isNativeOption: 0xffff_ffff, isNative: 0n });
    for (const acc of [lite.unpackAccount(ADDR, info(e, spl.TOKEN_PROGRAM_ID)), spl.unpackAccount(ADDR, info(e, spl.TOKEN_PROGRAM_ID))]) {
      expect(acc.delegate?.equals(ZERO_KEY)).toBe(true);
      expect(acc.closeAuthority?.equals(ZERO_KEY)).toBe(true);
      expect(acc.isNative).toBe(true);
      expect(acc.rentExemptReserve).toBe(0n);
    }
  });

  it("throw paths keep their order with a frozen / odd-tag body (short, multisig size, wrong owner, null)", () => {
    const frozen = encodeAccount({ state: spl.AccountState.Frozen, delegateOption: 2, delegate: DELEGATE });
    const inputs: Array<[string, AccountInfo<Buffer> | null, PublicKey]> = [
      ["null info", null, spl.TOKEN_PROGRAM_ID],
      ["wrong owner", info(frozen, spl.TOKEN_2022_PROGRAM_ID), spl.TOKEN_PROGRAM_ID],
      ["164 bytes", info(frozen.subarray(0, 164), spl.TOKEN_PROGRAM_ID), spl.TOKEN_PROGRAM_ID],
      ["355 bytes", info(Buffer.concat([frozen, Buffer.alloc(190, 2)]), spl.TOKEN_2022_PROGRAM_ID), spl.TOKEN_2022_PROGRAM_ID],
      ["166 bytes type 1 (Mint)", info(Buffer.concat([frozen, Buffer.from([1])]), spl.TOKEN_2022_PROGRAM_ID), spl.TOKEN_2022_PROGRAM_ID],
    ];
    for (const [label, i, pid] of inputs) {
      const a = run(() => lite.unpackAccount(ADDR, i, pid));
      const b = run(() => spl.unpackAccount(ADDR, i, pid));
      expect(b.ok, label).toBe(false);
      expect(a, label).toEqual(b);
    }
  });

  it("getAccount / ata.fetchTokenAccount over a stub Connection match spl getAccount", async () => {
    const stub = (d: Buffer | null, owner: PublicKey) =>
      ({ getAccountInfo: async () => (d ? info(d, owner) : null) }) as unknown as Connection;
    let n = 0;
    for (const c of all) {
      for (const [, pid] of PROGRAMS) {
        const conn = stub(c.data, pid);
        const b = await runAsync(() => spl.getAccount(conn, ADDR, undefined, pid));
        expect(await runAsync(() => lite.getAccount(conn, ADDR, undefined, pid)), c.label).toEqual(b);
        expect(await runAsync(() => fetchTokenAccount(conn, ADDR, pid)), c.label).toEqual(b);
        n++;
      }
    }
    const missing = stub(null, spl.TOKEN_PROGRAM_ID);
    expect(await runAsync(() => fetchTokenAccount(missing, ADDR))).toEqual(await runAsync(() => spl.getAccount(missing, ADDR)));
    expect(n).toBe(all.length * 2);
  });
});

function bigintJson(_k: string, v: unknown) {
  return typeof v === "bigint" ? `${v}n` : v;
}

describe("mint with mintAuthority None and supply 0: SDK mint read vs spl-token", () => {
  it("spl-token-lite exposes no mint decoder (nothing else to diff)", () => {
    expect(Object.keys(lite).filter((k) => /mint/i.test(k))).toEqual([]);
  });

  it("fetchMintDecimals == spl getMint().decimals; spl confirms authority None / supply 0", async () => {
    type RawMint = Parameters<typeof spl.MintLayout.encode>[0];
    const mk = (over: Partial<RawMint>) => {
      const b = Buffer.alloc(spl.MINT_SIZE);
      spl.MintLayout.encode(
        {
          mintAuthorityOption: 0,
          mintAuthority: ZERO_KEY,
          supply: 0n,
          decimals: 6,
          isInitialized: true,
          freezeAuthorityOption: 0,
          freezeAuthority: ZERO_KEY,
          ...over,
        } as RawMint,
        b,
      );
      return b;
    };
    const variants: Array<[string, Buffer]> = [];
    for (const decimals of [0, 6, 9, 255]) {
      variants.push([`dec ${decimals}`, mk({ decimals })]);
      variants.push([`dec ${decimals} freeze Some`, mk({ decimals, freezeAuthorityOption: 1, freezeAuthority: CLOSE })]);
      variants.push([`dec ${decimals} uninitialized`, mk({ decimals, isInitialized: false })]);
      variants.push([`dec ${decimals} authority tag 0 over non-zero key`, mk({ decimals, mintAuthority: OWNER })]);
    }
    // spl-token state.rs Mint::unpack_from_slice: mint_authority COption 0..36, supply 36..44, decimals 44,
    // is_initialized 45, freeze_authority COption 46..82.
    expect(SPL_MINT_DECIMALS_OFFSET).toBe(44);
    for (const [label, d] of variants) {
      for (const [, pid] of PROGRAMS) {
        const conn = { getAccountInfo: async () => info(d, pid) } as unknown as Connection;
        const m = await spl.getMint(conn, MINT, undefined, pid);
        expect(m.mintAuthority, label).toBeNull();
        expect(m.supply, label).toBe(0n);
        expect(await fetchMintDecimals(conn, MINT), label).toBe(m.decimals);
      }
    }
    // Missing account: both refuse.
    const none = { getAccountInfo: async () => null } as unknown as Connection;
    await expect(spl.getMint(none, MINT)).rejects.toThrow();
    await expect(fetchMintDecimals(none, MINT)).rejects.toThrow(/account not found/);
  });
});
