// SPDX-License-Identifier: AGPL-3.0-only
// Host-side fixes of the second review round, against a fake of the `vscode` module: the text cap,
// the full-size variant out of the LRU, Save As to a non-file target, hand-off owners and the
// 10-minute release, the viewer's superseded hold, the panel's thumbnail queue after the page is gone,
// Quick Reply / Send to Chat state after a new engine.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import Module from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

type Fn = (...a: unknown[]) => unknown;
const calls = { warn: [] as unknown[][], info: [] as unknown[][], opened: [] as string[], docs: [] as string[], panels: [] as FakePanel[] };
let saveTarget: { scheme: string; fsPath: string } | undefined;
let warnAnswer: string | undefined = "Open";

class FakePanel {
  posts: any[] = [];
  handlers: ((m: unknown) => void)[] = [];
  disposers: (() => void)[] = [];
  webview = {
    html: "",
    cspSource: "csp",
    postMessage: (m: unknown) => (this.posts.push(m), Promise.resolve(true)),
    onDidReceiveMessage: (f: (m: unknown) => void) => (this.handlers.push(f), { dispose() {} }),
    asWebviewUri: (u: { fsPath: string }) => ({ toString: () => "wv:" + u.fsPath }),
  };
  visible = true;
  active = true;
  title = "";
  iconPath: unknown;
  onDidChangeViewState = () => ({ dispose() {} });
  onDidDispose = (f: () => void) => (this.disposers.push(f), { dispose() {} });
  reveal() {}
  dispose() {
    this.disposers.forEach((f) => f());
  }
}

const file = (p: string) => ({ scheme: "file", fsPath: p, toString: () => "file://" + p });
const fake = {
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
  ViewColumn: { Beside: 2, Active: -1 },
  StatusBarAlignment: { Right: 2 },
  Uri: {
    file,
    from: (o: { scheme: string; path: string }) => ({ ...o, fsPath: o.path, toString: () => `${o.scheme}:${o.path}` }),
    joinPath: (b: { fsPath: string }, ...p: string[]) => file(path.join(b.fsPath, ...p)),
  },
  env: { appRoot: "/nowhere", openExternal: async (u: { toString(): string }) => (calls.opened.push(u.toString()), true) },
  languages: { setTextDocumentLanguage: async () => undefined },
  window: {
    showWarningMessage: async (...a: unknown[]) => (calls.warn.push(a), warnAnswer),
    showInformationMessage: async (...a: unknown[]) => (calls.info.push(a), undefined),
    showSaveDialog: async () => saveTarget,
    showTextDocument: async () => undefined,
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    createWebviewPanel: () => {
      const p = new FakePanel();
      calls.panels.push(p);
      return p;
    },
  },
  workspace: {
    onDidCloseTextDocument: () => ({ dispose() {} }),
    openTextDocument: async (u: { toString(): string }) => (calls.docs.push(u.toString()), { languageId: "json" }),
    workspaceFolders: undefined,
  },
  commands: { executeCommand: async () => undefined },
} as unknown as Record<string, Fn>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const load = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  return request === "vscode" ? fake : load.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const { MediaService } = require("../src/mediahost") as typeof import("../src/mediahost");
const { TEXT_CAP } = require("../src/media") as typeof import("../src/media");
const { PanelMedia } = require("../src/panelmedia") as typeof import("../src/panelmedia");
const { ViewerPanel } = require("../src/viewer") as typeof import("../src/viewer");
const { Quick } = require("../src/quick") as typeof import("../src/quick");
const { ChatPanel } = require("../src/panel") as typeof import("../src/panel");
/* eslint-enable @typescript-eslint/no-require-imports */
M._load = load;

const tick = () => new Promise((r) => setImmediate(r));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function service(over: Partial<{ size: number; path: string; mime: string; factSize: number | null }> = {}) {
  const log: string[] = [];
  const saves: unknown[][] = [];
  const thumbs: unknown[][] = [];
  const client = {
    mediaOpen: async (a: number) => (log.push("open " + a), { path: over.path ?? "/m/" + a, mime: over.mime ?? "application/pdf", size: over.size ?? 1 }),
    mediaClose: async (a: number) => void log.push("close " + a),
    mediaFacts: async () => (log.push("facts"), { name: "x.pdf", size: over.factSize ?? null }),
    mediaSave: async (...a: unknown[]) => (saves.push(a), {}),
    mediaThumb: async (...a: unknown[]) => (thumbs.push(a), { mime: "image/png", data: "QUJD", width: 1, height: 1 }),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = new MediaService(() => client as any, () => undefined);
  return { s, log, saves, thumbs };
}

test("a text file over the 5 MiB cap is not read; one at the cap is (TEXT_CAP)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kv-cap-"));
  const f = path.join(dir, "a.txt");
  fs.writeFileSync(f, "hello\n");
  calls.info = [];
  calls.docs = [];
  const big = service({ size: TEXT_CAP + 1, path: f });
  assert.equal(await big.s.openText(1, "a.txt"), true);
  assert.equal(calls.docs.length, 0, "nothing opened");
  assert.match(String(calls.info[0]?.[0]), /larger than 5 MB/);
  assert.deepEqual(big.log, ["facts", "open 1", "close 1"], "the copy is closed");
  const ok = service({ size: TEXT_CAP, path: f });
  assert.equal(await ok.s.openText(2, "a.txt"), true);
  assert.equal(calls.docs.length, 1, "at the cap it is shown");
  // a size far above the cap is also refused (a loose cap would read it)
  const huge = service({ size: TEXT_CAP * 100, path: f });
  calls.docs = [];
  await huge.s.openText(3, "a.txt");
  assert.equal(calls.docs.length, 0);
});

test("a text file over the cap by media.facts size is refused before media.open (no copy)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kv-cap2-"));
  const f = path.join(dir, "a.txt");
  fs.writeFileSync(f, "hello\n");
  calls.info = [];
  calls.docs = [];
  const big = service({ factSize: TEXT_CAP + 1, path: f });
  assert.equal(await big.s.openText(1, "a.txt"), true);
  assert.deepEqual(big.log, ["facts"], "no media.open, so no copy was made");
  assert.equal(calls.docs.length, 0);
  assert.match(String(calls.info[0]?.[0]), /larger than 5 MB/);
  // unknown size: the copy path still guards by the opened size
  const unk = service({ factSize: null, size: TEXT_CAP + 1, path: f });
  assert.equal(await unk.s.openText(2, "a.txt"), true);
  assert.deepEqual(unk.log, ["facts", "open 2", "close 2"]);
  // at the cap: opened
  const ok = service({ factSize: TEXT_CAP, path: f });
  calls.docs = [];
  assert.equal(await ok.s.openText(3, "a.txt"), true);
  assert.equal(calls.docs.length, 1);
});

test("the full-size viewer variant is not kept in the thumbnail LRU (L15)", async () => {
  const { s, thumbs } = service();
  await s.thumb({ attachment: 1, rev: "r", variant: "full", edge: 2048 });
  await s.thumb({ attachment: 1, rev: "r", variant: "full", edge: 2048 });
  assert.equal(thumbs.length, 2, "asked again: not cached");
  await s.thumb({ attachment: 2, rev: "r", variant: "thumb", edge: 240 });
  await s.thumb({ attachment: 2, rev: "r", variant: "thumb", edge: 240 });
  assert.equal(thumbs.length, 3, "a small thumbnail is cached");
});

test("Save As refuses a non-file target and saves nothing (M6)", async () => {
  calls.warn = [];
  const { s, saves } = service();
  saveTarget = { scheme: "vscode-remote", fsPath: "/home/u/x.pdf" };
  assert.equal(await s.saveAs(4), undefined);
  assert.equal(saves.length, 0);
  assert.equal(calls.warn.length, 1);
  saveTarget = { scheme: "file", fsPath: "/tmp/kv-saved/x.pdf" };
  assert.equal(await s.saveAs(4), "/tmp/kv-saved/x.pdf");
  assert.equal(saves.length, 1);
  saveTarget = undefined;
});

test("a hand-off with the chat's tab open is held by the tab; without a tab it is let go after the delay", async () => {
  warnAnswer = "Open";
  const { s, log } = service();
  const tab = new Set<object>();
  s.ownerOf = (chat) => (chat === 7 ? tab : undefined);
  s.handoffMs = 40;
  await s.handOff(7, 1, "a.pdf", false);
  assert.equal(tab.size, 1, "the tab holds it");
  await sleep(120);
  assert.equal(s.copies.held(1), true, "still held long after the delay: the tab owns it");
  await s.dropSystem(tab);
  assert.deepEqual(log, ["open 1", "close 1"], "released when the tab closes");
  // no tab: the timer lets go
  await s.handOff(9, 2, "b.pdf", false);
  assert.equal(s.copies.held(2), true);
  await sleep(120);
  assert.equal(s.copies.held(2), false, "released after the delay");
  assert.ok(log.includes("close 2"));
  // a declined hand-off holds nothing and leaves no timer
  warnAnswer = undefined;
  await s.handOff(undefined, 3, "c.pdf", false);
  assert.equal(s.copies.held(3), false);
  warnAnswer = "Open";
  // dispose lets go of what a timer still holds
  s.handoffMs = 60_000;
  await s.handOff(undefined, 4, "d.pdf", false);
  s.dispose();
  await tick();
  assert.equal(s.copies.held(4), false);
});

test("a new engine forgets timed hand-offs (the delay does nothing later)", async () => {
  warnAnswer = "Open";
  const { s, log } = service();
  s.handoffMs = 30;
  await s.handOff(undefined, 5, "e.pdf", false);
  s.reset();
  await sleep(90);
  assert.deepEqual(log, ["open 5"], "no close of the old engine's copy");
});

test("the panel's thumbnail queue is void after its page is gone (M7)", async () => {
  const posts: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const svc = {
    thumb: async () => (await gate, { url: "data:image/png;base64,QUJD", width: 1, height: 1, mime: "image/png" }),
    dropAll: async () => undefined,
    dropSystem: async () => undefined,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pm = new PanelMedia(1, { service: svc as any, client: () => undefined, post: (m) => void posts.push(m), webviewUri: (f) => f, openViewer() {}, fact: () => undefined, log() {} });
  for (let i = 0; i < 6; i++) await pm.onMessage({ type: "thumb", att: i, rev: "r", variant: "thumb", edge: 240 });
  assert.equal(pm.queueState.running, 4);
  assert.equal(pm.queueState.queued, 2);
  pm.pageGone();
  assert.equal(pm.queueState.queued, 0, "queued jobs of the gone page are dropped");
  release();
  await tick();
  await tick();
  assert.equal(posts.length, 0, "answers of the old page's jobs are not posted");
});

function viewerHarness() {
  const { Copies } = require("../src/media") as typeof import("../src/media"); // eslint-disable-line @typescript-eslint/no-require-imports
  const closed: number[] = [];
  const gates: { att: number; resolve: () => void }[] = [];
  const copies = new Copies<object, { path: string; mime: string; size: number }>(
    (att) => new Promise((resolve) => gates.push({ att, resolve: () => resolve({ path: "/m/" + att, mime: "image/png", size: 1 }) })),
    async (att) => void closed.push(att),
  );
  const entries = [
    { message: 2, sortKey: 2, idx: 0, attachment: 11, kind: "image", mime: "image/png", state: "local", rev: "r" },
    { message: 1, sortKey: 1, idx: 0, attachment: 10, kind: "image", mime: "image/png", state: "local", rev: "r" },
  ];
  const service = {
    hold: (att: number, holder: object) => copies.hold(att, holder),
    drop: (att: number, holder: object) => copies.drop(att, holder),
    dropAll: (holder: object) => copies.dropAll(holder),
    dropSystem: async () => undefined,
    thumb: async () => undefined,
    saveAs: async () => undefined,
    saveToWorkspace: async () => undefined,
  };
  const client = { chatMedia: async () => ({ items: entries, more: false }), mediaFacts: async () => ({ name: "n" }) };
  const v = new ViewerPanel(
    1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    { service: service as any, client: () => client as any, extensionUri: file("/ext") as any, chatTitle: () => "T", log() {} },
    () => undefined,
  );
  const panel = calls.panels[calls.panels.length - 1];
  const send = (m: unknown) => panel.handlers.forEach((h) => h(m));
  return { v, panel, send, copies, closed, gates };
}

test("the viewer does not keep a copy whose show was superseded while its hold was in flight (M3)", async () => {
  const h = viewerHarness();
  void h.v.open(10);
  h.send({ type: "ready" });
  for (let i = 0; i < 8 && h.gates.length < 1; i++) await tick();
  assert.equal(h.gates[0]?.att, 10, "the first show waits for its copy");
  h.send({ type: "nav", dir: "next" }); // newer: attachment 11 (its show waits for the first copy's open to settle)
  for (let i = 0; i < 4; i++) await tick();
  h.gates[0].resolve(); // the superseded show's copy arrives late
  for (let i = 0; i < 8 && h.gates.length < 2; i++) await tick();
  assert.equal(h.gates[1]?.att, 11);
  h.gates[1].resolve();
  for (let i = 0; i < 8; i++) await tick();
  assert.equal(h.copies.held(10), false, "the superseded show's copy is not held by the viewer");
  assert.ok(h.closed.includes(10), "and it is closed on the engine");
  assert.equal(h.copies.held(11), true, "the shown one is kept");
  assert.equal(h.panel.posts.filter((p) => p.type === "show" && p.src).length, 1, "only the newer picture was drawn");
});

test("Quick Reply's and Send to Chat's engine-bound state is void after a new engine (L6)", () => {
  const open = new Set([5]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q = new Quick({ client: () => undefined, openChat() {}, activeChat: () => undefined, hasTab: (id) => open.has(id), icon: () => file("/i") as any });
  q.noteActive(5);
  assert.equal(q.recentChat, 5);
  open.delete(5);
  assert.equal(q.recentChat, undefined, "only while its tab is open");
  open.add(5);
  q.reset();
  assert.equal(q.recentChat, undefined, "reset forgets it");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  q.noteArrival({ chat: 3 } as any);
  q.reset();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  assert.equal((q as any).lastNotify, undefined);
});

test("the old tab of a new engine says no chat.close to the engine that is current now (T2 / N5)", async () => {
  const closes: number[] = [];
  const client = {
    chat: () => ({ title: "T" }),
    hello: { mediaDir: "/m" },
    open: async () => ({ rows: [], header: null, paging: { hasOlder: false, hasNewer: false, loading: false } }),
    close: (c: number) => void closes.push(c),
  };
  const host = {
    client: () => client,
    extensionUri: file("/ext"),
    tree: { icon: () => file("/i") },
    media: { dropAll: async () => undefined, dropSystem: async () => undefined },
    openViewer() {},
    log() {},
    epoch: 0,
    highlighter: {},
    viewStateChanged() {},
    contextsChanged() {},
  };
  let gone = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reopened = new ChatPanel(41, host as any, () => gone++);
  reopened.dispose(true); // what resetForNewEngine does with a tab whose media folder changed
  assert.deepEqual(closes, [], "no chat.close with the old id reaches the new engine");
  assert.equal(gone, 1, "the tab still leaves the map");
  // an ordinary close tells the engine
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const normal = new ChatPanel(42, host as any, () => undefined);
  normal.dispose();
  assert.deepEqual(closes, [42]);
});
