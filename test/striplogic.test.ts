// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

// The strip's own logic file (plain JS, shared with the page).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const S: any = createRequire(__filename)("../../media/striplogic.js");
const MIB = 1024 * 1024;

test("chunk plan: sizes 0, 1, 4 MiB, 4 MiB + 1, 9 MiB", () => {
  assert.equal(S.PIECE, 4 * MIB);
  const zero = S.plan(0);
  assert.deepEqual(zero.pieces, []);
  assert.ok(zero.notice);
  assert.deepEqual(S.plan(1).pieces, [{ offset: 0, length: 1, last: true }]);
  assert.deepEqual(S.plan(4 * MIB).pieces, [{ offset: 0, length: 4 * MIB, last: true }]);
  assert.deepEqual(S.plan(4 * MIB + 1).pieces, [
    { offset: 0, length: 4 * MIB, last: false },
    { offset: 4 * MIB, length: 1, last: true },
  ]);
  const nine = S.plan(9 * MIB).pieces;
  assert.deepEqual(nine.map((p: { length: number }) => p.length), [4 * MIB, 4 * MIB, MIB]);
  assert.deepEqual(nine.map((p: { last: boolean }) => p.last), [false, false, true]);
  assert.equal(nine.reduce((a: number, p: { length: number }) => a + p.length, 0), 9 * MIB);
  assert.ok(S.plan(-1).notice);
});

const dt = (data: Record<string, string>, files: unknown[] = []) => ({ getData: (t: string) => data[t] ?? "", files });

test("drop choice: URI lists win, Files paste, else nothing", () => {
  const both = S.dropChoice(dt({ "application/vnd.code.uri-list": "file:///a\r\nfile:///b", "text/uri-list": "file:///a" }, [{}]));
  assert.deepEqual(both, { kind: "drop", codeUriList: "file:///a\r\nfile:///b", uriList: "file:///a", skipped: 0 });
  const only = S.dropChoice(dt({ "text/uri-list": "file:///a" }));
  assert.equal(only.kind, "drop");
  assert.equal(only.codeUriList, null);
  const f = { name: "x.png" };
  assert.deepEqual(S.dropChoice(dt({}, [f])), { kind: "paste", files: [f] });
  // lists with no entry (blank, comments) do not count
  assert.equal(S.dropChoice(dt({ "text/uri-list": "# c\r\n\r\n" }, [f])).kind, "paste");
  assert.equal(S.dropChoice(dt({})).kind, "none");
  assert.equal(S.dropChoice(null).kind, "none");
  // F6: an oversized vnd list is the whole drag: text/uri-list (its first entry only) is dropped too,
  // and a drop with skipped > 0 still goes to the host so that it says what was left out
  const big = "file:///" + "a".repeat(S.MAX_LIST);
  const c = S.dropChoice(dt({ "application/vnd.code.uri-list": big, "text/uri-list": "file:///a" }, [{}]));
  assert.deepEqual(c, { kind: "drop", codeUriList: null, uriList: null, skipped: 1 });
  // an oversized text/uri-list alone, nothing else to take: still told
  assert.deepEqual(S.dropChoice(dt({ "text/uri-list": big })), { kind: "drop", codeUriList: null, uriList: null, skipped: 1 });
  // getData throwing is no entry
  assert.equal(S.dropChoice({ getData: () => { throw new Error("x"); }, files: [] }).kind, "none");
});

test("a drag is taken for Files and URI lists only", () => {
  assert.equal(S.dragTakes({ types: ["Files"] }), true);
  assert.equal(S.dragTakes({ types: ["text/uri-list", "text/plain"] }), true);
  assert.equal(S.dragTakes({ types: ["application/vnd.code.uri-list"] }), true);
  assert.equal(S.dragTakes({ types: ["text/plain"] }), false);
  assert.equal(S.dragTakes(null), false);
});

test("step map of stripSent", () => {
  assert.deepEqual(S.stepMap("sent", null), { clearComposer: true, clearReply: true, fallback: false, reask: false, notice: null });
  assert.deepEqual(S.stepMap("asked", null), { clearComposer: false, clearReply: false, fallback: false, reask: false, notice: null });
  // the engine's state.notice / hint carry the words of wait, held and busy: no page words
  for (const step of ["wait", "busy", "held"]) {
    const m = S.stepMap(step, null);
    assert.equal(m.clearComposer, false);
    assert.equal(m.clearReply, false);
    assert.equal(m.fallback, false);
    assert.equal(m.notice, null);
  }
  assert.equal(S.stepMap("busy", null).reask, true);
  assert.equal(S.stepMap("held", null).reask, false);
  assert.equal(S.stepMap("text", null).fallback, true);
  assert.equal(S.stepMap("text", null).clearComposer, false);
  // an error keeps the text and is shown, whatever the step
  const e = S.stepMap("sent", "No connection");
  assert.deepEqual(e, { clearComposer: false, clearReply: false, fallback: false, reask: false, notice: "No connection" });
  assert.ok(S.stepMap("what", null).notice);
});

test("held-key guard", () => {
  const g = S.guard();
  // a dialog opened inside the press of Enter: its repeats and release are ignored
  g.open(["Enter"]);
  assert.equal(g.key("down", "Enter", { repeat: true }), "ignore");
  assert.equal(g.key("up", "Enter"), "ignore");
  // released: now Return answers nothing (it is swallowed), even on a button
  assert.equal(g.key("down", "Enter", { onButton: true }), "none");
  assert.equal(g.key("up", "Enter"), "pass");
  // Space on a focused button answers; not on anything else
  assert.equal(g.key("down", " ", { onButton: false }), "pass");
  assert.equal(g.key("down", " ", { onButton: true }), "answer");
  // the release of the answering Space and its repeats are swallowed
  assert.equal(g.key("down", " ", { onButton: true, repeat: true }), "ignore");
  assert.equal(g.key("up", " "), "ignore");
  assert.equal(g.key("up", " "), "pass");
  // a Space held at the opening neither answers nor clicks
  g.open([" "]);
  assert.equal(g.key("down", " ", { onButton: true, repeat: true }), "ignore");
  assert.equal(g.key("down", " ", { onButton: true }), "ignore");
  assert.equal(g.key("up", " "), "ignore");
  assert.equal(g.key("down", " ", { onButton: true }), "answer");
  // other keys pass; close forgets the held keys
  assert.equal(g.key("down", "Tab"), "pass");
  g.open(["Enter"]);
  g.close();
  assert.equal(g.key("up", "Enter"), "pass");
  assert.deepEqual(g.held(), []);
});

test("initial focus: Don't Send only when it sends nothing", () => {
  assert.equal(S.locationFocus({ focusDontSend: true, stillGoes: "" }), "hold");
  assert.equal(S.locationFocus({ focusDontSend: true, stillGoes: "The picture still goes without it." }), "box");
  assert.equal(S.locationFocus({ focusDontSend: false, stillGoes: "" }), "box");
  assert.equal(S.locationFocus(null), "box");
  assert.equal(S.folderFocus(), "add");
});

test("reply rule", () => {
  assert.deepEqual(S.replyRule({ replyTo: 7 }, false), { open: 7, tell: true });
  assert.deepEqual(S.replyRule({ replyTo: 7 }, true), { open: null, tell: true });
  assert.deepEqual(S.replyRule({ replyTo: null }, false), { open: null, tell: false });
  assert.deepEqual(S.replyRule({}, false), { open: null, tell: false });
  assert.deepEqual(S.replyRule(null, false), { open: null, tell: false });
  assert.deepEqual(S.contextMessage("hi", 3), { type: "stripContext", text: "hi", replyTo: 3 });
  assert.deepEqual(S.contextMessage("hi", undefined), { type: "stripContext", text: "hi", replyTo: null });
});

test("strip in use, texts", () => {
  assert.equal(S.inUse(null), false);
  assert.equal(S.inUse({ rows: [], preparing: { files: 0 } }), false);
  assert.equal(S.inUse({ rows: [{}], preparing: { files: 0 } }), true);
  assert.equal(S.inUse({ rows: [], preparing: { files: 2 } }), true);
  assert.equal(S.preparingText(1), "Preparing 1 file");
  assert.equal(S.preparingText(3), "Preparing 3 files");
  assert.equal(S.moreText({ count: 5, names: ["a", "b"], more: "and %1 more" }), "and 3 more");
  assert.equal(S.moreText({ count: 2, names: ["a", "b"], more: "and %1 more" }), "");
});

test("paste queue: one chunk in flight per file, two files at once, last only on the final piece", () => {
  const q = S.pasteQueue();
  const a = q.add(9 * MIB, "a.png").paste;
  const b = q.add(1, null).paste;
  const c = q.add(1, "c.png").paste;
  const empty = q.add(0, "e.png");
  assert.equal(empty.paste, 0);
  assert.ok(empty.notice);
  let t = q.pump();
  assert.deepEqual(t.map((x: { paste: number }) => x.paste), [a, b]);
  assert.deepEqual(t[0], { paste: a, name: "a.png", offset: 0, length: 4 * MIB, last: false });
  assert.equal(t[1].last, true);
  assert.deepEqual(q.pump(), []); // both in flight, c waits
  q.ack(b, true, true);
  t = q.pump();
  assert.deepEqual(t.map((x: { paste: number }) => x.paste), [c]);
  q.ack(a, true, false);
  t = q.pump();
  const next = t.find((x: { paste: number }) => x.paste === a);
  assert.deepEqual(next, { paste: a, name: null, offset: 4 * MIB, length: 4 * MIB, last: false });
  q.ack(a, true, false);
  const fin = q.pump().find((x: { paste: number }) => x.paste === a);
  assert.deepEqual(fin, { paste: a, name: null, offset: 8 * MIB, length: MIB, last: true });
  // an error drops the file and frees its place
  q.ack(a, false, false);
  q.ack(c, true, true);
  assert.equal(q.size(), 0);
  const d = q.add(5, "d").paste;
  q.abort(d);
  assert.deepEqual(q.pump(), []);
});

test("F2: a question answered is hidden until the ack, then an identical one shows again", () => {
  const g = S.questionGate();
  const q = { title: "T", text: "same words" };
  const st = { locationQuestion: q };
  assert.equal(g.shown(st).location, q);
  g.answer("location", q);
  assert.equal(g.shown(st).location, null); // the state that still holds it arrives before the result
  assert.equal(g.shown({ locationQuestion: { ...q, text: "other" } }).location?.text, "other");
  g.ack("location", true);
  assert.equal(g.shown(st).location, q); // a stale answer: the engine asks the very same question again
  // N1: an applied ack arrives BEFORE the state that drops the question: still hidden until a new strip
  g.answer("location", q);
  g.ack("location", false);
  assert.equal(g.shown(st).location, null);
  g.strip();
  assert.equal(g.shown(st).location, q);
  g.answer("location", q);
  g.ack("location", true); // an error or a stale ack: no state follows, Q at once
  assert.equal(g.shown(st).location, q);
  // a folder ack does not release the location question; release() ends every suppression (a busy send)
  g.answer("location", q);
  g.answer("folder", { title: "F" });
  g.ack("folder", true);
  assert.equal(g.shown(st).location, null);
  g.release();
  assert.equal(g.shown(st).location, q);
  assert.deepEqual(g.shown(null), { folder: null, location: null });
});

test("F7: closing the dialog that is not open keeps the held keys of the one that is", () => {
  const d = S.dialogGuards();
  d.open("location", [" "]);
  assert.equal(d.close("folder"), false);
  assert.equal(d.key("location", "down", " ", { onButton: true }), "ignore"); // still held
  assert.equal(d.key("location", "up", " "), "ignore");
  assert.equal(d.close("location"), true);
  assert.equal(d.close("location"), false);
  // each dialog has its own held keys
  d.open("folder", ["Enter"]);
  assert.equal(d.key("location", "up", "Enter"), "pass");
  assert.equal(d.key("folder", "up", "Enter"), "ignore");
});

test("mismatch 6: remember is null unless the box is ticked", () => {
  assert.equal(S.rememberWord("send", false), null);
  assert.equal(S.rememberWord("hold", false), null);
  assert.equal(S.rememberWord("send", true), "always");
  assert.equal(S.rememberWord("hold", true), "never");
  assert.equal(S.rememberWord("dismiss", true), null);
});

test("pinAfterScroll: near the end pins, scrolled up unpins, a resize's clamp keeps the old answer", () => {
  assert.equal(S.pinAfterScroll(false, { height: 1000, top: 580, client: 400 }, 400), true);
  assert.equal(S.pinAfterScroll(true, { height: 1000, top: 100, client: 400 }, 400), false);
  // the box changed height since the last resize was seen: the event is the browser's clamp
  assert.equal(S.pinAfterScroll(true, { height: 1000, top: 100, client: 300 }, 400), true);
  assert.equal(S.pinAfterScroll(false, { height: 1000, top: 600, client: 300 }, 400), false);
});

test("focusAfterRemoval: the next chip, else the previous, else the text box", () => {
  assert.deepEqual(S.focusAfterRemoval(["a", "b", "c"], ["b", "c"], "a"), { keep: false, id: "b" });
  assert.deepEqual(S.focusAfterRemoval(["a", "b", "c"], ["a", "b"], "c"), { keep: false, id: "b" });
  assert.deepEqual(S.focusAfterRemoval(["a"], [], "a"), { keep: false, id: null });
  assert.deepEqual(S.focusAfterRemoval(["a", "b"], ["a", "b"], "b"), { keep: true, id: "b" });
  assert.equal(S.focusAfterRemoval(["a", "b"], ["a"], null).keep, true);
});

test("chipIcon: folder, picture, archive, pdf, text, plain file", () => {
  assert.equal(S.chipIcon({ name: "a", stage: "Packing" }), "codicon-folder");
  assert.equal(S.chipIcon({ name: "a.png", kind: "image" }), "codicon-file-media");
  assert.equal(S.chipIcon({ name: "a.ZIP" }), "codicon-file-zip");
  assert.equal(S.chipIcon({ name: "a.pdf" }), "codicon-file-pdf");
  assert.equal(S.chipIcon({ name: "notes.md" }), "codicon-file-text");
  assert.equal(S.chipIcon({ name: "blob" }), "codicon-file");
});
