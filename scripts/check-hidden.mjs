#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X1 proof on a run of run-hidden.sh: window A lists the chats, opens two as tabs, shows a
// live arrival, sends a message with a code block and inserts it at the cursor; window B (the
// same engine) opens the same chat and sees that message and the next arrival.
//   node scripts/check-hidden.mjs <dir for the screenshots>
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const run = path.join(here, "..", ".run");
const out = process.argv[2];
if (!out) throw new Error("usage: check-hidden.mjs <out dir>");
fs.mkdirSync(out, { recursive: true });

const cdp = (win, ...a) =>
  execFileSync("node", [path.join(here, "cdp.mjs"), "--title", win, ...a], { encoding: "utf8" }).trim();
const json = (win, ...a) => JSON.parse(cdp(win, ...a) || "null");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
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
    await sleep(500);
  }
}
const shot = (win, name) => step(`shot ${cdp(win, "shot", path.join(out, name))}`);

const ROWS = `[...document.querySelectorAll('#workbench\\\\.parts\\\\.sidebar .monaco-list-row')]`;
const rowsOf = (win) => json(win, "eval", `${ROWS}.map(r => r.getAttribute('aria-label'))`) ?? [];

async function showList(win) {
  await until(`${win}: the Kourier entry`, () =>
    json(win, "eval", `!!document.querySelector('.activitybar a[aria-label^="Kourier"]')`),
  );
  const at = json(
    win,
    "eval",
    `(() => { const r = document.querySelector('.activitybar a[aria-label^="Kourier"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
  );
  cdp(win, "click", String(at[0]), String(at[1]));
  return until(`${win}: chat rows`, () => (rowsOf(win).length >= 3 ? rowsOf(win) : null));
}

function clickRow(win, test) {
  const at = json(
    win,
    "eval",
    `(() => { const r = ${ROWS}.find(r => (${test})(r.getAttribute('aria-label') || '')); if (!r) return null;` +
      ` const b = r.getBoundingClientRect(); return [b.x + 60, b.y + b.height / 2]; })()`,
  );
  if (!at) throw new Error(`${win}: no row for ${test}`);
  cdp(win, "click", String(at[0]), String(at[1]));
}

const arrivals = `[...doc.querySelectorAll('#log .msg .text')].map(t => t.textContent).filter(t => /^Arrival \\d+/.test(t)).length`;

// ---- window A ----
step("waiting for window A");
await until("window A", () => cdp("", "windows").includes("ws-a"), 120000);
const A = "ws-a";
let rows = await showList(A);
step(`A lists ${rows.length} chats`);
const badge = json(A, "eval", `document.querySelector('.activitybar a[aria-label^="Kourier"]')?.parentElement?.querySelector('.badge-content')?.textContent ?? null`);
step(`A's view badge: ${badge}`);
shot(A, "01-list.png");

const arrivalRow = await until("a row with an arrival", () => rowsOf(A).find((r) => /Arrival \d+/.test(r)), 90000);
const arrivalTitle = arrivalRow.split(",")[0];
const other = rowsOf(A).find((r) => !r.startsWith(arrivalTitle));
const otherTitle = other.split(",")[0];
step(`arrivals come in "${arrivalTitle}"; the other tab: "${otherTitle}"`);

clickRow(A, `(l) => l.startsWith(${JSON.stringify(otherTitle)})`);
await until("the first tab's rows", () => json(A, "wwait", otherTitle, "doc.querySelectorAll('#log > *').length > 0", "20000"));
clickRow(A, `(l) => l.startsWith(${JSON.stringify(arrivalTitle)})`);
const before = Number(await until("the arrival tab's rows", () => cdp(A, "wwait", arrivalTitle, arrivals, "20000")));
step(`two tabs open; "${arrivalTitle}" shows ${before} arrival(s)`);
const tabs = json(A, "eval", `[...document.querySelectorAll('.tabs-container .tab')].map(t => t.getAttribute('aria-label'))`);
step(`A's tabs: ${JSON.stringify(tabs)}`);
shot(A, "02-two-tabs.png");

await until("a live arrival", () => Number(cdp(A, "wwait", arrivalTitle, arrivals, "5000")) > before, 60000);
step(`a live arrival came: ${cdp(A, "wwait", arrivalTitle, arrivals)} now`);
shot(A, "03-live-arrival.png");

// Send a message with a code block from the composer: click it, type, Enter.
const text = "From VS Code: a test message\n```rust\nlet sent = true;\n```";
cdp(A, "wclick", arrivalTitle, "#text");
await sleep(300);
cdp(A, "type", text);
cdp(A, "key", "Enter");
await until("the sent message in A", () =>
  cdp(A, "wwait", arrivalTitle, `[...doc.querySelectorAll('#log .msg.own')].some(m => m.textContent.includes('From VS Code: a test message') && m.querySelector('.code pre'))`, "5000"),
);
step("the sent message shows in A with its code block");
shot(A, "04-sent.png");

// Copy, then Insert at Cursor: the code goes into main.rs, the last text editor.
cdp(A, "wclick", arrivalTitle, "#log .msg.own .code .bar button:first-of-type");
await until("Copied in the status bar", () =>
  json(A, "eval", `(document.querySelector('#workbench\\\\.parts\\\\.statusbar')?.textContent ?? '').includes('Copied')`),
  10000,
);
step("Copy said Copied");
cdp(A, "wclick", arrivalTitle, "#log .msg.own .code .bar button:last-child");
await until("the code in main.rs", () =>
  // Monaco draws spaces as no-break spaces; the code must be a line of its own.
  json(A, "eval", `[...document.querySelectorAll('.editor-instance .view-lines .view-line')].some(v => v.textContent.replace(/\\u00a0/g, ' ') === 'let sent = true;')`),
);
step("Insert at Cursor put the code into main.rs");
shot(A, "05-inserted.png");

// ---- window B, the same engine ----
fs.writeFileSync(path.join(run, "open-b"), "");
await until("window B", () => cdp("", "windows").includes("ws-b"), 60000);
const B = "ws-b";
rows = await showList(B);
step(`B lists ${rows.length} chats`);
clickRow(B, `(l) => l.startsWith(${JSON.stringify(arrivalTitle)})`);
await until("B sees the message sent in A", () =>
  cdp(B, "wwait", arrivalTitle, `[...doc.querySelectorAll('#log .msg.own')].some(m => m.textContent.includes('From VS Code: a test message'))`, "5000"),
);
const inB = Number(cdp(B, "wwait", arrivalTitle, arrivals));
await until("a live arrival in B", () => Number(cdp(B, "wwait", arrivalTitle, arrivals, "5000")) > inB, 60000);
step("B shows the same chat, the message sent in A and a new arrival");
shot(B, "06-window-b.png");
step("done");
