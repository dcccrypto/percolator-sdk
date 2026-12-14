/**
 * Differential: which token account deposits and withdrawals go to.
 * src/solana/ata.ts (getAtaSync, getAta, fetchTokenAccount) runs on the SDK's own
 * spl-token-lite; this file checks it against the real @solana/spl-token@0.4.14.
 *
 * test/ata-vs-spltoken.test.ts (#662) already covers 1,000 random (owner, mint) pairs per program,
 * synthetic PDAs of random programs, and synthetic account bytes. This file adds:
 *   1. 10,000 seeded on-curve owners x {Token, Token-2022} x 3 real devnet mints (60,000 pairs).
 *   2. Off-curve owners the SDK itself derives (vault authority, LP vault registry, vault-LP state,
 *      stake vault auth) plus the real vault-authority / stake PDAs read off devnet accounts:
 *      allowOwnerOffCurve=false throws the same error on both sides, true gives the same address,
 *      and that address is the account that really exists on devnet.
 *   3. Non-token program ids passed as tokenProgramId (derivation and fetch).
 *   4. fetchTokenAccount vs spl.getAccount on 22 real devnet accounts captured by
 *      test/helpers/ata-devnet-capture.ts (fixtures/accounts/devnet-ata-token-accounts.json), and,
 *      with ATA_DIFF_LIVE=1, the same comparison against the live devnet RPC (read-only).
 *      None of the 20 real token accounts is delegated, frozen, native or has a close authority, so
 *      those optional fields are covered only by the synthetic bytes in test/ata-vs-spltoken.test.ts.
 */
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import Module, { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, it, expect } from "vitest";
import { Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import type { AccountInfo } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import { getAta, getAtaSync, fetchTokenAccount } from "../src/solana/ata.js";
import { TokenError } from "../src/solana/spl-token-lite.js";
import {
  deriveVaultAuthority,
  deriveLpVaultRegistry,
  deriveCanonicalVaultForAuthority,
} from "../src/solana/pda.js";
import { deriveStakeVaultAuth, deriveStakePool } from "../src/solana/stake.js";
import { deriveVaultLpStateP3 } from "../src/solana/p3-vault-lp.js";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";
import { ATA_DEVNET_ADDRESSES } from "./helpers/ata-devnet-capture.js";

/** mulberry32: deterministic so a failure reproduces. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(0xa7a2d1ff);
const bytes = (n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(rand() * 256)));
const randKey = () => new PublicKey(bytes(32));

const TOKEN = spl.TOKEN_PROGRAM_ID;
const T22 = spl.TOKEN_2022_PROGRAM_ID;
const PROGRAMS = [
  ["TOKEN", TOKEN],
  ["TOKEN_2022", T22],
] as const;
const WRAPPER = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator);
const STAKE = new PublicKey(PROGRAM_IDS_DEVNET_V22.vault);
/** Real devnet mints: USDC (Token), PYUSD (Token-2022), wSOL. */
const MINTS = [
  new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
  new PublicKey("CXk2AMBfi3TwaEL2468s6zP8xq9NxTXjp9gjMgzeUynM"),
  spl.NATIVE_MINT,
];

const hex = (k: PublicKey | null) => (k ? Buffer.from(k.toBytes()).toString("hex") : null);

type Outcome<T> = { ok: T } | { err: { cls: string; name: string; message: string } };
function run<T>(f: () => T): Outcome<T> {
  try {
    return { ok: f() };
  } catch (e) {
    const x = e as Error;
    return { err: { cls: x.constructor.name, name: x.name, message: x.message } };
  }
}
async function runAsync<T>(f: () => Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: await f() };
  } catch (e) {
    const x = e as Error;
    return { err: { cls: x.constructor.name, name: x.name, message: x.message } };
  }
}
const keyView = (o: Outcome<PublicKey>) => ("ok" in o ? { ok: hex(o.ok) } : o);
const offCurveErr = { err: { cls: "TokenOwnerOffCurveError", name: "TokenOwnerOffCurveError", message: "" } };
const ownerErr = { err: { cls: "TokenInvalidAccountOwnerError", name: "TokenInvalidAccountOwnerError", message: "" } };

/** Every Account field the deposit/withdraw path reads, normalized for deep equality. */
function norm(a: spl.Account) {
  return {
    address: hex(a.address),
    mint: hex(a.mint),
    owner: hex(a.owner),
    amount: a.amount,
    delegate: hex(a.delegate),
    delegatedAmount: a.delegatedAmount,
    isInitialized: a.isInitialized,
    isFrozen: a.isFrozen,
    isNative: a.isNative,
    rentExemptReserve: a.rentExemptReserve,
    closeAuthority: hex(a.closeAuthority),
    tlvData: Buffer.from(a.tlvData).toString("hex"),
  };
}
const accView = (o: Outcome<spl.Account>) => ("ok" in o ? { ok: norm(o.ok) } : o);
const sameView = (a: unknown, b: unknown) => {
  const j = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}n` : x));
  return j(a) === j(b);
};

// ---------------------------------------------------------------------------------------------
// Devnet fixture
// ---------------------------------------------------------------------------------------------
type Row = { address: string; kind: string; account: { owner: string; lamports: number; executable: boolean; dataB64: string } | null };
const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/accounts/devnet-ata-token-accounts.json", import.meta.url), "utf8"),
) as { cluster: string; slot: number; rows: Row[] };
const infoOf = (r: Row): AccountInfo<Buffer> | null =>
  r.account
    ? { owner: new PublicKey(r.account.owner), lamports: r.account.lamports, executable: r.account.executable, rentEpoch: 0, data: Buffer.from(r.account.dataB64, "base64") }
    : null;
/** The token accounts in the fixture, decoded once with spl (the reference). */
const TOKEN_ROWS = FIXTURE.rows
  .filter((r) => r.account && (r.account.owner === TOKEN.toBase58() || r.account.owner === T22.toBase58()) && !r.kind.startsWith("t22-mint"))
  .map((r) => {
    const program = new PublicKey(r.account!.owner);
    return { row: r, address: new PublicKey(r.address), program, acct: spl.unpackAccount(new PublicKey(r.address), infoOf(r), program) };
  });
/** A Connection stub that serves the fixture bytes. */
function fixtureConn() {
  const byAddr = new Map(FIXTURE.rows.map((r) => [r.address, infoOf(r)]));
  return { getAccountInfo: async (k: PublicKey) => byAddr.get(k.toBase58()) ?? null } as unknown as Connection;
}

// ---------------------------------------------------------------------------------------------
// 1. 10,000 on-curve owners x 2 programs x 3 mints
// ---------------------------------------------------------------------------------------------
describe("ata.ts vs spl-token: 10,000 seeded on-curve owners x {Token, Token-2022} x 3 devnet mints", { timeout: 600_000 }, () => {
  const N_OWNERS = 10_000;
  const ASYNC_EVERY = 10; // async getAta on 1,000 owners (6,000 pairs); it is the same lite code awaited
  const SHARDS = 4;
  const seeds = Array.from({ length: N_OWNERS }, () => bytes(32));
  const perOwner = PROGRAMS.length * MINTS.length;

  // Pure CPU (owner keygen + 2 bump searches per pair); spread over SHARDS worker_threads, same boot
  // as test/ata-vs-spltoken.test.ts (native type stripping + .js->.ts hook, or tsx on older Node).
  const workerFile = JSON.stringify(new URL("./helpers/ata-derive-spl-diff-worker.ts", import.meta.url).href);
  const nativeTs =
    !!(process.features as { typescript?: unknown }).typescript && typeof (Module as { registerHooks?: unknown }).registerHooks === "function";
  const WORKER_BOOT = nativeTs
    ? `require("node:module").registerHooks({ resolve(s, c, next) {
         try { return next(s, c); } catch (e) {
           if (s.startsWith(".") && s.endsWith(".js") && c.parentURL && c.parentURL.endsWith(".ts")) return next(s.slice(0, -3) + ".ts", c);
           throw e;
         }
       } });
       import(${workerFile});`
    : `import(${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href)})
         .then((m) => { (m.register ?? m.default.register)(); return import(${workerFile}); });`;
  type Derived = Part;
  type Part = { owners: string[]; offCurve: number[]; theirs: string[]; sync: string[]; asyncRows: { i: number; v: string }[] };
  const shard = (first: number, last: number) =>
    new Promise<Part>((resolve, reject) => {
      const w = new Worker(WORKER_BOOT, {
        eval: true,
        workerData: {
          seeds: seeds.slice(first, last),
          mints: MINTS.map((m) => m.toBytes()),
          programs: PROGRAMS.map(([, p]) => p.toBytes()),
          asyncEvery: ASYNC_EVERY,
          first,
        },
      });
      w.once("message", resolve);
      w.once("error", reject);
      w.once("exit", (code) => reject(new Error(`ata-derive-spl-diff-worker exited with code ${code} before posting results`)));
    });
  const step = Math.ceil(N_OWNERS / SHARDS);
  // Started on first use, so a -t filter that skips this block does not pay for it.
  let started: Promise<Derived> | undefined;
  const derive = () => (started ??= Promise.all(Array.from({ length: SHARDS }, (_, s) => shard(s * step, Math.min(N_OWNERS, (s + 1) * step)))).then((parts) => {
    let base = 0;
    const asyncRows: { i: number; v: string }[] = [];
    for (const p of parts) {
      for (const r of p.asyncRows) asyncRows.push({ i: base + r.i, v: r.v });
      base += p.theirs.length;
    }
    return {
      owners: parts.flatMap((p) => p.owners),
      offCurve: parts.flatMap((p) => p.offCurve),
      theirs: parts.flatMap((p) => p.theirs),
      sync: parts.flatMap((p) => p.sync),
      asyncRows,
    };
  }));
  const pairName = (i: number) => {
    const o = Math.floor(i / perOwner);
    const p = Math.floor((i % perOwner) / MINTS.length);
    return `owner#${o} ${PROGRAMS[p][0]} mint#${i % MINTS.length}`;
  };

  it("every seeded owner is on curve and spl derives every pair (no throws)", async () => {
    const r = await derive();
    expect(r.owners).toHaveLength(N_OWNERS);
    expect(new Set(r.owners).size).toBe(N_OWNERS);
    expect(r.offCurve).toEqual([]);
    expect(r.theirs).toHaveLength(N_OWNERS * perOwner);
    expect(r.theirs.filter((t) => t.startsWith("ERR:"))).toEqual([]);
  });

  it("getAtaSync(owner, mint, false, program) == spl.getAssociatedTokenAddressSync(mint, owner, false, program): 0 / 60,000 mismatches", async () => {
    const r = await derive();
    const bad: string[] = [];
    for (let i = 0; i < r.theirs.length; i++) if (r.sync[i] !== r.theirs[i]) bad.push(`${pairName(i)}: ours ${r.sync[i]} spl ${r.theirs[i]}`);
    expect(r.sync).toHaveLength(N_OWNERS * perOwner);
    expect(bad).toEqual([]);
  });

  it("async getAta == spl on 6,000 of the pairs", async () => {
    const r = await derive();
    expect(r.asyncRows).toHaveLength((N_OWNERS / ASYNC_EVERY) * perOwner);
    const bad = r.asyncRows.filter(({ i, v }) => v !== r.theirs[i]).map(({ i, v }) => `${pairName(i)}: ours ${v} spl ${r.theirs[i]}`);
    expect(bad).toEqual([]);
  });

  it("per owner, the 6 (program, mint) ATAs are all distinct", async () => {
    const r = await derive();
    let dup = 0;
    for (let o = 0; o < N_OWNERS; o++) if (new Set(r.theirs.slice(o * perOwner, (o + 1) * perOwner)).size !== perOwner) dup++;
    expect(dup).toBe(0);
  });

  it("main-thread spot check (keeps ata.ts lines visible to coverage; workers are not)", async () => {
    const r = await derive();
    for (const o of [0, N_OWNERS - 1]) {
      const owner = new PublicKey(Buffer.from(r.owners[o], "hex"));
      PROGRAMS.forEach(([, program], p) =>
        MINTS.forEach((mint, m) => expect(hex(getAtaSync(owner, mint, false, program))).toBe(r.theirs[o * perOwner + p * MINTS.length + m])),
      );
      expect(hex(getAtaSync(owner, MINTS[0]))).toBe(r.theirs[o * perOwner]); // default program = TOKEN
      expect(hex(await getAta(owner, MINTS[1], false, T22))).toBe(r.theirs[o * perOwner + MINTS.length + 1]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Off-curve owners the SDK derives
// ---------------------------------------------------------------------------------------------
describe("ata.ts vs spl-token: SDK PDA owners (allowOwnerOffCurve)", { timeout: 120_000 }, () => {
  const markets = Array.from({ length: 4 }, randKey);
  const derived: [string, PublicKey][] = [
    ...markets.map((m, i) => [`deriveVaultAuthority(6kpg, market#${i})`, deriveVaultAuthority(WRAPPER, m)[0]] as [string, PublicKey]),
    ...markets.map((m, i) => [`deriveLpVaultRegistry(6kpg, market#${i})`, deriveLpVaultRegistry(WRAPPER, m)[0]] as [string, PublicKey]),
    ...markets.map((m, i) => [`deriveVaultLpStateP3(6kpg, market#${i})`, deriveVaultLpStateP3(WRAPPER, m)[0]] as [string, PublicKey]),
    ...markets.map((m, i) => [`deriveStakeVaultAuth(7Jrg, pool(market#${i}))`, deriveStakeVaultAuth(deriveStakePool(m, STAKE)[0], STAKE)[0]] as [string, PublicKey]),
  ];
  // Real PDA owners read off devnet: the token-account owner of every market and stake vault.
  const real: [string, PublicKey][] = TOKEN_ROWS.filter((t) => /vault/.test(t.row.kind)).map((t) => [`${t.row.kind} ${t.row.address} owner`, t.acct.owner]);
  const owners = [...derived, ...real];

  it(`all ${owners.length} owners are off curve (${derived.length} SDK-derived, ${real.length} from devnet)`, () => {
    expect(real.length).toBeGreaterThanOrEqual(9);
    for (const [name, k] of owners) expect([name, PublicKey.isOnCurve(k.toBytes())]).toEqual([name, false]);
  });

  for (const [label, program] of PROGRAMS) {
    it(`${label}: allowOwnerOffCurve=false (and the default) throws TokenOwnerOffCurveError on both sides, sync and async`, async () => {
      for (const [name, owner] of owners) {
        for (const mint of MINTS) {
          const ours = run(() => getAtaSync(owner, mint, false, program));
          expect([name, ours]).toEqual([name, offCurveErr]);
          expect([name, ours]).toEqual([name, run(() => spl.getAssociatedTokenAddressSync(mint, owner, false, program))]);
          const oursA = await runAsync(() => getAta(owner, mint, false, program));
          expect([name, oursA]).toEqual([name, await runAsync(() => spl.getAssociatedTokenAddress(mint, owner, false, program))]);
        }
        expect(run(() => getAtaSync(owner, MINTS[0]))).toEqual(run(() => spl.getAssociatedTokenAddressSync(MINTS[0], owner)));
      }
      // Same class name, different class objects: ours is spl-token-lite's TokenError subclass.
      let ours: unknown;
      let theirs: unknown;
      try { getAtaSync(owners[0][1], MINTS[0], false, program); } catch (e) { ours = e; }
      try { spl.getAssociatedTokenAddressSync(MINTS[0], owners[0][1], false, program); } catch (e) { theirs = e; }
      expect(ours).toBeInstanceOf(TokenError);
      expect(theirs).toBeInstanceOf(spl.TokenOwnerOffCurveError);
      expect((ours as Error).constructor.name).toBe((theirs as Error).constructor.name);
    });

    it(`${label}: allowOwnerOffCurve=true gives the same address, sync and async`, async () => {
      for (const [name, owner] of owners) {
        for (const mint of MINTS) {
          const ours = hex(getAtaSync(owner, mint, true, program));
          expect([name, ours]).toEqual([name, hex(spl.getAssociatedTokenAddressSync(mint, owner, true, program))]);
          expect([name, hex(await getAta(owner, mint, true, program))]).toEqual([name, ours]);
        }
      }
    });
  }

  it("real devnet: getAtaSync(owner, mint, true, program) is the vault account that exists on chain, == spl and == deriveCanonicalVaultForAuthority", () => {
    const atas = TOKEN_ROWS.filter((t) => t.row.kind.startsWith("canonical-vault"));
    expect(atas.length).toBe(6);
    for (const t of atas) {
      const ours = getAtaSync(t.acct.owner, t.acct.mint, true, t.program);
      expect([t.row.address, ours.toBase58()]).toEqual([t.row.address, t.row.address]);
      expect(hex(ours)).toBe(hex(spl.getAssociatedTokenAddressSync(t.acct.mint, t.acct.owner, true, t.program)));
      expect(hex(ours)).toBe(hex(deriveCanonicalVaultForAuthority(t.acct.owner, t.acct.mint)[0]));
      expect(run(() => getAtaSync(t.acct.owner, t.acct.mint))).toEqual(offCurveErr);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Real on-curve devnet ATAs (wallet collateral / LP, Token-2022 PYUSD)
// ---------------------------------------------------------------------------------------------
describe("ata.ts vs spl-token: real devnet wallet ATAs", () => {
  it("getAtaSync(owner, mint, offCurve, program) is the account on chain for every wallet ATA and Token-2022 ATA", () => {
    const rows = TOKEN_ROWS.filter((t) => /holder-ata|t22-pyusd/.test(t.row.kind));
    expect(rows.length).toBe(11);
    let matched = 0;
    let pdaOwned = 0;
    for (const t of rows) {
      // BRZJbt3M (PYUSD, Token-2022) is the ATA of a PDA owner; the other 10 owners are wallets.
      const offCurve = !PublicKey.isOnCurve(t.acct.owner.toBytes());
      if (offCurve) {
        pdaOwned++;
        const strict = run(() => getAtaSync(t.acct.owner, t.acct.mint, false, t.program));
        expect([t.row.address, strict]).toEqual([t.row.address, offCurveErr]);
        expect(strict).toEqual(run(() => spl.getAssociatedTokenAddressSync(t.acct.mint, t.acct.owner, false, t.program)));
      }
      const ours = run(() => getAtaSync(t.acct.owner, t.acct.mint, offCurve, t.program));
      const theirs = run(() => spl.getAssociatedTokenAddressSync(t.acct.mint, t.acct.owner, offCurve, t.program));
      expect([t.row.address, keyView(ours)]).toEqual([t.row.address, keyView(theirs)]);
      if ("ok" in ours && ours.ok.toBase58() === t.row.address) matched++;
      // The wrong program gives a different (non-existent) ATA on both sides.
      const other = t.program.equals(TOKEN) ? T22 : TOKEN;
      const wrong = getAtaSync(t.acct.owner, t.acct.mint, offCurve, other);
      expect(wrong.toBase58()).not.toBe(t.row.address);
      expect(hex(wrong)).toBe(hex(spl.getAssociatedTokenAddressSync(t.acct.mint, t.acct.owner, offCurve, other)));
    }
    expect(pdaOwned).toBe(1);
    expect(matched).toBe(rows.length);
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Non-token program id
// ---------------------------------------------------------------------------------------------
describe("ata.ts vs spl-token: non-token program id as tokenProgramId", () => {
  const nonToken: [string, PublicKey][] = [
    ["System", SystemProgram.programId],
    ["wrapper 6kpg", WRAPPER],
    ["ATA program", spl.ASSOCIATED_TOKEN_PROGRAM_ID],
    ["random", randKey()],
  ];
  const onCurve = TOKEN_ROWS.find((t) => t.row.kind === "collateral-holder-ata")!.acct.owner;
  const offCurve = deriveVaultAuthority(WRAPPER, randKey())[0];

  it("derivation: neither side validates the program; same address, and same off-curve throw", async () => {
    for (const [name, p] of nonToken) {
      for (const mint of MINTS) {
        const ours = keyView(run(() => getAtaSync(onCurve, mint, false, p)));
        expect([name, ours]).toEqual([name, keyView(run(() => spl.getAssociatedTokenAddressSync(mint, onCurve, false, p)))]);
        expect([name, keyView(await runAsync(() => getAta(onCurve, mint, false, p)))]).toEqual([name, ours]);
        expect([name, run(() => getAtaSync(offCurve, mint, false, p))]).toEqual([name, offCurveErr]);
        expect([name, keyView(run(() => getAtaSync(offCurve, mint, true, p)))]).toEqual([
          name,
          keyView(run(() => spl.getAssociatedTokenAddressSync(mint, offCurve, true, p))),
        ]);
      }
    }
  });

  it("fetchTokenAccount on a real Token account with a non-token program throws the same error as spl.getAccount", async () => {
    const c = fixtureConn();
    for (const t of TOKEN_ROWS) {
      for (const [name, p] of nonToken) {
        const ours = await runAsync(() => fetchTokenAccount(c, t.address, p));
        expect([t.row.address, name, ours]).toEqual([t.row.address, name, ownerErr]);
        expect(ours).toEqual(await runAsync(() => spl.getAccount(c, t.address, undefined, p)));
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 5. fetchTokenAccount vs spl.getAccount on real devnet accounts (captured bytes)
// ---------------------------------------------------------------------------------------------
type Prog = [string, PublicKey | undefined];
const FETCH_PROGRAMS: Prog[] = [
  ["default", undefined],
  ["TOKEN", TOKEN],
  ["TOKEN_2022", T22],
];
/** Live only: public devnet answers 429 under bursts; back off and retry so a rate limit is not a mismatch. */
async function runRpc<T>(f: () => Promise<T>, live: boolean): Promise<Outcome<T>> {
  for (let attempt = 0; ; attempt++) {
    const o = await runAsync(f);
    if (!live || "ok" in o || !o.err.message.includes("429") || attempt >= 6) return o;
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
}
async function diffFetchAll(c: Connection, programs: Prog[], live = false) {
  const results: { address: string; kind: string; prog: string; ours: ReturnType<typeof accView>; theirs: ReturnType<typeof accView> }[] = [];
  for (const r of FIXTURE.rows) {
    const address = new PublicKey(r.address);
    for (const [prog, p] of programs) {
      const ours = accView(await runRpc(() => (p ? fetchTokenAccount(c, address, p) : fetchTokenAccount(c, address)), live));
      const theirs = accView(await runRpc(() => spl.getAccount(c, address, undefined, p), live));
      results.push({ address: r.address, kind: r.kind, prog, ours, theirs });
    }
  }
  return results;
}

describe(`fetchTokenAccount vs spl.getAccount: ${FIXTURE.rows.length} devnet accounts (slot ${FIXTURE.slot})`, { timeout: 60_000 }, () => {
  it("fixture shape: 20 token accounts (14 Token, 6 Token-2022) + PYUSD mint + 1 missing", () => {
    expect(FIXTURE.cluster).toBe("devnet");
    expect(FIXTURE.rows.map((r) => [r.address, r.kind])).toEqual(ATA_DEVNET_ADDRESSES);
    expect(TOKEN_ROWS.length).toBe(20);
    expect(TOKEN_ROWS.filter((t) => t.program.equals(T22)).length).toBe(6);
    expect(FIXTURE.rows.filter((r) => r.account === null).length).toBe(1);
  });

  it("every row x {default, TOKEN, TOKEN_2022}: same fields or same error; 0 mismatches", async () => {
    const res = await diffFetchAll(fixtureConn(), FETCH_PROGRAMS);
    expect(res.length).toBe(FIXTURE.rows.length * 3);
    const bad = res.filter((x) => !sameView(x.ours, x.theirs));
    expect(bad).toEqual([]);
    for (const x of res) expect([x.address, x.prog, x.ours]).toEqual([x.address, x.prog, x.theirs]);
    // Expected outcome classes (both sides, since they are equal):
    const byKind = (k: RegExp, prog: string) => res.filter((x) => k.test(x.kind) && x.prog === prog);
    for (const prog of ["default", "TOKEN"]) {
      for (const x of byKind(/t22-/, prog)) expect([x.address, prog, x.ours]).toEqual([x.address, prog, ownerErr]); // Token-2022 read as Token
      for (const x of byKind(/vault|holder-ata/, prog)) expect("ok" in x.ours).toBe(true);
    }
    for (const x of byKind(/vault|holder-ata/, "TOKEN_2022")) expect(x.ours).toEqual(ownerErr);
    for (const x of byKind(/t22-pyusd/, "TOKEN_2022")) expect("ok" in x.ours).toBe(true);
    for (const x of byKind(/t22-mint/, "TOKEN_2022"))
      expect(x.ours).toEqual({ err: { cls: "TokenInvalidAccountError", name: "TokenInvalidAccountError", message: "" } });
    for (const x of byKind(/missing/, "default"))
      expect(x.ours).toEqual({ err: { cls: "TokenAccountNotFoundError", name: "TokenAccountNotFoundError", message: "" } });
  });

  it.skipIf(process.env.ATA_DIFF_LIVE !== "1")(
    "LIVE (ATA_DIFF_LIVE=1): same comparison against the devnet RPC, read-only",
    { timeout: 300_000 },
    async () => {
      const c = new Connection(process.env.ATA_DIFF_RPC ?? "https://api.devnet.solana.com", "confirmed");
      // default + the account's own program is enough to show the Token-2022-under-default failure.
      const res = await diffFetchAll(c, [FETCH_PROGRAMS[0], FETCH_PROGRAMS[2]], true);
      const bad = res.filter((x) => !sameView(x.ours, x.theirs));
      // A balance can move between our read and spl's; re-read those once before failing.
      for (const x of bad.splice(0)) {
        const a = new PublicKey(x.address);
        const p = x.prog === "default" ? undefined : T22;
        const ours = accView(await runRpc(() => fetchTokenAccount(c, a, p), true));
        const theirs = accView(await runRpc(() => spl.getAccount(c, a, undefined, p), true));
        if (!sameView(ours, theirs)) bad.push({ ...x, ours, theirs });
      }
      expect(bad).toEqual([]);
      for (const x of res.filter((x) => /t22-/.test(x.kind) && x.prog === "default")) expect(x.ours).toEqual(ownerErr);
      expect(res.filter((x) => "ok" in x.ours).length).toBeGreaterThanOrEqual(20);
    },
  );
});
