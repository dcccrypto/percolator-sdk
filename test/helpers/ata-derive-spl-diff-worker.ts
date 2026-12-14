/**
 * worker_threads shard for test/ata-derive-spl-diff.test.ts.
 *
 * For each seed it makes the on-curve owner (Keypair.fromSeed), then for every (mint, program) pair
 * runs spl.getAssociatedTokenAddressSync(mint, owner, false, program) (reference) and our
 * getAtaSync(owner, mint, false, program); for every `asyncEvery`-th owner also our async getAta.
 * It posts hex strings only (a throw is "ERR:<class>:<message>"); the test compares on the main thread.
 */
import { parentPort, workerData } from "node:worker_threads";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as spl from "@solana/spl-token";
import { getAta, getAtaSync } from "../../src/solana/ata.js";

type Job = { seeds: Uint8Array[]; mints: Uint8Array[]; programs: Uint8Array[]; asyncEvery: number; first: number };

const hex = (k: PublicKey) => Buffer.from(k.toBytes()).toString("hex");
const errTag = (e: unknown) => `ERR:${(e as Error)?.constructor?.name}:${(e as Error)?.message}`;
function tag(f: () => PublicKey): string {
  try {
    return hex(f());
  } catch (e) {
    return errTag(e);
  }
}

const job = workerData as Job;
const mints = job.mints.map((m) => new PublicKey(m));
const programs = job.programs.map((p) => new PublicKey(p));

const owners: string[] = [];
const offCurve: number[] = [];
// Flat index: ((ownerIdx * programs) + programIdx) * mints + mintIdx.
const theirs: string[] = [];
const sync: string[] = [];
const asyncRows: { i: number; v: string }[] = [];
for (let o = 0; o < job.seeds.length; o++) {
  const owner = Keypair.fromSeed(job.seeds[o]).publicKey;
  owners.push(hex(owner));
  if (!PublicKey.isOnCurve(owner.toBytes())) offCurve.push(job.first + o);
  const doAsync = (job.first + o) % job.asyncEvery === 0;
  for (const program of programs) {
    for (const mint of mints) {
      const i = theirs.length;
      theirs.push(tag(() => spl.getAssociatedTokenAddressSync(mint, owner, false, program)));
      sync.push(tag(() => getAtaSync(owner, mint, false, program)));
      if (doAsync) {
        let v: string;
        try {
          v = hex(await getAta(owner, mint, false, program));
        } catch (e) {
          v = errTag(e);
        }
        asyncRows.push({ i, v });
      }
    }
  }
}
parentPort!.postMessage({ owners, offCurve, theirs, sync, asyncRows });
