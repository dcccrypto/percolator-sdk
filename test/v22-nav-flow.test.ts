/**
 * #636 / #636b (percolator-prog #640 + #641 at 780013c8): the exact account lists of the eight flow tags and their
 * compute-unit limits. Every expected list below is written out by hand from the Rust handlers
 * (`src/v16_program.rs` `handle_*` + `lev_nav_flow_begin(.., guard_idx, ext_idx, ..)`), not derived from the SDK
 * table, so a builder that drifts from the program fails here.
 *
 * Modules are imported directly (not the barrel) to keep the cold import small; keys are fixed, seeded bytes.
 * Against the pre-#640 SDK the existing builders return the old, shorter lists and the new ones are undefined.
 */
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import type { AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { describe, expect, it } from "vitest";
import { deriveLpVaultRegistry, deriveLpBackingLedger, deriveVaultAuthority } from "../src/solana/pda.js";
import { COMPUTE_PRESETS_V22, buildBondDepositIxV22, buildBondExecuteWithdrawIxV22, withBondTailV22, buildInsuranceBackstopDrawIxV22, buildWithdrawJuniorTrancheIxV22 } from "../src/solana/v22.js";
import { buildVaultLpAllocateIxP2b } from "../src/solana/p2b-earn.js";
import { buildVaultLpReleaseSurplusIxP3 } from "../src/solana/p3-vault-lp.js";
import { deriveBondPositionV22 } from "../src/abi/v22-wire.js";
import { U128_MAX_P2B } from "../src/abi/p2b-earn.js";
import {
  NAV_FLOW_COMPUTE_UNITS_V22, navFlowAccountsV22, withNavFlowTailV22, hasNavFlowTailV22, buildDepositJuniorTrancheIxV22,
  buildVaultLpRecallIxV22, buildVaultLpReleaseSurplusLiveIxV22, buildVaultLpAllocateIxV22,
} from "../src/solana/v22-nav-flow.js";

// Fixed, seeded keys (no Keypair.generate): the 32-byte key for index n is deterministic and distinct.
let seq = 0;
const keyOf = (n: number): PublicKey => { const b = new Uint8Array(32); b[0] = 0xa5; b[1] = n & 0xff; b[2] = (n >> 8) & 0xff; b[31] = 1; return new PublicKey(b); };
const pk = (): PublicKey => keyOf(++seq);
const P = keyOf(1000), MARKET = keyOf(1001), LP = keyOf(1002);
const DOMAIN = 1;
const m = { programId: P, market: MARKET, registryDomain: DOMAIN, lpPortfolio: LP };
const SYS = SystemProgram.programId;

// PDAs, each derived here from its seed (independent of the SDK helpers under test).
const pda = (...seeds: (string | PublicKey | Uint8Array)[]): PublicKey =>
  PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === "string" ? Buffer.from(s) : s instanceof PublicKey ? s.toBuffer() : Buffer.from(s))), P)[0];
const GUARD = pda("lev_guard", MARKET);
const EXT = pda("vault_lp_ext", MARKET);
const STATE = pda("vault_lp", MARKET);
const TRANCHE = pda("bond_tranche", MARKET);
const UNITS = pda("ins_units", MARKET);

const REGISTRY = deriveLpVaultRegistry(P, MARKET)[0];
const OWN = deriveLpBackingLedger(P, MARKET, DOMAIN)[0];
const SIB = deriveLpBackingLedger(P, MARKET, DOMAIN ^ 1)[0];
const VAULT_AUTH = deriveVaultAuthority(P, MARKET)[0];

const keys = (ix: TransactionInstruction): string[] => ix.keys.map((k) => k.pubkey.toBase58());
const b58 = (xs: PublicKey[]): string[] => xs.map((x) => x.toBase58());
const at = (ix: TransactionInstruction, i: number): AccountMeta => ix.keys[i]!;

describe("seeds: the SDK derives the same lev guard / ext PDAs as the program", () => {
  it("navFlowAccountsV22 = [lev_guard, market] and [vault_lp_ext, market]", () => {
    const a = navFlowAccountsV22(P, MARKET);
    expect([a.guard.toBase58(), a.ext.toBase58()]).toEqual([GUARD.toBase58(), EXT.toBase58()]);
  });
});

describe("exact account lists (program 780013c8)", () => {
  const owner = pk(), tok = pk(), vault = pk(), cranker = pk();

  it("96 DepositJuniorTranche: 7 base + [7] guard w + [8] ext w", () => {
    const ix = buildDepositJuniorTrancheIxV22(m, owner, tok, vault, 5n);
    expect(keys(ix)).toEqual(b58([owner, MARKET, STATE, LP, tok, vault, TOKEN_PROGRAM_ID, GUARD, EXT]));
    expect([at(ix, 7).isWritable, at(ix, 8).isWritable]).toEqual([true, true]);
    expect(ix.data[0]).toBe(96);
  });

  it("97 WithdrawJuniorTranche: 11 base + [11] ext w + [12] pad / bond tranche + [13] guard w", () => {
    const base = [owner, MARKET, REGISTRY, STATE, LP, OWN, SIB, tok, vault, VAULT_AUTH, TOKEN_PROGRAM_ID];
    const ix = buildWithdrawJuniorTrancheIxV22(m, owner, tok, vault, 5n);
    expect(keys(ix)).toEqual(b58([...base, EXT, SYS, GUARD]));
    expect([at(ix, 11).isWritable, at(ix, 12).isWritable, at(ix, 13).isWritable]).toEqual([true, false, true]);
    const bond = buildWithdrawJuniorTrancheIxV22({ ...m, vaultLpExt: EXT }, owner, tok, vault, 5n, { bond: true });
    expect(keys(bond)).toEqual(b58([...base, EXT, TRANCHE, GUARD]));
  });

  it("98 VaultLpRecall: 8 base + [8] ext w (always) + [9] guard w", () => {
    const ix = buildVaultLpRecallIxV22(m, cranker, 7n, 0);
    expect(keys(ix)).toEqual(b58([cranker, MARKET, REGISTRY, STATE, LP, OWN, SIB, SYS, EXT, GUARD]));
    expect([at(ix, 8).isWritable, at(ix, 9).isWritable]).toEqual([true, true]);
  });

  it("102 VaultLpReleaseSurplus Live: 7 base + [7..11] pads + [12] ext w + [13] guard w", () => {
    const ix = buildVaultLpReleaseSurplusLiveIxV22(m, owner, 9n, DOMAIN);
    expect(keys(ix)).toEqual(b58([owner, MARKET, REGISTRY, STATE, LP, OWN, SIB, SYS, SYS, SYS, SYS, SYS, EXT, GUARD]));
    expect(ix.keys.slice(7, 12).every((k) => !k.isWritable && !k.isSigner)).toBe(true);
    expect([at(ix, 12).isWritable, at(ix, 13).isWritable]).toEqual([true, true]);
  });

  it("102 Resolved is unchanged (the program does not sample there)", () => {
    const resolved = buildVaultLpReleaseSurplusIxP3(m, owner, 9n, DOMAIN, { juniorDestToken: tok, vaultToken: vault });
    expect(resolved.keys).toHaveLength(11);
    expect(keys(withNavFlowTailV22(resolved, MARKET))).toEqual(keys(resolved));
    const bond = withBondTailV22(resolved, TRANCHE);
    expect(keys(withNavFlowTailV22(bond, MARKET))).toEqual(keys(bond));
  });

  it("103 VaultLpAllocate: 9 base ([7] ext) + [9] pad / bond tranche + [10] guard w", () => {
    const base = [cranker, MARKET, REGISTRY, STATE, LP, OWN, SIB, EXT, SYS];
    const ix = buildVaultLpAllocateIxV22(m, cranker, U128_MAX_P2B);
    expect(keys(ix)).toEqual(b58([...base, SYS, GUARD]));
    expect(at(ix, 10).isWritable).toBe(true);
    expect(keys(buildVaultLpAllocateIxV22(m, cranker, U128_MAX_P2B, { bondTranche: true }))).toEqual(b58([...base, TRANCHE, GUARD]));
  });

  it("108 BondDeposit: 13 base + [13] ext w + [14] guard w", () => {
    const ix = buildBondDepositIxV22(m, owner, tok, vault, 1_000n, 1n);
    const pos = deriveBondPositionV22(P, MARKET, owner)[0];
    expect(keys(ix)).toEqual(b58([owner, MARKET, REGISTRY, STATE, LP, OWN, SIB, TRANCHE, pos, tok, vault, TOKEN_PROGRAM_ID, SYS, EXT, GUARD]));
    expect([at(ix, 13).isWritable, at(ix, 14).isWritable]).toEqual([true, true]);
  });

  it("110 BondExecuteWithdraw: 13 base + [13] ext w + [14] guard w", () => {
    const ix = buildBondExecuteWithdrawIxV22(m, owner, tok, vault, 1n, DOMAIN);
    const pos = deriveBondPositionV22(P, MARKET, owner)[0];
    expect(keys(ix)).toEqual(b58([owner, MARKET, REGISTRY, STATE, LP, OWN, SIB, TRANCHE, pos, tok, vault, VAULT_AUTH, TOKEN_PROGRAM_ID, EXT, GUARD]));
    expect([at(ix, 13).isWritable, at(ix, 14).isWritable]).toEqual([true, true]);
  });

  it("111 InsuranceBackstopDraw: modes 0/1/3 carry ext w + guard w in [7..] (after units, before feeds); mode 2 does not", () => {
    const feed = pk();
    const base = [cranker, MARKET, REGISTRY, STATE, LP, OWN, SIB, UNITS];
    for (const mode of [0, 1, 3] as const) {
      const ix = buildInsuranceBackstopDrawIxV22(m, cranker, mode, 5n, [feed]);
      expect(keys(ix)).toEqual(b58([...base, EXT, GUARD, feed]));
      expect([at(ix, 8).isWritable, at(ix, 9).isWritable, at(ix, 10).isWritable]).toEqual([true, true, false]);
    }
    expect(keys(buildInsuranceBackstopDrawIxV22(m, cranker, 2, 0n, [feed]))).toEqual(b58([...base, feed]));
  });
});

describe("withNavFlowTailV22 (the helper a keeper / app applies to its own instructions)", () => {
  const mk = (tag: number, n: number, set: Record<number, PublicKey> = {}, extra: number[] = []): TransactionInstruction =>
    new TransactionInstruction({ programId: P, data: Buffer.from([tag, ...extra]), keys: Array.from({ length: n }, (_, i) => ({ pubkey: set[i] ?? pk(), isSigner: false, isWritable: false })) });

  it("is idempotent on every full form", () => {
    for (const ix of [
      buildDepositJuniorTrancheIxV22(m, pk(), pk(), pk(), 1n), buildWithdrawJuniorTrancheIxV22(m, pk(), pk(), pk(), 1n),
      buildVaultLpRecallIxV22(m, pk(), 1n, 0), buildVaultLpReleaseSurplusLiveIxV22(m, pk(), 1n, 0),
      buildVaultLpAllocateIxV22(m, pk(), 1n), buildBondDepositIxV22(m, pk(), pk(), pk(), 1n, 1n),
      buildBondExecuteWithdrawIxV22(m, pk(), pk(), pk(), 1n, 0), buildInsuranceBackstopDrawIxV22(m, pk(), 1, 1n),
    ]) {
      expect(keys(withNavFlowTailV22(ix, MARKET))).toEqual(keys(ix));
      expect(hasNavFlowTailV22(ix, MARKET)).toBe(true);
    }
  });

  it("an old-form instruction has no tail; the helper adds it", () => {
    const old = buildVaultLpAllocateIxP2b(m, pk(), 1n);
    expect(hasNavFlowTailV22(old, MARKET)).toBe(false);
    expect(withNavFlowTailV22(old, MARKET).keys).toHaveLength(11);
  });

  it("fails closed: a non-PDA ext where the program reads the ext, an unknown count, a tag without a tail", () => {
    expect(() => withNavFlowTailV22(mk(98, 9), MARKET)).toThrow(/vault ext at \[8\]/);
    expect(() => withNavFlowTailV22(mk(103, 9), MARKET)).toThrow(/vault ext at \[7\]/);
    expect(() => withNavFlowTailV22(mk(97, 12), MARKET)).toThrow(/vault ext at \[11\]/);
    expect(() => withNavFlowTailV22(mk(96, 6), MARKET)).toThrow(/tag 96 must have 7/);
    expect(() => withNavFlowTailV22(mk(108, 12), MARKET)).toThrow(/tag 108 must have 13/);
    expect(() => withNavFlowTailV22(mk(102, 9), MARKET)).toThrow(/tag 102 Live/);
    expect(() => withNavFlowTailV22(mk(75, 13), MARKET)).toThrow(/takes no NAV flow tail/);
    expect(() => withNavFlowTailV22(mk(96, 9), MARKET)).toThrow(/lev guard at \[7\]/);
  });

  it("111: an ext / guard already present in [7..] is not duplicated (made writable); below [7] it does not count", () => {
    const pre = mk(111, 9, { 7: GUARD, 8: EXT }, [1]);
    const out = withNavFlowTailV22(pre, MARKET);
    expect(out.keys).toHaveLength(9);
    expect([out.keys[7]!.isWritable, out.keys[8]!.isWritable]).toEqual([true, true]);
    const low = mk(111, 7, { 3: GUARD }, [0]);
    expect(withNavFlowTailV22(low, MARKET).keys).toHaveLength(9);
  });
});

describe("withNavFlowTailV22: remaining fail-closed counts and guards", () => {
  const mk = (tag: number, n: number, extra: number[] = []): TransactionInstruction =>
    new TransactionInstruction({ programId: P, data: Buffer.from([tag, ...extra]), keys: Array.from({ length: n }, () => ({ pubkey: pk(), isSigner: false, isWritable: false })) });

  it("97 / 98 / 103 reject an account count outside their known forms, naming the allowed counts", () => {
    expect(() => withNavFlowTailV22(mk(97, 10), MARKET)).toThrow("tag 97 must have 11..13 (or 14) accounts, got 10");
    expect(() => withNavFlowTailV22(mk(97, 15), MARKET)).toThrow("tag 97 must have 11..13 (or 14) accounts, got 15");
    expect(() => withNavFlowTailV22(mk(98, 7), MARKET)).toThrow("tag 98 must have 8 or 9 (or 10) accounts, got 7");
    expect(() => withNavFlowTailV22(mk(98, 11), MARKET)).toThrow("tag 98 must have 8 or 9 (or 10) accounts, got 11");
    expect(() => withNavFlowTailV22(mk(103, 8), MARKET)).toThrow("tag 103 must have 9 or 10 (or 11) accounts, got 8");
    expect(() => withNavFlowTailV22(mk(103, 12), MARKET)).toThrow("tag 103 must have 9 or 10 (or 11) accounts, got 12");
  });

  it("111 with fewer than 7 accounts throws", () => {
    expect(() => withNavFlowTailV22(mk(111, 6, [0]), MARKET)).toThrow("tag 111 needs at least 7 accounts, got 6");
  });

  it("the builders that need the vault LP portfolio refuse a market without one", () => {
    const noLp = { programId: P, market: MARKET, registryDomain: DOMAIN };
    expect(() => buildDepositJuniorTrancheIxV22(noLp, pk(), pk(), pk(), 1n)).toThrow("tag 96 needs the vault LP portfolio (m.lpPortfolio)");
    expect(() => buildVaultLpRecallIxV22(noLp, pk(), 1n, 0)).toThrow("tag 98 needs the vault LP portfolio");
    expect(() => buildVaultLpReleaseSurplusLiveIxV22(noLp, pk(), 1n, 0)).toThrow("tag 102 needs the vault LP portfolio");
    expect(() => buildVaultLpAllocateIxV22(noLp, pk(), 1n)).toThrow("tag 103 needs the vault LP portfolio");
  });

  it("hasNavFlowTailV22: a tag with no tail is false; 111 needs the guard at [7..]; a wrong key at the guard slot is false", () => {
    expect(hasNavFlowTailV22(mk(75, 13), MARKET)).toBe(false);
    expect(hasNavFlowTailV22(mk(111, 9, [1]), MARKET)).toBe(false);
    const ok = buildVaultLpRecallIxV22(m, pk(), 1n, 0);
    const bad = new TransactionInstruction({ programId: P, data: ok.data, keys: ok.keys.map((k, i) => (i === 9 ? { ...k, pubkey: pk() } : k)) });
    expect(hasNavFlowTailV22(bad, MARKET)).toBe(false);
    // the guard of ANOTHER market does not count
    expect(hasNavFlowTailV22(ok, pk())).toBe(false);
  });

  it("accepted optional forms: 98 with the ext at [8] and 103 with a bond tranche at [9] each gain only the guard", () => {
    const k8 = mk(98, 9);
    k8.keys[8] = { pubkey: EXT, isSigner: false, isWritable: false };
    const o98 = withNavFlowTailV22(k8, MARKET);
    expect(o98.keys).toHaveLength(10);
    expect([o98.keys[8]!.isWritable, o98.keys[9]!.pubkey.toBase58(), o98.keys[9]!.isWritable]).toEqual([true, GUARD.toBase58(), true]);
    const k103 = mk(103, 10);
    k103.keys[7] = { pubkey: EXT, isSigner: false, isWritable: false };
    const bond = k103.keys[9]!.pubkey;
    const o103 = withNavFlowTailV22(k103, MARKET);
    expect(keys(o103).slice(9)).toEqual([bond.toBase58(), GUARD.toBase58()]);
  });
});

describe("compute-unit limits (always explicit for the flow tags)", () => {
  it("pinned values, each at least 2x the worst measured case", () => {
    const want = { 96: 250_000, 97: 300_000, 98: 400_000, 102: 300_000, 103: 600_000, 108: 600_000, 110: 600_000, 111: 600_000 };
    const got = Object.fromEntries(Object.entries(NAV_FLOW_COMPUTE_UNITS_V22).map(([k, v]) => [k, v.units]));
    expect(got).toEqual(Object.fromEntries(Object.entries(want).map(([k, v]) => [k, v])));
    for (const v of Object.values(NAV_FLOW_COMPUTE_UNITS_V22)) expect(v.units).toBeGreaterThanOrEqual(2 * v.measuredWorst);
    // tag 103 after #640 measured 207k: above the 200k runtime default
    expect(NAV_FLOW_COMPUTE_UNITS_V22[103].measuredWorst).toBeGreaterThan(200_000);
  });
  it("COMPUTE_PRESETS_V22 carries the same numbers for every flow tag", () => {
    const c = COMPUTE_PRESETS_V22;
    expect([c.depositJuniorTranche!.units, c.withdrawJuniorTranche!.units, c.vaultLpRecall!.units, c.vaultLpReleaseSurplus!.units, c.vaultLpAllocate!.units, c.bondDeposit!.units, c.bondExecuteWithdraw!.units, c.insuranceBackstopDraw!.units])
      .toEqual([250_000, 300_000, 400_000, 300_000, 600_000, 600_000, 600_000, 600_000]);
  });
});

describe("withNavFlowTailV22: a full-count ix with read-only guard / ext goes out writable (the program writes both)", () => {
  // slot positions from the Rust handlers (guard_idx / ext_idx), written out by hand
  const full: Record<number, { n: number; guard: number; ext: number }> = {
    96: { n: 9, guard: 7, ext: 8 },
    97: { n: 14, guard: 13, ext: 11 },
    98: { n: 10, guard: 9, ext: 8 },
    102: { n: 14, guard: 13, ext: 12 },
    103: { n: 11, guard: 10, ext: 7 },
    108: { n: 15, guard: 14, ext: 13 },
    110: { n: 15, guard: 14, ext: 13 },
  };
  for (const [tag, f] of Object.entries(full)) {
    it(`tag ${tag}: guard [${f.guard}] and ext [${f.ext}] forced writable`, () => {
      const metas: AccountMeta[] = Array.from({ length: f.n }, () => ({ pubkey: pk(), isSigner: false, isWritable: false }));
      metas[f.guard] = { pubkey: GUARD, isSigner: false, isWritable: false };
      metas[f.ext] = { pubkey: EXT, isSigner: false, isWritable: false };
      const ix = withNavFlowTailV22(new TransactionInstruction({ programId: P, keys: metas, data: Buffer.from([Number(tag), 0]) }), MARKET);
      expect(ix.keys).toHaveLength(f.n);
      expect(at(ix, f.guard).isWritable).toBe(true);
      expect(at(ix, f.ext).isWritable).toBe(true);
      expect(at(ix, f.guard).pubkey.equals(GUARD)).toBe(true);
      expect(at(ix, f.ext).pubkey.equals(EXT)).toBe(true);
    });
  }
});
