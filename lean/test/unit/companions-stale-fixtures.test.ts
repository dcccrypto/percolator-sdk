import { describe, it, expect } from "vitest";
import { FIXTURE_NAMES, fixtureIsStale } from "../helpers/companions.js";

/**
 * Golden fixtures captured against client revisions older than the vendored ones: byte-level replays and account decodes of a stale fixture are
 * skipped (companions-golden / companions-decode / companions-reads / companions-vendor). Empty since the recapture of all seven at percolator-lean
 * int/lean-1217 6d01bec8 (lane lean-ship-r2). This list is exact: a re-vendor that makes a fixture stale must add its name here.
 */
const STALE: string[] = [];

describe("stale golden fixtures", () => {
  it("the stale set is exactly the recorded one", () => {
    expect(FIXTURE_NAMES.filter(fixtureIsStale).sort()).toEqual([...STALE].sort());
  });
});
