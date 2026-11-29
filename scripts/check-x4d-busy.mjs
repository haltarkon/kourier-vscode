#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X4d busy-restart question on a hidden run: KOURIER_BUSY=1 KOURIER_CDP_PORT=9443 KOURIER_TEST_PAGE_HOLD_MS=30000 scripts/run-hidden.sh
//   node scripts/check-x4d-busy.mjs <dir for the screenshots>
// The engine runs with --fixture-busy (a history transfer is in progress): Accept on the WhatsApp warning does NOT restart; the
// Link tab asks (plain text, two buttons). Cancel leaves the warning (no restart, engine untouched); a second try with Restart
// Anyway sends the forced accept: the engine restarts (same PID), the tab goes on to the QR page. Fakes only.
// (the lines below are the header of check-x4d.mjs, unused here)
// Add Account lists WhatsApp (off); it opens the Link tab on the risk page (Accept off until the box is
// ticked); Accept restarts the engine (same PID, same socket path, new `--fixture-whatsapp-on` argument);
// this window reattaches, the tab goes on with the QR page; the link ends in the fake's account whose
// chat shows pictures, an album, a voice note and a file card with their avatars. Fakes only.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const run = path.join(here, "..", ".run");
const out = process.argv[2];
// --pair: the second run: after the QR page the pair-code flow is driven at once (the fake scans its third code about
// 15 s after the first, so no QR picture or other slow step comes first); its pictures are named pair-*.
const pairMode = process.argv.includes("--pair");
const PFX = pairMode ? "pair-" : "";
if (!out) throw new Error("usage: check-x4d-busy.mjs <out dir>");
fs.mkdirSync(out, { recursive: true });
process.env.KOURIER_CDP_PORT ||= "9443";
const A = "ws-a";
const SOCK = path.join(run, "sock", "engine.sock");

const cdp = (...a) => execFileSync("node", [path.join(here, "cdp.mjs"), "--title", A, ...a], { encoding: "utf8", timeout: 60000 }).trim();
const json = (...a) => {
  const t = cdp(...a);
  return t && t !== "undefined" ? JSON.parse(t) : null;
};
const ev = (js) => json("eval", js);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const results = [];
const ok = (name, detail = "") => (results.push([name, "ok"]), step(`PASS ${name}${detail ? ": " + detail : ""}`));
const fail = (name, why) => (results.push([name, "FAIL"]), step(`FAIL ${name}: ${why}`));
const check = (name, cond, detail = "") => (cond ? ok(name, detail) : fail(name, detail));
async function until(what, fn, ms = 30000) {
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
const shot = (name) => step(`shot ${cdp("shot", path.join(out, PFX + name))}`);
const wev = (title, expr) => json("weval", expr).find((x) => x.title?.includes(title))?.value;
const key = (k) => cdp("key", k);
const QI = ".quick-input-widget";
const quickVisible = () => ev(`(() => { const w = document.querySelector('${QI}'); return !!w && getComputedStyle(w).display !== 'none'; })()`);
const quickRows = () => ev(`[...document.querySelectorAll('${QI} .monaco-list-row')].map(r => r.getAttribute('aria-label'))`) ?? [];
const quickDetail = () =>
  ev(`[...document.querySelectorAll('${QI} .monaco-list-row')].map(r => r.textContent.replace(/\\s+/g, ' ').trim())`) ?? [];
const TABS = `[...document.querySelectorAll('.tabs-container .tab')].map(t => t.getAttribute('aria-label') || '')`;
const linkTabOpen = () => (ev(TABS) ?? []).some((t) => t.startsWith("Link "));
const PAGE = (expr) => `(() => { const p = doc.getElementById('page'); return p ? (${expr}) : null; })()`;
const L = (expr) => json("weval", PAGE(expr))?.find((x) => x.title?.startsWith("Link:"))?.value;
const kind = () => L(`p.dataset.kind`);
const rows = () => ev(`[...document.querySelectorAll('#workbench\\\\.parts\\\\.sidebar .monaco-list-row')].map(r => r.getAttribute('aria-label'))`) ?? [];

/** The engine process serving the run's socket: pid, command line and start time (from /proc). */
function engine() {
  for (const pid of fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      if (path.basename(cmd[0] ?? "") === "kourier-engine" && cmd.includes(SOCK)) {
        return { pid: Number(pid), cmd, start: fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ")[19] };
      }
    } catch {
      // gone
    }
  }
  return null;
}
const palette = async (text) => {
  key("ctrl+shift+p");
  await until("palette", () => quickVisible());
  cdp("type", text);
  await sleep(700);
  key("Enter");
  await sleep(800);
};


const noteKind = () => kind();
await until("window A", () => cdp("windows").includes(A), 120000);
await until("the engine", () => engine(), 90000);
await until("chat list", () => rows().some((r) => r), 90000);
await sleep(5000); // the fake backend reports the transfer shortly after start
const before = engine();
check("the engine runs with --fixture-busy", !!before && before.cmd.includes("--fixture-busy"), JSON.stringify(before?.cmd.slice(1)));

async function toQuestion() {
  await palette("Kourier: Add Account");
  await until("the network pick", () => quickVisible() && quickRows().length > 0);
  cdp("type", "WhatsApp");
  await sleep(600);
  key("Enter");
  await until("the risk page", () => kind() === "risk", 30000);
  cdp("wclick", "Link:", "#risk-confirm");
  await until("the box ticked", () => L(`p.querySelector('#risk-confirm').checked && !p.querySelector('#risk-accept').disabled`));
  spawn("node", [path.join(here, "cdp.mjs"), "--title", A, "wclick", "Link:", "#risk-accept"], { stdio: "ignore" });
  await until("the question", () => kind() === "restart-ask", 30000);
}

// ---- first try: the question, then Cancel ----
await toQuestion();
const q = L(`({ title: p.querySelector('.title').textContent, question: p.querySelector('#restart-question')?.textContent ?? null,
  buttons: [...p.querySelectorAll('.buttons button')].map(b => b.textContent), disabled: [...p.querySelectorAll('.buttons button')].map(b => b.disabled),
  noHtml: !p.querySelector('#restart-question *'), hasRisk: !!p.querySelector('#risk-accept') })`);
step(`question: ${JSON.stringify(q)}`);
check("the question and its two buttons (the engine's words)", !!q.question && q.question.length > 20 && q.buttons.join("|") === "Restart|Cancel" && q.title === "Restart Kourier?", JSON.stringify(q));
check("plain text only, no warning button left", q.noHtml && !q.hasRisk && q.disabled.every((d) => d === false));
shot("busy-01-question.png");
const mid = engine();
check("nothing restarted: same process, no restart flag", !!mid && mid.pid === before.pid && !mid.cmd.includes("--fixture-whatsapp-on"));
cdp("wclick", "Link:", "#restart-cancel");
await until("the Link tab gone", () => !linkTabOpen(), 15000);
await sleep(1500);
const afterCancel = engine();
check("Cancel leaves the warning page: tab closed, engine untouched", !!afterCancel && afterCancel.pid === before.pid && afterCancel.start === before.start && !afterCancel.cmd.includes("--fixture-whatsapp-on"));

// ---- second try: Restart Anyway ----
await toQuestion();
spawn("node", [path.join(here, "cdp.mjs"), "--title", A, "wclick", "Link:", "#restart-anyway"], { stdio: "ignore" });
await until("the restart line or the QR page", () => ["restarting", "qr"].includes(kind()), 60000);
const kinds = [];
await until("the QR page", () => { const k = kind(); if (k && kinds.at(-1) !== k) kinds.push(k); return k === "qr"; }, 90000);
ok("Restart Anyway: the tab went on to the QR page", kinds.join(">"));
const after = engine();
check("the forced accept restarted the engine: same PID, fixture flag", !!after && after.pid === before.pid && after.start === before.start && after.cmd.includes("--fixture-whatsapp-on"), `${before.pid} -> ${after?.pid}`);
shot("busy-02-qr-after-forced-restart.png");
// the picture is kept only if the page was still the QR page after the shot (the run holds a QR page: KOURIER_TEST_PAGE_HOLD_MS)
check("busy-02: the page was still the QR page after the shot", kind() === "qr", String(kind()));
cdp("wclick", "Link:", ".buttons button:last-child");
await sleep(1500);
const failed = results.filter((x) => x[1] !== "ok").length;
step(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
