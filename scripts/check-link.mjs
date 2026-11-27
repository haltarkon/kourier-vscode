#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X2 proof on a run of `KOURIER_LINK=1 run-hidden.sh` (no account at the start): window A's
// empty side bar offers the link, its tab asks the device name, Cancel closes it; a second
// link shows the QR code, whose code rotates; window B, on the same engine, is told that another
// window links; A's link ends with the account and its chats in both lists and A's tab gone.
//   node scripts/check-link.mjs <dir for the screenshots>
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const run = path.join(here, "..", ".run");
const out = process.argv[2];
if (!out) throw new Error("usage: check-link.mjs <out dir>");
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
const TABS = `[...document.querySelectorAll('.tabs-container .tab')].map(t => t.getAttribute('aria-label') || '')`;
const linkTabOpen = (win) => (json(win, "eval", TABS) ?? []).some((t) => t.startsWith("Link "));

/** Clicks the middle of a workbench element found by `expr` (an expression giving an Element). */
function clickAt(win, what, expr) {
  const at = json(
    win,
    "eval",
    `(() => { const e = (${expr}); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
  );
  if (!at) throw new Error(`${win}: no ${what}`);
  cdp(win, "click", String(at[0]), String(at[1]));
}

const WELCOME_BUTTON = `[...document.querySelectorAll('#workbench\\\\.parts\\\\.sidebar .welcome-view-content .monaco-button')]`;
const welcomeButtons = (win) => json(win, "eval", `${WELCOME_BUTTON}.map(b => b.textContent)`) ?? [];

async function showKourier(win) {
  await until(`${win}: the Kourier entry`, () =>
    json(win, "eval", `!!document.querySelector('.activitybar a[aria-label^="Kourier"]')`),
  );
  clickAt(win, "Kourier entry", `document.querySelector('.activitybar a[aria-label^="Kourier"]')`);
}

async function linkButton(win) {
  return until(`${win}: the Link button of the empty side bar`, () => {
    const b = welcomeButtons(win).find((t) => t === "Link Signal" || t === "Add Account");
    return b ?? null;
  });
}

function pressWelcome(win, label) {
  clickAt(win, `button ${label}`, `${WELCOME_BUTTON}.find(b => b.textContent === ${JSON.stringify(label)})`);
}

const PAGE = (expr) => `(() => { const p = doc.getElementById('page'); return p ? (${expr}) : null; })()`;
const kindOf = `p.dataset.kind`;

// ---- both windows, one engine ----
step("waiting for window A");
await until("window A", () => cdp("", "windows").includes("ws-a"), 120000);
const A = "ws-a";
const B = "ws-b";
await showKourier(A);
const label = await linkButton(A);
step(`A's empty side bar offers "${label}"; its texts: ${JSON.stringify(json(A, "eval", `document.querySelector('#workbench\\\\.parts\\\\.sidebar .welcome-view-content')?.textContent ?? ''`))}`);
shot(A, "11-empty-side-bar.png");
fs.writeFileSync(path.join(run, "open-b"), "");

// ---- the tab, the device name, Cancel ----
pressWelcome(A, label);
const firstKind = await until("A's Link tab with the device name", () =>
  json(A, "wwait", "Link:", PAGE(`${kindOf} === 'input' && !!p.querySelector('input') ? p.querySelector('input').value : null`), "20000"),
);
step(`A's Link tab asks the device name (filled with "${firstKind}"); tabs ${JSON.stringify(json(A, "eval", TABS))}`);
shot(A, "12-device-name.png");
cdp(A, "wclick", "Link:", "#page .buttons button:last-child");
await until("A's Link tab gone after Cancel", () => !linkTabOpen(A), 20000);
step("Cancel closed the tab");

// ---- a second link: the QR code ----
pressWelcome(A, label);
await until("A's device name again", () =>
  json(A, "wwait", "Link:", PAGE(`${kindOf} === 'input'`), "20000"),
);
cdp(A, "wclick", "Link:", "#page .buttons button.primary");
const qr1 = await until("A's QR code", () =>
  json(A, "wwait", "Link:", PAGE(`${kindOf} === 'qr' && p.querySelector('.qr path')?.getAttribute('d')`), "20000"),
);
const steps = json(A, "wwait", "Link:", PAGE(`[p.querySelector('.title').textContent, p.querySelector('.hint')?.textContent ?? '', p.querySelectorAll('.steps li').length]`));
step(`A shows a QR code (${qr1.length} chars of path); title, hint, steps: ${JSON.stringify(steps)}`);
shot(A, "13-qr.png");

// ---- window B: another window links ----
await until("window B", () => cdp("", "windows").includes("ws-b"), 60000);
await showKourier(B);
const labelB = await linkButton(B);
pressWelcome(B, labelB);
const busy = await until("B's busy page", () =>
  json(B, "wwait", "Link:", PAGE(`${kindOf} === 'error' && p.querySelector('.title').textContent`), "20000"),
);
step(`B is told: "${busy}"`);
shot(B, "14-other-window.png");

// ---- the code rotates, the link ends ----
const qr2 = await until("A's next QR code", () =>
  json(A, "wwait", "Link:", PAGE(`${kindOf} !== 'qr' || (p.querySelector('.qr path')?.getAttribute('d') !== ${JSON.stringify(qr1)})`), "5000"),
  30000,
);
step(`the QR code rotated or the page moved on (${JSON.stringify(qr2)})`);
await until("A's Link tab gone and A's chats listed", () => !linkTabOpen(A) && rowsOf(A).length > 0, 90000);
step(`A's tab closed itself; A lists ${rowsOf(A).length} chats`);
shot(A, "15-linked.png");
await until("B's chats listed", () => rowsOf(B).length > 0, 30000);
step(`B lists ${rowsOf(B).length} chats`);
shot(B, "16-window-b-linked.png");
step("done");
