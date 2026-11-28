// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseJsonc, stripJsonc } from "../src/highlight/jsonc";
import { buildRawTheme, customizationRules, findTheme, loadThemeFile, type ThemeIO } from "../src/highlight/theme";
import { buildLangIndex } from "../src/highlight/langs";
import { decodeLine } from "../src/highlight/metadata";

const fixtures = path.resolve(__dirname, "../../test/fixtures");
const io: ThemeIO = {
  readText: (f) => fs.promises.readFile(f, "utf8"),
  parsePlist: () => ({ settings: [{ scope: "x", settings: { foreground: "#123456" } }] }),
};

test("jsonc: comments, trailing commas, strings that look like both", () => {
  const v = parseJsonc('﻿{ // c\n "a": "x // not a comment, ]", /* b */ "b": [1, 2, ], "c": {"d": 1,\n},\n}');
  assert.deepEqual(v, { a: "x // not a comment, ]", b: [1, 2], c: { d: 1 } });
  assert.equal(stripJsonc('"a\\"//b"'), '"a\\"//b"');
  assert.throws(() => parseJsonc("{ nope"));
});

test("theme: include chain, child wins, tokenColors path", async () => {
  const warnings: string[] = [];
  const d = await loadThemeFile(path.join(fixtures, "theme-child.json"), io, warnings);
  assert.deepEqual(warnings, []);
  assert.equal(d.colors["editor.foreground"], "#eeeeee");
  assert.equal(d.colors["editor.background"], "#ffffff");
  // included rules first, then the child's
  const comments = d.tokenColors.filter((r) => r.scope === "comment").map((r) => r.settings.foreground);
  assert.deepEqual(comments, ["#008000", "#999999"]);
  assert.ok(d.tokenColors.some((r) => r.scope === "keyword"));
  const raw = buildRawTheme("Child", d, [], "dark");
  assert.equal(raw.foreground, "#eeeeee");
  assert.deepEqual(raw.settings[0], { settings: { foreground: "#eeeeee" } });
  // the scope-less entry of the base theme is dropped
  assert.equal(raw.settings.filter((r) => r.scope === undefined).length, 1);
});

test("theme: tmTheme goes through the plist parser, skipped without one", async () => {
  const d = await loadThemeFile(path.join(fixtures, "theme-tm.json"), io);
  assert.equal(d.tokenColors[0].settings.foreground, "#123456");
  const w: string[] = [];
  const d2 = await loadThemeFile(path.join(fixtures, "theme-tm.json"), { readText: io.readText }, w);
  assert.equal(d2.tokenColors.length, 0);
  assert.equal(w.length, 1);
});

test("theme: include cycle ends", async () => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "hl-"));
  try {
    fs.writeFileSync(path.join(dir, "a.json"), '{"include":"./b.json"}');
    fs.writeFileSync(path.join(dir, "b.json"), '{"include":"./a.json"}');
    const w: string[] = [];
    await loadThemeFile(path.join(dir, "a.json"), io, w);
    assert.ok(w.some((x) => x.includes("too deep")));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test("theme: lookup by id, label, Default <label>; customizations last", () => {
  const themes = [
    { id: "Dark Modern", label: "Dark Modern", file: "/a" },
    { id: "x.mono", label: "Mono Theme", file: "/b" },
  ];
  assert.equal(findTheme("Default Dark Modern", themes)?.file, "/a");
  assert.equal(findTheme("mono theme", themes)?.file, "/b");
  assert.equal(findTheme("x.mono", themes)?.file, "/b");
  assert.equal(findTheme("nope", themes), undefined);
  const rule = (s: string, c: string) => ({ scope: s, settings: { foreground: c } });
  const rules = customizationRules(
    { textMateRules: [rule("a", "#1")], "[Mono Theme]": { textMateRules: [rule("b", "#2")] }, "[Other]": { textMateRules: [rule("c", "#3")] } },
    ["Mono Theme", "x.mono"],
  );
  assert.deepEqual(rules.map((r) => r.scope), ["a", "b"]);
  assert.deepEqual(customizationRules(undefined, []), []);
});

test("languageId from a fake extension list", () => {
  const ext = (languages: unknown[], grammars: unknown[] = []) =>
    ({ extensionPath: "/e", packageJSON: { contributes: { languages, grammars } } }) as never;
  const idx = buildLangIndex([
    ext([
      { id: "rust", aliases: ["Rust", "rust"], extensions: [".rs"] },
      { id: "python", aliases: ["Python", "py"], extensions: [".py", ".pyi"] },
      { id: "shellscript", aliases: ["Shell Script", "shellscript", "bash", "sh"], extensions: [".sh"] },
      { id: "cpp", aliases: ["C++", "Cpp", "cpp"], extensions: [".cpp", ".hpp"] },
    ], [{ language: "rust", scopeName: "source.rust", path: "./r.json" }, { scopeName: "inj", path: "i.json", injectTo: ["source.rust"] }]),
    ext([{ id: "typescript", aliases: ["TypeScript", "ts"], extensions: [".ts"] }, { id: "yaml", extensions: [".yml", ".yaml"] }]),
    { extensionPath: "/none" } as never,
  ]);
  for (const [tag, id] of [["rs", "rust"], ["RUST", "rust"], ["py", "python"], ["bash", "shellscript"], ["sh", "shellscript"],
    ["c++", "cpp"], ["ts", "typescript"], ["yml", "yaml"], ["hpp", "cpp"]] as const) assert.equal(idx.languageId(tag), id, tag);
  assert.equal(idx.languageId(""), undefined);
  assert.equal(idx.languageId("klingon"), undefined);
  assert.equal(idx.grammarForLanguage("rust")?.file, path.resolve("/e", "./r.json"));
  assert.deepEqual(idx.injectionsFor("source.rust"), ["inj"]);
});

test("metadata decoding", () => {
  const meta = (fg: number, fs: number) => ((fg << 15) | (fs << 11) | 1) >>> 0;
  const colorMap = ["", "#cccccc", "#ff0000", "#00ff00"];
  const toks = new Uint32Array([0, meta(1, 0), 3, meta(2, 3), 5, meta(2, 3), 6, meta(3, 12), 8, meta(0, 0)]);
  const out = decodeLine("let ab cd", toks, colorMap, ["#cccccc"]);
  assert.equal(out[0].text, "let");
  assert.equal(out[0].color, undefined);
  assert.deepEqual(out[1], { text: " ab", color: "#ff0000", bold: true, italic: true }); // runs 2 and 3 merged
  assert.deepEqual(out[2], { text: " c", color: "#00ff00", underline: true, strike: true });
  assert.equal(out[3].text, "d");
  assert.equal(out[3].color, undefined);
  assert.deepEqual(decodeLine("", new Uint32Array([0, meta(1, 0)]), colorMap, []), []);
});
