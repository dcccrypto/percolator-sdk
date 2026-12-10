// Differential test: every v2.2 program id in src/config/program-id-strings.ts against the
// program sources (prog rc23 / stake / nft / match, pinned by sha:file:line + verbatim line in the
// fixture) and against a read-only devnet getAccountInfo probe. Also: malformed env overrides
// (not base58, wrong length, whitespace) are refused or ignored, never used.
//
// Refresh the devnet block with `node scripts/probe-program-ids-devnet.mjs` (read-only).
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import {
  safeEnv,
  PROGRAM_IDS,
  PROGRAM_IDS_DEVNET_V22,
  PROGRAM_IDS_V17,
  NFT_PROGRAM_IDS,
} from "../src/config/program-id-strings.js";
import { getProgramId, getMatcherProgramId } from "../src/config/program-ids.js";
import { getStakeProgramId, STAKE_PROGRAM_IDS } from "../src/solana/stake.js";
import { NFT_PROGRAM_ID, resolveNftProgramOverride } from "../src/abi/nft.js";

type SourceRow = { ref: string; kind: string; line: string };
type IdRow = { sdk: string; sdkRefs: string[]; source: SourceRow[] };
type DevnetRow = {
  executable: boolean;
  owner: string;
  stateTag: number;
  programData: string;
  programDataExists: boolean;
  programDataOwner: string;
  programDataTag: number;
  lastDeploySlot: number;
};
const FX = JSON.parse(
  readFileSync(new URL("./fixtures/program-ids-declare-id-2026-12-10.json", import.meta.url), "utf8"),
) as {
  wrapperDeclareIdPlaceholder: { line: string };
  ids: Record<"percolator" | "matcher" | "nft" | "vault", IdRow>;
  devnet: { upgradeableLoader: string; ids: Record<string, DevnetRow> };
};

const NAMES = ["percolator", "matcher", "nft", "vault"] as const;
const UPGRADEABLE = "BPFLoaderUpgradeab1e11111111111111111111111";

const KEYS = ["PROGRAM_ID", "MATCHER_PROGRAM_ID", "STAKE_PROGRAM_ID", "NFT_PROGRAM_ID", "PERCOLATOR_SDK_ALLOW_PROGRAM_OVERRIDE", "NETWORK", "NEXT_PUBLIC_DEFAULT_NETWORK"];
const SAVED = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

/** The single base58 pubkey literal on a source line (`pubkey!("…")`, `declare_id!("…")` or `KEY=…`). */
function literalOf(line: string): string {
  const m = [...line.matchAll(/(?:"|=)([1-9A-HJ-NP-Za-km-z]{32,44})(?:"|$)/g)].map((x) => x[1]);
  expect(m, `exactly one pubkey literal in: ${line}`).toHaveLength(1);
  return m[0];
}

describe("v2.2 program ids vs program sources (fixture-pinned)", () => {
  it("fixture covers exactly the four PROGRAM_IDS_DEVNET_V22 entries, all distinct 32-byte keys", () => {
    expect(Object.keys(PROGRAM_IDS_DEVNET_V22).sort()).toEqual([...NAMES].sort());
    expect(Object.keys(FX.ids).sort()).toEqual([...NAMES].sort());
    expect(Object.keys(FX.devnet.ids).sort()).toEqual([...NAMES].sort());
    const vals = NAMES.map((n) => PROGRAM_IDS_DEVNET_V22[n]);
    expect(new Set(vals).size).toBe(4);
    for (const v of vals) {
      expect(new PublicKey(v).toBytes()).toHaveLength(32);
      expect(new PublicKey(v).toBase58()).toBe(v);
    }
  });

  it.each(NAMES)("%s: SDK value == every pinned source literal", (name) => {
    const row = FX.ids[name];
    expect(PROGRAM_IDS_DEVNET_V22[name]).toBe(row.sdk);
    expect(row.source.length).toBeGreaterThan(0);
    for (const s of row.source) {
      expect(s.ref).toMatch(/^[a-z]+@[0-9a-f]{8}:[\w./-]+:\d+$/);
      expect(literalOf(s.line), s.ref).toBe(PROGRAM_IDS_DEVNET_V22[name]);
    }
  });

  it("the wrapper's declare_id! is a placeholder, so its id is pinned by deploy refs + stake/nft allowlists", () => {
    const placeholder = literalOf(FX.wrapperDeclareIdPlaceholder.line);
    expect(placeholder.startsWith("Perco1ator111")).toBe(true);
    expect(placeholder).not.toBe(PROGRAM_IDS_DEVNET_V22.percolator);
    const kinds = FX.ids.percolator.source.map((s) => s.ref.split("@")[0]);
    expect(kinds).toEqual(["prog", "stake", "nft"]);
  });

  it("vault id is percolator-stake's declare_id!", () => {
    const decl = FX.ids.vault.source.find((s) => s.line.includes("declare_id!"));
    expect(decl?.ref).toBe("stake@53f54803:src/lib.rs:101");
    expect(literalOf(decl!.line)).toBe(PROGRAM_IDS_DEVNET_V22.vault);
  });

  it("every other SDK entry that should be the v2.2 set resolves to it", () => {
    expect(PROGRAM_IDS.devnet.percolator).toBe(PROGRAM_IDS_DEVNET_V22.percolator); // :37
    expect(PROGRAM_IDS.devnet.matcher).toBe(PROGRAM_IDS_DEVNET_V22.matcher); // :38
    expect(PROGRAM_IDS_V17).toBe(PROGRAM_IDS_DEVNET_V22); // :92 alias, same object
    expect(NFT_PROGRAM_IDS.devnet).toBe(PROGRAM_IDS_DEVNET_V22.nft); // :138
    expect(STAKE_PROGRAM_IDS.devnet).toBe(PROGRAM_IDS_DEVNET_V22.vault);
    expect(getProgramId("devnet").toBase58()).toBe(FX.ids.percolator.sdk);
    expect(getMatcherProgramId("devnet").toBase58()).toBe(FX.ids.matcher.sdk);
    expect(getStakeProgramId("devnet").toBase58()).toBe(FX.ids.vault.sdk);
    // NFT_PROGRAM_ID resolves at import, so only pin it when the ambient env did not override it.
    if (!SAVED.NFT_PROGRAM_ID) expect(NFT_PROGRAM_ID.toBase58()).toBe(FX.ids.nft.sdk);
  });
});

describe("v2.2 program ids on devnet (read-only probe, fixture-pinned)", () => {
  it.each(NAMES)("%s: executable, owned by the upgradeable loader, programdata present at the derived address", (name) => {
    const d = FX.devnet.ids[name];
    expect(FX.devnet.upgradeableLoader).toBe(UPGRADEABLE);
    expect(d.executable).toBe(true);
    expect(d.owner).toBe(UPGRADEABLE);
    expect(d.stateTag).toBe(2); // UpgradeableLoaderState::Program
    const [derived] = PublicKey.findProgramAddressSync(
      [new PublicKey(PROGRAM_IDS_DEVNET_V22[name]).toBuffer()],
      new PublicKey(UPGRADEABLE),
    );
    expect(d.programData).toBe(derived.toBase58());
    expect(d.programDataExists).toBe(true);
    expect(d.programDataOwner).toBe(UPGRADEABLE);
    expect(d.programDataTag).toBe(3); // UpgradeableLoaderState::ProgramData
    expect(d.lastDeploySlot).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Env overrides: malformed values are refused (throw) or ignored (default / trimmed known id).
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
});

function malformed(known: string): Array<[string, string]> {
  return [
    ["non-base58 char 0", known.slice(0, -1) + "0"],
    ["non-base58 chars O/I/l", "OIl" + known.slice(3)],
    ["too short (decodes to < 32 bytes)", known.slice(0, 20)],
    ["too long (known + 1 char)", known + "x"],
    ["35 x '1' (35 zero bytes)", "1".repeat(35)],
    ["88-char base58", known + known],
    ["single space", " "],
    ["tab+newline", "\t\n"],
    ["known id, leading/trailing spaces", ` ${known} `],
    ["known id, trailing newline", `${known}\n`],
    ["known id, inner space", `${known.slice(0, 10)} ${known.slice(10)}`],
  ];
}

/** Run `resolve`; it must throw or return one of `allowed`. Returns which happened. */
function refusedOrIgnored(resolve: () => string | undefined, allowed: string[]): "refused" | "ignored" {
  let got: string | undefined;
  try {
    got = resolve();
  } catch (e) {
    expect(String(e)).toMatch(/not a known|Invalid public key|Non-base58/);
    return "refused";
  }
  expect(allowed, `malformed override was USED: ${JSON.stringify(got)}`).toContain(got);
  return "ignored";
}

const RESOLVERS = [
  { env: "PROGRAM_ID", known: PROGRAM_IDS_DEVNET_V22.percolator, run: () => getProgramId().toBase58() },
  { env: "MATCHER_PROGRAM_ID", known: PROGRAM_IDS_DEVNET_V22.matcher, run: () => getMatcherProgramId().toBase58() },
  {
    env: "STAKE_PROGRAM_ID",
    known: PROGRAM_IDS_DEVNET_V22.vault,
    run: () => {
      process.env.NETWORK = "devnet";
      return getStakeProgramId().toBase58();
    },
  },
  { env: "NFT_PROGRAM_ID", known: PROGRAM_IDS_DEVNET_V22.nft, run: () => resolveNftProgramOverride() ?? PROGRAM_IDS_DEVNET_V22.nft },
] as const;

describe("env overrides: malformed values never become the program id", () => {
  for (const r of RESOLVERS) {
    for (const optIn of [false, true]) {
      it.each(malformed(r.known))(`${r.env} (opt-in=${optIn}): %s`, (_label, value) => {
        process.env[r.env] = value;
        if (optIn) process.env.PERCOLATOR_SDK_ALLOW_PROGRAM_OVERRIDE = "1";
        // The only acceptable non-throwing outcome is the canonical v2.2 id (default, or the trimmed
        // known id for NFT_PROGRAM_ID which trims before its allowlist check).
        refusedOrIgnored(r.run, [r.known]);
      });
    }

    it(`${r.env}: empty string is ignored (default)`, () => {
      process.env[r.env] = "";
      expect(r.run()).toBe(r.known);
    });

    it(`${r.env}: the exact known id is used as-is`, () => {
      process.env[r.env] = r.known;
      expect(r.run()).toBe(r.known);
    });

    it(`${r.env}: a well-formed but unlisted key is refused without the opt-in flag`, () => {
      process.env[r.env] = "11111111111111111111111111111111"; // System Program, valid 32-byte key
      expect(r.run).toThrow(/not a known/);
    });
  }

  it("whitespace around a known id: PROGRAM_ID/MATCHER/STAKE refuse, NFT trims to the same id", () => {
    const outcome = (r: (typeof RESOLVERS)[number]) => {
      process.env[r.env] = ` ${r.known}\n`;
      const o = refusedOrIgnored(r.run, [r.known]);
      delete process.env[r.env];
      return o;
    };
    expect(RESOLVERS.map(outcome)).toEqual(["refused", "refused", "refused", "ignored"]);
  });

  it("opt-in flag must be exactly '1'", () => {
    for (const flag of ["true", " 1", "1\n", "yes", "01"]) {
      process.env.PROGRAM_ID = "11111111111111111111111111111111";
      process.env.PERCOLATOR_SDK_ALLOW_PROGRAM_OVERRIDE = flag;
      expect(() => getProgramId(), flag).toThrow(/not a known/);
    }
  });

  it("safeEnv is a raw reader (no trimming); validation lives in the resolvers above", () => {
    process.env.PROGRAM_ID = ` ${PROGRAM_IDS_DEVNET_V22.percolator}\n`;
    expect(safeEnv("PROGRAM_ID")).toBe(` ${PROGRAM_IDS_DEVNET_V22.percolator}\n`);
    expect(safeEnv("__PERCOLATOR_UNSET_KEY__")).toBeUndefined();
  });
});
