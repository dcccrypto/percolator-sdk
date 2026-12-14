/**
 * Client for Companions.BetaGate (percolator_betagate.so): instruction builders + account parsers, and the two helpers that
 * turn the launcher's `initLauncher` / `launchMarket` into their gated forms (launcher hook = beta-gate/launcher-gate-hook.patch).
 * Account orders and layouts mirror Companions/BetaGate.lean (CfgOff, PermitOff, CapIx).
 */
import { PublicKey, TransactionInstruction, AccountMeta } from "@solana/web3.js";

const w = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: true });
const r = (pubkey: PublicKey, isSigner = false): AccountMeta => ({ pubkey, isSigner, isWritable: false });
const SYSTEM = new PublicKey("11111111111111111111111111111111");

export const GATE_CFG_SIZE = 192;
export const PERMIT_SIZE = 96;
export const PERMIT_SEED = Buffer.from("bgpm");
/** (128 + 96) * 3480 * 2: the rent-exempt minimum the program requires for a 96 B permit. */
export const PERMIT_RENT = 1_559_040n;
export const GERR = {
  notAuthority: 920, permitMissing: 921, permitRevoked: 922, limitReached: 923, capOi: 924, capIm: 925, capMove: 926,
  capStaleness: 927, capTradeFee: 928, badParams: 929, badLauncher: 930, mktMismatch: 931, cfgMismatch: 932, badPermitAcct: 933, badRent: 934,
} as const;
/** launcher error added by the gate hook (Variants/GateLauncher) */
export const LERR_GATE_MISMATCH = 918;

export function derivePermit(gate: PublicKey, cfg: PublicKey, creator: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([PERMIT_SEED, cfg.toBuffer(), creator.toBuffer()], gate);
}

export interface Caps {
  maxOiCap: bigint; minImBps: bigint; maxMoveBpsCap: bigint; maxStalenessCap: bigint; maxMarketsPerCreator: bigint; maxTradeFeeBps: bigint;
}
function writeCaps(d: Buffer, c: Caps) {
  [c.maxOiCap, c.minImBps, c.maxMoveBpsCap, c.maxStalenessCap, c.maxMarketsPerCreator, c.maxTradeFeeBps].forEach((v, i) => d.writeBigUInt64LE(v, 8 + 8 * i));
}

export function initGate(gp: PublicKey, a: { cfg: PublicKey; authority: PublicKey; launcher: PublicKey; percolator: PublicKey; caps: Caps; open: boolean }) {
  const d = Buffer.alloc(64); d.writeUInt8(0, 0); writeCaps(d, a.caps); d.writeUInt8(a.open ? 1 : 0, 56);
  return new TransactionInstruction({ programId: gp, keys: [w(a.cfg, true), r(a.authority), r(a.launcher), r(a.percolator)], data: d });
}
export function grantPermit(gp: PublicKey, a: { cfg: PublicKey; authority: PublicKey; permit: PublicKey; creator: PublicKey; payer: PublicKey; bump: number; rentLamports?: bigint }) {
  const d = Buffer.alloc(16); d.writeUInt8(1, 0); d.writeUInt8(a.bump, 1); d.writeBigUInt64LE(a.rentLamports ?? PERMIT_RENT, 8);
  return new TransactionInstruction({ programId: gp, keys: [w(a.cfg), r(a.authority, true), w(a.permit), r(a.creator), w(a.payer, true), r(SYSTEM)], data: d });
}
export function revokePermit(gp: PublicKey, a: { cfg: PublicKey; authority: PublicKey; permit: PublicKey }) {
  return new TransactionInstruction({ programId: gp, keys: [r(a.cfg), r(a.authority, true), w(a.permit)], data: Buffer.from([2]) });
}
export function setCaps(gp: PublicKey, a: { cfg: PublicKey; authority: PublicKey; caps: Caps }) {
  const d = Buffer.alloc(56); d.writeUInt8(3, 0); writeCaps(d, a.caps);
  return new TransactionInstruction({ programId: gp, keys: [w(a.cfg), r(a.authority, true)], data: d });
}
export function setOpen(gp: PublicKey, a: { cfg: PublicKey; authority: PublicKey; open: boolean | number }) {
  return new TransactionInstruction({ programId: gp, keys: [w(a.cfg), r(a.authority, true)], data: Buffer.from([4, typeof a.open === "number" ? a.open : a.open ? 1 : 0]) });
}
export function renounce(gp: PublicKey, a: { cfg: PublicKey; authority: PublicKey }) {
  return new TransactionInstruction({ programId: gp, keys: [w(a.cfg), r(a.authority, true)], data: Buffer.from([5]) });
}
/** Raw RecordLaunch. Normally only the launcher sends it by CPI; direct use is for the forged-caller refusal rows. */
export function recordLaunch(gp: PublicKey, a: { cfg: PublicKey; permit: PublicKey; launcherSig: PublicKey; sigIsSigner: boolean; record: PublicKey; market: PublicKey }) {
  return new TransactionInstruction({ programId: gp, keys: [r(a.cfg), w(a.permit), r(a.launcherSig, a.sigIsSigner), r(a.record), r(a.market)], data: Buffer.from([6]) });
}

/** `initLauncher` extended with the gate pin = the GateCfg account key at ix data 144..176 (zero/absent = no gate).
 *  v3 (data 184 B) already reserves the slot; the v2 base (144 B) is extended to 176 B. */
export function withGatePin(ix: TransactionInstruction, gateCfg: PublicKey): TransactionInstruction {
  let data: Buffer;
  if (ix.data.length === 144) data = Buffer.concat([ix.data, gateCfg.toBuffer()]);
  else if (ix.data.length >= 176) { data = Buffer.from(ix.data); gateCfg.toBuffer().copy(data, 144); }
  else throw new Error(`withGatePin: unexpected InitLauncher data length ${ix.data.length}`);
  return new TransactionInstruction({ programId: ix.programId, keys: ix.keys, data });
}
/** `launchMarket` extended with the gate accounts `9. gateProg, 10. gateCfg, 11. permit (W)`. */
export function withGate(ix: TransactionInstruction, a: { gateProg: PublicKey; gateCfg: PublicKey; permit: PublicKey }): TransactionInstruction {
  return new TransactionInstruction({ programId: ix.programId, data: ix.data, keys: [...ix.keys, r(a.gateProg), r(a.gateCfg), w(a.permit)] });
}

const u64 = (b: Buffer, o: number) => b.readBigUInt64LE(o);
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));
export function parseGateCfg(b: Buffer) {
  if (b.length !== GATE_CFG_SIZE || b.readUInt32LE(0) !== 0x54414742) throw new Error("not a GateCfg");
  return { version: b[4], open: b[5], authority: pk(b, 8), launcher: pk(b, 40), percolator: pk(b, 72),
    caps: { maxOiCap: u64(b, 104), minImBps: u64(b, 112), maxMoveBpsCap: u64(b, 120), maxStalenessCap: u64(b, 128), maxMarketsPerCreator: u64(b, 136), maxTradeFeeBps: u64(b, 144) } as Caps,
    permitsGranted: u64(b, 152) };
}
export function parsePermit(b: Buffer) {
  if (b.length !== PERMIT_SIZE || b.readUInt32LE(0) !== 0x4d504742) throw new Error("not a CreatorPermit");
  return { bump: b[4], revoked: b[5], cfg: pk(b, 8), creator: pk(b, 40), marketsLaunched: u64(b, 72), grantSlot: u64(b, 80), lastLaunchSlot: u64(b, 88) };
}
