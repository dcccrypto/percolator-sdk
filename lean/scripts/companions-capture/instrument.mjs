#!/usr/bin/env node
// usage: instrument.mjs <snapshot dir>   Rewrites the companion client files of a THROWAWAY snapshot of the companions repo so every exported
// builder (sync or async) reports its call (see capture-preload.mjs). Behaviour is unchanged: `export function f` becomes `function f` plus
// `export { wrapped as f }` (a pass-through wrapper). Never run on the shared working tree.
import fs from "node:fs";
import path from "node:path";
const snap = path.resolve(process.argv[2] ?? "");
const files = ["client/launcher.ts", "client/betagate.ts", "client/feedrelay.ts", "client/custody.ts", "client/risk.ts", "client/ltv.ts", "client/btranche.ts", "earn-tranche/client/tranche.ts", "stake-buffer/client/stake.ts"];
for (const rel of files) {
  const p = path.join(snap, rel);
  if (!fs.existsSync(p)) { console.error(`skip (absent): ${rel}`); continue; }
  const names = [];
  let s = fs.readFileSync(p, "utf8");
  s = s.replace(/^export (async )?function (\w+)/gm, (m, a, n) => { names.push(n); return `${a ?? ""}function ${n}`; });   // async builders too (custody.transferPinnedNow / transferNow)
  s = s.replace(/^export const (\w+)(\s*:[^=\n]+)?\s*=\s*(?=\(|[A-Za-z_]\w*\s*=>)/gm, (m, n) => { names.push(n); return m.replace("export const", "const"); });
  const mod = rel.replace(/^.*\//, "").replace(/\.ts$/, "");
  s += `\n// ---- capture instrumentation (scripts/companions-capture/instrument.mjs) ----\nconst __w: any = (globalThis as any).__cap_wrap ?? ((_m: string, _n: string, f: any) => f);\n`;
  for (const n of names) s += `const __w_${n} = __w(${JSON.stringify(mod)}, ${JSON.stringify(n)}, ${n});\nexport { __w_${n} as ${n} };\n`;
  fs.writeFileSync(p, s);
  console.log(`instrumented ${rel}: ${names.length} functions`);
}
