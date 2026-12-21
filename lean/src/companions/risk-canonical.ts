/**
 * Which RiskController cfg of a market may a client trade on?
 *
 * InitRisk needs only a fresh cfg account and a payer: any wallet can create a second cfg for the same market, with its own lpAuth and its own LP
 * book (RiskController.lean handleInit). The cfg's program / dex / market binding (`assertCfgBound`) does not say WHO set it up. For a market launched
 * through the Launcher the answer is on chain: the MarketRecord keeps the creator (RecOff.creator, Launcher.lean:201). The canonical cfg of that market is
 * the one whose lpAuth is that creator; every other cfg is `nonCanonical`, with a reason. A client lists them all, shows a warning when there is more
 * than one (or none canonical), and trades only on `selected`.
 *
 * Client-side only: the chain still accepts any cfg. A market that is not in the Launcher has no creator record, so nothing can be attested for it from
 * chain: only a cfg the DEPLOYMENT lists (`trusted`, the manifest's `risk.cfgs`) may be selected (status "unverified": one listed cfg; "ambiguous": several
 * listed; "untrusted": cfgs exist but none is listed). On an RC build without the InitRisk creator gate (retired v8) any wallet can create a cfg for such a
 * market, so an unlisted cfg is never traded on (audit B-1).
 */
import { Connection, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { parseRiskCfg, assertCfgBound, RC_CFG_SIZE, type RiskCfg } from "../../vendor/companions/risk.js";
import type { CompanionDeployment } from "./deployment.js";
import { parseMarketRecord, MARKET_RECORD_SIZE, MARKET_RECORD_SIZE_V5, MARKET_RECORD_SIZE_V3 } from "../../vendor/companions/launcher.js";

/** v8 cfg without held top-ups (`parseRiskCfg` accepts it next to `RC_CFG_SIZE`) */
const RISK_CFG_SIZE_V8 = 536;
const RC_MAGIC = 0x43524c50, RECORD_MAGIC = 0x524d4c50;
const CFG_MARKET_OFFSET = 72, RECORD_MARKET_OFFSET = 40;

export interface RiskCfgEntry { address: PublicKey; cfg: RiskCfg }
export interface ClassifiedRiskCfg extends RiskCfgEntry {
  /** true for at most one cfg of a market: the creator's */
  canonical: boolean;
  /** plain words: why this cfg is (not) canonical */
  reason: string;
}
export type RiskCfgStatus =
  /** no cfg bound to the market */
  | "none"
  /** exactly one cfg, and it is the creator's */
  | "canonical"
  /** the creator's cfg and at least one other */
  | "canonical-with-others"
  /** launcher market, cfgs exist, none is the creator's */
  | "no-canonical"
  /** not a launcher market, exactly one cfg listed by the deployment: selected, but nothing on chain attests who made it */
  | "unverified"
  /** not a launcher market, several cfgs listed by the deployment (or several candidates and no way to tell): no way to tell which is meant */
  | "ambiguous"
  /** not a launcher market, cfgs exist but the deployment lists none of them: none is selected */
  | "untrusted";
export interface RiskCfgSurvey {
  market: PublicKey;
  /** the creator in the Launcher MarketRecord, null when the market has no (trusted) record */
  creator: PublicKey | null;
  launcherMarket: boolean;
  /** every cfg bound to the market; the canonical one first, then by t0Slot, then address */
  cfgs: ClassifiedRiskCfg[];
  canonical: ClassifiedRiskCfg | null;
  nonCanonical: ClassifiedRiskCfg[];
  /** the only cfg a client may trade on, or null */
  selected: ClassifiedRiskCfg | null;
  status: RiskCfgStatus;
  /** a plain sentence for the UI, null when there is nothing to warn about */
  warning: string | null;
}

export const RISK_CFG_WARNING = {
  others: "Another party also created a risk controller for this market. Trading on the creator's one.",
  duplicates: "The creator set up more than one risk controller for this market. Trading on the earliest one.",
  noCanonical: "A risk controller exists for this market, but not the creator's one, so it will not be used.",
  ambiguous: "More than one risk controller exists for this market and its creator is not known, so none will be used.",
  untrusted: "A risk controller exists for this market, but nothing shows who set it up (no launcher record, and this deployment does not list it), so it will not be used.",
} as const;

const byAge = (a: RiskCfgEntry, b: RiskCfgEntry) => (a.cfg.t0Slot < b.cfg.t0Slot ? -1 : a.cfg.t0Slot > b.cfg.t0Slot ? 1 : a.address.toBase58() < b.address.toBase58() ? -1 : 1);

/**
 * Pure. `cfgs`: candidate cfgs (cfgs of other markets are ignored). `record`: the Launcher MarketRecord of `market` (creator + market), or null.
 * A record that names another market counts as no record.
 */
export function classifyRiskCfgs(a: { market: PublicKey; cfgs: readonly RiskCfgEntry[]; record: { creator: PublicKey; market: PublicKey } | null; trusted?: readonly PublicKey[] }): RiskCfgSurvey {
  const cfgs = a.cfgs.filter((c) => c.cfg.market.equals(a.market)).sort(byAge);
  const rec = a.record && a.record.market.equals(a.market) ? a.record : null;
  const base = { market: a.market, creator: rec ? rec.creator : null, launcherMarket: rec !== null };
  const done = (all: ClassifiedRiskCfg[], status: RiskCfgStatus, selected: ClassifiedRiskCfg | null, warning: string | null): RiskCfgSurvey => {
    const canonical = all.find((c) => c.canonical) ?? null;
    const ordered = canonical ? [canonical, ...all.filter((c) => c !== canonical)] : all;
    return { ...base, cfgs: ordered, canonical, nonCanonical: all.filter((c) => !c.canonical), selected, status, warning };
  };
  if (cfgs.length === 0) return done([], "none", null, null);
  if (!rec) {
    // no creator on chain to compare with: a cfg is selectable only when the deployment itself lists it (manifest `risk.cfgs`)
    const listed = (c: RiskCfgEntry) => (a.trusted ?? []).some((t) => t.equals(c.address));
    const all = cfgs.map((c): ClassifiedRiskCfg => ({ ...c, canonical: false, reason: listed(c)
      ? "this market has no launcher record, so its creator is not known; the deployment lists this cfg"
      : "this market has no launcher record, so its creator is not known, and the deployment does not list this cfg" }));
    const ok = all.filter((c) => listed(c));
    if (ok.length === 1) return done(all, "unverified", ok[0], all.length > 1 ? RISK_CFG_WARNING.others : null); // the unlisted ones are never selected, but the user is told they exist
    if (ok.length > 1) return done(all, "ambiguous", null, RISK_CFG_WARNING.ambiguous);
    return done(all, "untrusted", null, RISK_CFG_WARNING.untrusted);
  }
  const mine = cfgs.filter((c) => c.cfg.lpAuth.equals(rec.creator));
  const first = mine[0] ?? null;
  const all = cfgs.map((c): ClassifiedRiskCfg => {
    if (c === first) return { ...c, canonical: true, reason: "its LP authority is the market creator recorded by the launcher" };
    if (c.cfg.lpAuth.equals(rec.creator)) return { ...c, canonical: false, reason: "duplicate: the market creator set up an earlier risk controller for this market" };
    return { ...c, canonical: false, reason: `its LP authority ${c.cfg.lpAuth.toBase58()} is not the market creator ${rec.creator.toBase58()}` };
  });
  const canonical = all.find((c) => c.canonical) ?? null;
  if (!canonical) return done(all, "no-canonical", null, RISK_CFG_WARNING.noCanonical);
  const others = all.filter((c) => !c.canonical);
  if (others.length === 0) return done(all, "canonical", canonical, null);
  const onlyCreators = others.every((c) => c.cfg.lpAuth.equals(rec.creator));
  return done(all, "canonical-with-others", canonical, onlyCreators ? RISK_CFG_WARNING.duplicates : RISK_CFG_WARNING.others);
}

/**
 * Every RiskController cfg bound to `market` (getProgramAccounts: cfg size + magic + market at offset 72, for the 552 B and the 536 B cfg). When `bind`
 * is given a cfg bound to another Core / dex is dropped (`assertCfgBound`).
 */
export async function listRiskCfgs(conn: Connection, riskProgram: PublicKey, market: PublicKey, bind?: { percolator: PublicKey; dex?: PublicKey }): Promise<RiskCfgEntry[]> {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(RC_MAGIC);
  const out: RiskCfgEntry[] = [];
  for (const size of [RC_CFG_SIZE, RISK_CFG_SIZE_V8]) {
    const rows = await conn.getProgramAccounts(riskProgram, { commitment: "confirmed", filters: [
      { dataSize: size }, { memcmp: { offset: 0, bytes: bs58.encode(magic) } }, { memcmp: { offset: CFG_MARKET_OFFSET, bytes: market.toBase58() } },
    ] });
    for (const r of rows) {
      if (!r.account.owner.equals(riskProgram)) continue; // do not trust the RPC's owner filter: a cfg under another program id is never listed
      let cfg: RiskCfg;
      try { cfg = parseRiskCfg(Buffer.from(r.account.data)); } catch { continue; }
      if (!cfg.market.equals(market)) continue;
      if (bind) { try { assertCfgBound(cfg, { percolator: bind.percolator, dex: bind.dex, market }); } catch { continue; } }
      out.push({ address: r.pubkey, cfg });
    }
  }
  return out;
}

/** The launcher MarketRecord of `market`: owned by `launcherProgram`, naming this market, and (when `canonicalCfgs` is given) under one of those launcher cfgs. Null when there is none. */
export async function readMarketCreator(conn: Connection, launcherProgram: PublicKey, market: PublicKey, canonicalCfgs?: readonly PublicKey[]): Promise<{ creator: PublicKey; market: PublicKey; record: PublicKey } | null> {
  const magic = Buffer.alloc(4); magic.writeUInt32LE(RECORD_MAGIC);
  for (const size of [MARKET_RECORD_SIZE, MARKET_RECORD_SIZE_V5, MARKET_RECORD_SIZE_V3]) {
    const rows = await conn.getProgramAccounts(launcherProgram, { commitment: "confirmed", filters: [
      { dataSize: size }, { memcmp: { offset: 0, bytes: bs58.encode(magic) } }, { memcmp: { offset: RECORD_MARKET_OFFSET, bytes: market.toBase58() } },
    ] });
    for (const r of rows) {
      if (!r.account.owner.equals(launcherProgram)) continue;
      try {
        const rec = parseMarketRecord(Buffer.from(r.account.data));
        if (!rec.market.equals(market)) continue;
        if (canonicalCfgs && !canonicalCfgs.some((c) => c.equals(rec.cfg))) continue;
        return { creator: rec.creator, market: rec.market, record: r.pubkey };
      } catch { /* not a record */ }
    }
  }
  return null;
}

/**
 * list + creator record + classify, for the RiskController, Launcher and canonical launcher cfgs of ONE deployment (the manifest is the trust root).
 * The RiskController is `deployment.programs.riskController`; there is no separate id argument, so build `deployment` from the manifest (companionDeploymentFromJson), never from a hand-written id: a retired RC id accepts InitRisk from a stranger, so a
 * stranger's cfg whose lpAuth is the creator would classify as canonical under it. (`pickCanonicalCfg` in the vendored risk.ts enforces the same pin
 * as `rcProgram`.) Throws when the deployment has no riskController, and when it has a launcher but no canonical launcher cfg (a record could never be
 * attested, so the survey would silently treat every market as a non-launcher one). Without `deployment.programs.launcher` the creator is unknown: a cfg is
 * then selectable only when `trusted` (the manifest's `risk.cfgs`) lists it (status "unverified" / "ambiguous" / "untrusted").
 */
export async function surveyRiskCfgs(conn: Connection, a: {
  deployment: Pick<CompanionDeployment, "programs" | "launcherCfgs">; market: PublicKey; percolator?: PublicKey; dex?: PublicKey;
  /** the deployment's own list of cfgs (manifest `risk.cfgs`): the only ones selectable on a market with no launcher record */
  trusted?: readonly PublicKey[];
}): Promise<RiskCfgSurvey> {
  const rc = a.deployment.programs.riskController;
  if (!rc) throw new Error("surveyRiskCfgs: the deployment has no riskController program id");
  const lp = a.deployment.programs.launcher;
  if (lp && a.deployment.launcherCfgs.length === 0) throw new Error("surveyRiskCfgs: the deployment has a launcher but no canonical launcher cfg (launcherCfgs is empty)");
  const cfgs = await listRiskCfgs(conn, rc, a.market, a.percolator ? { percolator: a.percolator, dex: a.dex } : undefined);
  const record = lp ? await readMarketCreator(conn, lp, a.market, a.deployment.launcherCfgs) : null;
  return classifyRiskCfgs({ market: a.market, cfgs, record, trusted: a.trusted });
}
