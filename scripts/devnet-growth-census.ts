// Read-only devnet census of AssetGrowthV19 records (job SDK-REPORT-GROWTHRECORDDEVNETCENSUS).
// Usage: PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx scripts/devnet-growth-census.ts [wrapperId ...] > out.json
// Default wrappers: the SDK's PROGRAM_IDS_DEVNET_V22.percolator and the live v2.1-RC wrapper 5NGgnU2j...
import { Connection, PublicKey } from "@solana/web3.js";
import { writeFileSync } from "node:fs";
import { PROGRAM_IDS_DEVNET_V22 } from "../src/config/program-id-strings.js";
import { resolveMarketGeometry } from "../src/abi/layout.js";
import {
  ASSET_GROWTH_LEN, ASSET_GROWTH_DEPTH_FIELD_OFF, assetGrowthAccountOffsetV19, decodeAssetGrowthV19, decodeAssetGrowthRecordV19,
  depthSourceByteOk, tierConfigOk, attestedMaxTierOk, growthFlagsOk,
} from "../src/abi/growth-v19.js";

const rpc = process.env.PERCOLATOR_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(rpc, { commitment: "confirmed", disableRetryOnRateLimit: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

async function retry<T>(f: () => Promise<T>, what: string): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) {
      if (i >= 6) throw e;
      process.stderr.write(`${what}: ${(e as Error).message.slice(0, 120)}; back-off 15s\n`);
      await sleep(15_000);
    }
  }
}

const wrappers = process.argv.slice(2).length ? process.argv.slice(2) : [PROGRAM_IDS_DEVNET_V22.percolator, "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"];
const out: any = { rpc: rpc.replace(/\?.*$/, ""), wrappers: {}, anomalies: [] as any[] };

for (const w of wrappers) {
  const now = BigInt(await retry(() => conn.getSlot("confirmed"), "getSlot"));
  // kind byte at header offset 10 == 1 (market)
  const accts = await retry(() => conn.getProgramAccounts(new PublicKey(w), { filters: [{ memcmp: { offset: 10, bytes: "2" } }] }), `gpa ${w}`);
  const st: any = { slotAtScan: now.toString(), accounts: accts.length, markets: 0, geometryErrors: [] as any[], slots: 0, configuredSlots: 0,
    growthOn: 0, growthOff: 0, growthOffNonZeroRecord: 0, bound: 0, boundGrowthOn: 0, decodeThrows: 0, versions: {} as Record<string, number>,
    layouts: {} as Record<string, number>, depthSources: {} as Record<string, number> };
  out.wrappers[w] = st;
  for (const { pubkey, account } of accts) {
    const data = new Uint8Array(account.data);
    let g;
    try { g = resolveMarketGeometry(data, { parser: "census", strictLength: false }); } catch (e) {
      st.geometryErrors.push({ market: pubkey.toBase58(), len: data.length, err: (e as Error).message.slice(0, 160) });
      continue;
    }
    st.markets++;
    st.layouts[`${g.layout.version}/${g.layout.marketGroupLen}/${g.layout.assetSlotStride}`] = (st.layouts[`${g.layout.version}/${g.layout.marketGroupLen}/${g.layout.assetSlotStride}`] ?? 0) + 1;
    const groupNow = data.length >= g.groupOff + g.layout.group.currentSlot + 8
      ? new DataView(data.buffer, data.byteOffset).getBigUint64(g.groupOff + g.layout.group.currentSlot, true) : 0n;
    for (let i = 0; i < g.slotCount; i++) {
      st.slots++;
      const slotOff = g.slotOff(i);
      const wrapperSlot = data.subarray(slotOff, slotOff + g.layout.wrapperSlotLen);
      const engineSlot = data.subarray(g.engineOff(i), g.engineOff(i) + g.layout.engineSlotLen);
      const configured = wrapperSlot.subarray(0, 512).some((b) => b !== 0) || engineSlot.some((b) => b !== 0);
      if (!configured) continue;
      st.configuredSlots++;
      const off = assetGrowthAccountOffsetV19(i, g.layout);
      const raw = data.subarray(off, off + ASSET_GROWTH_LEN);
      const vlFlags = wrapperSlot[g.layout.wrapperSlot.vaultLp + 90] as number;
      const bound = (vlFlags & 1) !== 0;
      if (bound) st.bound++;
      const base = { wrapper: w, market: pubkey.toBase58(), asset: i, accountOff: off, raw: hex(raw) };
      let rec;
      try { rec = decodeAssetGrowthV19(data, i); } catch (e) {
        st.decodeThrows++; out.anomalies.push({ kind: "decode-throws", ...base, err: (e as Error).message }); continue;
      }
      // Cross-check the account-level path against the slot-relative path.
      const rec2 = decodeAssetGrowthRecordV19(wrapperSlot.subarray(672, 672 + ASSET_GROWTH_LEN));
      if (JSON.stringify(rec, (_k, v) => typeof v === "bigint" ? v.toString() : v) !== JSON.stringify(rec2, (_k, v) => typeof v === "bigint" ? v.toString() : v))
        out.anomalies.push({ kind: "account-vs-slot-mismatch", ...base });
      if (rec === null) {
        st.growthOff++;
        if (raw.some((b) => b !== 0)) { st.growthOffNonZeroRecord++; out.anomalies.push({ kind: "null-with-nonzero-record", bound, ...base }); }
        continue;
      }
      st.growthOn++;
      if (bound) st.boundGrowthOn++;
      st.versions[rec.version] = (st.versions[rec.version] ?? 0) + 1;
      const dsb = raw[ASSET_GROWTH_DEPTH_FIELD_OFF.depthSource] as number;
      st.depthSources[`0x${dsb.toString(16)}`] = (st.depthSources[`0x${dsb.toString(16)}`] ?? 0) + 1;
      const add = (kind: string, extra: object = {}) => out.anomalies.push({ kind, bound, ...base, ...extra });
      if (rec.version !== 1) add("version-not-1", { version: rec.version });
      if (!growthFlagsOk(rec.flags)) add("flags-not-ok", { flags: rec.flags });
      if (!depthSourceByteOk(dsb)) add("depthSourceByteOk-false", { depthSourceByte: dsb });
      if (!tierConfigOk(rec.tierThresholdUsd, rec.tierLeverageX100, rec.lLaunchX100, rec.lTierX100))
        add(bound ? "tierConfigOk-false-bound" : "tierConfigOk-false-unbound", { t: rec.tierThresholdUsd, l: rec.tierLeverageX100, lLaunch: rec.lLaunchX100, lTier: rec.lTierX100 });
      if (!attestedMaxTierOk(rec.attestedMaxTier)) add("attestedMaxTierOk-false", { attestedMaxTier: rec.attestedMaxTier });
      const t = rec.tierThresholdUsd;
      if (t.every((x) => x !== 0) && !(t[0] < t[1] && t[1] < t[2])) add("thresholds-not-ascending", { t });
      const lv = rec.tierLeverageX100;
      if (lv.every((x) => x !== 0) && !(lv[0] <= lv[1] && lv[1] <= lv[2])) add("leverage-not-ascending", { l: lv });
      for (const [name, s] of [["depthSlot", rec.depthSlot], ["depthLastGoodSlot", rec.depthLastGoodSlot], ["ceilSlot", rec.ceilSlot], ["depthRiseSlot", BigInt(rec.depthRiseSlot64) * 64n]] as const) {
        if (s > now) add("slot-in-future", { field: name, value: s.toString(), now: now.toString(), groupNow: groupNow.toString() });
      }
      // An absent push (35 B PushAuthMark) stores depth 0 / source NONE but stamps depth_slot = now (prog depth_push_update), so only a
      // NON-ZERO depth with source NONE breaks the writer's invariant.
      if (rec.depthSource === 0 && rec.depthE6 !== 0n) add("depth-without-source", { depthE6: rec.depthE6.toString(), depthSlot: rec.depthSlot.toString() });
      if (rec.depthSource === 0 && rec.depthSlot !== 0n) st.absentPushStamped = (st.absentPushStamped ?? 0) + 1;
      if (rec.collateralDecimalsP1 > 19) add("collateral-decimals-out-of-range", { p1: rec.collateralDecimalsP1 });
      if (rec.lLaunchX100 > rec.lTierX100 || rec.ceilX100 > rec.lTierX100) add("leverage-above-tier", { lLaunch: rec.lLaunchX100, ceil: rec.ceilX100, lTier: rec.lTierX100 });
      if (rec.lambdaBps === 0 || rec.lambdaBps > 100_000) add("lambda-out-of-range", { lambdaBps: rec.lambdaBps });
      (st.sample ??= []).length < 3 && st.sample.push({ market: pubkey.toBase58(), asset: i, raw: hex(raw), dec: JSON.parse(JSON.stringify(rec, (_k, v) => typeof v === "bigint" ? v.toString() : v)) });
    }
  }
}
const byKind: Record<string, number> = {};
for (const a of out.anomalies) byKind[a.kind] = (byKind[a.kind] ?? 0) + 1;
out.anomaliesByKind = byKind;
const file = process.env.CENSUS_OUT ?? "/tmp/growth-census.json";
writeFileSync(file, JSON.stringify(out, null, 1));
for (const [w, st] of Object.entries<any>(out.wrappers)) {
  const { sample, geometryErrors, ...s } = st;
  console.log(w, JSON.stringify(s), "geometryErrors", geometryErrors.length);
}
console.log("anomaliesByKind", JSON.stringify(byKind), "->", file);
