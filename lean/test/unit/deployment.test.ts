import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { deploymentFromManifest, LEAN_MAINNET, deriveInsPool } from "../../src/index.js";

const mainnet = JSON.parse(readFileSync(new URL("../fixtures/lean-mainnet-v9.public.json", import.meta.url), "utf8"));

describe("deploymentFromManifest", () => {
  it("reads the six program ids of lean-mainnet-v9 and they equal upstream's LEAN_MAINNET constants", () => {
    const d = deploymentFromManifest(mainnet);
    expect(d.programs.percolator.equals(LEAN_MAINNET.percolator)).toBe(true);
    expect(d.programs.oracleAdapter.equals(LEAN_MAINNET.oracleAdapter)).toBe(true);
    expect(d.programs.rewardModule.equals(LEAN_MAINNET.rewardModule)).toBe(true);
    expect(d.programs.insuranceModule.equals(LEAN_MAINNET.insuranceModule)).toBe(true);
    expect(d.programs.oracleAmmMatcher.equals(LEAN_MAINNET.oracleAmmMatcher)).toBe(true);
    expect(d.programs.percolatorVault.toBase58()).toBe(mainnet.percolatorVault);
  });
  it("lists markets by symbol with ids, adapter cfg, feed and both pools", () => {
    const d = deploymentFromManifest(mainnet);
    expect(Object.keys(d.markets).sort()).toEqual(["BTC", "ETH"]);
    const btc = d.markets.BTC;
    expect(btc.marketId).toBe(1n);
    expect(btc.market.toBase58()).toBe(mainnet.markets.BTC.market);
    expect(btc.feed?.toBase58()).toBe(mainnet.pythOracle.markets.BTC.priceFeedAccount);
    expect(btc.insWithdrawDelaySlots).toBe(2800n);
  });
  it("the manifest's pool addresses are exactly the PDAs deriveInsPool computes from its cooldown/delay (insurance kind 0, buffer kind 1)", () => {
    const d = deploymentFromManifest(mainnet);
    for (const m of Object.values(d.markets)) {
      expect(deriveInsPool(d.programs.insuranceModule, m.market, m.insCooldownSlots, m.insWithdrawDelaySlots, 0)[0].equals(m.insPool!)).toBe(true);
      expect(deriveInsPool(d.programs.insuranceModule, m.market, m.bufCooldownSlots, m.bufWithdrawDelaySlots, 1)[0].equals(m.bufPool!)).toBe(true);
    }
  });
  it("exposes the vault state + portfolio of the PercolatorVault", () => {
    const d = deploymentFromManifest(mainnet);
    expect(d.vault?.state).toBeInstanceOf(PublicKey);
    expect(d.vault?.portfolio.toBase58()).toBe(mainnet.ammVault.vault.portfolio);
    expect(d.ammCtx?.toBase58()).toBe(mainnet.ammVault.ctx);
  });
  it("refuses a manifest of another ABI (a client must never run a manifest it does not speak)", () => {
    expect(() => deploymentFromManifest({ ...mainnet, abi: "v1" })).toThrow(/not "v2"/);
  });
  it("refuses a manifest missing a program id with the field name", () => {
    const { rewardModule: _drop, ...bad } = mainnet;
    expect(() => deploymentFromManifest(bad)).toThrow(/rewardModule/);
  });
});
