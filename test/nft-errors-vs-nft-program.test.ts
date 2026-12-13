/**
 * Differential: src/abi/nft-errors.ts NFT_ERRORS vs the percolator-nft `NftError` enum.
 *
 * Fixture test/fixtures/nft-b22280c1/error.rs.txt is src/error.rs, byte for byte, from
 *   dcccrypto/percolator-nft devnet/v22-fresh-ids @ b22280c1eed03df64a66a45d6611c4b2c9d2aa5b
 * (the v2.2 NFT tip; read with `gh api repos/dcccrypto/percolator-nft/contents/src/error.rs?ref=<sha>`,
 * git blob a3be7984803b11977fee661c4830925deff287dc, checked below so the copy cannot drift).
 *
 * Other v2.2 heads, checked 2026-12-13:
 *   - fix/v22-audit-1017-s1-2-nft-incarnation 95dcece4 (cited in nft-errors.ts), fix/v22-fresh-ids-pins,
 *     fix/v22-portfolio-layout20-loss-provenance: same enum 0..28; the tip only adds a #[cfg(test)] module.
 *   - feat/v22-layout-nft fe76ca82, release/v22-nft, release/v22-nft-rem, main and b257417 (the build on
 *     devnet NFT 27LWmR72): same enum without 28 StalePortfolioIncarnation. The SDK row 28 is then unused,
 *     never wrong.
 * At b22280c1 no percolator-nft source file returns a raw ProgramError::Custom(n); every custom code is an NftError.
 *
 * Checked: numbering (0..N contiguous, same key set), names (exact) and text (each SDK hint states the
 * same reason as the Rust doc comment for that code, via a reviewed phrase pair per code).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NFT_ERRORS } from "../src/abi/nft-errors.js";
import { parseErrorFromLogs, type ErrorInfo } from "../src/abi/errors.js";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";

const NFT_SHA = "b22280c1eed03df64a66a45d6611c4b2c9d2aa5b";
const ERROR_RS_BLOB = "a3be7984803b11977fee661c4830925deff287dc";
const RUST = readFileSync(fileURLToPath(new URL("./fixtures/nft-b22280c1/error.rs.txt", import.meta.url)), "utf8");

type RustRow = { code: number; name: string; doc: string };

/** Variants of `pub enum NftError { .. }` with their `///` doc text joined into one line. */
function parseNftErrorEnum(src: string): RustRow[] {
  const m = /pub enum NftError \{([\s\S]*?)\n\}/.exec(src);
  if (!m) throw new Error("NftError enum not found");
  const rows: RustRow[] = [];
  let doc: string[] = [];
  for (const raw of m[1]!.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("///")) { doc.push(line.slice(3).trim()); continue; }
    const v = /^([A-Za-z0-9_]+)\s*=\s*(\d+),$/.exec(line);
    if (v) { rows.push({ code: Number(v[2]), name: v[1]!, doc: doc.join(" ") }); doc = []; continue; }
    if (line === "" || line.startsWith("//")) { if (line === "") doc = []; continue; }
    throw new Error(`unexpected enum line: ${line}`);
  }
  return rows;
}

/** Every numbering/name difference between the Rust enum and an SDK table. */
function diffTable(rust: RustRow[], table: Readonly<Record<number, ErrorInfo>>): string[] {
  const out: string[] = [];
  const rustCodes = new Set(rust.map((r) => r.code));
  for (const r of rust) {
    const s = table[r.code];
    if (!s) out.push(`${r.code} ${r.name}: missing in SDK`);
    else if (s.name !== r.name) out.push(`${r.code}: SDK ${s.name} != Rust ${r.name}`);
  }
  for (const k of Object.keys(table)) if (!rustCodes.has(Number(k))) out.push(`${k}: SDK-only code`);
  return out;
}

// Reviewed reason pairs: [phrase in the Rust doc, phrase in the SDK hint] (case-insensitive). A snapshot of a manual
// read of all 29 rows on 2026-12-13: it catches a hint moved to another code or rewritten, not every change in meaning.
const SAME_REASON: Record<number, [string, string]> = {
  0: ["position is not open", "no open position"],
  1: ["nft already minted", "already been minted"],
  2: ["pda does not match", "does not match its expected address"],
  3: ["not owned by the percolator program", "not owned by a percolator program"],
  4: ["too short", "too short"],
  5: ["out of range", "out of range"],
  6: ["changed since nft was minted", "changed since the nft was minted"],
  7: ["only the nft holder", "only the nft holder"],
  8: ["funding settlement overflow", "funding settlement overflowed"],
  9: ["mint authority", "mint authority"],
  10: ["layout version not recognized", "layout version is not recognised"],
  11: ["being liquidated", "being liquidated"],
  12: ["funding must be settled before transfer", "settle funding before transferring"],
  13: ["not a known percolator program", "not a known percolator wrapper"],
  14: ["fully closed", "close the position fully"],
  15: ["extraaccountmetalist pda does not match", "account list does not match"],
  16: ["source or destination token account", "source or destination token account"],
  17: ["not via token-2022 cpi", "only be called by the token program"],
  18: ["lp account", "lp accounts"],
  19: ["reallocated to a different account", "reused by a different account"],
  20: ["reassigned to a different owner", "belongs to a different owner"],
  21: ["not owned by a known percolator wrapper", "not owned by a known percolator wrapper"],
  22: ["no active leg", "no open position on that market"],
  23: ["failed v16 decode", "could not be read"],
  24: ["close/resolve/stale gate", "closing, resolved or stale"],
  25: ["closed and reused by a newer position", "closed and reused by a newer position"],
  26: ["nftregistry", "no nft registry"],
  27: ["more than one active leg", "single open position"],
  28: ["earlier incarnation", "earlier version of the portfolio"],
};

const rust = parseNftErrorEnum(RUST);

describe(`NFT_ERRORS vs percolator-nft NftError @ ${NFT_SHA.slice(0, 8)}`, () => {
  it("fixture is the upstream error.rs blob, unmodified", () => {
    const buf = Buffer.from(RUST, "utf8");
    const blob = createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
    expect(blob).toBe(ERROR_RS_BLOB);
  });

  it("Rust enum is 0..28 contiguous (29 codes)", () => {
    expect(rust.map((r) => r.code)).toEqual(Array.from({ length: 29 }, (_, i) => i));
    expect(rust[28]!.name).toBe("StalePortfolioIncarnation");
  });

  it("every code and name matches; no SDK-only code", () => {
    expect(diffTable(rust, NFT_ERRORS)).toEqual([]);
    expect(Object.keys(NFT_ERRORS).length).toBe(rust.length);
  });

  it("each SDK hint gives the same reason as the Rust doc for that code", () => {
    const bad: string[] = [];
    for (const r of rust) {
      const pair = SAME_REASON[r.code];
      if (!pair) { bad.push(`${r.code}: no reviewed pair`); continue; }
      const doc = r.doc.toLowerCase().replace(/\s+/g, " ");
      const hint = NFT_ERRORS[r.code]!.hint.toLowerCase();
      if (!doc.includes(pair[0])) bad.push(`${r.code} ${r.name}: Rust doc lacks "${pair[0]}"`);
      if (!hint.includes(pair[1])) bad.push(`${r.code} ${r.name}: SDK hint lacks "${pair[1]}"`);
    }
    expect(bad).toEqual([]);
    expect(Object.keys(SAME_REASON).length).toBe(rust.length);
  });

  it("hints are distinct, so no two codes show the same reason", () => {
    const hints = Object.values(NFT_ERRORS).map((e) => e.hint);
    expect(new Set(hints).size).toBe(hints.length);
  });

  it("parseErrorFromLogs on the v2.2 NFT program returns the Rust name for every code", () => {
    for (const r of rust) {
      const log = `Program ${PROGRAM_IDS_DEVNET_V22.nft} failed: custom program error: 0x${r.code.toString(16)}`;
      expect(parseErrorFromLogs([log]), `code ${r.code}`).toMatchObject({ program: "nft", code: r.code, name: r.name });
    }
  });

  it("negative control: shifted, renamed or missing rows are reported", () => {
    const shifted = { ...NFT_ERRORS, 27: NFT_ERRORS[28]!, 28: NFT_ERRORS[27]! };
    expect(diffTable(rust, shifted)).toEqual([
      "27: SDK StalePortfolioIncarnation != Rust MultiLegNotWrappable",
      "28: SDK MultiLegNotWrappable != Rust StalePortfolioIncarnation",
    ]);
    const missing: Record<number, ErrorInfo> = { ...NFT_ERRORS };
    delete missing[28];
    expect(diffTable(rust, missing)).toEqual(["28 StalePortfolioIncarnation: missing in SDK"]);
    expect(diffTable(rust, { ...NFT_ERRORS, 29: { name: "X", hint: "x" } })).toEqual(["29: SDK-only code"]);
    // The pre-S1-2 enum (fe76ca82 / b257417) has no 28: the SDK row is extra, not wrong.
    expect(diffTable(rust.slice(0, 28), NFT_ERRORS)).toEqual(["28: SDK-only code"]);
  });
});
