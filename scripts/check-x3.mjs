#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X3 proof on a run of run-hidden.sh: status bar, the chord prefix, Go to Chat, Markdown and
// code blocks, selection and the right-click menu, reply / edit / react / delete, mark unread,
// toasts and Quick Reply, Open as Untitled File, and the keybinding conflict check.
//   node scripts/check-x3.mjs <dir for the screenshots>
// Steps that need the engine's new methods (message.*, chat.markUnread, chat.editTarget, Markdown
// in chat.send) are run through `needsEngine`: a method-not-found answer is printed as WAITING,
// not as a failure, so the script runs against an older engine too.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const out = process.argv[2];
if (!out) throw new Error("usage: check-x3.mjs <out dir>");
fs.mkdirSync(out, { recursive: true });
const A = "ws-a";

const cdp = (...a) => execFileSync("node", [path.join(here, "cdp.mjs"), "--title", A, ...a], { encoding: "utf8", timeout: 60000 }).trim();
const json = (...a) => {
  const t = cdp(...a);
  return t && t !== "undefined" ? JSON.parse(t) : null;
};
const ev = (js) => json("eval", js);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const results = [];
function ok(name, detail = "") {
  results.push([name, "ok"]);
  step(`PASS ${name}${detail ? ": " + detail : ""}`);
}
function waiting(name, why) {
  results.push([name, "waiting"]);
  step(`WAITING ${name}: ${why}`);
}
function fail(name, why) {
  results.push([name, "FAIL"]);
  step(`FAIL ${name}: ${why}`);
}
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
const wev = (title, expr) => {
  const t = json("weval", expr).find((x) => x.title?.includes(title));
  return t?.value;
};
const key = (k) => cdp("key", k);
const chord = async (k) => {
  key("ctrl+alt+k");
  await sleep(250);
  key(k);
  await sleep(400);
};
const QI = ".quick-input-widget";
const quickRows = () => ev(`[...document.querySelectorAll('${QI} .monaco-list-row')].map(r => r.getAttribute('aria-label'))`) ?? [];
const quickVisible = () => ev(`(() => { const w = document.querySelector('${QI}'); return !!w && getComputedStyle(w).display !== 'none'; })()`);
const notifications = () =>
  ev(`[...document.querySelectorAll('.notifications-toasts .notification-list-item')].map(n => ({ text: n.querySelector('.notification-list-item-message')?.textContent ?? '', buttons: [...n.querySelectorAll('.monaco-button')].map(b => b.textContent) }))`) ?? [];
const clickIn = (sel, text) =>
  ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.textContent.trim() === ${JSON.stringify(text)}); if (!e) return false; e.click(); return true; })()`);
const statusItem = () => ev(`[...document.querySelectorAll('#workbench\\\\.parts\\\\.statusbar .statusbar-item')].map(e => e.getAttribute('aria-label')).find(l => /unread messages?$/.test(l ?? '')) ?? null`);
/** A step that needs the new engine methods: "method not found" is WAITING. */
async function needsEngine(name, fn) {
  try {
    await fn();
  } catch (e) {
    const m = String(e.message ?? e);
    if (/method not found|no method|-32601|unknown method/i.test(m)) waiting(name, "engine has no such method yet");
    else fail(name, m.split("\n")[0]);
  }
}
const tabsNow = () => ev(`[...document.querySelectorAll('.tabs-container .tab')].map(t => t.getAttribute('aria-label'))`);
const rowsOfTab = (title) => wev(title, `[...doc.querySelectorAll('#log .msg')].length`);
/** The warnings the extension raised for a refused request: the notification toasts' texts. */
const toastsText = () => notifications().map((n) => n.text);

async function openChatByQuickPick(name) {
  await chord("g");
  await until("quick pick", () => quickVisible());
  cdp("type", name.toLowerCase());
  await sleep(600);
  key("Enter");
  await until(`tab ${name}`, () => wev(name, `doc.querySelectorAll('#log > *').length > 0`));
  await sleep(500);
}

// ---------------------------------------------------------------- start
await until("window A", () => cdp("windows").includes(A), 120000);
await until("status bar item", () => statusItem());
const label = statusItem();
const text = ev(`[...document.querySelectorAll('#workbench\\\\.parts\\\\.statusbar .statusbar-item')].find(e => /unread messages?$/.test(e.getAttribute('aria-label') ?? ''))?.textContent`);
ok("status bar", `label "${label}", text "${text.trim()}"`);
shot("01-status-bar.png");

// ---------------------------------------------------------------- toast (arrivals are unread: KOURIER_ARRIVALS_UNREAD=1)
step("waiting for a toast from the arrivals (no chat is open yet, so none is in front)");
const toast = await until("a toast with Reply and Open", () => notifications().find((n) => n.buttons.includes("Reply") && n.buttons.includes("Open")), 60000).catch(() => null);
let toastChat = "";
if (toast) {
  step(`toast: ${JSON.stringify(toast)}`);
  shot("09-toast.png");
  if (/Arrival \d+/.test(toast.text) && /: /.test(toast.text)) ok("toast text has the preview", `"${toast.text}" with ${toast.buttons.join(" / ")}`);
  else fail("toast text has the preview", toast.text);
  toastChat = toast.text.split(": ")[0];
  clickIn(".notifications-toasts .notification-list-item .monaco-button", "Reply");
  await until("the reply input", () => quickVisible());
  const inputInfo = ev(`({ title: document.querySelector('${QI} .quick-input-title')?.textContent ?? null, prompt: document.querySelector('${QI} .quick-input-message')?.textContent ?? null, placeholder: document.querySelector('${QI} input')?.placeholder ?? null })`);
  step(`Reply input: ${JSON.stringify(inputInfo)}`);
  shot("10-toast-reply-input.png");
  cdp("type", "toast reply from X3");
  key("Enter");
  await sleep(1500);
  if (inputInfo.title === `Reply to ${toastChat}`) ok("toast Reply opens Quick Reply for that chat", JSON.stringify(inputInfo));
  else fail("toast Reply opens Quick Reply for that chat", JSON.stringify(inputInfo));
  // Open: the next toast's Open button opens that chat's tab, where our reply is.
  const toast2 = await until("a second toast", () => notifications().find((n) => n.buttons.includes("Open")), 30000).catch(() => null);
  if (toast2) {
    const before = tabsNow().length;
    const chat2 = toast2.text.split(": ")[0];
    clickIn(".notifications-toasts .notification-list-item .monaco-button", "Open");
    await sleep(2000);
    const after = tabsNow();
    const mine = wev(chat2.slice(0, 6), `[...doc.querySelectorAll('#log .msg.own .text')].map(t => t.textContent)`);
    step(`Open: tabs ${before} -> ${after.length}; own rows of ${chat2}: ${JSON.stringify(mine)}`);
    shot("10b-toast-open.png");
    if (after.length === before + 1) ok("toast Open opens the chat tab", chat2);
    else fail("toast Open opens the chat tab", JSON.stringify(after));
    if (chat2 === toastChat && Array.isArray(mine) && mine.includes("toast reply from X3")) ok("toast reply was sent", "the row is in the chat");
    else if (chat2 === toastChat) fail("toast reply was sent", JSON.stringify(mine));
    else step(`toast 2 is for another chat (${chat2}); the sent reply is checked in ${toastChat} only when they match`);
  } else fail("toast Open", "no second toast");
} else {
  fail("toast with Reply / Open", "no toast in 60 s (is the run started with KOURIER_ARRIVALS_UNREAD=1?)");
}

// ---------------------------------------------------------------- Go to Chat
await chord("g");
await until("quick pick", () => quickVisible());
const rows = quickRows();
step(`Go to Chat lists ${rows.length} rows; first: ${JSON.stringify(rows.slice(0, 4))}`);
const firstRead = rows.findIndex((r) => !/unread/.test(r));
const lastUnread = rows.map((r) => /\d+ unread/.test(r)).lastIndexOf(true);
if (rows.length >= 3 && lastUnread < firstRead) ok("Go to Chat order", `unread first (${lastUnread + 1} unread rows, then the rest)`);
else fail("Go to Chat order", JSON.stringify(rows));
shot("02-go-to-chat.png");
cdp("type", "oda");
await sleep(600);
key("Enter");
await until("Oda tab", () => wev("Oda", `doc.querySelectorAll('#log > *').length > 0`));
ok("Go to Chat opens a tab", "Oda Marrow");
await sleep(600);

// ---------------------------------------------------------------- next / previous unread
await chord("n");
await sleep(1500);
const t1 = tabsNow();
await chord("p");
await sleep(1500);
const t2 = tabsNow();
step(`tabs after n: ${JSON.stringify(t1)}; after p: ${JSON.stringify(t2)}`);
if (t1.length > 2) ok("Next / Previous Unread Chat", `opened ${t1.length - 1 > 1 ? "another chat" : "one"}: tabs ${t2.length}`);
else fail("Next / Previous Unread Chat", "no extra tab opened");
await openChatByQuickPick("Oda");

// ---------------------------------------------------------------- composer: Markdown and code
cdp("wclick", "Oda", "#text");
await sleep(300);
cdp("type", "**bold** _it_ ~~strike~~ `code` ||spoiler|| [link](https://example.com)");
key("Enter");
await sleep(1500);
const MD = `(() => { const m = [...doc.querySelectorAll('#log .msg.own')].pop(); return m ? { text: m.querySelector('.text')?.textContent, b: !!m.querySelector('.text b'), i: !!m.querySelector('.text i'), s: !!m.querySelector('.text s'), code: !!m.querySelector('.text code'), spoiler: !!m.querySelector('.text .spoiler'), link: m.querySelector('.text a[data-href]')?.dataset.href ?? null, edited: /edited/.test(m.querySelector('.meta')?.textContent ?? '') } : null })()`;
const md = wev("Oda", MD);
step(`Markdown row: ${JSON.stringify(md)}`);
if (md?.b && md?.i && md?.s && md?.code && md?.spoiler && md?.link) ok("Markdown sent as spans", "bold, italic, strike, code, spoiler and a link");
else fail("Markdown sent as spans", JSON.stringify(md));
shot("03-markdown.png");

// ---------------------------------------------------------------- Up in an empty composer: edit last
{
  cdp("wclick", "Oda", "#text");
  await sleep(200);
  key("ArrowUp");
  await sleep(1500);
  const st = wev("Oda", `({ mode: doc.getElementById('mode').hidden ? '' : doc.getElementById('mode-label').textContent, text: doc.getElementById('text').value })`);
  step(`after Up: ${JSON.stringify(st)}`);
  shot("04-edit-mode.png");
  if (st.mode === "Editing message" && st.text.includes("**bold**")) ok("Up in the empty composer opens the edit bar with the Markdown", JSON.stringify(st.text));
  else fail("Up in the empty composer opens the edit bar with the Markdown", JSON.stringify(st));
  // Escape restores the (empty) draft.
  key("Escape");
  await sleep(300);
  const esc = wev("Oda", `({ hidden: doc.getElementById('mode').hidden, text: doc.getElementById('text').value })`);
  if (esc.hidden && esc.text === "") ok("Escape leaves the edit and restores the draft");
  else fail("Escape leaves the edit and restores the draft", JSON.stringify(esc));
  // A draft is kept across an edit: type one, Up is not an edit (not empty), so use Edit Last by chord.
  cdp("type", "my draft");
  await chord("e");
  await sleep(1500);
  const ed = wev("Oda", `({ mode: doc.getElementById('mode').hidden ? '' : doc.getElementById('mode-label').textContent, text: doc.getElementById('text').value })`);
  key("Escape");
  await sleep(300);
  const back = wev("Oda", `doc.getElementById('text').value`);
  if (ed.mode === "Editing message" && back === "my draft") ok("Edit Last Message by chord keeps the draft and Escape restores it", `draft "${back}"`);
  else fail("Edit Last Message by chord keeps the draft and Escape restores it", JSON.stringify({ ed, back }));
  // An edit in progress survives a hidden tab (its page is dropped), and Escape still brings the
  // hidden draft back afterwards.
  {
    const setText = (v) => cdp("weval", `(() => { const t = doc.getElementById('text'); t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event('input')); return 1 })()`);
    const modeText = `({ mode: doc.getElementById('mode').hidden ? '' : doc.getElementById('mode-label').textContent, text: doc.getElementById('text').value })`;
    setText("kept draft");
    await sleep(200);
    await chord("e");
    await sleep(1500);
    const editing = wev("Oda", modeText);
    setText(`${editing.text} typed while editing`);
    await sleep(300);
    key("ctrl+p");
    await until("quick open", () => quickVisible());
    cdp("type", "main.rs");
    await sleep(800);
    key("Enter");
    await until("main.rs in front", () => (ev(`document.querySelector('.tabs-container .tab.active')?.getAttribute('aria-label') ?? ''`) ?? "").startsWith("main.rs"));
    await sleep(800);
    await openChatByQuickPick("Oda");
    const kept = wev("Oda", modeText);
    shot("04c-edit-after-hidden-tab.png");
    key("Escape");
    await sleep(300);
    const draft = wev("Oda", modeText);
    step(`edit across a hidden tab: before ${JSON.stringify(editing)}, after ${JSON.stringify(kept)}, Escape ${JSON.stringify(draft)}`);
    if (editing.mode === "Editing message" && kept.mode === "Editing message" && kept.text === `${editing.text} typed while editing` && draft.mode === "" && draft.text === "kept draft")
      ok("An edit in progress survives a hidden tab, and Escape brings the draft back");
    else fail("An edit in progress survives a hidden tab, and Escape brings the draft back", JSON.stringify({ editing, kept, draft }));
  }
  cdp("weval", `(() => { const t = doc.getElementById('text'); t.value = ''; t.dispatchEvent(new Event('input')); return 1 })()`);
  await sleep(200);
  // Edit and save: Up, append, Enter.
  key("ArrowUp");
  await sleep(1500);
  cdp("weval", `(() => { const t = doc.getElementById('text'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return 1 })()`);
  cdp("type", " and more");
  key("Enter");
  await sleep(1800);
  const after = wev("Oda", MD);
  step(`after the edit: ${JSON.stringify(after)}`);
  shot("04b-edited.png");
  if (after?.edited && after.text.includes("and more") && after.b && after.code) ok("Enter saves the edit: the row says edited with the new spans", after.text.slice(-30));
  else fail("Enter saves the edit: the row says edited with the new spans", JSON.stringify(after));
  step("NOT staged: Up with nothing of ours to edit (every fixture chat has editable own messages)");
}

cdp("wclick", "Oda", "#text");
cdp("type", "A block:\n```rust\nfn main() {\n    let x = 1; // hi\n}\n```");
key("Enter");
await sleep(1500);
const code = wev("Oda", `(() => { const m = [...doc.querySelectorAll('#log .msg.own')].pop(); const b = m?.querySelector('.code'); return b ? { lang: b.querySelector('.lang')?.textContent, buttons: [...b.querySelectorAll('button')].map(x => x.textContent), spans: b.querySelectorAll('pre code span').length, colours: [...new Set([...b.querySelectorAll('pre code span')].map(s => s.style.color).filter(Boolean))], context: JSON.parse(b.dataset.vscodeContext).webviewSection } : null })()`);
step(`code block: ${JSON.stringify(code)}`);
if (code && code.buttons.join("|") === "Copy|Insert at Cursor|Open as Untitled File") ok("code block buttons", code.buttons.join(", "));
else fail("code block buttons", JSON.stringify(code));
if (code?.colours?.length) ok("highlighted tokens", `${code.spans} spans, ${code.colours.length} colours: ${code.colours.join(" ")}`);
else fail("highlighted tokens", `none drawn (${code ? code.spans : 0} spans)`);
shot("03b-code-block.png");

// A tab inside code stays a tab (the engine reads back what richtext wrote as four spaces).
{
  const typed = (v) => `(() => { const t = doc.getElementById('text'); t.focus(); t.value = ${JSON.stringify(v)}; t.dispatchEvent(new Event('input')); return 1 })()`;
  cdp("weval", typed("```make\nall:\n\tcc x.c\n```"));
  key("Enter");
  await sleep(1500);
  const LAST_CODE = `(() => { const m = [...doc.querySelectorAll('#log .msg.own')].pop(); const b = m?.querySelector('.code'); return b ? { lang: b.querySelector('.lang')?.textContent, code: b.querySelector('pre code')?.textContent, more: [...m.querySelectorAll('.text .meta')].map(x => x.textContent) } : null })()`;
  const tab = wev("Oda", LAST_CODE);
  step(`tab block: ${JSON.stringify(tab)}`);
  if (tab?.lang === "make" && tab.code === "all:\n\tcc x.c") ok("a tab inside code stays a tab", JSON.stringify(tab.code));
  else fail("a tab inside code stays a tab", JSON.stringify(tab));
  // A code block longer than "Read more" shows: the cut is marked after the block.
  const long = Array.from({ length: 60 }, (_, i) => `line ${i} of a long block of code`).join("\n");
  cdp("weval", typed("```\n" + long + "\n```"));
  key("Enter");
  await sleep(1800);
  const cut = wev("Oda", LAST_CODE);
  step(`long block: ${JSON.stringify({ lines: cut?.code?.split("\n").length, more: cut?.more })}`);
  if (cut && cut.code.startsWith("line 0 of") && !cut.code.includes("line 59 of") && cut.more.includes(" …")) ok("a code block cut by Read more ends in the mark", `${cut.code.split("\n").length} lines shown`);
  else fail("a code block cut by Read more ends in the mark", JSON.stringify(cut));
  shot("03c-long-code.png");
}

// ---------------------------------------------------------------- selection and the right-click menu
cdp("wclick", "Oda", "#log .msg.own .text");
await sleep(400);
const sel = wev("Oda", `(() => { const s = doc.querySelector('#log .msg.selected'); return s ? { aria: s.getAttribute('aria-selected'), ctx: JSON.parse(s.dataset.vscodeContext) } : null })()`);
if (sel?.aria === "true") ok("a click selects a message", `message ${sel.ctx.message}`);
else fail("a click selects a message", JSON.stringify(sel));
await sleep(300);

cdp(
  "weval",
  `(() => { const m = doc.querySelector('#log .msg.selected'); const r = m.getBoundingClientRect(); m.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 80, clientY: r.top + 10, button: 2 })); return 1 })()`,
);
await sleep(900);
const menu = ev(`[...document.querySelectorAll('.monaco-menu .action-label')].map(e => e.textContent.trim()).filter(Boolean)`);
const c = sel.ctx;
const expected = [
  c.kourierReply && "Reply",
  c.kourierEdit && "Edit",
  c.kourierReact && "Add Reaction…",
  c.kourierCopy && "Copy Text",
  c.kourierDelete && "Delete…",
  c.kourierTakeBack && (c.kourierFailed ? "Delete" : "Cancel Sending"),
].filter(Boolean);
shot("05-context-menu.png");
const sameSet = menu.length === expected.length && expected.every((e) => menu.includes(e));
if (sameSet) ok("the menu shows exactly what actions allow", JSON.stringify(menu));
else fail("the menu shows exactly what actions allow", `menu ${JSON.stringify(menu)} vs ${JSON.stringify(expected)}`);
key("Escape");
await sleep(400);

// ---------------------------------------------------------------- keys on the selected message: arrows, Escape, reply
cdp("wclick", "Oda", "#log .msg.own .text");
await sleep(300);
cdp("wclick", "Oda", "#log"); // timeline focus (no message under the pointer at the end is fine)
await sleep(200);
const focusTimeline = () => cdp("weval", `document.getElementById('log').focus()`);
focusTimeline();
key("ArrowUp");
await sleep(300);
const moved = wev("Oda", `doc.querySelector('#log .msg.selected')?.dataset.key`);
key("ArrowDown");
await sleep(300);
const moved2 = wev("Oda", `doc.querySelector('#log .msg.selected')?.dataset.key`);
step(`Up -> ${moved}, Down -> ${moved2}`);
if (moved && moved2 && moved !== moved2) ok("Up / Down move the selection", `${moved} -> ${moved2}`);
else fail("Up / Down move the selection", `${moved} ${moved2}`);
key("Escape");
await sleep(200);
const cleared = wev("Oda", `!doc.querySelector('#log .msg.selected')`);
if (cleared) ok("Escape clears the selection");
else fail("Escape clears the selection", "still selected");

// reply with R on the newest incoming message
focusTimeline();
key("ArrowUp");
await sleep(300);
const incoming = wev("Oda", `(() => { const all = [...doc.querySelectorAll('#log .msg')]; return all.filter(m => !m.classList.contains('own')).length })()`);
step(`incoming messages in Oda: ${incoming}`);
cdp("weval", `(() => { const m = [...doc.querySelectorAll('#log .msg:not(.own)')].pop(); m.click(); document.getElementById('log').focus(); return 1 })()`);
await sleep(300);
key("r");
await sleep(500);
const rmode = wev("Oda", `({ hidden: doc.getElementById('mode').hidden, label: doc.getElementById('mode-label').textContent })`);
if (!rmode.hidden && /^Replying to Oda Marrow: /.test(rmode.label)) ok("R starts a reply", rmode.label);
else fail("R starts a reply", JSON.stringify(rmode));
shot("06-reply-mode.png");
cdp("type", "a reply from X3");
key("Enter");
await sleep(1500);
const reply = wev("Oda", `({ hidden: doc.getElementById('mode').hidden, quote: [...doc.querySelectorAll('#log .msg.own')].pop()?.querySelector('.quote .qa')?.textContent ?? null, last: [...doc.querySelectorAll('#log .msg.own .text')].pop()?.textContent })`);
step(`after the reply: ${JSON.stringify(reply)}`);
if (reply.hidden && reply.last === "a reply from X3") ok("the reply is sent and the bar closes", reply.quote ? `quotes ${reply.quote}` : "no quote on the row (replyTo is the engine's)");
else fail("the reply is sent and the bar closes", JSON.stringify(reply));

// ---------------------------------------------------------------- React…
await needsEngine("React…", async () => {
  cdp("weval", `(() => { const m = [...doc.querySelectorAll('#log .msg:not(.own)')].pop(); m.click(); return 1 })()`);
  await sleep(300);
  await chord("a");
  await until("react quick pick", () => quickVisible());
  const picks = quickRows();
  step(`React picks: ${JSON.stringify(picks)}`);
  cdp("type", "👍");
  await sleep(500);
  key("Enter");
  await sleep(1500);
  const w = toastsText().find((t) => /method not found|no method|not found/i.test(t));
  if (w) throw new Error(w);
  const chip = wev("Oda", `[...doc.querySelectorAll('#log .msg:not(.own)')].pop()?.querySelector('.reaction.mine')?.textContent ?? null`);
  if (!chip || !chip.includes("👍")) throw new Error(`no chip of ours: ${chip}`);
  shot("07-reacted.png");
  // Clicking our chip takes it back.
  cdp("wclick", "Oda", "#log .msg:not(.own) .reaction.mine");
  await sleep(1500);
  const gone = wev("Oda", `![...doc.querySelectorAll('#log .msg:not(.own)')].pop()?.querySelector('.reaction.mine')`);
  if (!gone) throw new Error("the chip click did not remove our reaction");
  ok("React… 👍 adds our chip; the chip click removes it", `picks: ${picks.length}`);
});

// ---------------------------------------------------------------- delete for me
{
  const dkey = wev("Oda", `(() => { const m = [...doc.querySelectorAll('#log .msg.own')].pop(); m.click(); return m.dataset.key })()`);
  await sleep(300);
  const before = rowsOfTab("Oda");
  await chord("d");
  await sleep(900);
  const dialog = ev(`({ text: document.querySelector('.monaco-dialog-box')?.textContent ?? null, buttons: [...document.querySelectorAll('.monaco-dialog-box .dialog-buttons .monaco-button')].map(b => b.textContent.trim()) })`);
  step(`delete dialog: ${JSON.stringify(dialog)}`);
  shot("08-delete-dialog.png");
  if (!dialog.text) fail("Delete for Me", "no modal dialog");
  else {
    clickIn(".monaco-dialog-box .dialog-buttons .monaco-button", "Delete for Me");
    await sleep(2000);
    const w = toastsText().find((t) => /method not found|no method|not found/i.test(t));
    const gone = wev("Oda", `![...doc.querySelectorAll('#log .msg')].some(m => m.dataset.key === ${JSON.stringify(dkey)})`);
    const after = rowsOfTab("Oda");
    shot("08b-deleted.png");
    if (gone && !w) ok("Delete for Me through the modal", `${dkey} is gone, rows ${before} -> ${after}, buttons ${JSON.stringify(dialog.buttons)}`);
    else fail("Delete for Me through the modal", `${dkey} gone=${gone} toast=${w} rows ${before} -> ${after}`);
  }
}

// ---------------------------------------------------------------- mark unread / read by chords
{
  const chatRow = async () => {
    await chord("g");
    await until("quick pick", () => quickVisible());
    cdp("type", "oda");
    await sleep(600);
    const r = quickRows().find((x) => x.startsWith("Oda Marrow"));
    key("Escape");
    await sleep(400);
    return r;
  };
  const count = () => Number((statusItem() ?? "").match(/^(\d+)/)?.[1] ?? "0");
  cdp("wclick", "Oda", "#text");
  await sleep(300);
  const c0 = count();
  const r0 = await chatRow();
  await chord("u");
  await sleep(2000);
  const c1 = count();
  const r1 = await chatRow();
  shot("14-marked-unread.png");
  await chord("m");
  await sleep(2000);
  const c2 = count();
  const r2 = await chatRow();
  step(`Oda row: ${JSON.stringify(r0)} -> ${JSON.stringify(r1)} -> ${JSON.stringify(r2)}; status count ${c0} -> ${c1} -> ${c2}`);
  if (/marked unread|\d+ unread/.test(r1 ?? "") && !/unread/.test(r2 ?? "")) ok("Mark Chat Unread then Read by chords", `row "${r1}" then "${r2}"; status ${c0} -> ${c1} -> ${c2}`);
  else fail("Mark Chat Unread then Read by chords", JSON.stringify({ r0, r1, r2, c0, c1, c2 }));
  if (c1 !== c0 || /unread/.test(r1 ?? "")) step(`status bar count moved ${c0} -> ${c1} -> ${c2}`);
}

// ---------------------------------------------------------------- Quick Reply
await chord("r");
const quick = await until("Quick Reply input", () => quickVisible(), 10000).catch(() => false);
if (quick) {
  const info = ev(`({ title: document.querySelector('${QI} .quick-input-title')?.textContent ?? null, prompt: document.querySelector('${QI} .quick-input-message')?.textContent ?? null })`);
  step(`Quick Reply: ${JSON.stringify(info)}`);
  shot("11-quick-reply.png");
  cdp("type", "quick reply from X3");
  key("Enter");
  await sleep(1200);
  ok("Quick Reply by chord", JSON.stringify(info));
} else {
  const n = notifications();
  fail("Quick Reply by chord", `no input; toasts ${JSON.stringify(n)}`);
}

// ---------------------------------------------------------------- Open as Untitled File
await openChatByQuickPick("Oda");
// The Rust block of the composer step (later blocks have other languages or none).
if (wev("Oda", `(() => { const b = [...doc.querySelectorAll('#log .code')].find(x => x.querySelector('.lang')?.textContent === 'rust'); if (!b) return false; b.querySelector('.bar button:last-child').click(); return true })()`)) {
  await sleep(1500);
  const untitled = ev(`({ tab: [...document.querySelectorAll('.tabs-container .tab.active')].map(t => t.getAttribute('aria-label')), mode: document.getElementById('status.editor.mode')?.textContent?.trim() ?? null })`);
  step(`Open as Untitled File: ${JSON.stringify(untitled)}`);
  shot("12-untitled.png");
  if (untitled.tab.some((t) => /Untitled/.test(t)) && untitled.mode === "Rust") ok("Open as Untitled File", `language: ${untitled.mode}`);
  else fail("Open as Untitled File", JSON.stringify(untitled));
} else fail("Open as Untitled File", "no Rust code block row");

// ---------------------------------------------------------------- keybinding conflicts
key("ctrl+k");
await sleep(300);
key("ctrl+s");
await sleep(2500);
cdp("type", '"ctrl+alt+k"');
await sleep(1500);
const kb = ev(`[...document.querySelectorAll('.keybindings-table-container .monaco-list-row')].map(r => r.textContent.replace(/\\s+/g, ' ').trim())`);
step(`keybindings with "ctrl+alt+k": ${kb.length} rows`);
for (const r of kb) step(`  ${r}`);
shot("13-keybindings.png");
const foreign = kb.filter((r) => !/Kourier/.test(r));
if (kb.length >= 12 && foreign.length === 0) ok("no conflicting keybinding", `${kb.length} rows, all Kourier`);
else fail("no conflicting keybinding", `rows ${kb.length}, foreign: ${JSON.stringify(foreign)}`);
let kde = "";
try {
  kde = execFileSync("grep", ["-i", "ctrl+alt+k", path.join(process.env.HOME, ".config/kglobalshortcutsrc")], { encoding: "utf8" }).trim();
} catch {
  kde = "";
}
step(`KDE kglobalshortcutsrc 'ctrl+alt+k': ${kde || "no match"}`);
if (!kde) ok("KDE global shortcuts", "no Ctrl+Alt+K binding");
else fail("KDE global shortcuts", kde);

console.log("\nsummary:");
for (const [n, s] of results) console.log(`  ${s.padEnd(8)} ${n}`);
if (results.some(([, s]) => s === "FAIL")) process.exitCode = 1;
