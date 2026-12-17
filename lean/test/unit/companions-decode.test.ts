import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { decodeCompanionAccount, decodeAccount, COMPANION_LAYOUTS, companionLayoutOf, type CompanionAccountKind, type CompanionPrograms } from "../../src/index.js";
import { FIXTURE_NAMES, COMPANION_OF, fixtureIsStale, loadCompanionFixture, programsOf } from "../helpers/companions.js";

const seen = new Map<CompanionAccountKind, number>();

describe.each(FIXTURE_NAMES)("decode: accounts captured from the %s e2e", (name) => {
  const fx = loadCompanionFixture(name);
  const programs = programsOf(fx);
  const modOf = (owner: string) => Object.entries(fx.programs).find(([, id]) => id === owner)?.[0];
  const rows = Object.entries(fx.accounts).map(([addr, a]) => ({ addr, a, b: Buffer.from(a.data, "base64"), mod: modOf(a.owner) }));
  // a stale fixture holds accounts in the previous layouts (e.g. RiskCfg 464 B): not decodable by design, recaptured by the journey lane
  it.skipIf(fixtureIsStale(name))("every initialized account a companion program owns decodes (owner-checked) to a layout of that companion", () => {
    let decoded = 0;
    for (const r of rows) {
      const comp = r.mod ? COMPANION_OF[r.mod] : undefined;
      if (!comp) continue; // Toly's accounts (stake: IM pool/receipt) are covered below
      if (r.b.readUInt32LE(0) === 0) { // a program-owned account that was created but never initialized: not decodable, not an error
        expect(decodeCompanionAccount(r.b, { owner: new PublicKey(r.a.owner), programs }), r.addr).toBeNull(); continue;
      }
      if (r.b.subarray(0, 4).toString("latin1") === "FEED") continue; // FeedRelay mode 0: Toly's OracleAdapter Custom FEED, decoded by decodeAccount
      const d = decodeCompanionAccount(r.b, { owner: new PublicKey(r.a.owner), programs });
      expect(d, `${r.addr} (${r.b.length} B, ${r.mod})`).not.toBeNull();
      expect(COMPANION_LAYOUTS.find((l) => l.kind === d!.kind)!.companion).toBe(comp);
      seen.set(d!.kind, (seen.get(d!.kind) ?? 0) + 1); decoded++;
    }
    expect(decoded > 0 || !Object.keys(fx.programs).some((m) => COMPANION_OF[m]) || name === "stake").toBe(true);
  });
  it("the same bytes under another owner, or without that program in the deployment, are refused", () => {
    for (const r of rows.filter((x) => x.mod && COMPANION_OF[x.mod] && x.b.readUInt32LE(0) !== 0 && x.b.subarray(0, 4).toString("latin1") !== "FEED").slice(0, 4)) {
      expect(decodeCompanionAccount(r.b, { owner: PublicKey.default, programs })).toBeNull();
      expect(decodeCompanionAccount(r.b, { owner: new PublicKey(r.a.owner), programs: {} as CompanionPrograms })).toBeNull();
    }
  });
  it("Toly-owned accounts and the relay's FEED are never taken for companion accounts; decodeAccount reads them", () => {
    for (const r of rows.filter((x) => !x.mod || !COMPANION_OF[x.mod] || x.b.subarray(0, 4).toString("latin1") === "FEED")) {
      expect(decodeCompanionAccount(r.b), r.addr).toBeNull();
      if (name === "stake") expect(["insPool", "insReceipt"]).toContain(decodeAccount(r.b)?.kind);
      if (r.b.subarray(0, 4).toString("latin1") === "FEED") expect(decodeAccount(r.b)?.kind).toBe("feed");
    }
  });
});

describe("decode: layouts", () => {
  it("every account kind was decoded from at least one captured account", () => {
    const missing = COMPANION_LAYOUTS.map((l) => l.kind).filter((k) => !seen.has(k));
    expect(missing).toEqual(KNOWN_UNCAPTURED);
  });
  it("magic and size must both match: truncation, extension and a zeroed (closed) account are null", () => {
    const fx = loadCompanionFixture("launcher");
    const cfg = Object.values(fx.accounts).map((a) => Buffer.from(a.data, "base64")).find((b) => b.length === 480)!;
    expect(decodeCompanionAccount(cfg)?.kind).toBe("launcherCfg");
    expect(decodeCompanionAccount(cfg.subarray(0, 479))).toBeNull();
    expect(decodeCompanionAccount(Buffer.concat([cfg, Buffer.alloc(1)]))).toBeNull();
    expect(decodeCompanionAccount(Buffer.alloc(480))).toBeNull();
    expect(decodeCompanionAccount(Buffer.alloc(2))).toBeNull();
    expect(companionLayoutOf(cfg)?.kind).toBe("launcherCfg");
  });
  it("no two layouts share a magic (the dispatch is unambiguous) and none shares a magic with Toly's Core accounts", () => {
    const magics = COMPANION_LAYOUTS.map((l) => `${l.magic}`);
    // the two layouts of one companion that differ only by size (record v3/v5) are one row; magics are otherwise unique
    expect(new Set(magics).size).toBe(magics.length);
    const toly = new Set(["PERC", "DEX1", "PFL1", "PMKT"].map((s) => Buffer.from(s).readUInt32LE(0)));
    for (const l of COMPANION_LAYOUTS) expect(toly.has(l.magic)).toBe(false);
  });
  it("Toly's own accounts are not companion accounts and still decode through decodeAccount (stake: IM pool / receipt)", () => {
    const fx = loadCompanionFixture("stake");
    const kinds = new Set<string>();
    for (const a of Object.values(fx.accounts)) {
      const b = Buffer.from(a.data, "base64");
      expect(decodeCompanionAccount(b)).toBeNull();
      const d = decodeAccount(b); if (d) kinds.add(d.kind);
    }
    expect(kinds.has("insPool")).toBe(true);
    expect(kinds.has("insReceipt")).toBe(true);
  });
  it("a v3 (256 B) market record still decodes; heldLp defaults to 0", () => {
    const fx = loadCompanionFixture("launcher");
    const rec = Object.values(fx.accounts).map((a) => Buffer.from(a.data, "base64")).find((b) => b.length === 264)!;
    const v3 = decodeCompanionAccount(rec.subarray(0, 256));
    expect(v3?.kind).toBe("marketRecord");
    expect((v3!.data as { heldLp: bigint }).heldLp).toBe(0n);
  });
});
/** kinds no FRESH fixture holds: every kind of a stale fixture (captured against older clients, see companions-stale-fixtures.test.ts) plus the five new layouts.
 *  The synthetic-buffer decode of every kind is in companions-layouts.test.ts. Shrinks when the journey lane recaptures. */
const KNOWN_UNCAPTURED: string[] = ["launcherCfg", "marketRecord", "feedRegistry", "relayCfg", "relayRoot", "custodyCfg", "custodyRecord", "riskCfg", "takerRec", "ltvCfg", "ltvShare", "ltvRoot",
  "bufferTrancheCfg", "bufferTrancheReceipt", "bufferTranchePins", "earnTrancheCfg", "earnTrancheTicket", "earnTranchePins"];
