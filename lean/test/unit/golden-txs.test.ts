// Golden bytes: every Lean instruction that Toly's own tooling SENT in the GREEN local e2e and that the DEPLOYED
// programs ACCEPTED (scripts/capture-txs.mjs reads them back with getTransaction). We rebuild each one with the
// vendored encoders from its accounts + amounts and require identical instruction data and the same account order.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  initPortfolio, depositCollateral, withdrawCollateral, refreshLeg, refreshLegProbe, liquidate, closeAccount, tradeWithMatcher,
  adapterCrank, pvDeposit, pvWithdraw, pvRequestWithdraw, pvCancelWithdraw, IX, PV_IX, ADAPTER_IX,
} from "../../src/index.js";

interface Cap { id: string; sig: string; program: string; programId: string; data: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[] }
const golden: { programs: Record<string, string>; instructions: Cap[] } =
  JSON.parse(readFileSync(new URL("../fixtures/e2e-local/golden-txs.json", import.meta.url), "utf8"));
const pk = (s: string) => new PublicKey(s);

/** op name + the upstream builder fed with the captured accounts/amounts */
function rebuild(c: Cap): { name: string; ix: TransactionInstruction } | null {
  const d = Buffer.from(c.data, "hex"), k = c.keys.map((x) => pk(x.pubkey)), P = pk(c.programId);
  if (c.program === "percolator") {
    switch (d[0]) {
      case IX.InitPortfolio: return { name: "InitPortfolio", ix: initPortfolio(P, { dex: k[0], portfolio: k[1], owner: k[2] }) };
      case IX.DepositCollateral: return { name: "DepositCollateral", ix: depositCollateral(P, { dex: k[0], mint: k[4], vault: k[5], tokenProgram: k[6] }, { portfolio: k[1], depositor: k[2], sourceToken: k[3], amount: d.readBigUInt64LE(1) }) };
      case IX.WithdrawCollateral: return { name: "WithdrawCollateral", ix: withdrawCollateral(P, { dex: k[0], mint: k[4], vault: k[5], tokenProgram: k[6] }, { portfolio: k[1], owner: k[2], destToken: k[3], amount: d.readBigUInt64LE(1) }) };
      case IX.RefreshLeg: return d[1] === 2
        ? { name: "RefreshLegProbe", ix: refreshLegProbe(P, { dex: k[0], market: k[1], portfolio: k[2] }) }
        : { name: "RefreshLeg", ix: refreshLeg(P, { dex: k[0], market: k[1], portfolio: k[2] }) };
      case IX.Liquidate: return { name: "Liquidate", ix: liquidate(P, { dex: k[0], mint: k[4], vault: k[5], tokenProgram: k[6] }, { market: k[1], portfolio: k[2], liquidatorToken: k[3], mode: d.length > 1 ? d[1] : undefined, reqQty: d.length > 1 ? d.readBigUInt64LE(2) : undefined, liqPortfolio: k[7], liqOwner: k[8] }) };
      case IX.CloseAccount: return { name: "CloseAccount", ix: closeAccount(P, { account: k[0], authority: k[1], destination: k[2] }) };
      case IX.TradeWithMatcher: {
        const n = d[1];
        return { name: "TradeWithMatcher", ix: tradeWithMatcher(P, {
          dex: k[0], takerPortfolio: k[1], taker: k[2], lpPortfolio: k[3], matcherProgram: k[4], matcherCtx: k[5],
          legs: Array.from({ length: n }, (_, i) => ({ market: k[6 + i], mode: d[2 + 18 * i], takerIsLong: d[3 + 18 * i] === 1, maxQty: d.readBigUInt64LE(4 + 18 * i), limitPrice: d.readBigUInt64LE(12 + 18 * i) })),
          extraAccounts: k.length > 6 + n ? [k[6 + n]] : [],
        }) };
      }
      default: return null;
    }
  }
  if (c.program === "oracleAdapter" && d[0] === ADAPTER_IX.Crank)
    return { name: "AdapterCrank", ix: adapterCrank(P, { cfg: k[0], market: k[1], feed: k[2], percolator: k[4] }) };
  if (c.program === "percolatorVault") {
    switch (d[0]) {
      case PV_IX.DepositVault: {
        const trail = k.slice(10), n = trail.length === 0 ? 0 : (trail.length - 1) / 2;
        return { name: "DepositVault", ix: pvDeposit(P, { dex: k[4], mint: k[6], vault: k[7], tokenProgram: k[8] }, { vault: k[0], receipt: k[1], owner: k[2], sourceToken: k[3], vaultPortfolio: k[5], percolatorProgram: k[9], amount: d.readBigUInt64LE(1), minSharesOut: d.readBigUInt64LE(9), receiptSigner: c.keys[1].isSigner, openLegMarkets: trail.slice(0, n), spotAlign: n ? { ammCtx: trail[n], feeds: trail.slice(n + 1) } : undefined }) };
      }
      case PV_IX.WithdrawVault: {
        const trail = k.slice(11), n = trail.length === 0 ? 0 : (trail.length - 1) / 2;
        return { name: "WithdrawVault", ix: pvWithdraw(P, { dex: k[4], mint: k[7], vault: k[8], tokenProgram: k[9] }, { vault: k[0], receipt: k[1], owner: k[2], destToken: k[3], vaultPortfolio: k[5], percolatorProgram: k[10], burnShares: d.readBigUInt64LE(1), openLegMarkets: trail.slice(0, n), spotAlign: n ? { ammCtx: trail[n], feeds: trail.slice(n + 1) } : undefined }) };
      }
      case PV_IX.RequestWithdrawVault: return { name: "RequestWithdrawVault", ix: pvRequestWithdraw(P, { vault: k[0], receipt: k[1], owner: k[2], vaultPortfolio: k[3], percolatorProgram: k[4], shares: d.readBigUInt64LE(1), openLegMarkets: k.slice(5) }) };
      case PV_IX.CancelWithdrawVault: return { name: "CancelWithdrawVault", ix: pvCancelWithdraw(P, { vault: k[0], receipt: k[1], owner: k[2] }) };
      default: return null;
    }
  }
  return null;
}

describe("golden: vendored encoders reproduce the instructions the deployed programs accepted", () => {
  const rebuilt = golden.instructions.map((c) => ({ c, r: rebuild(c) }));
  it("captured a non-trivial journey (>= 40 Lean instructions)", () => {
    expect(golden.instructions.length).toBeGreaterThanOrEqual(40);
  });
  it("covers at least these instruction kinds", () => {
    const names = new Set(rebuilt.flatMap((x) => (x.r ? [x.r.name] : [])));
    for (const want of ["InitPortfolio", "DepositCollateral", "WithdrawCollateral", "RefreshLeg", "TradeWithMatcher", "Liquidate", "CloseAccount", "AdapterCrank", "DepositVault", "WithdrawVault", "RequestWithdrawVault", "CancelWithdrawVault"])
      expect(names, `no captured ${want}`).toContain(want);
  });
  for (const { c, r } of rebuilt) {
    if (!r) continue;
    it(`${r.name} @ ${c.id} (${c.sig.slice(0, 8)}…) data and account order are byte-identical`, () => {
      expect(r.ix.data.toString("hex")).toBe(c.data);
      expect(r.ix.programId.toBase58()).toBe(c.programId);
      // the compiled message merges flags across the transaction's instructions: ours must imply theirs, never the reverse
      r.ix.keys.forEach((key, i) => {
        expect(key.pubkey.toBase58(), `account #${i}`).toBe(c.keys[i].pubkey);
        if (key.isSigner) expect(c.keys[i].isSigner, `account #${i} signer`).toBe(true);
        if (key.isWritable) expect(c.keys[i].isWritable, `account #${i} writable`).toBe(true);
      });
      expect(c.keys.length).toBeGreaterThanOrEqual(r.ix.keys.length);
    });
  }
});
