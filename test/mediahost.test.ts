// SPDX-License-Identifier: AGPL-3.0-only
// MediaService (the host side of media) against a thin fake of the `vscode` module: the holder
// bookkeeping of system hand-offs, the ask on "Open" of the Saved toast, remote workspaces.
import assert from "node:assert/strict";
import Module from "node:module";
import { test } from "node:test";

type Fn = (...a: unknown[]) => unknown;
const calls: { warn: unknown[][]; info: unknown[][]; opened: string[] } = { warn: [], info: [], opened: [] };
let warnAnswer: string | undefined = "Open";
let infoAnswer: string | undefined;
let folders: { uri: { scheme: string; fsPath: string }; name: string }[] | undefined;

const fake = {
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
  Uri: { file: (p: string) => ({ scheme: "file", fsPath: p, toString: () => "file://" + p }) },
  env: { appRoot: "/nowhere", openExternal: async (u: { toString(): string }) => (calls.opened.push(u.toString()), true) },
  window: {
    showWarningMessage: async (...a: unknown[]) => (calls.warn.push(a), warnAnswer),
    showInformationMessage: async (...a: unknown[]) => (calls.info.push(a), infoAnswer),
    showSaveDialog: async () => undefined,
  },
  workspace: {
    onDidCloseTextDocument: () => ({ dispose() {} }),
    get workspaceFolders() {
      return folders;
    },
  },
  commands: { executeCommand: async () => undefined },
} as unknown as Record<string, Fn>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const load = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  return request === "vscode" ? fake : load.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MediaService } = require("../src/mediahost") as typeof import("../src/mediahost");
M._load = load;

function service(mime = "application/pdf") {
  const log: string[] = [];
  const client = {
    mediaOpen: async (a: number) => (log.push("open " + a), { path: "/m/" + a, mime, size: 1 }),
    mediaClose: async (a: number) => void log.push("close " + a),
    mediaFacts: async () => ({ name: "x.pdf" }),
    mediaSave: async () => ({}),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s = new MediaService(() => client as any, () => undefined);
  return { s, log };
}

test("a declined hand-off keeps the copy a player holds (M4)", async () => {
  calls.warn = [];
  warnAnswer = undefined; // decline
  const { s, log } = service();
  const owner = new Set<object>();
  const player = {};
  await s.hold(7, player);
  assert.equal(await s.openSystem(7, owner, "a.pdf", false), false);
  assert.deepEqual(log, ["open 7"], "the player's copy is still open");
  assert.equal(s.copies.held(7), true);
  // an accepted hand-off, then a second one declined: the first app's copy stays
  warnAnswer = "Open";
  await s.openSystem(7, owner, "a.pdf", false);
  warnAnswer = undefined;
  await s.openSystem(7, owner, "a.pdf", false);
  await s.drop(7, player);
  assert.equal(s.copies.held(7), true, "the accepted hand-off still holds it");
  await s.dropSystem(owner);
  assert.deepEqual(log, ["open 7", "close 7"]);
});

test("a stated and sniffed media type opens without the ask; anything else asks (M5 road)", async () => {
  calls.warn = [];
  calls.opened = [];
  warnAnswer = "Open";
  const { s } = service("video/mp4");
  const owner = new Set<object>();
  await s.openSystem(1, owner, "v.mp4", true);
  assert.equal(calls.warn.length, 0);
  await s.openSystem(1, owner, "v.mp4", false);
  assert.equal(calls.warn.length, 1);
  assert.deepEqual(calls.opened, ["file:///m/1", "file:///m/1"], "always the tmpfs copy");
});

test("Save to Workspace refuses a remote or virtual workspace folder (M6)", async () => {
  calls.warn = [];
  folders = [{ uri: { scheme: "vscode-remote", fsPath: "/home/u/proj" }, name: "proj" }];
  const { s } = service();
  let saved = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (s as any).need = () => ({ mediaSave: async () => void saved++, mediaFacts: async () => ({ name: "a" }) });
  assert.equal(await s.saveToWorkspace(3), undefined);
  assert.equal(saved, 0);
  assert.equal(calls.warn.length, 1);
});

test("the Open of a Saved toast goes through the ask, with the tmpfs copy (M5)", async () => {
  calls.warn = [];
  calls.opened = [];
  folders = [{ uri: { scheme: "file", fsPath: "/tmp/kourier-test-ws" }, name: "ws" }];
  infoAnswer = "Open";
  warnAnswer = "Open";
  const { s } = service();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = (s as any).need();
  assert.ok(client);
  const file = await s.saveToWorkspace(5);
  assert.equal(file, "/tmp/kourier-test-ws/x.pdf");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.warn.length, 1, "asked before opening");
  assert.deepEqual(calls.opened, ["file:///m/5"], "the engine's copy, not the saved file");
  infoAnswer = undefined;
});

test("an avatar picture goes through the same MIME allow-list (L4)", () => {
  M._load = function (request: string, ...rest: unknown[]) {
    return request === "vscode" ? fake : load.call(this, request, ...rest);
  };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { photoSvg } = require("../src/avatars") as typeof import("../src/avatars");
  M._load = load;
  assert.equal(photoSvg("image/svg+xml", "QUJD"), undefined);
  assert.equal(photoSvg('image/png" onload="x', "QUJD"), undefined);
  assert.match(photoSvg("image/png", "QUJD") ?? "", /href="data:image\/png;base64,QUJD"/);
});

