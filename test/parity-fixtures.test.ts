import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  IX_TAG,
  MATCHER_MAGIC,
  VAMM_MAGIC,
  MATCHER_CONTEXT_LEN,
  MATCHER_RETURN_LEN,
  MATCHER_CALL_LEN,
  INIT_CTX_LEN,
  CTX_VAMM_OFFSET,
  CTX_VAMM_LEN,
  CTX_RETURN_OFFSET,
} from "../src/abi/instructions.js";
import { POSITION_NFT_STATE_LEN } from "../src/abi/nft.js";
import { IX_TAG_V22 } from "../src/abi/v22-wire.js";
import { TAG_LEV_GUARD_V22 } from "../src/abi/lev-guard-v22.js";
import { TAG_SET_CREATOR_FEE_PAYEE_V22 } from "../src/abi/creator-fee-payee-v22.js";
import { IX_TAG_P1 } from "../src/abi/risk-limits-p1.js";
import { IX_TAG_P3 } from "../src/abi/p3.js";
import { IX_TAG_P2B } from "../src/abi/p2b-lock-exits.js";
import { IX_TAG_P2B_EARN } from "../src/abi/p2b-earn.js";
import { STAKE_IX, STAKE_POOL_SIZE_V3, STAKE_POOL_SIZE_V4 } from "../src/solana/stake.js";

function loadJson<T>(filename: string): T {
  const fullPath = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "specs", filename);
  return JSON.parse(readFileSync(fullPath, "utf8")) as T;
}

describe("Rust parity fixtures", () => {
  it("wrapper instruction tags match percolator-prog", () => {
    const fixture = loadJson<{
      tags: Array<{ name: string; tag: number }>;
      gaps: number[];
    }>("wrapper-tags.json");

    // v17 SDK map: only v17 live instruction tags (verified against v17 percolator-prog)
    const sdkMap: Record<string, number> = {
      // Core tags 0-13
      InitMarket: IX_TAG.InitMarket,
      InitPortfolio: IX_TAG.InitPortfolio,
      InitLP: IX_TAG.InitLP,
      DepositCollateral: IX_TAG.DepositCollateral,
      WithdrawCollateral: IX_TAG.WithdrawCollateral,
      KeeperCrank: IX_TAG.KeeperCrank,
      TradeNoCpi: IX_TAG.TradeNoCpi,
      LiquidateAtOracle: IX_TAG.LiquidateAtOracle,
      CloseAccount: IX_TAG.CloseAccount,
      TopUpInsurance: IX_TAG.TopUpInsurance,
      TradeCpi: IX_TAG.TradeCpi,
      CloseSlab: IX_TAG.CloseSlab,
      // Sparse tags 19-80
      ResolveMarket: IX_TAG.ResolveMarket,
      TopUpBackingBucket: IX_TAG.TopUpBackingBucket,
      ConvertReleasedPnl: IX_TAG.ConvertReleasedPnl,
      CloseResolved: IX_TAG.CloseResolved,
      UpdateAuthority: IX_TAG.UpdateAuthority,
      ConfigureHybridOracle: IX_TAG.ConfigureHybridOracle,
      ConfigureEwmaMark: IX_TAG.ConfigureEwmaMark,
      PushEwmaMark: IX_TAG.PushEwmaMark,
      UpdateLiquidationFeePolicy: IX_TAG.UpdateLiquidationFeePolicy,
      ConfigurePermissionlessResolve: IX_TAG.ConfigurePermissionlessResolve,
      ResolveStalePermissionless: IX_TAG.ResolveStalePermissionless,
      UpdateAssetLifecycle: IX_TAG.UpdateAssetLifecycle,
      WithdrawInsurance: IX_TAG.WithdrawInsurance,
      CureAndCancelClose: IX_TAG.CureAndCancelClose,
      ForfeitRecoveryLeg: IX_TAG.ForfeitRecoveryLeg,
      RebalanceReduce: IX_TAG.RebalanceReduce,
      FinalizeResetSide: IX_TAG.FinalizeResetSide,
      ClaimResolvedPayoutTopup: IX_TAG.ClaimResolvedPayoutTopup,
      RefineResolvedUnreceiptedBound: IX_TAG.RefineResolvedUnreceiptedBound,
      SyncMaintenanceFee: IX_TAG.SyncMaintenanceFee,
      UpdateMaintenanceFeePolicy: IX_TAG.UpdateMaintenanceFeePolicy,
      WithdrawBackingBucket: IX_TAG.WithdrawBackingBucket,
      UpdateBackingFeePolicy: IX_TAG.UpdateBackingFeePolicy,
      WithdrawBackingBucketEarnings: IX_TAG.WithdrawBackingBucketEarnings,
      SyncBackingDomainLedger: IX_TAG.SyncBackingDomainLedger,
      SyncInsuranceLedger: IX_TAG.SyncInsuranceLedger,
      UpdateTradeFeePolicy: IX_TAG.UpdateTradeFeePolicy,
      TopUpInsuranceDomain: IX_TAG.TopUpInsuranceDomain,
      WithdrawInsuranceAsset: IX_TAG.WithdrawInsuranceAsset,
      UpdateFeeRedirectPolicy: IX_TAG.UpdateFeeRedirectPolicy,
      UpdateMarketInitFeePolicy: IX_TAG.UpdateMarketInitFeePolicy,
      UpdateBaseUnitMints: IX_TAG.UpdateBaseUnitMints,
      SwapSecondaryForPrimary: IX_TAG.SwapSecondaryForPrimary,
      ConfigureAuthMark: IX_TAG.ConfigureAuthMark,
      PushAuthMark: IX_TAG.PushAuthMark,
      ForceCloseAbandonedAsset: IX_TAG.ForceCloseAbandonedAsset,
      // v17 auth-overhaul toly tags (65-69)
      UpdateAssetAuthority: IX_TAG.UpdateAssetAuthority,
      BatchTradeNoCpi: IX_TAG.BatchTradeNoCpi,
      BatchTradeCpi: IX_TAG.BatchTradeCpi,
      SetMatcherConfig: IX_TAG.SetMatcherConfig,
      RestartAssetOracle: IX_TAG.RestartAssetOracle,
      // NFT / B-3 (72-73)
      TransferPortfolioOwnership: IX_TAG.TransferPortfolioOwnership,
      SetNftProgramId: IX_TAG.SetNftProgramId,
      // LP-vault (74-80)
      CreateLpVault: IX_TAG.CreateLpVault,
      DepositToLpVault: IX_TAG.DepositToLpVault,
      RequestRedeemLpShares: IX_TAG.RequestRedeemLpShares,
      ExecuteRedemption: IX_TAG.ExecuteRedemption,
      LpVaultCrankFees: IX_TAG.LpVaultCrankFees,
      SetLpVaultPaused: IX_TAG.SetLpVaultPaused,
      CloseLpVault: IX_TAG.CloseLpVault,
      // GH#375: tags 81-92 were absent from the committed spec, so this map never
      // needed them and the gap was invisible. IX_TAG already had 83-92; only
      // CancelRedemption(81) and UnwrapEscrowedPortfolio(82) were genuinely
      // missing from the SDK and are added in src/abi/instructions.ts.
      //
      // 84/85/86/87/90/91/92 are the protocol-fee, creator-fee and
      // insurance-to-stake surface — the money-movement instructions — which is
      // what makes this worth more than tidiness.
      CancelRedemption: IX_TAG.CancelRedemption,
      UnwrapEscrowedPortfolio: IX_TAG.UnwrapEscrowedPortfolio,
      InitMatcherCtx: IX_TAG.InitMatcherCtx,
      WithdrawProtocolFee: IX_TAG.WithdrawProtocolFee,
      SetProtocolFeeAuthority: IX_TAG.SetProtocolFeeAuthority,
      UpdateFeeSplit: IX_TAG.UpdateFeeSplit,
      WithdrawInsuranceReserveToStake: IX_TAG.WithdrawInsuranceReserveToStake,
      UpdateMaintenanceFeePerSlot: IX_TAG.UpdateMaintenanceFeePerSlot,
      ExpireBackingBucket: IX_TAG.ExpireBackingBucket,
      WithdrawCreatorFee: IX_TAG.WithdrawCreatorFee,
      RebalanceLpVaultBacking: IX_TAG.RebalanceLpVaultBacking,
      UpdateInsuranceWithdrawPolicy: IX_TAG.UpdateInsuranceWithdrawPolicy,
      // 93-105: P1 / P3 / P2b live tags. The committed spec stopped at 92, so the Parity Gate never
      // looked at them (regenerated at percolator-prog #526 d9e3e2d7). IX_TAG's own 93..102 entries
      // are the deprecated v12.x names (they collide), so the live meanings come from their modules.
      SetAssetRiskLimits: IX_TAG_P1.SetAssetRiskLimits,
      InitVaultLp: IX_TAG_P3.InitVaultLp,
      VaultLpSetMatcher: IX_TAG_P3.VaultLpSetMatcher,
      DepositJuniorTranche: IX_TAG_P3.DepositJuniorTranche,
      WithdrawJuniorTranche: IX_TAG_P3.WithdrawJuniorTranche,
      VaultLpRecall: IX_TAG_P3.VaultLpRecall,
      SetVaultLpRisk: IX_TAG_P3.SetVaultLpRisk,
      VaultLpConvertPnl: IX_TAG_P3.VaultLpConvertPnl,
      VaultLpSettleResolved: IX_TAG_P3.VaultLpSettleResolved,
      VaultLpReleaseSurplus: IX_TAG_P3.VaultLpReleaseSurplus,
      VaultLpAllocate: IX_TAG_P2B_EARN.VaultLpAllocate,
      AdlWindDown: IX_TAG_P2B.AdlWindDown,
      SetAdlWindDownMaxSlots: IX_TAG_P2B.SetAdlWindDownMaxSlots,
      // 106-130: regenerated at percolator-prog 9c19be41 (fffu, tag 130). The committed spec stopped at
      // 105; the v2.2 meanings come from IX_TAG_V22 and the per-feature modules.
      SettleHoldingRent: IX_TAG_V22.SettleHoldingRent,
      InitBondTranche: IX_TAG_V22.InitBondTranche,
      BondDeposit: IX_TAG_V22.BondDeposit,
      BondRequestWithdraw: IX_TAG_V22.BondRequestWithdraw,
      BondExecuteWithdraw: IX_TAG_V22.BondExecuteWithdraw,
      InsuranceBackstopDraw: IX_TAG_V22.InsuranceBackstopDraw,
      RescueDeposit: IX_TAG_V22.RescueDeposit,
      InitInsuranceUnits: IX_TAG_V22.InitInsuranceUnits,
      SetG9FeedAllowlist: IX_TAG_V22.SetG9FeedAllowlist,
      SweepBandDustLeg: IX_TAG_V22.SweepBandDustLeg,
      EvictAndTradeCpi: IX_TAG_V22.EvictAndTradeCpi,
      ProposeG9FeedAllowlist: IX_TAG_V22.ProposeG9FeedAllowlist,
      CommitG9FeedAllowlist: IX_TAG_V22.CommitG9FeedAllowlist,
      InitLpShareMetadata: IX_TAG_V22.InitLpShareMetadata,
      SetDepthSource: IX_TAG_V22.SetDepthSource,
      LevGuard: TAG_LEV_GUARD_V22,
      SetCreatorFeePayee: TAG_SET_CREATOR_FEE_PAYEE_V22,
      // 126: no SDK constant or encoder by decision (4059 -> 4107 migrate; old 4059 B markets get no
      // migration/compat code). Pinned here so a renumber is still caught.
      MigrateMarketLayout: 126,
      CloseRecoveryLegAtMark: IX_TAG.CloseRecoveryLegAtMark,
    };

    for (const entry of fixture.tags) {
      expect(sdkMap[entry.name], `${entry.name} tag mismatch`).toBe(entry.tag);
    }

    // v17: tag 57 is WithdrawInsuranceAsset (was a gap in v12.x)
    expect(IX_TAG).toHaveProperty("WithdrawInsuranceAsset");
    expect(IX_TAG.WithdrawInsuranceAsset).toBe(57);
    // v17 gaps include the removed v12.x range 14-18, 20-23 etc.
    expect(fixture.gaps).toContain(31);
  });

  it("stake tags and layout match percolator-stake", () => {
    const fixture = loadJson<{
      stake_pool_size: number;
      live_tags: Array<{ name: string; tag: number }>;
      removed_tags: number[];
      layout: {
        reserved_start: number;
        offsets: Record<string, number>;
      };
    }>("stake-parity.json");

    const sdkTags: Record<string, number> = {
      InitPool: STAKE_IX.InitPool,
      Deposit: STAKE_IX.Deposit,
      Withdraw: STAKE_IX.Withdraw,
      FlushToInsurance: STAKE_IX.FlushToInsurance,
      UpdateConfig: STAKE_IX.UpdateConfig,
      ReturnInsurance: STAKE_IX.ReturnInsurance,
      AccrueFees: STAKE_IX.AccrueFees,
      InitTradingPool: STAKE_IX.InitTradingPool,
      AdminSetHwmConfig: STAKE_IX.AdminSetHwmConfig,
      AdminSetTrancheConfig: STAKE_IX.AdminSetTrancheConfig,
      DepositJunior: STAKE_IX.DepositJunior,
      SetMarketResolved: STAKE_IX.SetMarketResolved,
      // GH#375: the fifteen below were missing from this map, from the committed
      // spec, and from `removed_tags` — which actively asserted 5-9 were REMOVED.
      // All fifteen are live in percolator-stake and always have been (identical
      // at 474079f, d0c6ecb and main): they are the admin-transfer,
      // cooldown-governance, insurance-authority and fee-policy surface.
      // STAKE_IX already carried every one — only this curated subset and the spec
      // disagreed, and they agreed with each OTHER, so nothing ever flagged it.
      ProposeAdmin: STAKE_IX.ProposeAdmin,
      AcceptAdmin: STAKE_IX.AcceptAdmin,
      ProposeCooldownIncrease: STAKE_IX.ProposeCooldownIncrease,
      CommitCooldownIncrease: STAKE_IX.CommitCooldownIncrease,
      CancelCooldownIncrease: STAKE_IX.CancelCooldownIncrease,
      BindInsuranceAuthority: STAKE_IX.BindInsuranceAuthority,
      RotateInsuranceAuthority: STAKE_IX.RotateInsuranceAuthority,
      BurnAssetAdmin: STAKE_IX.BurnAssetAdmin,
      RotateInsuranceOperator: STAKE_IX.RotateInsuranceOperator,
      RecoverFlushedInsurance: STAKE_IX.RecoverFlushedInsurance,
      // Tag 24 is `AdminResolveMarket` in the PROGRAM. In STAKE_IX that name is a
      // deprecated percolator-vault alias for tag 9, and the tag-24 entry is
      // `AdminResolveMarketCpi` — so this pair is deliberately not name-matched.
      AdminResolveMarket: STAKE_IX.AdminResolveMarketCpi,
      AdminUpdateFeeSplit: STAKE_IX.AdminUpdateFeeSplit,
      AdminUpdateMaintenanceFeePerSlot: STAKE_IX.AdminUpdateMaintenanceFeePerSlot,
      AdminUpdateBackingFeePolicy: STAKE_IX.AdminUpdateBackingFeePolicy,
      AdminUpdateTradeFeePolicy: STAKE_IX.AdminUpdateTradeFeePolicy,
      // F-9 (percolator-stake #301 @ f9b9190). HAND-DERIVED into the spec — see
      // specs/stake-parity.HAND-DERIVED.md.
      RecoverTerminalInsurance: STAKE_IX.RecoverTerminalInsurance,
      AdminCloseSlab: STAKE_IX.AdminCloseSlab,
    };

    // The fixture mirrors percolator-stake SOURCE (scripts/update-parity-fixtures.mjs
    // runs `cargo run --bin sdk_parity_fixtures` against the sibling repo's default
    // branch), NOT the deployed program. main is d0c6ecb / v4, so it reads 408.
    expect(STAKE_POOL_SIZE_V4).toBe(fixture.stake_pool_size);
    // Pin the DEPLOYED layout separately, as a literal, so it stays guarded even
    // though the fixture has moved ahead of chain.
    expect(STAKE_POOL_SIZE_V3).toBe(392);
    // v2 StakePool: pending_admin [u8;32] added at offset 288; _reserved shifts to 320.
    // All absolute offsets += 32 vs v1 (reserved_start was 288 in v1, now 320 in v2/v3).
    expect(fixture.layout.reserved_start).toBe(320);
    expect(fixture.layout.offsets.market_resolved).toBe(329);  // 320 + 9
    expect(fixture.layout.offsets.hwm_enabled).toBe(330);      // 320 + 10
    expect(fixture.layout.offsets.hwm_floor_bps).toBe(331);    // 320 + 11
    expect(fixture.layout.offsets.epoch_high_water_tvl).toBe(336); // 320 + 16
    expect(fixture.layout.offsets.hwm_last_epoch).toBe(344);   // 320 + 24
    expect(fixture.layout.offsets.tranche_enabled).toBe(352);  // 320 + 32
    expect(fixture.layout.offsets.junior_balance).toBe(353);   // 320 + 33
    expect(fixture.layout.offsets.junior_total_lp).toBe(361);  // 320 + 41
    expect(fixture.layout.offsets.junior_fee_mult_bps).toBe(369); // 320 + 49
    // v3 (H-1 re-review fix): total_recovered_from_wrapper (u64) appended at the
    // struct TAIL, offset 384 — outside _reserved (which stays fixed at [320..384]),
    // NOT reserved_start-relative like the fields above.
    expect(fixture.layout.offsets.total_recovered_from_wrapper).toBe(384);

    for (const entry of fixture.live_tags) {
      expect(sdkTags[entry.name]).toBe(entry.tag);
    }
    // Reverse direction: every SDK-mapped tag must be in the spec. Without this, dropping a tag
    // from the spec (or the program) went unnoticed — the loop above only walks the spec.
    const specByName = new Map(fixture.live_tags.map((t) => [t.name, t.tag]));
    for (const [name, tag] of Object.entries(sdkTags)) {
      expect(specByName.get(name), `SDK tag ${name}=${tag} missing from stake-parity.json`).toBe(tag);
    }

    // GH#375: was [5, 6, 7, 8, 9, 11, 17]. Tags 5-9 are ProposeAdmin,
    // AcceptAdmin and the three cooldown-governance instructions, live in
    // every ref. Only 11 and 17 are genuinely unallocated.
    expect(fixture.removed_tags).toEqual([11, 17]);
  });

  it("PositionNft layout matches percolator-nft", () => {
    const fixture = loadJson<{
      position_nft_len: number;
      offsets: Record<string, number>;
    }>("nft-parity.json");

    expect(POSITION_NFT_STATE_LEN).toBe(fixture.position_nft_len);
    expect(fixture.offsets.portfolio_account).toBe(10);
    expect(fixture.offsets.nft_mint).toBe(42);
    expect(fixture.offsets.asset_index).toBe(74);
    expect(fixture.offsets.position_owner_at_mint).toBe(127);
    // #375: the field at 167 is `last_holder`, not `reserved`.
    // percolator-nft#138 renamed `_reserved` -> `last_holder` IN PLACE — same
    // offset, same 199-byte total (then) — so nothing broke and nothing flagged it. The
    // nft parity target could not run to catch it (no fixture binary until
    // percolator-nft#188), and this assertion was pinning the stale name.
    expect(fixture.offsets.last_holder).toBe(167);
    expect(fixture.offsets.reserved).toBeUndefined();
    // S1-2 (percolator-nft 95dcece): v3 appends the portfolio incarnation; every earlier offset is unchanged.
    expect(fixture.position_nft_len).toBe(239);
    expect(fixture.offsets.portfolio_market_group).toBe(199);
    expect(fixture.offsets.portfolio_id_at_mint).toBe(231);
  });

  describe("matcher", () => {
    type MatcherParityFixture = {
      constants: {
        MATCHER_MAGIC_hex: string;
        MATCHER_ABI_VERSION: number;
        MATCHER_KIND_PASSIVE: number;
        MATCHER_KIND_VAMM: number;
        MATCHER_VERSION: number;
      };
      sizes: {
        MATCHER_CONTEXT_LEN: number;
        MATCHER_RETURN_LEN: number;
        MATCHER_CALL_LEN: number;
        INIT_CTX_LEN: number;
        CTX_VAMM_OFFSET: number;
        CTX_VAMM_LEN: number;
        CTX_RETURN_OFFSET: number;
        MatcherCtx_size: number;
      };
      self_checks: Record<string, boolean>;
    };

    it("magic, sizes, and self-checks match percolator-match", () => {
      const fixture = loadJson<MatcherParityFixture>("matcher-parity.json");

      // All fixture self-checks must pass (they're Rust compile-time assertions).
      for (const [name, ok] of Object.entries(fixture.self_checks)) {
        expect(ok, `fixture self-check ${name}`).toBe(true);
      }

      // MATCHER_MAGIC / VAMM_MAGIC: both SDK names point to the same constant.
      // The fixture stores it as a hex string — parse and compare.
      const fixtureMagic = BigInt(fixture.constants.MATCHER_MAGIC_hex);
      expect(VAMM_MAGIC).toBe(fixtureMagic);
      expect(MATCHER_MAGIC).toBe(fixtureMagic);

      // Layout size constants.
      expect(MATCHER_CONTEXT_LEN).toBe(fixture.sizes.MATCHER_CONTEXT_LEN);
      expect(MATCHER_RETURN_LEN).toBe(fixture.sizes.MATCHER_RETURN_LEN);
      expect(MATCHER_CALL_LEN).toBe(fixture.sizes.MATCHER_CALL_LEN);
      expect(INIT_CTX_LEN).toBe(fixture.sizes.INIT_CTX_LEN);
      expect(CTX_VAMM_OFFSET).toBe(fixture.sizes.CTX_VAMM_OFFSET);
      expect(CTX_VAMM_LEN).toBe(fixture.sizes.CTX_VAMM_LEN);
      expect(CTX_RETURN_OFFSET).toBe(fixture.sizes.CTX_RETURN_OFFSET);
    });
  });
});
