// usage: node fndiff.mjs <repo> <revA> <revB> <file> name...
// Extracts each `fn name` / `const NAME` item from <file> at both revs (brace / semicolon matched), reports same/changed + line numbers.
import { execFileSync } from "node:child_process";
const [repo, a, b, file, ...names] = process.argv.slice(2);
const src = (rev) => execFileSync("git", ["-C", repo, "show", `${rev}:${file}`], { encoding: "utf8", maxBuffer: 1 << 28 });
const strip = (s) => s.split("\n").map((l) => l.replace(/\/\/.*$/, "").trim()).filter(Boolean).join("\n");
function items(text, name) {
  const re = new RegExp(`^\\s*(pub(\\([^)]*\\))?\\s+)?(const\\s+)?(fn\\s+${name}\\b|const\\s+${name}\\b)`, "gm");
  const out = [];
  let m;
  while ((m = re.exec(text))) {
    const start = m.index + m[0].search(/\S/);
    const line = text.slice(0, start).split("\n").length;
    let i = start, depth = 0, opened = false, pb = 0;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "(" || c === "[") pb++; else if (c === ")" || c === "]") pb--;
      if (c === "{") { depth++; opened = true; }
      else if (c === "}") { depth--; if (opened && depth === 0) { i++; break; } }
      else if (c === ";" && !opened && depth === 0 && pb === 0) { i++; break; }
    }
    // a const ends at ';' after its initializer (may include braces/brackets)
    // (consts use the same bracket-aware scan)
    const body = text.slice(start, i);
    out.push({ line, endLine: line + body.split("\n").length - 1, body });
  }
  return out;
}
const A = src(a), B = src(b);
for (const n of names) {
  const x = items(A, n), y = items(B, n);
  if (!x.length || !y.length) { console.log(`${n}\tMISSING a=${x.length} b=${y.length}`); continue; }
  const xs = x.map((e) => strip(e.body)).join("\n#\n"), ys = y.map((e) => strip(e.body)).join("\n#\n");
  const raw = x.map((e) => e.body).join() === y.map((e) => e.body).join();
  console.log(`${n}\t${xs === ys ? (raw ? "SAME" : "SAME-code(comments differ)") : "CHANGED"}\ta:${x.map((e) => `${e.line}-${e.endLine}`).join(",")}\tb:${y.map((e) => `${e.line}-${e.endLine}`).join(",")}`);
}
