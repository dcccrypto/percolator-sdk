/**
 * Differential test: the ACCOUNT LISTS of the six leverage-guard builders (wrapper tag 124, `src/solana/lev-guard-v22.ts`)
 * against the handlers that read them. Earlier jobs pinned the data wire, the PDA seeds and the TradeCpi guard tail;
 * this file pins account order, signer / writable flags and the optional-tail rules. The "tag 124 accounts vs Rust handler"
 * block in test/lev-guard-v22-wire-rust.test.ts pinned the same lists at the older prog 4a5065f5; this file re-reads every
 * handler at a901ab01, cites the guard-store / tail-detection lines, and adds the need-vs-SDK flag check per row.
 *
 * Rust source read for every row: percolator-prog `feat/v22-rc23-2026-10-22` @ a901ab01f1b01c4dacc0483d3628f3d7ca812c16
 * (`src/v16_program.rs` last touched at cfcde565; quoted as `v16:LINE`). Seeds: `src/lev_guard_v22.rs:893`
 * (`lg:893`), `src/depth_src_v22.rs:327` (`ds:327`). Read with `git show`, no cargo.
 *
 * Per-builder table (index: account, what the handler requires, what the SDK emits):
 *
 *   op 0 INIT, v16:49479-49553 (doc v16:49398-49401)
 *     [0] authority      signer+writable required (v16:49491-49492, payer of create_pda_account)  SDK sw
 *     [1] programData    read only; key == ProgramData PDA checked in lev_is_upgrade_authority (v16:49386-49396) SDK r
 *     [2] market         writable required (v16:49493), program-owned                             SDK w
 *     [3] guard          writable required (v16:49494), == ["lev_guard", market] PDA, empty      SDK w
 *     [4] systemProgram  key == system_program::ID (v16:49496)                                    SDK r
 *   op 1 SET_RISK_KEY / op 6 SET_T0, v16:49423-49443 (doc v16:49402-49403)
 *     [0] upgradeAuthority  is_signer checked inside lev_is_upgrade_authority (v16:49392); never written  SDK s
 *     [1] programData       read only (v16:49426, v16:49392)                                          SDK r
 *     [2] market            expect_owner only (v16:49432), never borrowed mutably                     SDK r
 *     [3] guard             written by lev_guard_store -> expect_writable (v16:49156-49157)           SDK w
 *   op 2 REPORT, v16:49444-49472 (doc v16:49404)
 *     [0] riskKey  expect_signer (v16:49448)                                                      SDK s
 *     [1] market   expect_owner only                                                              SDK r
 *     [2] guard    lev_guard_store (v16:49156-49157)                                              SDK w
 *   op 3 TIGHTEN, v16:49554-49625 (doc v16:49405-49406)
 *     [0] caller         never read (handler starts at index 1, v16:49561); SDK lists it as the fee-payer signer  SDK s
 *     [1] market         expect_owner only (v16:49567)                                            SDK r
 *     [2] guard          lev_guard_store (v16:49624 -> v16:49157)                                 SDK w
 *     [3] depthSource    owner == program, key == ["depth_src", market] PDA (v16:49569-49574), read  SDK r
 *     [4] baseMint       key == pin.base_mint, owner a token program (v16:49580-49584), read      SDK r
 *     [5] poolBaseVault  key == pin.base_vault (v16:49580), parsed read only (v16:49599)          SDK r
 *     [6] holder (opt.)  detected by POSITION: `accounts.get(6)` (v16:49603); must differ from [5] (v16:49604); read  SDK r
 *   op 4 POKE, v16:49798-49858 (doc v16:49407-49408)
 *     [0] caller            never read (v16:49803 starts at 1)                                    SDK s
 *     [1] market            writable required (v16:49809)                                         SDK w
 *     [2] guard             lev_guard_store (v16:49857 -> v16:49157)                              SDK w
 *     [3] vaultLpPortfolio  writable required (v16:49810)                                         SDK w
 *     [4] vaultLpState (opt.)  detected by POSITION/COUNT: `accounts.get(4)` (v16:49814); None = price band only;
 *                              read via load_vault_lp_state (v16:40761-40762, try_borrow_data)   SDK r
 *     [5] vaultLpExt (opt.)    REQUIRED once [4] is present: `ext_ai.ok_or(VaultLpNotBound)` and key == ext PDA
 *                              (v16:49665-49669); may be empty (v16:49670); read only (v16:42068)   SDK r
 *   op 5 LP_STOP, v16:49937-50075 (doc v16:49409-49410)
 *     [0] caller            never read (v16:49943 starts at 1)                                    SDK s
 *     [1] market            writable required (v16:49947)                                         SDK w
 *     [2] guard             writable required (v16:49948)                                         SDK w
 *     [3] vaultLpPortfolio  writable required (v16:49949)                                         SDK w
 *     [4] vaultLpState      required (v16:49946), read only via lev_lp_flows (v16:49954)          SDK r
 *     [5] vaultLpExt        required at its PDA (v16:49954 -> v16:49665-49669), read only         SDK r
 *     [6..] opposing        every index >= 6 (v16:50013 `skip(6)`); program-owned and != [3] (v16:50014);
 *                           expect_writable when cut (v16:50034); the dispatcher's matcher-invalidation watch
 *                           covers 3 and 6..len (v16:18483-18486) and only sees WRITABLE accounts (v16:33944)  SDK w, caller order
 *                           An empty list is legal: it opens a round or errors only on an already-open round (v16:50069).
 *
 * Optional-tail rules: TIGHTEN and POKE detect their tails purely by account COUNT / POSITION (`accounts.get(i)`),
 * never by owner, so a builder must emit nothing past the fixed head when the option is off, and POKE must emit
 * [4] and [5] together. LP_STOP treats EVERY account past [5] as a victim, so nothing else may be appended.
 *
 * Result: 0 mismatches. Every handler requirement is met and every SDK read-only choice is a handler read.
 */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as B from "../src/solana/lev-guard-v22.js";

const pk = (): PublicKey => Keypair.generate().publicKey;

// Literal Rust ids and seeds (independent of the SDK constants).
const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const SYSTEM_PROGRAM = new PublicKey("11111111111111111111111111111111");
const pda = (programId: PublicKey, seeds: Uint8Array[]): PublicKey => PublicKey.findProgramAddressSync(seeds, programId)[0];
/** lg:893 `LEV_GUARD_SEED = b"lev_guard"`, v16:8478 derive_lev_guard `[seed, market]`. */
const rustGuard = (p: PublicKey, m: PublicKey) => pda(p, [Buffer.from("lev_guard"), m.toBuffer()]);
/** v16:544 `VAULT_LP_STATE_SEED = b"vault_lp"`, `[seed, market]` (v16:40763-40768). */
const rustVaultLpState = (p: PublicKey, m: PublicKey) => pda(p, [Buffer.from("vault_lp"), m.toBuffer()]);
/** v16:624 `VAULT_LP_EXT_SEED = b"vault_lp_ext"`, v16:7605 derive_vault_lp_ext `[seed, market]`. */
const rustVaultLpExt = (p: PublicKey, m: PublicKey) => pda(p, [Buffer.from("vault_lp_ext"), m.toBuffer()]);
/** ds:327 `DEPTH_SOURCE_SEED = b"depth_src"`, v16:8309-8316 `[seed, market]`. */
const rustDepthSource = (p: PublicKey, m: PublicKey) => pda(p, [Buffer.from("depth_src"), m.toBuffer()]);
/** v16:54400-54401 `[program_id]` under the upgradeable loader. */
const rustProgramData = (p: PublicKey) => pda(BPF_LOADER_UPGRADEABLE, [p.toBuffer()]);

/** What the handler demands of an account (`need`) and the flags the SDK is pinned to (`sdk`). */
type Flags = "sw" | "s" | "w" | "r";
interface Row {
  name: string;
  key: PublicKey;
  /** Handler requirement: s = is_signer checked, w = is_writable checked or the account is written, "" = neither. */
  need: "" | "s" | "w" | "sw";
  sdk: Flags;
  cite: string;
}

const flagsOf = (m: AccountMeta): Flags => (m.isSigner ? (m.isWritable ? "sw" : "s") : m.isWritable ? "w" : "r");

/** The table must be internally consistent: every SDK flag set covers the handler's requirement. */
function satisfies(sdk: Flags, need: Row["need"]): boolean {
  const s = sdk.includes("s");
  const wr = sdk === "sw" || sdk === "w";
  return (!need.includes("s") || s) && (!need.includes("w") || wr);
}

function expectMatches(ix: TransactionInstruction, programId: PublicKey, rows: readonly Row[]): void {
  expect(ix.programId.equals(programId)).toBe(true);
  expect(ix.keys.map((k, i) => `${i}:${k.pubkey.toBase58()}:${flagsOf(k)}`)).toEqual(
    rows.map((r, i) => `${i}:${r.key.toBase58()}:${r.sdk}`),
  );
  for (const r of rows) expect(satisfies(r.sdk, r.need), `${r.name} (${r.cite}) needs ${r.need}, SDK ${r.sdk}`).toBe(true);
}

// ---------- per-builder tables, written from the Rust ----------

function initRows(p: PublicKey, m: PublicKey, authority: PublicKey): Row[] {
  return [
    { name: "authority", key: authority, need: "sw", sdk: "sw", cite: "v16:49491-49492" },
    { name: "programData", key: rustProgramData(p), need: "", sdk: "r", cite: "v16:49487, v16:49392" },
    { name: "market", key: m, need: "w", sdk: "w", cite: "v16:49493" },
    { name: "guard", key: rustGuard(p, m), need: "w", sdk: "w", cite: "v16:49494" },
    { name: "systemProgram", key: SYSTEM_PROGRAM, need: "", sdk: "r", cite: "v16:49496" },
  ];
}
function adminRows(p: PublicKey, m: PublicKey, ua: PublicKey): Row[] {
  return [
    { name: "upgradeAuthority", key: ua, need: "s", sdk: "s", cite: "v16:49425, v16:49392" },
    { name: "programData", key: rustProgramData(p), need: "", sdk: "r", cite: "v16:49426" },
    { name: "market", key: m, need: "", sdk: "r", cite: "v16:49427, v16:49432" },
    { name: "guard", key: rustGuard(p, m), need: "w", sdk: "w", cite: "v16:49428, v16:49157" },
  ];
}
function reportRows(p: PublicKey, m: PublicKey, risk: PublicKey): Row[] {
  return [
    { name: "riskKey", key: risk, need: "s", sdk: "s", cite: "v16:49445, v16:49448" },
    { name: "market", key: m, need: "", sdk: "r", cite: "v16:49446" },
    { name: "guard", key: rustGuard(p, m), need: "w", sdk: "w", cite: "v16:49447, v16:49157" },
  ];
}
function tightenRows(p: PublicKey, m: PublicKey, caller: PublicKey, mint: PublicKey, vault: PublicKey, holder?: PublicKey): Row[] {
  const rows: Row[] = [
    { name: "caller", key: caller, need: "", sdk: "s", cite: "v16:49561 (index 0 unread)" },
    { name: "market", key: m, need: "", sdk: "r", cite: "v16:49561, v16:49567" },
    { name: "guard", key: rustGuard(p, m), need: "w", sdk: "w", cite: "v16:49562, v16:49157" },
    { name: "depthSource", key: rustDepthSource(p, m), need: "", sdk: "r", cite: "v16:49563, v16:49569-49574" },
    { name: "baseMint", key: mint, need: "", sdk: "r", cite: "v16:49564, v16:49580-49584" },
    { name: "poolBaseVault", key: vault, need: "", sdk: "r", cite: "v16:49565, v16:49599" },
  ];
  if (holder) rows.push({ name: "holder", key: holder, need: "", sdk: "r", cite: "v16:49603-49608" });
  return rows;
}
function pokeRows(p: PublicKey, m: PublicKey, caller: PublicKey, lp: PublicKey, sampleNav: boolean): Row[] {
  const rows: Row[] = [
    { name: "caller", key: caller, need: "", sdk: "s", cite: "v16:49803 (index 0 unread)" },
    { name: "market", key: m, need: "w", sdk: "w", cite: "v16:49803, v16:49809" },
    { name: "guard", key: rustGuard(p, m), need: "w", sdk: "w", cite: "v16:49804, v16:49157" },
    { name: "vaultLpPortfolio", key: lp, need: "w", sdk: "w", cite: "v16:49805, v16:49810" },
  ];
  if (sampleNav) {
    rows.push(
      { name: "vaultLpState", key: rustVaultLpState(p, m), need: "", sdk: "r", cite: "v16:49814, v16:40761-40762" },
      { name: "vaultLpExt", key: rustVaultLpExt(p, m), need: "", sdk: "r", cite: "v16:49815, v16:49665-49669" },
    );
  }
  return rows;
}
function lpStopRows(p: PublicKey, m: PublicKey, caller: PublicKey, lp: PublicKey, opposing: readonly PublicKey[]): Row[] {
  return [
    { name: "caller", key: caller, need: "", sdk: "s", cite: "v16:49943 (index 0 unread)" },
    { name: "market", key: m, need: "w", sdk: "w", cite: "v16:49943, v16:49947" },
    { name: "guard", key: rustGuard(p, m), need: "w", sdk: "w", cite: "v16:49944, v16:49948" },
    { name: "vaultLpPortfolio", key: lp, need: "w", sdk: "w", cite: "v16:49945, v16:49949" },
    { name: "vaultLpState", key: rustVaultLpState(p, m), need: "", sdk: "r", cite: "v16:49946, v16:49954, v16:40761-40762" },
    { name: "vaultLpExt", key: rustVaultLpExt(p, m), need: "", sdk: "r", cite: "v16:49954, v16:49665-49669" },
    ...opposing.map((o, i): Row => ({ name: `opposing[${i}]`, key: o, need: "w", sdk: "w", cite: "v16:50013, v16:50034, v16:18483-18486, v16:33944" })),
  ];
}

const ROUNDS = 40;

describe("lev-guard builders vs percolator-prog a901ab01 handlers: account order and flags", { timeout: 60_000 }, () => {
  it("op 0 INIT (v16:49486-49496): authority sw, programData r, market w, guard w, system r", () => {
    for (let i = 0; i < ROUNDS; i++) {
      const p = pk(), m = pk(), a = pk();
      const ix = B.buildLevGuardInitIxV22({ programId: p, market: m }, a, BigInt(i));
      expectMatches(ix, p, initRows(p, m, a));
      expect(SystemProgram.programId.equals(SYSTEM_PROGRAM)).toBe(true);
    }
  });

  it("op 1 SET_RISK_KEY and op 6 SET_T0 (v16:49425-49428): UA s, programData r, market r, guard w", () => {
    for (let i = 0; i < ROUNDS; i++) {
      const p = pk(), m = pk(), ua = pk();
      const c = { programId: p, market: m };
      expectMatches(B.buildLevGuardSetRiskKeyIxV22(c, ua, i % 2 ? null : pk()), p, adminRows(p, m, ua));
      expectMatches(B.buildLevGuardSetT0IxV22(c, ua, BigInt(i + 1)), p, adminRows(p, m, ua));
    }
  });

  it("op 2 REPORT (v16:49445-49448): risk key s, market r, guard w", () => {
    for (let i = 0; i < ROUNDS; i++) {
      const p = pk(), m = pk(), k = pk();
      const ix = B.buildLevGuardReportIxV22({ programId: p, market: m }, k, { jDumpBps: i, mIndBps: 1, lCapX100: 2, nMultBps: 3 });
      expectMatches(ix, p, reportRows(p, m, k));
    }
  });

  it("op 3 TIGHTEN (v16:49561-49565): 6 fixed; holder appended only when given, at [6] (accounts.get(6), v16:49603)", () => {
    for (let i = 0; i < ROUNDS; i++) {
      const p = pk(), m = pk(), caller = pk(), mint = pk(), vault = pk(), holder = pk();
      const c = { programId: p, market: m };
      const bare = B.buildLevGuardTightenIxV22(c, caller, { baseMint: mint, poolBaseVault: vault });
      expectMatches(bare, p, tightenRows(p, m, caller, mint, vault));
      expect(bare.keys).toHaveLength(6); // accounts.get(6) == None: no holder proof
      const withHolder = B.buildLevGuardTightenIxV22(c, caller, { baseMint: mint, poolBaseVault: vault, holderTokenAccount: holder });
      expectMatches(withHolder, p, tightenRows(p, m, caller, mint, vault, holder));
      expect(withHolder.keys).toHaveLength(7); // nothing past the holder
    }
  });

  it("op 4 POKE (v16:49803-49815): 4 fixed; sampleNav appends state [4] AND ext [5] together, both read-only", () => {
    for (let i = 0; i < ROUNDS; i++) {
      const p = pk(), m = pk(), caller = pk(), lp = pk();
      const c = { programId: p, market: m };
      const band = B.buildLevGuardPokeIxV22(c, caller, { vaultLpPortfolio: lp });
      expectMatches(band, p, pokeRows(p, m, caller, lp, false));
      expect(band.keys).toHaveLength(4); // accounts.get(4) == None: price band only
      expectMatches(B.buildLevGuardPokeIxV22(c, caller, { vaultLpPortfolio: lp, sampleNav: false }), p, pokeRows(p, m, caller, lp, false));
      const nav = B.buildLevGuardPokeIxV22(c, caller, { vaultLpPortfolio: lp, sampleNav: true });
      expectMatches(nav, p, pokeRows(p, m, caller, lp, true));
      // v16:49665: once [4] is present, [5] must exist at the ext PDA, else VaultLpNotBound.
      expect(nav.keys).toHaveLength(6);
    }
  });

  for (const n of [0, 1, 2, 5, 20]) {
    it(`op 5 LP_STOP (v16:49943-49954, v16:50013): 6 fixed + ${n} opposing, writable, in caller order`, () => {
      for (let i = 0; i < ROUNDS / 4; i++) {
        const p = pk(), m = pk(), caller = pk(), lp = pk();
        const opp = Array.from({ length: n }, pk);
        const ix = B.buildLevGuardLpStopIxV22({ programId: p, market: m }, caller, lp, opp);
        expectMatches(ix, p, lpStopRows(p, m, caller, lp, opp));
        expect(ix.keys).toHaveLength(6 + n);
      }
    });
  }

  it("op 5 LP_STOP: default opposing list is empty (6 accounts; legal per v16:50069)", () => {
    const p = pk(), m = pk(), caller = pk(), lp = pk();
    const ix = B.buildLevGuardLpStopIxV22({ programId: p, market: m }, caller, lp);
    expectMatches(ix, p, lpStopRows(p, m, caller, lp, []));
  });

  it("op 5 LP_STOP: the caller's list is passed through unchanged (duplicates kept; the program skips a touched key)", () => {
    const p = pk(), m = pk(), caller = pk(), lp = pk();
    const a = pk(), b = pk();
    const opp = [b, a, b];
    const ix = B.buildLevGuardLpStopIxV22({ programId: p, market: m }, caller, lp, opp);
    expectMatches(ix, p, lpStopRows(p, m, caller, lp, opp));
  });
});

describe("table self-checks (the Rust requirement vs the pinned SDK flags)", () => {
  it("every pinned SDK flag set satisfies the handler requirement", () => {
    const p = pk(), m = pk(), k = pk();
    const all = [
      ...initRows(p, m, k), ...adminRows(p, m, k), ...reportRows(p, m, k), ...tightenRows(p, m, k, pk(), pk(), pk()),
      ...pokeRows(p, m, k, pk(), true), ...lpStopRows(p, m, k, pk(), [pk(), pk()]),
    ];
    for (const r of all) expect(satisfies(r.sdk, r.need), `${r.name} ${r.cite}`).toBe(true);
  });

  it("satisfies() rejects a missing signer or a missing writable", () => {
    expect(satisfies("r", "w")).toBe(false);
    expect(satisfies("s", "w")).toBe(false);
    expect(satisfies("w", "s")).toBe(false);
    expect(satisfies("w", "sw")).toBe(false);
    expect(satisfies("s", "sw")).toBe(false);
    expect(satisfies("sw", "sw")).toBe(true);
  });

  it("the SDK's own PDA helpers agree with the literal-seed PDAs used above", () => {
    const p = pk(), m = pk();
    expect(B.deriveLevGuardV22(p, m)[0].equals(rustGuard(p, m))).toBe(true);
    expect(B.deriveVaultLpStateV22(p, m)[0].equals(rustVaultLpState(p, m))).toBe(true);
    expect(B.deriveVaultLpExtV22(p, m)[0].equals(rustVaultLpExt(p, m))).toBe(true);
    expect(B.deriveProgramDataV22(p)[0].equals(rustProgramData(p))).toBe(true);
  });
});
