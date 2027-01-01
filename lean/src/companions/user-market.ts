/**
 * A market of a token without a Pyth feed: launched through our Launcher, priced by a FeedRelay from a feed of the PushFeed program. It is never
 * "verified" (no Activate). What makes it one of ours is read from the accounts themselves, all of one moment.
 */
import { PublicKey } from "@solana/web3.js";
import { parseMarket, type Market } from "../core2/accounts.js";
import { MARKET_SIZE } from "../core2/constants.js";
import type { ReadAccount } from "../core2/snapshot.js";
import { RELAY_CFG_SIZE, SOURCE_PUSH, deriveRelayPda, parseRelayCfg, userTermsOk } from "./feedrelay.js";
import { deriveSplitPda, type parseLauncherCfg, type parseMarketRecord } from "./launcher.js";
import { parseFeed } from "./pushfeed.js";
import { isUserMarket } from "./risk.js";

export interface UserMarket {
  relayCfg: PublicKey;
  /** the PushFeed feed that the relay reads; price null: it was closed, or made again under other pushers */ feed: ({ address: PublicKey } & Pick<ReturnType<typeof parseFeed>, "price" | "publishSlot" | "capUsd" | "paused" | "policyHash" | "set">) | { address: PublicKey; price: null };
  /** somebody halted the relay: no price, no openings */ halted: boolean;
}
export type UserMarketVerdict = { ok: true; user: UserMarket } | { ok: false; why: string };
/** The checks that `activate` makes for a verified market have no counterpart on the chain for these; this is the client's rule. */
export function userMarketOf(a: {
  address: PublicKey; record: ReturnType<typeof parseMarketRecord>; launcher: PublicKey; launcherCfgs: readonly PublicKey[];
  cfg: ReturnType<typeof parseLauncherCfg> | undefined; market: { address: PublicKey; account: ReadAccount | null }; relay: ReadAccount | null; feed: ReadAccount | null;
}): UserMarketVerdict {
  const no = (why: string): UserMarketVerdict => ({ ok: false, why }), { record: rec, cfg } = a, at = a.market.account;
  if (!a.launcherCfgs.some((c) => c.equals(rec.cfg)) || !cfg) return no("the record's launcher cfg is not one of this deployment");
  if (rec.oracleClass !== 1) return no("its price does not come from the feed relay");
  if (!at || !at.owner.equals(cfg.percolator) || at.data.length !== MARKET_SIZE) return no("the market is closed");
  let m: Market; try { m = parseMarket(at.data); } catch { return no("the market is closed"); }
  if (!m.dex.equals(cfg.dex) || m.marketId !== rec.marketId || !rec.market.equals(a.market.address)) return no("the record is for an earlier market at this address");
  if (!m.rewardRecipient.equals(deriveSplitPda(a.launcher, a.address)[0])) return no("the market does not pay its fees to this record");
  if (!isUserMarket(m) || !userTermsOk(m)) return no("the market does not have the terms of a user market");
  if (!a.relay || !a.relay.owner.equals(cfg.feedRelay) || a.relay.data.length !== RELAY_CFG_SIZE) return no("the market's relay is not set up yet");
  let relay: ReturnType<typeof parseRelayCfg>; try { relay = parseRelayCfg(a.relay.data); } catch { return no("the market's relay is not set up yet"); }
  if (relay.sourceType !== SOURCE_PUSH || !relay.market.equals(a.market.address) || relay.marketId !== m.marketId || !m.oracleAuth.equals(deriveRelayPda(cfg.feedRelay, a.relay.address)[0])) return no("the relay is not the one of this market");
  const base = { relayCfg: a.relay.address, halted: relay.halt !== 0 }, gone = { ok: true as const, user: { ...base, feed: { address: relay.sourceAccount, price: null } } };
  if (!a.feed || !a.feed.address.equals(relay.sourceAccount) || !a.feed.owner.equals(relay.sourceOwner)) return gone;
  let f: ReturnType<typeof parseFeed>; try { f = parseFeed(a.feed.data); } catch { return gone; }
  if (!f.set.toBuffer().equals(relay.sourceFeedId)) return gone; // made again under other pushers: the relay takes no price from it
  return { ok: true, user: { ...base, feed: { address: relay.sourceAccount, price: f.price, publishSlot: f.publishSlot, capUsd: f.capUsd, paused: f.paused, policyHash: f.policyHash, set: f.set } } };
}
