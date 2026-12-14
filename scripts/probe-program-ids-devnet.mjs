#!/usr/bin/env node
// Read-only devnet probe for the v2.2 program ids (refreshes the `devnet` block of
// test/fixtures/program-ids-declare-id-2026-12-10.json). Only getAccountInfo; sends nothing.
// IDS mirrors PROGRAM_IDS_DEVNET_V22 (plain node, no TS import). Output is a superset of the
// fixture rows; copy the matching fields across by hand.
//
//   node scripts/probe-program-ids-devnet.mjs [rpcUrl] > /tmp/probe.json
import { Connection, PublicKey } from "@solana/web3.js";

const RPC = process.argv[2] ?? "https://api.devnet.solana.com";
const UPGRADEABLE = "BPFLoaderUpgradeab1e11111111111111111111111";
const IDS = {
  percolator: "6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM",
  matcher: "AsHvEJ8zNctKmdeS57H5E4w6nkTLi3bPVpd6ZCLc2ayN",
  nft: "27LWmR72Ru1NCkbN2xgxB7BgYcTUrU7qeEJoV3D8sZh1",
  vault: "7JrgAUHi4PxaRv5JKHoGAxodDFbozYexpERei66Xgq4V",
};

const conn = new Connection(RPC, "confirmed");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { rpc: RPC, probedAt: new Date().toISOString(), slot: await conn.getSlot(), ids: {} };
for (const [name, id] of Object.entries(IDS)) {
  const prog = await conn.getAccountInfo(new PublicKey(id));
  const row = { id, exists: !!prog };
  if (prog) {
    row.executable = prog.executable;
    row.owner = prog.owner.toBase58();
    row.ownerIsUpgradeableLoader = row.owner === UPGRADEABLE;
    row.dataLen = prog.data.length;
    // UpgradeableLoaderState::Program = u32 LE tag 2 + 32-byte programdata address.
    row.stateTag = prog.data.length >= 4 ? prog.data.readUInt32LE(0) : null;
    if (row.stateTag === 2 && prog.data.length >= 36) {
      const pd = new PublicKey(prog.data.subarray(4, 36));
      row.programData = pd.toBase58();
      row.programDataDerived =
        PublicKey.findProgramAddressSync([new PublicKey(id).toBuffer()], new PublicKey(UPGRADEABLE))[0].toBase58();
      await sleep(1500);
      const pdi = await conn.getAccountInfo(pd, { dataSlice: { offset: 0, length: 45 } });
      row.programDataExists = !!pdi;
      if (pdi) {
        row.programDataOwner = pdi.owner.toBase58();
        // UpgradeableLoaderState::ProgramData = tag 3, slot u64, Option<Pubkey> authority.
        row.programDataTag = pdi.data.readUInt32LE(0);
        row.lastDeploySlot = Number(pdi.data.readBigUInt64LE(4));
      }
    }
  }
  out.ids[name] = row;
  await sleep(1500);
}
console.log(JSON.stringify(out, null, 2));
