/**
 * Differential test: tag 103 VaultLpAllocate accounts, data length and amount bounds vs the v2.2 program.
 * No cargo, no RPC. Every Rust row below was read with `git show` from
 *
 *   dcccrypto/percolator-prog `feat/v22-rc23-2026-10-22` @ 6dc0c019801c254ef9ed387173c27d0216798676 (2026-12-13 tip)
 *
 *   src/v16_program.rs
 *     handle_vault_lp_allocate :45087. account(accounts, i) for [0..8] :45092-45100 (account() :47850 gives
 *       NotEnoughAccountKeys). expect_signer(cranker) :45101. expect_writable cranker/market/vault_lp/lp/own/sib
 *       :45102-45107. amount == 0 refused with VaultLpAllocateRefused (Custom 100, :1986) at :45111.
 *     load_or_create_vault_lp_ext :42386. expect_writable(ext) :42395 (always). expect_writable(registry) :42407
 *       and the registry write :42426 happen only when the ext does not exist yet. system program key checked :42402
 *       (create path only, never written).
 *     load_bond_tranche_if_flagged(.., 9, ..) :45155 -> :46357. [9] is read only when the registry bond flag is set
 *       (:46364), then it is required (:46367). load_bond_tranche :46336 never calls expect_writable.
 *     lev_nav_flow_begin(.., guard_idx 10, ext_idx 7, ..) :45160 -> :50085. [10] is FIXED (accounts.get(10), not a
 *       search). A missing or wrong key on a growth market is LevGuardInvalid (Custom 134, :2149) at :50102 / :50108.
 *       It is skipped when growth is off. When the guard is initialised it must be writable (:50115).
 *       lev_nav_flow_end :45229 also uses [10].
 *     Instruction::decode :10603. arm `103 =>` :11403 reads one u128 (read_u128 :12943, < 16 bytes ->
 *       InvalidInstructionData). Trailing bytes refused :11600-11602. encode :12748-12750.
 *
 * The P2b specs (ACCOUNTS_VAULT_LP_ALLOCATE_P2B / _BOND_P2B, buildVaultLpAllocateIxP2b) are the 9 base accounts
 * (plus the tranche at [9]). On rc23 the full form is 11 accounts: `buildVaultLpAllocateIxV22` appends a pad (or the
 * tranche) at [9] and the guard at [10]. The P2b list alone is refused with 134 on a growth market (pinned below).
 *
 * A `live` block re-reads the cited lines with `git show` when the sibling repo has the commit (PERCOLATOR_PROG_DIR,
 * default ~/agent-work/percolator-prog). Elsewhere (CI) it is skipped and the hand table stands.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import type { AccountMeta, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as S from "../src/index.js";

const PROG_SHA = "6dc0c019801c254ef9ed387173c27d0216798676";

// ---- Rust side, by hand from PROG_SHA ----

type Row = { idx: number; name: string; signer: boolean; writable: boolean; line: number; when: string };

/** Accounts as handle_vault_lp_allocate reads them. writable = the handler needs the write bit in some reachable path. */
const RUST_ROWS: readonly Row[] = [
  { idx: 0, name: "cranker", signer: true, writable: true, line: 45092, when: "signer :45101, writable :45102 (pays ext rent)" },
  { idx: 1, name: "market", signer: false, writable: true, line: 45093, when: "writable :45103" },
  { idx: 2, name: "registry", signer: false, writable: true, line: 45094, when: "writable :42407 + written :42426 on ext creation" },
  { idx: 3, name: "vaultLpState", signer: false, writable: true, line: 45095, when: "writable :45104" },
  { idx: 4, name: "lpPortfolio", signer: false, writable: true, line: 45096, when: "writable :45105" },
  { idx: 5, name: "ledger", signer: false, writable: true, line: 45097, when: "writable :45106" },
  { idx: 6, name: "siblingLedger", signer: false, writable: true, line: 45098, when: "writable :45107" },
  { idx: 7, name: "vaultLpExt", signer: false, writable: true, line: 45099, when: "writable :42395 always, written :45228" },
  { idx: 8, name: "systemProgram", signer: false, writable: false, line: 45100, when: "key checked :42402 on creation only" },
  { idx: 9, name: "bondTranche", signer: false, writable: false, line: 45155, when: "read only when bond flag set (:46364); no expect_writable" },
  { idx: 10, name: "levGuard", signer: false, writable: true, line: 45160, when: "fixed slot; required on growth (:50102/:50108); writable :50115" },
];

type Market = { bond: boolean; growth: boolean; guardInit: boolean; extExists: boolean };
type Ids = { programId: PublicKey; market: PublicKey };

/**
 * The account-shape refusals of handle_vault_lp_allocate, in the handler's order. State checks (owners, PDAs of the
 * ledgers, mode, solvency) need account data and are out of scope; the keys checked here are the ones the SDK picks.
 */
function rsAccounts(metas: readonly AccountMeta[], m: Market, ids: Ids): string {
  const acc = (i: number): AccountMeta => {
    const a = metas[i];
    if (!a) throw new Error("NotEnoughAccountKeys"); // account() :47850
    return a;
  };
  try {
    for (let i = 0; i <= 8; i++) acc(i); // :45092-45100
    if (!acc(0).isSigner) return "ExpectedSigner"; // :45101
    for (const i of [0, 1, 3, 4, 5, 6]) if (!acc(i).isWritable) return "ExpectedWritable"; // :45102-45107
    if (!acc(7).isWritable) return "ExpectedWritable"; // :42395
    if (!m.extExists) {
      if (!acc(7).pubkey.equals(S.deriveVaultLpExtP2b(ids.programId, ids.market)[0])) return "InvalidAccountKey"; // :42400
      if (!acc(8).pubkey.equals(SystemProgram.programId)) return "InvalidInstruction"; // :42402
      if (!acc(2).isWritable) return "ExpectedWritable"; // :42407
    }
    if (m.bond) {
      // :46367, load_bond_tranche :46336 (owner :46341, then key == PDA at the stored bump): IllegalOwner or BondConfigInvalid
      if (!acc(9).pubkey.equals(S.deriveBondTrancheV22(ids.programId, ids.market)[0])) return "BondTrancheRefused";
    }
    const guard = metas[10]; // accounts.get(10) :50100
    const guardPda = S.deriveLevGuardV22(ids.programId, ids.market)[0];
    if (!guard) return m.growth ? "LevGuardInvalid" : "ok"; // :50102
    if (!guard.pubkey.equals(guardPda)) return m.growth ? "LevGuardInvalid" : "ok"; // :50108
    if (!m.guardInit) return "ok"; // :50112
    if (!guard.isWritable) return "ExpectedWritable"; // :50115
    return "ok";
  } catch (e) {
    return (e as Error).message;
  }
}

/** Instruction::decode for tag 103: :10603 split_first, :11403 read_u128 (:12943), trailing refusal :11600. */
function rsDecode(data: Uint8Array): { ok: true; amount: bigint } | { ok: false; err: string } {
  if (data.length === 0 || data[0] !== 103) return { ok: false, err: "InvalidInstructionData" };
  const rest = data.subarray(1);
  if (rest.length < 16) return { ok: false, err: "InvalidInstructionData" };
  if (rest.length > 16) return { ok: false, err: "InvalidInstructionData" };
  let v = 0n;
  for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(rest[i]!);
  return { ok: true, amount: v };
}

/** The handler's own amount check (:45111), before any state is loaded. */
const rsAmount = (amount: bigint): string => (amount === 0n ? "VaultLpAllocateRefused" : "ok");

// ---- fixtures ----

const pk = (): PublicKey => Keypair.generate().publicKey;
const programId = pk(), market = pk(), lpPortfolio = pk(), cranker = pk();
const ids = { programId, market };
const m = { programId, market, registryDomain: 1, lpPortfolio };
const flags = (ix: TransactionInstruction): [boolean, boolean][] => ix.keys.map((k) => [k.isSigner, k.isWritable]);

const MARKETS: Record<string, Market> = {};
for (const bond of [false, true]) for (const growth of [false, true]) for (const guardInit of [false, true]) for (const extExists of [false, true]) {
  MARKETS[`bond=${+bond} growth=${+growth} guard=${+guardInit} ext=${+extExists}`] = { bond, growth, guardInit, extExists };
}

describe(`tag 103 accounts vs handle_vault_lp_allocate @ ${PROG_SHA.slice(0, 8)}`, () => {
  it("ACCOUNTS_VAULT_LP_ALLOCATE_P2B == Rust rows [0..8] (name, signer, writable)", () => {
    const sdk = S.ACCOUNTS_VAULT_LP_ALLOCATE_P2B.map((a, idx) => ({ idx, name: a.name, signer: a.signer, writable: a.writable }));
    expect(sdk).toEqual(RUST_ROWS.slice(0, 9).map(({ idx, name, signer, writable }) => ({ idx, name, signer, writable })));
  });

  it("ACCOUNTS_VAULT_LP_ALLOCATE_BOND_P2B == Rust rows [0..9]; bondTranche read-only", () => {
    const sdk = S.ACCOUNTS_VAULT_LP_ALLOCATE_BOND_P2B.map((a, idx) => ({ idx, name: a.name, signer: a.signer, writable: a.writable }));
    expect(sdk).toEqual(RUST_ROWS.slice(0, 10).map(({ idx, name, signer, writable }) => ({ idx, name, signer, writable })));
  });

  it("buildVaultLpAllocateIxV22 is the full 11-account rc23 form: flags == Rust rows, keys == the PDAs the handler checks", () => {
    for (const bond of [false, true]) {
      const ix = S.buildVaultLpAllocateIxV22(m, cranker, S.U128_MAX_P2B, { bondTranche: bond });
      expect(ix.keys).toHaveLength(11);
      const want = RUST_ROWS.map((r) => [r.signer, r.writable] as [boolean, boolean]);
      expect(flags(ix)).toEqual(want);
      expect(ix.keys[0]!.pubkey.equals(cranker)).toBe(true);
      expect(ix.keys[1]!.pubkey.equals(market)).toBe(true);
      expect(ix.keys[2]!.pubkey.equals(S.deriveLpVaultRegistry(programId, market)[0])).toBe(true);
      expect(ix.keys[3]!.pubkey.equals(S.deriveVaultLpStateP3(programId, market)[0])).toBe(true);
      expect(ix.keys[4]!.pubkey.equals(lpPortfolio)).toBe(true);
      expect(ix.keys[5]!.pubkey.equals(S.deriveLpBackingLedger(programId, market, 1)[0])).toBe(true);
      expect(ix.keys[6]!.pubkey.equals(S.deriveLpBackingLedger(programId, market, 0)[0])).toBe(true);
      expect(ix.keys[7]!.pubkey.equals(S.deriveVaultLpExtP2b(programId, market)[0])).toBe(true);
      expect(ix.keys[8]!.pubkey.equals(SystemProgram.programId)).toBe(true);
      // [9]: the tranche on a bond market, else a pad the handler never reads
      expect(ix.keys[9]!.pubkey.equals(bond ? S.deriveBondTrancheV22(programId, market)[0] : SystemProgram.programId)).toBe(true);
      expect(ix.keys[10]!.pubkey.equals(S.deriveLevGuardV22(programId, market)[0])).toBe(true);
    }
    expect(S.NAV_FLOW_TAILS_V22[103]).toMatchObject({ base: 9, ext: 7, bondSlot: 9, guard: 10, full: 11 });
  });

  // Rows: [builder, market] -> the handler's first account-shape refusal. Expected outcomes are written by hand.
  const p2b = (bond: boolean) => S.buildVaultLpAllocateIxP2b(m, cranker, 1n, { bondTranche: bond });
  const v22 = (bond: boolean) => S.buildVaultLpAllocateIxV22(m, cranker, 1n, { bondTranche: bond });
  const expected = (builder: "p2b" | "v22", bondOpt: boolean, mk: Market): string => {
    if (mk.bond && !bondOpt) return builder === "p2b" ? "NotEnoughAccountKeys" : "BondTrancheRefused";
    if (builder === "p2b" && mk.growth) return "LevGuardInvalid"; // no [10]
    return "ok";
  };
  for (const [label, mk] of Object.entries(MARKETS)) {
    for (const bondOpt of [false, true]) {
      it(`${label} bondTranche=${bondOpt}: p2b -> ${expected("p2b", bondOpt, mk)}, v22 -> ${expected("v22", bondOpt, mk)}`, () => {
        expect(rsAccounts(p2b(bondOpt).keys, mk, ids)).toBe(expected("p2b", bondOpt, mk));
        expect(rsAccounts(v22(bondOpt).keys, mk, ids)).toBe(expected("v22", bondOpt, mk));
      });
    }
  }

  it("each flag the SDK sets is load-bearing: clearing any one the handler checks is refused", () => {
    const mk: Market = { bond: true, growth: true, guardInit: true, extExists: false };
    const base = v22(true).keys;
    expect(rsAccounts(base, mk, ids)).toBe("ok");
    for (const r of RUST_ROWS) {
      if (r.signer) {
        const k = base.map((x, i) => (i === r.idx ? { ...x, isSigner: false } : x));
        expect(rsAccounts(k, mk, ids), `${r.name} signer`).toBe("ExpectedSigner");
      }
      if (r.writable) {
        const k = base.map((x, i) => (i === r.idx ? { ...x, isWritable: false } : x));
        expect(rsAccounts(k, mk, ids), `${r.name} writable`).toBe("ExpectedWritable");
      }
    }
  });

  it("[10] is a fixed slot: the guard at [9] on a non-bond growth market (10 accounts) is refused", () => {
    const k = v22(false).keys.filter((_, i) => i !== 9);
    expect(k).toHaveLength(10);
    expect(rsAccounts(k, { bond: false, growth: true, guardInit: true, extExists: true }, ids)).toBe("LevGuardInvalid");
  });
});

describe("tag 103 data length and amount bounds vs Instruction::decode + :45111", () => {
  const amounts: [string, bigint, string][] = [
    ["0", 0n, "VaultLpAllocateRefused"],
    ["1", 1n, "ok"],
    ["u64::MAX", (1n << 64n) - 1n, "ok"],
    ["u64::MAX + 1", 1n << 64n, "ok"],
    ["u128::MAX", S.U128_MAX_P2B, "ok"],
  ];
  for (const [label, amount, rust] of amounts) {
    it(`amount ${label}: program ${rust}; SDK ${rust === "ok" ? "encodes 17 bytes the decoder round-trips" : "throws before sending"}`, () => {
      expect(rsAmount(amount)).toBe(rust);
      if (rust === "ok") {
        const d = S.encodeVaultLpAllocateP2b(amount);
        expect(d.length).toBe(17);
        expect(rsDecode(d)).toEqual({ ok: true, amount });
        expect(Buffer.from(S.buildVaultLpAllocateIxV22(m, cranker, amount).data).equals(Buffer.from(d))).toBe(true);
      } else {
        expect(() => S.encodeVaultLpAllocateP2b(amount)).toThrow(/amount must be in 1\.\./);
        expect(() => S.buildVaultLpAllocateIxV22(m, cranker, amount)).toThrow(/amount must be in 1\.\./);
      }
    });
  }

  it("u128::MAX + 1 and negatives are not encodable (the u128 field cannot hold them)", () => {
    expect(() => S.encodeVaultLpAllocateP2b(S.U128_MAX_P2B + 1n)).toThrow();
    expect(() => S.encodeVaultLpAllocateP2b(-1n)).toThrow();
  });

  it("model check (no SDK): rsDecode accepts only 17 bytes, as read_u128 :12944 + trailing refusal :11600", () => {
    const good = S.encodeVaultLpAllocateP2b(12345n);
    for (let n = 1; n <= 40; n++) {
      const d = new Uint8Array(n);
      d.set(good.subarray(0, Math.min(n, 17)));
      expect(rsDecode(d).ok, `len ${n}`).toBe(n === 17);
    }
  });
});

// ---- Live re-read of the cited lines (skipped without the sibling repo / commit) ----

const PROG_DIR = process.env.PERCOLATOR_PROG_DIR ?? join(homedir(), "agent-work", "percolator-prog");

function hasCommit(sha: string): boolean {
  if (!existsSync(PROG_DIR)) return false;
  try {
    execFileSync("git", ["-C", PROG_DIR, "cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasCommit(PROG_SHA))(`live: percolator-prog @ ${PROG_SHA.slice(0, 8)} src/v16_program.rs`, () => {
  const lines = (): string[] =>
    execFileSync("git", ["-C", PROG_DIR, "show", `${PROG_SHA}:src/v16_program.rs`], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n");
  const at = (src: string[], n: number): string => src[n - 1]!.trim();

  it("the cited lines say what the table says", () => {
    const src = lines();
    const want: [number, string][] = [
      [1986, "VaultLpAllocateRefused = 100,"],
      [2149, "LevGuardInvalid = 134,"],
      [11403, "103 => Self::VaultLpAllocate {"],
      [11404, "amount: read_u128(&mut rest)?,"],
      [11600, "if !rest.is_empty() {"],
      [11601, "return Err(ProgramError::InvalidInstructionData);"],
      [12943, "fn read_u128(input: &mut &[u8]) -> Result<u128, ProgramError> {"],
      [12944, "if input.len() < 16 {"],
      [45087, "fn handle_vault_lp_allocate<'a>("],
      [45101, "expect_signer(cranker)?;"],
      [45111, "if amount == 0 {"],
      [42395, "expect_writable(ext_ai)?;"],
      [42407, "expect_writable(registry_ai)?;"],
      [45155, "let bond_claim = match load_bond_tranche_if_flagged(program_id, accounts, 9, market_ai.key, &registry)? {"],
      [45160, "let nav_before = lev_nav_flow_begin(program_id, accounts, 10, 7, market_ai, lp_ai, vault_lp_ai)?;"],
      [45229, "lev_nav_flow_end(program_id, accounts, 10, 7, market_ai, lp_ai, vault_lp_ai, nav_before, (0, 0))"],
      [50100, "let guard_ai = match accounts.get(guard_idx) {"],
      [50102, "None if growth_on => return Err(PercolatorError::LevGuardInvalid.into()),"],
      [50108, "return Err(PercolatorError::LevGuardInvalid.into());"],
      [50112, "if guard_ai.owner != program_id || guard_ai.data_is_empty() {"],
      [42400, "expect_key(ext_ai, &pda)?;"],
      [42402, "return Err(PercolatorError::InvalidInstruction.into());"],
      [42426, "state::write_lp_vault_registry(&mut registry_ai.try_borrow_mut_data()?, registry)?;"],
      [46364, "if !state::registry_bond_tranche(registry)? {"],
      [46367, "let ai = account(accounts, idx)?;"],
      [50115, "expect_writable(guard_ai)?;"],
    ];
    for (const [n, text] of want) expect(at(src, n), `:${n}`).toBe(text);
    const names = ["cranker", "market_ai", "registry_ai", "vault_lp_ai", "lp_ai", "own_ledger_ai", "sibling_ledger_ai", "ext_ai", "system_program_ai"];
    names.forEach((v, i) => expect(at(src, 45092 + i)).toBe(`let ${v} = account(accounts, ${i})?;`));
    const writ = ["cranker", "market_ai", "vault_lp_ai", "lp_ai", "own_ledger_ai", "sibling_ledger_ai"];
    writ.forEach((v, i) => expect(at(src, 45102 + i)).toBe(`expect_writable(${v})?;`));
  });

  it("no other expect_writable / expect_signer in handle_vault_lp_allocate or load_bond_tranche", () => {
    const src = lines();
    const body = src.slice(45087 - 1, 45230).join("\n");
    expect(body.match(/expect_writable\(/g)).toHaveLength(6);
    expect(body.match(/expect_signer\(/g)).toHaveLength(1);
    const tranche = src.slice(46336 - 1, 46352).join("\n");
    expect(tranche).not.toMatch(/expect_writable/);
  });
});
