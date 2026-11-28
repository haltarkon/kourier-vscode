// SPDX-License-Identifier: AGPL-3.0-only
// Proof for the highlighter core on VS Code's own Electron (Node mode):
//   npm run compile && systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
//     timeout 120 env ELECTRON_RUN_AS_NODE=1 "$(realpath "$(which code)")" scripts/highlight-spike.mjs
// (when `code` is a wrapper script, run it with its own Electron binary: the script finds the
// app root from process.execPath first, then from `which code`.)
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { HighlightEngine } = require(path.resolve(here, "../out/src/highlight/engine.js"));

function findAppRoot() {
  const cands = [path.join(path.dirname(process.execPath), "resources", "app")];
  try {
    const bin = fs.realpathSync(execFileSync("which", ["code"], { encoding: "utf8" }).trim());
    for (let d = path.dirname(bin), i = 0; i < 4; i++, d = path.dirname(d)) cands.push(path.join(d, "resources", "app"));
  } catch { /* no code on PATH */ }
  const root = cands.find((c) => fs.existsSync(path.join(c, "product.json")));
  if (!root) throw new Error("VS Code app root not found; tried " + cands.join(", "));
  return root;
}

const appRoot = findAppRoot();

function builtinExtensions() {
  const dir = path.join(appRoot, "extensions");
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const extensionPath = path.join(dir, name);
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(path.join(extensionPath, "package.json"), "utf8")); } catch { continue; }
    let nls = {};
    try { nls = JSON.parse(fs.readFileSync(path.join(extensionPath, "package.nls.json"), "utf8")); } catch { /* none */ }
    const sub = (v) => (typeof v === "string" && /^%.*%$/.test(v) ? (typeof nls[v.slice(1, -1)] === "string" ? nls[v.slice(1, -1)] : v) : v);
    for (const t of pkg.contributes?.themes ?? []) t.label = sub(t.label);
    for (const l of pkg.contributes?.languages ?? []) l.aliases = (l.aliases ?? []).map(sub);
    out.push({ extensionPath, packageJSON: pkg });
  }
  return out;
}

const exts = builtinExtensions();
const samples = {
  rs: `// a comment\nuse std::fmt;\n\n#[derive(Debug)]\nstruct Point { x: i32, y: i32 }\n\nimpl Point {\n    fn new(x: i32, y: i32) -> Self { Point { x, y } }\n}\n\nfn main() {\n    let p = Point::new(1, 2);\n    println!("{:?} {}", p, "text");\n}\n`,
  ts: `// a comment\nimport { a } from "./a";\n\ninterface Foo { bar: string; n?: number }\n\nexport async function run(x: Foo): Promise<number> {\n  const s = \`v=\${x.n ?? 0}\`;\n  if (x.bar === "ok") { return 1; }\n  return s.length;\n}\n`,
  py: `# a comment\nimport os\n\nclass A:\n    def f(self, x: int = 3) -> str:\n        """doc"""\n        return f"{x}" + 'y'\n\nif __name__ == "__main__":\n    print(A().f(), os.sep)\n`,
};
const big = Array.from({ length: 500 }, (_, i) => `fn f${i}(a: u32) -> u32 { let s = "x${i}"; /* c */ a + ${i} } // end`).join("\n");

const themes = ["Default Dark Modern", "Default Light Modern"];
let failed = false;
for (const theme of themes) {
  const logs = [];
  const engine = new HighlightEngine({
    appRoot,
    extensions: () => exts,
    load: (f) => require(f),
    readText: (f) => fs.promises.readFile(f, "utf8"),
    readBinary: (f) => fs.promises.readFile(f),
    getSetting: (k) => (k === "workbench.colorTheme" ? theme : undefined),
    themeKind: () => (/light/i.test(theme) ? "light" : "dark"),
    log: (l) => logs.push(l),
  });
  console.log(`== ${theme}`);
  for (const [lang, code] of Object.entries(samples)) {
    const out = await engine.highlight(code, lang);
    if (!out) { console.log(`${lang}: null`); failed = true; continue; }
    const colors = new Set();
    let tokens = 0, styled = 0;
    for (const line of out) for (const t of line) {
      tokens++;
      if (t.color) colors.add(t.color.toLowerCase());
      if (t.bold || t.italic || t.underline || t.strike) styled++;
    }
    const ok = colors.size >= 2;
    if (!ok) failed = true;
    console.log(`${lang}: lines=${out.length} tokens=${tokens} colours=${colors.size} styled=${styled} ${ok ? "ok" : "FAIL"}`);
  }
  const md = await engine.highlight("# Title\n\n**bold** and *it*\n", "md");
  console.log(`md style probe: ${md ? md.flat().filter((t) => t.bold || t.italic).map((t) => JSON.stringify(t)).join(" ") : "null"}`);
  const t0 = performance.now();
  const bigOut = await engine.highlight(big, "rs");
  const ms = performance.now() - t0;
  console.log(`500-line rust: ${bigOut ? bigOut.length : "null"} lines in ${ms.toFixed(0)} ms`);
  const t1 = performance.now();
  await engine.highlight(big, "rs");
  console.log(`  again (cache): ${(performance.now() - t1).toFixed(2)} ms`);
  for (const l of logs) console.log("  log: " + l);
}
process.exit(failed ? 1 : 0);
