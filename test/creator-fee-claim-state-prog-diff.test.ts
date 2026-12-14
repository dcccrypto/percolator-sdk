/**
 * Differential test: `readCreatorFeeClaimStateV22` (src/solana/creator-fee-payee-v22.ts:167) vs what tag 90 and the
 * CloseSlab re-book read, on REAL devnet market bytes.
 *
 * Rust: percolator-prog `feat/v22-rc23-2026-10-22` @ 7e9c1b65 (quoted `v16:LINE` = src/v16_program.rs,
 * `cfp:LINE` = src/creator_fee_payee_v22.rs) on its pinned engine `ENGINE_CI_SIBLING` = 5914f27a
 * (ci/deployed-refs.env:198; quoted `eng:LINE` = percolator src/v16.rs).
 *
 * Bytes: test/fixtures/creator-fee-claim-state-devnet-20261210.json, 9 markets read with getAccountInfo at devnet slot
 * 531,537,299: 5 on 6kpg (variant B, incl. a 5-slot market, 3 Resolved, 2 Refused) and 4 on 5NGg (2 variant D, plus
 * the only two Payee-route pots on devnet, which are variant B). Every expectation is decoded by hand from Rust offsets,
 * not from SDK geometry. Variant-B header offsets come from engine 3ce4cbd1 (`public_b_chunk_atoms` still in
 * `V16ConfigAccount`, v16.rs:4712); the rest of the header struct is the same as at 5914f27a.
 *
 * Leads (all MATCH):
 *  1. owed = asset pot + legacy WrapperConfig pot (asset 0 only): v16:26118-26126, computed AFTER the route match
 *     (v16:26031-26049), so the AdminSigned and Payee routes allow the same sum in one claim; v16:26149 debits the asset
 *     pot first, then legacy (cfp:174 `split_claim_debit`).
 *  2. resolved_slot = header byte after `mode`: eng:11375-11376 (`mode: u8`, `resolved_slot: V16PodU64`), every header
 *     field is a byte-array Pod (eng:10182 `V16PodU64 { bytes: [u8; 8] }`), so there is no padding. mode @658 / 659 on
 *     the rc23 engine (variant D), 674 / 675 on variant B. The reader uses the RESOLVED row (`g.layout.group.mode + 1`),
 *     not the default-row constant. It is one market-wide header value read the same way for every asset index. The grace is
 *     applied only by CloseSlab (v16:27692-27696 in `rebook_orphaned_fee_legs_view`); tag 90 never checks it.
 *  3. route from p4 bit 3: v16:26033 `profile_has_creator_fee_payee` = `_padding0[PROFILE_P4_FLAGS_IDX]` & (1 << 3)
 *     (v16:927 idx 1, v16:3139 `_padding0` @19 => profile byte 20; cfp:25, cfp:39), fed to `claim_route` (cfp:91).
 *  4. authority_epoch: v16:26059 `require_authority_epoch_view(&group, asset_index, ..)` reads THIS asset's
 *     `AssetControlSequencesV16.authority_epoch` (v16:16243-16259, ASSET_CONTROL_SEQUENCES_OFF = 512 at v16:397,
 *     field @72 at v16:3471) and requires `current == expected` (v16:4005); tag 125 CASes then advances the same lane
 *     (v16:26280, v16:4018-4022).
 *
 * Not modelled by the reader (documented, no fix here; `owed` is the counter tag 90 checks against, not a guarantee):
 * Resolved with portfolios or c_tot left -> 21 EngineLockActive (v16:25992-25997; real 25xGmJg5 sims Custom 21);
 * a mode other than 0/1 -> 21; Live P2b vesting -> VaultLpCreatorFeeVesting (v16:26061); vault balance and insurance
 * check (v16:26062-26107, 26127) and insurance surplus (v16:26137-26139).
 */
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import * as B from "../src/solana/creator-fee-payee-v22.js";

const U64_MAX = 0xffff_ffff_ffff_ffffn;
const GRACE = 7n * 216_000n; // cfp:133
const CAPTURE_SLOT = 531_537_299n;

interface FxMarket { program: string; address: string; len: number; slots: number; tag90Sim: Array<unknown>; dataBase64: string }
const FX = JSON.parse(
  readFileSync(new URL("./fixtures/creator-fee-claim-state-devnet-20261210.json", import.meta.url), "utf8"),
) as { slot: string; markets: FxMarket[] };

// ---- Rust layout, by hand ---------------------------------------------------------------------------------------
const MARKET_GROUP_OFF = 592; // v16:799 HEADER_LEN 16 + WRAPPER_CONFIG_LEN 576
const LEGACY_POT_OFF = 16 + 568; // v16:3108 WrapperConfigV16.creator_fee_claimable_atoms @568..576
const PROFILE_P4 = 19 + 1; // v16:3139 `_padding0` @19, v16:927 PROFILE_P4_FLAGS_IDX = 1
const PROFILE_ADMIN = 368; // v16:3159 (ORACLE_LEG_CAP = 3, v16:878)
const PROFILE_POT = 400; // v16:3183
const EPOCH_OFF = 512 + 72; // v16:397 ASSET_CONTROL_SEQUENCES_OFF, v16:3471 authority_epoch after 9 u64s

/**
 * Header shapes. eng:11334-11378: 32 id + config + 4 + 12x16 + 8 + 16 + 8 + 8 + 13x8 + 3 + 2 = 377 + config before
 * `mode`. Config is 281 B on the rc23 engine (4 u128 + u16 + u32 + 25 u64 + 11 u8) -> mode 658 (variant D); 297 B on
 * variant B (16 B `public_b_chunk_atoms` still present) -> mode 674. Header len 790 / 806, slot stride 2725 / 2661.
 */
const SHAPES = {
  D: { groupLen: 790, stride: 2725, mode: 658 },
  B: { groupLen: 806, stride: 2661, mode: 674 },
} as const;

interface Mkt { name: string; bytes: Uint8Array; slots: number; shape: (typeof SHAPES)[keyof typeof SHAPES]; sims: unknown[] }
function markets(): Mkt[] {
  return FX.markets.map((m) => {
    const bytes = new Uint8Array(Buffer.from(m.dataBase64, "base64"));
    expect(bytes.length).toBe(m.len);
    const key = (bytes.length - MARKET_GROUP_OFF - 790) % 2725 === 0 ? "D" : "B";
    const shape = SHAPES[key];
    const slots = (bytes.length - MARKET_GROUP_OFF - shape.groupLen) / shape.stride;
    expect(slots).toBe(m.slots);
    return { name: `${m.address.slice(0, 8)} (${key}, ${slots} slot)`, bytes, slots, shape, sims: m.tag90Sim };
  });
}
const byName = (prefix: string): Mkt => markets().find((m) => m.name.startsWith(prefix))!;

const dv = (d: Uint8Array): DataView => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u64 = (d: Uint8Array, off: number): bigint => dv(d).getBigUint64(off, true);
const setU64 = (d: Uint8Array, off: number, v: bigint): void => dv(d).setBigUint64(off, v, true);
const slotOff = (m: Mkt, i: number): number => MARKET_GROUP_OFF + m.shape.groupLen + i * m.shape.stride; // v16:5556

type Route = "AdminSigned" | "Payee" | "Refused";
/** cfp:91 `claim_route`. */
const rustRoute = (admin: Uint8Array, p4: number): Route =>
  admin.some((b) => b !== 0) ? "AdminSigned" : (p4 & (1 << 3)) !== 0 ? "Payee" : "Refused";
/** cfp:142 `payee_grace_elapsed`. */
const rustGrace = (resolved: boolean, r: bigint, now: bigint | null): boolean =>
  now !== null && r + GRACE <= U64_MAX && resolved && now >= r + GRACE;

/** Everything tag 90 / CloseSlab read for one asset, decoded from Rust offsets. */
function rustState(m: Mkt, i: number, now: bigint | null) {
  const d = m.bytes;
  const s = slotOff(m, i);
  const admin = d.slice(s + PROFILE_ADMIN, s + PROFILE_ADMIN + 32);
  const p4 = d[s + PROFILE_P4];
  const legacy = i === 0 ? u64(d, LEGACY_POT_OFF) : 0n; // v16:26118-26122
  const mode = d[MARKET_GROUP_OFF + m.shape.mode];
  const resolvedSlot = u64(d, MARKET_GROUP_OFF + m.shape.mode + 1);
  return {
    assetAdmin: new PublicKey(admin).toBase58(),
    payeeFlag: (p4 & (1 << 3)) !== 0,
    route: rustRoute(admin, p4),
    owed: u64(d, s + PROFILE_POT) + legacy, // v16:26123-26125 (u128 sum of two u64; cannot overflow u128)
    authorityEpoch: u64(d, s + EPOCH_OFF),
    resolved: mode === 1,
    resolvedSlot,
    payeeGraceOver: rustGrace(mode === 1, resolvedSlot, now),
  };
}
function sdkState(m: Mkt, i: number, now: bigint | null) {
  const { assetIndex, assetAdmin, ...rest } = B.readCreatorFeeClaimStateV22(m.bytes, i, now);
  expect(assetIndex).toBe(i);
  return { assetAdmin: assetAdmin.toBase58(), ...rest };
}
const fmt = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x}` : x));

describe("readCreatorFeeClaimStateV22 vs prog rc23 7e9c1b65, real devnet market bytes", () => {
  it("fixture: 9 markets, both header variants, a 5-slot market, all 3 routes, Live and Resolved", () => {
    const ms = markets();
    expect(ms.length).toBe(9);
    expect(ms.filter((m) => m.shape === SHAPES.D).length).toBe(2);
    expect(ms.some((m) => m.slots === 5)).toBe(true);
    const routes = new Set(ms.flatMap((m) => Array.from({ length: m.slots }, (_, i) => rustState(m, i, null).route)));
    expect([...routes].sort()).toEqual(["AdminSigned", "Payee", "Refused"]);
    expect(ms.filter((m) => rustState(m, 0, null).resolved).length).toBe(3);
  });

  it("all captured assets: every reader field == Rust hand decode (no byte edits)", () => {
    const bad: string[] = [];
    let rows = 0;
    for (const m of markets()) {
      for (let i = 0; i < m.slots; i++) {
        for (const now of [null, 0n, CAPTURE_SLOT, CAPTURE_SLOT + GRACE, U64_MAX]) {
          rows++;
          const got = fmt(sdkState(m, i, now));
          const want = fmt(rustState(m, i, now));
          if (got !== want) bad.push(`${m.name} asset ${i} now ${now}: ${got} != ${want}`);
        }
      }
    }
    expect(bad).toEqual([]);
    expect(rows).toBe(5 * (8 + 5));
  });
});

describe("lead 1: owed = asset pot + legacy pot (asset 0 only), same on the admin and payee routes", () => {
  it("real pots: 2xhsLP9N assets 0..3 non-zero, owed per asset == its own counter (+ legacy on 0)", () => {
    const m = byName("2xhsLP9N");
    const owed = Array.from({ length: m.slots }, (_, i) => B.readCreatorFeeClaimStateV22(m.bytes, i).owed);
    expect(owed).toEqual([1_719_644n, 134_610n, 819_867n, 795_571n, 0n]);
    // The deployed program paid each of assets 0..3 the full owed amount in simulation (census, sigVerify off).
    expect(m.sims.slice(0, 4)).toEqual(["OK", "OK", "OK", "OK"]);
  });

  it("route x (asset pot, legacy pot) rows on every real slot: owed never depends on the route; legacy only on asset 0", () => {
    const pots = [0n, 1n, 129_690n, 9_461_887n, (1n << 63n), U64_MAX];
    const bad: string[] = [];
    let rows = 0;
    for (const m of markets()) {
      const keep = m.bytes.slice();
      for (let i = 0; i < m.slots; i++) {
        const s = slotOff(m, i);
        for (const [admin, p4] of [[new Uint8Array(32).fill(7), 0], [new Uint8Array(32), 8], [new Uint8Array(32), 0]] as const) {
          m.bytes.set(admin, s + PROFILE_ADMIN);
          m.bytes[s + PROFILE_P4] = p4;
          for (const pot of pots) for (const legacy of pots) {
            setU64(m.bytes, s + PROFILE_POT, pot);
            setU64(m.bytes, LEGACY_POT_OFF, legacy);
            rows++;
            const st = B.readCreatorFeeClaimStateV22(m.bytes, i);
            const want = pot + (i === 0 ? legacy : 0n);
            if (st.owed !== want || st.route !== rustRoute(admin, p4)) bad.push(`${m.name} #${i} ${st.route} ${pot}+${legacy}: ${st.owed}`);
          }
        }
        m.bytes.set(keep);
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
    expect(rows).toBe(13 * 3 * 36);
  });

  // These two are variant B on 5NGg: rc23 cannot parse that length (and the deployed 5NGg refuses them, sim below), so
  // this pins the reader against a hand decode of the Rust offsets only, not a payable claim.
  it("the two real Payee-route pots (5NGg G2wipz3k, 2298qSZP, variant B) read route Payee with owed == the hand-decoded pot", () => {
    for (const [name, pot] of [["G2wipz3k", 9_461_887n], ["2298qSZP", 129_690n]] as const) {
      const m = byName(name);
      const st = B.readCreatorFeeClaimStateV22(m.bytes, 0);
      expect(st.route).toBe("Payee");
      expect(st.assetAdmin.equals(PublicKey.default)).toBe(true);
      expect(st.owed).toBe(pot);
      expect(u64(m.bytes, LEGACY_POT_OFF)).toBe(0n);
      expect(m.sims[0]).toEqual({ InstructionError: [1, "InvalidAccountData"] });
    }
  });

  it("not modelled (documented): real Resolved 25xGmJg5 with 29 portfolios reads owed 2,057,940 but tag 90 answers 21", () => {
    const m = byName("25xGmJg5");
    const st = B.readCreatorFeeClaimStateV22(m.bytes, 0);
    expect([st.resolved, st.route, st.owed]).toEqual([true, "AdminSigned", 2_057_940n]);
    // v16:25992-25997: Resolved needs materialized_portfolio_count == 0 && c_tot == 0 (variant B group offsets 565 / 365).
    expect(u64(m.bytes, MARKET_GROUP_OFF + 565)).toBe(29n);
    expect(m.sims[0]).toEqual({ InstructionError: [1, { Custom: 21 }] });
  });
});

describe("lead 2: resolved_slot = the header byte after mode, per header variant, one value for every asset", () => {
  it("real Resolved markets (variant B): resolvedSlot == u64 at group+675 and is a plausible past slot", () => {
    for (const name of ["6fonYScx", "25xGmJg5", "CRC2sowK"]) {
      const m = byName(name);
      expect(m.bytes[MARKET_GROUP_OFF + 674]).toBe(1);
      const r = u64(m.bytes, MARKET_GROUP_OFF + 675);
      const cur = u64(m.bytes, MARKET_GROUP_OFF + 661); // `current_slot` (eng:11370), 13 bytes before mode
      expect(r > 400_000_000n && r <= CAPTURE_SLOT && r <= cur, `${name} ${r} ${cur}`).toBe(true);
      const st = B.readCreatorFeeClaimStateV22(m.bytes, 0, CAPTURE_SLOT);
      expect(st.resolvedSlot).toBe(r);
      expect(st.payeeGraceOver).toBe(rustGrace(true, r, CAPTURE_SLOT));
      // An 8-aligned read (if rustc had padded `resolved_slot`) would land on different bytes.
      expect(u64(m.bytes, MARKET_GROUP_OFF + 680)).not.toBe(r);
    }
  });

  it("variant D (rc23 engine) real bytes: mode 0 @658, resolved_slot 0 @659; stamped Resolved rows follow 659 and the grace edge", () => {
    for (const name of ["2xM857tp", "8Q7pdNVE"]) {
      const m = byName(name);
      expect(m.bytes[MARKET_GROUP_OFF + 658]).toBe(0);
      expect(B.readCreatorFeeClaimStateV22(m.bytes, 0).resolvedSlot).toBe(u64(m.bytes, MARKET_GROUP_OFF + 659));
      m.bytes[MARKET_GROUP_OFF + 658] = 1;
      for (const r of [1n, CAPTURE_SLOT, U64_MAX - GRACE, U64_MAX - GRACE + 1n]) {
        setU64(m.bytes, MARKET_GROUP_OFF + 659, r);
        for (const now of [null, r - 1n, r + GRACE - 1n, r + GRACE, U64_MAX]) {
          if (now !== null && (now < 0n || now > U64_MAX)) continue;
          const st = B.readCreatorFeeClaimStateV22(m.bytes, 0, now);
          expect([st.resolved, st.resolvedSlot, st.payeeGraceOver], `${name} r ${r} now ${now}`).toEqual([true, r, rustGrace(true, r, now)]);
        }
      }
    }
  });

  it("5-slot real market: every asset index reads the same header resolved_slot / mode (not a per-row value)", () => {
    const m = byName("2xhsLP9N");
    m.bytes[MARKET_GROUP_OFF + 674] = 1;
    setU64(m.bytes, MARKET_GROUP_OFF + 675, 520_000_123n);
    const got = Array.from({ length: m.slots }, (_, i) => B.readCreatorFeeClaimStateV22(m.bytes, i, 520_000_123n + GRACE));
    expect(got.map((s) => [s.resolved, s.resolvedSlot, s.payeeGraceOver])).toEqual(Array(5).fill([true, 520_000_123n, true]));
  });
});

describe("lead 3: route / payeeFlag = claim_route(asset_admin, p4 bit 3)", () => {
  it("every p4 byte x {real admin, burned} on every real slot: payeeFlag == bit 3, route == cfp:91", () => {
    const bad: string[] = [];
    let rows = 0;
    for (const m of markets()) {
      const keep = m.bytes.slice();
      for (let i = 0; i < m.slots; i++) {
        const s = slotOff(m, i);
        const real = keep.slice(s + PROFILE_ADMIN, s + PROFILE_ADMIN + 32);
        for (const admin of [real, new Uint8Array(32)]) {
          m.bytes.set(admin, s + PROFILE_ADMIN);
          for (let p4 = 0; p4 < 256; p4++) {
            m.bytes[s + PROFILE_P4] = p4;
            rows++;
            const st = B.readCreatorFeeClaimStateV22(m.bytes, i);
            if (st.payeeFlag !== ((p4 & 8) !== 0) || st.route !== rustRoute(admin, p4)) bad.push(`${m.name} #${i} p4 ${p4}`);
          }
        }
      }
      m.bytes.set(keep);
    }
    expect(bad.slice(0, 10)).toEqual([]);
    expect(rows).toBe(13 * 2 * 256);
  });

  it("captured p4 bytes: Payee markets have bit 3 set; the 2 real Refused pots have a burned admin and bit 3 clear", () => {
    for (const [name, route] of [["G2wipz3k", "Payee"], ["2298qSZP", "Payee"], ["CRC2sowK", "Refused"], ["BYFuWyuo", "Refused"]] as const) {
      const m = byName(name);
      const s = slotOff(m, 0);
      expect((m.bytes[s + PROFILE_P4] & 8) !== 0, name).toBe(route === "Payee");
      expect(B.readCreatorFeeClaimStateV22(m.bytes, 0).route, name).toBe(route);
    }
  });
});

describe("lead 4: authorityEpoch = THIS asset's control-sequence authority_epoch (the tag 90 / 125 CAS input)", () => {
  it("5-slot real market: distinct per-asset epochs at slot+512+72 come back per asset; neighbours untouched", () => {
    const m = byName("2xhsLP9N");
    const keep = m.bytes.slice();
    const real = Array.from({ length: m.slots }, (_, i) => u64(m.bytes, slotOff(m, i) + EPOCH_OFF));
    expect(Array.from({ length: m.slots }, (_, i) => B.readCreatorFeeClaimStateV22(m.bytes, i).authorityEpoch)).toEqual(real);
    const vals = [3n, 1n << 40n, U64_MAX, 0n, 77n];
    vals.forEach((v, i) => setU64(m.bytes, slotOff(m, i) + EPOCH_OFF, v));
    expect(Array.from({ length: m.slots }, (_, i) => B.readCreatorFeeClaimStateV22(m.bytes, i).authorityEpoch)).toEqual(vals);
    // The 8 bytes either side (permissionless_resolve lane, reserved tail) are not the epoch.
    for (let i = 0; i < m.slots; i++) {
      m.bytes.set(keep);
      setU64(m.bytes, slotOff(m, i) + EPOCH_OFF - 8, 999n);
      setU64(m.bytes, slotOff(m, i) + EPOCH_OFF + 8, 999n);
      expect(B.readCreatorFeeClaimStateV22(m.bytes, i).authorityEpoch).toBe(real[i]);
    }
    m.bytes.set(keep);
  });

  it("a tag 90 built from the read epoch carries exactly the value v16:4005 compares (current == expected)", () => {
    const m = byName("2xM857tp");
    // The captured epoch is 0, so write a non-zero one first or a builder that dropped it would still pass.
    setU64(m.bytes, slotOff(m, 0) + EPOCH_OFF, 0x0102_0304_0506_0708n);
    const st = B.readCreatorFeeClaimStateV22(m.bytes, 0);
    const k = new PublicKey(FX.markets.find((x) => x.address.startsWith("2xM857tp"))!.address);
    const ixs = B.buildClaimCreatorFeeToPayeeIxsV22({
      programId: k, market: k, caller: k, assetIndex: 0, payee: k, vaultMint: k, vaultToken: k, amount: 1n,
      authorityEpoch: st.authorityEpoch, createPayeeAta: false,
    });
    const data = ixs[0].data;
    // tag 90 data: [90][amount u128][asset_index u16][authority_epoch u64] (27 B).
    expect(data.length).toBe(27);
    expect(data.readBigUInt64LE(19)).toBe(u64(m.bytes, slotOff(m, 0) + EPOCH_OFF));
  });
});
