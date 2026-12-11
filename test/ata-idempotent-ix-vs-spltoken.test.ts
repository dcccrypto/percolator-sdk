/**
 * Differential: createAssociatedTokenAccountIdempotentInstruction in src/solana/spl-token-lite.ts vs
 * the real @solana/spl-token@0.4.14 (devDependency), full TransactionInstruction.
 *
 * The SDK prepends this ix to creator-fee claims (buildClaimCreatorFeeToPayeeIxsV22) and LP seed
 * deposits (buildLaunchBundleV22). A wrong key order or flag there makes the ATA program refuse,
 * so the claim or deposit never lands.
 *
 * Per seeded case: programId, key count, key order, each pubkey's bytes and signer/writable flags,
 * data bytes. The compiled legacy and v0 message bytes are a redundant cross-check on every payer == owner
 * case and every 8th other case (web3.js ORs merged metas and forces the fee payer to a writable signer,
 * so the compiled header hides payer/owner flag errors; the ix view catches those). Cases span
 * Token / Token-2022 / default / random token program ids, on-curve wallet, off-curve PDA and
 * random owners (wallet pool asserted on-curve, PDA pool off-curve), payer == owner, and default / explicit / custom associatedTokenProgramId.
 *
 * test/spl-token-lite-fuzz-diff.test.ts already diffs the bare ix view on its ATA cases; this file
 * adds the compiled-message bytes, payer == owner, and the two SDK call sites above.
 *
 * Default: 200 seeded cases (< 1 s). SDK_HEAVY=1: the full 2,000.
 */
import { describe, it, expect } from "vitest";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import * as lite from "../src/solana/spl-token-lite.js";
import { buildClaimCreatorFeeToPayeeIxsV22 } from "../src/solana/creator-fee-payee-v22.js";
import { buildLaunchBundleV22 } from "../src/solana/v22.js";
import { IX_TAG_V22 } from "../src/abi/v22-wire.js";
import type { MarketV22 } from "../src/solana/v22.js";
import { deriveInsuranceLpMint } from "../src/solana/pda.js";

const HEAVY = process.env.SDK_HEAVY === "1";
const N = HEAVY ? 2_000 : 200;
const SEED = 0x1d3a2611;

/** mulberry32: deterministic so a failure reproduces. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(SEED);
const bytes = (n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(rand() * 256)));
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const randKey = () => new PublicKey(bytes(32));
/** Fixed on-curve (wallet-like) key: the first 32-byte fill from `b` up that is on the curve. */
function wallet(b: number): PublicKey {
  for (let x = b; ; x = (x + 1) & 0xff) {
    const key = new PublicKey(Buffer.alloc(32, x));
    if (PublicKey.isOnCurve(key.toBuffer())) return key;
  }
}
const BLOCKHASH = new PublicKey(Buffer.alloc(32, 7)).toBase58();

type Ix = { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] };
/** Full ix view: every byte and flag, nothing normalized away. */
function ixView(ix: Ix) {
  return {
    programId: ix.programId.toBuffer().toString("hex"),
    dataIsBuffer: Buffer.isBuffer(ix.data),
    data: Buffer.from(ix.data).toString("hex"),
    keys: ix.keys.map((k) => `${k.pubkey.toBuffer().toString("hex")}:${k.isSigner ? "s" : "-"}${k.isWritable ? "w" : "-"}`),
  };
}
/** Compiled legacy and v0 message bytes with `payer` as fee payer. */
function compiled(ix: TransactionInstruction, payer: PublicKey) {
  const legacy = new Transaction({ feePayer: payer, recentBlockhash: BLOCKHASH }).add(ix).compileMessage().serialize();
  const v0 = new TransactionMessage({ payerKey: payer, recentBlockhash: BLOCKHASH, instructions: [ix] }).compileToV0Message().serialize();
  return { legacy: Buffer.from(legacy).toString("hex"), v0: Buffer.from(v0).toString("hex") };
}

describe("createAssociatedTokenAccountIdempotentInstruction: lite vs @solana/spl-token (full ix)", () => {
  it("program ids the ix defaults to are the same bytes", () => {
    expect(lite.TOKEN_PROGRAM_ID.equals(spl.TOKEN_PROGRAM_ID)).toBe(true);
    expect(lite.TOKEN_2022_PROGRAM_ID.equals(spl.TOKEN_2022_PROGRAM_ID)).toBe(true);
    expect(lite.ASSOCIATED_TOKEN_PROGRAM_ID.equals(spl.ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
  });

  it(`${N} seeded cases: programId, key order, flags, data and compiled message bytes match`, { timeout: HEAVY ? 300_000 : 30_000 }, () => {
    // Owner pools, built once. On-curve wallets are random keys filtered by isOnCurve (what a
    // Keypair public key is; Keypair.fromSeed costs ~20 ms per key on a loaded host).
    const wallets: PublicKey[] = [];
    while (wallets.length < 16) {
      const key = randKey();
      if (PublicKey.isOnCurve(key.toBuffer())) wallets.push(key);
    }
    const pdas = Array.from({ length: 16 }, () => PublicKey.findProgramAddressSync([bytes(8)], pick([spl.TOKEN_PROGRAM_ID, spl.ASSOCIATED_TOKEN_PROGRAM_ID, randKey()]))[0]);
    expect(wallets.every((k) => PublicKey.isOnCurve(k.toBuffer()))).toBe(true);
    expect(pdas.some((k) => PublicKey.isOnCurve(k.toBuffer()))).toBe(false);

    const counts = new Map<string, number>();
    const bump = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
    const mismatches: string[] = [];
    for (let i = 0; i < N; i++) {
      const ownerKind = pick(["wallet", "pda", "random"] as const);
      const owner = ownerKind === "wallet" ? pick(wallets) : ownerKind === "pda" ? pick(pdas) : randKey();
      bump(`owner:${ownerKind}`);
      const payerIsOwner = rand() < 0.25;
      const payer = payerIsOwner ? owner : pick(wallets);
      bump(`payerIsOwner:${payerIsOwner}`);
      const mint = rand() < 0.1 ? spl.NATIVE_MINT : randKey();
      const progKind = pick(["default", "token", "token2022", "token2022", "random"] as const);
      const programId = progKind === "default" ? undefined : progKind === "token" ? spl.TOKEN_PROGRAM_ID : progKind === "token2022" ? spl.TOKEN_2022_PROGRAM_ID : randKey();
      bump(`prog:${progKind}`);
      const ataKind = pick(["default", "explicit", "custom"] as const);
      const ataProg = ataKind === "default" ? undefined : ataKind === "explicit" ? spl.ASSOCIATED_TOKEN_PROGRAM_ID : randKey();
      bump(`ataProg:${ataKind}`);
      // Message compile and ATA derivation are the slow parts. Neither ix builder reads the address
      // or checks it, so the real derived address (what every SDK call site passes) is used on every
      // payer == owner case and every 8th other case, a random address elsewhere; the compiled
      // message bytes (a cross-check on top of the full ix view) run on the same cases.
      const full = payerIsOwner || i % 8 === 0;
      if (full) bump("full");
      const ata = full ? spl.getAssociatedTokenAddressSync(mint, owner, true, programId, ataProg) : randKey();

      const wantIx = spl.createAssociatedTokenAccountIdempotentInstruction(payer, ata, owner, mint, programId, ataProg);
      const gotIx = lite.createAssociatedTokenAccountIdempotentInstruction(payer, ata, owner, mint, programId, ataProg);
      const want = { ix: ixView(wantIx), msg: full ? compiled(wantIx, payer) : null };
      const got = { ix: ixView(gotIx), msg: full ? compiled(gotIx, payer) : null };
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        mismatches.push(`#${i} owner=${ownerKind} payer==owner=${payerIsOwner} prog=${progKind} ataProg=${ataKind}: spl=${JSON.stringify(want.ix)} lite=${JSON.stringify(got.ix)}`);
      }
      // Fixed shape, checked on the spl side so a change in either package is visible.
      if (i === 0) {
        expect(wantIx.data).toEqual(Buffer.from([1]));
        expect(wantIx.keys.map((k) => k.pubkey.equals(SystemProgram.programId))).toEqual([false, false, false, false, true, false]);
      }
    }
    expect(mismatches, `mismatches ${mismatches.length}/${N}\n${mismatches.slice(0, 5).join("\n")}`).toEqual([]);

    // Every case class the goal names is actually exercised.
    const min = Math.max(1, Math.floor(N * 0.03));
    for (const k of ["owner:wallet", "owner:pda", "owner:random", "payerIsOwner:true", "payerIsOwner:false",
      "prog:default", "prog:token", "prog:token2022", "prog:random", "ataProg:default", "ataProg:explicit", "ataProg:custom", "full"]) {
      expect(counts.get(k) ?? 0, k).toBeGreaterThanOrEqual(min);
    }
  });

  it("payer == owner: compiled header merges to one writable signer, same as spl", () => {
    const owner = wallet(3);
    const mint = new PublicKey(Buffer.alloc(32, 9));
    const ata = spl.getAssociatedTokenAddressSync(mint, owner, false, spl.TOKEN_2022_PROGRAM_ID);
    const got = lite.createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint, spl.TOKEN_2022_PROGRAM_ID);
    const want = spl.createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint, spl.TOKEN_2022_PROGRAM_ID);
    const msg = new Transaction({ feePayer: owner, recentBlockhash: BLOCKHASH }).add(got).compileMessage();
    expect(msg.header).toEqual({ numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 4 });
    expect(compiled(got, owner)).toEqual(compiled(want, owner));
    // The merged header cannot show a payer/owner flag difference; the ix view does.
    expect(ixView(got)).toEqual(ixView(want));
  });
});

describe("SDK call sites prepend the same ATA-create ix spl would build", () => {
  const k = (b: number) => new PublicKey(Buffer.alloc(32, b));

  it("buildClaimCreatorFeeToPayeeIxsV22: ix[0] == spl ix for wallet and PDA payees, caller == payee too", () => {
    const payeeWallet = wallet(5);
    const pda = PublicKey.findProgramAddressSync([Buffer.from("payee")], k(40))[0];
    for (const payee of [payeeWallet, pda]) {
      for (const caller of [k(11), payee]) {
        const ixs = buildClaimCreatorFeeToPayeeIxsV22({
          programId: k(40), market: k(41), caller, assetIndex: 0, payee, vaultMint: k(42), vaultToken: k(43),
          amount: 1n, authorityEpoch: 0n,
        });
        expect(ixs).toHaveLength(2);
        const ata = spl.getAssociatedTokenAddressSync(k(42), payee, true, spl.TOKEN_PROGRAM_ID);
        const want = spl.createAssociatedTokenAccountIdempotentInstruction(caller, ata, payee, k(42), spl.TOKEN_PROGRAM_ID);
        expect(ixView(ixs[0])).toEqual(ixView(want));
      }
    }
  });

  it("buildLaunchBundleV22: each earn-seed ATA create == spl ix (payer, wallet and PDA depositors)", () => {
    const market: MarketV22 = { programId: k(50), market: k(51), registryDomain: 0, lpPortfolio: k(53) };
    const stub = (tag: number) => new TransactionInstruction({ programId: k(50), keys: [], data: Buffer.from([tag]) });
    const payer = wallet(6);
    const depositors = [payer, wallet(8), PublicKey.findProgramAddressSync([Buffer.from("dep")], k(52))[0]];
    const plan = buildLaunchBundleV22({
      payer, market, createAccounts: [], createVaultLp: stub(74), initVaultLp: stub(94), initBondTranche: stub(IX_TAG_V22.InitBondTranche),
      // The last seed passes its own LP ATA (depositorLpAta), which goes into the ix as given.
      earnSeeds: depositors.map((depositor, j) => ({ depositor, sourceToken: k(60 + j), vaultToken: k(70), amount: 1n, ...(j === 2 ? { depositorLpAta: k(80) } : {}) })),
      supportsV1: true,
    });
    const lpMint = deriveInsuranceLpMint(k(50), k(51))[0];
    const ataCreates = plan.instructions.filter((ix) => ix.programId.equals(spl.ASSOCIATED_TOKEN_PROGRAM_ID));
    expect(ataCreates).toHaveLength(depositors.length);
    depositors.forEach((d, j) => {
      const ata = j === 2 ? k(80) : spl.getAssociatedTokenAddressSync(lpMint, d, true);
      expect(ixView(ataCreates[j])).toEqual(ixView(spl.createAssociatedTokenAccountIdempotentInstruction(payer, ata, d, lpMint)));
    });
  });
});
