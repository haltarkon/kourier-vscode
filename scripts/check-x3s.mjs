#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X3s proof (Send to Chat) on a run of run-hidden.sh: a selection of main.rs into a chat's
// composer, Enter, the sent row; a 300-line file with the cut note; the terminal's last
// command output (WAITING when the hidden run has no shell integration).
//   node scripts/check-x3s.mjs <dir for the screenshots>
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const out = process.argv[2];
if (!out) throw new Error("usage: check-x3s.mjs <out dir>");
fs.mkdirSync(out, { recursive: true });
const A = "ws-a";
const CHAT = "Oda";

const cdp = (...a) => execFileSync("node", [path.join(here, "cdp.mjs"), "--title", A, ...a], { encoding: "utf8", timeout: 60000 }).trim();
const json = (...a) => {
  const t = cdp(...a);
  return t && t !== "undefined" ? JSON.parse(t) : null;
};
const ev = (js) => json("eval", js);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const results = [];
const ok = (n, d = "") => (results.push([n, "ok"]), step(`PASS ${n}${d ? ": " + d : ""}`));
const waiting = (n, w) => (results.push([n, "waiting"]), step(`WAITING ${n}: ${w}`));
const fail = (n, w) => (results.push([n, "FAIL"]), step(`FAIL ${n}: ${w}`));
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
const shot = (name) => step(`shot ${cdp("shot", path.join(out, name))}`);
const wev = (title, expr) => json("weval", expr).find((x) => x.title?.includes(title))?.value;
const key = (k) => cdp("key", k);
const QI = ".quick-input-widget";
const quickVisible = () => ev(`(() => { const w = document.querySelector('${QI}'); return !!w && getComputedStyle(w).display !== 'none'; })()`);
const quickTitle = () => ev(`document.querySelector('${QI} .quick-input-title')?.textContent ?? ''`);
const quickRows = () => ev(`[...document.querySelectorAll('${QI} .monaco-list-row')].map(r => r.getAttribute('aria-label'))`) ?? [];
const toasts = () => ev(`[...document.querySelectorAll('.notifications-toasts .notification-list-item-message')].map(n => n.textContent)`) ?? [];
// a late key event of the pick's Enter can add a line break once the composer has the focus: ignore trailing ones
const composer = () => wev(CHAT, `doc.getElementById('text').value`).replace(/\n+$/, "\n");
const lastOwn = () =>
  wev(CHAT, `(() => { const m = [...doc.querySelectorAll('#log .msg.own')].pop(); if (!m) return null; const b = m.querySelector('.code'); return { code: b?.querySelector('pre code')?.textContent ?? null, lang: b?.querySelector('.lang')?.textContent ?? null, mono: m.querySelector('.text code')?.textContent ?? null, text: m.querySelector('.text')?.textContent ?? '' } })()`);

async function palette(text) {
  key("ctrl+shift+p");
  await until("palette", () => quickVisible());
  cdp("type", text);
  await sleep(700);
  key("Enter");
}
/** The chat pick of Send to Chat: wait for it, type the chat's name, Enter. */
async function pickChat() {
  await until("the Send to Chat pick", () => quickVisible() && /Send to Chat/.test(quickTitle()), 20000);
  const rows = quickRows();
  cdp("type", CHAT.toLowerCase());
  await sleep(500);
  key("Enter");
  await until(`tab ${CHAT}`, () => wev(CHAT, `doc.querySelectorAll('#log > *').length > 0`));
  await sleep(600);
  return rows;
}
const clearComposer = () => json("weval", `(() => { const t = doc.getElementById('text'); t.value = ''; t.dispatchEvent(new Event('input')); return 1 })()`);

await until("window A", () => cdp("windows").includes(A), 120000);
await until("main.rs open", () => /main\.rs/.test(ev(`document.title`) ?? "") || ev(`!!document.querySelector('.monaco-editor')`), 60000);
await sleep(2000);

// ---------------------------------------------------------------- selection of main.rs
step("click into the editor, select lines 1-2 (Home, then two Shift+Down)");
const box = ev(`(() => { const r = document.querySelector('.monaco-editor .view-lines').getBoundingClientRect(); return { x: r.left + 200, y: r.top + 8 } })()`);
cdp("click", String(Math.round(box.x)), String(Math.round(box.y)));
key("Home");
key("shift+ArrowDown");
key("shift+ArrowDown");
await sleep(300);
key("ctrl+alt+k");
await sleep(250);
key("s");
const rows1 = await pickChat();
step(`pick rows: ${JSON.stringify(rows1.slice(0, 3))}`);
const draft = composer();
step(`composer: ${JSON.stringify(draft)}`);
shot("x3s-01-composer-selection.png");
const want = "`main.rs` lines 1-2\n```rust\nfn main() {\n    println!(\"hello\");\n```\n";
if (draft === want) ok("selection lands in the composer", "header, rust fence, the two lines");
else fail("selection lands in the composer", JSON.stringify(draft));
const before = lastOwn();
cdp("wclick", CHAT, "#text");
key("Enter");
const sent = await until("the sent row", () => {
  const m = lastOwn();
  return m && m.code && JSON.stringify(m) !== JSON.stringify(before) ? m : null;
}, 20000).catch(() => null);
step(`sent row: ${JSON.stringify(sent)}`);
shot("x3s-02-sent.png");
if (sent && sent.code === 'fn main() {\n    println!("hello");' && sent.mono === "main.rs") ok("Enter sends it", `code block ${JSON.stringify(sent.lang)} and the Mono span "${sent.mono}"`);
else fail("Enter sends it", JSON.stringify(sent));

// ---------------------------------------------------------------- 300 lines
const big = path.join(here, "..", ".run", "ws-a", "big.txt");
fs.writeFileSync(big, Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
key("ctrl+p");
await until("quick open", () => quickVisible());
cdp("type", "big.txt");
await sleep(900);
key("Enter");
await until("big.txt open", () => ev(`!!document.querySelector('.tab[aria-label*="big.txt"]')`), 20000);
await sleep(800);
key("ctrl+a");
key("ctrl+alt+k");
await sleep(250);
key("s");
const rows2 = await pickChat();
const d2 = composer();
shot("x3s-03-cut-note.png");
const lines = d2.split("\n");
if (rows2[0]?.includes(CHAT)) ok("the chat of the last active chat tab is first", rows2[0]);
else fail("the chat of the last active chat tab is first", JSON.stringify(rows2.slice(0, 3)));
if (d2.endsWith("```\n… 100 more lines not sent\n") && d2.includes("line 200\n```") && !d2.includes("line 201")) ok("300 lines are cut with a note", "line 200 last, \"… 100 more lines not sent\"");
else fail("300 lines are cut with a note", JSON.stringify(lines.slice(0, 3).concat(lines.slice(-5))));
clearComposer();

// ---------------------------------------------------------------- terminal output
await palette("View: Toggle Terminal");
await sleep(5000);
cdp("type", "echo x3s-start; seq 1 5; echo x3s-end");
key("Enter");
await sleep(3000);
await palette("Send Last Command");
const reached = await until("pick or message", () => (quickVisible() && /Send to Chat/.test(quickTitle())) || toasts().some((t) => /No command output yet/.test(t)), 15000).catch(() => null);
if (!reached || toasts().some((t) => /No command output yet/.test(t))) {
  shot("x3s-04-no-shell-integration.png");
  waiting("terminal output", "VS Code's shell integration did not report the command in the hidden run (message: " + JSON.stringify(toasts()) + ")");
} else {
  await pickChat();
  const d3 = composer();
  shot("x3s-04-terminal-output.png");
  step(`composer: ${JSON.stringify(d3)}`);
  if (/^Terminal \(.*\)\n```\n\$ echo x3s-start; seq 1 5; echo x3s-end\nx3s-start\n1\n2\n3\n4\n5\nx3s-end\n```\n$/.test(d3)) ok("terminal output", "command line and its output");
  else fail("terminal output", JSON.stringify(d3));
  clearComposer();
  // a failing command: the header says the exit code (the terminal is still the active one)
  await palette("Terminal: Focus on Terminal View");
  await sleep(1000);
  cdp("type", "ls /nonexistent-x3s");
  key("Enter");
  await sleep(2500);
  await palette("Send Last Command");
  await pickChat();
  const d4 = composer();
  shot("x3s-05-exit-code.png");
  if (/^Terminal \(.*\), exit code 2\n```\n\$ ls \/nonexistent-x3s\n.*nonexistent-x3s.*\n```\n$/.test(d4)) ok("exit code in the header", JSON.stringify(d4.split("\n")[0]));
  else fail("exit code in the header", JSON.stringify(d4));
  clearComposer();
}

// ---------------------------------------------------------------- terminal selection, clipboard put back
{
  const KNOWN = "line 1";
  // a known text on the clipboard: line 1 of big.txt, copied with the editor's Copy
  ev(`(() => { const t = document.querySelector('.tab[aria-label*="big.txt"]'); for (const e of ['mousedown', 'mouseup', 'click']) t.dispatchEvent(new MouseEvent(e, { bubbles: true, button: 0 })); return 1 })()`);
  await sleep(800);
  const eb = ev(`(() => { const r = document.querySelector('.monaco-editor .view-lines').getBoundingClientRect(); return { x: r.left + 200, y: r.top + 8 } })()`);
  cdp("click", String(Math.round(eb.x)), String(Math.round(eb.y)));
  key("ctrl+Home");
  key("Home");
  key("shift+End");
  key("ctrl+c");
  await sleep(500);
  await palette("Terminal: Focus on Terminal View");
  await sleep(2500);
  const MARK = `x3s-sel-${process.pid}-marker`;
  cdp("type", `echo ${MARK}`);
  await sleep(300);
  key("Enter");
  await sleep(2000);
  await palette("Terminal: Select All");
  await sleep(600);
  // the terminal's right-click menu: the contextmenu event on its xterm
  ev(`(() => { const x = document.querySelector('.terminal-wrapper .xterm, .xterm'); const r = x.getBoundingClientRect(); x.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 100, clientY: r.top + 40, button: 2 })); return 1 })()`);
  await sleep(800);
  const menu = ev(`[...document.querySelectorAll('.monaco-menu .action-label')].map(e => e.textContent)`) ?? [];
  step(`terminal menu: ${JSON.stringify(menu)}`);
  const entry = menu.find((t) => /^Send Selection to Chat/.test(t));
  if (!entry) {
    shot("x3s-06-terminal-menu.png");
    waiting("terminal selection, clipboard put back", "the terminal right-click menu did not show the entry: " + JSON.stringify(menu));
  } else {
    ev(`(() => { const e = [...document.querySelectorAll('.monaco-menu .action-label')].find(x => /^Send Selection to Chat/.test(x.textContent)); const item = e.closest('.action-item'); for (const t of ['mousedown','mouseup','click']) item.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0 })); return 1 })()`);
    await pickChat();
    const d5 = composer();
    shot("x3s-06-terminal-selection.png");
    step(`composer: ${JSON.stringify(d5)}`);
    const selOk = /^Terminal \(bash\)\n```\n[\s\S]*\n```\n$/.test(d5) && d5.includes(MARK);
    clearComposer();
    // the clipboard: paste into the empty composer
    cdp("wclick", CHAT, "#text");
    key("ctrl+v");
    await sleep(700);
    const pasted = wev(CHAT, `doc.getElementById('text').value`);
    step(`pasted from the clipboard: ${JSON.stringify(pasted)}`);
    if (selOk && pasted === KNOWN) ok("terminal selection, clipboard put back", `the printed line in a fence, the clipboard holds "${KNOWN}" again`);
    else fail("terminal selection, clipboard put back", JSON.stringify({ selOk, d5, pasted }));
    clearComposer();
  }
}

console.log("\nSUMMARY");
for (const [n, r] of results) console.log(`${r === "ok" ? "PASS" : r === "waiting" ? "WAITING" : "FAIL"}  ${n}`);
const failed = results.filter((r) => r[1] === "FAIL").length;
console.log(`${results.filter((r) => r[1] === "ok").length} passed, ${results.filter((r) => r[1] === "waiting").length} waiting, ${failed} failed`);
process.exit(failed ? 1 : 0);
