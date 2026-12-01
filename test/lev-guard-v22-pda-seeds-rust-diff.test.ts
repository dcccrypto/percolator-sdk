/**
 * Differential test: the four PDAs that `src/solana/lev-guard-v22.ts` derives vs the Rust program's seed lists.
 *
 * Rust source: dcccrypto/percolator-prog feat/v22-rc23-2026-10-22 @ 28470922, read with `git show` (no checkout, no cargo).
 *   P = src/v16_program.rs, L = src/lev_guard_v22.rs.
 *
 * | SDK helper            | Rust seed literal                              | Rust derivation (seed order)                                         |
 * |-----------------------|------------------------------------------------|----------------------------------------------------------------------|
 * | deriveLevGuardV22     | L:893 `LEV_GUARD_SEED = b"lev_guard"`          | P:8058-8066 `derive_lev_guard`: [LEV_GUARD_SEED, market], program_id |
 * | deriveVaultLpStateV22 | P:527 `VAULT_LP_STATE_SEED = b"vault_lp"`      | P:7046-7054 `derive_vault_lp_state`: [VAULT_LP_STATE_SEED, market]   |
 * | deriveVaultLpExtV22   | P:607 `VAULT_LP_EXT_SEED = b"vault_lp_ext"`    | P:7185-7193 `derive_vault_lp_ext`: [VAULT_LP_EXT_SEED, market]       |
 * | deriveProgramDataV22  | (no literal; the program id is the only seed)  | P:50637-50639 `derive_program_data_address`: [program_id], loader    |
 *
 * Bump handling in the program (why the SDK's canonical bump is the right one):
 *   - lev_guard: op 0 creates it at the CANONICAL bump (P:46405 find, P:46406 key check, P:46440-46441 signer seeds) and stores it
 *     (L:1129-1135 `new_guard`). Ops 1-6 read it through `lev_guard_read` (P:46047-46060: owner + stored market, no re-derivation);
 *     the NAV-flow hook compares the key with the canonical PDA (P:46632-46633).
 *   - vault_lp: created at the canonical bump (P:38104-38105, signer seeds P:38236-38241); every load re-derives with the STORED
 *     bump via `create_program_address` (P:37922-37931).
 *   - vault_lp_ext: created at the canonical bump (P:39225-39240); loads re-derive with the STORED bump (P:39195-39200); the
 *     lev-guard NAV path compares with the canonical PDA (P:46572-46573).
 *   - ProgramData: canonical `find_program_address` key compare (P:46297-46298).
 *   Stored bump == canonical bump for every account the program creates, so the SDK's findProgramAddressSync matches all paths.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { LEV_GUARD_SEEDS_V22 } from "../src/abi/lev-guard-v22.js";
import { deriveLevGuardV22, deriveProgramDataV22, deriveVaultLpExtV22, deriveVaultLpStateV22 } from "../src/solana/lev-guard-v22.js";

// Rust byte strings, written out as bytes (not via the SDK's TextEncoder path).
/** L:893 b"lev_guard" */
const RUST_LEV_GUARD_SEED = Uint8Array.from([0x6c, 0x65, 0x76, 0x5f, 0x67, 0x75, 0x61, 0x72, 0x64]);
/** P:527 b"vault_lp" */
const RUST_VAULT_LP_STATE_SEED = Uint8Array.from([0x76, 0x61, 0x75, 0x6c, 0x74, 0x5f, 0x6c, 0x70]);
/** P:607 b"vault_lp_ext" */
const RUST_VAULT_LP_EXT_SEED = Uint8Array.from([0x76, 0x61, 0x75, 0x6c, 0x74, 0x5f, 0x6c, 0x70, 0x5f, 0x65, 0x78, 0x74]);
/** P:23 `bpf_loader_upgradeable` id (solana_program::bpf_loader_upgradeable::id()). */
const RUST_BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** Rust seed lists in order: P:8063, P:7051, P:7190, P:50638. */
const rustLevGuard = (pid: PublicKey, m: PublicKey) => PublicKey.findProgramAddressSync([RUST_LEV_GUARD_SEED, m.toBuffer()], pid);
const rustVaultLpState = (pid: PublicKey, m: PublicKey) =>
  PublicKey.findProgramAddressSync([RUST_VAULT_LP_STATE_SEED, m.toBuffer()], pid);
const rustVaultLpExt = (pid: PublicKey, m: PublicKey) => PublicKey.findProgramAddressSync([RUST_VAULT_LP_EXT_SEED, m.toBuffer()], pid);
const rustProgramData = (pid: PublicKey) => PublicKey.findProgramAddressSync([pid.toBuffer()], RUST_BPF_LOADER_UPGRADEABLE);

const N = 200;
/** findProgramAddressSync is ~1 ms idle; the Mac mini runs at load 20, so give each derivation loop 60 s, not the 5 s default. */
const T = 60_000;
const enc = new TextEncoder();
const keys = (n: number): PublicKey[] => Array.from({ length: n }, () => Keypair.generate().publicKey);

describe("lev-guard v2.2 PDA seeds vs Rust @ 28470922", () => {
  it("SDK seed strings encode to the Rust byte literals byte-for-byte", () => {
    expect(enc.encode(LEV_GUARD_SEEDS_V22.guard)).toEqual(RUST_LEV_GUARD_SEED);
    expect(enc.encode(LEV_GUARD_SEEDS_V22.vaultLpState)).toEqual(RUST_VAULT_LP_STATE_SEED);
    expect(enc.encode(LEV_GUARD_SEEDS_V22.vaultLpExt)).toEqual(RUST_VAULT_LP_EXT_SEED);
    // Sanity on the transcription itself.
    expect(Buffer.from(RUST_LEV_GUARD_SEED).toString("latin1")).toBe("lev_guard");
    expect(Buffer.from(RUST_VAULT_LP_STATE_SEED).toString("latin1")).toBe("vault_lp");
    expect(Buffer.from(RUST_VAULT_LP_EXT_SEED).toString("latin1")).toBe("vault_lp_ext");
  }, T);

  it(`${N} random markets: the three market PDAs match the Rust seed lists (address and bump)`, () => {
    const programIds = keys(4);
    const markets = keys(N);
    let checked = 0;
    markets.forEach((m, i) => {
      const pid = programIds[i % programIds.length];
      for (const [sdk, rust] of [
        [deriveLevGuardV22(pid, m), rustLevGuard(pid, m)],
        [deriveVaultLpStateV22(pid, m), rustVaultLpState(pid, m)],
        [deriveVaultLpExtV22(pid, m), rustVaultLpExt(pid, m)],
      ] as const) {
        expect(sdk[0].toBase58()).toBe(rust[0].toBase58());
        expect(sdk[1]).toBe(rust[1]);
        checked++;
      }
    });
    expect(checked).toBe(3 * N);
  }, T);

  it(`${N} random program ids: ProgramData matches [program_id] under the upgradeable loader`, () => {
    for (const pid of keys(N)) {
      const sdk = deriveProgramDataV22(pid);
      const rust = rustProgramData(pid);
      expect(sdk[0].toBase58()).toBe(rust[0].toBase58());
      expect(sdk[1]).toBe(rust[1]);
    }
  }, T);

  it("SDK bump is canonical: create_program_address with the stored bump (P:37922 / P:39195 path) reproduces the key", () => {
    const pid = Keypair.generate().publicKey;
    for (const m of keys(20)) {
      for (const [seed, [pda, bump]] of [
        [RUST_LEV_GUARD_SEED, deriveLevGuardV22(pid, m)],
        [RUST_VAULT_LP_STATE_SEED, deriveVaultLpStateV22(pid, m)],
        [RUST_VAULT_LP_EXT_SEED, deriveVaultLpExtV22(pid, m)],
      ] as const) {
        expect(PublicKey.createProgramAddressSync([seed, m.toBuffer(), Uint8Array.of(bump)], pid).equals(pda)).toBe(true);
        // Canonical = highest bump on the curve-off side; every higher bump must be on-curve (throws).
        for (let b = bump + 1; b <= 255; b++) {
          expect(() => PublicKey.createProgramAddressSync([seed, m.toBuffer(), Uint8Array.of(b)], pid)).toThrow();
        }
      }
    }
  }, T);

  it("negative control: a swapped seed order or the sibling seed gives a different address", () => {
    const pid = Keypair.generate().publicKey;
    for (const m of keys(10)) {
      const guard = deriveLevGuardV22(pid, m)[0];
      expect(PublicKey.findProgramAddressSync([m.toBuffer(), RUST_LEV_GUARD_SEED], pid)[0].equals(guard)).toBe(false);
      expect(deriveVaultLpStateV22(pid, m)[0].equals(deriveVaultLpExtV22(pid, m)[0])).toBe(false);
      expect(PublicKey.findProgramAddressSync([pid.toBuffer()], pid)[0].equals(deriveProgramDataV22(pid)[0])).toBe(false);
    }
  }, T);
});
