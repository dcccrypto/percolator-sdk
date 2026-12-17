// Integration: a subset of the GREEN local e2e flow, driven ONLY through @percolator/lean, against a live local
// validator that already runs Toly's deployed stack (see scripts/it-run.sh). Skipped unless LEAN_IT_RPC /
// LEAN_IT_MANIFEST / LEAN_IT_FUNDER are set. Flow: fund user -> portfolio+deposit -> open ETH long -> oracle read ->
// pool + vault requests -> close -> withdraw -> close account -> (after the 300-slot delay) pool + vault withdrawals.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, appendFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import {
  LeanClient, deploymentFromManifest, sendIxs, customErrorCode, describeLeanError, signersOf, realizeFlatLegs, POS_SCALE, SIDE,
} from "../../src/index.js";

const RPC = process.env.LEAN_IT_RPC, MANIFEST = process.env.LEAN_IT_MANIFEST, FUNDER = process.env.LEAN_IT_FUNDER;
const enabled = !!(RPC && MANIFEST && FUNDER);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usd = (n: number) => BigInt(Math.round(n * 1e6));

describe.skipIf(!enabled)("integration: e2e subset through @percolator/lean (local surfpool + deployed d8dee78 stack)", () => {
  let conn: Connection, c: LeanClient, funder: Keypair;
  const user = Keypair.generate(), pfl = Keypair.generate(), poolRc = Keypair.generate(), vaultRc = Keypair.generate();
  let userToken: PublicKey;
  const usdcOf = async () => BigInt((await conn.getTokenAccountBalance(userToken, "confirmed")).value.amount);

  /** send; retry the transient oracle-timing refusals exactly like upstream's own phase tool (126 oracleSameSlot, 106 oracleStale, 122 stalePortfolioLeg) */
  async function send(build: () => Promise<import("@solana/web3.js").TransactionInstruction[]>, extra: Keypair[] = []) {
    let last: unknown;
    for (let i = 0; i < 6; i++) {
      const ixs = await build();
      const need = signersOf(ixs).filter((k) => !k.equals(user.publicKey));
      for (const k of need) if (!extra.some((e) => e.publicKey.equals(k))) throw new Error(`test bug: ${k.toBase58()} must sign but its keypair was not supplied`);
      try { return await sendIxs(conn, user, ixs, extra); }
      catch (e) { last = e; const code = customErrorCode(e); if (code !== null && [126, 106, 122].includes(code)) { await sleep(1500); continue; } throw e; }
    }
    throw last;
  }
  const refused = async (build: () => Promise<import("@solana/web3.js").TransactionInstruction[]>, extra: Keypair[] = []) => {
    try { await sendIxs(conn, user, await build(), extra); } catch (e) { return customErrorCode(e); }
    return "landed" as const;
  };
  async function waitSlot(target: bigint) { for (;;) { const s = BigInt(await conn.getSlot("confirmed")); if (s >= target) return; await sleep(Math.min(5000, Number(target - s) * 400 + 300)); } }

  beforeAll(async () => {
    conn = new Connection(RPC!, "confirmed");
    funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FUNDER!, "utf8"))));
    c = new LeanClient(conn, deploymentFromManifest(JSON.parse(readFileSync(MANIFEST!, "utf8"))));
    await sendIxs(conn, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: user.publicKey, lamports: LAMPORTS_PER_SOL })]);
    const dex = await c.getDex();
    userToken = (await getOrCreateAssociatedTokenAccount(conn, funder, dex.quoteMint, user.publicKey)).address;
    await mintTo(conn, funder, dex.quoteMint, userToken, funder, 500_000_000n); // $500 test USDC (funder = mint authority of the local test mint)
  });

  it("deployment on the validator is the pinned build: Dex decodes, 2 markets ACTIVE, invariants hold", async () => {
    const ms = await c.getMarkets();
    expect(Object.keys(ms).sort()).toEqual(["BTC", "ETH"]);
    for (const m of Object.values(ms)) expect(m.market.status).toBe(0);
    expect(await c.checkInvariants()).toMatchObject({ ok: true });
  });

  it("createPortfolio + deposit $100 lands in ONE transaction; capital == 100 USDC and the wallet paid it", async () => {
    const before = await usdcOf();
    await send(async () => [...(await c.createPortfolio({ owner: user.publicKey, portfolio: pfl.publicKey })), ...(await c.deposit({ portfolio: pfl.publicKey, depositor: user.publicKey, sourceToken: userToken, amount: usd(100) }))], [pfl]);
    expect((await c.getPortfolio(pfl.publicKey))!.capital).toBe(usd(100));
    expect(before - (await usdcOf())).toBe(usd(100));
    expect(await c.checkInvariants()).toMatchObject({ ok: true });
  });

  it("getOracle reads a FRESH feed (the e2e price driver is running): feed price within 1% of the mark", async () => {
    const o = await c.getOracle("ETH");
    expect(o.feed?.priceE6).toBeTruthy();
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    expect(nowSec - o.feed!.publishTime).toBeLessThan(120n);
    const diff = o.feed!.priceE6! > o.mark ? o.feed!.priceE6! - o.mark : o.mark - o.feed!.priceE6!;
    expect(diff * 100n).toBeLessThan(o.mark);
  });

  it("openPosition: LONG ETH ~$20 via the OracleAmm (several fills if the matcher clamps); portfolio shows the leg; the LP hands its inventory over (OI unchanged)", async () => {
    const mk = (await c.getMarket("ETH")).market, oiBefore = mk.oiLong;
    const want = (usd(20) * POS_SCALE) / mk.markPrice;
    // On this deploy the OracleAmm's LP portfolio is the counterparty and holds an ETH LONG (the e2e's cross "prize" position).
    // A NETTED taker LONG therefore reduces that inventory and hands it to the taker: market OI is unchanged, the LP leg shrinks by the taker's fill.
    const lpEthLeg = async () => (await c.getVault()).portfolio.legs.find((l) => c.symbolOf(l.market) === "ETH" && l.rawBasis > 0n);
    const lpBefore = await lpEthLeg();
    expect(lpBefore?.sideName, "premise: LP holds an ETH long in this deployment").toBe("long");
    for (let i = 0; i < 12; i++) {
      const have = (await c.getPositions(pfl.publicKey)).find((p) => p.symbol === "ETH")?.rawBasis ?? 0n;
      if (have * 100n >= want * 97n) break;
      await send(() => c.openPosition({ portfolio: pfl.publicKey, taker: user.publicKey, symbol: "ETH", side: "long", qty: want - have }));
    }
    const pos = (await c.getPositions(pfl.publicKey)).find((p) => p.symbol === "ETH")!;
    expect(pos.side).toBe("long");
    expect(pos.rawBasis * 100n).toBeGreaterThanOrEqual(want * 97n);
    const lpAfter = await lpEthLeg(), oiAfter = (await c.getMarket("ETH")).market.oiLong;
    if (process.env.LEAN_IT_OBS) appendFileSync(process.env.LEAN_IT_OBS, `ETH oiLong ${oiBefore} -> ${oiAfter}; LP ETH ${lpBefore!.rawBasis} -> ${lpAfter?.rawBasis}; taker ${pos.side}:${pos.rawBasis}\n`);
    expect(oiAfter).toBe(oiBefore);
    expect(lpBefore!.rawBasis - (lpAfter?.rawBasis ?? 0n)).toBe(pos.rawBasis);
    expect(await c.checkInvariants()).toMatchObject({ ok: true });
  });

  it("refusals decode: a naive over-size BTC LONG is refused by the matcher with a named oracleAmm error (inventory cap), nothing moves", async () => {
    const dep = (await c.getPortfolio(pfl.publicKey))!.capital;
    const code = await refused(() => c.openPosition({ portfolio: pfl.publicKey, taker: user.publicKey, symbol: "BTC", side: "long", qty: 900_000n }));
    expect(typeof code).toBe("number");
    expect(describeLeanError(code as number)).toMatch(/^(oracleAmm\.|execPriceClamp|insufficientMargin|oiLimitExceeded)/);
    expect((await c.getPortfolio(pfl.publicKey))!.capital).toBe(dep);
  });

  it("pools + vault: deposit into ETH buffer pool and the LP vault (fresh receipts), then queue both withdrawals", async () => {
    const poolBefore = await c.getPool("ETH", "buffer"), vaultBefore = await c.getVault();
    await send(() => c.poolDeposit({ symbol: "ETH", kind: "buffer", owner: user.publicKey, receipt: poolRc.publicKey, freshReceipt: true, sourceToken: userToken, amount: usd(5), minShares: 1n }), [poolRc]);
    const poolAfter = await c.getPool("ETH", "buffer");
    expect(poolAfter.nav - poolBefore.nav).toBe(usd(5));
    expect(poolAfter.pool.totalShares).toBeGreaterThan(poolBefore.pool.totalShares);

    await send(() => c.vaultDeposit({ owner: user.publicKey, receipt: vaultRc.publicKey, freshReceipt: true, sourceToken: userToken, amount: usd(10), minSharesOut: 1n }), [vaultRc]);
    const vaultAfter = await c.getVault(), [rc] = await c.getVaultReceipts({ owner: user.publicKey });
    expect(rc.data.shares).toBeGreaterThan(0n);
    expect(vaultAfter.state.totalShares - vaultBefore.state.totalShares).toBe(rc.data.shares);

    const pr = (await c.getPoolReceipts("ETH", "buffer", { owner: user.publicKey }))[0];
    await send(() => c.poolRequestWithdraw({ symbol: "ETH", kind: "buffer", owner: user.publicKey, receipt: poolRc.publicKey, shares: pr.data.shares }));
    await send(() => c.vaultRequestWithdraw({ owner: user.publicKey, receipt: vaultRc.publicKey, shares: rc.data.shares }));
    expect((await c.getVaultReceipts({ owner: user.publicKey }))[0].data.pendingWithdrawShares).toBe(rc.data.shares);
    // before the delay: refused (vault lockup/delay 501 in the e2e's L9; the buffer pool's own timer 513)
    expect(await refused(() => c.vaultWithdraw({ owner: user.publicKey, receipt: vaultRc.publicKey, destToken: userToken, burnShares: rc.data.shares }))).not.toBe("landed");
  });

  it("closePosition until flat, realise leftover PnL, withdraw ALL capital in one refreshed transaction, then closePortfolio returns the rent", async () => {
    for (let i = 0; i < 12; i++) {
      const held = (await c.getPositions(pfl.publicKey)).find((p) => p.symbol === "ETH" && p.rawBasis > 0n);
      if (!held) break;
      await send(() => c.closePosition({ portfolio: pfl.publicKey, taker: user.publicKey, symbol: "ETH" }));
    }
    expect((await c.getPositions(pfl.publicKey)).filter((p) => p.rawBasis > 0n)).toHaveLength(0);
    const flat = await realizeFlatLegs(conn, pfl.publicKey, { percolator: c.programs.percolator });
    if (flat.length) await send(async () => flat);
    const cap = (await c.getPortfolio(pfl.publicKey))!.capital, before = await usdcOf();
    expect(cap).toBeGreaterThan(usd(80));   // ~$100 less fees/PnL of a ~$20 round trip
    expect(cap).toBeLessThan(usd(120));
    await send(() => c.withdraw({ portfolio: pfl.publicKey, owner: user.publicKey, destToken: userToken }));
    expect((await usdcOf()) - before).toBe(cap);
    await send(async () => c.closePortfolio({ portfolio: pfl.publicKey, owner: user.publicKey, rentDestination: user.publicKey }));
    expect(await c.getPortfolio(pfl.publicKey).then((p) => p === null || p.capital === 0n)).toBe(true);
    expect(await c.checkInvariants()).toMatchObject({ ok: true });
  });

  it("after the 300-slot delay both queued withdrawals pay out; wallet gets the pool deposit back and ~the vault deposit; invariants hold", async () => {
    const pool = await c.getPool("ETH", "buffer"), vr = (await c.getVaultReceipts({ owner: user.publicKey }))[0];
    const pr = (await c.getPoolReceipts("ETH", "buffer", { owner: user.publicKey }))[0];
    await waitSlot(pr.data.withdrawUnlockSlot > vr.data.withdrawUnlockSlot ? pr.data.withdrawUnlockSlot : vr.data.withdrawUnlockSlot);
    await waitSlot(pr.data.withdrawUnlockSlot);
    await waitSlot(vr.data.withdrawUnlockSlot);
    const before = await usdcOf();
    await send(() => c.poolWithdraw({ symbol: "ETH", kind: "buffer", owner: user.publicKey, receipt: poolRc.publicKey, destToken: userToken, burnShares: pr.data.shares }));
    const afterPool = await usdcOf();
    expect(afterPool - before).toBeGreaterThan(usd(4.9));
    expect(afterPool - before).toBeLessThanOrEqual(usd(5));
    expect(pool.kind).toBe("buffer");
    await send(() => c.vaultWithdraw({ owner: user.publicKey, receipt: vaultRc.publicKey, destToken: userToken, burnShares: vr.data.shares }));
    const gotVault = (await usdcOf()) - afterPool;
    expect(gotVault).toBeGreaterThan(usd(9.9));
    expect(gotVault).toBeLessThan(usd(10.2));
    expect(await c.checkInvariants()).toMatchObject({ ok: true });
  });
});
