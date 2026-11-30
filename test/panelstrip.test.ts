// SPDX-License-Identifier: AGPL-3.0-only
// PanelStrip with a fake host and a fake client: what the host posts to the page and which wire
// calls it makes, for the cases of the X4c2 review (F1-F12 and the contract mismatches).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Client } from "../src/client";
import { errorNotice, PanelStrip, type PanelStripHost } from "../src/panelstrip";
import { RpcError } from "../src/rpc";
import { ErrorCode, type StripState } from "../src/wire";

type Msg = { type: string; [k: string]: unknown };

const state = (n = 1, chat = 1): StripState => ({ chat, notice: `n${n}` }) as unknown as StripState;

interface Calls {
  names: string[];
  paste: { name: string | null; data: string; upload: number | null; last: boolean }[];
}

/** A fake client: every method records its call; `over` replaces methods. */
function fakeClient(over: Record<string, unknown> = {}): { client: Client; calls: Calls } {
  const calls: Calls = { names: [], paste: [] };
  const rec = (n: string, v: unknown) => async (...a: unknown[]) => {
    calls.names.push(`${n}:${JSON.stringify(a.slice(1))}`);
    return v;
  };
  const base: Record<string, unknown> = {
    stripGet: async () => (calls.names.push("stripGet"), state(9)),
    stripAdd: rec("stripAdd", {}),
    stripRemove: rec("stripRemove", {}),
    stripAsFile: rec("stripAsFile", {}),
    stripAnswerFolders: rec("stripAnswerFolders", {}),
    stripAnswerLocation: rec("stripAnswerLocation", { applied: true, sent: false }),
    stripContext: rec("stripContext", {}),
    stripClear: rec("stripClear", {}),
    stripSend: rec("stripSend", { step: "sent" }),
    stripThumb: rec("stripThumb", { mime: "image/png", data: "AAAA" }),
    stripPaste: async (_c: number, name: string | null, data: string, upload: number | null, last: boolean) => {
      calls.paste.push({ name, data, upload, last });
      return last ? { id: 5 } : { upload: 3 };
    },
  };
  return { client: { ...base, ...over } as unknown as Client, calls };
}

function setup(over: Record<string, unknown> = {}, opts: { noClient?: boolean; paths?: string[] } = {}) {
  const { client, calls } = fakeClient(over);
  const posts: Msg[] = [];
  const logs: string[] = [];
  const host: PanelStripHost = {
    client: () => (opts.noClient ? undefined : client),
    post: (m) => posts.push(m as Msg),
    pickPaths: async () => opts.paths ?? [],
    log: (l) => logs.push(l),
  };
  const strip = new PanelStrip(1, host);
  return { strip, posts, calls, logs };
}

const types = (posts: Msg[]) => posts.map((p) => p.type);

test("errorNotice: a full spool (BUSY 'too many pasted files') names the paperclip", () => {
  const n = errorNotice(new RpcError(ErrorCode.busy, "too many pasted files", "strip.paste"));
  assert.match(n, /paperclip/);
  assert.equal(errorNotice(new RpcError(ErrorCode.busy, "too many open uploads", "strip.paste")), "too many open uploads");
  assert.equal(errorNotice(new Error("x")), "x");
});

test("a change before ready posts nothing; ready then shows the kept state; a state of another chat is ignored", async () => {
  const { strip, posts, calls } = setup();
  strip.onChanged(state(1));
  strip.onChanged(state(2, 77));
  assert.equal(posts.length, 0);
  await strip.onReady();
  assert.equal(posts.length, 1);
  assert.equal((posts[0].state as StripState & { notice: string }).notice, "n1");
  assert.equal(calls.names.includes("stripGet"), false);
  strip.onChanged(state(3));
  assert.equal(posts.length, 2);
});

test("ready with nothing kept asks strip.get and shows its answer", async () => {
  const { strip, posts, calls } = setup();
  await strip.onReady();
  assert.deepEqual(calls.names, ["stripGet"]);
  assert.deepEqual(types(posts), ["strip"]);
});

test("a failed send posts stripSent with the error; a good one posts the step", async () => {
  const bad = setup({ stripSend: async () => { throw new RpcError(ErrorCode.sendRefused, "Refused", "strip.send"); } });
  await bad.strip.onMessage({ type: "stripSend", text: "hi", replyTo: null });
  assert.deepEqual(bad.posts, [{ type: "stripSent", step: "", error: "Refused" }]);
  const ok = setup();
  await ok.strip.onMessage({ type: "stripSend", text: "hi", replyTo: null });
  assert.deepEqual(ok.posts, [{ type: "stripSent", step: "sent", error: null }]);
});

test("a thumbnail goes through thumbSrc: svg becomes null, png a data URL", async () => {
  const svg = setup({ stripThumb: async () => ({ mime: "image/svg+xml", data: "AAAA" }) });
  await svg.strip.onMessage({ type: "stripThumb", id: 4 });
  assert.deepEqual(svg.posts, [{ type: "stripThumb", id: 4, src: null }]);
  const png = setup();
  await png.strip.onMessage({ type: "stripThumb", id: 4 });
  assert.deepEqual(png.posts, [{ type: "stripThumb", id: 4, src: "data:image/png;base64,AAAA" }]);
});

// ---- F1: the answer's result goes to the page ----

test("F1: an answer that sent the files posts stripAnswered with sent true", async () => {
  const { strip, posts, calls } = setup({ stripAnswerLocation: async () => ({ applied: true, sent: true }) });
  await strip.onMessage({ type: "stripAnswerLocation", answer: "send", remember: null });
  assert.deepEqual(posts, [{ type: "stripAnswered", kind: "location", applied: true, sent: true, error: null }]);
  assert.deepEqual(calls.names, []); // the fake above replaced the recording one
});

test("F1: the folder answer is acknowledged with sent false; a failed answer carries the error", async () => {
  const f = setup();
  await f.strip.onMessage({ type: "stripAnswerFolders", answer: "zip" });
  assert.deepEqual(f.posts, [{ type: "stripAnswered", kind: "folders", applied: true, sent: false, error: null }]);
  const bad = setup({ stripAnswerLocation: async () => { throw new RpcError(ErrorCode.notFound, "No such chat", "strip.answerLocation"); } });
  await bad.strip.onMessage({ type: "stripAnswerLocation", answer: "hold", remember: null });
  assert.deepEqual(bad.posts, [{ type: "stripAnswered", kind: "location", applied: false, sent: false, error: "No such chat" }]);
  const none = setup({}, { noClient: true });
  await none.strip.onMessage({ type: "stripAnswerFolders", answer: "cancel" });
  assert.equal(none.posts[0].error, "Kourier is not connected.");
});

test("mismatch 6: the remember word reaches the wire as the page gave it (null stays null)", async () => {
  const { strip, calls } = setup();
  await strip.onMessage({ type: "stripAnswerLocation", answer: "send", remember: null });
  assert.match(calls.names[0], /^stripAnswerLocation:\["send",null\]$/);
});

// ---- F4: a new engine ----

test("F4: reset tells the page (a null state) and the chat reopened asks strip.get", async () => {
  const { strip, posts, calls } = setup();
  await strip.onReady();
  strip.onChanged(state(1));
  posts.length = 0;
  strip.reset();
  assert.deepEqual(posts, [{ type: "strip", state: null }]);
  assert.equal(strip.last, null);
  await strip.reopened();
  assert.deepEqual(calls.names.filter((n) => n === "stripGet").length, 2); // on ready and after the reset
  assert.deepEqual(types(posts), ["strip", "strip"]);
  assert.equal(((posts as Msg[])[1].state as unknown as { notice: string }).notice, "n9");
});

test("F4: reopened does nothing while the page is not ready (ready asks itself)", async () => {
  const { strip, calls } = setup();
  strip.reset();
  await strip.reopened();
  assert.deepEqual(calls.names, []);
});

// ---- F5, F8, F9: pastes ----

test("N2: a reset while a paste is open posts a notice besides the null state", async () => {
  const { strip, posts } = setup();
  await strip.onReady();
  await strip.onMessage(chunk(1)); // answered with an upload: the thread is open
  posts.length = 0;
  strip.reset();
  assert.deepEqual(posts, [
    { type: "stripNotice", text: "A pasted file was not finished; paste it again." },
    { type: "strip", state: null },
  ]);
  const q = setup();
  await q.strip.onReady();
  q.posts.length = 0;
  q.strip.reset();
  assert.deepEqual(q.posts, [{ type: "strip", state: null }]);
});

const chunk = (paste: number, last = false) => ({ type: "stripPaste" as const, paste, name: "a.png", data: "AAAA", last });

test("F5: a chunk of a file forgotten by an engine reset is answered with an error and no wire call", async () => {
  const { strip, posts, calls } = setup();
  await strip.onReady();
  await strip.onMessage(chunk(1));
  assert.equal(calls.paste.length, 1);
  strip.reset();
  posts.length = 0;
  await strip.onMessage(chunk(1));
  assert.equal(calls.paste.length, 1); // no second call, in particular none with upload: null
  assert.equal(posts.length, 1); // the page is told that file is over
  assert.equal(posts[0].type, "stripPasted");
  assert.equal(posts[0].ok, false);
  assert.equal(posts[0].done, false);
});

test("F5: a stripPasted of a call begun under an older page is not posted to the next page", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { strip, posts } = setup({ stripPaste: async () => (await gate, { upload: 3 }) });
  await strip.onReady();
  const pending = strip.onMessage(chunk(1));
  await new Promise((r) => setImmediate(r)); // the call is in flight
  strip.pageGone();
  await strip.onReady(); // the new page
  posts.length = 0;
  release();
  await pending;
  assert.equal(posts.some((p) => p.type === "stripPasted"), false);
});

test("F8: a cancel while the last chunk is in flight removes the row the engine added", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const { strip, posts, calls } = setup({ stripPaste: async () => (await gate, { id: 5 }) });
  await strip.onReady();
  const pending = strip.onMessage(chunk(1, true));
  await new Promise((r) => setImmediate(r)); // the call is in flight
  await strip.onMessage({ type: "stripPasteAbort", paste: 1 });
  release();
  await pending;
  assert.ok(calls.names.includes("stripRemove:[5]"), calls.names.join(","));
  const a = posts.find((p) => p.type === "stripPasted");
  assert.equal(a?.ok, false);
});

test("F9: a page that goes while a paste is open leaves a notice for the next page", async () => {
  const { strip, posts } = setup();
  await strip.onReady();
  await strip.onMessage(chunk(1)); // answered with an upload: the thread is open
  posts.length = 0;
  strip.pageGone();
  assert.deepEqual(posts, [{ type: "stripNotice", text: "A pasted file was not finished; paste it again." }]);
  // no open thread: no notice
  const q = setup();
  await q.strip.onReady();
  q.posts.length = 0;
  q.strip.pageGone();
  assert.deepEqual(q.posts, []);
});

// ---- F11: nothing silent ----

test("F11: the paperclip with no client leaves a notice; so does a paste and a remove", async () => {
  const { strip, posts } = setup({}, { noClient: true, paths: ["/a"] });
  await strip.onMessage({ type: "attach" });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].type, "stripNotice");
  assert.equal(posts[0].text, "Kourier is not connected.");
  posts.length = 0;
  await strip.onMessage(chunk(1));
  assert.equal(posts[0].type, "stripPasted");
  assert.equal(posts[0].ok, false);
  posts.length = 0;
  await strip.onMessage({ type: "stripRemove", id: 1 });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].type, "stripNotice");
  assert.equal(posts[0].text, "Kourier is not connected.");
});

test("F11: tell() posts a page notice (a chat that did not open)", () => {
  const { strip, posts } = setup();
  strip.tell("Kourier is not connected.");
  assert.deepEqual(posts, [{ type: "stripNotice", text: "Kourier is not connected." }]);
});

test("a drop's left-out items give a notice and the kept paths go to strip.add", async () => {
  const { strip, posts, calls } = setup();
  await strip.onMessage({ type: "stripDrop", codeUriList: "file:///a\nhttps://x/y", uriList: null, skipped: 1 });
  assert.equal(posts[0].type, "stripNotice");
  assert.match(String(posts[0].text), /2 dropped items/);
  assert.deepEqual(calls.names, ['stripAdd:[["/a"]]']);
});

test("a malformed page message is dropped with a log line", async () => {
  const { strip, posts, logs } = setup();
  await strip.onRaw({ type: "stripRemove", id: "x" });
  assert.deepEqual(posts, []);
  assert.equal(logs.length, 1);
});
