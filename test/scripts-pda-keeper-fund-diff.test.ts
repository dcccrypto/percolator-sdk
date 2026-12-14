/**
 * Differential: scripts/pda.mjs `deriveKeeperFund` (used by scripts/inspect-slab.ts:53,
 * scripts/probe-closeslab.ts:41 and scripts/close-market-v3.ts:52 to find the keeper fund
 * account) vs the program's seed rule and the SDK PDA module.
 *
 * Program source (percolator-prog):
 *  - Last commit that HAS a keeper fund: fc73d0829e282cfd96fdc5a94c140b0c8be14ff1
 *      src/percolator.rs:4050  `pub const KEEPER_FUND_SEED: &[u8] = b"keeper_fund";`
 *      src/percolator.rs:6620 / 13196 / 13808  seeds `[KEEPER_FUND_SEED, slab.key]`, program_id
 *      src/percolator.rs:13814  account must be owned by program_id
 *      src/percolator.rs:4037 / 4073  magic 0x4B454550_46554E44 ("KEEPFUND"), state len 48
 *  - Removed by 4b9e35ae ("remove: keeper fund reward mechanism (PERC-623)", 2026-04-12), an
 *    ancestor of the v2.2 branch origin/feat/v22-rc23-2026-10-22 (fa5a84da). At fa5a84da,
 *    `git grep keeper_fund -- src` is empty; the only hit is the disabled legacy test
 *    tests/_legacy_v12_disabled/e2e_simulation.rs:156 (same seeds).
 *
 * SDK: src/solana/pda.ts has no keeper fund derivation today. Its last one, removed by 4852fbc
 * (2026-04-12), was `4852fbc^:src/solana/pda.ts:52-60` with the same seeds
 * `[textEncoder.encode("keeper_fund"), slab.toBytes()]`. scripts/finalize-market.ts:54-55
 * keeps another inline copy with the same seeds.
 *
 * Devnet census 2026-12-14 (read-only, free RPC): 6kpg 71 markets (50 checked) + 5NGg 34
 * markets (34 checked): 0/84 derived keeper fund accounts exist, as expected on v2.2.
 *
 * Optional live check against a local percolator-prog clone: PERCOLATOR_PROG_DIR
 * (default ~/agent-work/percolator-prog); skipped when the commits are not present.
 */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deriveKeeperFund } from "../scripts/pda.mjs";
import * as sdkPda from "../src/solana/pda.js";
import { deriveVaultAuthority, deriveInsuranceLpMint } from "../src/solana/pda.js";

const PROG_WITH_KF = "fc73d0829e282cfd96fdc5a94c140b0c8be14ff1";
const PROG_RC23 = "fa5a84da265674562dc63267a04c9c8ba6abf057";
const SEED = "keeper_fund";

const ESA89 = new PublicKey("ESa89R5Es3rJ5mnwGybVRG1GrNt9etP11Z5V2QWD4edv");
const V22_6KPG = new PublicKey("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM");
const V22_5NGG = new PublicKey("5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe");

// Fixed keys. The ESa89/FkNm row is the slab both scripts hardcode; its keeper fund address
// 7X6KTJ3c… is independently labelled "KEEPER_FUND" in scripts/probe-config2.ts:24.
// The v2.2 rows are real devnet markets from the 2026-12-14 census.
const PINS: { program: PublicKey; slab: string; kf: string }[] = [
  { program: ESA89, slab: "FkNmxZJUmr2bF7kwsBDtKoHeajrNdSEQokgGmmzn69vC", kf: "7X6KTJ3c2S8yBtXnk57gJqf22nyuU8oy9pi1tXdi4A6H" },
  { program: V22_6KPG, slab: "25xGmJg5ZaAckSXCnnvhSwsvzJqi82UqpR82UFtsZiNC", kf: "EWvoHLGjc5rQLn6fKaAsDGgovA4oRF7r6wmFBHQPbNTn" },
  { program: V22_5NGG, slab: "2298qSZP3eRFEthxC35Vo24HLmQARsYztKg1PPYJNyVt", kf: "ExtxV2ozMrJgTeNmMzMuReZz45MR5XFEPwRc5w8KvovD" },
];

/** Independent port of the Rust rule: find_program_address(&[b"keeper_fund", slab], program_id). */
function rustRule(program: PublicKey, slab: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from(SEED, "latin1"), slab.toBuffer()], program);
}

describe("scripts/pda.mjs deriveKeeperFund vs program seeds", () => {
  it("pinned addresses match for fixed keys (v1 script target + v2.2 devnet markets)", () => {
    for (const p of PINS) {
      const slab = new PublicKey(p.slab);
      const [kf, bump] = deriveKeeperFund(p.program, slab);
      expect(kf.toBase58(), p.slab).toBe(p.kf);
      const [rk, rb] = rustRule(p.program, slab);
      expect(kf.equals(rk)).toBe(true);
      expect(bump).toBe(rb);
      expect(PublicKey.isOnCurve(kf.toBytes())).toBe(false);
    }
  });

  it("matches the Rust seed rule for 64 deterministic slabs on each program id", () => {
    for (const program of [ESA89, V22_6KPG, V22_5NGG]) {
      for (let i = 0; i < 64; i++) {
        const b = new Uint8Array(32);
        for (let j = 0; j < 32; j++) b[j] = (i * 31 + j * 7 + 13) & 0xff;
        const slab = new PublicKey(b);
        const [kf, bump] = deriveKeeperFund(program, slab);
        const [rk, rb] = rustRule(program, slab);
        expect(kf.toBase58()).toBe(rk.toBase58());
        expect(bump).toBe(rb);
      }
    }
  });

  it("is sensitive to program id, slab and seed text (no accidental constant)", () => {
    const slab = new PublicKey(PINS[1].slab);
    const a = deriveKeeperFund(V22_6KPG, slab)[0];
    expect(deriveKeeperFund(V22_5NGG, slab)[0].equals(a)).toBe(false);
    expect(deriveKeeperFund(V22_6KPG, new PublicKey(PINS[2].slab))[0].equals(a)).toBe(false);
    for (const wrong of ["keeper_funds", "keeperfund", "keeper", "Keeper_fund"]) {
      const [w] = PublicKey.findProgramAddressSync([Buffer.from(wrong), slab.toBuffer()], V22_6KPG);
      expect(w.equals(a), wrong).toBe(false);
    }
    // Seed order matters: [slab, seed] is a different address.
    const [swapped] = PublicKey.findProgramAddressSync([slab.toBuffer(), Buffer.from(SEED)], V22_6KPG);
    expect(swapped.equals(a)).toBe(false);
  });

  it("SDK PDA module has no keeper fund derivation and no SDK PDA collides with it", () => {
    const names = Object.keys(sdkPda).filter((k) => /keeper/i.test(k));
    expect(names).toEqual([]);
    const srcPda = fs.readFileSync(path.join(__dirname, "..", "src", "solana", "pda.ts"), "utf8");
    expect(srcPda.includes(`"${SEED}"`)).toBe(false);
    const slab = new PublicKey(PINS[1].slab);
    const kf = deriveKeeperFund(V22_6KPG, slab)[0];
    expect(deriveVaultAuthority(V22_6KPG, slab)[0].equals(kf)).toBe(false);
    expect(deriveInsuranceLpMint(V22_6KPG, slab)[0].equals(kf)).toBe(false);
  });
});

const progDir = process.env.PERCOLATOR_PROG_DIR ?? path.join(os.homedir(), "agent-work", "percolator-prog");
function git(args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", progDir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}
const haveCommits =
  fs.existsSync(path.join(progDir, ".git")) &&
  git(["cat-file", "-e", `${PROG_WITH_KF}^{commit}`]) !== null &&
  git(["cat-file", "-e", `${PROG_RC23}^{commit}`]) !== null;

describe.skipIf(!haveCommits)("live percolator-prog source (git show, no cargo)", () => {
  it(`seed literal at ${PROG_WITH_KF.slice(0, 8)} src/percolator.rs:4050 equals the script seed`, () => {
    const lines = git(["show", `${PROG_WITH_KF}:src/percolator.rs`])!.split("\n");
    expect(lines[4049].trim()).toBe(`pub const KEEPER_FUND_SEED: &[u8] = b"${SEED}";`);
    // Every derivation site uses [KEEPER_FUND_SEED, slab.key] with program_id.
    for (const ln of [6620, 13196, 13808]) {
      expect(lines[ln - 1]).toContain("crate::keeper_fund::KEEPER_FUND_SEED, a_slab.key.as_ref()");
      expect(lines[ln].trim()).toBe("program_id,");
    }
  });

  it(`v2.2 rc23 ${PROG_RC23.slice(0, 8)} has no keeper fund in src (removed by 4b9e35ae)`, () => {
    // git grep exits 1 on no match -> null.
    expect(git(["grep", "-n", SEED, PROG_RC23, "--", "src"])).toBeNull();
    expect(git(["merge-base", "--is-ancestor", "4b9e35ae", PROG_RC23])).not.toBeNull();
  });
});
