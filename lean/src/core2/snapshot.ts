/**
 * Reading accounts, the one way. What is compared with each other (a portfolio and its markets, an account and the clock) comes out of ONE
 * getMultipleAccountsInfo call, which is one state of the chain. Every account is checked (program that owns it, size and marker, dex,
 * market number) before its bytes mean anything. Answers that contradict each other are read again, and refused if they stay so.
 */
import { PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, type Connection, type GetProgramAccountsFilter } from "@solana/web3.js";
import { parseMarket, parsePortfolio, type Market, type Portfolio } from "./accounts.js";
import { i64, u64 } from "./bytes.js";
import { SIDE, STATUS } from "./constants.js";
import { ANSWER_MS, inTime } from "./wait.js";

export type Reader = Pick<Connection, "getMultipleAccountsInfo">;
export interface ReadAccount { address: PublicKey; owner: PublicKey; lamports: number; data: Buffer }
/** One state of the chain: some accounts, and the clock at that moment. */
export interface OneRead { slot: bigint; unixTime: bigint; /** null = there is no such account; throws for a key that was not asked for */ account(k: PublicKey): ReadAccount | null }
/** RPC nodes take 100 accounts a call; one is the clock */
export const MAX_ONE_READ = 99;
const TRIES = 4, PAUSE_MS = 250, LAG_TRIES = 40;
const pause = () => new Promise((done) => setTimeout(done, PAUSE_MS));

const floors = new WeakMap<object, bigint>();
/**
 * From now on no read over `conn` may be older than `slot`. Behind one RPC address there are often several nodes, and one can lag: a read right after an
 * own transaction would show the state before it. `sendIxs` calls this with the slot of what it sent; call it after a transaction that was sent another way.
 */
export function noOlderThan(conn: object, slot: bigint): void { if (slot > (floors.get(conn) ?? 0n)) floors.set(conn, slot); }

/** Accounts and the clock, all of one moment. A node that is behind an own transaction (`noOlderThan`) is asked again, for up to ten seconds. */
export async function readTogether(conn: Reader, keys: readonly PublicKey[]): Promise<OneRead> {
  for (let i = 1; ; i++) {
    const r = await readOnce(conn, keys), floor = floors.get(conn) ?? 0n;
    if (r.slot >= floor) return r;
    if (i === LAG_TRIES) throw new Error(`the node is behind: it answers for slot ${r.slot}, the last transaction is in slot ${floor}. Read again later`);
    await pause();
  }
}
/** A list of a program's accounts, under the same rule: a node that is behind says so (-32016) and is asked again. */
export async function listAccounts(conn: Pick<Connection, "getProgramAccounts">, program: PublicKey, filters: GetProgramAccountsFilter[]): ReturnType<Connection["getProgramAccounts"]> {
  for (let i = 1; ; i++) {
    const floor = floors.get(conn);
    try { return await inTime(conn.getProgramAccounts(program, { commitment: "confirmed", filters, ...(floor ? { minContextSlot: Number(floor) } : {}) }), 3 * ANSWER_MS); } catch (e) {
      const behind = (e as { code?: unknown })?.code === -32016 || /minimum context slot/i.test(String((e as Error)?.message));
      if (!floor || !behind || i === LAG_TRIES) throw e;
    }
    await pause();
  }
}
async function readOnce(conn: Reader, keys: readonly PublicKey[]): Promise<OneRead> {
  const list = [...new Map(keys.map((k) => [k.toBase58(), k])).values()];
  if (list.length > MAX_ONE_READ) throw new RangeError(`${list.length} accounts: one read takes at most ${MAX_ONE_READ}`);
  const infos = await inTime(conn.getMultipleAccountsInfo([...list, SYSVAR_CLOCK_PUBKEY], "confirmed"));
  if (!Array.isArray(infos) || infos.length !== list.length + 1) throw new Error(`the node answered ${infos?.length ?? 0} of ${list.length + 1} accounts: read again`);
  const clock = infos[list.length];
  if (!clock || clock.data.length < 40) throw new Error("the node did not give the clock: read again");
  const got = new Map(list.map((address, i): [string, ReadAccount | null] => {
    const a = infos[i];
    if (a && !(a.lamports >= 0)) throw new Error(`the node says that ${address.toBase58()} holds ${a.lamports} lamports: ask another node`);
    return [address.toBase58(), a ? { address, owner: a.owner, lamports: a.lamports, data: Buffer.from(a.data) } : null];
  }));
  return {
    slot: u64(clock.data, 0), unixTime: i64(clock.data, 32),
    account(k) {
      const a = got.get(k.toBase58());
      if (a === undefined) throw new Error(`account ${k.toBase58()} was not read`);
      return a;
    },
  };
}

/** the data of an account that exists and belongs to `program`; `whose` names the program in the error */
export function ownedData(a: Pick<ReadAccount, "owner" | "data"> | null, address: PublicKey, program: PublicKey, what: string, whose = "Core"): Buffer {
  if (!a) throw new Error(`${what} ${address.toBase58()}: account not found`);
  if (!a.owner.equals(program)) throw new Error(`${what} ${address.toBase58()} is not an account of this deployment's ${whose}`);
  return a.data;
}
function sameDex(got: PublicKey, dex: PublicKey, what: string, address: PublicKey) {
  if (!got.equals(dex)) throw new Error(`${what} ${address.toBase58()} belongs to another dex (${got.toBase58()})`);
}
export interface CoreKeys { core: PublicKey; dex: PublicKey }
export function checkedPortfolio(a: ReadAccount | null, address: PublicKey, k: CoreKeys, what = "portfolio"): Portfolio {
  const p = parsePortfolio(ownedData(a, address, k.core, what));
  sameDex(p.dex, k.dex, what, address);
  return p;
}
/** a market to read. `marketId`: the number that it must have (a closed market can be made again at its address, with other terms) */
export interface WantedMarket { market: PublicKey; marketId?: bigint; name?: string }
export function checkedMarket(a: ReadAccount | null, w: WantedMarket, k: CoreKeys): Market {
  const what = w.name ? `market ${w.name}` : "market", m = parseMarket(ownedData(a, w.market, k.core, what));
  sameDex(m.dex, k.dex, what, w.market);
  if (w.marketId !== undefined && m.marketId !== w.marketId)
    throw new Error(`${what} at ${w.market.toBase58()} has number ${m.marketId}, not ${w.marketId}: it was closed and made again`);
  return m;
}

/** No program's account is there, at most somebody's lamports: anybody can send some to the address of an account that was closed */
export const isEmpty = (a: ReadAccount | null): boolean => !a || a.owner.equals(SystemProgram.programId);
/** The market, or why it is gone. For lists: at the address of a closed market anything can lie, and that must not stop the others. */
export function marketOrWhy(a: ReadAccount | null, w: WantedMarket, k: CoreKeys): Market | string {
  if (isEmpty(a)) return "the market is closed";
  try { return checkedMarket(a, w, k); } catch (e) { return (e as Error).message; } // another program's, another kind, another dex, another number
}

/** Why a portfolio and its markets cannot be of one moment, or null. A node that lags, or answers put together from several reads, give this. */
export function contradiction(p: Pick<Portfolio, "legs">, markets: ReadonlyMap<string, Market>): string | null {
  for (const l of p.legs) {
    const k = l.market.toBase58(), m = markets.get(k);
    if (!m) return `market ${k}: account not found, but the portfolio has a place in it`;
    if (m.marketId !== l.marketId) return `market ${k} has number ${m.marketId}, the portfolio's place says ${l.marketId}`;
    if (l.side === SIDE.FLAT) continue;
    if (m.status > STATUS.WINDDOWN) return `market ${k} is ${m.statusName}, but the portfolio has a position in it`;
    if ((l.side === SIDE.LONG ? m.rawBasisLong : m.rawBasisShort) < l.rawBasis) return `market ${k} does not hold the portfolio's position yet`;
  }
  return null;
}

export interface Snapshot extends OneRead {
  /** by address (base58): every market that is named or that one of the portfolios has a place in */
  markets: Map<string, Market>;
  portfolio(k: PublicKey): Portfolio;
  market(k: PublicKey): Market;
}
/** Portfolios, all of their markets, further markets and further accounts (`also`, unchecked), out of one read. */
export async function readSnapshot(conn: Reader, k: CoreKeys, a: { portfolios?: readonly PublicKey[]; markets?: readonly WantedMarket[]; also?: readonly PublicKey[] }): Promise<Snapshot> {
  const portfolios = a.portfolios ?? [], named = a.markets ?? [];
  const wanted = new Map(named.map((m) => [m.market.toBase58(), m.market]));
  let why = "";
  for (let i = 0; i < TRIES; i++) {
    const r = await readTogether(conn, [...portfolios, ...wanted.values(), ...(a.also ?? [])]);
    const pfls = new Map(portfolios.map((x) => [x.toBase58(), checkedPortfolio(r.account(x), x, k)]));
    const more = [...pfls.values()].flatMap((p) => p.legs).filter((l) => !wanted.has(l.market.toBase58()));
    // the first answer tells which markets there are; they are then read together with the portfolios, not after them
    if (more.length) { for (const l of more) wanted.set(l.market.toBase58(), l.market); why = "the portfolio's markets change"; continue; }
    const markets = new Map<string, Market>();
    for (const w of named) markets.set(w.market.toBase58(), checkedMarket(r.account(w.market), w, k));
    for (const [id, market] of wanted) if (!markets.has(id) && r.account(market)) markets.set(id, checkedMarket(r.account(market), { market }, k));
    why = [...pfls.values()].map((p) => contradiction(p, markets)).find((x) => x !== null) ?? "";
    if (!why) return {
      ...r, markets,
      portfolio(x) { const p = pfls.get(x.toBase58()); if (!p) throw new Error(`portfolio ${x.toBase58()} was not read`); return p; },
      market(x) { const m = markets.get(x.toBase58()); if (!m) throw new Error(`market ${x.toBase58()} was not read`); return m; },
    };
    if (i + 1 < TRIES) await pause();
  }
  throw new Error(`the node's answers do not fit together (${why}): read again`);
}
