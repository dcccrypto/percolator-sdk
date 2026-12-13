// usage: node closure.mjs <repo> <rev> <file> root...  -> transitive closure of growth_v19 items referenced from the roots (non-test code only)
import { execFileSync } from "node:child_process";
const [repo, rev, file, ...roots] = process.argv.slice(2);
let text = execFileSync("git", ["-C", repo, "show", `${rev}:${file}`], { encoding: "utf8", maxBuffer: 1 << 28 });
// drop #[cfg(test)] / #[cfg(kani)] modules: cut from the first `#[cfg(test)]`/`#[cfg(kani)]` mod onward is too coarse; instead extract items by name.
const names = [...new Set([...text.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:fn\s+([a-z0-9_]+)|const\s+([A-Z0-9_]+))/gm)].map((m) => m[1] ?? m[2]))];
function body(name) {
  const re = new RegExp(`^([ \\t]*)(pub(\\([^)]*\\))?\\s+)?(const\\s+)?(fn\\s+${name}\\b|const\\s+${name}\\b)`, "m");
  const m = re.exec(text);
  if (!m) return null;
  if (m[1].length > 0) return null; // only top-level items (skip test / kani module copies)
  const s = m.index;
  if (/const\s+[A-Z]/.test(m[0])) return text.slice(s, text.indexOf(";", s) + 1);
  let d = 0, o = false, i = s;
  for (; i < text.length; i++) { const c = text[i]; if (c === "{") { d++; o = true; } else if (c === "}") { d--; if (o && !d) break; } }
  return text.slice(s, i + 1).split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
}
const seen = new Set(); const q = [...roots]; const ext = new Set();
while (q.length) {
  const n = q.shift(); if (seen.has(n)) continue; seen.add(n);
  const b = body(n); if (!b) { console.error("no top-level body:", n); continue; }
  for (const k of names) if (k !== n && new RegExp(`\\b${k}\\b`).test(b)) q.push(k);
  for (const m of b.matchAll(/crate::[a-z0-9_:]+::[A-Za-z0-9_]+/g)) ext.add(m[0]);
}
console.log([...seen].sort().join(" "));
console.log("EXTERNAL:", [...ext].join(" "));
