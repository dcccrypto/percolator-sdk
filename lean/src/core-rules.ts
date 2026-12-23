/**
 * Which Core rule set is live: `leg-v1` (today's programs: per-leg liquidation) or `portfolio-v1` (the upgraded Core: portfolio liquidation).
 * A stack manifest carries it as the top-level key `coreRules`; missing = `leg-v1`. An unknown value throws, it is never silently defaulted.
 */
export const CORE_RULES = ["leg-v1", "portfolio-v1"] as const;
export type CoreRules = (typeof CORE_RULES)[number];

export function parseCoreRules(v: unknown, where = "coreRules"): CoreRules {
  if (v === undefined || v === null || v === "") return "leg-v1";
  if ((CORE_RULES as readonly unknown[]).includes(v)) return v as CoreRules;
  throw new Error(`${where}: unknown core rules "${String(v)}" (expected ${CORE_RULES.join(" or ")})`);
}
