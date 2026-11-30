// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  base64Size, dropNotice, MAX_LIST, PasteThreads, PIECE, readUriLists, StripKeeper, stubbedPaths, thumbSrc, validateStrip,
} from "../src/stripcore";
import type { StripState } from "../src/wire";

// ---- the URI-list reader ----

test("vnd list is read first and holds every URI; text/uri-list holds only the first", () => {
  const vnd = "file:///a/one.txt\nfile:///a/two.txt\nfile:///a/three.txt\n";
  const txt = "file:///a/one.txt\n";
  assert.deepEqual(readUriLists(vnd, txt).paths, ["/a/one.txt", "/a/two.txt", "/a/three.txt"]);
  assert.deepEqual(readUriLists(null, txt).paths, ["/a/one.txt"]);
  assert.deepEqual(readUriLists("", txt).paths, ["/a/one.txt"]);
});

test("text/uri-list is used when the vnd list has no entry (blank and comments only)", () => {
  assert.deepEqual(readUriLists("\n# nothing\n\r\n", "file:///x/y").paths, ["/x/y"]);
});

test("the vnd list wins even when text/uri-list names other files", () => {
  assert.deepEqual(readUriLists("file:///v", "file:///t").paths, ["/v"]);
});

test("CRLF and LF lines, comments and blank lines", () => {
  const r = readUriLists("# c\r\nfile:///a\r\n\r\nfile:///b\n# d\nfile:///c", null);
  assert.deepEqual(r.paths, ["/a", "/b", "/c"]);
  assert.equal(r.leftOut, 0);
});

test("other schemes, relative paths, junk lines and other hosts are counted, not kept", () => {
  const r = readUriLists(
    ["https://example.com/x", "vscode-remote://ssh/x", "relative/path.txt", "/abs/but/no/scheme", "not a uri", "file://otherhost/x", "file:///ok/file", "untitled:Untitled-1"].join("\n"),
    null,
  );
  assert.deepEqual(r.paths, ["/ok/file"]);
  assert.equal(r.leftOut, 7);
});

test("file://localhost/x is a local path; an encoded slash is left out; percent escapes decode", () => {
  assert.deepEqual(readUriLists("file://localhost/x/y", null).paths, ["/x/y"]);
  const r = readUriLists("file:///a%2Fb\nfile:///my%20dir/f%C3%A9.txt\nfile:///nul%00byte", null);
  assert.deepEqual(r.paths, ["/my dir/féx.txt".replace("féx", "fé")]);
  assert.equal(r.leftOut, 2);
});

test("a list over 1 MiB is dropped whole and counted once; the other list is not used then", () => {
  const big = "file:///a\n" + "# " + "x".repeat(MAX_LIST) + "\n";
  const r = readUriLists(big, "file:///only-first");
  assert.deepEqual(r.paths, []);
  assert.equal(r.leftOut, 1);
  const r2 = readUriLists(null, big);
  assert.deepEqual(r2.paths, []);
  assert.equal(r2.leftOut, 1);
  const edge = "file:///a\n" + "#".repeat(MAX_LIST - 10);
  assert.equal(Buffer.byteLength(edge), MAX_LIST);
  assert.deepEqual(readUriLists(edge, null).paths, ["/a"]);
});

test("no list at all reads nothing", () => {
  assert.deepEqual(readUriLists(null, null), { paths: [], leftOut: 0 });
  assert.deepEqual(readUriLists("", ""), { paths: [], leftOut: 0 });
});

test("dropNotice adds the reader's count and the page's", () => {
  assert.equal(dropNotice(0, 0), null);
  assert.match(dropNotice(1, 0)!, /^1 dropped item could not/);
  assert.match(dropNotice(2, 3)!, /^5 dropped items could not/);
});

// ---- the validators ----

const b64 = (n: number) => Buffer.alloc(n, 7).toString("base64");

test("validators accept the contract's messages", () => {
  const ok: unknown[] = [
    { type: "stripDrop", codeUriList: "a", uriList: null, skipped: 0 },
    { type: "stripPaste", paste: 1, name: null, data: b64(5), last: true },
    { type: "stripPasteAbort", paste: 3 },
    { type: "stripRemove", id: 4 },
    { type: "stripAsFile", id: 4, asFile: true },
    { type: "stripAnswerFolders", answer: "zip" },
    { type: "stripAnswerLocation", answer: "send", remember: null },
    { type: "stripContext", text: "hi", replyTo: null },
    { type: "stripContext", text: "hi", replyTo: 9 },
    { type: "stripClear" },
    { type: "stripSend", text: "", replyTo: 2 },
    { type: "stripThumb", id: 0 },
    { type: "attach" },
  ];
  for (const m of ok) assert.deepEqual(validateStrip(m), m);
});

test("validators drop wrong types", () => {
  const bad: unknown[] = [
    null, 5, "x", [], {}, { type: 3 }, { type: "nope" },
    { type: "stripDrop", codeUriList: 1, uriList: null, skipped: 0 },
    { type: "stripDrop", codeUriList: null, uriList: null, skipped: -1 },
    { type: "stripDrop", codeUriList: null, uriList: null, skipped: 1.5 },
    { type: "stripDrop", codeUriList: null, uriList: null },
    { type: "stripPaste", paste: 0, name: null, data: "", last: true },
    { type: "stripPaste", paste: "1", name: null, data: "", last: true },
    { type: "stripPaste", paste: 1, name: 5, data: "", last: true },
    { type: "stripPaste", paste: 1, name: null, data: 5, last: true },
    { type: "stripPaste", paste: 1, name: null, data: "AAAA", last: "yes" },
    { type: "stripPaste", paste: 1, name: null, data: "not base64!", last: true },
    { type: "stripPaste", paste: 1, name: null, data: "AAA", last: true },
    { type: "stripPaste", paste: 1, name: null, data: b64(PIECE + 1), last: false },
    { type: "stripPasteAbort", paste: 0 },
    { type: "stripPasteAbort" },
    { type: "stripRemove", id: "1" },
    { type: "stripRemove", id: -1 },
    { type: "stripAsFile", id: 1, asFile: 1 },
    { type: "stripAsFile", id: 1.2, asFile: true },
    { type: "stripAnswerFolders", answer: 1 },
    { type: "stripAnswerFolders", answer: "x".repeat(100) },
    { type: "stripAnswerLocation", answer: "send", remember: 3 },
    { type: "stripAnswerLocation", remember: null },
    { type: "stripContext", text: 1, replyTo: null },
    { type: "stripContext", text: "a", replyTo: "1" },
    { type: "stripContext", text: "a" },
    { type: "stripSend", text: "a", replyTo: undefined },
    { type: "stripSend", text: null, replyTo: null },
    { type: "stripThumb", id: null },
  ];
  for (const m of bad) assert.equal(validateStrip(m), undefined, JSON.stringify(m)?.slice(0, 80));
});

test("a 4 MiB chunk is the largest the host takes", () => {
  assert.ok(validateStrip({ type: "stripPaste", paste: 1, name: null, data: b64(PIECE), last: false }));
  assert.equal(base64Size(b64(PIECE)), PIECE);
  assert.equal(base64Size(""), 0);
  assert.equal(base64Size("QQ=="), 1);
  assert.equal(base64Size("QUI="), 2);
  assert.equal(base64Size("Q"), -1);
});

test("thumbSrc makes a data URL only for png, jpeg, webp and gif", () => {
  for (const t of ["png", "jpeg", "webp", "gif"]) assert.equal(thumbSrc(`image/${t}`, "QUJD"), `data:image/${t};base64,QUJD`);
  for (const t of ["image/svg+xml", "image/bmp", "text/html", "image/png;x", "", "application/pdf"]) assert.equal(thumbSrc(t, "QUJD"), null, t);
  assert.equal(thumbSrc("image/png", '"><script>'), null);
});

test("a stubbed dialog answers a JSON list of strings only", () => {
  assert.deepEqual(stubbedPaths('["/a","/b"]'), ["/a", "/b"]);
  assert.equal(stubbedPaths(undefined), undefined);
  assert.equal(stubbedPaths("not json"), undefined);
  assert.equal(stubbedPaths("[1]"), undefined);
  assert.equal(stubbedPaths('{"a":1}'), undefined);
});

// ---- the paste threading ----

interface Seen { name: string | null; data: string; upload: number | null; last: boolean }

test("threading over 3 chunks: token from the first answer, name on the first call only, done on the id", async () => {
  const t = new PasteThreads();
  const seen: Seen[] = [];
  const call = async (p: Seen) => {
    seen.push(p);
    return p.last ? { id: 77 } : { upload: 5 };
  };
  const a1 = await t.chunk(1, { name: "pic.png", data: "a", last: false }, call);
  const a2 = await t.chunk(1, { name: "pic.png", data: "b", last: false }, call);
  const a3 = await t.chunk(1, { name: "pic.png", data: "c", last: true }, call);
  assert.deepEqual(seen.map((s) => [s.name, s.upload, s.last]), [["pic.png", null, false], [null, 5, false], [null, 5, true]]);
  assert.deepEqual([a1.done, a2.done, a3.done], [false, false, true]);
  assert.ok(a1.ok && a2.ok && a3.ok);
  assert.equal(t.open, 0, "an answer with an id forgets the paste");
});

test("a one-chunk paste: first call with last true ends with the id", async () => {
  const t = new PasteThreads();
  const a = await t.chunk(9, { name: null, data: "a", last: true }, async () => ({ id: 1 }));
  assert.deepEqual(a, { ok: true, error: null, done: true, remove: null });
  assert.equal(t.open, 0);
});

test("two pastes thread independently", async () => {
  const t = new PasteThreads();
  const seen: [number, number | null][] = [];
  let next = 10;
  const call = (tag: number) => async (p: Seen) => {
    seen.push([tag, p.upload]);
    return p.upload === null ? { upload: next++ } : { id: tag };
  };
  await t.chunk(1, { name: "a", data: "x", last: false }, call(1));
  await t.chunk(2, { name: "b", data: "x", last: false }, call(2));
  const d1 = await t.chunk(1, { name: "a", data: "x", last: true }, call(1));
  const d2 = await t.chunk(2, { name: "b", data: "x", last: true }, call(2));
  assert.deepEqual(seen, [[1, null], [2, null], [1, 10], [2, 11]]);
  assert.ok(d1.done && d2.done);
});

test("abort forgets the token: a later chunk of that id is an error with no call; a late answer changes nothing", async () => {
  const t = new PasteThreads();
  const seen: (number | null)[] = [];
  await t.chunk(1, { name: "a", data: "x", last: false }, async (p) => (seen.push(p.upload), { upload: 4 }));
  t.abort(1);
  assert.equal(t.has(1), false);
  const again = await t.chunk(1, { name: "a", data: "x", last: false }, async (p) => (seen.push(p.upload), { upload: 6 }));
  assert.equal(again.ok, false);
  assert.deepEqual(seen, [null]);
  // an abort while a chunk is in flight: its answer is void and the token is not stored
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const pending = t.chunk(2, { name: "z", data: "x", last: false }, async () => (await gate, { upload: 8 }));
  t.abort(2);
  release();
  const late = await pending;
  assert.equal(late.ok, false);
  assert.equal(t.has(2), false);
});

test("an error forgets the paste and is reported", async () => {
  const t = new PasteThreads();
  await t.chunk(1, { name: "a", data: "x", last: false }, async () => ({ upload: 3 }));
  const a = await t.chunk(1, { name: "a", data: "x", last: false }, async () => {
    throw new Error("too many pasted files");
  });
  assert.deepEqual(a, { ok: false, error: "too many pasted files", done: false, remove: null });
  assert.equal(t.has(1), false);
  // the file is over: its next chunk makes no call; the next file (a new id) starts clean
  const seen: (number | null)[] = [];
  const next = await t.chunk(1, { name: "a", data: "x", last: false }, async (p) => (seen.push(p.upload), { upload: 1 }));
  assert.equal(next.ok, false);
  await t.chunk(2, { name: "b", data: "x", last: false }, async (p) => (seen.push(p.upload), { upload: 1 }));
  assert.deepEqual(seen, [null]);
});

test("an answer with neither upload nor id is an error and forgets the paste", async () => {
  const t = new PasteThreads();
  const a = await t.chunk(1, { name: "a", data: "x", last: false }, async () => ({}));
  assert.equal(a.ok, false);
  assert.equal(t.has(1), false);
});

test("chunks of one paste are answered in order even when sent back to back", async () => {
  const t = new PasteThreads();
  const order: string[] = [];
  const call = async (p: Seen) => {
    order.push(`${p.data}@${p.upload}`);
    await new Promise((r) => setTimeout(r, p.data === "a" ? 20 : 0));
    return p.last ? { id: 1 } : { upload: 2 };
  };
  const [x, y] = await Promise.all([
    t.chunk(1, { name: "n", data: "a", last: false }, call),
    t.chunk(1, { name: "n", data: "b", last: true }, call),
  ]);
  assert.deepEqual(order, ["a@null", "b@2"]);
  assert.ok(x.ok && y.done);
});

test("forgetAll voids every token", async () => {
  const t = new PasteThreads();
  await t.chunk(1, { name: "a", data: "x", last: false }, async () => ({ upload: 3 }));
  await t.chunk(2, { name: "a", data: "x", last: false }, async () => ({ upload: 4 }));
  assert.equal(t.open, 2);
  t.forgetAll();
  assert.equal(t.open, 0);
});

// ---- the state keeping ----

const state = (n: number, chat = 1): StripState => ({ chat, notice: `n${n}` }) as unknown as StripState;

test("a state is kept and shown again at ready; with none kept, ready asks strip.get", () => {
  const k = new StripKeeper();
  assert.deepEqual(k.onReady(), { kind: "get" });
  k.changed(state(1));
  k.changed(state(2));
  assert.deepEqual(k.onReady(), { kind: "repaint", state: state(2) });
  assert.deepEqual(k.onReady(), { kind: "repaint", state: state(2) }, "a reload again");
});

test("a kept null state (an emptied strip) is repainted, not asked again", () => {
  const k = new StripKeeper();
  k.changed(null);
  assert.deepEqual(k.onReady(), { kind: "repaint", state: null });
});

test("the answer of strip.get counts only while nothing was kept meanwhile", () => {
  const k = new StripKeeper();
  assert.equal(k.got(state(1)), true);
  assert.equal(k.last?.notice, "n1");
  const j = new StripKeeper();
  j.changed(state(5));
  assert.equal(j.got(state(1)), false);
  assert.equal(j.last?.notice, "n5");
});

test("reset forgets the state of an old engine", () => {
  const k = new StripKeeper();
  k.changed(state(1));
  k.reset();
  assert.equal(k.last, null);
  assert.deepEqual(k.onReady(), { kind: "get" });
});

// ---- the fix round: forgotten ids, a cancelled last chunk ----

test("F5: after the engine-reset forget a chunk of a known id makes no wire call; a new page may reuse ids", async () => {
  const t = new PasteThreads();
  const calls: (number | null)[] = [];
  const call = async (p: Seen) => (calls.push(p.upload), { upload: 3 });
  const a = await t.chunk(1, { name: "a", data: "x", last: false }, call);
  assert.equal(a.ok, true);
  t.forgetAll(); // reset(): the tokens go, the ids stay known
  const b = await t.chunk(1, { name: null, data: "y", last: false }, call);
  assert.deepEqual(b, { ok: false, error: "The paste was cancelled.", done: false, remove: null });
  assert.deepEqual(calls, [null]);
  t.pageGone(); // a new page counts from 1 again
  const c = await t.chunk(1, { name: "n", data: "z", last: false }, call);
  assert.equal(c.ok, true);
  assert.deepEqual(calls, [null, null]);
});

test("F8: an abort while the last chunk is in flight hands the added row back for removal", async () => {
  const t = new PasteThreads();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const pending = t.chunk(1, { name: "s", data: "x", last: true }, async () => (await gate, { id: 5 }));
  await new Promise((r) => setImmediate(r)); // the call is in flight
  t.abort(1);
  release();
  const late = await pending;
  assert.equal(late.ok, false);
  assert.equal(late.remove, 5);
  // a normal end hands nothing back
  const ok = await t.chunk(2, { name: "s", data: "x", last: true }, async () => ({ id: 6 }));
  assert.equal(ok.remove, null);
});
