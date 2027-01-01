/**
 * A local world: the real program ELFs in LiteSVM, and just enough of `Connection` for LeanClient to read from it.
 * The ELF folder is LEAN_ELF_DIR. Without it the suites are skipped.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import { address, getAddressDecoder, getTransactionDecoder, lamports } from "@solana/kit";
import { Keypair, PublicKey, SystemProgram, type Connection, type Transaction, type TransactionInstruction } from "@solana/web3.js";
import {
  TOKEN_PROGRAM_ID, createInitializeAccount3Instruction, createInitializeMint2Instruction, createMintToInstruction,
} from "@solana/spl-token";
import {
  LeanClient, buildLegacyTx, createDexIxs, createMarketIxs, createPropAmmAccount, customErrorCode, deriveDexVault, liquidatePortfolio, marketsOf, openMarketsOf, refreshPortfolio, withdrawCollateral,
  parseDex, parseMarket, parsePortfolio, parsePropAmmCtx, propAmmInit, setPortfolioMatcher, updateOracle, fundingCfg,
  type LeanDeployment, type Market, type MarketTerms, type Portfolio, type PropAmmSettings,
} from "../../src/index.js";

export const ELF_DIR = process.env.LEAN_ELF_DIR ?? "";
export const PROGRAMS = {
  percolator: "percolator", oracleAdapter: "oracle_adapter",
  insuranceModule: "insurance_module", propAmm: "propamm",
} as const;
export const elf = (name: string) => join(ELF_DIR, `${name}.so`);
export const haveElfs = ELF_DIR !== "" && Object.values(PROGRAMS).every((n) => existsSync(elf(n)));

export const U = 1_000_000n; // one coin, one dollar, one price unit of 1 USD
export const PRICE = 100n * U;

export interface Sent { ok: boolean; code: number | null; logs: string; units: bigint }
export interface Trader { kp: Keypair; token: PublicKey; portfolio: PublicKey }
export interface TestMarket { symbol: string; key: PublicKey; oracle: Keypair; id: bigint }

const addr = (k: PublicKey) => address(k.toBase58());
const base58 = (b: Uint8Array) => getAddressDecoder().decode(b);

export class World {
  readonly svm = new LiteSVM();
  readonly programs: Record<keyof typeof PROGRAMS, PublicKey>;
  readonly payer = Keypair.generate();
  readonly admin = Keypair.generate();
  readonly mint = Keypair.generate();
  /** an open one; the LaunchWorld puts a closed one in its place for users' markets */
  dex: { publicKey: PublicKey } = Keypair.generate();
  vault!: PublicKey;
  readonly markets: TestMarket[] = [];
  maker: { trader: Trader; ctx: Keypair } | null = null;
  /** instruction tags of the Core calls that worked */
  readonly coreOps = new Set<number>();

  constructor() {
    this.programs = Object.fromEntries(Object.entries(PROGRAMS).map(([k, file]) => {
      const id = Keypair.generate().publicKey;
      this.svm.addProgramFromFile(addr(id), elf(file));
      return [k, id];
    })) as Record<keyof typeof PROGRAMS, PublicKey>;
    this.fund(this.payer.publicKey);
    this.fund(this.admin.publicKey);
    this.createMint(this.mint);
    this.send(createDexIxs(this.programs.percolator, { dex: this.dex.publicKey, payer: this.payer.publicKey, mint: this.mint.publicKey }), [this.dex as Keypair]).must();
    this.vault = deriveDexVault(this.programs.percolator, this.dex.publicKey)[0];
  }

  fund(k: PublicKey, amount = 100_000_000_000n) { this.svm.airdrop(addr(k), lamports(amount)); }
  get slot(): bigint { return this.svm.getClock().slot; }
  warp(slots: bigint) { this.svm.warpToSlot(this.slot + slots); }

  send(ixs: TransactionInstruction[], signers: Keypair[] = []): Sent & { must(): Sent } {
    const tx = buildLegacyTx(ixs, { payer: this.payer.publicKey, blockhash: this.svm.latestBlockhash(), computeUnits: 1_400_000 });
    const all = [this.payer, ...signers.filter((k, i) => !k.publicKey.equals(this.payer.publicKey) && signers.findIndex((x) => x.publicKey.equals(k.publicKey)) === i)];
    tx.sign(...all);
    return this.sendSigned(tx);
  }
  sendSigned(tx: Transaction): Sent & { must(): Sent } {
    const res = this.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()));
    this.svm.expireBlockhash();
    let sent: Sent;
    if (res instanceof FailedTransactionMetadata) {
      const logs = res.meta().logs();
      sent = { ok: false, code: customErrorCode({ logs }), logs: `${res.toString()}\n${logs.join("\n")}`, units: res.meta().computeUnitsConsumed() };
    } else {
      sent = { ok: true, code: null, logs: res.logs().join("\n"), units: res.computeUnitsConsumed() };
      for (const ix of tx.instructions) if (ix.programId.equals(this.programs.percolator)) this.coreOps.add(ix.data[0]);
    }
    return Object.assign(sent, { must: () => { if (!sent.ok) throw new Error(`transaction failed: ${sent.logs}`); return sent; } });
  }

  data(k: PublicKey): Buffer {
    const a = this.svm.getAccount(addr(k));
    if (!a.exists) throw new Error(`no account ${k.toBase58()}`);
    return Buffer.from(a.data);
  }
  exists(k: PublicKey): boolean { const a = this.svm.getAccount(addr(k)); return a.exists && a.lamports > 0n; }
  lamportsOf(k: PublicKey): bigint { return this.svm.getBalance(addr(k)) ?? 0n; }
  setData(k: PublicKey, owner: PublicKey, data: Uint8Array) {
    this.svm.setAccount({ address: addr(k), programAddress: addr(owner), data, executable: false, lamports: lamports(10_000_000n), space: BigInt(data.length) });
  }
  makerCtx() { return parsePropAmmCtx(this.data(this.maker!.ctx.publicKey)); }
  dexState() { return parseDex(this.data(this.dex.publicKey)); }
  market(k: PublicKey): Market { return parseMarket(this.data(k)); }
  portfolio(k: PublicKey): Portfolio { return parsePortfolio(this.data(k)); }
  /** all markets made so far, by address */
  allMarkets(): Map<string, Market> { return new Map(this.markets.filter((m) => this.exists(m.key)).map((m) => [m.key.toBase58(), this.market(m.key)])); }

  // ------------------------------------------------------------ tokens
  private createMint(mint: Keypair) {
    this.send([
      SystemProgram.createAccount({ fromPubkey: this.payer.publicKey, newAccountPubkey: mint.publicKey, lamports: 1_461_600, space: 82, programId: TOKEN_PROGRAM_ID }),
      createInitializeMint2Instruction(mint.publicKey, 6, this.admin.publicKey, null),
    ], [mint]).must();
  }
  newMint(): PublicKey { const m = Keypair.generate(); this.createMint(m); return m.publicKey; }
  tokenAccount(owner: PublicKey, amount = 0n, mint = this.mint.publicKey): PublicKey {
    const kp = Keypair.generate();
    this.send([
      SystemProgram.createAccount({ fromPubkey: this.payer.publicKey, newAccountPubkey: kp.publicKey, lamports: 2_039_280, space: 165, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(kp.publicKey, mint, owner),
      ...(amount > 0n ? [createMintToInstruction(mint, kp.publicKey, this.admin.publicKey, amount)] : []),
    ], amount > 0n ? [kp, this.admin] : [kp]).must();
    return kp.publicKey;
  }
  tokens(account: PublicKey): bigint { return this.data(account).readBigUInt64LE(64); }

  // ------------------------------------------------------------ deployment and client
  deployment(): LeanDeployment {
    const none = { adapterCfg: null, feed: null, insPool: null, insCooldownSlots: 0n, insWithdrawDelaySlots: 0n, bufPool: null, bufCooldownSlots: 0n, bufWithdrawDelaySlots: 0n, maker: null };
    return {
      cluster: "local", programs: this.programs, dex: this.dex.publicKey, quoteMint: this.mint.publicKey, coreRules: "rewrite-v1",
      maker: this.maker ? { portfolio: this.maker.trader.portfolio, ctx: this.maker.ctx.publicKey } : null,
      markets: Object.fromEntries(this.markets.map((m) => [m.symbol, { symbol: m.symbol, market: m.key, marketId: m.id, ...none }])),
    };
  }
  get client(): LeanClient { return new LeanClient(this.connection(), this.deployment()); }
  /** the client without its own judgement of an order; and a withdrawal and a liquidation without it: to ask the program */
  get unjudged(): LeanClient { return Object.assign(this.client, { tried: () => ({ ok: true }) }); }
  withdrawAnyway(t: Pick<Trader, "kp" | "portfolio">, destToken: PublicKey, amount: bigint): TransactionInstruction[] {
    const core = this.programs.percolator, at = { dex: this.dex.publicKey, portfolio: t.portfolio }, p = this.portfolio(t.portfolio), keys = (l: { market: PublicKey }[]) => l.map((x) => x.market);
    return [...(p.legs.length ? [refreshPortfolio(core, { ...at, markets: keys(marketsOf(p)) })] : []),
      withdrawCollateral(core, { ...at, mint: this.mint.publicKey, vault: this.vault, owner: t.kp.publicKey, destToken, amount, markets: keys(openMarketsOf(p)) })];
  }
  liquidateAnyway(portfolio: PublicKey): TransactionInstruction[] {
    return [liquidatePortfolio(this.programs.percolator, { dex: this.dex.publicKey, portfolio, markets: marketsOf(this.portfolio(portfolio)).map((x) => x.market) })];
  }

  connection(): Connection {
    const info = (k: PublicKey) => {
      const a = this.svm.getAccount(addr(k));
      if (!a.exists || a.lamports === 0n) return null;
      return { data: Buffer.from(a.data), owner: new PublicKey(a.programAddress), lamports: Number(a.lamports), executable: a.executable };
    };
    return {
      getAccountInfo: async (k: PublicKey) => info(k),
      getMultipleAccountsInfo: async (keys: PublicKey[]) => keys.map(info),
      getSlot: async () => Number(this.slot),
      getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => ({ context: { slot: Number(this.slot) }, value: keys.map(info) }),
      getBlockHeight: async () => 1_000,
      getLatestBlockhash: async () => ({ blockhash: this.svm.latestBlockhash(), lastValidBlockHeight: 1_150 }),
      getTokenAccountBalance: async (k: PublicKey) => ({ value: { amount: this.tokens(k).toString() } }),
      getMinimumBalanceForRentExemption: async (size: number) => Number(this.svm.minimumBalanceForRentExemption(BigInt(size))),
      getProgramAccounts: async (program: PublicKey, o: { filters: ({ dataSize: number } | { memcmp: { offset: number; bytes: string } })[] }) =>
        this.svm.getProgramAccounts(addr(program)).filter((a) => o.filters.every((f) => {
          if ("dataSize" in f) return a.data.length === f.dataSize;
          const part = a.data.slice(f.memcmp.offset);
          // a pubkey is 32 bytes; the only shorter filter is the 4 byte marker
          const n = f.memcmp.bytes.length > 8 ? 32 : 4;
          return n === 32 ? base58(part.slice(0, 32)) === f.memcmp.bytes : decode58(f.memcmp.bytes).every((x, i) => part[i] === x);
        })).map((a) => ({ pubkey: new PublicKey(a.address), account: { data: Buffer.from(a.data), owner: program } })),
    } as unknown as Connection;
  }

  // ------------------------------------------------------------ markets and people
  terms(over: Partial<MarketTerms> = {}): MarketTerms {
    return {
      imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 75n, maxOi: 1_000_000n * U,
      maxStaleness: 200n, minMm: 1000n, fundingCfg: fundingCfg(0n), maxFrontBps: 5000n,
      rewardRecipient: this.admin.publicKey, insuranceAuth: null, bufferAuth: null, rentTo: this.admin.publicKey, ...over,
    };
  }
  addMarket(symbol: string, over: Partial<MarketTerms> = {}, price = PRICE, kp = Keypair.generate(), oracle = this.admin): TestMarket {
    this.send(createMarketIxs(this.programs.percolator, {
      dex: this.dex.publicKey, payer: this.payer.publicKey, market: kp.publicKey, mint: this.mint.publicKey, oracleAuth: oracle.publicKey, terms: this.terms(over),
    }), [kp]).must();
    const m = { symbol, key: kp.publicKey, oracle, id: this.market(kp.publicKey).marketId };
    this.markets.push(m);
    this.price(m, price);
    return m;
  }
  /** one oracle update, one slot later */
  price(m: TestMarket, price: bigint, funding?: { side: 0 | 1; funding: bigint }) {
    this.warp(1n);
    this.send([updateOracle(this.programs.percolator, { market: m.key, oracle: m.oracle.publicKey, price, ...funding })], [m.oracle]).must();
  }
  /** as many updates as the clamp needs to reach `target` */
  walkPrice(m: TestMarket, target: bigint) {
    for (let i = 0; i < 2_000; i++) {
      const s = this.market(m.key), step = (s.markPrice * s.maxMoveBps) / 10_000n;
      const next = target > s.markPrice ? (s.markPrice + step < target ? s.markPrice + step : target) : (s.markPrice - step > target ? s.markPrice - step : target);
      this.warp(2n);
      this.send([updateOracle(this.programs.percolator, { market: m.key, oracle: m.oracle.publicKey, price: next })], [m.oracle]).must();
      if (next === target) return;
    }
    throw new Error("price not reached");
  }
  async trader(money: bigint): Promise<Trader> {
    const kp = Keypair.generate(), portfolio = Keypair.generate();
    this.fund(kp.publicKey);
    const token = this.tokenAccount(kp.publicKey, money);
    this.send(await this.client.createPortfolio({ owner: kp.publicKey, portfolio: portfolio.publicKey }), [kp, portfolio]).must();
    if (money > 0n) this.send(await this.client.deposit({ portfolio: portfolio.publicKey, depositor: kp.publicKey, sourceToken: token, amount: money }), [kp]).must();
    return { kp, token, portfolio: portfolio.publicKey };
  }
  async addMaker(money: bigint, over: Partial<PropAmmSettings> = {}) {
    const trader = await this.trader(money), ctx = Keypair.generate();
    this.send([
      createPropAmmAccount(this.programs.propAmm, { payer: this.payer.publicKey, ctx: ctx.publicKey }),
      propAmmInit(this.programs.propAmm, {
        ctx: ctx.publicKey, owner: trader.kp.publicKey, marketIds: this.markets.map((m) => m.id).slice(0, 8),
        halfSpreadBps: 10n, impactBps: 1n, maxFillQty: 1_000n * U, ...over,
      }),
      setPortfolioMatcher(this.programs.percolator, { portfolio: trader.portfolio, owner: trader.kp.publicKey, matcherCtx: ctx.publicKey }),
    ], [ctx, trader.kp]).must();
    this.maker = { trader, ctx };
    return this.maker;
  }
}

function decode58(s: string): number[] {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(A.indexOf(c));
  const out: number[] = [];
  for (; n > 0n; n >>= 8n) out.unshift(Number(n & 0xffn));
  return out;
}
