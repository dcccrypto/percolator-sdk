// Helpers for the companion fixtures (scripts/companions-capture/pack.mjs output): revive JSON-encoded builder arguments, load fixtures,
// and a read-only Connection over a fixture's accounts.
import { readFileSync } from "node:fs";
import { PublicKey, TransactionInstruction, type Connection } from "@solana/web3.js";
import bs58 from "bs58";
import type { CompanionName, CompanionPrograms } from "../../src/index.js";
import * as launcher from "../../vendor/companions/launcher.js";
import * as betagate from "../../vendor/companions/betagate.js";
import * as feedrelay from "../../vendor/companions/feedrelay.js";
import * as custody from "../../vendor/companions/custody.js";
import * as risk from "../../vendor/companions/risk.js";
import * as ltv from "../../vendor/companions/long-tail-vault.js";
import * as btranche from "../../vendor/companions/buffer-tranche.js";
import * as tranche from "../../vendor/companions/earn-tranche.js";
import * as stake from "../../vendor/companions/stake.js";

export interface IxJson { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }
export interface Call { mod: string; fn: string; args: unknown[]; result: IxJson | IxJson[]; chain: { sent: boolean; ok?: boolean; code?: number | null } }
export interface CompanionFixture {
  source: { companionsCommit: string; clients: Record<string, string>; harness: string }; e2e: { ok: number | null; failed: number | null };
  programs: Record<string, string>; calls: Call[]; accounts: Record<string, { owner: string; data: string }>;
}
export const FIXTURE_NAMES = ["launcher", "betagate", "feedrelay", "custody", "risk", "earn", "btranche", "ltv", "stake"] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];
export const loadCompanionFixture = (n: FixtureName): CompanionFixture =>
  JSON.parse(readFileSync(new URL(`../fixtures/companions/${n}.json`, import.meta.url), "utf8"));

/** the vendored module a recorded call (`mod` = the companions repo's client file name) belongs to */
export const MODULES: Record<string, Record<string, unknown>> = { launcher, betagate, feedrelay, custody, risk, ltv, btranche, tranche, stake } as never;
/** recorded module -> companion name in COMPANION_OPS (stake has no program of its own) */
export const COMPANION_OF: Record<string, CompanionName | null> = {
  launcher: "launcher", betagate: "betaGate", feedrelay: "feedRelay", custody: "positionCustody", risk: "riskController",
  tranche: "earnTranche", btranche: "bufferTranche", ltv: "longTailVault", stake: null,
};
export const FIXTURE_OF: Record<FixtureName, string> = { launcher: "launcher", betagate: "betagate", feedrelay: "feedrelay", custody: "custody", risk: "risk", earn: "tranche", btranche: "btranche", ltv: "ltv", stake: "stake" };

export const ixFromJson = (j: IxJson) => new TransactionInstruction({
  programId: new PublicKey(j.programId), data: Buffer.from(j.data, "hex"),
  keys: j.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
});
/** inverse of the capture preload's serializer */
export function revive(v: any): any {
  if (v === null || v === undefined || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(revive);
  if ("__pk" in v) return new PublicKey(v.__pk);
  if ("__big" in v) return BigInt(v.__big);
  if ("__buf" in v) return Buffer.from(v.__buf, "hex");
  if ("__ix" in v) return ixFromJson(v.__ix);
  if ("__opaque" in v || "__fn" in v) throw new Error(`fixture argument is not reproducible: ${JSON.stringify(v)}`);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]));
}
export const ixShape = (i: TransactionInstruction | IxJson): IxJson => "data" in i && typeof i.data === "string" ? (i as IxJson) : ({
  programId: (i as TransactionInstruction).programId.toBase58(),
  keys: (i as TransactionInstruction).keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })),
  data: Buffer.from((i as TransactionInstruction).data).toString("hex"),
});

/** every companion program id a fixture knows (a fixture can carry other companions' instructions, e.g. the buffer-tranche e2e launches a market through the launcher) */
export const programsOf = (fx: CompanionFixture): CompanionPrograms => {
  const out: CompanionPrograms = {};
  for (const [mod, id] of Object.entries(fx.programs)) { const c = COMPANION_OF[mod]; if (c && !out[c]) out[c] = new PublicKey(id); }
  return out;
};

export class CompanionFixtureConnection {
  constructor(readonly fx: CompanionFixture) {}
  private info(a?: { owner: string; data: string }) { return a ? { data: Buffer.from(a.data, "base64"), lamports: 1_000_000, owner: new PublicKey(a.owner), executable: false, rentEpoch: 0 } : null; }
  async getAccountInfo(k: PublicKey) { return this.info(this.fx.accounts[k.toBase58()]); }
  async getMultipleAccountsInfo(ks: PublicKey[]) { return ks.map((k) => this.info(this.fx.accounts[k.toBase58()])); }
  async getProgramAccounts(program: PublicKey, cfg?: { filters?: any[] }) {
    return Object.entries(this.fx.accounts).filter(([, a]) => a.owner === program.toBase58()).flatMap(([addr, a]) => {
      const data = Buffer.from(a.data, "base64");
      for (const f of cfg?.filters ?? []) {
        if (f.dataSize !== undefined && data.length !== f.dataSize) return [];
        if (f.memcmp) { const want = Buffer.from(bs58.decode(f.memcmp.bytes)); if (!data.subarray(f.memcmp.offset, f.memcmp.offset + want.length).equals(want)) return []; }
      }
      return [{ pubkey: new PublicKey(addr), account: this.info(a)! }];
    });
  }
  asConnection(): Connection { return this as unknown as Connection; }
}

/**
 * A fixture is STALE when the client files it was captured against are not the vendored ones (sha256 of the committed source
 * recorded in the fixture vs vendor/companions/UPSTREAM.json `sources`). Stale fixtures are not regenerated by the SDK lane:
 * the journey lane recaptures them against the real ELFs. Byte-level replays are skipped for them and test/unit/companions-stale-fixtures.test.ts
 * pins the exact list, so a recapture must shrink it.
 */
const SOURCES: Record<string, string> = (() => {
  const m = JSON.parse(readFileSync(new URL("../../vendor/companions/UPSTREAM.json", import.meta.url), "utf8"));
  return Object.fromEntries((m.sources as string[]).map((l) => { const [h, ...p] = l.split("  "); return [p.join("  "), h]; }));
})();
export const fixtureIsStale = (n: FixtureName): boolean =>
  Object.entries(loadCompanionFixture(n).source.clients).some(([path, sha]) => SOURCES[path] !== sha);
