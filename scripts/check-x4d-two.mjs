#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X4d two-window proof (T2): two VS Code windows = two extension hosts on ONE engine.
//   KOURIER_MEDIA=1 KOURIER_CDP_PORT=9442 KOURIER_GRACE=60 KOURIER_TEST_REATTACH_DELAY_MS=25000 KOURIER_TEST_PAGE_HOLD_MS=45000 scripts/run-hidden.sh
// (the reattach is held so the restart line stays up while two slow shots of the hidden desktop are taken; a QR page stays up too)
//   node scripts/check-x4d-two.mjs <dir for the screenshots>
// Window A presses Accept on WhatsApp's risk page: exactly one engine process (by PID and by socket) before, during
// (sampled every 150 ms) and after the restart; A continues the link (the QR page); B only reattaches, reloads its
// chat list, shows no Link tab, and its open chat tab is opened again on the new engine (its old panel's chat.close
// must not reach the new engine: unit test; here the tab works afterwards). Fakes only.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const run = path.join(here, "..", ".run");
const out = process.argv[2];
if (!out) throw new Error("usage: check-x4d-two.mjs <out dir>");
fs.mkdirSync(out, { recursive: true });
process.env.KOURIER_CDP_PORT ||= "9442";
const A = "ws-a";
const B = "ws-b";
const SOCK = path.join(run, "sock", "engine.sock");

const cdp = (win, ...a) => execFileSync("node", [path.join(here, "cdp.mjs"), "--title", win, ...a], { encoding: "utf8", timeout: 90000 }).trim();
const json = (win, ...a) => {
  const t = cdp(win, ...a);
  return t && t !== "undefined" ? JSON.parse(t) : null;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const results = [];
const ok = (name, detail = "") => (results.push([name, "ok"]), step(`PASS ${name}${detail ? ": " + detail : ""}`));
const fail = (name, why) => (results.push([name, "FAIL"]), step(`FAIL ${name}: ${why}`));
const check = (name, cond, detail = "") => (cond ? ok(name, detail) : fail(name, detail));
async function until(what, fn, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = fn();
      if (v) return v;
    } catch {
      // not there yet
    }
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(400);
  }
}
const shot = (win, name) => step(`shot ${cdp(win, "shot", path.join(out, name))}`);
/**
 * A picture in a page kind of window A's Link tab (and, optionally, a condition on the whole scene): taken only while
 * the kind is `want`, and the kind (and the condition) is read again after the shot; a shot that came after the page
 * moved on is deleted and tried again, never kept under the wrong name.
 */
async function shotWhile(win, want, name, who = win, cond = () => true, ms = 90000) {
  const end = Date.now() + ms;
  const file = path.join(out, name);
  for (;;) {
    if (kindOf(win) === want && cond()) {
      shot(who, name);
      let after = kindOf(win);
      for (let i = 0; i < 4 && !after; i++) (await sleep(250), (after = kindOf(win)));
      if (after === want && cond()) return step(`shot ${name} (${win} page kind ${want}, unchanged after the shot)`);
      fs.rmSync(file, { force: true });
      step(`picture ${name} discarded: ${win} was ${want} before the shot and ${after} after`);
    }
    if (Date.now() > end) throw new Error(`timeout: ${win} page kind ${want} for ${name}`);
    await sleep(60);
  }
}
const ev = (win, js) => json(win, "eval", js);
const rowsOf = (win) => ev(win, `[...document.querySelectorAll('#workbench\\\\.parts\\\\.sidebar .monaco-list-row')].map(r => r.getAttribute('aria-label'))`) ?? [];
const TABS = `[...document.querySelectorAll('.tabs-container .tab')].map(t => t.getAttribute('aria-label') || '')`;
const tabsOf = (win) => ev(win, TABS) ?? [];
const linkTabOpen = (win) => tabsOf(win).some((t) => t.startsWith("Link "));
const QI = ".quick-input-widget";
const quickVisible = (win) => ev(win, `(() => { const w = document.querySelector('${QI}'); return !!w && getComputedStyle(w).display !== 'none'; })()`);
const quickRows = (win) => ev(win, `[...document.querySelectorAll('${QI} .monaco-list-row')].map(r => r.getAttribute('aria-label'))`) ?? [];
const key = (win, k) => cdp(win, "key", k);
const wev = (win, title, expr) => json(win, "weval", expr)?.find((x) => x.title?.includes(title))?.value;
const kindOf = (win) => json(win, "weval", `(() => { const p = doc.getElementById('page'); return p ? p.dataset.kind : null; })()`)?.find((x) => x.title?.startsWith("Link:"))?.value;

/** Every engine process serving the run's socket (by command line), and the listeners on its path. */
function engines() {
  const list = [];
  for (const pid of fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      if (path.basename(cmd[0] ?? "") === "kourier-engine" && cmd.includes(SOCK)) {
        list.push({ pid: Number(pid), cmd, start: fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ")[19] });
      }
    } catch {
      // gone
    }
  }
  return list;
}
function listeners() {
  try {
    // columns: Num RefCount Protocol Flags Type St Inode Path; a listening stream socket has flags 00010000, state 01
    return fs
      .readFileSync("/proc/net/unix", "utf8")
      .split("\n")
      .filter((l) => l.endsWith(" " + SOCK) && l.split(/\s+/)[3] === "00010000" && l.split(/\s+/)[5] === "01").length;
  } catch {
    return -1;
  }
}

/** Clicks the middle of a workbench element found by `expr`. */
function clickAt(win, what, expr) {
  const at = ev(win, `(() => { const e = (${expr}); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  if (!at) throw new Error(`${win}: no ${what}`);
  cdp(win, "click", String(at[0]), String(at[1]));
}
async function showKourier(win) {
  await until(`${win}: the Kourier entry`, () => ev(win, `!!document.querySelector('.activitybar a[aria-label^="Kourier"]')`));
  clickAt(win, "Kourier entry", `document.querySelector('.activitybar a[aria-label^="Kourier"]')`);
  await sleep(800);
}

async function chordGo(win, who) {
  key(win, "ctrl+alt+k");
  await sleep(250);
  key(win, "g");
  await until("go to chat", () => quickVisible(win) && quickRows(win).length > 0, 20000);
  cdp(win, "type", who.toLowerCase());
  await sleep(600);
  key(win, "Enter");
  await until(`tab ${who} in ${win}`, () => wev(win, who, `doc.querySelectorAll('#log > *').length > 0`), 40000);
  await sleep(800);
}

// ---- both windows on one engine ----
await until("window A", () => cdp(A, "windows").includes(A), 120000);
await until("A's chat list", () => rowsOf(A).some((r) => r), 90000);
fs.writeFileSync(path.join(run, "open-b"), "");
await until("window B", () => cdp(B, "windows").includes(B), 90000);
await until("B's chat list", () => rowsOf(B).some((r) => r), 90000);
// the Kourier view in front in both windows: its rows are the chat list each extension host draws
await showKourier(A);
await showKourier(B);
const chatRows = (win) => rowsOf(win).filter((r) => /Rue Thistle|Nadia|Rune|Wilma|Ari|Quade|Alder/.test(r ?? ""));
await until("both Kourier lists", () => chatRows(A).length > 0 && chatRows(B).length > 0, 60000);
await sleep(1500);
const before = engines();
step(`engines before: ${JSON.stringify(before.map((e) => ({ pid: e.pid, start: e.start })))}; listeners ${listeners()}`);
check("two windows, ONE engine process (by PID) before the restart", before.length === 1, JSON.stringify(before.map((e) => e.pid)));
check("ONE listener on the socket before the restart", listeners() === 1, String(listeners()));
check("both windows show the chat list of that engine", chatRows(A).length > 0 && chatRows(B).length > 0, `${chatRows(A).length} / ${chatRows(B).length} chats`);
const rowsBeforeB = rowsOf(B);

// a chat tab open in each window across the restart
await chordGo(A, "Rue Thistle");
await chordGo(B, "Rue Thistle");
const tabTitle = (win) => (tabsOf(win).find((t) => /Rue Thistle/.test(t)) ?? "").slice(0, 40);
check("each window has a chat tab open before the restart", !!tabTitle(A) && !!tabTitle(B), `${tabTitle(A)} / ${tabTitle(B)}`);
shot(A, "t2-01-window-a-before.png");
shot(B, "t2-02-window-b-before.png");

// ---- sampler: engine processes and listeners during the whole restart ----
const samples = { maxEngines: 0, maxListeners: 0, n: 0, pids: new Set(), linkTabInB: false };
const sampler = setInterval(() => {
  const e = engines();
  samples.n++;
  samples.maxEngines = Math.max(samples.maxEngines, e.length);
  samples.maxListeners = Math.max(samples.maxListeners, Math.max(0, listeners()));
  for (const x of e) samples.pids.add(`${x.pid}@${x.start}`);
}, 150);

// ---- A: Add Account -> WhatsApp -> risk page -> tick -> Accept ----
key(A, "ctrl+shift+p");
await until("palette", () => quickVisible(A), 20000);
cdp(A, "type", "Kourier: Add Account");
await sleep(700);
key(A, "Enter");
await until("the network pick", () => quickVisible(A) && quickRows(A).length > 0, 20000);
cdp(A, "type", "WhatsApp");
await sleep(600);
key(A, "Enter");
await until("A's risk page", () => kindOf(A) === "risk", 30000);
cdp(A, "wclick", "Link:", "#risk-confirm");
await until("the box ticked", () => json(A, "weval", `(() => { const p = doc.getElementById('page'); return p && p.querySelector('#risk-confirm')?.checked && !p.querySelector('#risk-accept').disabled; })()`)?.find((x) => x.title?.startsWith("Link:"))?.value, 15000);
shot(A, "t2-03-window-a-risk-ticked.png");
step("Accept in window A");
spawn("node", [path.join(here, "cdp.mjs"), "--title", A, "wclick", "Link:", "#risk-accept"], { stdio: "ignore" });

// A waits at the restart line while the reattach is held; B is watched for a Link tab meanwhile
await until("A's restart line", () => kindOf(A) === "restarting", 60000);
await shotWhile(A, "restarting", "t2-04-window-a-restart-line.png");
samples.linkTabInB ||= linkTabOpen(B);
// B during the same restart (A still on its restart line before and after B's shot)
await shotWhile(A, "restarting", "t2-06-window-b-during-restart.png", B);
samples.linkTabInB ||= linkTabOpen(B);
await until("A's QR page after the reattach", () => kindOf(A) === "qr", 90000);
// B between the restart and the end of the link (the fake finishes it ~10 s after the reattach): B has its list again but not the
// new account's chats yet, A's Link tab is still on its QR page, before and after the shot; taken first, A's QR page is held on screen
const newChats = (win) => chatRows(win).some((r) => /Nadia Ferro|Wilma Quade/.test(r ?? ""));
// (a shot call takes seconds on the hidden desktop but captures one instant near its start: the scene is judged before the shot,
// the picture is looked at, and A's Link tab must still be open after it; the fake's link may end while the call returns)
{
  await until("B's list again before the account's chats", () => chatRows(B).length > 0 && !newChats(B) && kindOf(A) === "qr", 30000);
  const rowsNow = chatRows(B);
  check("before B's shot: B has its list again, without the new account's chats, A's Link tab is on the QR page", rowsNow.length > 0 && !newChats(B) && kindOf(A) === "qr" && linkTabOpen(A), `${rowsNow.length} chats, A ${kindOf(A)}`);
  shot(B, "t2-07-window-b-after-restart.png");
  check("after B's shot: A's Link tab is still open (the link had not ended)", linkTabOpen(A));
}
await shotWhile(A, "qr", "t2-05-window-a-after-reattach.png");
samples.linkTabInB ||= linkTabOpen(B);
const mid = engines();
step(`engines after the reattach: ${JSON.stringify(mid.map((e) => ({ pid: e.pid, start: e.start, flag: e.cmd.includes("--fixture-whatsapp-on") })))}; listeners ${listeners()}`);
check("A continued the link: its tab is on the QR page", true);
check("exactly one engine process after the restart, the SAME one (PID and start time)", mid.length === 1 && mid[0].pid === before[0].pid && mid[0].start === before[0].start, JSON.stringify(mid.map((e) => e.pid)));
check("the new engine carries the restart flag", mid.length === 1 && mid[0].cmd.includes("--fixture-whatsapp-on"));
check("exactly one listener on the socket path after the restart", listeners() === 1, String(listeners()));

// B: chat list reloaded, chat tab opened again, no Link tab
await until("B's chat list", () => chatRows(B).length > 0, 60000);
const rowsAfterB = chatRows(B);
check("B reloaded its chat list from the new engine", rowsAfterB.length > 0, `${rowsAfterB.length} chats: ${JSON.stringify(rowsAfterB.map((r) => r.slice(0, 20)))}`);
await until("B's chat tab shows its chat again", () => wev(B, "Rue Thistle", `doc.querySelectorAll('#log > *').length > 0`) || wev(B, "", `doc.querySelectorAll('#log > *').length > 0`), 60000);
const bTabs = tabsOf(B).filter((t) => /Rue Thistle|Nadia|Rune|Wilma|Ari|Chat/.test(t));
const dup = bTabs.length > 1 && new Set(bTabs).size < bTabs.length;
check("B still has its chat tab, once (the reopened one replaced the old)", bTabs.length >= 1 && !dup, JSON.stringify(bTabs));
const closedNote = wev(B, "", `doc.getElementById('closedNote')?.textContent ?? doc.querySelector('.closed')?.textContent ?? ''`) ?? "";
check("B's chat tab shows no 'Not connected' note (it works on the new engine)", !/Not connected/i.test(closedNote), closedNote);
check("B shows no Link tab (only the accepting window continues the link)", !samples.linkTabInB && !linkTabOpen(B), `during: ${samples.linkTabInB}`);
check("A kept its own chat tab too", tabsOf(A).some((t) => /Rue Thistle|Nadia|Rune|Wilma|Ari/.test(t)));

// the link ends (the fake scans its third code): A's tab closes, the account shows in both windows
await until("A's Link tab gone", () => !linkTabOpen(A), 120000);
await sleep(2500);
clearInterval(sampler);
const last = engines();
const bAfterLink = chatRows(B);
step(`sampler: ${samples.n} samples, max engines ${samples.maxEngines}, max listeners ${samples.maxListeners}, distinct engine processes ${[...samples.pids].join(",")}`);
check("never more than one engine process at any sample (by PID), and only one ever seen", samples.maxEngines <= 1 && samples.pids.size === 1, `${samples.maxEngines}, ${[...samples.pids].join(",")}`);
check("never more than one listener on the socket at any sample", samples.maxListeners <= 1, String(samples.maxListeners));
check("one engine process and one listener at the end", last.length === 1 && last[0].pid === before[0].pid && listeners() === 1, JSON.stringify(last.map((e) => e.pid)));
check("the linked account's chats reached window B too (its list grew)", bAfterLink.length > rowsAfterB.length || bAfterLink.some((r) => /Nadia Ferro|Wilma Quade/.test(r ?? "")), `${rowsAfterB.length} -> ${bAfterLink.length} chats`);
shot(A, "t2-08-window-a-linked.png");
shot(B, "t2-09-window-b-linked.png");
void rowsBeforeB;
// no two pictures of this run are byte-identical
import { createHash } from "node:crypto";
const sums = new Map();
for (const f of fs.readdirSync(out).filter((f) => /^t2-.*\.png$/.test(f))) {
  const h = createHash("sha256").update(fs.readFileSync(path.join(out, f))).digest("hex");
  sums.set(h, [...(sums.get(h) ?? []), f]);
}
const dups = [...sums.values()].filter((v) => v.length > 1);
check("no two t2 pictures are byte-identical (sha256)", dups.length === 0, JSON.stringify(dups));
step([...sums.entries()].map(([h, v]) => `${h.slice(0, 12)} ${v.join(",")}`).join("\n"));

const failed = results.filter((x) => x[1] !== "ok").length;
step(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
