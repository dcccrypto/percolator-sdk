import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { COMPANION_ERROR_BANDS, CompanionClient, companions, companionsFromManifest, customErrorCode, describeCompanionError, explainLeanError } from "../../src/index.js";
import * as launcher from "../../src/companions/public/launcher.js";
import * as feedRelay from "../../src/companions/public/feedrelay.js";
import * as pushFeed from "../../src/companions/public/pushfeed.js";
import * as risk from "../../src/companions/public/risk.js";
import * as riskExit from "../../src/companions/public/risk-exit.js";
import * as fallback from "../../src/companions/public/risk-exit-fallback.js";
import * as orders from "../../src/companions/public/orders.js";
import { retireSource, derivePushFeed } from "../../src/companions/feedrelay.js";
import { activate } from "../../src/companions/launcher.js";
import { post } from "../../src/companions/pushfeed.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, () => n));
const names = (s: string) => s.split(" ").sort();

describe("what the package offers of the add-ons", () => {
  // a new name is a decision: it is added here on purpose
  const offered: [string, object, string][] = [
    ["launcher", launcher, "CANON CANON_MARK FEED_REGISTRY_SIZE FEE_SPLIT LAUNCHER_CFG_SIZE MARKET_RECORD_SIZE MIN_POOL_SHARES ORACLE_CLASS OTHER_FEE_ACCOUNTS canTakeFees creatorFeeAccount PYTH_PUSH_PROGRAM activate deriveBufferPool deriveSplitPda distribute feeParts isOurBufferPool launchMarket markHeadroomOk parseLauncherCfg parseMarketRecord pythPriceE6 registryIndex"],
    ["feedrelay", feedRelay, "DEFAULT_MIN_FUND_DT FUND_CARRY_DEN RELAY_CFG_SIZE RELAY_VERSION RERR ROOT_SIZE SOURCE_PUSH SOURCE_PYTH_V2 USER_MARKET crank crankLanded deriveRelayPda deriveRelayRoot fundingGapSlots fundingRegime holdSlots initRelay maxMinFundDt paceRoom parseRelayCfg parseRelayRoot userMaxOi userTermsOk"],
    ["pushfeed", pushFeed, "FEED_SIZE KEYS_MAX LIMIT ROOT_SIZE SET_SIZE deriveRoot initFeed limitPrice parseFeed parseRoot parseSet"],
    ["risk", risk, "MAX_OTHERS NO_LIMIT PAD_MAX PAD_MIN RC_CFG_ORDERS RC_CFG_SIZE RC_CFG_VERSION REC_SIZE REFUSAL_TEXT RERR assertCfgBound baseImr crank deriveRcPda deriveRiskCfg deriveTakerRec dynImr effCeil feedCheck gapBps initRisk isUserMarket lpModel lpWithdraw lpWithdrawLocked nCap openRefusal parseRiskCfg parseTakerRec prepareCfg prepareCfgIxs tieOk tierOf utilFee wOf"],
    ["risk-exit", riskExit, "EXIT_WINDOW_TEXT MAXQ buildExit buildTrade priceGate orderIxs worthOf"],
    ["risk-exit-fallback", fallback, "exitWithSplitFallback isHandOffRefusal"],
    ["orders", orders, "ALL ASK_DELAY ASK_LIFE FRESH_SLOTS KEYS MAX_PRICE MOST_SLOTS OERR ORDER_GAP ORDER_SIZE ORDER_TAG OrderServers PUSH_AGE PUSH_DELAY PUSH_LIFE REST_BIT SEAT_SIZE askClose cancelResting closeLine closeSeat closeUnder closeWinner contractsOf deriveSeat dropClose fillEvent findSeats fresh look lossBook markWaits mayTrade needsLook newSeatIxs openSeat orderIx orderMessage parseOrder parseSeat prepareSeatIxs readSeat restFree restOpen seatFields seatRecord seatWithdraw seatWithdrawable setKey settleClose signOrderIx"],
  ];
  it.each(offered)("public/%s.ts exports exactly its list", (_, mod, list) => expect(Object.keys(mod).sort()).toEqual(names(list)));
  it("there is no other module in public/, and `companions` has nothing else", () => {
    expect(readdirSync(`${root}src/companions/public`).sort()).toEqual(offered.map(([n]) => `${n}.ts`).sort());
    expect(Object.keys(companions).sort()).toEqual(names("COMPANION_ERROR_BANDS CompanionClient companionsFromManifest describeCompanionError feedRelay launcher orderErrorText poolOrders pushFeed readMarketCreator readRiskCfg readRiskPool riskController riskExit riskExitFallback"));
  });
  it("the add-on clients are the pinned copies", () => {
    expect(execFileSync("node", ["scripts/sync-companions.mjs"], { cwd: root, encoding: "utf8" })).toContain("match PINS.json");
  });
});

describe("errors", () => {
  it("no code belongs to two add-ons, and every name lies in its add-on's band", () => {
    const owners = new Map<number, string>();
    for (const [c, b] of Object.entries(COMPANION_ERROR_BANDS)) {
      for (const [lo, hi] of b.ranges) for (let n = lo; n <= hi; n++) { expect(owners.get(n), `${n}`).toBeUndefined(); owners.set(n, c); }
      for (const [name, n] of Object.entries(b.names)) expect(owners.get(n), `${c}.${name} ${n}`).toBe(c);
    }
  });
  it.each([[982, "feedRelay", "userTerms"], [983, "feedRelay", "oiCap"], [984, "feedRelay", "noPool"], [1136, "launcher", "badRiskCfg"], [1033, "riskController", "feedProof"], [1034, "riskController", "feedGate"], [1300, "pushFeed", "badRoot"], [1318, "pushFeed", "badRecipient"]] as const)("%i is %s.%s, and no other add-on's", (code, companion, name) => {
    expect(describeCompanionError(code)).toEqual({ companion, code, name });
    expect(describeCompanionError(code, companion)).toEqual({ companion, code, name });
    for (const other of Object.keys(COMPANION_ERROR_BANDS) as (keyof typeof COMPANION_ERROR_BANDS)[]) if (other !== companion) expect(describeCompanionError(code, other)).toBeNull();
  });
  it("a program that is not known is not given another program's name, and a log line does not choose the failing program", () => {
    const failed = (p: PublicKey, hex: string) => `Program ${p} failed: custom program error: 0x${hex}`, core = key(1), other = key(2);
    const e = explainLeanError({ [String(core)]: "core" }, [failed(other, "40a")]);
    expect(e).toMatchObject({ program: String(other), kind: null, code: 1034, name: "custom 1034", help: "" });
    const logs = [`Program log: ${failed(core, "3d4")}`, failed(other, "40a")];
    expect(customErrorCode({ logs })).toBe(1034);
    expect(explainLeanError({ [String(core)]: "core" }, logs).program).toBe(String(other));
  });
});

describe("a number that does not fit is refused, not cut to another one", () => {
  const params = { sourceType: feedRelay.SOURCE_PYTH_V2, mode: 1 as const, maxSourceAge: 60n, maxConfBps: 200n };
  const relay = (p: object) => feedRelay.initRelay(key(1), { cfg: key(2), percolator: key(3), source: key(4), guardian: key(5), feedOrMarket: key(6), params: { ...params, ...p } });
  const feed = (o: object) => pushFeed.initFeed(key(1), { feed: key(2), set: key(3), admin: key(4), unitExp: 0, policyHash: Buffer.alloc(32), capUsd: 1n, ...o });
  const posted = (keyIdx: number, price: bigint) => post(key(1), { pusher: key(2), set: key(3), keyIdx, entries: [{ feed: key(4), price, conf: 0n, pubTime: 0n, policyTag: 0 }] });
  it.each([256, -1])("retireSource %i (256 retired source 0 for good)", (idx) => expect(() => retireSource(key(1), { registrar: key(2), idx })).toThrow(RangeError));
  it.each([{ sourceType: 256 }, { rootIdx: 256 }, { pdaBump: 256 }, { maxSourceAge: 1n << 64n }, { maxConfBps: -1n }])("initRelay %o", (p) => expect(() => relay(p)).toThrow(RangeError));
  it("pushfeed post and initFeed", () => {
    for (const f of [() => posted(256, 1n), () => posted(0, 1n << 64n), () => posted(0, -1n), () => feed({ capUsd: 1n << 64n }), () => feed({ unitExp: 128 })]) expect(f).toThrow(RangeError);
    expect(posted(0, 1n).data[1]).toBe(0);
  });
  it("a Pyth shard and a registry index", () => {
    expect(() => derivePushFeed(key(1), 65_536, Buffer.alloc(32))).toThrow(RangeError);
    expect(() => activate(key(1), { cfg: key(2), record: key(3), market: key(4), adapterCfg: key(5), bufPool: key(6), registry: key(7), legs: [{ feed: key(8), idx: 256 }] })).toThrow(/0\.\.255/);
  });
  it("an oracle account made for one market does not ask to write it, and signs with the bump of its own PDA", () => {
    const ix = relay({});
    expect(ix.data[3]).toBe(feedRelay.deriveRelayPda(key(1), key(2))[1]);
    expect(ix.keys.find((k) => k.pubkey.equals(key(6)))).toMatchObject({ isWritable: false });
  });
  it("a relay root with a false count is refused as such", () => {
    const b = Buffer.alloc(feedRelay.ROOT_SIZE);
    b.writeUInt32LE(0x54525246, 0); b.writeBigUInt64LE(55n, 8);
    expect(feedRelay.parseRelayRoot(b).entries).toHaveLength(55);
    b.writeBigUInt64LE(56n, 8);
    expect(() => feedRelay.parseRelayRoot(b)).toThrow(/out of range/);
  });
});

describe("the add-ons of a stack manifest", () => {
  const manifest = (programs: object, singletons: object = {}) => ({ schema: "percolator-lean-stack/1", programs, singletons });
  const all = { launcher: { id: String(key(1)) }, feed_relay: { id: String(key(2)) }, push_feed: { id: String(key(3)) }, risk_controller: { id: String(key(4)) } };
  it("names the programs that it has and the launcher cfg", () => {
    expect(companionsFromManifest(manifest(all, { launcherCfg: String(key(5)) }))).toEqual({ programs: { launcher: key(1), feedRelay: key(2), pushFeed: key(3), riskController: key(4) }, launcherCfgs: [key(5)], orderServers: [] });
    expect(companionsFromManifest(manifest({ risk_controller: all.risk_controller }))).toEqual({ programs: { riskController: key(4) }, launcherCfgs: [], orderServers: [] });
  });
  it("a second launcher cfg by its exact name, and no other: an older cfg that the manifest keeps is not ours", () => {
    const of = (more: object) => companionsFromManifest(manifest(all, { launcherCfg: String(key(5)), ...more })).launcherCfgs;
    expect(of({ launcherCfgBuffer: String(key(6)), launcherCfgFirst: String(key(7)), launcherCfgDelay300: String(key(8)) })).toEqual([key(5), key(6)]);
    expect(of({ launcherCfgFirst: String(key(7)) })).toEqual([key(5)]);
    expect(of({ launcherCfgBuffer: null })).toEqual([key(5)]);
    for (const bad of ["", "x", 5, String(key(5))]) expect(() => of({ launcherCfgBuffer: bad }), String(bad)).toThrow(/launcherCfgBuffer/);
  });
  it("refuses what would give a deployment that recognises nothing", () => {
    for (const cfg of [undefined, "", "x"]) expect(() => companionsFromManifest(manifest(all, { launcherCfg: cfg })), `cfg ${cfg}`).toThrow(/launcherCfg/);
    expect(() => companionsFromManifest(manifest({ push_feed: { id: "x" } }))).toThrow(/push_feed/);
    for (const m of [null, {}, { schema: "other/1" }]) expect(() => companionsFromManifest(m)).toThrow(/not a stack manifest/);
  });
  it("price servers: three different wss addresses, or none", () => {
    const of = (orderServers: unknown) => companionsFromManifest({ ...manifest({}), orderServers }).orderServers, good = ["wss://a.example/x", "wss://b.example/", "ws://127.0.0.1:8001/"];
    expect(of(good)).toEqual(good);
    expect([of(undefined), of(null)]).toEqual([[], []]);
    for (const bad of [[], good.slice(1), [good[0], good[0], good[1]], [...good, "wss://c.example/"], ["ws://a.example/", good[0], good[1]], ["https://a.example/", good[0], good[1]], ["x", good[0], good[1]], good.join(), {}]) expect(() => of(bad), JSON.stringify(bad)).toThrow(/three different wss/);
  });
  it("an id that is not text is not a key, though a number would make one", () => {
    expect(() => companionsFromManifest(manifest({ push_feed: { id: 5 } }))).toThrow(/push_feed/);
  });
  it("a client without all three programs of a pool says so", () => {
    for (const programs of [{ riskController: key(1), feedRelay: key(2) }, { launcher: key(1), feedRelay: key(2) }, { launcher: key(1), riskController: key(2) }]) {
      expect(() => new CompanionClient({} as never, { programs, launcherCfgs: [] }).getRiskPool(key(3), { core: key(4), dex: key(5) })).toThrow(/not part of this deployment/);
    }
  });
  it("a client without the launcher says so", async () => {
    await expect(new CompanionClient({} as never, { programs: {}, launcherCfgs: [] }).findMarketRecord(key(1))).rejects.toThrow(/not part of this deployment/);
  });
});

describe("browser safety", () => {
  it("nothing in src imports a node module", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
    for (const f of files(`${root}src`).filter((f) => f.endsWith(".ts"))) expect(readFileSync(f, "utf8"), f).not.toMatch(/(from|import\()\s*["'](node:|(fs|path|crypto|os|child_process)["'/])/);
  });
});
