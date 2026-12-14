/**
 * gaudit cover-C-1 Part A: on a `devnet,beta-gate` wrapper CloseSlab pops `["beta_market", market]` off the END of its
 * account list (prog `beta_gate_pre`, CloseSlab class; Custom(145) without it). Every close-slab builder must be able
 * to append it after the aux tail. prog check: tests/stakepin_c1_admin_close_slab_tail.rs (real stake + beta-gate .so).
 */
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  BETA_GATE_MARKET_SEED_V22, betaGateCloseSlabMetaV22, deriveBetaGateMarketRecordV22,
} from "../src/solana/beta-gate-v22.js";
import { adminCloseSlabAccounts } from "../src/solana/stake.js";
import { buildAdminCloseSlabIx } from "../src/solana/stake-wind-down.js";
import { planCloseSlabAttempt } from "../src/solana/market-lifecycle.js";
import * as Index from "../src/solana/index.js";

// Deterministic distinct keys: no ed25519 keygen (cold curve-table init was most of the old test time).
let keySeq = 0;
const pk = (): PublicKey => {
  const b = new Uint8Array(32);
  b[0] = 0xb7;
  b[1] = ++keySeq;
  return new PublicKey(b);
};
const W = new PublicKey("ESa89R5Es3rJ5mnwGybVRG1GrNt9etP11Z5V2QWD4edv");
const PINNED_MARKET = new PublicKey("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM");
// Pay the one-time PDA / curve warm-up at import, not inside the first test that derives a PDA.
const PINNED_RECORD = deriveBetaGateMarketRecordV22(W, PINNED_MARKET)[0].toBase58();

describe("beta_market record PDA", () => {
  it("seed matches prog beta_gate_v22::MARKET_SEED", () => {
    expect(BETA_GATE_MARKET_SEED_V22).toBe("beta_market");
  });
  it("pinned vector (solana find-program-derived-address <wrapper> string:beta_market pubkey:<market>)", () => {
    expect(PINNED_RECORD).toBe("aYSBgk4bwh6MddWot1hSngV2WSMHEpBBt73KSdEr6g7");
  });
  it("exported from the solana index", () => {
    expect(Index.deriveBetaGateMarketRecordV22).toBe(deriveBetaGateMarketRecordV22);
  });
});

describe("stake tag 30 AdminCloseSlab", () => {
  const base = () => ({
    admin: pk(), pool: pk(), market: pk(), wrapperVault: pk(), wrapperVaultAuthority: pk(), poolDestToken: pk(),
    collateralMint: pk(), poolVault: pk(), wrapperProgram: W,
  });
  it("default: no beta_market (10 accounts, unchanged)", () => {
    expect(adminCloseSlabAccounts(base())).toHaveLength(10);
  });
  it("betaGate: beta_market is LAST, after the aux tail, read-only", () => {
    const a = base();
    const aux = [pk(), pk()];
    const keys = adminCloseSlabAccounts({ ...a, auxAccounts: aux, betaGate: true });
    expect(keys).toHaveLength(13);
    expect(keys.slice(10, 12).map((k) => k.pubkey.toBase58())).toEqual(aux.map((k) => k.toBase58()));
    const last = keys[12];
    expect(last.pubkey.toBase58()).toBe(deriveBetaGateMarketRecordV22(W, a.market)[0].toBase58());
    expect([last.isSigner, last.isWritable]).toEqual([false, false]);
    const ix = buildAdminCloseSlabIx({ ...a, stakeProgram: pk(), betaGate: true });
    expect(ix.keys[ix.keys.length - 1].pubkey.toBase58()).toBe(last.pubkey.toBase58());
  });
});

describe("tag 13 planCloseSlabAttempt", () => {
  const args = () => ({
    programId: W, market: pk(), vaultToken: pk(), closer: pk(), closerDestToken: pk(), closeAuthorityEpoch: 0n,
    hasLpVault: false,
  });
  it("betaGate: beta_market after the residue mint and the aux tail", () => {
    const a = args();
    const aux = pk();
    const mint = pk();
    const ixs = planCloseSlabAttempt({ ...a, residueMint: mint, auxAccounts: [aux], betaGate: true });
    const keys = ixs[ixs.length - 1].keys;
    expect(keys.map((k) => k.pubkey.toBase58()).slice(6)).toEqual([
      mint.toBase58(), aux.toBase58(), betaGateCloseSlabMetaV22(W, a.market).pubkey.toBase58(),
    ]);
    expect(keys[keys.length - 1].isWritable).toBe(false);
  });
  it("default: unchanged", () => {
    const ixs = planCloseSlabAttempt(args());
    expect(ixs[ixs.length - 1].keys).toHaveLength(6);
  });
});
