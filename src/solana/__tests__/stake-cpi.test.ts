/**
 * E2E CPI Integration Tests — percolator-stake SDK
 *
 * Verifies the full stake lifecycle at the instruction-building level:
 * InitPool → Deposit → Withdraw → FlushToInsurance → Admin CPI forwarding
 *
 * These tests validate that:
 * 1. Instructions are built with correct account ordering, signer/writable flags
 * 2. The CPI flow from stake → percolator produces correct account specs
 * 3. PDA seeds chain correctly across the full lifecycle
 * 4. Encoded instruction data matches expected byte layouts
 *
 * NOTE: This runs in a mocked environment (no real Solana validator).
 * For on-chain devnet tests, see tests/t*-stake*.ts.
 */

// getStakeProgramId() refuses to guess the network (it resolves a fund-custody
// program address), so a suite that derives PDAs without passing an explicit
// programId must declare which network it runs against. These tests execute in
// Node, where process.env is available — this is exactly the "configured
// environment" the throw asks for, not a workaround for it. The throw itself is
// covered by test/drift-check.test.ts.
process.env.NETWORK ??= 'devnet';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PublicKey, Keypair, SystemProgram, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';

import {
  STAKE_PROGRAM_ID,
  STAKE_IX,
  deriveStakePool,
  deriveStakeVaultAuth,
  deriveDepositPda,
  encodeStakeInitPool,
  encodeStakeDeposit,
  STAKE_PROGRAM_IDS,
  encodeStakeAdminUpdateFeeSplit,
  encodeStakeAdminUpdateMaintenanceFeePerSlot,
  encodeStakeAdminUpdateBackingFeePolicy,
  encodeStakeAdminUpdateTradeFeePolicy,
  stakeGroupAProxyAccounts,
  stakeGroupBProxyAccounts,
  adminUpdateFeeSplitAccounts,
  adminUpdateMaintenanceFeePerSlotAccounts,
  adminUpdateBackingFeePolicyAccounts,
  adminUpdateTradeFeePolicyAccounts,
  encodeStakeWithdraw,
  encodeStakeFlushToInsurance,
  encodeStakeUpdateConfig,
  encodeStakeTransferAdmin,
  encodeStakeAdminSetOracleAuthority,
  encodeStakeAdminSetRiskThreshold,
  encodeStakeAdminSetMaintenanceFee,
  encodeStakeAdminResolveMarket,
  encodeStakeAdminWithdrawInsurance,
  encodeStakeReturnInsurance,
  encodeStakeAdminSetInsurancePolicy,
  encodeStakeAccrueFees,
  encodeStakeInitTradingPool,
  encodeStakeAdminSetHwmConfig,
  encodeStakeAdminSetTrancheConfig,
  encodeStakeDepositJunior,
  encodeStakeSetMarketResolved,
  encodeStakeBindInsuranceAuthority,
  encodeStakeRotateInsuranceAuthority,
  encodeStakeBurnAssetAdmin,
  encodeStakeRotateInsuranceOperator,
  encodeStakeRecoverFlushedInsurance,
  encodeStakeAdminResolveMarketCpi,
  initPoolAccounts,
  depositAccounts,
  withdrawAccounts,
  flushToInsuranceAccounts,
  adminResolveMarketCpiAccounts,
  getStakeProgramId,
} from '../stake.js';
import {
  encodeUpdateFeeSplit,
  encodeUpdateMaintenanceFeePerSlot,
  encodeUpdateTradeFeePolicy,
} from '../../abi/instructions.js';

// ── Uint8Array read helpers (replaces Buffer.readBigUInt64LE / readUInt16LE) ─
function readU64LE(buf: Uint8Array, offset: number): bigint {
  const dv = new DataView(buf.buffer, buf.byteOffset + offset, 8);
  return dv.getBigUint64(0, /* littleEndian= */ true);
}
function readU16LE(buf: Uint8Array, offset: number): number {
  const dv = new DataView(buf.buffer, buf.byteOffset + offset, 2);
  return dv.getUint16(0, /* littleEndian= */ true);
}


// ═══════════════════════════════════════════════════════════════
// Test fixtures — simulate a realistic deployment scenario
// ═══════════════════════════════════════════════════════════════

const PERCOLATOR_PROGRAM = new PublicKey('EXsr2Tfz8ntWYP3vgCStdknFBoafvJQugJKAh4nFdo8f');
const admin = Keypair.generate();
const user = Keypair.generate();
const slab = Keypair.generate();
const collateralMint = Keypair.generate().publicKey;
const wrapperVault = Keypair.generate().publicKey;

// Derive all PDAs for the lifecycle
const [pool, poolBump] = deriveStakePool(slab.publicKey);
const [vaultAuth, vaultAuthBump] = deriveStakeVaultAuth(pool);
const [depositPda, depositPdaBump] = deriveDepositPda(pool, user.publicKey);

// Simulated token accounts
const userCollateralAta = Keypair.generate().publicKey;
const userLpAta = Keypair.generate().publicKey;
const lpMint = Keypair.generate().publicKey;
const vault = Keypair.generate().publicKey;

// ═══════════════════════════════════════════════════════════════
// E2E CPI Lifecycle Tests
// ═══════════════════════════════════════════════════════════════

describe('Stake CPI Integration — Full Lifecycle', () => {
  describe('Phase 1: Pool Initialization', () => {
    it('initPool instruction has correct account count and order', () => {
      const keys = initPoolAccounts({
        admin: admin.publicKey,
        slab: slab.publicKey,
        pool,
        lpMint,
        vault,
        vaultAuth,
        collateralMint,
        percolatorProgram: PERCOLATOR_PROGRAM,
      });

      // 11 accounts: admin, slab, pool, lpMint, vault, vaultAuth, collateralMint,
      //              percolatorProgram, tokenProgram, systemProgram, rent
      expect(keys).toHaveLength(11);

      // Account 0: admin — must be signer + writable (pays rent)
      expect(keys[0].pubkey.equals(admin.publicKey)).toBe(true);
      expect(keys[0].isSigner).toBe(true);
      expect(keys[0].isWritable).toBe(true);

      // Account 1: slab — writable (InitPool CPIs UpdateAuthority which writes the slab)
      expect(keys[1].pubkey.equals(slab.publicKey)).toBe(true);
      expect(keys[1].isSigner).toBe(false);
      expect(keys[1].isWritable).toBe(true);

      // Account 2: pool PDA — writable (created in this ix)
      expect(keys[2].pubkey.equals(pool)).toBe(true);
      expect(keys[2].isWritable).toBe(true);

      // Account 3: LP mint — writable (created)
      expect(keys[3].isWritable).toBe(true);

      // Account 4: vault — writable (created)
      expect(keys[4].isWritable).toBe(true);

      // Account 5: vault authority — read-only PDA
      expect(keys[5].pubkey.equals(vaultAuth)).toBe(true);
      expect(keys[5].isWritable).toBe(false);

      // Account 6: collateral mint — read-only
      expect(keys[6].isWritable).toBe(false);

      // Accounts 7-10: programs and sysvars — all read-only
      expect(keys[7].pubkey.equals(PERCOLATOR_PROGRAM)).toBe(true);
      expect(keys[8].pubkey.equals(TOKEN_PROGRAM_ID)).toBe(true);
      expect(keys[9].pubkey.equals(SystemProgram.programId)).toBe(true);
      expect(keys[10].pubkey.equals(SYSVAR_RENT_PUBKEY)).toBe(true);
    });

    it('initPool data encodes tag 0 + cooldown + cap', () => {
      const data = encodeStakeInitPool(300n, 10_000_000n);
      expect(data[0]).toBe(STAKE_IX.InitPool);
      expect(readU64LE(data, 1)).toBe(300n);
      expect(readU64LE(data, 9)).toBe(10_000_000n);
      expect(data.length).toBe(17); // 1 tag + 8 cooldown + 8 cap
    });
  });

  describe('Phase 2: User Deposit', () => {
    it('deposit instruction has correct account count and flags', () => {
      const keys = depositAccounts({
        user: user.publicKey,
        pool,
        userCollateralAta,
        vault,
        lpMint,
        userLpAta,
        vaultAuth,
        depositPda,
        slab: slab.publicKey,
      });

      // 12 accounts (#290: pool.slab appended at index 11)
      expect(keys).toHaveLength(12);
      expect(keys[11].pubkey.equals(slab.publicKey)).toBe(true);
      expect(keys[11].isWritable).toBe(false);

      // Account 0: user — signer (signs the transfer) AND writable: it pays the deposit-PDA rent
      // (stake 0f88ff1 create_or_adopt_pda), so a read-only user fails PrivilegeEscalation when it is not the fee payer.
      expect(keys[0].pubkey.equals(user.publicKey)).toBe(true);
      expect(keys[0].isSigner).toBe(true);
      expect(keys[0].isWritable).toBe(true);

      // Account 1: pool — writable (updates total_deposited)
      expect(keys[1].pubkey.equals(pool)).toBe(true);
      expect(keys[1].isWritable).toBe(true);

      // Accounts 2-5: token accounts — all writable
      expect(keys[2].isWritable).toBe(true); // userCollateralAta
      expect(keys[3].isWritable).toBe(true); // vault
      expect(keys[4].isWritable).toBe(true); // lpMint (mints LP tokens)
      expect(keys[5].isWritable).toBe(true); // userLpAta

      // Account 6: vault authority — read-only (signer via PDA)
      expect(keys[6].pubkey.equals(vaultAuth)).toBe(true);
      expect(keys[6].isWritable).toBe(false);

      // Account 7: deposit PDA — writable (created/updated)
      expect(keys[7].pubkey.equals(depositPda)).toBe(true);
      expect(keys[7].isWritable).toBe(true);

      // Account 8-10: programs
      expect(keys[8].pubkey.equals(TOKEN_PROGRAM_ID)).toBe(true);
      expect(keys[9].pubkey.equals(SYSVAR_CLOCK_PUBKEY)).toBe(true);
      expect(keys[10].pubkey.equals(SystemProgram.programId)).toBe(true);
    });

    it('deposit data encodes tag 1 + u64 amount', () => {
      const amount = 5_000_000n;
      const data = encodeStakeDeposit(amount);
      expect(data[0]).toBe(STAKE_IX.Deposit);
      expect(readU64LE(data, 1)).toBe(amount);
      expect(data.length).toBe(9); // 1 tag + 8 amount
    });
  });

  describe('Phase 3: User Withdraw', () => {
    it('withdraw instruction accounts in correct order', () => {
      const keys = withdrawAccounts({
        user: user.publicKey,
        pool,
        userLpAta,
        lpMint,
        vault,
        userCollateralAta,
        vaultAuth,
        depositPda,
        slab: slab.publicKey,
      });

      // 11 accounts (no systemProgram — deposit PDA already exists; #290 pool.slab at 10)
      expect(keys).toHaveLength(11);
      expect(keys[10].pubkey.equals(slab.publicKey)).toBe(true);

      // Account 0: user — signer
      expect(keys[0].pubkey.equals(user.publicKey)).toBe(true);
      expect(keys[0].isSigner).toBe(true);

      // Account 1: pool — writable (updates total_deposited)
      expect(keys[1].pubkey.equals(pool)).toBe(true);
      expect(keys[1].isWritable).toBe(true);

      // Accounts 2-5: token accounts — all writable
      expect(keys[2].isWritable).toBe(true); // userLpAta (burned from)
      expect(keys[3].isWritable).toBe(true); // lpMint (burn supply)
      expect(keys[4].isWritable).toBe(true); // vault (transfer out)
      expect(keys[5].isWritable).toBe(true); // userCollateralAta (transfer to)

      // Account 6: vault authority — read-only
      expect(keys[6].pubkey.equals(vaultAuth)).toBe(true);
      expect(keys[6].isWritable).toBe(false);

      // Account 7: deposit PDA — writable (updated for cooldown)
      expect(keys[7].pubkey.equals(depositPda)).toBe(true);
      expect(keys[7].isWritable).toBe(true);
    });

    it('withdraw data encodes tag 2 + u64 lpAmount', () => {
      const lpAmount = 2_500_000n;
      const data = encodeStakeWithdraw(lpAmount);
      expect(data[0]).toBe(STAKE_IX.Withdraw);
      expect(readU64LE(data, 1)).toBe(lpAmount);
      expect(data.length).toBe(9);
    });
  });

  describe('Phase 4: FlushToInsurance (CPI from stake → percolator)', () => {
    it('flushToInsurance accounts include CPI targets', () => {
      const keys = flushToInsuranceAccounts({
        caller: admin.publicKey,
        pool,
        vault,
        vaultAuth,
        slab: slab.publicKey,
        wrapperVault,
        percolatorProgram: PERCOLATOR_PROGRAM,
      });

      // 8 accounts
      expect(keys).toHaveLength(8);

      // Account 0: caller — signer (permissioned flush)
      expect(keys[0].pubkey.equals(admin.publicKey)).toBe(true);
      expect(keys[0].isSigner).toBe(true);

      // Account 1: pool — writable (update flush accounting)
      expect(keys[1].pubkey.equals(pool)).toBe(true);
      expect(keys[1].isWritable).toBe(true);

      // Account 2: vault — writable (source of CPI transfer)
      expect(keys[2].pubkey.equals(vault)).toBe(true);
      expect(keys[2].isWritable).toBe(true);

      // Account 3: vault authority — read-only (PDA signer for CPI)
      expect(keys[3].pubkey.equals(vaultAuth)).toBe(true);
      expect(keys[3].isWritable).toBe(false);

      // Account 4: slab — writable (CPI target: percolator slab account)
      expect(keys[4].pubkey.equals(slab.publicKey)).toBe(true);
      expect(keys[4].isWritable).toBe(true);

      // Account 5: wrapper vault — writable (CPI target: receives tokens)
      expect(keys[5].pubkey.equals(wrapperVault)).toBe(true);
      expect(keys[5].isWritable).toBe(true);

      // Account 6: percolator program — the CPI target program
      expect(keys[6].pubkey.equals(PERCOLATOR_PROGRAM)).toBe(true);
      expect(keys[6].isWritable).toBe(false);

      // Account 7: token program
      expect(keys[7].pubkey.equals(TOKEN_PROGRAM_ID)).toBe(true);
    });

    it('flushToInsurance (tag 3) is refused on the deployed v5 stake (DeprecatedV5): the encoder throws', () => {
      expect(() => encodeStakeFlushToInsurance(1_000_000n)).toThrow(/tag 3.*DeprecatedV5/);
    });

    it('vault authority PDA chains correctly for CPI signing', () => {
      // The vault authority is derived from pool, which is derived from slab.
      // This chain must be deterministic for the CPI to work on-chain.
      const [pool2] = deriveStakePool(slab.publicKey);
      const [vaultAuth2] = deriveStakeVaultAuth(pool2);

      // Same slab → same pool → same vault authority
      expect(pool2.equals(pool)).toBe(true);
      expect(vaultAuth2.equals(vaultAuth)).toBe(true);

      // Different slab → different chain
      const otherSlab = Keypair.generate();
      const [otherPool] = deriveStakePool(otherSlab.publicKey);
      const [otherVaultAuth] = deriveStakeVaultAuth(otherPool);
      expect(otherPool.equals(pool)).toBe(false);
      expect(otherVaultAuth.equals(vaultAuth)).toBe(false);
    });
  });

  describe('Phase 5: Admin CPI Forwarding', () => {
    it('AdminSetOracleAuthority rejects removed stake tag 6', () => {
      const newAuth = Keypair.generate().publicKey;
      expect(() => encodeStakeAdminSetOracleAuthority(newAuth)).toThrow(/tag 6/i);
    });

    it('AdminSetRiskThreshold rejects removed stake tag 7', () => {
      const bigThreshold = (1n << 96n) + 42n; // exercises high word
      expect(() => encodeStakeAdminSetRiskThreshold(bigThreshold)).toThrow(/tag 7/i);
    });

    it('AdminSetMaintenanceFee rejects removed stake tag 8', () => {
      expect(() => encodeStakeAdminSetMaintenanceFee(500n)).toThrow(/tag 8/i);
    });

    it('AdminResolveMarket rejects removed stake tag 9', () => {
      expect(() => encodeStakeAdminResolveMarket()).toThrow(/tag 9/i);
    });

    it('ReturnInsurance is the live tag 10 path', () => {
      const data = encodeStakeReturnInsurance(777_000n);
      expect(data[0]).toBe(STAKE_IX.ReturnInsurance);
      expect(readU64LE(data, 1)).toBe(777_000n);
      expect(data.length).toBe(9);
    });

    it('AdminWithdrawInsurance remains a deprecated alias for ReturnInsurance', () => {
      const data = encodeStakeAdminWithdrawInsurance(777_000n);
      expect(data[0]).toBe(STAKE_IX.AdminWithdrawInsurance);
      expect(readU64LE(data, 1)).toBe(777_000n);
      expect(data.length).toBe(9);
    });

    it('AdminSetInsurancePolicy rejects removed stake tag 11', () => {
      const authority = Keypair.generate().publicKey;
      expect(() => encodeStakeAdminSetInsurancePolicy(authority, 100_000n, 500, 100n)).toThrow(/tag 11/i);
    });

    it('TransferAdmin rejects removed stake tag 5', () => {
      expect(() => encodeStakeTransferAdmin()).toThrow(/tag 5/i);
    });

    it('UpdateConfig encodes optional fields correctly', () => {
      // Both set
      const both = encodeStakeUpdateConfig(300n, 10_000_000n);
      expect(both[0]).toBe(STAKE_IX.UpdateConfig);
      expect(both[1]).toBe(1); // has_cooldown
      expect(readU64LE(both, 2)).toBe(300n);
      expect(both[10]).toBe(1); // has_cap
      expect(readU64LE(both, 11)).toBe(10_000_000n);

      // Only cooldown
      const cooldownOnly = encodeStakeUpdateConfig(200n, undefined);
      expect(cooldownOnly[1]).toBe(1);
      expect(readU64LE(cooldownOnly, 2)).toBe(200n);
      expect(cooldownOnly[10]).toBe(0);
      expect(readU64LE(cooldownOnly, 11)).toBe(0n);

      // Only cap
      const capOnly = encodeStakeUpdateConfig(undefined, 500n);
      expect(capOnly[1]).toBe(0);
      expect(readU64LE(capOnly, 2)).toBe(0n);
      expect(capOnly[10]).toBe(1);
      expect(readU64LE(capOnly, 11)).toBe(500n);

      // Neither
      const neither = encodeStakeUpdateConfig(undefined, undefined);
      expect(neither[1]).toBe(0);
      expect(neither[10]).toBe(0);
    });

    it('SetMarketResolved — tag 18, live on the adopted percolator-stake lineage', () => {
      const data = encodeStakeSetMarketResolved();
      expect(data.length).toBe(1);
      expect(data[0]).toBe(18);
    });
  });
});

// ═══════════════════════════════════════════════════════════════
// PDA Chain Integrity Tests
// ═══════════════════════════════════════════════════════════════

describe('Stake PDA Chain — Multi-Market Isolation', () => {
  it('each slab produces an isolated PDA chain', () => {
    const slabs = Array.from({ length: 5 }, () => Keypair.generate().publicKey);
    const chains = slabs.map((s) => {
      const [p] = deriveStakePool(s);
      const [va] = deriveStakeVaultAuth(p);
      const [dp] = deriveDepositPda(p, user.publicKey);
      return { pool: p, vaultAuth: va, depositPda: dp };
    });

    // All pools are unique
    const poolSet = new Set(chains.map((c) => c.pool.toBase58()));
    expect(poolSet.size).toBe(5);

    // All vault authorities are unique
    const vaSet = new Set(chains.map((c) => c.vaultAuth.toBase58()));
    expect(vaSet.size).toBe(5);

    // All deposit PDAs are unique
    const dpSet = new Set(chains.map((c) => c.depositPda.toBase58()));
    expect(dpSet.size).toBe(5);
  });

  it('same slab + different users → unique deposit PDAs, same pool', () => {
    const [sharedPool] = deriveStakePool(slab.publicKey);
    const users = Array.from({ length: 10 }, () => Keypair.generate().publicKey);
    const depositPdas = users.map((u) => deriveDepositPda(sharedPool, u)[0].toBase58());

    const uniquePdas = new Set(depositPdas);
    expect(uniquePdas.size).toBe(10);
  });

  it('deposit PDA determinism — same inputs always produce same output', () => {
    for (let i = 0; i < 100; i++) {
      const [dp] = deriveDepositPda(pool, user.publicKey);
      expect(dp.equals(depositPda)).toBe(true);
    }
  });
});

// ═══════════════════════════════════════════════════════════════
// Instruction Tag Consistency
// ═══════════════════════════════════════════════════════════════

describe('Stake Instruction Tags — No Gaps or Conflicts (ADOPTED percolator-stake lineage)', () => {
  it('tags match the adopted lineage mapping, including tombstones and aliases', () => {
    const tags = Object.values(STAKE_IX);
    // BindInsuranceAuthority MOVED to 19 (no longer collides with AdminSetTrancheConfig
    // at 15). ReturnInsurance and AdminWithdrawInsurance both map to 10 (alias).
    // TransferAdmin/AdminSetOracleAuthority/AdminSetRiskThreshold/AdminSetMaintenanceFee/
    // AdminResolveMarket are deprecated aliases for the REPURPOSED tags 5-9
    // (ProposeAdmin/AcceptAdmin/ProposeCooldownIncrease/CommitCooldownIncrease/
    // CancelCooldownIncrease) — still in STAKE_IX for reference, so tags 5-9 each
    // appear twice (the live name + the deprecated alias).
    expect(tags).toContain(0);
    expect(tags).toContain(1);
    expect(tags).toContain(15); // AdminSetTrancheConfig
    expect(tags).toContain(19); // BindInsuranceAuthority (moved from 15)
    expect(tags.filter(t => t === 15).length).toBe(1); // AdminSetTrancheConfig only — no longer aliased
    expect(tags.filter(t => t === 19).length).toBe(1); // BindInsuranceAuthority only
    expect(tags.filter(t => t === 10).length).toBe(2); // ReturnInsurance + AdminWithdrawInsurance alias
    expect(tags.filter(t => t === 5).length).toBe(2);  // ProposeAdmin + TransferAdmin alias
    expect(tags.filter(t => t === 6).length).toBe(2);  // AcceptAdmin + AdminSetOracleAuthority alias
    expect(tags.filter(t => t === 7).length).toBe(2);  // ProposeCooldownIncrease + AdminSetRiskThreshold alias
    expect(tags.filter(t => t === 8).length).toBe(2);  // CommitCooldownIncrease + AdminSetMaintenanceFee alias
    expect(tags.filter(t => t === 9).length).toBe(2);  // CancelCooldownIncrease + AdminResolveMarket alias
    expect(tags).toContain(12); // AccrueFees
    expect(tags).toContain(13); // InitTradingPool
    expect(tags).toContain(14); // AdminSetHwmConfig
    expect(tags).toContain(16); // DepositJunior
    expect(tags).toContain(18); // SetMarketResolved
    expect(tags).toContain(20); // RotateInsuranceAuthority
    expect(tags).toContain(21); // BurnAssetAdmin
    expect(tags).toContain(22); // RotateInsuranceOperator
    expect(tags).toContain(23); // RecoverFlushedInsurance
    expect(tags).toContain(24); // AdminResolveMarketCpi
    expect(tags.filter(t => t === 24).length).toBe(1); // AdminResolveMarketCpi only — does not collide with the tag-9 AdminResolveMarket alias
  });

  it('live encoders produce the correct tag byte and deprecated (repurposed-tag) encoders throw', () => {
    // These encoders are live on the adopted percolator-stake lineage
    const liveTagMap: [number, Uint8Array][] = [
      [STAKE_IX.InitPool, encodeStakeInitPool(0n, 0n)],
      [STAKE_IX.Deposit, encodeStakeDeposit(0n)],
      [STAKE_IX.Withdraw, encodeStakeWithdraw(0n)],
      [STAKE_IX.UpdateConfig, encodeStakeUpdateConfig()],
      [STAKE_IX.ReturnInsurance, encodeStakeReturnInsurance(0n)],
      [STAKE_IX.AdminWithdrawInsurance, encodeStakeAdminWithdrawInsurance(0n)],
      [STAKE_IX.AccrueFees, encodeStakeAccrueFees()],
      [STAKE_IX.InitTradingPool, encodeStakeInitTradingPool(0n, 0n)],
      [STAKE_IX.AdminSetHwmConfig, encodeStakeAdminSetHwmConfig(false, 0)],
      [STAKE_IX.AdminSetTrancheConfig, encodeStakeAdminSetTrancheConfig(0)],
      [STAKE_IX.DepositJunior, encodeStakeDepositJunior(0n)],
      [STAKE_IX.SetMarketResolved, encodeStakeSetMarketResolved()],
      [STAKE_IX.BindInsuranceAuthority, encodeStakeBindInsuranceAuthority()],
      [STAKE_IX.RotateInsuranceAuthority, encodeStakeRotateInsuranceAuthority()],
      [STAKE_IX.BurnAssetAdmin, encodeStakeBurnAssetAdmin()],
      [STAKE_IX.RotateInsuranceOperator, encodeStakeRotateInsuranceOperator()],
      [STAKE_IX.AdminResolveMarketCpi, encodeStakeAdminResolveMarketCpi()],
    ];

    for (const [expectedTag, data] of liveTagMap) {
      expect(data[0]).toBe(expectedTag);
    }

    // BindInsuranceAuthority is now at tag 19, distinct from AdminSetTrancheConfig (15)
    expect(STAKE_IX.BindInsuranceAuthority).toBe(19);
    expect(STAKE_IX.AdminSetTrancheConfig).toBe(15);

    // Repurposed-tag encoders (old percolator-vault semantics) must throw
    expect(() => encodeStakeTransferAdmin()).toThrow(/tag 5/i);
    expect(() => encodeStakeAdminSetOracleAuthority(PublicKey.default)).toThrow(/tag 6/i);
    expect(() => encodeStakeAdminSetRiskThreshold(0n)).toThrow(/tag 7/i);
    expect(() => encodeStakeAdminSetMaintenanceFee(0n)).toThrow(/tag 8/i);
    expect(() => encodeStakeAdminResolveMarket()).toThrow(/tag 9/i);
    expect(() => encodeStakeAdminSetInsurancePolicy(PublicKey.default, 0n, 0, 0n)).toThrow(/tag 11/i);
    // v5-deprecated tags (stake 53f5480 processor.rs:432 / :464 refuse them with DeprecatedV5 = 34)
    expect(() => encodeStakeFlushToInsurance(0n)).toThrow(/tag 3.*DeprecatedV5/);
    expect(() => encodeStakeRecoverFlushedInsurance(0n)).toThrow(/tag 23.*DeprecatedV5/);
  });
});

// ═══════════════════════════════════════════════════════════════
// v17 fee-collection-split CPI proxies (stake tags 25-28)
// percolator-stake feat/adopt-stake-lineage-plus-n7@474079f
//
// Byte layouts verified against src/instruction.rs's `unpack` arms, which
// length-check `rest` exactly (6 / 16 / 6 / 8) and reject anything else.
// ═══════════════════════════════════════════════════════════════

describe('fee-split CPI proxies (stake tags 25-28)', () => {
  const slab = Keypair.generate().publicKey;
  const admin = Keypair.generate().publicKey;
  const percolatorProgram = Keypair.generate().publicKey;
  const [poolPda] = deriveStakePool(slab, STAKE_PROGRAM_ID);
  const [vaultAuth] = deriveStakeVaultAuth(poolPda, STAKE_PROGRAM_ID);

  it('tag numbers match the stake program dispatch table', () => {
    expect(STAKE_IX.AdminUpdateFeeSplit).toBe(25);
    expect(STAKE_IX.AdminUpdateMaintenanceFeePerSlot).toBe(26);
    expect(STAKE_IX.AdminUpdateBackingFeePolicy).toBe(27);
    expect(STAKE_IX.AdminUpdateTradeFeePolicy).toBe(28);
  });

  // tag 25 -> wrapper 86. Wire: tag(1) + u16 x3 = 7 bytes (rest.len() == 6).
  it('encodeStakeAdminUpdateFeeSplit is 7 bytes, u16 x3 LE in creator/lp/insurance order', () => {
    const data = encodeStakeAdminUpdateFeeSplit(1600, 4800, 1600);
    expect(data.length).toBe(7);
    expect(data[0]).toBe(STAKE_IX.AdminUpdateFeeSplit);
    expect(data[0]).toBe(25);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    expect(dv.getUint16(1, true)).toBe(1600); // creator_share_bps
    expect(dv.getUint16(3, true)).toBe(4800); // lp_share_bps
    expect(dv.getUint16(5, true)).toBe(1600); // insurance_share_bps
  });

  it('encodeStakeAdminUpdateFeeSplit preserves field order with distinct values', () => {
    const data = encodeStakeAdminUpdateFeeSplit(0x1111, 0x2222, 0x3333);
    expect(Array.from(data.subarray(1, 7))).toEqual([0x11, 0x11, 0x22, 0x22, 0x33, 0x33]);
  });

  // v18 FLAG (v16-migration, integration a9318945): wrapper tag 86
  // (UpdateFeeSplit) grew an appended `authority_epoch(u64)` field
  // (W4-AE-EXTEND CAS). Per WRAPPER_SYNC_LOCKED_WIRE.md's consumer note,
  // `stake src/cpi.rs` needs a coordinated update for the tags it forwards —
  // but percolator-stake is a SEPARATE repo/program, out of scope for this
  // SDK-only branch (no on-chain program edits here). Until stake's cpi.rs
  // is migrated in lockstep, `encodeStakeAdminUpdateFeeSplit` (this SDK's
  // CPI-proxy encoder, targeting the CURRENTLY DEPLOYED stake program) and
  // `encodeUpdateFeeSplit` (the wrapper-direct v18 encoder) are NO LONGER
  // byte-identical — only their shared creator/lp/insurance prefix is.
  it('stake tag 25 shares its creator/lp/insurance prefix with wrapper tag 86 (payloads now diverge at the v18 authority_epoch tail)', () => {
    const stakeData = encodeStakeAdminUpdateFeeSplit(1600, 4800, 1600);
    const wrapperData = encodeUpdateFeeSplit({
      creatorShareBps: 1600,
      lpShareBps: 4800,
      insuranceShareBps: 1600,
      authorityEpoch: 0n,
    });
    // Shared prefix: creator_share_bps/lp_share_bps/insurance_share_bps (6 bytes after the tag).
    expect(Array.from(stakeData.subarray(1))).toEqual(Array.from(wrapperData.subarray(1, 7)));
    // The wrapper payload is now longer (15 bytes vs the stake proxy's 7) —
    // pin this divergence so nobody "fixes" it back to a false byte-identity
    // assumption without also migrating stake's cpi.rs.
    expect(stakeData.length).toBe(7);
    expect(wrapperData.length).toBe(15);
  });

  // tag 26 -> wrapper 88. Wire: tag(1) + u128 = 17 bytes (rest.len() == 16).
  // ⚠ u128 NOT u64 — instruction.rs rejects rest.len() != 16 outright.
  it('encodeStakeAdminUpdateMaintenanceFeePerSlot is 17 bytes (u128, NOT u64)', () => {
    const data = encodeStakeAdminUpdateMaintenanceFeePerSlot(1_000_000n);
    expect(data.length).toBe(17);
    expect(data[0]).toBe(STAKE_IX.AdminUpdateMaintenanceFeePerSlot);
    expect(data[0]).toBe(26);
    expect(Array.from(data.subarray(1, 17))).toEqual([64, 66, 15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('encodeStakeAdminUpdateMaintenanceFeePerSlot carries values above u64::MAX', () => {
    const big = (1n << 100n) + 5n;
    const data = encodeStakeAdminUpdateMaintenanceFeePerSlot(big);
    expect(data.length).toBe(17);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    expect(dv.getBigUint64(1, true)).toBe(5n);
    expect(dv.getBigUint64(9, true)).toBe(1n << 36n);
  });

  it('stake tag 26 payload is byte-identical to wrapper tag 88 payload', () => {
    const stakeData = encodeStakeAdminUpdateMaintenanceFeePerSlot(1_000_000n);
    const wrapperData = encodeUpdateMaintenanceFeePerSlot({ maintenanceFeePerSlot: 1_000_000n });
    expect(Array.from(stakeData.subarray(1))).toEqual(Array.from(wrapperData.subarray(1)));
  });

  // tag 27 -> wrapper 51. Wire: tag(1) + u16 x3 = 7 bytes (rest.len() == 6).
  it('encodeStakeAdminUpdateBackingFeePolicy is 7 bytes, domain/fee/insurance order', () => {
    const data = encodeStakeAdminUpdateBackingFeePolicy(1, 30, 5000);
    expect(data.length).toBe(7);
    expect(data[0]).toBe(STAKE_IX.AdminUpdateBackingFeePolicy);
    expect(data[0]).toBe(27);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    expect(dv.getUint16(1, true)).toBe(1);    // domain
    expect(dv.getUint16(3, true)).toBe(30);   // fee_bps
    expect(dv.getUint16(5, true)).toBe(5000); // insurance_share_bps
  });

  // tag 28 -> wrapper 55. Wire: tag(1) + u64 = 9 bytes (rest.len() == 8).
  // ⚠ Type asymmetry with tag 26: wrapper 55 decodes read_u64, wrapper 88 read_u128.
  it('encodeStakeAdminUpdateTradeFeePolicy is 9 bytes (u64, NOT u128)', () => {
    const data = encodeStakeAdminUpdateTradeFeePolicy(30n);
    expect(data.length).toBe(9);
    expect(data[0]).toBe(STAKE_IX.AdminUpdateTradeFeePolicy);
    expect(data[0]).toBe(28);
    expect(Array.from(data.subarray(1, 9))).toEqual([30, 0, 0, 0, 0, 0, 0, 0]);
  });

  // v18 FLAG (v16-migration, integration a9318945): wrapper tag 55
  // (UpdateTradeFeePolicy) grew an appended `policy_sequence(u64)` field
  // (TB-2b replay-nonce binding). Same out-of-scope-stake-cpi caveat as tag
  // 25/86 above — see that test's comment.
  it('stake tag 28 shares its trade_fee_base_bps prefix with wrapper tag 55 (payloads now diverge at the v18 policy_sequence tail)', () => {
    const stakeData = encodeStakeAdminUpdateTradeFeePolicy(30n);
    const wrapperData = encodeUpdateTradeFeePolicy({ tradeFeeBaseBps: 30n, policySequence: 0n });
    // Shared prefix: trade_fee_base_bps (8 bytes after the tag).
    expect(Array.from(stakeData.subarray(1))).toEqual(Array.from(wrapperData.subarray(1, 9)));
    expect(stakeData.length).toBe(9);
    expect(wrapperData.length).toBe(17);
  });

  // GROUP A (25, 26): pool PDA is the marketauth and SIGNS via invoke_signed.
  it('GROUP A accounts: [admin(signer), poolPda, slab(writable), percolatorProgram]', () => {
    const keys = stakeGroupAProxyAccounts({ admin, poolPda, slab, percolatorProgram });
    expect(keys.length).toBe(4);
    expect(keys[0]).toEqual({ pubkey: admin, isSigner: true, isWritable: false });
    expect(keys[1]).toEqual({ pubkey: poolPda, isSigner: false, isWritable: false });
    expect(keys[2]).toEqual({ pubkey: slab, isSigner: false, isWritable: true });
    expect(keys[3]).toEqual({ pubkey: percolatorProgram, isSigner: false, isWritable: false });
  });

  it('GROUP A layout is identical to AdminResolveMarketCpi (tag 24)', () => {
    const groupA = stakeGroupAProxyAccounts({ admin, poolPda, slab, percolatorProgram });
    const tag24 = adminResolveMarketCpiAccounts({ admin, poolPda, slab, percolatorProgram });
    expect(groupA).toEqual(tag24);
  });

  // GROUP B (27, 28): vault_auth is the insurance_authority and signs; the pool
  // PDA sits at index 1 purely to derive/verify it, and does NOT sign.
  it('GROUP B accounts: [admin(signer), poolPda, vaultAuth, slab(writable), percolatorProgram]', () => {
    const keys = stakeGroupBProxyAccounts({ admin, poolPda, vaultAuth, slab, percolatorProgram });
    expect(keys.length).toBe(5);
    expect(keys[0]).toEqual({ pubkey: admin, isSigner: true, isWritable: false });
    expect(keys[1]).toEqual({ pubkey: poolPda, isSigner: false, isWritable: false });
    expect(keys[2]).toEqual({ pubkey: vaultAuth, isSigner: false, isWritable: false });
    expect(keys[3]).toEqual({ pubkey: slab, isSigner: false, isWritable: true });
    expect(keys[4]).toEqual({ pubkey: percolatorProgram, isSigner: false, isWritable: false });
  });

  it('GROUP B has exactly one signer (admin); the PDAs sign via invoke_signed, not as tx keys', () => {
    const keys = stakeGroupBProxyAccounts({ admin, poolPda, vaultAuth, slab, percolatorProgram });
    expect(keys.filter((k) => k.isSigner).length).toBe(1);
    expect(keys.filter((k) => k.isSigner)[0].pubkey).toEqual(admin);
  });

  // The aliases must not drift from the shared builders they point at.
  it('per-tag account aliases resolve to the right group builder', () => {
    expect(adminUpdateFeeSplitAccounts).toBe(stakeGroupAProxyAccounts);
    expect(adminUpdateMaintenanceFeePerSlotAccounts).toBe(stakeGroupAProxyAccounts);
    expect(adminUpdateBackingFeePolicyAccounts).toBe(stakeGroupBProxyAccounts);
    expect(adminUpdateTradeFeePolicyAccounts).toBe(stakeGroupBProxyAccounts);
  });

  // The canonical devnet stake program id is the wrapper's pin for tag 87.
  // A mismatch here is exactly what wrapper Custom(55) StakePoolOwnerMismatch
  // reports, so the SDK constant must match the pinned value.
  it('devnet stake program id matches the wrapper pin used by tag 87', () => {
    expect(STAKE_PROGRAM_IDS.devnet).toBe('7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V'); // v2.2 fresh wrapper pin (percolator-prog devnet/v22-fresh-ids 81ed7fdf)
  });
});

// ═══════════════════════════════════════════════════════════════
// Full account-meta, u64 and PDA-seed pins against the stake program
// ═══════════════════════════════════════════════════════════════
//
// Mutation report sdk-stake-cpi-mutation-score-20261122 found that the spot
// checks above miss 20/40 single-edit mutants of src/solana/stake.ts: account
// swaps between same-flag token accounts (withdraw vault <-> user collateral
// reverses the transfer), isSigner flips, u32-truncated amounts, removed u64
// range guards and any change to a PDA seed. The pins below compare the WHOLE
// {pubkey,isSigner,isWritable}[] list, encode amounts above 2^32 and at the u64
// edges, and restate each PDA seed list literally.
//
// Account order and seeds are copied from percolator-stake
// `fix/v22-stake-310-313-combined` @ a58219b (the base of the open v2.2 stake
// PRs #346-#353), read with `git show a58219b:<file>`:
//   InitPool  accounts  src/instruction.rs:83-95,   parsed src/processor.rs:576-586
//   Deposit   accounts  src/instruction.rs:117-131 (+[11] :132), parsed src/processor.rs:889-901
//   Withdraw  accounts  src/instruction.rs:162-175 (+[10] :176), parsed src/processor.rs:1407-1420
//             withdraw[0] is pinned read-only: instruction.rs:163 says [signer, writable], but only
//             the v5 FIRST_LOSS refresh (14 accounts, processor.rs:1600-1608) needs it writable;
//             the legacy <=11-account list checks only is_signer (processor.rs:1426).
//   amount    u64 LE    src/instruction.rs:874 (Deposit), :915 (Withdraw)
//   stake_pool    seeds src/state.rs:1796  [b"stake_pool", slab]         (signs: src/processor.rs:713)
//   vault_auth    seeds src/state.rs:1802  [b"vault_auth", pool]         (signs: src/processor.rs:761)
//   stake_deposit seeds src/state.rs:1808  [b"stake_deposit", pool, user] (creates: src/processor.rs:1326-1330)
//
// Fixture keys are distinct deterministic bytes, so a swapped or substituted
// account can never compare equal by accident.

describe('Stake builders — full account-meta pins vs percolator-stake a58219b', () => {
  const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
  const K = {
    admin: k(1), user: k(2), slab: k(3), pool: k(4), lpMint: k(5), vault: k(6),
    vaultAuth: k(7), collateralMint: k(8), perc: k(9), userCollateralAta: k(10),
    userLpAta: k(11), depositPda: k(12),
  };
  const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

  it('initPoolAccounts: 11 metas in instruction.rs:83-95 order with exact flags', () => {
    const keys = initPoolAccounts({
      admin: K.admin, slab: K.slab, pool: K.pool, lpMint: K.lpMint, vault: K.vault,
      vaultAuth: K.vaultAuth, collateralMint: K.collateralMint, percolatorProgram: K.perc,
    });
    expect(keys).toEqual([
      meta(K.admin, true, true),                         //  0 [signer, writable] admin (pays rent)
      meta(K.slab, false, true),                         //  1 [writable] slab (marketauth handoff CPI)
      meta(K.pool, false, true),                         //  2 [writable] pool PDA
      meta(K.lpMint, false, true),                       //  3 [writable] LP mint
      meta(K.vault, false, true),                        //  4 [writable] vault token account
      meta(K.vaultAuth, false, false),                   //  5 [] vault authority PDA
      meta(K.collateralMint, false, false),              //  6 [] collateral mint
      meta(K.perc, false, false),                        //  7 [] percolator program
      meta(TOKEN_PROGRAM_ID, false, false),              //  8 [] token program
      meta(SystemProgram.programId, false, false),       //  9 [] system program
      meta(SYSVAR_RENT_PUBKEY, false, false),            // 10 [] rent sysvar
    ]);
  });

  it('depositAccounts: 12 metas in instruction.rs:117-132 order with exact flags', () => {
    const keys = depositAccounts({
      user: K.user, pool: K.pool, userCollateralAta: K.userCollateralAta, vault: K.vault,
      lpMint: K.lpMint, userLpAta: K.userLpAta, vaultAuth: K.vaultAuth, depositPda: K.depositPda, slab: K.slab,
    });
    expect(keys).toEqual([
      meta(K.user, true, true),                          //  0 [signer, writable] user (deposit-PDA rent payer)
      meta(K.pool, false, true),                         //  1 [writable] pool PDA
      meta(K.userCollateralAta, false, true),            //  2 [writable] user collateral (SOURCE)
      meta(K.vault, false, true),                        //  3 [writable] pool vault (DESTINATION)
      meta(K.lpMint, false, true),                       //  4 [writable] LP mint
      meta(K.userLpAta, false, true),                    //  5 [writable] user LP account (receives LP)
      meta(K.vaultAuth, false, false),                   //  6 [] vault authority PDA (mint authority)
      meta(K.depositPda, false, true),                   //  7 [writable] deposit PDA
      meta(TOKEN_PROGRAM_ID, false, false),              //  8 [] token program
      meta(SYSVAR_CLOCK_PUBKEY, false, false),           //  9 [] clock sysvar
      meta(SystemProgram.programId, false, false),       // 10 [] system program
      meta(K.slab, false, false),                        // 11 [] wrapper market (#290; writable only on v5 FIRST_LOSS)
    ]);
  });

  it('withdrawAccounts: 11 metas in instruction.rs:162-176 order; vault[4] is the SOURCE, user collateral[5] the DESTINATION; omitting slab throws (GH#425)', () => {
    const args = {
      user: K.user, pool: K.pool, userLpAta: K.userLpAta, lpMint: K.lpMint, vault: K.vault,
      userCollateralAta: K.userCollateralAta, vaultAuth: K.vaultAuth, depositPda: K.depositPda,
    };
    const expected10 = [
      meta(K.user, true, false),                         //  0 [signer] user (writable only on the v5 14-account list)
      meta(K.pool, false, true),                         //  1 [writable] pool PDA
      meta(K.userLpAta, false, true),                    //  2 [writable] user LP account (burned)
      meta(K.lpMint, false, true),                       //  3 [writable] LP mint
      meta(K.vault, false, true),                        //  4 [writable] pool vault (SOURCE of collateral)
      meta(K.userCollateralAta, false, true),            //  5 [writable] user collateral (DESTINATION)
      meta(K.vaultAuth, false, false),                   //  6 [] vault authority PDA (transfer authority)
      meta(K.depositPda, false, true),                   //  7 [writable] deposit PDA
      meta(TOKEN_PROGRAM_ID, false, false),              //  8 [] token program
      meta(SYSVAR_CLOCK_PUBKEY, false, false),           //  9 [] clock sysvar
    ];
    // On this (non-v5) 11-account list, live, resolved AND CloseSlab-tombstoned markets all take
    // the slab at [10] on a58219b:
    // a tombstone there is accepted (slab_is_closed_tombstone, processor.rs:1586 / :3371, GH#309).
    expect(withdrawAccounts({ ...args, slab: K.slab })).toEqual([
      ...expected10,
      meta(K.slab, false, false),                        // 10 [] wrapper market (#290 / GH#309 / GH#315)
    ]);
    // GH#425: with `slab` omitted the builder throws, because a 10-meta list is never a valid
    // withdraw. On a58219b a mode-0 pool refuses it with NotEnoughAccountKeys
    // (processor.rs:1627 -> book_terminal_surplus_before_pricing :3141, refusal :3164-3166, GH#315;
    // FIRST_LOSS already earlier at :1604), tombstoned market or not; only pool_mode != 0 pools
    // return early there (:3147).
    expect(() => withdrawAccounts(args as Parameters<typeof withdrawAccounts>[0])).toThrow(/withdrawAccounts: slab \(pool\.slab/);
  });
});

describe('Stake amount encoding — u64 LE at the edges (instruction.rs:874, :915)', () => {
  const U32_MAX = 0xFFFF_FFFFn;
  const U64_MAX = 0xFFFF_FFFF_FFFF_FFFFn;
  const cases: Array<[string, (v: bigint | number) => Uint8Array, number]> = [
    ['encodeStakeDeposit', encodeStakeDeposit, STAKE_IX.Deposit],
    ['encodeStakeWithdraw', encodeStakeWithdraw, STAKE_IX.Withdraw],
  ];

  for (const [name, encode, tag] of cases) {
    it(`${name} keeps every bit at 2^32, 2^32+1, 2^40+7 and 2^64-1`, () => {
      for (const v of [1n << 32n, (1n << 32n) + 1n, (1n << 40n) + 7n, U64_MAX]) {
        const d = encode(v);
        expect(d.length).toBe(9);
        expect(d[0]).toBe(tag);
        expect(readU64LE(d, 1)).toBe(v);
      }
      // Literal bytes for 2^32 and 2^64-1, independent of the read helper.
      expect(Array.from(encode(1n << 32n).subarray(1))).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);
      expect(Array.from(encode(U64_MAX).subarray(1))).toEqual([255, 255, 255, 255, 255, 255, 255, 255]);
      expect(readU64LE(encode(U32_MAX), 1)).toBe(U32_MAX);
    });

    it(`${name} refuses 2^64 and -1 instead of wrapping mod 2^64`, () => {
      expect(() => encode(1n << 64n)).toThrow(/u64Le: value exceeds u64 max/);
      expect(() => encode(2 ** 53)).toThrow(/exceeds Number.MAX_SAFE_INTEGER/);
      expect(() => encode(-1n)).toThrow(/u64Le: value must be non-negative, got -1$/);
      expect(() => encode(-1)).toThrow(/u64Le: value must be non-negative, got -1$/);
    });
  }
});

describe('Stake PDAs — literal seed lists from percolator-stake a58219b src/state.rs:1795-1811', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const P = STAKE_PROGRAM_ID;
  const slabKey = new PublicKey(new Uint8Array(32).fill(3));
  const poolKey = new PublicKey(new Uint8Array(32).fill(4));
  const userKey = new PublicKey(new Uint8Array(32).fill(2));

  // The no-programId calls below pin the DEFAULT (getStakeProgramId() -> devnet constant). Pin the
  // env they resolve through, so an ambient STAKE_PROGRAM_ID / NEXT_PUBLIC_DEFAULT_NETWORK on the
  // runner cannot redirect them (STAKE_PROGRAM_ID=<v1 vault> failed all three before this).
  beforeEach(() => {
    vi.stubEnv('STAKE_PROGRAM_ID', undefined);
    vi.stubEnv('PERCOLATOR_SDK_ALLOW_PROGRAM_OVERRIDE', undefined);
    vi.stubEnv('NEXT_PUBLIC_DEFAULT_NETWORK', undefined);
    vi.stubEnv('NETWORK', 'devnet');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('the default stake program id under the pinned env is the devnet constant', () => {
    expect(getStakeProgramId().equals(P)).toBe(true);
    expect(P.toBase58()).toBe(STAKE_PROGRAM_IDS.devnet);
  });

  it('deriveStakePool = find_program_address([b"stake_pool", slab]) (state.rs:1796)', () => {
    const [want, bump] = PublicKey.findProgramAddressSync([enc('stake_pool'), slabKey.toBytes()], P);
    expect(deriveStakePool(slabKey, P)).toEqual([want, bump]);
    expect(deriveStakePool(slabKey)[0].equals(want)).toBe(true);
  });

  it('deriveStakeVaultAuth = find_program_address([b"vault_auth", pool]) (state.rs:1802)', () => {
    const [want, bump] = PublicKey.findProgramAddressSync([enc('vault_auth'), poolKey.toBytes()], P);
    expect(deriveStakeVaultAuth(poolKey, P)).toEqual([want, bump]);
    expect(deriveStakeVaultAuth(poolKey)[0].equals(want)).toBe(true);
  });

  it('deriveDepositPda = find_program_address([b"stake_deposit", pool, user]) — pool BEFORE user (state.rs:1808)', () => {
    const [want, bump] = PublicKey.findProgramAddressSync(
      [enc('stake_deposit'), poolKey.toBytes(), userKey.toBytes()], P);
    expect(deriveDepositPda(poolKey, userKey, P)).toEqual([want, bump]);
    expect(deriveDepositPda(poolKey, userKey)[0].equals(want)).toBe(true);
    // The reversed order is a different address, so the pin above is order-sensitive.
    const [swapped] = PublicKey.findProgramAddressSync(
      [enc('stake_deposit'), userKey.toBytes(), poolKey.toBytes()], P);
    expect(swapped.equals(want)).toBe(false);
  });
});
