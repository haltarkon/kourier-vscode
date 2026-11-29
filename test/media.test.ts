// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import {
  askBeforeSystemOpen,
  attachmentFact,
  isLocalScheme,
  Copies,
  dataUrl,
  fileClick,
  keepBothName,
  looksBinary,
  Lru,
  Strip,
  textByName,
  ThumbQueue,
  thumbKey,
  type Thumb,
  type ThumbJob,
} from "../src/media";
import type { ChatMediaEntry } from "../src/wire";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M: any = createRequire(__filename)("../../media/mediacore.js");

test("LRU keeps to its byte cap, oldest out, a get refreshes", () => {
  const c = new Lru<string>(100);
  c.set("a", "A", 40);
  c.set("b", "B", 40);
  assert.equal(c.get("a"), "A"); // a is now the newest
  c.set("c", "C", 40); // 120 > 100: b (oldest) goes
  assert.equal(c.has("b"), false);
  assert.equal(c.has("a"), true);
  assert.equal(c.has("c"), true);
  assert.equal(c.bytes, 80);
  c.set("a", "A2", 10); // replacing re-counts
  assert.equal(c.bytes, 50);
  c.set("huge", "H", 101); // over the cap alone: not kept
  assert.equal(c.has("huge"), false);
  assert.equal(c.bytes, 50);
});

test("data: URLs only for the four allowed types and real base64", () => {
  for (const m of ["image/jpeg", "image/png", "image/gif", "image/webp"]) assert.match(dataUrl(m, "QUJD") ?? "", /^data:image\//);
  for (const m of ["image/svg+xml", "text/html", "image/avif", "image/bmp", "application/octet-stream", ""]) assert.equal(dataUrl(m, "QUJD"), undefined);
  assert.equal(dataUrl("image/png", "QU JD"), undefined);
  assert.equal(dataUrl("image/png", 'QUJD"onerror="x'), undefined);
  assert.equal(dataUrl("image/png", "QUJ"), undefined);
});

test("thumbnail edge steps: 240 / 480 / 720 / 960, never above 2048", () => {
  assert.equal(M.edgeFor(100, 1), 240);
  assert.equal(M.edgeFor(240, 1), 240);
  assert.equal(M.edgeFor(241, 1), 480);
  assert.equal(M.edgeFor(240, 2), 480);
  assert.equal(M.edgeFor(300, 2), 720);
  assert.equal(M.edgeFor(480, 2), 960);
  assert.equal(M.edgeFor(5000, 3), 2048);
  assert.equal(thumbKey(3, "r", "thumb", 480), "3|r|thumb|480");
  assert.equal(thumbKey(3, "r", "blurhash", 32), "3|r|blurhash|0");
});

test("preview sizes: 240 px tall, a sticker 160, capped by the column", () => {
  assert.deepEqual(M.previewSize({ width: 640, height: 480 }, 1000), { w: 320, h: 240 });
  assert.deepEqual(M.previewSize({ width: 200, height: 100 }, 1000), { w: 200, h: 100 });
  assert.deepEqual(M.previewSize({ width: 256, height: 256, sticker: true }, 1000), { w: 160, h: 160 });
  assert.deepEqual(M.previewSize({ width: 640, height: 480 }, 160), { w: 160, h: 120 });
  assert.deepEqual(M.previewSize({ width: 0, height: 0 }, 1000), { w: 240, h: 240 });
});

test("album layout follows the rows and says +N from total", () => {
  const items = Array.from({ length: 9 }, () => ({}));
  const block = {
    items,
    total: 9,
    rows: [
      { first: 0, count: 1, aspect: 1.5, prefix: [0] },
      { first: 1, count: 2, aspect: 1.8, prefix: [0, 0.4] },
    ],
  };
  const l = M.albumLayout(block);
  assert.equal(l.shown, 3);
  assert.equal(l.more, 6);
  assert.deepEqual(l.rows[0].tiles, [{ index: 0, share: 1 }]);
  assert.equal(l.rows[1].tiles[0].share, 0.4);
  assert.ok(Math.abs(l.rows[1].tiles[1].share - 0.6) < 1e-9);
  assert.equal(M.albumLayout({ ...block, total: 3 }).more, 0);
  // a row that points past the items is cut, not invented
  assert.equal(M.albumLayout({ items: [{}], total: 1, rows: [{ first: 0, count: 3, aspect: 1, prefix: [0, 0.3, 0.6] }] }).shown, 1);
});

test("icon map: the view model's keys, an unknown key is a plain file", () => {
  assert.equal(M.iconFor("application-pdf"), "codicon-file-pdf");
  assert.equal(M.iconFor("application-x-archive"), "codicon-file-zip");
  assert.equal(M.iconFor("audio-x-generic"), "codicon-unmute");
  assert.equal(M.iconFor("media-record"), "codicon-unmute");
  assert.equal(M.iconFor("video-x-generic"), "codicon-device-camera-video");
  assert.equal(M.iconFor("x-office-spreadsheet"), "codicon-table");
  assert.equal(M.iconFor("application-octet-stream"), "codicon-file-binary");
  assert.equal(M.iconFor("something-new"), "codicon-file");
  assert.equal(M.iconFor("constructor"), "codicon-file");
  assert.equal(M.badgeText("Flight plan.pdf"), "PDF");
  assert.equal(M.badgeText("noext"), "FILE");
});

test("state -> action table", () => {
  const v = (s: string, ask = false, up: unknown = null) => M.stateView(s, ask, up);
  assert.equal(v("remote").action, "download");
  assert.equal(v("downloading").busy, true);
  assert.equal(v("downloading").action, null);
  assert.deepEqual([v("failed").action, v("failed").label], ["download", "Retry"]);
  assert.equal(v("local").action, null);
  assert.equal(v("expired").action, null);
  assert.equal(v("expired", true).label, "Ask your phone");
  assert.equal(v("unavailable", true).action, "download");
  assert.equal(v("unavailable").action, null);
  assert.equal(v("asking").action, null);
  assert.equal(v("asking").note, true);
  assert.equal(v("noanswer", true).label, "Retry");
  assert.equal(v("noanswer").action, null);
  assert.equal(v("nomessage").action, null);
  assert.equal(v("nofile").note, true);
  assert.equal(v("local", false, { share: 0.2 }).action, "cancel");
});

test("Keep both names", () => {
  assert.equal(keepBothName("a.txt", () => false), "a (1).txt");
  assert.equal(keepBothName("a.txt", (n) => n === "a (1).txt"), "a (2).txt");
  assert.equal(keepBothName("archive.tar.gz", () => false), "archive (1).tar.gz");
  assert.equal(keepBothName("noext", () => false), "noext (1)");
  assert.equal(keepBothName(".hidden", () => false), ".hidden (1)");
  assert.equal(keepBothName("my.photo.jpg", () => false), "my.photo (1).jpg");
});

test("text-like: by extension, then by NUL bytes", () => {
  for (const n of ["notes.md", "a.JSON", "run.sh", "ridge-track.gpx", "Makefile", "x.rs"]) assert.equal(textByName(n), true, n);
  for (const n of ["a.pdf", "b.zip", "photo.jpg", "noext", "x.exe", "weird."]) assert.equal(textByName(n), false, n);
  assert.equal(looksBinary(new Uint8Array([104, 105, 0, 106])), true);
  assert.equal(looksBinary(new TextEncoder().encode("plain text\n")), false);
});

test("ask first unless the stated type AND the sniffed type are media", () => {
  assert.equal(askBeforeSystemOpen(true, "image/png"), false);
  assert.equal(askBeforeSystemOpen(true, "audio/ogg"), false);
  assert.equal(askBeforeSystemOpen(true, "video/mp4"), false);
  assert.equal(askBeforeSystemOpen(false, "image/png"), true);
  assert.equal(askBeforeSystemOpen(true, "application/pdf"), true);
  assert.equal(askBeforeSystemOpen(true, "application/octet-stream"), true);
});

test("file card clicks", () => {
  assert.equal(fileClick("remote", "a.pdf", false), "download");
  assert.equal(fileClick("local", "a.md", false), "text");
  assert.equal(fileClick("local", "a.pdf", false), "menu");
  assert.equal(fileClick("expired", "a.pdf", true), "download");
  assert.equal(fileClick("nofile", "a.pdf", false), "none");
});

const job = (att: number, edge = 240): ThumbJob => ({ attachment: att, rev: "r", variant: "thumb", edge });
const THUMB: Thumb = { url: "data:image/png;base64,AAAA", width: 1, height: 1, mime: "image/png" };

test("thumb queue: at most 4 in flight, FIFO, dedupe, cancel before start", async () => {
  const started: number[] = [];
  const release: (() => void)[] = [];
  const done: number[] = [];
  const q = new ThumbQueue({
    fetch: (j) => {
      started.push(j.attachment);
      return new Promise((res) => release.push(() => res(THUMB)));
    },
    done: (j) => done.push(j.attachment),
    isBusy: () => false,
    later: () => undefined,
  });
  for (let a = 1; a <= 7; a++) q.request(job(a));
  q.request(job(2)); // already in flight
  q.request(job(6)); // already waiting
  assert.deepEqual(started, [1, 2, 3, 4]);
  assert.equal(q.queued, 3);
  q.cancel(job(5));
  assert.equal(q.queued, 2);
  release[0]();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, [1, 2, 3, 4, 6]);
  release.forEach((r) => r());
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, [1, 2, 3, 4, 6, 7]);
  assert.equal(q.peak, 4);
  release.forEach((r) => r());
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(done.sort(), [1, 2, 3, 4, 6, 7]);
});

test("thumb queue: BUSY retries later with a growing pause, then gives up", async () => {
  const later: { fn: () => void; ms: number }[] = [];
  let calls = 0;
  const results: (Thumb | undefined)[] = [];
  const q = new ThumbQueue(
    {
      fetch: () => {
        calls++;
        return calls < 3 ? Promise.reject(new Error("busy")) : Promise.resolve(THUMB);
      },
      done: (_j, t) => results.push(t),
      isBusy: () => true,
      later: (fn, ms) => later.push({ fn, ms }),
    },
    4,
    6,
  );
  q.request(job(1));
  await new Promise((r) => setImmediate(r));
  assert.equal(later.length, 1);
  later.shift()!.fn();
  await new Promise((r) => setImmediate(r));
  const second = later.shift()!;
  assert.ok(second.ms > 400, "the pause grows");
  second.fn();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(results, [THUMB]);
  // always BUSY: gives up after maxTries
  const gave: (Thumb | undefined)[] = [];
  const q2 = new ThumbQueue({ fetch: () => Promise.reject(new Error("busy")), done: (_j, t) => gave.push(t), isBusy: () => true, later: (fn) => fn() }, 4, 3);
  q2.request(job(9));
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(gave, [undefined]);
});

test("copies: one media.open per attachment, closed when the last holder lets go", async () => {
  const log: string[] = [];
  const c = new Copies<object, { path: string }>(
    async (a) => (log.push("open " + a), { path: "/m/" + a }),
    async (a) => void log.push("close " + a),
  );
  const h1 = {};
  const h2 = {};
  assert.deepEqual(await c.hold(7, h1), { path: "/m/7" });
  await c.hold(7, h2);
  assert.deepEqual(log, ["open 7"]);
  await c.drop(7, h1);
  assert.equal(c.held(7), true);
  await c.drop(7, h2);
  assert.deepEqual(log, ["open 7", "close 7"]);
  await c.hold(8, h1);
  await c.hold(9, h1);
  await c.dropAll(h1);
  assert.equal(c.count, 0);
  assert.deepEqual(log.slice(2), ["open 8", "open 9", "close 8", "close 9"]);
});

const entry = (att: number): ChatMediaEntry => ({
  message: att * 10, sortKey: att * 100, idx: 0, attachment: att, kind: "image", mime: "image/jpeg", width: 1, height: 1, state: "local", save: true, rev: "r",
});

test("viewer strip: previous is older, next is newer, pages merge", () => {
  const s = new Strip();
  assert.equal(s.start([entry(9), entry(8), entry(7)], true, 8), true);
  assert.equal(s.current?.attachment, 8);
  assert.equal(s.hasNewer, true);
  assert.equal(s.hasOlder, true);
  assert.equal(s.move(-1), true);
  assert.equal(s.current?.attachment, 9);
  assert.equal(s.move(-1), false);
  s.move(1);
  s.move(1);
  assert.equal(s.current?.attachment, 7);
  assert.equal(s.hasOlder, true); // more pages after the last item
  assert.deepEqual(s.olderCursor, { sortKey: 700, message: 70, idx: 0 });
  s.addOlder([entry(7), entry(6)], false);
  assert.equal(s.items.length, 4);
  assert.equal(s.hasOlder, true);
  s.move(1);
  assert.equal(s.hasOlder, false);
  assert.equal(new Strip().start([entry(1)], false, 2), false);
});

const tick = () => new Promise((r) => setImmediate(r));

test("keep both: a long extension stays whole (L14)", () => {
  assert.equal(keepBothName("app.properties", () => false), "app (1).properties");
});

test("copies: two holds at once open once; the engine copy is closed once (M2)", async () => {
  const log: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const c = new Copies<object, { path: string }>(
    async (a) => {
      log.push("open " + a);
      await gate;
      return { path: "/m/" + a };
    },
    async (a) => void log.push("close " + a),
  );
  const h1 = {};
  const h2 = {};
  const p1 = c.hold(5, h1);
  const p2 = c.hold(5, h2);
  release();
  assert.deepEqual(await Promise.all([p1, p2]), [{ path: "/m/5" }, { path: "/m/5" }]);
  assert.deepEqual(log, ["open 5"]);
  await c.drop(5, h1);
  await c.drop(5, h2);
  assert.deepEqual(log, ["open 5", "close 5"]);
});

test("copies: a drop while the open is in flight closes after the open; a failed open leaves no entry", async () => {
  const log: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const c = new Copies<object, string>(
    async (a) => {
      await gate;
      log.push("open " + a);
      return "x";
    },
    async (a) => void log.push("close " + a),
  );
  const h = {};
  const p = c.hold(1, h);
  const d = c.drop(1, h);
  release();
  await p;
  await d;
  assert.deepEqual(log, ["open 1", "close 1"]);
  const bad = new Copies<object, string>(
    async () => {
      throw new Error("no");
    },
    async () => assert.fail("never closed: never opened"),
  );
  await assert.rejects(bad.hold(2, {}));
  await tick();
  assert.equal(bad.held(2), false);
});

test("copies: forgetAll empties the book without closing", async () => {
  const log: string[] = [];
  const c = new Copies<object, string>(async () => "r", async (a) => void log.push("close " + a));
  await c.hold(1, {});
  c.forgetAll();
  assert.equal(c.count, 0);
  assert.equal(c.held(1), false);
  assert.deepEqual(log, []);
});

test("thumb queue: a cancelled in-flight job never calls done (T1)", async () => {
  const done: number[] = [];
  let release!: () => void;
  const q = new ThumbQueue({
    fetch: () => new Promise((res) => (release = () => res(THUMB))),
    done: (j) => done.push(j.attachment),
    isBusy: () => false,
    later: () => undefined,
  });
  q.request(job(1));
  q.cancel(job(1));
  release();
  await tick();
  assert.deepEqual(done, []);
});

test("thumb queue: no done after dispose; a cancel during the BUSY pause stops the retry (L11)", async () => {
  const done: number[] = [];
  let release!: () => void;
  const q = new ThumbQueue({
    fetch: () => new Promise((res) => (release = () => res(THUMB))),
    done: (j) => done.push(j.attachment),
    isBusy: () => false,
    later: () => undefined,
  });
  q.request(job(1));
  q.dispose();
  release();
  await tick();
  assert.deepEqual(done, []);

  const later: (() => void)[] = [];
  let calls = 0;
  const q2 = new ThumbQueue({
    fetch: () => (calls++, Promise.reject(new Error("busy"))),
    done: () => undefined,
    isBusy: () => true,
    later: (fn) => later.push(fn),
  });
  q2.request(job(3));
  await tick();
  assert.equal(calls, 1);
  q2.cancel(job(3)); // sleeping in the backoff
  later.shift()!();
  await tick();
  assert.equal(calls, 1, "the cancelled job is not fetched again");
  // asked again meanwhile: the old timer must not run a second fetch
  q2.request(job(4));
  await tick();
  assert.equal(calls, 2);
  q2.request(job(4));
  later.forEach((f) => f());
  await tick();
});

test("only a local scheme is a path on this computer (M6)", () => {
  assert.equal(isLocalScheme("file"), true);
  for (const s of ["vscode-remote", "vscode-vfs", "untitled", "ssh", ""]) assert.equal(isLocalScheme(s), false, s);
});

test("the host finds an attachment's facts in the chat's own rows (L1)", () => {
  const rows = [
    { blocks: [{ type: "text" }, { type: "image", media: { attachment: 4 }, statedMedia: true, state: "local", ask: false, save: true }] },
    { blocks: [{ type: "album", items: [{ media: { attachment: 9 }, statedMedia: false, state: "remote", ask: true, save: false }] }] },
    { blocks: [{ type: "file", attachment: 12, name: "a.pdf", statedMedia: false, state: "local", ask: false, save: true }] },
  ];
  assert.deepEqual(attachmentFact(rows, 4), { statedMedia: true, name: "", state: "local", ask: false, save: true, visual: true });
  assert.equal(attachmentFact(rows, 9)?.state, "remote");
  assert.deepEqual(attachmentFact(rows, 12), { statedMedia: false, name: "a.pdf", state: "local", ask: false, save: true, visual: false });
  assert.equal(attachmentFact(rows, 9)?.statedMedia, false, "an album item the sender did not state as media");
  assert.equal(attachmentFact(rows, 12)?.statedMedia, false, "a file the sender did not state as media");
  assert.equal(attachmentFact(rows, 77), undefined);
});

test("page rules: a clip is a loop clip on the wire (kind video + clip); the viewer menu needs a visual (M10, L12)", () => {
  assert.equal(M.isLoopClip({ kind: "video", clip: true }), true);
  assert.equal(M.isLoopClip({ kind: "video", clip: false }), false);
  assert.equal(M.mediaContext(1, 2, true, true).kourierVisual, true);
  assert.equal(M.mediaContext(1, 2, true, false).kourierVisual, false);
  assert.equal(M.mediaContext(1, 2, false, true).kourierVisual, false);
});
