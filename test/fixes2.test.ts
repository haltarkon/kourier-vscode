// SPDX-License-Identifier: AGPL-3.0-only
// Pure fixes of the second review round: the one test-hook gate, the panel's outbox (M7), the file
// card menu (L13), the restart settle (M9).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileMenuItems, Outbox, TEXT_CAP } from "../src/media";
import { forgetPanel, revealFront } from "../src/panelmap";
import { settleRestart } from "../src/linkflow";
import { GATE, HOOKS, testHook, testHooksOn } from "../src/testhooks";

test("no test hook is read without KOURIER_TEST_HOOKS=1 (L3)", () => {
  const env: NodeJS.ProcessEnv = {};
  for (const h of HOOKS) env[h] = "/x/1";
  for (const h of HOOKS) assert.equal(testHook(h, env), undefined, h + " without the gate");
  assert.equal(testHooksOn(env), false);
  for (const v of ["", "0", "true", "yes", "2"]) {
    env[GATE] = v;
    assert.equal(testHooksOn(env), false, `gate "${v}"`);
    for (const h of HOOKS) assert.equal(testHook(h, env), undefined, `${h} with gate "${v}"`);
  }
  env[GATE] = "1";
  assert.equal(testHooksOn(env), true);
  for (const h of HOOKS) assert.equal(testHook(h, env), "/x/1", h + " under the gate");
  env.KOURIER_OPEN_LOG = "";
  assert.equal(testHook("KOURIER_OPEN_LOG", env), undefined, "an empty variable is unset");
});

test("every KOURIER_* variable of the extension is read through testHook only (L3)", () => {
  const dir = path.join(__dirname, "..", "..", "src");
  const bad: string[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts") && x !== "testhooks.ts" && x !== "wire.ts")) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    src.split("\n").forEach((line, i) => {
      if (/process\.env\.KOURIER_|env\[["']KOURIER_/.test(line)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], "direct reads of a KOURIER_ variable");
  // every hook name the sources pass to testHook is in the list (so the gate test above covers it)
  const used = new Set<string>();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".ts") && x !== "testhooks.ts")) {
    for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/testHook\("(KOURIER_[A-Z_]+)"/g)) used.add(m[1]);
  }
  for (const u of used) assert.ok((HOOKS as readonly string[]).includes(u), u + " is not in HOOKS");
  assert.ok(used.size >= 7, "all seven hooks are used: " + [...used]);
});

test("a page that is not ready loses thumbnail and player answers, keeps the rest up to the cap (M7)", () => {
  const o = new Outbox(3);
  for (const type of ["thumb", "thumbFail", "play", "playFail"]) assert.equal(o.put({ type }, false), "dropped", type);
  assert.equal(o.size, 0);
  assert.equal(o.put({ type: "thumb" }, true), "send");
  for (let i = 1; i <= 5; i++) assert.equal(o.put({ type: "sent", i }, false), "queued");
  assert.equal(o.size, 3, "capped");
  assert.deepEqual(
    o.drain().map((m) => (m as { i: number }).i),
    [3, 4, 5],
    "oldest out",
  );
  assert.equal(o.size, 0);
});

test("the file card's pick offers Save only when the file may be saved (L13)", () => {
  assert.deepEqual(fileMenuItems(false, "menu").map((i) => i.id), ["sys", "text"]);
  assert.deepEqual(fileMenuItems(true, "menu").map((i) => i.id), ["as", "ws", "sys", "text"]);
  assert.deepEqual(fileMenuItems(true, "text").map((i) => i.id), ["as", "ws", "sys"]);
  assert.deepEqual(fileMenuItems(false, "text").map((i) => i.id), ["sys"]);
});

test("a connect ends: failure -> Try Again page, any success -> only a waiting tab resumes (M9)", () => {
  const log: string[] = [];
  const link = (waiting: boolean) => ({ waitingForRestart: waiting, resume: () => void log.push("resume"), restartFailed: (r: string) => void log.push("failed " + r) });
  settleRestart(link(true), "no engine");
  assert.deepEqual(log.splice(0), ["failed no engine"]);
  settleRestart(link(true));
  assert.deepEqual(log.splice(0), ["resume"]);
  settleRestart(link(false));
  assert.deepEqual(log, [], "a tab that is not waiting continues nothing");
  settleRestart(undefined);
  settleRestart(undefined, "x");
});

test("forget: a late dispose of an old tab does not remove the tab that took its place (extension.ts forget)", () => {
  const panels = new Map<number, object>();
  const oldTab = {};
  const newTab = {};
  panels.set(7, newTab);
  assert.equal(forgetPanel(panels, 7, oldTab), false, "the old tab is not the one in the map");
  assert.equal(panels.get(7), newTab, "the new tab stays");
  assert.equal(forgetPanel(panels, 7, newTab), true);
  assert.equal(panels.has(7), false);
  assert.equal(forgetPanel(panels, 7, newTab), false, "already gone");
});

test("after a new engine the waiting Link tab (or the chat tab that was in front) is revealed again (extension.ts reveal)", () => {
  const log: string[] = [];
  const link = { reveal: () => log.push("link") };
  const panels = new Map([
    [1, { reveal: () => log.push("chat1") }],
    [2, { reveal: () => log.push("chat2") }],
  ]);
  revealFront("link", link, panels);
  assert.deepEqual(log, ["link"]);
  revealFront(2, link, panels);
  assert.deepEqual(log, ["link", "chat2"]);
  revealFront(undefined, link, panels);
  revealFront("link", undefined, panels);
  revealFront(9, link, panels);
  assert.deepEqual(log, ["link", "chat2"], "nothing in front, no tab, or a chat that is gone: nothing revealed");
});

test("the text cap of the extension is 5 MiB exactly (TEXT_CAP)", () => {
  assert.equal(TEXT_CAP, 5 * 1024 * 1024);
});
