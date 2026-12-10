/**
 * Tag 76 exit-cap quote accounts (DECISIONS D1). Order and seeds mirror audit2/upstream
 * tests/exit_cap_accts/mod.rs: [8] market, [9] own backing ledger, [10] sibling ledger,
 * bound vaults also [11] vault_lp state, [12] vault LP portfolio. All read-only.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as B from "../src/solana/v22.js";
import { deriveLpBackingLedger } from "../src/solana/pda.js";

const pk = () => Keypair.generate().publicKey;
const P = pk(), MARKET = pk(), LP = pk();
const u = pk(), ata = pk();
const nonBound: B.MarketV22 = { programId: P, market: MARKET, registryDomain: 2 };
const bound: B.MarketV22 = { ...nonBound, lpPortfolio: LP };
const vaultLp = PublicKey.findProgramAddressSync([Buffer.from("vault_lp"), MARKET.toBytes()], P)[0];
const ledgerSeed = (d: number) =>
  PublicKey.findProgramAddressSync([Buffer.from("lp_backing_ledger"), MARKET.toBytes(), Buffer.from([d & 0xff, d >> 8])], P)[0];

describe("tag 76 exit-cap accounts", () => {
  it("non-bound: 8 base + [8] market, [9] own ledger, [10] sibling ledger, all read-only", () => {
    const k = B.buildRequestRedeemLpSharesIxV22(nonBound, u, ata, 10n, 5n).keys;
    expect(k).toHaveLength(11);
    expect(k.slice(8).map((m) => m.pubkey.toBase58())).toEqual([MARKET, ledgerSeed(2), ledgerSeed(3)].map((x) => x.toBase58()));
    expect(deriveLpBackingLedger(P, MARKET, 2)[0].equals(k[9].pubkey)).toBe(true);
    expect(k.slice(8).every((m) => !m.isWritable && !m.isSigner)).toBe(true);
  });
  it("sibling is domain ^ 1 (odd registry domain)", () => {
    const k = B.buildRequestRedeemLpSharesIxV22({ ...nonBound, registryDomain: 5 }, u, ata, 10n, 5n).keys;
    expect(k[9].pubkey.equals(ledgerSeed(5))).toBe(true);
    expect(k[10].pubkey.equals(ledgerSeed(4))).toBe(true);
  });
  it("bound: additionally [11] vault_lp state and [12] vault LP portfolio, read-only", () => {
    const k = B.buildRequestRedeemLpSharesIxV22(bound, u, ata, 10n, 5n).keys;
    expect(k).toHaveLength(13);
    expect(k.slice(8).map((m) => m.pubkey.toBase58())).toEqual([MARKET, ledgerSeed(2), ledgerSeed(3), vaultLp, LP].map((x) => x.toBase58()));
    expect(k.slice(8).every((m) => !m.isWritable && !m.isSigner)).toBe(true);
  });
  it("the first 8 accounts and the wire are unchanged", () => {
    const k = B.buildRequestRedeemLpSharesIxV22(bound, u, ata, 10n, 5n);
    expect(k.keys[0]).toMatchObject({ isSigner: true });
    expect(k.keys[0].pubkey.equals(u)).toBe(true);
    expect(k.data).toHaveLength(26);
  });
  it("planEarnExitV22.finalize appends them, bound follows boundLpPortfolio", () => {
    const base = { market: nonBound, cranker: u, redeemer: u, redeemerLpAta: ata, redeemerDest: ata, vaultToken: ata, sourceDomain: 2, shares: 10n };
    expect(B.planEarnExitV22(base).finalize(1_000_000n).requestIx.keys).toHaveLength(11);
    const b = B.planEarnExitV22({ ...base, boundLpPortfolio: LP }).finalize(1_000_000n).requestIx.keys;
    expect(b).toHaveLength(13);
    expect(b[11].pubkey.equals(vaultLp) && b[12].pubkey.equals(LP)).toBe(true);
  });
});
