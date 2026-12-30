/** What the README names in `code`, held against the types of src/: every name, every call with the names of its arguments, and what the bare words stand for. */
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../../", import.meta.url)), FILE = `${root}test/unit/readme.generated.ts`;
/** the things that the README talks about. A name with two uses (`wallet`: the key that signs, and its address) has both types */
const WORLD = `
import type { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import * as sdk from "../../src/index.js";
import { CompanionClient, LeanClient, companions, companionsFromManifest, customErrorCode, deploymentFromManifest, describeCompanionError, explainLeanError, leanErrorName, marketsOf, noOlderThan, openMarketsOf, passedMarkets, readSlotMs, sendIxs, signersOf, slotsToText } from "../../src/index.js";
const { feedRelay, poolOrders, riskExit, riskExitFallback, orderErrorText } = companions, { ORDER_GAP, OrderServers } = poolOrders;
type Is<T> = T; type Got<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;
declare const connection: Connection, manifest: { orderServers: string[]; markets: Record<string, { market: string; marketId: string }> }, symbol: string, wallet: Keypair & PublicKey, key: Keypair & PublicKey, portfolioKey: Keypair;
declare const client: LeanClient, addons: CompanionClient & { programs: Required<CompanionClient["programs"]> }, servers: companions.poolOrders.OrderServers, address: PublicKey, portfolio: PublicKey, depositor: PublicKey, sourceToken: PublicKey, dest: PublicKey, tokenProgram: PublicKey, signer: PublicKey, cfg: PublicKey, source: PublicKey, relayPda: PublicKey, percolator: PublicKey, relayCfg: PublicKey, price: PublicKey, holderPortfolio: PublicKey, holderOwner: PublicKey;
declare const pool: companions.riskExit.PoolKeys & Required<Pick<companions.riskExit.PoolKeys, "feedProof">> & NonNullable<Got<CompanionClient["getRiskPool"]>>, market: sdk.Market & PublicKey, seat: companions.poolOrders.FoundSeat & PublicKey, riskCfg: companions.poolOrders.FoundSeat["riskCfg"];
declare const amount: bigint, qty: bigint, worst: bigint, keyEnd: bigint, costBps: bigint, markPrice: bigint, slot: bigint, slots: bigint, place: number, number: number, code: number | string, buys: boolean, holds: boolean, e: unknown;
declare const ixs: TransactionInstruction[];
declare const position: Got<LeanClient["getPositions"]>[number], health: Got<LeanClient["getHealth"]>, desk: Got<companions.poolOrders.OrderServers["look"]>, own: NonNullable<Got<typeof poolOrders.readSeat>>, exit: Got<typeof riskExit.buildExit>, left: Got<typeof poolOrders.leaveWithoutServers>, log: (line: string) => void, ms: number, gapBps: bigint, endMarket: boolean, row: Got<CompanionClient["findMarketRecord"]>[number];
type SendArgs = Parameters<companions.poolOrders.OrderServers["send"]>[1]; type Answer = companions.poolOrders.OrderResult;
`;
/** what a word or a piece stands for that is not an expression of its own. A name that is not here and does not compile is wrong */
const MEANS: Readonly<Record<string, string>> = {
  "coreRules: \"rewrite-v1\"": `({ coreRules: "rewrite-v1" }) satisfies Pick<sdk.LeanDeployment, "coreRules">`, buffer: `"buffer" satisfies Parameters<LeanClient["previewPoolDeposit"]>[0]["kind"]`,
  orderServers: "addons.deployment.orderServers", markets: "deploymentFromManifest(manifest).markets", "{ \"COIN\": { \"market\": \"<address>\", \"marketId\": \"7\" } }": `({ COIN: { market: "", marketId: "7" } }) satisfies typeof manifest.markets`,
  statusName: "market.statusName", prices: "desk.prices", minUsd: "desk.minUsd", send: "servers.send", "buys: false": "({ buys: false }) satisfies Partial<SendArgs>", "buys: true": "({ buys: true }) satisfies Partial<SendArgs>",
  "reduceOnly: true": "({ reduceOnly: true }) satisfies Partial<SendArgs>", "qty: poolOrders.ALL": "({ qty: poolOrders.ALL }) satisfies Partial<SendArgs>", "costBps = pool.riskCfg.spreadBps + pool.riskCfg.utilMaxBps": "(pool.riskCfg.spreadBps + pool.riskCfg.utilMaxBps) satisfies bigint",
  "filled: true": "({ filled: true }) satisfies Partial<Answer>", "{ filled: false, code }": "({ filled: false, code }) satisfies Answer", "{ publicKey, sign(bytes) }": "((x: companions.poolOrders.TradingKey) => { const { publicKey, sign } = x; void sign(new Uint8Array()); return publicKey; })",
  feedProof: "pool.feedProof", getRiskPool: "addons.getRiskPool", findSeats: "poolOrders.findSeats", newSeatIxs: "poolOrders.newSeatIxs", imBps: "market.imBps", mmBps: "market.mmBps", maxStaleness: "market.maxStaleness", look: "poolOrders.look", closeLine: "poolOrders.closeLine", closeWinner: "poolOrders.closeWinner",
  closeUnder: "poolOrders.closeUnder", seatWithdraw: "poolOrders.seatWithdraw", equity: "health.equity", maintenanceMargin: "health.maintenanceMargin", free: "health.free", state: "health.state", getPositions: "client.getPositions",
  closeSize: "position.closeSize", steps: "exit.steps", priceGate: "riskExit.priceGate", buildTrade: "riskExit.buildTrade", windDown: `"windDown" satisfies (typeof exit.steps)[number]["op"]`, name: "describeCompanionError(number)!.name", kind: "row.kind", "\"user\"": `"user" satisfies typeof row.kind`,
  "holderPortfolio: pool.lpPortfolio": "({ holderPortfolio: pool.lpPortfolio }) satisfies Partial<Parameters<typeof riskExit.buildExit>[1]>", "holderOwner: pool.creator": "({ holderOwner: pool.creator }) satisfies Partial<Parameters<typeof riskExit.buildExit>[1]>",
  null: "null satisfies typeof row.kind extends infer K ? Extract<K, null> : never", out: "left.out", "endMarket: true": "({ endMarket: true }) satisfies Partial<Parameters<typeof poolOrders.leaveWithoutServers>[1]>", "endMarket: false": "({ endMarket: false }) satisfies Partial<Parameters<typeof poolOrders.leaveWithoutServers>[1]>", open: "left.open", asked: "left.asked", code: "(left.code ?? code)", Keypair: "({} as Keypair) satisfies Parameters<typeof poolOrders.leaveWithoutServers>[1][\"wallet\"]", why: "(left.why ?? row.why)",
};
const KINDS: Readonly<Record<string, string>> = { left: "companions.poolOrders.LeaveResult", client: "LeanClient", addons: "CompanionClient", servers: "companions.poolOrders.OrderServers", pool: "companions.riskExit.PoolKeys | null" };
/** files, folders and scripts of the package */
const PLACES = ["src/core2/", "snapshot.ts", "src/client.ts", "pool.ts", "deployment.ts", "tx.ts", "src/companions/", "PINS.json", "pnpm vendor:check", "public/"];
const host = { text: "", version: 0 }, options: ts.CompilerOptions = { ...ts.parseJsonConfigFileContent(ts.readConfigFile(`${root}tsconfig.json`, ts.sys.readFile).config, ts.sys, root).options, noEmit: true };
const service = ts.createLanguageService({
  getCompilationSettings: () => options, getScriptFileNames: () => [FILE], getCurrentDirectory: () => root, getDefaultLibFileName: ts.getDefaultLibFilePath,
  getScriptVersion: (f) => (f === FILE ? `${host.version}` : "0"), getScriptSnapshot: (f) => { const t = f === FILE ? host.text : ts.sys.readFile(f); return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t); },
  fileExists: (f) => f === FILE || ts.sys.fileExists(f), readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory, directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
});
export const spansOf = (text: string) => [...new Set([...text.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`]+)`/g)].map((m) => m[1]))];
/** the pieces of README `code` that are not so in src/, each with the compiler's words */
export function wrongNames(text: string): string[] {
  const spans = spansOf(text).filter((s) => !PLACES.includes(s)), lines = WORLD.split("\n"), at = new Map<number, string>();
  lines.push("async function all() {");
  for (const s of spans) {
    at.set(lines.length, s); const made = /^(client|addons|servers|pool|left) = (.*)$/.exec(s);
    lines.push(`{ const x = (${Object.hasOwn(MEANS, s) ? MEANS[s] : made ? `${made[2]}) satisfies (${KINDS[made[1]]}` : s}); void x; }`);
  }
  lines.push("}", "void all;"); host.text = lines.join("\n"); host.version++;
  const own = service.getProgram()!, file = own.getSourceFile(FILE)!, types = own.getTypeChecker(), swapped: string[] = [];
  // two addresses in the wrong order have the right types: an argument that is called like a parameter has to stand in its place
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) { const names = types.getResolvedSignature(n)?.parameters.map((p) => p.name) ?? []; n.arguments.forEach((a, i) => { const is = ts.isIdentifier(a) ? names.indexOf(a.text) : -1; if (is >= 0 && is !== i) swapped.push(`${n.getText(file)}: ${(a as ts.Identifier).text} is argument ${is + 1}`); }); }
    ts.forEachChild(n, walk);
  };
  walk(file);
  const loose = spans.filter((s) => s.startsWith("{") && !Object.hasOwn(MEANS, s)).map((s) => `${s}: not in MEANS`); // an object by itself has whatever names it says
  return [...loose, ...swapped, ...[...service.getSyntacticDiagnostics(FILE), ...service.getSemanticDiagnostics(FILE)].map((d) => {
    const line = ts.getLineAndCharacterOfPosition(d.file!, d.start!).line; return `${at.get(line) ?? `line ${line}: ${lines[line]}`}: ${ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 200)}`;
  })];
}
