/**
 * Differential test: every SDK path that ends in a wrapper CloseSlab, against the beta-gate CloseSlab rule of the
 * program (not against a pinned PDA string). On a `devnet,beta-gate` wrapper, CloseSlab must carry the market's
 * `["beta_market", market]` record as its LAST account; the wrapper pops it before the handler runs.
 *
 * Rust sources read with `git show` only (no checkout, no cargo):
 *
 *   percolator-prog  origin/feat/v22-rc23-2026-10-22 @ 6dc0c019801c254ef9ed387173c27d0216798676
 *     src/beta_gate_v22.rs:147   MARKET_SEED = b"beta_market"
 *     src/v16_program.rs:10837   tag 13 decodes to CloseSlab (41 / 84 / 90: :11066 / :11208 / :11291)
 *     src/v16_program.rs:17114   process_instruction runs beta_gate_pre(program_id, accounts, &ix) before dispatch
 *     src/v16_program.rs:56000   beta_class: CloseSlab => C::CloseSlab (the only CloseSlab-class tag)
 *     src/v16_program.rs:56011,56023,56024,56029  WithdrawInsurance (41) / WithdrawProtocolFee (84) /
 *                                WithdrawCreatorFee (90) are C::Exempt: passed through untouched
 *     src/v16_program.rs:56255-56269  the CloseSlab branch of beta_gate_pre: market = accounts[1] (full list),
 *                                record = split_last, find_program_address([MARKET_SEED, market], program_id),
 *                                mismatch -> beta_invalid() (145, :2197, :54860); bond held -> 152 (:2228, doc :2224);
 *                                Ok -> handler gets `body` (everything but the last account)
 *   percolator-stake #356 merge 00f4256caa80191522a8e63e533a9f532a66c306 (AdminCloseSlab forwards the tail)
 *     src/instruction.rs:1043    tag 30 => AdminCloseSlab
 *     src/processor.rs:4714,4721 [2] market, [9] wrapper program
 *     src/processor.rs:4797-4807 cpi_close_slab(percolator_program, ..., accounts.get(10..))
 *     src/cpi.rs:976,982         CPI data tag 13
 *     src/cpi.rs:1006-1031       wrapper keys = [pool(s,w), market(w), vault(w), vault_auth, dest(w), token, mint(w),
 *                                ...tail (never signer, writable as passed)], program_id = percolator_program
 *
 * The program rules are transcribed below as two small models (`betaGatePre`, `stakeTag30Cpi`); each Rust line they
 * rest on is kept as a literal in `PROG` / `STAKE`. When the repos sit next to this one (`~/agent-work/percolator-prog`,
 * `~/agent-work/percolator-stake`, or PERCOLATOR_PROG_DIR / PERCOLATOR_STAKE_DIR) and hold the pinned commits, the last
 * block re-reads each line with `git show <sha>:<file>` and checks the literal; the seed bytes used by the model are
 * parsed from the MARKET_SEED line. CI (no sibling repos) skips that block; the model checks still run.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { planCloseSlabAttempt, planPayeeGraceCloseSequenceV22 } from "../src/solana/market-lifecycle.js";
import type { CloseSlabAttemptArgs } from "../src/solana/market-lifecycle.js";
import { adminCloseSlabAccounts } from "../src/solana/stake.js";
import type { AdminCloseSlabAccounts } from "../src/solana/stake.js";
import { buildAdminCloseSlabIx } from "../src/solana/stake-wind-down.js";

const PROG_SHA = "6dc0c019801c254ef9ed387173c27d0216798676";
const STAKE_SHA = "00f4256caa80191522a8e63e533a9f532a66c306";

interface Line { file: string; line: number; text: string }

/** percolator-prog lines the model rests on (trimmed). */
const PROG = {
  marketSeed: { file: "src/beta_gate_v22.rs", line: 147, text: 'pub const MARKET_SEED: &[u8] = b"beta_market";' },
  tag13: { file: "src/v16_program.rs", line: 10837, text: "13 => Self::CloseSlab {" },
  preCall: { file: "src/v16_program.rs", line: 17114, text: "let (accounts, beta_post) = beta_gate_pre(program_id, accounts, &ix)?;" },
  dispatch: { file: "src/v16_program.rs", line: 17118, text: "dispatch_decoded(program_id, accounts, ix)?;" },
  invalidCode: { file: "src/v16_program.rs", line: 2197, text: "BetaGateInvalid = 145," },
  bondCode: { file: "src/v16_program.rs", line: 2228, text: "BetaBondUnsettled = 152," },
  bondDocLast: { file: "src/v16_program.rs", line: 2224, text: '/// settled yet (its `["beta_market", market]` record, which CloseSlab must carry as its' },
  betaInvalid: { file: "src/v16_program.rs", line: 54861, text: "PercolatorError::BetaGateInvalid.into()" },
  tag41: { file: "src/v16_program.rs", line: 11066, text: "41 => Self::WithdrawInsurance {" },
  tag84: { file: "src/v16_program.rs", line: 11208, text: "84 => Self::WithdrawProtocolFee {" },
  tag90: { file: "src/v16_program.rs", line: 11291, text: "90 => Self::WithdrawCreatorFee {" },
  classClose: { file: "src/v16_program.rs", line: 56000, text: "I::CloseSlab { .. } => C::CloseSlab," },
  classWithdrawInsurance: { file: "src/v16_program.rs", line: 56011, text: "| I::WithdrawInsurance { .. }" },
  classWithdrawProtocolFee: { file: "src/v16_program.rs", line: 56023, text: "| I::WithdrawProtocolFee { .. }" },
  classWithdrawCreatorFee: { file: "src/v16_program.rs", line: 56024, text: "| I::WithdrawCreatorFee { .. }" },
  classExemptEnd: { file: "src/v16_program.rs", line: 56029, text: "| I::VaultLpConvertPnl { .. } => C::Exempt," },
  exemptPass: { file: "src/v16_program.rs", line: 56253, text: "return Ok((accounts, BetaPost::Nothing));" },
  closeBranch: { file: "src/v16_program.rs", line: 56255, text: "if class == BetaClass::CloseSlab {" },
  marketIdx: { file: "src/v16_program.rs", line: 56256, text: "let market_ai = account(accounts, 1)?;" },
  splitLast: { file: "src/v16_program.rs", line: 56257, text: "let (rec_ai, body) = accounts.split_last().ok_or_else(beta_invalid)?;" },
  derive: { file: "src/v16_program.rs", line: 56259, text: "Pubkey::find_program_address(&[bg::MARKET_SEED, market_ai.key.as_ref()], program_id);" },
  compare: { file: "src/v16_program.rs", line: 56260, text: "if *rec_ai.key != addr {" },
  holdsBond: { file: "src/v16_program.rs", line: 56263, text: "let holds_bond = rec_ai.owner == program_id" },
  bondErr: { file: "src/v16_program.rs", line: 56267, text: "return Err(beta_err(bg::Refusal::BondUnsettled));" },
  bodyOut: { file: "src/v16_program.rs", line: 56269, text: "return Ok((body, BetaPost::Nothing));" },
} as const satisfies Record<string, Line>;

/** percolator-stake lines (#356 merge). */
const STAKE = {
  tag30: { file: "src/instruction.rs", line: 1043, text: "30 => {" },
  tag30ok: { file: "src/instruction.rs", line: 1047, text: "Ok(Self::AdminCloseSlab)" },
  market: { file: "src/processor.rs", line: 4714, text: "let market = next_account_info(accounts_iter)?; // 2: [writable] wrapper market" },
  wrapperProg: { file: "src/processor.rs", line: 4721, text: "let percolator_program = next_account_info(accounts_iter)?; // 9: wrapper program" },
  cpiCall: { file: "src/processor.rs", line: 4797, text: "cpi::cpi_close_slab(" },
  cpiTail: { file: "src/processor.rs", line: 4807, text: "accounts.get(10..).unwrap_or(&[])," },
  cpiTagConst: { file: "src/cpi.rs", line: 976, text: "const TAG_CLOSE_SLAB: u8 = 13;" },
  cpiTagPush: { file: "src/cpi.rs", line: 982, text: "data.push(TAG_CLOSE_SLAB);" },
  m0: { file: "src/cpi.rs", line: 1007, text: "AccountMeta::new(*pool_pda.key, true)," },
  m1: { file: "src/cpi.rs", line: 1008, text: "AccountMeta::new(*market.key, false)," },
  m2: { file: "src/cpi.rs", line: 1009, text: "AccountMeta::new(*wrapper_vault.key, false)," },
  m3: { file: "src/cpi.rs", line: 1010, text: "AccountMeta::new_readonly(*wrapper_vault_auth.key, false)," },
  m4: { file: "src/cpi.rs", line: 1011, text: "AccountMeta::new(*dest_token.key, false)," },
  m5: { file: "src/cpi.rs", line: 1012, text: "AccountMeta::new_readonly(*token_program.key, false)," },
  m6: { file: "src/cpi.rs", line: 1013, text: "AccountMeta::new(*mint.key, false)," },
  tailLoop: { file: "src/cpi.rs", line: 1024, text: "for ai in aux_tail {" },
  tailW: { file: "src/cpi.rs", line: 1026, text: "AccountMeta::new(*ai.key, false)" },
  tailR: { file: "src/cpi.rs", line: 1028, text: "AccountMeta::new_readonly(*ai.key, false)" },
  cpiProg: { file: "src/cpi.rs", line: 1033, text: "program_id: *percolator_program.key," },
} as const satisfies Record<string, Line>;

/** Seed bytes, parsed from the prog MARKET_SEED line (not from the SDK constant). */
const SEED = Buffer.from(/b"([^"]+)"/.exec(PROG.marketSeed.text)![1], "utf8");
const BETA_GATE_INVALID = Number(/= (\d+),/.exec(PROG.invalidCode.text)![1]);
const STAKE_TAG = Number(/^(\d+) =>/.exec(STAKE.tag30.text)![1]);
const CPI_TAG = Number(/= (\d+);/.exec(STAKE.cpiTagConst.text)![1]);
const CLOSE_TAG = Number(/^(\d+) =>/.exec(PROG.tag13.text)![1]);
const EXEMPT_TAGS = [PROG.tag41, PROG.tag84, PROG.tag90].map((l) => Number(/^(\d+) =>/.exec(l.text)![1]));

interface Meta { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }
type PreResult = { ok: true; body: Meta[] } | { ok: false; err: number | "NotEnoughAccountKeys" };

/**
 * prog `beta_gate_pre` (v16_program.rs:56241-56270) for the tags the close paths send. CloseSlab (13): market is
 * accounts[1] of the FULL list (:56256, read before the pop), the record is the last account (:56257), it must be
 * find_program_address([MARKET_SEED, market], program_id) (:56259-56262), the handler gets the rest (:56269).
 * Tags 41 / 84 / 90 are Exempt (:56011-56029) and pass through untouched (:56253). The bond check (152) depends on
 * on-chain state, not on the SDK, so the model assumes a settled record.
 */
function betaGatePre(programId: PublicKey, keys: readonly Meta[], data: Uint8Array): PreResult {
  const tag = data[0];
  if (tag !== CLOSE_TAG) {
    if (!EXEMPT_TAGS.includes(tag)) throw new Error(`model: tag ${tag} is not classified here`);
    return { ok: true, body: [...keys] };
  }
  if (keys.length < 2) return { ok: false, err: "NotEnoughAccountKeys" };
  const market = keys[1].pubkey;
  const rec = keys[keys.length - 1];
  const [addr] = PublicKey.findProgramAddressSync([SEED, market.toBuffer()], programId);
  if (!rec.pubkey.equals(addr)) return { ok: false, err: BETA_GATE_INVALID };
  return { ok: true, body: keys.slice(0, -1) };
}

/** stake tag 30 -> wrapper CloseSlab (stake processor.rs:4710-4807, cpi.rs:979-1035). */
function stakeTag30Cpi(ix: TransactionInstruction): { programId: PublicKey; keys: Meta[]; data: Uint8Array } {
  expect(ix.data[0]).toBe(STAKE_TAG);
  expect(ix.data.length).toBe(1);
  const k = ix.keys;
  if (k.length < 10) throw new Error("NotEnoughAccountKeys");
  const m = (i: number, isSigner: boolean, isWritable: boolean): Meta => ({ pubkey: k[i].pubkey, isSigner, isWritable });
  return {
    programId: k[9].pubkey,
    keys: [
      m(1, true, true), m(2, false, true), m(3, false, true), m(4, false, false), m(5, false, true), m(6, false, false),
      m(7, false, true),
      ...k.slice(10).map((x) => ({ pubkey: x.pubkey, isSigner: false, isWritable: x.isWritable })),
    ],
    data: Uint8Array.of(CPI_TAG, 0, 0, 0, 0, 0, 0, 0, 0),
  };
}

const show = (ms: readonly Meta[]) => ms.map((m) => `${m.pubkey.toBase58()}:${m.isSigner ? "s" : "-"}${m.isWritable ? "w" : "r"}`);
const recordOf = (programId: PublicKey, market: PublicKey) =>
  PublicKey.findProgramAddressSync([SEED, market.toBuffer()], programId)[0];

// Deterministic keys (any 32 bytes is a valid PublicKey; no keygen).
let seq = 1;
const key = (): PublicKey => {
  const b = Buffer.alloc(32);
  b.writeUInt32LE(seq++, 0);
  b[31] = 0x5a;
  return new PublicKey(b);
};
// A fresh wrapper id (not any id hardcoded in src/config), so a builder that ignored programId would fail.
const WRAPPER = key();
const STAKE_PROGRAM = key();

/** For one wrapper instruction list: every CloseSlab passes the beta-gate model and hands the handler `plain`. */
function expectBetaGateClose(gated: readonly TransactionInstruction[], plain: readonly TransactionInstruction[], market: PublicKey) {
  expect(gated.length).toBe(plain.length);
  const rec = recordOf(WRAPPER, market);
  let closes = 0;
  gated.forEach((ix, i) => {
    const p = plain[i];
    expect(Buffer.from(ix.data).equals(Buffer.from(p.data))).toBe(true);
    expect(ix.programId.equals(p.programId)).toBe(true);
    if (!ix.programId.equals(WRAPPER)) {
      // ATA create (tag 90 leg): not a wrapper ix, never carries the record.
      expect(show(ix.keys)).toEqual(show(p.keys));
      return;
    }
    const pre = betaGatePre(ix.programId, ix.keys, ix.data);
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;
    // Handler sees exactly the non-beta list: same order, same flags (record after the aux tail, nothing else moved).
    expect(show(pre.body)).toEqual(show(p.keys));
    if (ix.data[0] === CLOSE_TAG) {
      closes++;
      const last = ix.keys[ix.keys.length - 1];
      expect(last.pubkey.equals(rec)).toBe(true);
      expect([last.isSigner, last.isWritable]).toEqual([false, false]);
      expect(ix.keys[1].pubkey.equals(market)).toBe(true);
    } else {
      expect(ix.keys.some((k) => k.pubkey.equals(rec))).toBe(false);
    }
  });
  expect(closes).toBe(1);
  // Plain list: no record anywhere, and a beta-gate wrapper would refuse it 145 (so the flag matters).
  for (const ix of plain) expect(ix.keys.some((k) => k.pubkey.equals(rec))).toBe(false);
  const plainClose = plain.find((ix) => ix.programId.equals(WRAPPER) && ix.data[0] === CLOSE_TAG)!;
  expect(betaGatePre(WRAPPER, plainClose.keys, plainClose.data)).toEqual({ ok: false, err: BETA_GATE_INVALID });
}

type Opt = Pick<CloseSlabAttemptArgs, "auxAccounts" | "residueMint" | "residueEscheatDest" | "secondaryCollateral">;
function optionMatrix(): Opt[] {
  const out: Opt[] = [];
  for (const nAux of [0, 1, 3]) {
    for (const residue of [0, 1, 2]) {
      for (const secondary of [false, true]) {
        const o: Opt = {};
        if (nAux) o.auxAccounts = Array.from({ length: nAux }, (_, i) => (i % 2 ? { pubkey: key(), isSigner: false, isWritable: false } : key()));
        if (residue >= 1) o.residueMint = key();
        if (residue >= 2) o.residueEscheatDest = key();
        if (secondary) o.secondaryCollateral = { vault: key(), destAta: key() };
        out.push(o);
      }
    }
  }
  return out;
}

const closeArgs = (o: Opt = {}): CloseSlabAttemptArgs => ({
  programId: WRAPPER, market: key(), vaultToken: key(), closer: key(), closerDestToken: key(), closeAuthorityEpoch: 7n,
  hasLpVault: false, ...o,
});

describe(`beta-gate CloseSlab vs prog ${PROG_SHA.slice(0, 8)} beta_gate_pre (:56255-56269)`, () => {
  it("model sanity: seed bytes come from MARKET_SEED, codes from the enum, tags from the decoders", () => {
    expect(SEED.toString("hex")).toBe(Buffer.from("beta_market").toString("hex"));
    expect([BETA_GATE_INVALID, CLOSE_TAG, STAKE_TAG, CPI_TAG]).toEqual([145, 13, 30, 13]);
    expect(EXEMPT_TAGS).toEqual([41, 84, 90]);
  }, 30_000);

  it("row 1 — tag 13 planCloseSlabAttempt: record LAST after every optional + aux tail, under programId; absent when betaGate false", () => {
    const m = optionMatrix();
    expect(m).toHaveLength(18);
    for (const o of m) {
      const a = closeArgs(o);
      const plain = planCloseSlabAttempt(a);
      const gated = planCloseSlabAttempt({ ...a, betaGate: true });
      expectBetaGateClose(gated, plain, a.market);
      expect(planCloseSlabAttempt({ ...a, betaGate: false }).map((ix) => show(ix.keys))).toEqual(plain.map((ix) => show(ix.keys)));
    }
  }, 30_000);

  it("row 1b — tag 13 with tag 84 / 41 / payee tag 90 ahead: only the CloseSlab carries the record", () => {
    const a: CloseSlabAttemptArgs = {
      ...closeArgs({ auxAccounts: [key(), key()], residueMint: key() }),
      protocolFee: { authority: key(), destToken: key(), authorityEpoch: 2n, owed: 5n },
      insuranceRecredit: { authority: key(), destToken: key(), amount: 9n, ledger: key() },
      creatorFees: [{ assetIndex: 0, route: "Payee", owed: 4n, authorityEpoch: 1n, payee: key(), vaultMint: key() }],
    };
    const plain = planCloseSlabAttempt(a);
    const tags = plain.filter((ix) => ix.programId.equals(WRAPPER)).map((ix) => ix.data[0]);
    expect(tags).toEqual([84, 41, 90, 13]);
    expectBetaGateClose(planCloseSlabAttempt({ ...a, betaGate: true }), plain, a.market);
  }, 30_000);

  it("row 2 — planPayeeGraceCloseSequenceV22: both txs end in a CloseSlab with the record LAST; none when betaGate false", () => {
    for (const o of [{}, { auxAccounts: [key()] }, { auxAccounts: [key(), key(), key()], residueMint: key(), secondaryCollateral: { vault: key(), destAta: key() } }] as Opt[]) {
      const a: CloseSlabAttemptArgs = {
        ...closeArgs(o),
        protocolFee: { authority: key(), destToken: key(), authorityEpoch: 3n, owed: 6n },
        creatorFees: [{ assetIndex: 0, route: "Payee", owed: 11n, authorityEpoch: 1n, payee: key(), vaultMint: key() }],
      };
      const [p1, p2] = planPayeeGraceCloseSequenceV22(a);
      const [g1, g2] = planPayeeGraceCloseSequenceV22({ ...a, betaGate: true });
      expect(p1.map((ix) => ix.data[0])).toEqual([84, 13]);
      expect(p2.map((ix) => ix.data[0])).toEqual([84, 13]);
      expectBetaGateClose(g1, p1, a.market);
      expectBetaGateClose(g2, p2, a.market);
    }
  }, 30_000);

  it("row 3 — stake tag 30: accounts[10..] forwarded; record LAST under wrapperProgram ([9]), read-only; absent when betaGate false", () => {
    for (const nAux of [0, 1, 3]) {
      const a: AdminCloseSlabAccounts = {
        admin: key(), pool: key(), market: key(), wrapperVault: key(), wrapperVaultAuthority: key(), poolDestToken: key(),
        collateralMint: key(), poolVault: key(), wrapperProgram: WRAPPER,
        auxAccounts: nAux ? Array.from({ length: nAux }, (_, i) => (i % 2 ? { pubkey: key() } : key())) : undefined,
      };
      const rec = recordOf(WRAPPER, a.market);
      const plainIx = buildAdminCloseSlabIx({ ...a, stakeProgram: STAKE_PROGRAM });
      const gatedIx = buildAdminCloseSlabIx({ ...a, stakeProgram: STAKE_PROGRAM, betaGate: true });
      expect(show(gatedIx.keys)).toEqual(show(adminCloseSlabAccounts({ ...a, betaGate: true })));
      expect(show(plainIx.keys)).toEqual(show(adminCloseSlabAccounts({ ...a, betaGate: false })));
      expect(gatedIx.programId.equals(STAKE_PROGRAM)).toBe(true);
      // Stake ix itself: record is the last of accounts[10..], read-only, non-signer.
      const last = gatedIx.keys[gatedIx.keys.length - 1];
      expect(last.pubkey.equals(rec)).toBe(true);
      expect([last.isSigner, last.isWritable]).toEqual([false, false]);
      expect(plainIx.keys.some((k) => k.pubkey.equals(rec))).toBe(false);
      expect(plainIx.keys).toHaveLength(10 + nAux);
      // Wrapper CloseSlab as the stake program builds it.
      const g = stakeTag30Cpi(gatedIx);
      const p = stakeTag30Cpi(plainIx);
      expect(g.programId.equals(WRAPPER)).toBe(true);
      expect(g.keys[1].pubkey.equals(a.market)).toBe(true);
      const pre = betaGatePre(g.programId, g.keys, g.data);
      expect(pre.ok).toBe(true);
      if (pre.ok) expect(show(pre.body)).toEqual(show(p.keys));
      expect(show([g.keys[g.keys.length - 1]])).toEqual(show([{ pubkey: rec, isSigner: false, isWritable: false }]));
      expect(betaGatePre(p.programId, p.keys, p.data)).toEqual({ ok: false, err: BETA_GATE_INVALID });
    }
  }, 30_000);

  it("negative controls: the model refuses a record under the wrong program, a wrong seed, or not LAST", () => {
    const a = closeArgs({ auxAccounts: [key(), key()] });
    const close = planCloseSlabAttempt({ ...a, betaGate: true }).at(-1)!;
    const keys = close.keys.map((k) => ({ ...k }));
    const recMeta = keys[keys.length - 1];
    const wrongProg = [...keys.slice(0, -1), { ...recMeta, pubkey: recordOf(STAKE_PROGRAM, a.market) }];
    expect(betaGatePre(WRAPPER, wrongProg, close.data)).toEqual({ ok: false, err: BETA_GATE_INVALID });
    const wrongSeed = PublicKey.findProgramAddressSync([Buffer.from("beta_gate"), a.market.toBuffer()], WRAPPER)[0];
    expect(betaGatePre(WRAPPER, [...keys.slice(0, -1), { ...recMeta, pubkey: wrongSeed }], close.data)).toEqual({ ok: false, err: BETA_GATE_INVALID });
    const flipped = [...keys.slice(0, -2), recMeta, keys[keys.length - 2]];
    expect(betaGatePre(WRAPPER, flipped, close.data)).toEqual({ ok: false, err: BETA_GATE_INVALID });
    expect(betaGatePre(WRAPPER, keys.slice(0, 1), close.data)).toEqual({ ok: false, err: "NotEnoughAccountKeys" });
  });
});

// ---- Source pin: re-read every line the model rests on, at the pinned commits. ----

function repoAt(envVar: string, dflt: string, sha: string): string | null {
  const dir = process.env[envVar] ?? join(homedir(), "agent-work", dflt);
  if (!existsSync(join(dir, ".git"))) return null;
  try {
    execFileSync("git", ["-C", dir, "cat-file", "-e", `${sha}^{commit}`], { stdio: "ignore" });
    return dir;
  } catch {
    return null;
  }
}
const progDir = repoAt("PERCOLATOR_PROG_DIR", "percolator-prog", PROG_SHA);
const stakeDir = repoAt("PERCOLATOR_STAKE_DIR", "percolator-stake", STAKE_SHA);

function checkLines(dir: string, sha: string, lines: Record<string, Line>) {
  const cache = new Map<string, string[]>();
  const bad: string[] = [];
  for (const [name, l] of Object.entries(lines)) {
    let src = cache.get(l.file);
    if (!src) {
      src = execFileSync("git", ["-C", dir, "show", `${sha}:${l.file}`], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n");
      cache.set(l.file, src);
    }
    const got = (src[l.line - 1] ?? "").trim();
    if (got !== l.text) bad.push(`${name} ${l.file}:${l.line}: want ${JSON.stringify(l.text)} got ${JSON.stringify(got)}`);
  }
  expect(bad).toEqual([]);
}

describe.skipIf(!progDir)(`prog source pin ${PROG_SHA.slice(0, 8)} (git show)`, () => {
  it("every PROG line matches", () => checkLines(progDir!, PROG_SHA, PROG), 30_000);
});
describe.skipIf(!stakeDir)(`stake source pin ${STAKE_SHA.slice(0, 8)} (git show)`, () => {
  it("every STAKE line matches", () => checkLines(stakeDir!, STAKE_SHA, STAKE), 30_000);
});
