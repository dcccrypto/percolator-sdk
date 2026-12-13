/**
 * Named byte fixtures for spl-token-lite `unpackAccount` / `getAccount`, diffed field by field
 * against the real `@solana/spl-token@0.4.14` (devDependency).
 *
 * The fuzz in spl-token-lite-fuzz-diff.test.ts builds random TLV bytes by hand. This file builds
 * each fixture with spl-token's own encoders (AccountLayout, MintLayout, MultisigLayout,
 * getAccountLen and the extension layouts), so the bytes are what Token / Token-2022 really
 * store, and it also reads the extensions back out of lite's `tlvData` with spl-token's
 * extension getters (a wrong `tlvData` slice would break TransferFeeAmount etc. downstream).
 *
 * Cases: plain, Token-2022 with 4 extensions, Token-2022 with 6 extensions, frozen, native,
 * delegated + close authority, uninitialized, a frozen+native+delegated Token-2022 account with
 * extensions in a pooled buffer (non-zero byteOffset), Token-2022 mint with extensions, bare
 * 82-byte mint, a mint padded to exactly 165 bytes, multisig (355), short (164), wrong program
 * owner, missing account, and getAccount over a stub connection.
 */
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import type { AccountInfo, Connection } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import * as lite from "../src/solana/spl-token-lite.js";

const E = spl.ExtensionType;
const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
const MINT = key(0x11);
const OWNER = key(0x22);
const DELEGATE = key(0x33);
const CLOSE = key(0x44);
const ADDR = key(0x55);

type Base = Partial<spl.RawAccount>;

/** 165-byte base account via spl-token's AccountLayout. */
function base(o: Base = {}): Buffer {
  const raw: spl.RawAccount = {
    mint: MINT,
    owner: OWNER,
    amount: 1_234_567_890n,
    delegateOption: 0,
    delegate: PublicKey.default,
    state: spl.AccountState.Initialized,
    isNativeOption: 0,
    isNative: 0n,
    delegatedAmount: 0n,
    closeAuthorityOption: 0,
    closeAuthority: PublicKey.default,
    ...o,
  };
  const b = Buffer.alloc(spl.ACCOUNT_SIZE);
  spl.AccountLayout.encode(raw, b);
  return b;
}

/** One TLV entry: u16 type, u16 length, value. */
function tlvEntry(type: spl.ExtensionType, value: Buffer): Buffer {
  const h = Buffer.alloc(4);
  h.writeUInt16LE(type, 0);
  h.writeUInt16LE(value.length, 2);
  return Buffer.concat([h, value]);
}
function enc<T>(layout: { span: number; encode(v: T, b: Buffer): number }, v: T): Buffer {
  const b = Buffer.alloc(layout.span);
  layout.encode(v, b);
  return b;
}

/** Token-2022 account = base | AccountType.Account | TLV, sized with spl-token getAccountLen. */
function t22Account(baseBytes: Buffer, entries: Array<[spl.ExtensionType, Buffer]>): Buffer {
  const tlv = Buffer.concat(entries.map(([t, v]) => tlvEntry(t, v)));
  const out = Buffer.concat([baseBytes, Buffer.from([spl.AccountType.Account]), tlv]);
  expect(out.length).toBe(spl.getAccountLen(entries.map(([t]) => t)));
  return out;
}

const FEE = (withheldAmount: bigint) => enc(spl.TransferFeeAmountLayout, { withheldAmount });
const MEMO = (requireIncomingTransferMemos: boolean) =>
  enc(spl.MemoTransferLayout, { requireIncomingTransferMemos });
const CPI = (lockCpi: boolean) => enc(spl.CpiGuardLayout, { lockCpi });
const HOOK = (transferring: boolean) => enc(spl.TransferHookAccountLayout, { transferring });

interface Fixture {
  name: string;
  data: Buffer;
  owner: PublicKey;
  programId?: PublicKey;
  /** Expected outcome name, so a fixture that both libraries misread the same way still fails. */
  expect: "ok" | "TokenInvalidAccountSizeError" | "TokenInvalidAccountError" | "TokenInvalidAccountOwnerError";
  check?: (a: lite.Account) => void;
}

const T22 = spl.TOKEN_2022_PROGRAM_ID;
const TOK = spl.TOKEN_PROGRAM_ID;

function mintBytes(): Buffer {
  return enc(spl.MintLayout, {
    mintAuthorityOption: 1,
    mintAuthority: OWNER,
    supply: 9_999_999n,
    decimals: 6,
    isInitialized: true,
    freezeAuthorityOption: 1,
    freezeAuthority: DELEGATE,
  });
}

/** Pooled buffer: the account bytes live at byteOffset 37 inside a bigger allocation. */
function pooled(b: Buffer): Buffer {
  const big = Buffer.alloc(b.length + 100, 0xee);
  b.copy(big, 37);
  const view = big.subarray(37, 37 + b.length);
  expect(view.byteOffset).toBeGreaterThan(0);
  return view;
}

const FIXTURES: Fixture[] = [
  {
    name: "plain classic Token account",
    data: base(),
    owner: TOK,
    expect: "ok",
    check: (a) => {
      expect(a.amount).toBe(1_234_567_890n);
      expect(a.tlvData.length).toBe(0);
    },
  },
  {
    name: "plain 165-byte Token-2022 account (no extensions)",
    data: base({ amount: 7n }),
    owner: T22,
    programId: T22,
    expect: "ok",
  },
  {
    name: "Token-2022 with ImmutableOwner + TransferFeeAmount + MemoTransfer + CpiGuard",
    data: t22Account(base({ amount: 500_000_000n }), [
      [E.ImmutableOwner, Buffer.alloc(0)],
      [E.TransferFeeAmount, FEE(4_242n)],
      [E.MemoTransfer, MEMO(true)],
      [E.CpiGuard, CPI(true)],
    ]),
    owner: T22,
    programId: T22,
    expect: "ok",
    check: (a) => {
      expect(a.amount).toBe(500_000_000n); // the withheld fee is not added to or taken from amount
      expect(spl.getTransferFeeAmount(a as spl.Account)?.withheldAmount).toBe(4_242n);
      expect(spl.getMemoTransfer(a as spl.Account)?.requireIncomingTransferMemos).toBe(true);
      expect(spl.getCpiGuard(a as spl.Account)?.lockCpi).toBe(true);
      expect(spl.getImmutableOwner(a as spl.Account)).not.toBeNull();
    },
  },
  {
    name: "Token-2022 with 6 extensions incl. NonTransferableAccount + TransferHookAccount",
    data: t22Account(base({ amount: 1n << 63n }), [
      [E.TransferFeeAmount, FEE(0xffff_ffff_ffff_ffffn)],
      [E.ImmutableOwner, Buffer.alloc(0)],
      [E.NonTransferableAccount, Buffer.alloc(0)],
      [E.TransferHookAccount, HOOK(false)],
      [E.MemoTransfer, MEMO(false)],
      [E.CpiGuard, CPI(false)],
    ]),
    owner: T22,
    programId: T22,
    expect: "ok",
    check: (a) => {
      expect(a.amount).toBe(1n << 63n);
      expect(spl.getExtensionTypes(a.tlvData)).toEqual([
        E.TransferFeeAmount,
        E.ImmutableOwner,
        E.NonTransferableAccount,
        E.TransferHookAccount,
        E.MemoTransfer,
        E.CpiGuard,
      ]);
      expect(spl.getTransferHookAccount(a as spl.Account)?.transferring).toBe(false);
    },
  },
  {
    name: "frozen (state 2)",
    data: base({ state: spl.AccountState.Frozen }),
    owner: TOK,
    expect: "ok",
    check: (a) => {
      expect(a.isFrozen).toBe(true);
      expect(a.isInitialized).toBe(true);
    },
  },
  {
    name: "uninitialized (state 0)",
    data: base({ state: spl.AccountState.Uninitialized, amount: 0n }),
    owner: TOK,
    expect: "ok",
    check: (a) => {
      expect(a.isInitialized).toBe(false);
      expect(a.isFrozen).toBe(false);
    },
  },
  {
    name: "native (wrapped SOL, isNativeOption 1, rent reserve 2039280)",
    data: base({ mint: spl.NATIVE_MINT, isNativeOption: 1, isNative: 2_039_280n, amount: 3_000_000_000n }),
    owner: TOK,
    expect: "ok",
    check: (a) => {
      expect(a.isNative).toBe(true);
      expect(a.rentExemptReserve).toBe(2_039_280n);
      expect(a.amount).toBe(3_000_000_000n);
    },
  },
  {
    name: "native option 0 with non-zero reserve bytes (reserve ignored)",
    data: base({ isNativeOption: 0, isNative: 99n }),
    owner: TOK,
    expect: "ok",
    check: (a) => {
      expect(a.isNative).toBe(false);
      expect(a.rentExemptReserve).toBeNull();
    },
  },
  {
    name: "delegated + close authority",
    data: base({
      delegateOption: 1,
      delegate: DELEGATE,
      delegatedAmount: 77_000n,
      closeAuthorityOption: 1,
      closeAuthority: CLOSE,
    }),
    owner: TOK,
    expect: "ok",
    check: (a) => {
      expect(a.delegate?.equals(DELEGATE)).toBe(true);
      expect(a.delegatedAmount).toBe(77_000n);
      expect(a.closeAuthority?.equals(CLOSE)).toBe(true);
    },
  },
  {
    name: "delegate option 0 with stale delegate bytes (delegate null, amount kept)",
    data: base({ delegateOption: 0, delegate: DELEGATE, delegatedAmount: 5n }),
    owner: TOK,
    expect: "ok",
    check: (a) => {
      expect(a.delegate).toBeNull();
      expect(a.delegatedAmount).toBe(5n);
    },
  },
  {
    name: "Token-2022 frozen + native + delegated + extensions, pooled buffer (byteOffset 37)",
    data: pooled(
      t22Account(
        base({
          state: spl.AccountState.Frozen,
          isNativeOption: 1,
          isNative: 2_074_080n,
          delegateOption: 1,
          delegate: DELEGATE,
          delegatedAmount: 10n,
          amount: 123n,
        }),
        [
          [E.ImmutableOwner, Buffer.alloc(0)],
          [E.CpiGuard, CPI(true)],
        ],
      ),
    ),
    owner: T22,
    programId: T22,
    expect: "ok",
    check: (a) => {
      expect(a.amount).toBe(123n);
      expect(a.isFrozen).toBe(true);
      expect(a.rentExemptReserve).toBe(2_074_080n);
      expect(spl.getCpiGuard(a as spl.Account)?.lockCpi).toBe(true);
    },
  },
  {
    name: "Token-2022 MINT with extensions (AccountType.Mint at byte 165)",
    data: Buffer.concat([
      mintBytes(),
      Buffer.alloc(spl.ACCOUNT_SIZE - spl.MINT_SIZE),
      Buffer.from([spl.AccountType.Mint]),
      tlvEntry(E.NonTransferable, Buffer.alloc(0)),
    ]),
    owner: T22,
    programId: T22,
    expect: "TokenInvalidAccountError",
  },
  {
    name: "bare 82-byte mint",
    data: mintBytes(),
    owner: TOK,
    expect: "TokenInvalidAccountSizeError",
  },
  {
    // Neither Token nor Token-2022 ever stores a 165-byte mint (a Token-2022 mint with any
    // extension is >= 166 bytes); there is no discriminator in a 165-byte account, so both
    // decoders read it as an account. Pinned here so a change in either side shows.
    name: "mint zero-padded to exactly 165 bytes (no type byte; both decode as account)",
    data: Buffer.concat([mintBytes(), Buffer.alloc(spl.ACCOUNT_SIZE - spl.MINT_SIZE)]),
    owner: T22,
    programId: T22,
    expect: "ok",
  },
  {
    name: "multisig (355 bytes, real MultisigLayout)",
    data: enc(spl.MultisigLayout, {
      m: 2,
      n: 3,
      isInitialized: true,
      signer1: OWNER,
      signer2: DELEGATE,
      signer3: CLOSE,
      signer4: PublicKey.default,
      signer5: PublicKey.default,
      signer6: PublicKey.default,
      signer7: PublicKey.default,
      signer8: PublicKey.default,
      signer9: PublicKey.default,
      signer10: PublicKey.default,
      signer11: PublicKey.default,
    }),
    owner: TOK,
    expect: "TokenInvalidAccountSizeError",
  },
  {
    name: "Token-2022 multisig (355 bytes)",
    data: Buffer.alloc(spl.MULTISIG_SIZE, 1),
    owner: T22,
    programId: T22,
    expect: "TokenInvalidAccountSizeError",
  },
  {
    name: "short (164 bytes)",
    data: base().subarray(0, 164),
    owner: TOK,
    expect: "TokenInvalidAccountSizeError",
  },
  {
    name: "Token-2022 account decoded with default (classic) programId",
    data: t22Account(base(), [[E.ImmutableOwner, Buffer.alloc(0)]]),
    owner: T22,
    expect: "TokenInvalidAccountOwnerError",
  },
];

const info = (f: Fixture): AccountInfo<Buffer> => ({
  data: f.data,
  owner: f.owner,
  lamports: 2_039_280,
  executable: false,
  rentEpoch: 0,
});

const FIELDS = [
  "address",
  "mint",
  "owner",
  "amount",
  "delegate",
  "delegatedAmount",
  "isInitialized",
  "isFrozen",
  "isNative",
  "rentExemptReserve",
  "closeAuthority",
  "tlvData",
] as const;

function norm(v: unknown): unknown {
  if (v instanceof PublicKey) return v.toBase58();
  if (Buffer.isBuffer(v)) return `buf:${v.toString("hex")}`;
  if (v instanceof Uint8Array) return `u8:${Buffer.from(v).toString("hex")}`;
  return v;
}

type Out = { err: string } | { acct: Record<string, unknown>; keys: string };
function run(f: () => spl.Account | lite.Account): Out {
  try {
    const a = f() as unknown as Record<string, unknown>;
    return { acct: Object.fromEntries(FIELDS.map((k) => [k, norm(a[k])])), keys: Object.keys(a).sort().join(",") };
  } catch (e) {
    return { err: `${(e as Error).name}:${(e as Error).message}` };
  }
}

/** Field-by-field mismatches between the two outcomes (empty = identical). */
function diff(want: Out, got: Out): string[] {
  if ("err" in want || "err" in got) {
    const w = "err" in want ? want.err : "ok";
    const g = "err" in got ? got.err : "ok";
    return w === g ? [] : [`outcome: spl=${w} lite=${g}`];
  }
  const out: string[] = [];
  for (const k of FIELDS) {
    if (want.acct[k] !== got.acct[k]) out.push(`${k}: spl=${String(want.acct[k])} lite=${String(got.acct[k])}`);
  }
  if (want.keys !== got.keys) out.push(`keys: spl=${want.keys} lite=${got.keys}`);
  return out;
}

describe("spl-token-lite unpackAccount: named Token / Token-2022 fixtures vs @solana/spl-token", () => {
  it("has at least the 8 required fixture kinds", () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(8);
    const names = FIXTURES.map((f) => f.name).join("\n");
    for (const kind of ["plain", "extensions", "frozen", "native", "delegated", "MINT", "multisig", "short"]) {
      expect(names).toContain(kind);
    }
  });

  for (const f of FIXTURES) {
    it(f.name, () => {
      const want = run(() => spl.unpackAccount(ADDR, info(f), f.programId));
      const got = run(() => lite.unpackAccount(ADDR, info(f), f.programId));
      expect(diff(want, got)).toEqual([]);
      if (f.expect === "ok") {
        expect("acct" in got).toBe(true);
        const a = lite.unpackAccount(ADDR, info(f), f.programId);
        // tlvData is a Buffer, exactly the bytes after the account-type byte.
        expect(Buffer.isBuffer(a.tlvData)).toBe(true);
        expect(a.tlvData.equals(f.data.length > 165 ? f.data.subarray(166) : Buffer.alloc(0))).toBe(true);
        f.check?.(a);
      } else {
        expect("err" in got ? got.err.split(":")[0] : "ok").toBe(f.expect);
      }
    });
  }

  it("missing account: both throw TokenAccountNotFoundError", () => {
    const want = run(() => spl.unpackAccount(ADDR, null));
    const got = run(() => lite.unpackAccount(ADDR, null));
    expect(diff(want, got)).toEqual([]);
    expect("err" in got && got.err.startsWith("TokenAccountNotFoundError")).toBe(true);
  });

  it("getAccount over a stub connection matches spl-token getAccount for every fixture", async () => {
    let mismatches = 0;
    let compared = 0;
    for (const f of FIXTURES) {
      const conn = {
        getAccountInfo: async (_a: PublicKey, _c?: unknown) => info(f),
      } as unknown as Connection;
      const settle = async (p: () => Promise<spl.Account | lite.Account>): Promise<Out> => {
        try {
          const a = await p();
          return run(() => a);
        } catch (e) {
          return { err: `${(e as Error).name}:${(e as Error).message}` };
        }
      };
      const want = await settle(() => spl.getAccount(conn, ADDR, "confirmed", f.programId));
      const got = await settle(() => lite.getAccount(conn, ADDR, "confirmed", f.programId));
      const d = diff(want, got);
      compared += "acct" in want ? FIELDS.length : 1;
      if (d.length) mismatches += d.length;
      expect(d, f.name).toEqual([]);
    }
    expect(mismatches).toBe(0);
    expect(compared).toBeGreaterThan(100);
  });
});
