/**
 * Market launch liveness: every row of `V22_LAUNCH_SETTINGS` against the program checks at the
 * CURRENT v2.2 refs. If one value falls outside what the program accepts, every new market launch
 * of that asset class refuses at its last step (tag 38, stake InitPool, or the vault-LP bind).
 *
 * `v22-launch-settings-prog-diff.test.ts` (prog bc657392 / stake 0e19e36) and
 * `v22-launch-settings-rc23-diff.test.ts` (prog 3b256d49 / stake 53f54803) pin older refs. This
 * file re-reads the Rust (git show only, no checkout, no cargo) at:
 *
 *   percolator-prog  origin/feat/v22-rc23-2026-10-22  @ c7442467c7c99f502307e395cf7160435fa14e38
 *   percolator-stake origin/ci/v22-stake-workflow-1208 @ b3c9d1c439c40634f29b51510c42f7e110dba90b
 *
 * Result: all four fields of both rows are inside every bound, and the module doc's
 * "chain bounds 9,000..=6,480,000" and "program refuses < 150" claims are exact. Bound values are
 * unchanged since bc657392 / 0e19e36; only prog line numbers moved (+31 constants, +~1,000 handlers).
 *
 * Not in the table, so not checked here: stake InitPoolV5 FEE_ONLY also requires
 * deploy_target_bps == 0, hysteresis_bps <= HYSTERESIS_MAX_BPS and liquid_buffer_bps <= 10,000
 * (stake processor.rs:554-557), and tag 38 bounds force_close_delay_slots
 * to 1..=10,000,000 (prog v16_program.rs:30314-30315).
 *
 * BOUNDS is a pinned snapshot: each entry carries repo, commit, file:line and the exact source
 * line. The live block re-reads each line at the pinned commit when the sibling repos are present
 * (`~/agent-work/percolator-prog`, `~/agent-work/percolator-stake`, or PERCOLATOR_PROG_DIR /
 * PERCOLATOR_STAKE_DIR); CI without them skips that block and the snapshot checks still run.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  V22_LAUNCH_SETTINGS,
  V22_STAKE_POOL_MODE_FEE_ONLY,
  type V22AssetClass,
  type V22LaunchSettings,
} from "../src/abi/v22-launch-settings.js";

const PROG = {
  repo: "percolator-prog",
  env: "PERCOLATOR_PROG_DIR",
  sha: "c7442467c7c99f502307e395cf7160435fa14e38",
};
const STAKE = {
  repo: "percolator-stake",
  env: "PERCOLATOR_STAKE_DIR",
  sha: "b3c9d1c439c40634f29b51510c42f7e110dba90b",
};
type Src = typeof PROG | typeof STAKE;

interface Pin {
  src: Src;
  file: string;
  line: number;
  /** Exact source line, trimmed. */
  text: string;
}

const P = (file: string, line: number, text: string): Pin => ({
  src: PROG,
  file,
  line,
  text,
});
const S = (file: string, line: number, text: string): Pin => ({
  src: STAKE,
  file,
  line,
  text,
});

/** Pinned snapshot of every bound and the check that enforces it. */
const BOUNDS = {
  // --- tag 38 ConfigurePermissionlessResolve: staleWindowSlots ---
  staleMin: {
    value: 9_000,
    pin: P(
      "src/v16_program.rs",
      957,
      "pub const MIN_PERMISSIONLESS_RESOLVE_STALE_SLOTS: u64 = 9_000;",
    ),
  },
  staleMax: {
    value: 6_480_000,
    pin: P(
      "src/v16_program.rs",
      942,
      "pub const MAX_PERMISSIONLESS_RESOLVE_STALE_SLOTS: u64 = 6_480_000;",
    ),
  },
  // --- vault-LP bind (tag 94 InitVaultLp) and CreateLpVault: earnRedemptionCooldownSlots ---
  bindCooldownMin: {
    value: 150,
    pin: P(
      "src/v16_program.rs",
      1184,
      "pub const MIN_BOUND_VAULT_REDEMPTION_COOLDOWN_SLOTS: u64 = 150;",
    ),
  },
  lpCooldownMax: {
    value: 78_840_000,
    pin: P(
      "src/v16_program.rs",
      1174,
      "pub const MAX_LP_REDEMPTION_COOLDOWN_SLOTS: u64 = 78_840_000;",
    ),
  },
  // --- stake InitPool / InitPoolV5: stakeCooldownSlots ---
  stakeCooldownMax: {
    value: 78_840_000,
    pin: S(
      "src/processor.rs",
      96,
      "const MAX_COOLDOWN_SLOTS: u64 = 78_840_000;",
    ),
  },
  // --- stake risk mode byte: stakePoolMode ---
  riskModeLegacy: {
    value: 0,
    pin: S("src/state.rs", 305, "pub const RISK_MODE_LEGACY: u8 = 0;"),
  },
  riskModeFirstLoss: {
    value: 1,
    pin: S("src/state.rs", 306, "pub const RISK_MODE_FIRST_LOSS: u8 = 1;"),
  },
  riskModeFeeOnly: {
    value: 2,
    pin: S("src/state.rs", 307, "pub const RISK_MODE_FEE_ONLY: u8 = 2;"),
  },
} as const;

/** The checks themselves (the lines that return the error), pinned the same way. */
const CHECKS: readonly Pin[] = [
  // tag 38 decode: stale_slots is the second u64 after the tag byte.
  P(
    "src/v16_program.rs",
    10667,
    "38 => Self::ConfigurePermissionlessResolve {",
  ),
  P("src/v16_program.rs", 10669, "stale_slots: read_u64(&mut rest)?,"),
  P(
    "src/v16_program.rs",
    30299,
    "fn handle_configure_permissionless_resolve<'a>(",
  ),
  P(
    "src/v16_program.rs",
    30312,
    "if stale_slots < constants::MIN_PERMISSIONLESS_RESOLVE_STALE_SLOTS",
  ),
  P(
    "src/v16_program.rs",
    30313,
    "|| stale_slots > constants::MAX_PERMISSIONLESS_RESOLVE_STALE_SLOTS",
  ),
  P(
    "src/v16_program.rs",
    30317,
    "return Err(PercolatorError::InvalidInstruction.into());",
  ),
  // CreateLpVault: upper bound only (0 stays legal for unbound vaults, #440).
  P("src/v16_program.rs", 32999, "fn handle_create_lp_vault<'a>("),
  P(
    "src/v16_program.rs",
    33034,
    "if redemption_cooldown_slots > crate::constants::MAX_LP_REDEMPTION_COOLDOWN_SLOTS {",
  ),
  // vault-LP bind (tag 94 InitVaultLp): lower bound 150 (#569).
  P("src/v16_program.rs", 10956, "94 => {"),
  P("src/v16_program.rs", 39518, "fn handle_init_vault_lp<'a>("),
  P("src/v16_program.rs", 39566, "if registry.redemption_cooldown_slots"),
  P(
    "src/v16_program.rs",
    39567,
    "< crate::constants::MIN_BOUND_VAULT_REDEMPTION_COOLDOWN_SLOTS",
  ),
  P(
    "src/v16_program.rs",
    39569,
    "return Err(PercolatorError::InvalidInstruction.into());",
  ),
  // stake InitPool: both 16-byte and 23-byte (v5) forms go through process_init_pool.
  S("src/instruction.rs", 877, "risk_mode: rest[16],"),
  S("src/processor.rs", 573, "v5.validate()?;"),
  S("src/processor.rs", 631, "validate_cooldown_slots(cooldown_slots)?;"),
  S("src/processor.rs", 155, "if cooldown_slots == 0 {"),
  S("src/processor.rs", 159, "if cooldown_slots > MAX_COOLDOWN_SLOTS {"),
  // V5Init::validate: only FIRST_LOSS and FEE_ONLY are creatable; legacy 0 falls to `_ => false`.
  S("src/processor.rs", 550, "state::RISK_MODE_FIRST_LOSS => {"),
  S(
    "src/processor.rs",
    554,
    "state::RISK_MODE_FEE_ONLY => self.deploy_target_bps == 0,",
  ),
  S("src/processor.rs", 555, "_ => false,"),
];

// ---- The checks as predicates (true = the program accepts). ----

/** prog v16_program.rs:30312-30317 (inclusive range; outside -> InvalidInstruction). */
const tag38Accepts = (s: number) =>
  !(s < BOUNDS.staleMin.value || s > BOUNDS.staleMax.value);
/** stake processor.rs:154-164 validate_cooldown_slots, called at :631 by process_init_pool. */
const stakeInitAcceptsCooldown = (c: number) =>
  !(c === 0 || c > BOUNDS.stakeCooldownMax.value);
/** stake processor.rs:549-555 V5Init::validate risk-mode arm only. */
const stakeInitAcceptsMode = (m: number) =>
  m === BOUNDS.riskModeFirstLoss.value || m === BOUNDS.riskModeFeeOnly.value;
/** prog :33034 (CreateLpVault, <= max) and :39566 (InitVaultLp bind, >= 150): both must pass. */
const vaultLpAcceptsCooldown = (c: number) =>
  !(c > BOUNDS.lpCooldownMax.value) && !(c < BOUNDS.bindCooldownMin.value);

const CLASSES = Object.keys(V22_LAUNCH_SETTINGS) as V22AssetClass[];

describe(`v22 launch settings inside program bounds (prog ${PROG.sha.slice(0, 8)}, stake ${STAKE.sha.slice(0, 8)})`, () => {
  it("table has exactly the four fields this file checks, for exactly major and meme", () => {
    expect([...CLASSES].sort()).toEqual(["major", "meme"]);
    const fields: (keyof V22LaunchSettings)[] = [
      "earnRedemptionCooldownSlots",
      "stakeCooldownSlots",
      "stakePoolMode",
      "staleWindowSlots",
    ];
    for (const cls of CLASSES)
      expect(Object.keys(V22_LAUNCH_SETTINGS[cls]).sort()).toEqual(fields);
  });

  it("predicates flip exactly at each bound (not vacuous)", () => {
    const {
      staleMin,
      staleMax,
      bindCooldownMin,
      lpCooldownMax,
      stakeCooldownMax,
    } = BOUNDS;
    expect(
      [
        staleMin.value - 1,
        staleMin.value,
        staleMax.value,
        staleMax.value + 1,
      ].map(tag38Accepts),
    ).toEqual([false, true, true, false]);
    expect(
      [0, 1, stakeCooldownMax.value, stakeCooldownMax.value + 1].map(
        stakeInitAcceptsCooldown,
      ),
    ).toEqual([false, true, true, false]);
    expect([0, 1, 2, 3, 255].map(stakeInitAcceptsMode)).toEqual([
      false,
      true,
      true,
      false,
      false,
    ]);
    expect(
      [
        0,
        bindCooldownMin.value - 1,
        bindCooldownMin.value,
        lpCooldownMax.value,
        lpCooldownMax.value + 1,
      ].map(vaultLpAcceptsCooldown),
    ).toEqual([false, false, true, true, false]);
  });

  for (const cls of CLASSES) {
    const row = V22_LAUNCH_SETTINGS[cls];
    describe(`${cls} row`, () => {
      it(`staleWindowSlots ${row.staleWindowSlots} passes tag 38 (prog v16_program.rs:30312-30313)`, () => {
        expect(Number.isSafeInteger(row.staleWindowSlots)).toBe(true);
        expect(tag38Accepts(row.staleWindowSlots)).toBe(true);
      });
      it(`stakeCooldownSlots ${row.stakeCooldownSlots} passes stake InitPool (processor.rs:155,159)`, () => {
        expect(Number.isSafeInteger(row.stakeCooldownSlots)).toBe(true);
        expect(stakeInitAcceptsCooldown(row.stakeCooldownSlots)).toBe(true);
      });
      it(`stakePoolMode ${row.stakePoolMode} is FEE_ONLY and creatable (state.rs:307, processor.rs:554)`, () => {
        expect(row.stakePoolMode).toBe(BOUNDS.riskModeFeeOnly.value);
        expect(stakeInitAcceptsMode(row.stakePoolMode)).toBe(true);
        // must fit the single risk_mode byte at instruction.rs:877
        expect(row.stakePoolMode).toBeGreaterThanOrEqual(0);
        expect(row.stakePoolMode).toBeLessThanOrEqual(255);
      });
      it(`earnRedemptionCooldownSlots ${row.earnRedemptionCooldownSlots} passes CreateLpVault and the bind (:33034, :39566)`, () => {
        expect(Number.isSafeInteger(row.earnRedemptionCooldownSlots)).toBe(
          true,
        );
        expect(vaultLpAcceptsCooldown(row.earnRedemptionCooldownSlots)).toBe(
          true,
        );
      });
    });
  }

  it("V22_STAKE_POOL_MODE_FEE_ONLY equals stake RISK_MODE_FEE_ONLY (not legacy 0, not FIRST_LOSS 1)", () => {
    expect(V22_STAKE_POOL_MODE_FEE_ONLY).toBe(BOUNDS.riskModeFeeOnly.value);
    expect(V22_STAKE_POOL_MODE_FEE_ONLY).not.toBe(
      BOUNDS.riskModeFirstLoss.value,
    );
    expect(V22_STAKE_POOL_MODE_FEE_ONLY).not.toBe(BOUNDS.riskModeLegacy.value);
  });

  describe("module doc claims in src/abi/v22-launch-settings.ts", () => {
    const doc = readFileSync(
      new URL("../src/abi/v22-launch-settings.ts", import.meta.url),
      "utf8",
    );
    const num = (s: string) => Number(s.replace(/,/g, ""));

    it("'chain bounds 9,000..=6,480,000' equals prog MIN/MAX_PERMISSIONLESS_RESOLVE_STALE_SLOTS, inclusive", () => {
      const m = /chain bounds ([\d,]+)\.\.(=?)([\d,]+)/.exec(doc);
      expect(m).not.toBeNull();
      expect(num(m![1])).toBe(BOUNDS.staleMin.value);
      expect(m![2]).toBe("="); // inclusive upper end, matching `stale_slots > MAX` rejection
      expect(num(m![3])).toBe(BOUNDS.staleMax.value);
    });

    it("'the program refuses < 150 at the vault-LP bind' equals prog MIN_BOUND_VAULT_REDEMPTION_COOLDOWN_SLOTS", () => {
      const m = /program refuses < ([\d,]+) at the vault-LP bind/.exec(doc);
      expect(m).not.toBeNull();
      expect(num(m![1])).toBe(BOUNDS.bindCooldownMin.value);
    });

    it("'0 legacy, 1 FIRST_LOSS, 2 FEE_ONLY' equals stake state.rs:305-307", () => {
      expect(doc).toContain(
        `${BOUNDS.riskModeLegacy.value} legacy, ${BOUNDS.riskModeFirstLoss.value} FIRST_LOSS, ${BOUNDS.riskModeFeeOnly.value} FEE_ONLY`,
      );
    });
  });

  it("every pinned constant line states the snapshot value", () => {
    for (const { value, pin } of Object.values(BOUNDS)) {
      const lit = /=\s*([\d_]+);$/.exec(pin.text);
      expect(lit, pin.text).not.toBeNull();
      expect(Number(lit![1].replace(/_/g, ""))).toBe(value);
    }
  });
});

// ---- Live re-read at the pinned commits (skipped when a sibling repo or the commit is absent). ----

const ALL_PINS: Pin[] = [...Object.values(BOUNDS).map((b) => b.pin), ...CHECKS];

/**
 * One `git cat-file --batch` spawn per repo: the first request checks the pinned commit exists,
 * the rest read each distinct pinned file once. Returns null (block skipped) when the repo or
 * the commit is absent; a file missing at the commit yields no lines, so its pins fail.
 */
function readRepoAt(src: Src): Map<string, string[]> | null {
  const dir = process.env[src.env] ?? join(homedir(), "agent-work", src.repo);
  if (!existsSync(join(dir, ".git"))) return null;
  const files = [
    ...new Set(ALL_PINS.filter((p) => p.src === src).map((p) => p.file)),
  ];
  const reqs = [`${src.sha}^{commit}`, ...files.map((f) => `${src.sha}:${f}`)];
  let out: Buffer;
  try {
    out = execFileSync("git", ["-C", dir, "cat-file", "--batch"], {
      input: reqs.join("\n") + "\n",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["pipe", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
  // Each reply: "<oid> <type> <size>\n<size bytes>\n", or "<request> missing\n".
  const blobs: (string[] | null)[] = [];
  let at = 0;
  for (let i = 0; i < reqs.length; i++) {
    const nl = out.indexOf(0x0a, at);
    if (nl < 0)
      throw new Error(`git cat-file --batch: short reply for ${src.repo}`);
    const m = /^[0-9a-f]+ \w+ (\d+)$/.exec(out.toString("utf8", at, nl));
    at = nl + 1;
    if (!m) {
      blobs.push(null);
      continue;
    }
    const size = Number(m[1]);
    blobs.push(out.toString("utf8", at, at + size).split("\n"));
    at += size + 1;
  }
  if (!blobs[0]) return null; // commit absent
  return new Map(files.map((f, i) => [f, blobs[i + 1] ?? []]));
}

function lineAt(files: Map<string, string[]>, pin: Pin): string {
  return (files.get(pin.file)?.[pin.line - 1] ?? "").trim();
}

for (const src of [PROG, STAKE]) {
  const files = readRepoAt(src);
  describe.skipIf(!files)(`live: ${src.repo} @ ${src.sha.slice(0, 8)}`, () => {
    for (const pin of ALL_PINS.filter((p) => p.src === src)) {
      it(`${pin.file}:${pin.line}`, { timeout: 30_000 }, () => {
        expect(lineAt(files!, pin)).toBe(pin.text);
      });
    }
  });
}
