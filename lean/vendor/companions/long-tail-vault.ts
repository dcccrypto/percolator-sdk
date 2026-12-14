/**
 * Client for Companions.LongTailVault (long_tail_vault.so): instruction builders, cfg / share-account parsers and the pure
 * waterfall model (same formulas as the Lean `Nat` model in Companions/LongTailVault.lean) used by the e2e to predict outcomes.
 * Account orders / data layouts mirror the op table in the Lean file header and `CfgOff` / `ShOff`.
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);

export const LTV_CFG_SIZE = 320;
export const SHARE_SIZE = 128;
export const LTV_SEED = Buffer.from("pltv");
export const DEAD_SHARES = 1000n;
export const MIN_COOLDOWN = 150n;
export const LERR = {
  progMismatch: 1040, bindMismatch: 1041, badPda: 1042, badParams: 1043, unauthorized: 1044, impaired: 1045, outsideClosed: 1046,
  juniorCover: 1047, notFresh: 1048, cooldown: 1049, noRequest: 1050, pendingRequest: 1051, noShares: 1052, ioMismatch: 1053,
  minJunior: 1054, badToken: 1055, zeroShares: 1056, genesis: 1057,
} as const;

export function deriveLtvPda(program: PublicKey, cfg: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([LTV_SEED, cfg.toBuffer()], program);
}

export function initVault(program: PublicKey, a: {
  cfg: PublicKey; payer: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey;
  riskProgram: PublicKey; riskCfg: PublicKey; ltvPda: PublicKey; bump: number; allowOutside: boolean;
  cooldown: bigint; floorBps: bigint; minJunior: bigint; juniorOwner: PublicKey; cfgSigns?: boolean;
}) {
  const d = Buffer.alloc(64); d.writeUInt8(0, 0); d.writeUInt8(a.bump, 1); d.writeUInt8(a.allowOutside ? 1 : 0, 2);
  u64(d, 8, a.cooldown); u64(d, 16, a.floorBps); u64(d, 24, a.minJunior); a.juniorOwner.toBuffer().copy(d, 32);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg, a.cfgSigns ?? true), r(a.payer, true), r(a.percolator), r(a.dex), r(a.market), r(a.lpPortfolio), r(a.riskProgram), r(a.riskCfg), r(a.ltvPda),
  ] });
}

export interface CoreAccts { percolator: PublicKey; dex: PublicKey; lpPortfolio: PublicKey; mint: PublicKey; vault: PublicKey; tokenProgram: PublicKey }

export function depositSenior(program: PublicKey, a: CoreAccts & { cfg: PublicKey; holder: PublicKey; holderSigns?: boolean; depositor: PublicKey; depositorTok: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(1, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), w(a.holder, a.holderSigns ?? false), r(a.depositor, true), w(a.depositorTok), r(a.percolator), w(a.dex), w(a.lpPortfolio), r(a.mint), w(a.vault), r(a.tokenProgram),
  ] });
}

export function depositJunior(program: PublicKey, a: CoreAccts & { cfg: PublicKey; juniorOwner: PublicKey; tok: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(2, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), r(a.juniorOwner, true), w(a.tok), r(a.percolator), w(a.dex), w(a.lpPortfolio), r(a.mint), w(a.vault), r(a.tokenProgram),
  ] });
}

export function requestRedeem(program: PublicKey, a: { cfg: PublicKey; holder: PublicKey; owner: PublicKey; lpPortfolio: PublicKey; shares: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(3, 0); u64(d, 8, a.shares);
  return new TransactionInstruction({ programId: program, data: d, keys: [w(a.cfg), w(a.holder), r(a.owner, true), r(a.lpPortfolio)] });
}

export function cancelRedeem(program: PublicKey, a: { cfg: PublicKey; holder: PublicKey; owner: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([4]), keys: [r(a.cfg), w(a.holder), r(a.owner, true)] });
}

export interface OutAccts extends CoreAccts { cfg: PublicKey; ltvPda: PublicKey; riskProgram: PublicKey; riskCfg: PublicKey; rcPda: PublicKey; market: PublicKey; destTok: PublicKey }

export function execRedeem(program: PublicKey, a: OutAccts & { holder: PublicKey; owner: PublicKey }) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([5]), keys: [
    w(a.cfg), w(a.holder), r(a.owner, true), r(a.ltvPda), r(a.riskProgram), r(a.riskCfg), r(a.rcPda), r(a.percolator), w(a.dex), w(a.lpPortfolio),
    w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), r(a.market),
  ] });
}

export function withdrawJunior(program: PublicKey, a: OutAccts & { juniorOwner: PublicKey; amount: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(6, 0); u64(d, 8, a.amount);
  return new TransactionInstruction({ programId: program, data: d, keys: [
    w(a.cfg), r(a.juniorOwner, true), r(a.ltvPda), r(a.riskProgram), r(a.riskCfg), r(a.rcPda), r(a.percolator), w(a.dex), w(a.lpPortfolio),
    w(a.destTok), r(a.mint), w(a.vault), r(a.tokenProgram), r(a.market),
  ] });
}

export interface LtvCfg {
  bump: number; allowOutside: number; version: number; percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey;
  riskProgram: PublicKey; riskCfg: PublicKey; juniorOwner: PublicKey; marketId: bigint; cooldown: bigint; floorBps: bigint; minJunior: bigint;
  seniorClaim: bigint; shares: bigint; juniorNet: bigint; cumSeniorPaid: bigint; cumJuniorPaid: bigint;
}
export function parseLtvCfg(b: Buffer): LtvCfg {
  if (b.length !== LTV_CFG_SIZE || b.readUInt32LE(0) !== 0x56544c50) throw new Error("not an LtvCfg");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32)); const q = (o: number) => b.readBigUInt64LE(o);
  return { bump: b.readUInt8(4), allowOutside: b.readUInt8(5), version: b.readUInt8(6), percolator: pk(8), dex: pk(40), market: pk(72), lpPortfolio: pk(104),
    riskProgram: pk(136), riskCfg: pk(168), juniorOwner: pk(200), marketId: q(232), cooldown: q(240), floorBps: q(248), minJunior: q(256),
    seniorClaim: q(264), shares: q(272), juniorNet: q(280), cumSeniorPaid: q(304), cumJuniorPaid: q(312) };
}

export interface ShareAcct { cfg: PublicKey; owner: PublicKey; shares: bigint; reqShares: bigint; reqSlot: bigint; reqValue: bigint }
export function parseShare(b: Buffer): ShareAcct {
  if (b.length !== SHARE_SIZE || b.readUInt32LE(0) !== 0x48534c50) throw new Error("not a ShareAcct");
  const pk = (o: number) => new PublicKey(b.subarray(o, o + 32)); const q = (o: number) => b.readBigUInt64LE(o);
  return { cfg: pk(8), owner: pk(40), shares: q(72), reqShares: q(80), reqSlot: q(88), reqValue: q(96) };
}

// ---------------- pure model (mirrors the Lean `Nat` model; used to PREDICT, the chain decides) ----------------
const min = (a: bigint, b: bigint) => (a < b ? a : b);
export const seniorVal = (v: bigint, c: bigint) => min(v, c);
export const juniorVal = (v: bigint, c: bigint) => v - min(v, c);
export const depShares = (x: bigint, s: bigint, c: bigint) => (s === 0n ? x : (x * s) / c);
export const payoutOf = (sh: bigint, v: bigint, c: bigint, s: bigint) => (sh * min(v, c)) / s;
export const claimOf = (sh: bigint, c: bigint, s: bigint) => (sh * c) / s;
export const floorReq = (c: bigint, fl: bigint) => (c * fl + 9999n) / 10000n;
