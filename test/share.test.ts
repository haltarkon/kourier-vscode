// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  block, cut, fence, fenceLang, header, headerPath, selectionLines, snippet, START_BUDGET, stripTerminal, tail, utf8Length,
} from "../src/share";

const nl = (n: number, p = "l") => Array.from({ length: n }, (_, i) => `${p}${i + 1}`).join("\n");

test("fence is one longer than the longest backtick run, at least 3", () => {
  assert.equal(fence("x"), "```");
  assert.equal(fence("a ``` b"), "````");
  assert.equal(fence("`````"), "``````");
  assert.equal(fence("a`b``c"), "```");
  assert.equal(fence(""), "```");
});

test("fenceLang", () => {
  assert.equal(fenceLang("plaintext"), "");
  assert.equal(fenceLang(""), "");
  assert.equal(fenceLang("shellscript"), "bash");
  assert.equal(fenceLang("typescriptreact"), "tsx");
  assert.equal(fenceLang("javascriptreact"), "jsx");
  assert.equal(fenceLang("rust"), "rust");
  assert.equal(fenceLang("c++"), "c++");
  assert.equal(fenceLang("c#"), "c#");
  assert.equal(fenceLang("git-commit"), "git-commit");
  assert.equal(fenceLang("my lang"), "");
  assert.equal(fenceLang("a,b"), "");
  assert.equal(fenceLang("a`b"), "");
});

test("cut: whole lines, CRLF, exactly 200 and 201 lines", () => {
  assert.deepEqual(cut("", START_BUDGET).kept, "");
  assert.equal(cut("", START_BUDGET).more, 0);
  assert.equal(cut("a\r\nb\nc\n", START_BUDGET).kept, "a\nb\nc");
  const c200 = cut(nl(200), START_BUDGET);
  assert.equal(c200.more, 0);
  assert.equal(c200.kept.split("\n").length, 200);
  assert.equal(c200.left.lines, 0);
  const c201 = cut(nl(201), START_BUDGET);
  assert.equal(c201.more, 1);
  assert.equal(c201.kept.split("\n").length, 200);
  assert.equal(cut(nl(300), START_BUDGET).more, 100);
});

test("cut: bytes, one 16 KB line, astral characters", () => {
  const long = "x".repeat(20000);
  const c = cut(long, START_BUDGET);
  assert.equal(utf8Length(c.kept), 16384);
  assert.equal(c.more, 1, "a line cut part way counts as not sent");
  const at = cut("\u{1F600}".repeat(10), { lines: 5, bytes: 10 });
  assert.equal(at.kept, "\u{1F600}\u{1F600}", "8 bytes: two whole emoji, never half a pair");
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(at.kept));
  // whole lines first: the second line does not fit, the first stays whole
  const two = cut("aaaa\nbbbb", { lines: 5, bytes: 6 });
  assert.equal(two.kept, "aaaa");
  assert.equal(two.more, 1);
  // exactly fits (newline counts)
  assert.equal(cut("aaaa\nbbbb", { lines: 5, bytes: 9 }).more, 0);
});

test("tail: from the end", () => {
  const t = tail(nl(250), START_BUDGET);
  assert.equal(t.earlier, 50);
  assert.equal(t.kept.split("\n")[0], "l51");
  assert.equal(t.kept.split("\n").pop(), "l250");
  assert.equal(tail("a\r\nb\n", START_BUDGET).kept, "a\nb");
  const long = "a".repeat(100) + "END";
  const e = tail(long, { lines: 3, bytes: 10 });
  assert.equal(e.kept, "aaaaaaaEND");
  assert.equal(e.earlier, 1);
  assert.equal(tail("\u{1F600}".repeat(4), { lines: 1, bytes: 6 }).kept, "\u{1F600}");
});

test("header: lines, one line, whole file, a path with a backtick", () => {
  assert.equal(header("src/hub.rs", 120, 148), "`src/hub.rs` lines 120-148");
  assert.equal(header("src/hub.rs", 7, 7), "`src/hub.rs` line 7");
  assert.equal(header("src/hub.rs", 7), "`src/hub.rs` line 7");
  assert.equal(header("src/hub.rs"), "`src/hub.rs`");
  assert.equal(header("a`b.rs", 1, 2), "`` a`b.rs `` lines 1-2");
  assert.equal(header("a``b.rs"), "``` a``b.rs ```");
});

test("headerPath: relative inside a folder, base name outside, untitled name", () => {
  assert.equal(headerPath("src/a.rs", true, "a.rs"), "src/a.rs");
  assert.equal(headerPath("/home/me/x/a.rs", false, "a.rs"), "a.rs");
  assert.equal(headerPath("Untitled-1", false, "Untitled-1"), "Untitled-1");
});

test("block: fence with language, head and tail notes, trailing line break", () => {
  const b = block({ title: "`a.rs` lines 1-2", lang: "rust", code: "fn a() {}\nfn b() {}\n", budget: START_BUDGET });
  assert.equal(b.text, "`a.rs` lines 1-2\n```rust\nfn a() {}\nfn b() {}\n```");
  const five = block({ title: "T", lang: "", code: "a ````` b", budget: START_BUDGET });
  assert.equal(five.text, "T\n``````\na ````` b\n``````");
  const big = block({ title: "T", lang: "rust", code: nl(300), budget: START_BUDGET });
  assert.ok(big.text.endsWith("```\n… 100 more lines not sent"));
  assert.equal(big.left.lines, 0);
  assert.ok(block({ title: "T", lang: "", code: nl(201), budget: START_BUDGET }).text.endsWith("… 1 more line not sent"));
  const t = block({ title: "T", lang: "", code: nl(250), budget: START_BUDGET, fromEnd: true });
  assert.ok(t.text.startsWith("T\n… 50 earlier lines not sent\n```\nl51\n"));
  assert.ok(t.text.endsWith("l250\n```"));
  assert.equal(block({ title: "T", lang: "", code: "", budget: START_BUDGET }).text, "T\n```\n```");
  const p = block({ title: "T", lang: "", code: nl(300), budget: START_BUDGET, fromEnd: true, prefix: "$ make" });
  assert.ok(p.text.includes("```\n$ make\nl102\n"), p.text.slice(0, 80));
  assert.ok(p.text.includes("… 101 earlier lines not sent"));
  // Output that left the terminal's kept window counts too, and says so even when the rest fits.
  const g = block({ title: "T", lang: "", code: nl(300), budget: START_BUDGET, fromEnd: true, prefix: "$ make", gone: 1000 });
  assert.ok(g.text.includes("… 1101 earlier lines not sent"));
  const small = block({ title: "T", lang: "", code: nl(3), budget: START_BUDGET, fromEnd: true, gone: 1 });
  assert.ok(small.text.startsWith("T\n… 1 earlier line not sent\n```\nl1\n"), small.text);
});

test("snippet: joined by a blank line; the budget is shared over three files", () => {
  const files = [1, 2, 3].map((i) => ({ title: `f${i}`, lang: "", code: nl(100, `f${i}-`) }));
  const s = snippet(files);
  // file 1 whole (100), file 2 whole (100), file 3 does not fit at all
  assert.ok(s.includes("f1-100\n```\n\nf2\n```"));
  assert.ok(s.endsWith("… 1 more file not sent"));
  assert.ok(!s.includes("f3\n"));
  const half = snippet([{ title: "a", lang: "", code: nl(150) }, { title: "b", lang: "", code: nl(150) }]);
  assert.ok(half.includes("… 100 more lines not sent"));
  const four = snippet([0, 1, 2, 3].map((i) => ({ title: `s${i}`, lang: "", code: nl(100) })), "selections");
  assert.ok(four.endsWith("… 2 more selections not sent"));
  assert.ok(snippet(Array.from({ length: 4 }, (_, i) => ({ title: `s${i}`, lang: "", code: nl(100) })), "selections").includes("s1"));
  assert.equal(snippet([{ title: "a", lang: "", code: "x" }]), "a\n```\nx\n```");
});

test("stripTerminal: colours, progress bars, OSC 633, controls", () => {
  assert.equal(stripTerminal("\x1b[31mred\x1b[0m ok"), "red ok");
  assert.equal(stripTerminal("a\tb\x07c"), "a\tbc");
  assert.equal(stripTerminal("10%\r50%\r100%\ndone"), "100%\ndone");
  assert.equal(stripTerminal("a\r\nb"), "a\nb");
  assert.equal(stripTerminal("\x1b]633;A\x07$ ls\x1b]633;B\x1b\\\nout"), "$ ls\nout");
  assert.equal(stripTerminal("\x1b]0;title\x07x"), "x");
  assert.equal(stripTerminal("\x1b(Bx\x1b=y\x1b7z"), "xyz");
  assert.equal(stripTerminal("\x1b[?2004hx\x1b[1;32m\x1b[Ky"), "xy");
  assert.equal(stripTerminal("x\x08y\x00"), "xy");
  assert.equal(stripTerminal("keep\r\r\n"), "keep\n");
  // colour plus a progress bar
  assert.equal(stripTerminal("\x1b[32m  1%\x1b[0m\r\x1b[32m 99%\x1b[0m\r\x1b[32m100%\x1b[0m\nok"), "100%\nok");
});

test("selectionLines", () => {
  const sel = (sl: number, sc: number, el: number, ec: number, n = 50) => ({ startLine: sl, startChar: sc, endLine: el, endChar: ec, lineCount: n });
  assert.equal(selectionLines(sel(3, 4, 3, 4)), undefined);
  assert.deepEqual(selectionLines(sel(3, 2, 3, 9)), { from: 4, to: 4, exact: true });
  assert.deepEqual(selectionLines(sel(0, 5, 2, 3)), { from: 1, to: 3, exact: false });
  assert.deepEqual(selectionLines(sel(0, 5, 2, 0)), { from: 1, to: 2, exact: false });
  assert.deepEqual(selectionLines(sel(0, 5, 1, 0)), { from: 1, to: 1, exact: false });
  assert.deepEqual(selectionLines(sel(0, 0, 49, 7, 50)), { from: 1, to: 50, exact: false });
});
