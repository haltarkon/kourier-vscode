#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X4d proof on a hidden run: KOURIER_MEDIA=1 KOURIER_CDP_PORT=9442 scripts/run-hidden.sh
//   node scripts/check-x4d.mjs <dir for the screenshots>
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
if (!out) throw new Error("usage: check-x4d.mjs <out dir>");
fs.mkdirSync(out, { recursive: true });
process.env.KOURIER_CDP_PORT ||= "9442";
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

await until("window A", () => cdp("windows").includes(A), 120000);
await until("the engine", () => engine(), 90000);
await until("chat list", () => rows().some((r) => r), 90000);
await sleep(2000);
const before = engine();
step(`engine before: ${JSON.stringify(before && { pid: before.pid, args: before.cmd.slice(1) })}`);
check("an engine serves the run's socket, without the restart flag", !!before && !before.cmd.includes("--fixture-whatsapp-on"));

// ---- Add Account: the row of WhatsApp, off ----
await palette("Kourier: Add Account");
await until("the network pick", () => quickVisible() && quickRows().length > 0);
const pick = quickDetail();
step(`Add Account rows: ${JSON.stringify(pick)}`);
check("the pick lists WhatsApp with the view model's quiet line", pick.some((r) => /WhatsApp/.test(r) && /Off · experimental/.test(r)), JSON.stringify(pick));
check("the pick lists the test network too", pick.length >= 2);
shot("01-whatsapp-row-off.png");

// ---- the risk page ----
cdp("type", "WhatsApp");
await sleep(600);
key("Enter");
await until("the risk page", () => kind() === "risk", 30000);
const risk = L(`({ title: p.querySelector('.title').textContent, paras: [...p.querySelectorAll('.risk-text')].map(e => e.textContent),
  confirm: p.querySelector('.confirm span')?.textContent ?? null, ticked: p.querySelector('#risk-confirm').checked,
  acceptDisabled: p.querySelector('#risk-accept').disabled, acceptText: p.querySelector('#risk-accept').textContent,
  describedby: p.querySelector('#risk-accept').getAttribute('aria-describedby'), hint: p.querySelector('#accept-hint')?.textContent ?? null,
  note: p.querySelector('.restart-note')?.textContent ?? null, cancel: [...p.querySelectorAll('.buttons button')].map(b => b.textContent),
  noHtml: !p.querySelector('.risk-text *') })`);
step(`risk page: ${JSON.stringify(risk)}`);
check("risk page: title, paragraphs and the tick's label from the engine", !!risk.title && risk.paras.length >= 1 && !!risk.confirm);
check("risk page: the box is not ticked and Accept is disabled", risk.ticked === false && risk.acceptDisabled === true);
check("risk page: Accept says what it does and its hint is the accessible description", risk.acceptText === "Turn On and Restart" && risk.describedby === "accept-hint" && !!risk.hint, `${risk.acceptText} / ${risk.hint}`);
check("risk page: the restart note sits under the box, Cancel is there", !!risk.note && risk.cancel.includes("Cancel"), risk.note);
check("risk page: plain text only", risk.noHtml);
shot("02-risk-unticked.png");
cdp("wclick", "Link:", "#risk-confirm");
await until("the box ticked", () => L(`p.querySelector('#risk-confirm').checked && !p.querySelector('#risk-accept').disabled`));
ok("ticking the box enables Accept");
shot("03-risk-ticked.png");

// ---- Accept: the engine restarts, this window reattaches ----
// KOURIER_TEST_REATTACH_DELAY_MS (set when the hidden run is started, 15000 here) holds the reattach, so the restart line
// stays on screen for that long; each picture is taken in its page kind and the kind is read again after the shot (a shot
// that came after the page moved on is thrown away and reported, never kept under the wrong name).
const kinds = [];
const kindAt = [];
const noteKind = () => {
  const k = kind();
  if (k && kinds[kinds.length - 1] !== k) (kinds.push(k), kindAt.push(`${k}@${new Date().toISOString().slice(14, 23)}`), step(`page kind -> ${k}`));
  return k;
};
async function shotIn(want, name, ms = 90000) {
  const end = Date.now() + ms;
  let tries = 0;
  for (;;) {
    if (noteKind() === want) {
      const file = path.join(out, PFX + name);
      cdp("shot", file);
      // a shot can take seconds on the hidden desktop and the next read may find the frame silent: read again before judging
      let after = noteKind();
      for (let i = 0; i < 4 && !after; i++) (await sleep(250), (after = noteKind()));
      if (after === want) return step(`shot ${name} (page kind ${want}, unchanged after the shot)`);
      // the page moved on while the picture was taken (the shot lags): it is thrown away; the page may come back (a code rotates)
      fs.rmSync(file, { force: true });
      step(`picture ${name} discarded: the page kind was ${want} before the shot and ${after} after (try ${++tries})`);
    }
    if (Date.now() > end) throw new Error(`timeout: page kind ${want} for ${name}`);
    await sleep(60);
  }
}
spawn("node", [path.join(here, "cdp.mjs"), "--title", A, "wclick", "Link:", "#risk-accept"], { stdio: "ignore" });
await shotIn("restarting", "04-restart-line.png");
const restartText = L(`p.textContent`);
check("the tab says the engine restarts", /restart/i.test(restartText ?? ""), restartText?.slice(0, 80));
check("the engine process is the one serving the socket while the tab waits", !!engine());
// The fake WhatsApp scans its third code about 15 s after the first: from the QR page on, the steps below are quick.
await until("the QR page", () => noteKind() === "qr", 90000);
if (!pairMode) {
  await shotIn("qr", "05-qr-after-reattach.png", 20000);
  const qrInfo = L(`({ d: p.querySelector('.qr path')?.getAttribute('d') ?? '', other: !!p.querySelector('#other-flow') })`);
  check("after the reattach the same tab goes on to the QR page", (qrInfo?.d.length ?? 0) > 100, `${qrInfo?.d.length} chars of path`);
  check("the QR page offers the other flow (pair code)", !!qrInfo?.other);
}
step(`page kinds after Accept: ${kinds.join(" -> ")} (${kindAt.join(", ")})`);
check("risk -> restarting -> qr, in that order", kinds.join(",").includes("risk,restarting,qr"), kinds.join(" -> "));
const after = engine();
step(`engine after: ${JSON.stringify(after && { pid: after.pid, args: after.cmd.slice(1) })}`);
check("the engine's PID is the same after the restart", !!after && after.pid === before.pid && after.start === before.start, `${before.pid} -> ${after?.pid}`);
check("the socket path is the same", !!after && after.cmd.includes(SOCK) && fs.existsSync(SOCK));
check("the new engine was started with the fixture flag", !!after && after.cmd.includes("--fixture-whatsapp-on"));

// ---- the pair-code flow on the same link (synthetic digits only, never a real number) ----
if (pairMode) {
cdp("wclick", "Link:", "#other-flow");
await until("the phone number page", () => L(`p.dataset.kind === 'input' && !!p.querySelector('input[type=tel]')`), 15000);
const PHONE = "15550123987"; // synthetic: the 555-01xx fictional range, 11 digits
check("the synthetic number has at least 8 digits", PHONE.replace(/\D/g, "").length >= 8);
const phoneUi = L(`(() => { const go = p.querySelector('.buttons .primary'); const before = go.disabled; const label = p.querySelector('label')?.textContent;
  const i = p.querySelector('input[type=tel]'); i.value = ${JSON.stringify(PHONE)}; i.dispatchEvent(new Event('input', { bubbles: true }));
  return { label, offWhileEmpty: before, onAfterTyping: !go.disabled }; })()`);
step(`phone page: ${JSON.stringify(phoneUi)}`);
check("the phone page: Continue is off while the number is empty and on after typing", phoneUi?.offWhileEmpty === true && phoneUi?.onAfterTyping === true, JSON.stringify(phoneUi));
await shotIn("input", "05b-pair-code-phone.png", 5000);
cdp("wclick", "Link:", "#page .buttons .primary");
await until("the pair code page", () => L(`p.dataset.kind === 'code' && p.querySelector('.code')?.textContent`), 20000);
const code = L(`p.querySelector('.code')?.textContent`);
step(`pair code page shows ${JSON.stringify(code)}`);
check("the pair code page shows the fake's 8-character code", /^ABCD-?1234$/.test((code ?? "").trim()), String(code));
await shotIn("code", "05c-pair-code.png", 5000);
}

// ---- the link ends: the account, the chat with its media ----
await until("the Link tab gone", () => !linkTabOpen(), 120000);
ok("the QR link ended and the tab closed itself");
await sleep(2500);
const list = rows();
step(`list: ${list.length} rows`);
check("the list is filled again after the reload", list.length > 0, `${list.length} rows`);
shot("06-linked-account-in-list.png");

// the WhatsApp chat: the Go to Chat pick shows each chat's account
key("ctrl+alt+k");
await sleep(250);
key("g");
await until("go to chat", () => quickVisible() && quickRows().length > 0);
const chats = quickDetail();
const wa = chats.filter((r) => /Demo Phone/.test(r));
step(`chats of the linked account: ${JSON.stringify(wa)}`);
check("the linked account (Demo Phone) has chats in the list", wa.length >= 1, JSON.stringify(chats.slice(0, 6)));
// The account's chats: the media may be in any of them, so each is opened and the counts are added up.
const media = { pics: 0, albums: 0, voice: 0, files: 0, avatars: 0 };
let T = "";
for (const who of ["Nadia Ferro", "Wilma Quade", "Rune Alder"]) {
  key("ctrl+alt+k");
  await sleep(250);
  key("g");
  await until("go to chat", () => quickVisible() && quickRows().length > 0);
  cdp("type", who);
  await sleep(700);
  key("Enter");
  await sleep(5000);
  const t = json("weval", `doc.getElementById('title')?.textContent ?? ''`)?.find((x) => x.value && !x.title?.startsWith("Link:"));
  const m = wev(t?.title ?? who, `({ pics: [...doc.querySelectorAll('.pic img')].filter(i => i.src.startsWith('data:image') && i.naturalWidth > 0).length,
    albums: doc.querySelectorAll('.album').length, voice: doc.querySelectorAll('.filecard.voice').length,
    files: doc.querySelectorAll('.filecard:not(.voice)').length,
    avatars: [...doc.querySelectorAll('.avatar img')].filter(i => i.src.startsWith('data:image') && i.naturalWidth > 0).length })`);
  step(`chat tab ${t?.title ?? who}: ${JSON.stringify(m)}`);
  if (m) for (const k of Object.keys(media)) media[k] += m[k] ?? 0;
  T = t?.title ?? T;
  shot(`07-whatsapp-chat-${who.split(" ")[0].toLowerCase()}.png`);
}
step(`media in all of the account's chats: ${JSON.stringify(media)}`);
check("the WhatsApp chats show a picture preview", media.pics >= 1, JSON.stringify(media));
check("the WhatsApp chats show an album", media.albums >= 1);
check("the WhatsApp chats show a voice note and a file card", media.voice >= 1 && media.files >= 1);
// The fixture's message rows carry no avatar key, so the pictures are the list's and the tab icons' own: files the
// extension host writes (a photo clipped to a circle) for the account's chats, after the engine's restart (epoch e1).
const avatarDir = (() => {
  const base = path.join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`, "kourier-vscode");
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter((d) => d.startsWith("avatars-")).map((d) => path.join(base, d)) : [];
  return dirs.sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0];
})();
const photos = avatarDir ? fs.readdirSync(avatarDir).filter((f) => /^e\d+-p-.*\.svg$/.test(f)) : [];
const pngPhotos = photos.filter((f) => fs.readFileSync(path.join(avatarDir, f), "utf8").includes("href=\"data:image/png;base64,"));
step(`avatar files: ${photos.length} photo svgs, ${pngPhotos.length} with a PNG`);
check("the avatars come as pictures (photo files for the account's chats)", pngPhotos.length >= 3, `${pngPhotos.length} files`);

// ---- the pictures: every page the brief lists exists, none is a copy of another ----
import { createHash } from "node:crypto";
const BRIEF = ["01-whatsapp-row-off", "02-risk-unticked", "03-risk-ticked", "04-restart-line", ...(pairMode ? ["05b-pair-code-phone", "05c-pair-code"] : ["05-qr-after-reattach"]), "06-linked-account-in-list", "07-whatsapp-chat-nadia"];
const have = fs.readdirSync(out).filter((f) => f.endsWith(".png") && (pairMode ? f.startsWith("pair-") : !f.startsWith("pair-") && !f.startsWith("t2-")));
check("every picture the brief lists exists", BRIEF.every((b) => have.includes(PFX + b + ".png")), JSON.stringify(BRIEF.filter((b) => !have.includes(PFX + b + ".png"))));
const sums = new Map();
for (const f of have) {
  const h = createHash("sha256").update(fs.readFileSync(path.join(out, f))).digest("hex");
  sums.set(h, [...(sums.get(h) ?? []), f]);
}
const dups = [...sums.values()].filter((v) => v.length > 1);
check("no two pictures are byte-identical", dups.length === 0, JSON.stringify(dups));

const failed = results.filter((x) => x[1] !== "ok").length;
step(`${results.length - failed}/${results.length} checks passed (${results.filter((x) => x[1] === "MISSED").length} missed)`);
process.exit(failed ? 1 : 0);
