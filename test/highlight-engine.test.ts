// SPDX-License-Identifier: AGPL-3.0-only
// The engine against a fake vscode-textmate / vscode-oniguruma (plain node has no asar).
import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as path from "node:path";
import { BLOCK_TIME_MS, CACHE_SIZE, HighlightEngine, MAX_LINES, MAX_LINE_CHARS, pickTheme, type EngineDeps } from "../src/highlight/engine";

const APP = "/app";
const files: Record<string, string> = {
  "/ext/themes/t.json": JSON.stringify({ name: "T", colors: { "editor.foreground": "#dddddd" }, tokenColors: [{ scope: "kw", settings: { foreground: "#ff0000", fontStyle: "bold" } }] }),
  "/ext/g.json": "{}",
};
const extensions = [{
  extensionPath: "/ext",
  packageJSON: { contributes: {
    languages: [{ id: "rust", aliases: ["Rust"], extensions: [".rs"] }],
    grammars: [{ language: "rust", scopeName: "source.rust", path: "./g.json" }],
    themes: [{ id: "T", label: "T", path: "./themes/t.json" }],
  } },
}];

interface Harness { deps: EngineDeps; logs: string[]; stats: { tokenized: number; clock: number; wasm: number; stopEarly: boolean } }

function harness(over: Partial<EngineDeps> = {}, plainDirs = false): Harness {
  const logs: string[] = [];
  const stats = { tokenized: 0, clock: 0, wasm: 0, stopEarly: false };
  const fakeTm = {
    INITIAL: "init",
    parseRawGrammar: (c: string) => JSON.parse(c),
    Registry: class {
      colorMap = ["", "#dddddd", "#ff0000"];
      setTheme() {}
      getColorMap() { return this.colorMap; }
      async loadGrammarWithConfiguration() {
        return {
          tokenizeLine2: (line: string) => {
            stats.tokenized++;
            stats.clock += 1;
            // "kw" at the start is bold red, the rest default
            const kw = line.startsWith("kw");
            return { tokens: new Uint32Array(kw ? [0, (2 << 15) | (2 << 11), 2, 1 << 15] : [0, 1 << 15]), ruleStack: "s", stoppedEarly: stats.stopEarly };
          },
        };
      }
    },
  };
  const fakeOnig = { loadWASM: async () => { stats.wasm++; }, OnigScanner: class {}, OnigString: class {} };
  const dir = plainDirs ? "node_modules" : "node_modules.asar";
  const deps: EngineDeps = {
    appRoot: APP,
    extensions: () => extensions as never,
    load: (f) => {
      if (f === path.join(APP, dir, "vscode-textmate/release/main.js")) return fakeTm;
      if (f === path.join(APP, dir, "vscode-oniguruma/release/main.js")) return fakeOnig;
      throw new Error("Cannot find module " + f);
    },
    readText: async (f) => { if (f in files) return files[f]; throw new Error("ENOENT " + f); },
    readBinary: async (f) => { if (f.endsWith("onig.wasm")) return new Uint8Array(4); throw new Error("ENOENT"); },
    getSetting: (k) => (k === "workbench.colorTheme" ? "T" : undefined),
    themeKind: () => "dark",
    log: (l) => logs.push(l),
    now: () => stats.clock,
    ...over,
  };
  return { deps, logs, stats };
}

test("tokenizes lines, keyword bold red, default colour dropped", async () => {
  const h = harness();
  const e = new HighlightEngine(h.deps);
  const out = await e.highlight("kw x\nplain\n", "rs");
  assert.deepEqual(out, [[{ text: "kw", color: "#ff0000", bold: true }, { text: " x" }], [{ text: "plain" }]]);
  assert.ok(h.logs.some((l) => l.includes("engine loaded")));
  assert.ok(h.logs.some((l) => l.includes("colour theme T")));
  assert.equal(h.logs.some((l) => l.includes("kw x")), false);
});

test("plain directories (VSCodium) work too", async () => {
  const h = harness({}, true);
  assert.ok(await new HighlightEngine(h.deps).highlight("kw", "rust"));
});

test("unknown language, empty tag and engine failure give null", async () => {
  const h = harness();
  const e = new HighlightEngine(h.deps);
  assert.equal(await e.highlight("x", "klingon"), null);
  assert.equal(await e.highlight("x", ""), null);
  const bad = harness({ load: () => { throw new Error("nope"); } });
  const e2 = new HighlightEngine(bad.deps);
  assert.equal(await e2.highlight("x", "rs"), null);
  assert.ok(bad.logs.some((l) => l.includes("not loaded")));
  assert.equal(e2.languageId("rs"), "rust");
});

test("missing theme gives null and a log line", async () => {
  const h = harness({ getSetting: () => "Nope" });
  assert.equal(await new HighlightEngine(h.deps).highlight("x", "rs"), null);
  assert.ok(h.logs.some((l) => l.includes('"Nope" not found')));
});

test("limits: 100 KB, 2000 lines", async () => {
  const h = harness();
  const e = new HighlightEngine(h.deps);
  assert.equal(await e.highlight("a".repeat(100 * 1024 + 1), "rs"), null);
  assert.equal(await e.highlight("a\n".repeat(MAX_LINES + 1), "rs"), null);
  assert.equal((await e.highlight("a\n".repeat(MAX_LINES), "rs"))?.length, MAX_LINES);
});

test("a line over 5000 chars ends tokenizing; the rest stays plain", async () => {
  const h = harness();
  const e = new HighlightEngine(h.deps);
  const out = (await e.highlight(`kw\n${"x".repeat(MAX_LINE_CHARS + 1)}\nkw again`, "rs"))!;
  assert.equal(out.length, 3);
  assert.equal(out[0][0].color, "#ff0000");
  assert.deepEqual(out[2], [{ text: "kw again" }]);
  assert.equal(h.stats.tokenized, 1);
});

test("the block time limit and a stopped-early line leave the rest plain", async () => {
  const h = harness();
  const e = new HighlightEngine(h.deps);
  const lines = Array.from({ length: BLOCK_TIME_MS + 500 }, () => "kw").join("\n");
  const out = (await e.highlight(lines, "rs"))!;
  assert.equal(out.length, BLOCK_TIME_MS + 500);
  assert.ok(h.stats.tokenized <= BLOCK_TIME_MS + 1 && h.stats.tokenized > 10);
  assert.deepEqual(out[out.length - 1], [{ text: "kw" }]);
  const h2 = harness();
  h2.stats.stopEarly = true;
  const out2 = (await new HighlightEngine(h2.deps).highlight("kw\nkw", "rs"))!;
  assert.deepEqual(out2, [[{ text: "kw" }], [{ text: "kw" }]]);
});

test("cache: same code is tokenized once, LRU bound, invalidate clears", async () => {
  const h = harness();
  const e = new HighlightEngine(h.deps);
  const a = await e.highlight("kw", "rs");
  const b = await e.highlight("kw", "rs");
  assert.equal(a, b);
  assert.equal(h.stats.tokenized, 1);
  await e.highlight("kw", "rust"); // same language id, same key
  assert.equal(h.stats.tokenized, 1);
  e.invalidate();
  await e.highlight("kw", "rs");
  assert.equal(h.stats.tokenized, 2);
  assert.equal(h.stats.wasm, 1); // the wasm is loaded once
  const first = await e.highlight("first", "rs");
  for (let i = 0; i < CACHE_SIZE; i++) await e.highlight(`n${i}`, "rs");
  const t = h.stats.tokenized;
  const again = await e.highlight("first", "rs");
  assert.equal(h.stats.tokenized, t + 1); // evicted
  assert.notEqual(again, first);
});

test("the theme in use follows auto-detect and high contrast, not only workbench.colorTheme", () => {
  const themes = [
    { id: "Dark A", uiTheme: "vs-dark", file: "/a" },
    { id: "Dark B", uiTheme: "vs-dark", file: "/b" },
    { id: "Light C", uiTheme: "vs", file: "/c" },
    { id: "Default High Contrast", uiTheme: "hc-black", file: "/h" },
    { id: "HC Mine", uiTheme: "hc-black", file: "/m" },
  ];
  const s = (o: Record<string, unknown>) => (k: string) => o[k];
  // plain: the setting
  assert.equal(pickTheme("dark", themes, s({ "workbench.colorTheme": "Dark A" }))?.theme.id, "Dark A");
  // auto-detect: the preferred theme of the active kind
  assert.equal(pickTheme("light", themes, s({
    "workbench.colorTheme": "Dark A", "window.autoDetectColorScheme": true, "workbench.preferredLightColorTheme": "Light C",
  }))?.theme.id, "Light C");
  // OS high contrast: the preferred high-contrast theme (default name when unset)
  assert.equal(pickTheme("hc-dark", themes, s({ "workbench.colorTheme": "Dark B" }))?.theme.id, "Default High Contrast");
  // a high-contrast theme picked by hand wins
  assert.equal(pickTheme("hc-dark", themes, s({ "workbench.colorTheme": "HC Mine" }))?.theme.id, "HC Mine");
  // nothing matches the kind: the first one found
  assert.equal(pickTheme("light", themes, s({ "workbench.colorTheme": "Dark B" }))?.theme.id, "Dark B");
  assert.equal(pickTheme("dark", [], s({})), undefined);
});
