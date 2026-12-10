// Offline analysis of out/raw.json (no RPC). Runs every NFT-program-owned account through src/abi/nft.ts and
// cross-checks the decoded keys against the live accounts they point at.
// Usage: SDK_DIR=<sdk checkout> npx tsx analyze.mts <outDir>
import { readFileSync, writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
const W = (process.env.SDK_DIR ?? "/Users/khubair/agent-work/wt/J-20261209-SDK-REPORT-NFTDECODEDEVNETCENSUS") + "/src";
const nft = await import(`${W}/abi/nft.ts`);
const slab = await import(`${W}/solana/slab.ts`);
const cfg = await import(`${W}/config/program-id-strings.ts`);
const outDir = process.argv[2] ?? "out";
const raw = JSON.parse(readFileSync(`${outDir}/raw.json`, "utf8"));

const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const EXTRA_METAS_DISC = "692565c54bfb661a"; // SPL transfer-hook ExtraAccountMetaList (Execute) TLV discriminator
const NFT_MAGIC_HEX = "0054464e43524550"; // 0x5045_5243_4e46_5400 LE ("\0TFNCREP")
const ZERO = PublicKey.default.toBase58();
const WRAPPER_BY_NFT: Record<string, string[]> = {
  [cfg.PROGRAM_IDS_DEVNET_V22.nft]: [cfg.PROGRAM_IDS_DEVNET_V22.percolator, "5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe"],
  [cfg.PROGRAM_IDS_DEVNET_V1.nft]: [cfg.PROGRAM_IDS_DEVNET_V1.percolator],
};
const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const buf = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));
const pk = (d: Uint8Array, o: number) => new PublicKey(d.subarray(o, o + 32)).toBase58();

// Portfolio read: SDK parser first; on throw, the static-offset fallback for the 9,563 B layout the slab.ts
// module constants describe (marketGroup 16, legs 356 stride 152, portfolio_id 9539).
function readPortfolio(d: Uint8Array): { via: string; marketGroupId: string; portfolioId: bigint; owner: string; legs: { active: boolean; assetIndex: number; marketId: bigint }[]; sdkErr?: string } {
  try {
    const p = slab.parsePortfolioV17(d);
    return { via: "parsePortfolioV17", marketGroupId: p.marketGroupId.toBase58(), portfolioId: p.portfolioId, owner: p.owner.toBase58(), legs: p.legs.map((l: any) => ({ active: !!l.active, assetIndex: l.assetIndex, marketId: BigInt(l.marketId) })) };
  } catch (e: any) {
    if (d.length !== 9563) throw e;
    const legs = [];
    for (let i = 0; i < 16; i++) { const b = 356 + i * 152; legs.push({ active: d[b] !== 0, assetIndex: dv(d).getUint32(b + 1, true), marketId: dv(d).getBigUint64(b + 5, true) }); }
    return { via: "fallback-9563", sdkErr: String(e?.message ?? e).slice(0, 120), marketGroupId: pk(d, 16), portfolioId: dv(d).getBigUint64(9539, true), owner: pk(d, 116), legs };
  }
}

type Row = { pid: string; addr: string; len: number; kind: string; status: string; reason?: string; sanity: string[]; info: string[]; decoded?: any };
const rows: Row[] = [];
const ser = (x: any) => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v)));

for (const p of raw.programs) {
  const pid = new PublicKey(p.pid);
  const accts: Record<string, any> = p.accounts;
  const [mintAuth] = nft.deriveMintAuthority(pid);
  for (const [addr, a] of Object.entries(accts)) {
    const r: Row = { pid: p.pid, addr, len: 0, kind: "?", status: "?", sanity: [], info: [] };
    rows.push(r);
    if (!a) { r.status = "vanished"; continue; }
    const d = buf(a.data);
    r.len = d.length;
    const head = Buffer.from(d.subarray(0, 8)).toString("hex");
    r.kind = head === NFT_MAGIC_HEX ? "PositionNft" : head === EXTRA_METAS_DISC ? "ExtraAccountMetaList" : `other:${head}`;
    if (r.kind === "ExtraAccountMetaList") {
      // Not a PositionNft: the decoder must refuse it (bad magic), and it must be the extra-metas PDA of some NFT's mint.
      try { nft.parsePositionNftAccount(d); r.status = "decoded-non-nft"; r.sanity.push("decoder accepted ExtraAccountMetaList"); }
      catch (e: any) { r.status = "refused-ok"; r.reason = String(e?.message ?? e); }
      continue;
    }
    let s: any;
    try { s = nft.parsePositionNftAccount(d); r.status = "ok"; }
    catch (e: any) { r.status = "throw"; r.reason = String(e?.message ?? e).replace(/\d+/g, "N"); continue; }
    r.decoded = ser(s);
    // Field sanity.
    if (d.length !== nft.POSITION_NFT_STATE_LEN && d.length !== nft.POSITION_NFT_LEGACY_V2_LEN) r.sanity.push(`impossible size ${d.length}`);
    if (s.isLegacyV2 !== (d.length === 199)) r.sanity.push(`legacy flag ${s.isLegacyV2} vs len ${d.length}`);
    for (const [k, v] of [["portfolioAccount", s.portfolioAccount], ["nftMint", s.nftMint], ["positionOwnerAtMint", s.positionOwnerAtMint], ["lastHolder", s.lastHolder], ["portfolioMarketGroup", s.portfolioMarketGroup]] as const) {
      if (v !== null && (v as PublicKey).toBase58() === ZERO) r.sanity.push(`zero ${k}`);
    }
    if (s.sideAtMint > 1) r.sanity.push(`sideAtMint ${s.sideAtMint}`);
    if (s.sideAtMint <= 1 && s.basisPosQAtMint !== 0n && (s.basisPosQAtMint < 0n) !== (s.sideAtMint === 1)) r.sanity.push(`basis sign ${s.basisPosQAtMint} vs side ${s.sideAtMint}`);
    if (s.basisPosQAtMint === 0n) r.info.push("basisPosQAtMint 0");
    const mintedSec = Number(s.mintedAt);
    if (mintedSec < 1.6e9 || mintedSec > Date.now() / 1000 + 60) r.sanity.push(`mintedAt ${s.mintedAt} implausible`);
    // PDA re-derivation (seed = market_id, #108) and the bump the account stores.
    const [pda, bump] = nft.deriveNftPda(s.portfolioAccount, s.marketIdAtMint, pid);
    if (pda.toBase58() !== addr) {
      const [byAsset] = nft.deriveNftPda(s.portfolioAccount, s.assetIndex, pid);
      r.sanity.push(`PDA mismatch (derived ${pda.toBase58().slice(0, 8)}; asset-index seed ${byAsset.toBase58() === addr ? "MATCHES" : "no"})`);
    } else if (bump !== s.bump) r.sanity.push(`bump ${s.bump} != derived ${bump}`);
    // Extra-account-metas PDA for the mint should be an account of the same program.
    const [xm] = nft.deriveExtraAccountMetas(s.nftMint, pid);
    if (!accts[xm.toBase58()]) r.info.push("extra-metas PDA absent");
    // Cross-check: NFT mint.
    const m = raw.refs[s.nftMint.toBase58()];
    if (!m) r.info.push("mint closed");
    else {
      const md = buf(m.data);
      if (m.owner !== TOKEN_2022) r.sanity.push(`mint owner ${m.owner.slice(0, 8)}`);
      else {
        const supply = dv(md).getBigUint64(36, true), decimals = md[44], hasAuth = dv(md).getUint32(0, true) === 1;
        if (decimals !== 0) r.sanity.push(`mint decimals ${decimals}`);
        if (supply !== 1n) r.info.push(`mint supply ${supply}`);
        if (hasAuth && pk(md, 4) !== mintAuth.toBase58()) r.info.push(`mint authority ${pk(md, 4).slice(0, 8)} != mint_authority PDA`);
      }
    }
    // Cross-check: portfolio (wrapper account), its market group, and the leg the NFT wraps.
    const wrappers = WRAPPER_BY_NFT[p.pid] ?? [];
    const pa = raw.refs[s.portfolioAccount.toBase58()];
    if (!pa) { r.info.push("portfolio closed"); continue; }
    if (!wrappers.includes(pa.owner)) { r.sanity.push(`portfolio owner ${pa.owner.slice(0, 8)} not a paired wrapper`); continue; }
    let pf;
    try { pf = readPortfolio(buf(pa.data)); } catch (e: any) { r.sanity.push(`portfolio unreadable: ${String(e?.message ?? e).slice(0, 80)}`); continue; }
    r.info.push(`portfolio via ${pf.via}${pf.sdkErr ? ` (sdk: ${pf.sdkErr.replace(/\d+/g, "N")})` : ""}`);
    const mg = raw.refs[pf.marketGroupId];
    if (!mg) r.sanity.push("portfolio market group missing");
    else if (mg.owner !== pa.owner) r.sanity.push(`market group owner ${mg.owner.slice(0, 8)} != portfolio owner`);
    if (s.portfolioMarketGroup) {
      if (s.portfolioMarketGroup.toBase58() !== pf.marketGroupId) r.sanity.push("portfolioMarketGroup != live portfolio marketGroupId");
      if (!nft.isNftCurrentForPortfolio(s, { marketGroupId: new PublicKey(pf.marketGroupId), portfolioId: pf.portfolioId })) r.info.push("stale incarnation");
    } else if (nft.isNftCurrentForPortfolio(s, { marketGroupId: new PublicKey(pf.marketGroupId), portfolioId: pf.portfolioId })) r.sanity.push("legacy v2 reported current");
    const leg = pf.legs.find((l) => l.active && l.marketId === s.marketIdAtMint);
    if (!leg) r.info.push("no active leg with marketIdAtMint");
    else if (leg.assetIndex !== s.assetIndex) r.sanity.push(`leg assetIndex ${leg.assetIndex} != nft assetIndex ${s.assetIndex}`);
    else r.info.push("live leg matches (marketId+assetIndex)");
  }
}

// Census table.
const by = (f: (r: Row) => string | undefined) => { const m = new Map<string, string[]>(); for (const r of rows) { const k = f(r); if (k === undefined) continue; m.set(k, [...(m.get(k) ?? []), r.addr]); } return m; };
const lines: string[] = [];
lines.push(`rpc ${raw.rpcHost} fetched ${raw.at} slots ${raw.slotStart}..${raw.slotEnd}`);
for (const p of raw.programs) lines.push(`program ${p.pid}: ${Object.keys(p.accounts).length} accounts (${p.label})`);
const sec = (title: string, m: Map<string, string[]>) => { lines.push(`\n${title}`); if (m.size === 0) lines.push("  (none)"); for (const [k, v] of [...m].sort()) lines.push(`  ${String(v.length).padStart(4)}  ${k}  e.g. ${v.slice(0, 3).join(", ")}`); };
sec("by kind/size", by((r) => `${r.kind} ${r.len}B ${r.pid.slice(0, 8)}`));
sec("decode status", by((r) => `${r.kind}: ${r.status}`));
sec("throws by reason", by((r) => (r.status === "throw" ? r.reason : undefined)));
const san = new Map<string, string[]>(); const inf = new Map<string, string[]>();
for (const r of rows) { for (const x of r.sanity) san.set(x, [...(san.get(x) ?? []), r.addr]); for (const x of r.info) inf.set(x, [...(inf.get(x) ?? []), r.addr]); }
sec("field sanity failures", san);
sec("cross-check facts (not failures)", inf);
lines.push(`\nTOTAL ${rows.length}  PositionNft ${rows.filter((r) => r.kind === "PositionNft").length}  ok ${rows.filter((r) => r.status === "ok").length}  throws ${rows.filter((r) => r.status === "throw").length}  sanity-failing accounts ${rows.filter((r) => r.sanity.length).length}`);
writeFileSync(`${outDir}/census.txt`, lines.join("\n") + "\n");
writeFileSync(`${outDir}/rows.json`, JSON.stringify(rows, null, 1));
console.log(lines.join("\n"));
