/**
 * src/solana/spl-token-lite.ts unpackAccount / getAccount vs @solana/spl-token on REAL devnet
 * accounts (offline, from a committed snapshot).
 *
 * The SDK reads deposit/withdraw balances (market collateral vaults, stake vaults, user ATAs)
 * through its own token-account decoder. The other spl-token-lite tests use synthetic bytes; this
 * one replays bytes captured from devnet so a layout or check-order slip on real data shows up.
 *
 * Fixture: test/fixtures/spl-token-lite-devnet-2026-12-12.json, one getMultipleAccountsInfo call
 * at slot 532413728 (public devnet RPC, 2026-12-12). Re-capture with
 * `npx tsx scripts/spl-token-lite-devnet-diff/capture.mts`; the multisig and frozen addresses were
 * found with find-multisig.mts in the same folder (public devnet refuses unscoped program scans).
 *
 * Every row runs under programId Token, Token-2022 and the default, through unpackAccount and
 * through getAccount (stub connection), for both libraries. A decoded result must match field by
 * field (every key, JS type and value); a refusal must match error name, message and class name.
 *
 * Gap: no captured account has a delegate, delegatedAmount or close authority (the 2026-12-11
 * census of 300 devnet token accounts found none either), so those offsets are covered only by
 * the synthetic spl-token-lite-fuzz-diff / -parity tests, not by this real-data run.
 */
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import type { AccountInfo, Connection } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import * as lite from "../src/solana/spl-token-lite.js";
import fixture from "./fixtures/spl-token-lite-devnet-2026-12-12.json";

type Row = (typeof fixture.rows)[number];
type Outcome =
  | { ok: true; fields: Record<string, string> }
  | { ok: false; err: Record<string, string> };

const PROGRAMS: [string, PublicKey | undefined][] = [
  ["Token", spl.TOKEN_PROGRAM_ID],
  ["Token-2022", spl.TOKEN_2022_PROGRAM_ID],
  ["default", undefined],
];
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

function info(row: Row): AccountInfo<Buffer> | null {
  const a = row.account;
  if (!a) return null;
  return {
    owner: new PublicKey(a.owner),
    lamports: a.lamports,
    executable: a.executable,
    rentEpoch: Number(a.rentEpoch),
    data: Buffer.from(a.dataBase64, "base64"),
  };
}

function show(v: unknown): string {
  if (v === null) return "null";
  if (v instanceof PublicKey) return `PublicKey:${v.toBase58()}`;
  if (Buffer.isBuffer(v)) return `Buffer:${v.toString("hex")}`;
  if (typeof v === "bigint") return `bigint:${v}`;
  return `${typeof v}:${String(v)}`;
}

function capture(f: () => unknown): Outcome {
  try {
    const acc = f() as Record<string, unknown>;
    const fields: Record<string, string> = {
      keys: Object.keys(acc).sort().join(","),
    };
    for (const k of FIELDS) fields[k] = show(acc[k]);
    return { ok: true, fields };
  } catch (e) {
    const err = e as Error;
    return {
      ok: false,
      err: {
        name: err.name,
        message: err.message,
        className: err.constructor.name,
        isError: String(err instanceof Error),
      },
    };
  }
}

async function captureAsync(f: () => Promise<unknown>): Promise<Outcome> {
  let v: unknown;
  let thrown: unknown;
  let failed = false;
  try {
    v = await f();
  } catch (e) {
    thrown = e;
    failed = true;
  }
  return capture(() => {
    if (failed) throw thrown;
    return v;
  });
}

function stubConnection(i: AccountInfo<Buffer> | null): Connection {
  return { getAccountInfo: async () => i } as unknown as Connection;
}

type Lib = {
  unpackAccount: (
    a: PublicKey,
    i: AccountInfo<Buffer> | null,
    p?: PublicKey,
  ) => unknown;
  getAccount: (
    c: Connection,
    a: PublicKey,
    cm?: undefined,
    p?: PublicKey,
  ) => Promise<unknown>;
};
const LITE = lite as unknown as Lib;
const SPL = spl as unknown as Lib;

type Cell = {
  row: Row;
  prog: string;
  api: "unpackAccount" | "getAccount";
  lite: Outcome;
  spl: Outcome;
};

async function runAll(liteLib: Lib): Promise<Cell[]> {
  const cells: Cell[] = [];
  for (const row of fixture.rows) {
    const addr = new PublicKey(row.address);
    for (const [prog, pid] of PROGRAMS) {
      // Fresh AccountInfo per call so neither side can observe the other's reads.
      const args = (): [
        PublicKey,
        AccountInfo<Buffer> | null,
        ...PublicKey[],
      ] => (pid ? [addr, info(row), pid] : [addr, info(row)]);
      cells.push({
        row,
        prog,
        api: "unpackAccount",
        lite: capture(() => liteLib.unpackAccount(...args())),
        spl: capture(() => SPL.unpackAccount(...args())),
      });
      const g = (lib: Lib) => () =>
        pid
          ? lib.getAccount(stubConnection(info(row)), addr, undefined, pid)
          : lib.getAccount(stubConnection(info(row)), addr);
      cells.push({
        row,
        prog,
        api: "getAccount",
        lite: await captureAsync(g(liteLib)),
        spl: await captureAsync(g(SPL)),
      });
    }
  }
  return cells;
}

const body = (o: Outcome): Record<string, string> => (o.ok ? o.fields : o.err);

function mismatches(cells: Cell[]): string[] {
  const out: string[] = [];
  for (const c of cells) {
    const tag = `${c.row.category} ${c.row.address} ${c.prog} ${c.api}`;
    if (c.lite.ok !== c.spl.ok) {
      out.push(
        `${tag}: lite ${c.lite.ok ? "decoded" : "threw"}, spl ${c.spl.ok ? "decoded" : "threw"}`,
      );
      continue;
    }
    const a = body(c.lite);
    const b = body(c.spl);
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[k] !== b[k]) out.push(`${tag} ${k}: lite ${a[k]} != spl ${b[k]}`);
    }
  }
  return out;
}

const rowOwner = (r: Row) => r.account?.owner;
const data = (r: Row) => Buffer.from(r.account!.dataBase64, "base64");

describe("spl-token-lite vs @solana/spl-token on real devnet accounts (2026-12-12 snapshot)", () => {
  it("fixture covers the account kinds the goal asks for", () => {
    expect(fixture.slot).toBe(532413728);
    expect(fixture.capturedAt.startsWith("2026-12-12")).toBe(true);
    const by = (c: string) => fixture.rows.filter((r) => r.category === c);
    expect(fixture.rows).toHaveLength(27);
    expect(by("market-vault")).toHaveLength(5);
    expect(by("stake-vault")).toHaveLength(3);
    expect(by("user-ata").length + by("lp-ata").length).toBe(5);
    expect(by("multisig")).toHaveLength(3);
    expect(by("mint")).toHaveLength(3);
    expect(by("frozen")).toHaveLength(3);
    expect(by("missing")).toHaveLength(1);
    expect(new Set(fixture.rows.map((r) => r.address)).size).toBe(
      fixture.rows.length,
    );

    // Raw bytes say what each row is, independent of either decoder.
    for (const r of [
      ...by("market-vault"),
      ...by("stake-vault"),
      ...by("user-ata"),
      ...by("lp-ata"),
    ]) {
      expect(rowOwner(r)).toBe(spl.TOKEN_PROGRAM_ID.toBase58());
      expect(data(r).length).toBe(165);
      expect(data(r)[108]).toBe(1); // Initialized
    }
    expect(
      by("market-vault").some((r) => data(r).readUInt32LE(109) === 1),
    ).toBe(true); // a native wSOL vault
    for (const r of by("frozen")) expect(data(r)[108]).toBe(2);
    for (const r of by("multisig")) expect(data(r).length).toBe(355);
    expect(by("multisig").map(rowOwner)).toContain(
      spl.TOKEN_2022_PROGRAM_ID.toBase58(),
    );
    expect(
      by("mint")
        .map((r) => data(r).length)
        .sort(),
    ).toEqual([82, 82, 869]);

    // >= 3 Token-2022 token accounts with extensions, by spl-token's own TLV reader.
    const t22 = by("t22-account");
    expect(t22).toHaveLength(4);
    const exts = new Set<string>();
    for (const r of t22) {
      expect(rowOwner(r)).toBe(spl.TOKEN_2022_PROGRAM_ID.toBase58());
      const d = data(r);
      expect(d[165]).toBe(spl.AccountType.Account);
      const types = spl.getExtensionTypes(d.subarray(166));
      expect(types.length).toBeGreaterThan(0);
      for (const t of types) exts.add(spl.ExtensionType[t]);
    }
    expect([...exts].sort()).toEqual([
      "ImmutableOwner",
      "TransferFeeAmount",
      "TransferHookAccount",
    ]);
  });

  it("every field and every error matches spl-token (27 rows x 3 programIds x 2 APIs)", async () => {
    const cells = await runAll(LITE);
    expect(cells).toHaveLength(27 * 3 * 2);
    expect(mismatches(cells)).toEqual([]);

    // Expected outcomes under the row's own program, so the run is not "both always throw".
    // The default programId is Token.
    const own = (c: Cell) =>
      c.row.account?.owner === spl.TOKEN_2022_PROGRAM_ID.toBase58()
        ? c.prog === "Token-2022"
        : c.prog === "Token" || c.prog === "default";
    const outcome = (c: Cell) => (c.lite.ok ? "ok" : body(c.lite).name);
    const expectByCategory: Record<string, string> = {
      "market-vault": "ok",
      "stake-vault": "ok",
      "user-ata": "ok",
      "lp-ata": "ok",
      "t22-account": "ok",
      frozen: "ok",
      multisig: "TokenInvalidAccountSizeError",
      missing: "TokenAccountNotFoundError",
    };
    for (const c of cells.filter(own)) {
      if (c.row.category === "mint") {
        // Classic 82 B mints are short; the extended Token-2022 mint has account-type byte 1 (Mint).
        expect(outcome(c)).toBe(
          data(c.row).length === 82
            ? "TokenInvalidAccountSizeError"
            : "TokenInvalidAccountError",
        );
      } else {
        expect(outcome(c), `${c.row.category} ${c.row.address}`).toBe(
          expectByCategory[c.row.category],
        );
      }
    }
    for (const c of cells.filter((c) => !own(c) && c.row.account)) {
      expect(outcome(c)).toBe("TokenInvalidAccountOwnerError");
    }
    const frozen = cells.filter((c) => own(c) && c.row.category === "frozen");
    expect(
      frozen.every(
        (c) => c.lite.ok && c.lite.fields.isFrozen === "boolean:true",
      ),
    ).toBe(true);
    const t22 = cells.filter((c) => own(c) && c.row.category === "t22-account");
    expect(
      t22.every(
        (c) => c.lite.ok && c.lite.fields.tlvData.length > "Buffer:".length,
      ),
    ).toBe(true);
    const nonzero = cells.filter(
      (c) => c.lite.ok && c.lite.fields.amount !== "bigint:0",
    );
    expect(nonzero.length).toBeGreaterThan(0);

    // Lite errors are lite's own classes with spl-token's names (documented in spl-token-lite.ts).
    for (const c of cells.filter((c) => !c.lite.ok)) {
      const e = body(c.lite);
      expect(e.className).toBe(e.name);
      expect(e.isError).toBe("true");
    }
  });

  it("comparator catches a planted decode slip on this data (selftest)", async () => {
    const planted: Lib = {
      unpackAccount: (a, i, p) => {
        const acc = lite.unpackAccount(a, i, p);
        return { ...acc, isFrozen: !acc.isFrozen };
      },
      getAccount: async (c, a, cm, p) => {
        const acc = await lite.getAccount(c, a, cm, p);
        return { ...acc, isFrozen: !acc.isFrozen };
      },
    };
    const cells = await runAll(planted);
    const decoded = cells.filter((c) => c.spl.ok).length;
    const m = mismatches(cells);
    expect(decoded).toBeGreaterThan(0);
    expect(m).toHaveLength(decoded);
    expect(m.every((s) => / isFrozen: /.test(s))).toBe(true);
  });
});
