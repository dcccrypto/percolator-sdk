/**
 * stripLighthouseInstructions / stripLighthouseFromTransaction / countLighthouseInstructions on real-shaped
 * legacy and v0 transactions (deposit, trade, withdraw built by the SDK encoders + account specs, plus compute
 * budget), with a Lighthouse ix injected at the start, middle and end. Leads checked:
 *   (1) InstructionError index after strip vs the instruction it names;
 *   (2) v0 + address lookup tables: Lighthouse id only in the table;
 *   (3) compute-budget count and signer/signature set after strip;
 *   and that stripping an already clean tx is byte-identical.
 * The classifier (isLighthouseError & co.) is covered elsewhere and not touched here.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  LIGHTHOUSE_PROGRAM_ID,
  countLighthouseInstructions,
  stripLighthouseFromTransaction,
  stripLighthouseInstructions,
} from "../src/runtime/lighthouse.js";
import { encodeDepositCollateral, encodeTradeNoCpi, encodeWithdrawCollateral } from "../src/abi/instructions.js";
import {
  ACCOUNTS_DEPOSIT_COLLATERAL,
  ACCOUNTS_TRADE_NOCPI,
  ACCOUNTS_WITHDRAW_COLLATERAL,
  buildAccountMetas,
} from "../src/abi/accounts.js";
import { buildIx } from "../src/runtime/tx.js";
import { buildMultiAssetTradeIxsV22, refineMultiAssetTradePlanV22, PROGRAM_IDS_DEVNET_V22 } from "../src/index.js";
import { toEngineDisc20Portfolio } from "./helpers/portfolio-disc20.js";

// Deterministic keys so failures reproduce.
const kp = (n: number) => Keypair.fromSeed(new Uint8Array(32).fill(n));
const PAYER = kp(1);
const OWNER = kp(2);
const LP_OWNER = kp(3);
const PROGRAM = new PublicKey(PROGRAM_IDS_DEVNET_V22.percolator);
const MARKET = kp(10).publicKey;
const PORTFOLIO = kp(11).publicKey;
const LP_PORTFOLIO = kp(12).publicKey;
const USER_ATA = kp(13).publicKey;
const VAULT = kp(14).publicKey;
const VAULT_AUTH = kp(15).publicKey;
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";

const deposit = () =>
  buildIx({
    programId: PROGRAM,
    keys: buildAccountMetas(ACCOUNTS_DEPOSIT_COLLATERAL, {
      owner: OWNER.publicKey, market: MARKET, portfolio: PORTFOLIO, sourceToken: USER_ATA, vaultToken: VAULT, tokenProgram: TOKEN_PROGRAM,
    }),
    data: encodeDepositCollateral({ portfolioId: 7n, expectedSequence: 3n, amount: 1_000_000n }),
  });
const trade = () =>
  buildIx({
    programId: PROGRAM,
    keys: buildAccountMetas(ACCOUNTS_TRADE_NOCPI, {
      signerA: OWNER.publicKey, signerB: LP_OWNER.publicKey, market: MARKET, accountA: PORTFOLIO, accountB: LP_PORTFOLIO,
    }),
    data: encodeTradeNoCpi({
      accountAPortfolioId: 7n, accountAPositionEpoch: 1n, accountBPortfolioId: 8n, accountBPositionEpoch: 1n,
      assetIndex: 0, marketId: 1n, sizeQ: 500n, execPrice: 1_000_000n, feeBps: 5n, backingFeeCapBps: 0,
    }),
  });
const withdraw = () =>
  buildIx({
    programId: PROGRAM,
    keys: buildAccountMetas(ACCOUNTS_WITHDRAW_COLLATERAL, {
      owner: OWNER.publicKey, market: MARKET, portfolio: PORTFOLIO, destToken: USER_ATA, vaultToken: VAULT, vaultAuthority: VAULT_AUTH, tokenProgram: TOKEN_PROGRAM,
    }),
    data: encodeWithdrawCollateral({ portfolioId: 7n, expectedSequence: 4n, amount: 250_000n }),
  });
const cuLimit = () => ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 });
const cuPrice = () => ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 });
// Shape of a Phantom/Blowfish injection: a multi-assert over the slab + the user's ATA.
const lighthouse = (tag: number) =>
  new TransactionInstruction({
    programId: LIGHTHOUSE_PROGRAM_ID,
    keys: [
      { pubkey: MARKET, isSigner: false, isWritable: false },
      { pubkey: USER_ATA, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0x0c, tag, 0x00, 0x00]),
  });

/** The SDK-built body: compute budget + deposit, trade, withdraw. */
const body = () => [cuLimit(), cuPrice(), deposit(), trade(), withdraw()];
type Pos = "start" | "middle" | "end";
const inject = (ixs: TransactionInstruction[], where: Pos[]): TransactionInstruction[] => {
  const out = [...ixs];
  // Insert end first so earlier indices stay put.
  if (where.includes("end")) out.push(lighthouse(3));
  if (where.includes("middle")) out.splice(3, 0, lighthouse(2)); // between deposit and trade
  if (where.includes("start")) out.unshift(lighthouse(1));
  return out;
};
const PLACEMENTS: Pos[][] = [["start"], ["middle"], ["end"], ["start", "middle", "end"]];

const legacy = (ixs: TransactionInstruction[], feePayer: PublicKey | null = PAYER.publicKey): Transaction => {
  const tx = new Transaction({ recentBlockhash: BLOCKHASH });
  if (feePayer) tx.feePayer = feePayer;
  tx.add(...ixs);
  return tx;
};
const sameIx = (a: TransactionInstruction, b: TransactionInstruction) =>
  a.programId.equals(b.programId) && Buffer.from(a.data).equals(Buffer.from(b.data)) &&
  a.keys.length === b.keys.length &&
  a.keys.every((k, i) => k.pubkey.equals(b.keys[i]!.pubkey) && k.isSigner === b.keys[i]!.isSigner && k.isWritable === b.keys[i]!.isWritable);

describe("strip: clean tx is byte-identical", () => {
  it("stripLighthouseInstructions on a clean list keeps every element (same refs, same order)", () => {
    const ixs = body();
    const out = stripLighthouseInstructions(ixs);
    expect(out).toHaveLength(ixs.length);
    out.forEach((ix, i) => expect(ix).toBe(ixs[i]));
    expect(stripLighthouseInstructions(ixs, PROGRAM)).toEqual(ixs);
  });
  it("stripLighthouseFromTransaction on a clean signed legacy tx returns it unchanged, signatures included", () => {
    const tx = legacy(body());
    tx.sign(PAYER, OWNER, LP_OWNER);
    const before = Buffer.from(tx.serialize());
    const out = stripLighthouseFromTransaction(tx);
    expect(out).toBe(tx);
    expect(Buffer.from(out.serialize()).equals(before)).toBe(true);
    expect(stripLighthouseFromTransaction(tx, PROGRAM)).toBe(tx);
  });
  it("strip of injected tx == the clean tx built directly (message bytes)", () => {
    for (const where of PLACEMENTS) {
      const clean = stripLighthouseFromTransaction(legacy(inject(body(), where)));
      expect(clean.serializeMessage().equals(legacy(body()).serializeMessage()), where.join("+")).toBe(true);
    }
  });
});

describe("lead 3: compute budget and signer set after strip (legacy)", () => {
  for (const where of PLACEMENTS) {
    it(`Lighthouse at ${where.join("+")}: count, CB ixs and order kept, signers kept and unsigned`, () => {
      const tx = legacy(inject(body(), where));
      tx.sign(PAYER, OWNER, LP_OWNER);
      expect(countLighthouseInstructions(tx)).toBe(where.length);
      // Round-trip through the wire like a wallet hands it back.
      const fromWire = Transaction.from(tx.serialize());
      expect(countLighthouseInstructions(fromWire)).toBe(where.length);
      for (const t of [tx, fromWire]) {
        const clean = stripLighthouseFromTransaction(t);
        expect(countLighthouseInstructions(clean)).toBe(0);
        expect(clean.instructions).toHaveLength(5);
        clean.instructions.forEach((ix, i) => expect(sameIx(ix, body()[i]!)).toBe(true));
        expect(clean.instructions.filter((ix) => ix.programId.equals(ComputeBudgetProgram.programId))).toHaveLength(2);
        expect(clean.feePayer!.equals(PAYER.publicKey)).toBe(true);
        expect(clean.signatures.map((s) => s.publicKey.toBase58())).toEqual(
          [PAYER, OWNER, LP_OWNER].map((k) => k.publicKey.toBase58()),
        );
        expect(clean.signatures.every((s) => s.signature === null)).toBe(true);
        clean.sign(PAYER, OWNER, LP_OWNER);
        expect(clean.verifySignatures()).toBe(true);
      }
    });
  }

  it("a signer only the Lighthouse ix needed is dropped from the signature slots", () => {
    const extra = kp(40);
    const lh = lighthouse(9);
    lh.keys.push({ pubkey: extra.publicKey, isSigner: true, isWritable: false });
    const tx = legacy([lh, deposit()]);
    tx.sign(PAYER, OWNER, extra);
    const clean = stripLighthouseFromTransaction(tx);
    expect(clean.signatures.map((s) => s.publicKey.toBase58())).toEqual([PAYER, OWNER].map((k) => k.publicKey.toBase58()));
    clean.sign(PAYER, OWNER);
    expect(clean.verifySignatures()).toBe(true);
  });

  it("fee payer implied by signatures[0] (feePayer unset) survives the strip", () => {
    // web3.js uses signatures[0] as the fee payer when feePayer is unset (tx.sign / setSigners).
    const tx = legacy([lighthouse(1), deposit()], null);
    expect(tx.feePayer).toBeUndefined();
    tx.sign(PAYER, OWNER);
    expect(tx.compileMessage().accountKeys[0]!.equals(PAYER.publicKey)).toBe(true);
    const clean = stripLighthouseFromTransaction(tx);
    // The payer must still pay: same fee payer, same signer slots as the original minus nothing.
    expect(clean.compileMessage().accountKeys[0]!.toBase58()).toBe(PAYER.publicKey.toBase58());
    expect(clean.signatures.map((s) => s.publicKey.toBase58())).toEqual([PAYER, OWNER].map((k) => k.publicKey.toBase58()));
    expect(clean.serializeMessage().equals(legacy([deposit()]).serializeMessage())).toBe(true);
  });
});

describe("lead 1: InstructionError index after strip", () => {
  it("index k in the stripped tx names body ix k; the injected tx's index k does not (offset by the Lighthouse ixs before it)", () => {
    for (const where of PLACEMENTS) {
      const injected = inject(body(), where);
      const clean = stripLighthouseFromTransaction(legacy(injected)).instructions;
      for (let k = 0; k < clean.length; k++) {
        expect(sameIx(clean[k]!, body()[k]!)).toBe(true);
      }
      // The original-tx index of body ix k is k + (Lighthouse ixs before it). The stripped tx is what gets
      // resent and simulated, so its error indices are what callers see; no SDK path maps them back.
      const map = injected.map((ix, i) => [ix, i] as const).filter(([ix]) => !ix.programId.equals(LIGHTHOUSE_PROGRAM_ID)).map(([, i]) => i);
      expect(map).toHaveLength(5);
      if (where.includes("start")) expect(map[0]).toBe(1);
    }
  });

  it("refineMultiAssetTradePlanV22 on an error from the stripped tx names the right crank (Q-7 devnet plan)", () => {
    interface Ser { programId: string; keys: string[]; data: string }
    const FX = JSON.parse(readFileSync(new URL("./fixtures/v22-q7-devnet-2026-10-12.json", import.meta.url), "utf8")) as {
      market: string; portfolio: string; lp: string; owner: string;
      accounts: { market: string; taker: string; lp: string };
      cases: { scriptIxs: Ser[] }[];
    };
    const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
    const unser = (s: Ser) => new TransactionInstruction({
      programId: new PublicKey(s.programId),
      keys: s.keys.map((k) => { const [pk, f] = k.split(":"); return { pubkey: new PublicKey(pk!), isSigner: f![0] === "s", isWritable: f![1] === "w" }; }),
      data: Buffer.from(s.data, "hex"),
    });
    const c = FX.cases[0]!;
    const plan = buildMultiAssetTradeIxsV22({
      programId: PROGRAM, market: new PublicKey(FX.market), marketData: b64(FX.accounts.market), cranker: new PublicKey(FX.owner),
      takerPortfolio: new PublicKey(FX.portfolio), takerData: toEngineDisc20Portfolio(b64(FX.accounts.taker)),
      lpPortfolio: new PublicKey(FX.lp), lpData: toEngineDisc20Portfolio(b64(FX.accounts.lp)), tradeIx: unser(c.scriptIxs[c.scriptIxs.length - 1]!),
    });
    expect(plan.cranks.map((k) => k.role)).toEqual(["lpObserve", "taker", "lp"]);
    // Wallet injects Lighthouse at the start and between the cranks; caller strips and simulates.
    const wallet = [lighthouse(1), ...plan.instructions.slice(0, plan.budgetIxs.length + 1), lighthouse(2), ...plan.instructions.slice(plan.budgetIxs.length + 1), lighthouse(3)];
    const stripped = stripLighthouseFromTransaction(legacy(wallet, new PublicKey(FX.owner)));
    expect(stripped.instructions).toHaveLength(plan.instructions.length);
    stripped.instructions.forEach((ix, i) => expect(ix).toBe(plan.instructions[i]));
    // The taker crank refused 22 in the stripped tx.
    const takerAt = stripped.instructions.indexOf(plan.instructions[plan.budgetIxs.length + 1]!);
    const r = refineMultiAssetTradePlanV22(plan, { InstructionError: [takerAt, { Custom: 22 }] });
    expect(r.action).toBe("retry");
    expect(r.plan.cranks.map((k) => k.role)).toEqual(["lpObserve", "lp"]);
  });
});

describe("lead 2: v0 message with an address lookup table", () => {
  const ALT = new AddressLookupTableAccount({
    key: kp(50).publicKey,
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      // The table holds the Lighthouse id too: a compiler that let program ids come from tables would hide it.
      addresses: [MARKET, PORTFOLIO, LP_PORTFOLIO, USER_ATA, VAULT, VAULT_AUTH, TOKEN_PROGRAM, LIGHTHOUSE_PROGRAM_ID],
    },
  });
  const v0 = (ixs: TransactionInstruction[]) =>
    new TransactionMessage({ payerKey: PAYER.publicKey, recentBlockhash: BLOCKHASH, instructions: ixs }).compileToV0Message([ALT]);

  for (const where of PLACEMENTS) {
    it(`Lighthouse at ${where.join("+")}: id stays a static key, decompile+strip+recompile == clean v0`, () => {
      const msg = v0(inject(body(), where));
      expect(msg.addressTableLookups).toHaveLength(1); // the table really is used
      // Invoked program ids are never loaded from a table (web3.js and the runtime both require static keys).
      expect(msg.staticAccountKeys.some((k) => k.equals(LIGHTHOUSE_PROGRAM_ID))).toBe(true);
      const lhIdx = msg.staticAccountKeys.findIndex((k) => k.equals(LIGHTHOUSE_PROGRAM_ID));
      expect(msg.compiledInstructions.filter((ci) => ci.programIdIndex === lhIdx)).toHaveLength(where.length);

      const vtx = new VersionedTransaction(msg);
      vtx.sign([PAYER, OWNER, LP_OWNER]);
      const back = VersionedTransaction.deserialize(vtx.serialize());
      const ixs = TransactionMessage.decompile(back.message, { addressLookupTableAccounts: [ALT] }).instructions;
      expect(countLighthouseInstructions(ixs)).toBe(where.length);
      const clean = stripLighthouseInstructions(ixs, PROGRAM);
      expect(countLighthouseInstructions(clean)).toBe(0);
      expect(clean.filter((ix) => ix.programId.equals(ComputeBudgetProgram.programId))).toHaveLength(2);
      const re = v0(clean);
      expect(Buffer.from(re.serialize()).equals(Buffer.from(v0(body()).serialize()))).toBe(true);
      // Signer set of the recompiled message: payer, owner, LP owner.
      expect(re.header.numRequiredSignatures).toBe(3);
      expect(re.staticAccountKeys.slice(0, 3).map((k) => k.toBase58())).toEqual([PAYER, OWNER, LP_OWNER].map((k) => k.publicKey.toBase58()));
    });
  }

  it("decompile without the table throws instead of silently missing ixs", () => {
    const msg = v0(inject(body(), ["start"]));
    expect(() => TransactionMessage.decompile(msg)).toThrow();
  });

  it("clean v0 round-trip is byte-identical", () => {
    const msg = v0(body());
    const ixs = TransactionMessage.decompile(msg, { addressLookupTableAccounts: [ALT] }).instructions;
    expect(Buffer.from(v0(stripLighthouseInstructions(ixs)).serialize()).equals(Buffer.from(msg.serialize()))).toBe(true);
  });
});
