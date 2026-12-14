/**
 * src/solana/spl-token-lite.ts `unpackAccount` (and so `getAccount` / `fetchTokenAccount`) vs what the
 * PROGRAM accepts as a token account. Earlier tests diff the SDK against @solana/spl-token
 * (spl-token-lite-parity, -fuzz-diff) and real devnet accounts; this one diffs it against the program.
 *
 * Program: percolator-prog feat/v22-rc23-2026-10-22 @ a901ab01f1b01c4dacc0483d3628f3d7ca812c16,
 * src/v16_program.rs:
 *   - user   = deposit source (handle_deposit :19090 -> verify_user_token_account :56297-56312) and
 *              withdraw destination (handle_withdraw :19184 -> verify_withdrawable_token_accounts :56452,
 *              same unpack/owner/state checks, mint rule dest.mint == vault.mint). Both start with
 *              unpack_token_account :56276-56288 (owner == spl_token::ID, len == 165, spl_token 4.0.0
 *              Account::unpack: strict COption tags 0/1, state byte 0..2, state != Uninitialized), then
 *              require owner, mint and state == Initialized (so frozen is refused).
 *   - unenc  = permissionless payout destination (verify_withdrawable_token_accounts_with_mint
 *              :56496-56540, require_unencumbered_dest): user + no delegate + no close authority.
 *              The vault check (verify_vault_token_account :56549) is the same shape but returns
 *              InvalidVaultAccount. Informational: not used when classifying disagreements.
 *   - layout = read_nft_holder_token_account :47685 (owner is spl-token or Token-2022) then
 *              token_account_layout_is_account :47666-47675 (NFT-holder token account only): exactly
 *              165 bytes under either owner, or Token-2022 with len > 165, len != 355, byte[165] == 2.
 *              State is not checked here.
 *
 * The three program columns were produced by running those functions (copied verbatim, error type
 * only changed) against the real spl-token 4.0.0 / solana-program 1.18.26 from the prog's Cargo.lock,
 * fed with the bytes this file builds: `SPL_PROG_LAYOUT_DUMP=/tmp/fx.tsv npx vitest run ...` writes
 * them, the oracle reads them on stdin, and `SPL_PROG_LAYOUT_ORACLE=/tmp/oracle.tsv npx vitest run ...`
 * checks TABLE against its output (oracle source: PR description). The oracle keeps the inner unpack
 * error ("Unpack(...)") for diagnosis; the program itself maps every unpack error to
 * InvalidTokenAccount. `progPort` below re-derives the same columns in TS so a new fixture gets a
 * program verdict without the oracle; the test checks port == pinned oracle output.
 *
 * Result: 0 mismatches that reach a user. Every row where the two sides differ is listed in
 * EXPLAINED with the reason; the test fails if a new difference appears or an explained one goes away.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import {
  unpackAccount,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} from "../src/solana/spl-token-lite.js";

const MINT = Buffer.alloc(32, 0x11);
const WALLET = Buffer.alloc(32, 0x22);
const OTHER = Buffer.alloc(32, 0x44);
const ADDR = new PublicKey(Buffer.alloc(32, 0x33));
const SYSTEM = PublicKey.default;

type Owner = "classic" | "t22" | "system";
const OWNER_ID: Record<Owner, PublicKey> = { classic: TOKEN_PROGRAM_ID, t22: TOKEN_2022_PROGRAM_ID, system: SYSTEM };

interface BaseOpts {
  state?: number;
  delegateTag?: number;
  nativeTag?: number;
  closeTag?: number;
}

/** 165-byte spl-token Account (offsets: AccountLayout / spl_token::state::Account::unpack_from_slice). */
function base(o: BaseOpts = {}): Buffer {
  const b = Buffer.alloc(165);
  MINT.copy(b, 0);
  WALLET.copy(b, 32);
  b.writeBigUInt64LE(1_000_000n, 64);
  b.writeUInt32LE(o.delegateTag ?? 0, 72);
  if (o.delegateTag) OTHER.copy(b, 76);
  b[108] = o.state ?? 1;
  b.writeUInt32LE(o.nativeTag ?? 0, 109);
  if (o.nativeTag) b.writeBigUInt64LE(2_039_280n, 113);
  if (o.delegateTag) b.writeBigUInt64LE(5n, 121);
  b.writeUInt32LE(o.closeTag ?? 0, 129);
  if (o.closeTag) OTHER.copy(b, 133);
  return b;
}

/** Token-2022 TLV entry: u16 type, u16 length, value. */
function tlv(type: number, len: number): Buffer {
  const b = Buffer.alloc(4 + len);
  b.writeUInt16LE(type, 0);
  b.writeUInt16LE(len, 2);
  return b;
}
// Token-2022 ExtensionType values.
const MINT_CLOSE_AUTHORITY = 3;
const TRANSFER_FEE_AMOUNT = 2;
const IMMUTABLE_OWNER = 7;
const MEMO_TRANSFER = 8;

/** base (165) + account-type byte + TLV, zero-padded to `len` when given. */
function ext(b: Buffer, type: number, parts: Buffer[] = [], len?: number): Buffer {
  const out = Buffer.concat([b, Buffer.from([type]), ...parts]);
  return len === undefined ? out : Buffer.concat([out, Buffer.alloc(len - out.length)]);
}

/** 82-byte Mint, Token-2022 pads mints with extensions to 165 before the type byte. */
function mint82(): Buffer {
  const b = Buffer.alloc(82);
  b.writeUInt32LE(1, 0); // mint_authority Some
  WALLET.copy(b, 4);
  b.writeBigUInt64LE(10n ** 9n, 36);
  b[44] = 6;
  b[45] = 1; // is_initialized
  return b;
}

function multisig(): Buffer {
  const b = Buffer.alloc(355);
  b[0] = 1;
  b[1] = 2;
  b[2] = 1;
  WALLET.copy(b, 3);
  OTHER.copy(b, 35);
  return b;
}

interface Fx {
  name: string;
  owner: Owner;
  data: Buffer;
  /** programId the SDK is called with; default = the owner's token program (the natural call). */
  sdkProgram?: PublicKey;
  /** Can a real token program leave an account in exactly this state? */
  onChain: boolean;
}

const FIXTURES: Fx[] = [
  // classic spl-token
  { name: "classic-165-initialized", owner: "classic", data: base(), onChain: true },
  { name: "classic-165-uninitialized", owner: "classic", data: base({ state: 0 }), onChain: true },
  { name: "classic-165-frozen", owner: "classic", data: base({ state: 2 }), onChain: true },
  { name: "classic-165-native-wsol", owner: "classic", data: base({ nativeTag: 1 }), onChain: true },
  { name: "classic-165-delegate", owner: "classic", data: base({ delegateTag: 1 }), onChain: true },
  { name: "classic-165-close-authority", owner: "classic", data: base({ closeTag: 1 }), onChain: true },
  { name: "classic-165-state-3", owner: "classic", data: base({ state: 3 }), onChain: false },
  { name: "classic-165-delegate-tag-2", owner: "classic", data: base({ delegateTag: 2 }), onChain: false },
  { name: "classic-165-native-tag-0x100", owner: "classic", data: base({ nativeTag: 0x100 }), onChain: false },
  { name: "classic-165-close-tag-ffffffff", owner: "classic", data: base({ closeTag: 0xffffffff }), onChain: false },
  { name: "classic-164-short", owner: "classic", data: base().subarray(0, 164), onChain: false },
  { name: "classic-166-type-2", owner: "classic", data: ext(base(), 2), onChain: false },
  { name: "classic-166-type-0", owner: "classic", data: ext(base(), 0), onChain: false },
  { name: "classic-170-type-2-immutable-owner", owner: "classic", data: ext(base(), 2, [tlv(IMMUTABLE_OWNER, 0)]), onChain: false },
  { name: "classic-182-type-2", owner: "classic", data: ext(base(), 2, [], 182), onChain: false },
  { name: "classic-355-multisig", owner: "classic", data: multisig(), onChain: true },
  { name: "classic-82-mint", owner: "classic", data: mint82(), onChain: true },
  { name: "classic-165-read-as-t22", owner: "classic", data: base(), sdkProgram: TOKEN_2022_PROGRAM_ID, onChain: true },
  // Token-2022
  { name: "t22-165-initialized", owner: "t22", data: base(), onChain: true },
  { name: "t22-165-uninitialized", owner: "t22", data: base({ state: 0 }), onChain: true },
  { name: "t22-165-frozen", owner: "t22", data: base({ state: 2 }), onChain: true },
  { name: "t22-165-native", owner: "t22", data: base({ nativeTag: 1 }), onChain: true },
  { name: "t22-166-type-2", owner: "t22", data: ext(base(), 2), onChain: false },
  { name: "t22-170-type-2-immutable-owner", owner: "t22", data: ext(base(), 2, [tlv(IMMUTABLE_OWNER, 0)]), onChain: true },
  { name: "t22-171-type-2-memo-transfer", owner: "t22", data: ext(base(), 2, [tlv(MEMO_TRANSFER, 1)]), onChain: true },
  { name: "t22-178-type-2-transfer-fee-amount", owner: "t22", data: ext(base(), 2, [tlv(TRANSFER_FEE_AMOUNT, 8)]), onChain: true },
  { name: "t22-182-type-2-fee+immutable", owner: "t22", data: ext(base(), 2, [tlv(TRANSFER_FEE_AMOUNT, 8), tlv(IMMUTABLE_OWNER, 0)]), onChain: true },
  { name: "t22-170-type-2-frozen", owner: "t22", data: ext(base({ state: 2 }), 2, [tlv(IMMUTABLE_OWNER, 0)]), onChain: true },
  { name: "t22-170-type-2-uninitialized", owner: "t22", data: ext(base({ state: 0 }), 2, [tlv(IMMUTABLE_OWNER, 0)]), onChain: false },
  { name: "t22-166-type-1-mint", owner: "t22", data: ext(base(), 1), onChain: false },
  { name: "t22-202-type-1-mint-close-authority", owner: "t22", data: ext(Buffer.concat([mint82(), Buffer.alloc(83)]), 1, [tlv(MINT_CLOSE_AUTHORITY, 32)]), onChain: true },
  { name: "t22-166-type-0", owner: "t22", data: ext(base(), 0), onChain: false },
  { name: "t22-355-multisig", owner: "t22", data: multisig(), onChain: true },
  { name: "t22-355-type-2", owner: "t22", data: ext(base(), 2, [], 355), onChain: false },
  { name: "t22-164-short", owner: "t22", data: base().subarray(0, 164), onChain: false },
  { name: "t22-170-read-as-classic", owner: "t22", data: ext(base(), 2, [tlv(IMMUTABLE_OWNER, 0)]), sdkProgram: TOKEN_PROGRAM_ID, onChain: true },
  // not a token program
  { name: "system-165", owner: "system", data: base(), onChain: true },
];

const A = "accept";
const ITA = "InvalidTokenAccount";
const UNINIT = "Unpack(UninitializedAccount)";
const BAD = "Unpack(InvalidAccountData)";
/**
 * [user, unenc, layout] from the Rust oracle (see header), and the SDK verdict.
 * SDK verdict: thrown error name, or "ok" + the fields a deposit/balance UI reads.
 */
const TABLE: Record<string, [string, string, string, string]> = {
  "classic-165-initialized": [A, A, A, "ok init amount=1000000"],
  "classic-165-uninitialized": [UNINIT, UNINIT, A, "ok uninit amount=1000000"],
  "classic-165-frozen": [ITA, ITA, A, "ok frozen amount=1000000"],
  "classic-165-native-wsol": [A, A, A, "ok init native amount=1000000"],
  "classic-165-delegate": [A, ITA, A, "ok init delegate amount=1000000"],
  "classic-165-close-authority": [A, ITA, A, "ok init close amount=1000000"],
  "classic-165-state-3": [BAD, BAD, A, "ok init amount=1000000"],
  "classic-165-delegate-tag-2": [BAD, BAD, A, "ok init delegate amount=1000000"],
  "classic-165-native-tag-0x100": [BAD, BAD, A, "ok init native amount=1000000"],
  "classic-165-close-tag-ffffffff": [BAD, BAD, A, "ok init close amount=1000000"],
  "classic-164-short": [ITA, ITA, "refuse", "TokenInvalidAccountSizeError"],
  "classic-166-type-2": [ITA, ITA, "refuse", "ok init tlv=0 amount=1000000"],
  "classic-166-type-0": [ITA, ITA, "refuse", "TokenInvalidAccountError"],
  "classic-170-type-2-immutable-owner": [ITA, ITA, "refuse", "ok init tlv=4 amount=1000000"],
  "classic-182-type-2": [ITA, ITA, "refuse", "ok init tlv=16 amount=1000000"],
  "classic-355-multisig": [ITA, ITA, "refuse", "TokenInvalidAccountSizeError"],
  "classic-82-mint": [ITA, ITA, "refuse", "TokenInvalidAccountSizeError"],
  "classic-165-read-as-t22": [A, A, A, "TokenInvalidAccountOwnerError"],
  "t22-165-initialized": [ITA, ITA, A, "ok init amount=1000000"],
  "t22-165-uninitialized": [ITA, ITA, A, "ok uninit amount=1000000"],
  "t22-165-frozen": [ITA, ITA, A, "ok frozen amount=1000000"],
  "t22-165-native": [ITA, ITA, A, "ok init native amount=1000000"],
  "t22-166-type-2": [ITA, ITA, A, "ok init tlv=0 amount=1000000"],
  "t22-170-type-2-immutable-owner": [ITA, ITA, A, "ok init tlv=4 amount=1000000"],
  "t22-171-type-2-memo-transfer": [ITA, ITA, A, "ok init tlv=5 amount=1000000"],
  "t22-178-type-2-transfer-fee-amount": [ITA, ITA, A, "ok init tlv=12 amount=1000000"],
  "t22-182-type-2-fee+immutable": [ITA, ITA, A, "ok init tlv=16 amount=1000000"],
  "t22-170-type-2-frozen": [ITA, ITA, A, "ok frozen tlv=4 amount=1000000"],
  "t22-170-type-2-uninitialized": [ITA, ITA, A, "ok uninit tlv=4 amount=1000000"],
  "t22-166-type-1-mint": [ITA, ITA, "refuse", "TokenInvalidAccountError"],
  "t22-202-type-1-mint-close-authority": [ITA, ITA, "refuse", "TokenInvalidAccountError"],
  "t22-166-type-0": [ITA, ITA, "refuse", "TokenInvalidAccountError"],
  "t22-355-multisig": [ITA, ITA, "refuse", "TokenInvalidAccountSizeError"],
  "t22-355-type-2": [ITA, ITA, "refuse", "TokenInvalidAccountSizeError"],
  "t22-164-short": [ITA, ITA, "refuse", "TokenInvalidAccountSizeError"],
  "t22-170-read-as-classic": [ITA, ITA, A, "TokenInvalidAccountOwnerError"],
  "system-165": [ITA, ITA, "refuse", "TokenInvalidAccountOwnerError"],
};

/** TS port of the three program checks (see header), for fixtures added later. */
function progPort(owner: Owner, d: Buffer): [string, string, string] {
  const layout =
    owner !== "system" && (d.length === 165 || (owner === "t22" && d.length > 165 && d.length !== 355 && d[165] === 2));
  const tag = (o: number) => d.readUInt32LE(o);
  let user: string;
  let enc = false;
  if (owner !== "classic" || d.length !== 165) user = ITA;
  else if (d[108] > 2 || [72, 109, 129].some((o) => tag(o) > 1)) user = BAD;
  else if (d[108] === 0) user = UNINIT;
  else if (!d.subarray(0, 32).equals(MINT)) user = "InvalidMint";
  else if (!d.subarray(32, 64).equals(WALLET) || d[108] !== 1) user = ITA;
  else {
    user = A;
    enc = tag(72) === 1 || tag(129) === 1;
  }
  return [user, user === A && enc ? ITA : user, layout ? A : "refuse"];
}

function sdkVerdict(fx: Fx): string {
  const programId = fx.sdkProgram ?? (fx.owner === "t22" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID);
  const info = { owner: OWNER_ID[fx.owner], data: fx.data, lamports: 1, executable: false, rentEpoch: 0 };
  try {
    const a = unpackAccount(ADDR, info, programId);
    const state = !a.isInitialized ? "uninit" : a.isFrozen ? "frozen" : "init";
    return [
      "ok",
      state,
      a.isNative ? "native" : "",
      a.delegate ? "delegate" : "",
      a.closeAuthority ? "close" : "",
      fx.data.length > 165 ? `tlv=${a.tlvData.length}` : "",
      `amount=${a.amount}`,
    ]
      .filter(Boolean)
      .join(" ");
  } catch (e) {
    return (e as Error).name;
  }
}

/** A deposit/withdraw the SDK-side reader would show as usable: ok, initialized, not frozen. */
const sdkUsable = (v: string) => v.startsWith("ok init");

/**
 * Rows where the SDK and the program disagree, and why none of them reaches a user.
 * - classic-only: v2.2 collateral is classic SPL only (verify_token_program pins spl_token::ID,
 *   unpack_token_account pins the owner). SDK deposit/withdraw builders pass TOKEN_PROGRAM_ID, so a
 *   Token-2022 account is never the source/destination of an SDK-built deposit. Reading its balance
 *   (fetchTokenAccount with TOKEN_2022_PROGRAM_ID) is a correct read the program has no opinion on.
 * - unreachable: only the owning token program writes token-account bytes. Classic spl-token never
 *   initializes an account whose length is not 165, never writes a COption tag other than 0/1 or a
 *   state byte above 2. The SDK mirrors @solana/spl-token here on purpose (spl-token-lite-parity).
 * Not listed (not a disagreement): uninitialized / frozen / delegate / close-authority rows. The SDK
 * returns them and exposes the reason in isInitialized / isFrozen / delegate / closeAuthority; it is a
 * decoder, not the program's gate, and "usable" below already requires init and not frozen.
 * - wrong-program: caller asked for the other token program; the SDK refuses on owner, like spl-token.
 */
const EXPLAINED: Record<string, "classic-only" | "unreachable" | "wrong-program"> = {
  "classic-165-state-3": "unreachable",
  "classic-165-delegate-tag-2": "unreachable",
  "classic-165-native-tag-0x100": "unreachable",
  "classic-165-close-tag-ffffffff": "unreachable",
  "classic-166-type-2": "unreachable",
  "classic-170-type-2-immutable-owner": "unreachable",
  "classic-182-type-2": "unreachable",
  "classic-165-read-as-t22": "wrong-program",
  "t22-165-initialized": "classic-only",
  "t22-165-native": "classic-only",
  "t22-166-type-2": "classic-only",
  "t22-170-type-2-immutable-owner": "classic-only",
  "t22-171-type-2-memo-transfer": "classic-only",
  "t22-178-type-2-transfer-fee-amount": "classic-only",
  "t22-182-type-2-fee+immutable": "classic-only",
  "t22-170-read-as-classic": "wrong-program",
};

describe("spl-token-lite unpackAccount vs percolator-prog a901ab01 token-account checks", () => {
  it("fixture names are unique and every fixture has a table row", () => {
    const names = FIXTURES.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    expect(Object.keys(TABLE).sort()).toEqual([...names].sort());
  });

  it("TS port of the program checks matches the pinned Rust oracle output", () => {
    const got = Object.fromEntries(FIXTURES.map((f) => [f.name, progPort(f.owner, f.data)]));
    const want = Object.fromEntries(FIXTURES.map((f) => [f.name, TABLE[f.name].slice(0, 3)]));
    expect(got).toEqual(want);
  });

  it("SDK unpackAccount verdict per fixture", () => {
    const got = Object.fromEntries(FIXTURES.map((f) => [f.name, sdkVerdict(f)]));
    const want = Object.fromEntries(FIXTURES.map((f) => [f.name, TABLE[f.name][3]]));
    expect(got).toEqual(want);
  });

  it("every SDK/program disagreement is explained; 0 reach a user", () => {
    const diff: Record<string, string> = {};
    for (const f of FIXTURES) {
      const [user, , layout] = TABLE[f.name];
      const sdk = TABLE[f.name][3];
      const sdkOk = sdkUsable(sdk);
      const progOk = user === A || layout === A;
      // SDK says usable, deposit gate refuses: a deposit that builds but fails on chain.
      if (sdkOk && user !== A) diff[f.name] = "sdk-accepts-prog-refuses";
      // SDK throws, but some program gate takes it: a balance the app cannot show.
      else if (!sdk.startsWith("ok") && progOk) diff[f.name] = "sdk-refuses-prog-accepts";
    }
    expect(Object.keys(diff).sort()).toEqual(Object.keys(EXPLAINED).sort());
    // Unreachable rows really are off-chain-only shapes.
    for (const [name, why] of Object.entries(EXPLAINED)) {
      const f = FIXTURES.find((x) => x.name === name)!;
      if (why === "unreachable") expect(f.onChain, name).toBe(false);
      if (why === "classic-only") expect(f.owner, name).toBe("t22");
      if (why === "wrong-program") expect(f.sdkProgram && !f.sdkProgram.equals(OWNER_ID[f.owner]), name).toBe(true);
    }
  });

  it("a classic 165-byte initialized account: SDK, deposit gate and layout gate all accept", () => {
    expect(TABLE["classic-165-initialized"]).toEqual([A, A, A, "ok init amount=1000000"]);
  });

  it.runIf(!!process.env.SPL_PROG_LAYOUT_ORACLE)("pinned program columns == oracle output file", () => {
    const rows = readFileSync(process.env.SPL_PROG_LAYOUT_ORACLE!, "utf8").trim().split("\n");
    const got = Object.fromEntries(rows.map((r) => r.split("\t")).map(([n, u, e, l]) => [n, [u, e, l]]));
    const want = Object.fromEntries(FIXTURES.map((f) => [f.name, TABLE[f.name].slice(0, 3)]));
    expect(got).toEqual(want);
  });

  it.runIf(!!process.env.SPL_PROG_LAYOUT_DUMP)("dump fixtures for the Rust oracle", () => {
    const lines = FIXTURES.map((f) => `${f.name}\t${f.owner}\t${f.data.toString("hex")}`);
    writeFileSync(process.env.SPL_PROG_LAYOUT_DUMP!, lines.join("\n") + "\n");
  });
});
