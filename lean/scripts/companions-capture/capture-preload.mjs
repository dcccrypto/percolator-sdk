// Node --import preload for ONE companion e2e run. Records (a) every call of an instrumented client builder with its arguments and the
// instruction it returned (instrument.mjs wraps them) and (b) every transaction the e2e sends with its outcome, plus the latest bytes of
// the accounts those transactions touched (owner, lamports, data). Public data only: a Keypair argument is recorded as its public key.
// Env: CAPTURE_DIR (output dir). Output: calls.jsonl, txs.jsonl, accounts.json.
import fs from "node:fs";
import path from "node:path";
import { Connection, Transaction } from "@solana/web3.js";

const dir = process.env.CAPTURE_DIR;
if (!dir) throw new Error("CAPTURE_DIR not set");
fs.mkdirSync(dir, { recursive: true });
const callsFile = path.join(dir, "calls.jsonl"), txsFile = path.join(dir, "txs.jsonl"), accFile = path.join(dir, "accounts.json");

const isPk = (v) => v && typeof v === "object" && v.constructor?.name === "PublicKey" && typeof v.toBase58 === "function";
const isIx = (v) => v && typeof v === "object" && isPk(v.programId) && Array.isArray(v.keys) && v.data !== undefined;
const ixOut = (ix) => ({ programId: ix.programId.toBase58(), keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: !!k.isSigner, isWritable: !!k.isWritable })), data: Buffer.from(ix.data).toString("hex") });
function ser(v) {
  if (v === null || v === undefined) return v;
  const t = typeof v;
  if (t === "bigint") return { __big: v.toString() };
  if (t === "function") return { __fn: true };
  if (t !== "object") return v;
  if (isPk(v)) return { __pk: v.toBase58() };
  if (v.secretKey && isPk(v.publicKey)) return { __pk: v.publicKey.toBase58() }; // Keypair: never its secret
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return { __buf: Buffer.from(v).toString("hex") };
  if (Array.isArray(v)) return v.map(ser);
  if (isIx(v)) return { __ix: ixOut(v) };
  if (Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ser(x)]));
  return { __opaque: v.constructor?.name ?? "object" };
}
let seq = 0;
// A builder result is recorded when it is an instruction, an array of instructions, or an object carrying one in `.ix` (e.g. stakerDeposit(...).ix).
const ixResult = (r) => (isIx(r) ? ixOut(r) : Array.isArray(r) && r.length && r.every(isIx) ? r.map(ixOut) : r && typeof r === "object" && !Array.isArray(r) && isIx(r.ix) ? ixOut(r.ix) : null);
const isConn = (v) => v && typeof v === "object" && v.constructor?.name === "Connection" && typeof v.getAccountInfo === "function";
// Async builders (custody.transferPinnedNow / transferNow) read the chain. Their Connection argument is replaced by a recording proxy and stored as
// { __conn: [ { m, a, r } ... ] }: every RPC call the builder made, in order, with its arguments and result. The golden test replays the builder
// against a connection that serves exactly these reads.
const recordingConn = (conn, reads) => new Proxy(conn, { get(t, p) {
  const v = Reflect.get(t, p, t);
  if (typeof v !== "function" || typeof p !== "string" || !/^get/.test(p)) return typeof v === "function" ? v.bind(t) : v;
  return async (...a) => { const r = await v.apply(t, a); reads.push({ m: p, a: a.map(ser), r: ser(r) }); return r; };
} });
const record = (mod, name, args, r, reads, conns) => {
  try {
    const res = ixResult(r);
    if (!res) return;
    const sargs = args.map((a, i) => (conns.has(i) ? { __conn: reads } : ser(a)));
    fs.appendFileSync(callsFile, JSON.stringify({ seq: seq++, mod, fn: name, args: sargs, result: res }) + "\n");
  } catch (e) { fs.appendFileSync(callsFile, JSON.stringify({ seq: seq++, mod, fn: name, recordError: String(e) }) + "\n"); }
};
globalThis.__cap_wrap = (mod, name, f) => {
  if (typeof f !== "function") return f;
  return function (...args) {
    const reads = [], conns = new Set();
    const isAsync = f.constructor?.name === "AsyncFunction";
    const used = args.map((a, i) => (isAsync && isConn(a) ? (conns.add(i), recordingConn(a, reads)) : a));
    const r = f.apply(this, used);
    if (r && typeof r.then === "function") return r.then((v) => { record(mod, name, args, v, reads, conns); return v; });
    record(mod, name, args, r, reads, conns);
    return r;
  };
};

const SKIP_OWNERS = new Set(["11111111111111111111111111111111", "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "BPFLoaderUpgradeab1e11111111111111111111111", "ComputeBudget111111111111111111111111111111"]);
// Accounts of any size are kept (RelayRoot 10,048 B, FeedRegistry 11,328 B); the cap only guards against a runaway account.
const MAX_ACCOUNT_BYTES = Number(process.env.CAPTURE_MAX_ACCOUNT_BYTES ?? 1_048_576);
const acc = {};
const flush = () => fs.writeFileSync(accFile, JSON.stringify(acc, null, 1));
const errCode = (e) => {
  const text = `${e?.message ?? e} ${(e?.logs ?? e?.transactionLogs ?? []).join(" ")}`;
  const m = /custom program error: 0x([0-9a-f]+)/i.exec(text);
  return { code: m ? parseInt(m[1], 16) : null, message: String(e?.message ?? e).slice(0, 300) };
};
async function snapshot(conn, ixs, n) {
  const keys = [...new Set(ixs.flatMap((i) => i.keys.filter((k) => k.isWritable || !(k.pubkey in acc)).map((k) => k.pubkey)))];
  const infos = await conn.getMultipleAccountsInfo(keys.map((k) => new PK(k)), "confirmed").catch(() => []);
  infos.forEach((info, i) => {
    if (!info || SKIP_OWNERS.has(info.owner.toBase58()) || info.data.length === 0 || info.data.length > MAX_ACCOUNT_BYTES) return;
    acc[keys[i]] = { owner: info.owner.toBase58(), lamports: info.lamports, afterTx: n, data: Buffer.from(info.data).toString("base64") };
  });
  flush();
}
const orig = Connection.prototype.sendRawTransaction;
let txn = 0;
Connection.prototype.sendRawTransaction = async function (raw, opts) {
  let ixs = null;
  try { ixs = Transaction.from(raw).instructions.map(ixOut); } catch { /* versioned or unparsable: recorded without instructions */ }
  const n = txn++;
  try {
    const sig = await orig.call(this, raw, opts);
    try { await this.confirmTransaction(sig, "confirmed"); } catch { /* the caller confirms too */ }
    fs.appendFileSync(txsFile, JSON.stringify({ n, ok: true, sig, ixs }) + "\n");
    if (ixs) await snapshot(this, ixs, n);
    return sig;
  } catch (e) {
    fs.appendFileSync(txsFile, JSON.stringify({ n, ok: false, ...errCode(e), ixs }) + "\n");
    throw e;
  }
};
// Versioned transactions (the earn-tranche e2e sends oversized transactions through an address lookup table): Connection.sendTransaction
// forwards them to the RPC directly, so they are recorded here, with their lookup-table accounts resolved.
const origSend = Connection.prototype.sendTransaction;
Connection.prototype.sendTransaction = async function (tx, ...rest) {
  if (!(tx && tx.message && Array.isArray(tx.message.compiledInstructions))) return origSend.call(this, tx, ...rest);
  const m = tx.message;
  let ixs = null;
  try {
    const keys = [...m.staticAccountKeys];
    const ro = [];
    for (const l of m.addressTableLookups ?? []) {
      const t = (await this.getAddressLookupTable(l.accountKey, { commitment: "confirmed" })).value;
      for (const i of l.writableIndexes) keys.push(t.state.addresses[i]);
      for (const i of l.readonlyIndexes) ro.push(t.state.addresses[i]);
    }
    keys.push(...ro);
    const signerCount = m.header.numRequiredSignatures;
    const isSigner = (i) => i < signerCount;
    const nStatic = m.staticAccountKeys.length;
    const isWritable = (i) => i < nStatic ? (i < signerCount - m.header.numReadonlySignedAccounts || (i >= signerCount && i < nStatic - m.header.numReadonlyUnsignedAccounts)) : i < nStatic + (keys.length - nStatic - ro.length);
    ixs = m.compiledInstructions.map((ci) => ({ programId: keys[ci.programIdIndex].toBase58(),
      keys: ci.accountKeyIndexes.map((i) => ({ pubkey: keys[i].toBase58(), isSigner: isSigner(i), isWritable: isWritable(i) })), data: Buffer.from(ci.data).toString("hex") }));
  } catch { /* recorded without instructions */ }
  const n = txn++;
  try {
    const sig = await origSend.call(this, tx, ...rest);
    try { await this.confirmTransaction(sig, "confirmed"); } catch { /* the caller confirms too */ }
    fs.appendFileSync(txsFile, JSON.stringify({ n, ok: true, sig, ixs, versioned: true }) + "\n");
    if (ixs) await snapshot(this, ixs, n);
    return sig;
  } catch (e) {
    fs.appendFileSync(txsFile, JSON.stringify({ n, ok: false, ...errCode(e), ixs, versioned: true }) + "\n");
    throw e;
  }
};
import { PublicKey as PK } from "@solana/web3.js";
