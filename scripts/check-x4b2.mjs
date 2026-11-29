#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// X4b round 2 on a hidden run (the same run as check-x4b.mjs, after it):
//   KOURIER_ENGINE=<x4a engine> KOURIER_MEDIA=1 KOURIER_CDP_PORT=9441 KOURIER_TEST_HANDOFF_MS=5000 scripts/run-hidden.sh
//   node scripts/check-x4b2.mjs <dir for the screenshots> <a decodable H.264 clip.mp4>
// 1. The page code of a GIF clip, M1, M8, L10 run in a SECOND instance of the chat page's media code inside the open
//    chat tab, fed a real decodable clip (the fixture's own clip does not decode here, see check-x4b.mjs): the clip plays
//    muted and looping by itself while visible, a click opens the viewer, it pauses out of view and lets go of its copy
//    after a while; a row re-render keeps the player (M1); the page's thumbnail cache is capped by bytes (M8); a picture
//    300 px away is fetched but does not animate (L10).
// 2. Hand-off copies (the Saved toast's Open): held by the chat's open tab until it closes; with no tab, let go 5 s
//    after the hand-off (the run sets KOURIER_TEST_HANDOFF_MS; the default is 10 minutes).
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const run = path.join(here, "..", ".run");
const out = process.argv[2];
const clipFile = process.argv[3];
if (!out || !clipFile) throw new Error("usage: check-x4b2.mjs <out dir> <clip.mp4>");
fs.mkdirSync(out, { recursive: true });
process.env.KOURIER_CDP_PORT ||= "9441";
const A = "ws-a";
const T = "Rue Thistle";

const cdp = (...a) => execFileSync("node", [path.join(here, "cdp.mjs"), "--title", A, ...a], { encoding: "utf8", timeout: 120000 }).trim();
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
const shot = (name) => step(`shot ${cdp("shot", path.join(out, name))}`);
const wev = (title, expr) => json("weval", expr).find((x) => x.title?.includes(title))?.value;
const key = (k) => cdp("key", k);
const QI = ".quick-input-widget";
const quickVisible = () => ev(`(() => { const w = document.querySelector('${QI}'); return !!w && getComputedStyle(w).display !== 'none'; })()`);
const notifications = () =>
  ev(`[...document.querySelectorAll('.notifications-toasts .notification-list-item')].map(n => ({ text: n.querySelector('.notification-list-item-message')?.textContent ?? '', buttons: [...n.querySelectorAll('.monaco-button')].map(b => b.textContent) }))`) ?? [];
const dialog = () =>
  ev(`(() => { const d = document.querySelector('.monaco-dialog-box'); return d ? { text: d.textContent, buttons: [...d.querySelectorAll('.dialog-buttons .monaco-button')].map(b => b.textContent.trim()) } : null; })()`);
const clickDialog = (label) =>
  ev(`(() => { const e = [...document.querySelectorAll('.monaco-dialog-box .dialog-buttons .monaco-button')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!e) return false; e.click(); return true; })()`);
const clickToast = (label) =>
  ev(`(() => { const e = [...document.querySelectorAll('.notifications-toasts .notification-list-item .monaco-button')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!e) return false; e.click(); return true; })()`);
const openLog = () => fs.readFileSync(path.join(run, "open.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const chord = async (k) => {
  key("ctrl+alt+k");
  await sleep(250);
  key(k);
  await sleep(400);
};
async function openChat(name) {
  await chord("g");
  await until("quick pick", () => quickVisible());
  cdp("type", name.toLowerCase());
  await sleep(600);
  key("Enter");
  await until(`tab ${name}`, () => wev(name, `doc.querySelectorAll('#log > *').length > 0`), 40000);
  await sleep(1000);
}
const tabs = () => ev(`[...document.querySelectorAll('.tabs-container .tab')].map(t => t.getAttribute('aria-label') || '')`) ?? [];

await until("window A", () => cdp("windows").includes(A), 120000);
await until("chat list", () => ev(`document.querySelectorAll('.monaco-list-row').length > 0`), 60000);
// --fresh: close the chat tab first so that the page code is loaded anew (a mutant of media/*.js is tested that way);
// --page-only: only part 1
if (process.argv.includes("--fresh") && tabs().some((t) => t.startsWith(T))) {
  await openChat(T);
  key("ctrl+w");
  await until("the chat tab closed", () => !tabs().some((t) => t.startsWith(T)), 15000);
}
await openChat(T);

// ---- the clip file goes into the engine's media folder (a webview resource root); the page reaches it by its resource URL ----
const last = openLog().filter((l) => l.path).at(-1);
if (!last) throw new Error("no open.log entry: run check-x4b.mjs first (it leaves a copy path there)");
const mediaDir = path.dirname(last.path);
const clipCopy = path.join(mediaDir, "x4b2-clip.mp4");
fs.copyFileSync(clipFile, clipCopy);
step(`test clip at ${clipCopy}`);

// ================================================================ 1. the page code, in a second instance
const HARNESS = `(() => { const w = doc.defaultView; w.__x4b2 = null; (async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const script = [...doc.scripts].find((s) => /chatmedia\\.js/.test(s.src));
  const clipUrl = script.src.slice(0, script.src.indexOf('/', 8)) + ${JSON.stringify(encodeURI(clipCopy))};
  const GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const log = [];
  const mk = (extra) => {
    const root = doc.createElement('div');
    root.style.cssText = 'position:fixed;left:20px;top:20px;width:360px;height:220px;overflow:auto;z-index:99999;background:#222';
    doc.body.appendChild(root);
    let inst;
    const vs = { postMessage(m) {
      log.push(m);
      if (m.type === 'play') setTimeout(() => inst.onMessage({ type: 'play', att: m.att, src: clipUrl, mime: 'video/mp4' }), 10);
      if (m.type === 'thumb') setTimeout(() => inst.onMessage({ type: 'thumb', att: m.att, rev: m.rev, variant: m.variant, edge: m.edge, url: m.variant === 'blurhash' ? PNG : GIF, w: 1, h: 1, mime: 'image/png' }), 10);
    } };
    inst = w.KourierChatMedia.create(Object.assign({ vs, root, chat: () => 1 }, extra || {}));
    return { root, inst };
  };
  const spacer = (root, h) => { const s = doc.createElement('div'); s.style.height = h + 'px'; root.appendChild(s); return s; };
  const R = {};

  // ---- the clip ----
  {
    const { root, inst } = mk({ clipReleaseMs: 1500 });
    const item = { media: { attachment: 900, rev: 'r', thumb: false, blurhash: false }, kind: 'video', clip: true, state: 'local', save: true, width: 160, height: 90, animated: false, sticker: false, label: 'GIF', statedMedia: true };
    const row = doc.createElement('div');
    const wrap = inst.image(item, { message: 1 });
    row.appendChild(wrap);
    root.appendChild(row);
    spacer(root, 700);
    const box = () => root.querySelector('.pic[data-att="900"]');
    const vid = () => box().querySelector('video');
    const mode = () => box().dataset.clip;
    for (let i = 0; i < 80 && mode() !== 'playing' && mode() !== 'fallback'; i++) await sleep(100);
    R.clipStart = { mode: mode(), why: box().dataset.clipWhy || null, noPlayButton: !box().querySelector('.play'),
      video: vid() ? { muted: vid().muted, loop: vid().loop, controls: vid().controls, paused: vid().paused, volume: vid().volume, rs: vid().readyState } : null };
    R.clipPlayAsked = log.filter((m) => m.type === 'play').length;
    await sleep(600);
    R.clipAdvanced = vid() ? vid().currentTime > 0 : false;
    box().click();
    R.clickOpensViewer = log.some((m) => m.type === 'viewer' && m.att === 900);
    // M1 (page part): the row is re-rendered (a reaction): the player moves into the new row and goes on
    const oldVideo = vid();
    R.clipUrl = clipUrl;
    if (!oldVideo) { R.noVideo = true; root.remove(); return R; }
    const t0 = oldVideo.currentTime;
    const row2 = doc.createElement('div');
    row2.appendChild(inst.image(item, { message: 1 }));
    const resume = inst.keepPlayers(row, row2);
    row.replaceWith(row2);
    resume();
    inst.sweep();
    await sleep(500);
    R.keep = { sameElement: row2.querySelector('video') === oldVideo, inNewRow: !!row2.querySelector('.pic[data-att="900"] .player video'), stillPlaying: !oldVideo.paused, advanced: oldVideo.currentTime >= t0, stops: log.filter((m) => m.type === 'stop').length };
    // out of view: pauses at once, lets go after the delay
    root.scrollTop = 500;
    await sleep(400);
    R.hidden = { paused: vid() ? vid().paused : null, mode: mode(), stopsSoon: log.filter((m) => m.type === 'stop').length };
    await sleep(2400);
    R.released = { player: !!box().querySelector('.player'), mode: mode(), stops: log.filter((m) => m.type === 'stop').length };
    root.scrollTop = 0;
    for (let i = 0; i < 80 && mode() !== 'playing' && mode() !== 'fallback'; i++) await sleep(100);
    R.again = { mode: mode(), plays: log.filter((m) => m.type === 'play').length };
    root.remove();
  }

  // ---- M8: the page's own thumbnail cache is capped by bytes ----
  {
    const { root, inst } = mk();
    const big = 'data:image/png;base64,' + 'A'.repeat(20 * 1024 * 1024);
    for (let i = 0; i < 4; i++) inst.onMessage({ type: 'thumb', att: 7000 + i, rev: 'r', variant: 'thumb', edge: 240, url: big, w: 1, h: 1 });
    const s = inst.cacheStats();
    for (let i = 0; i < 320; i++) inst.onMessage({ type: 'thumb', att: 8000 + i, rev: 'r', variant: 'thumb', edge: 240, url: PNG, w: 1, h: 1 });
    const s2 = inst.cacheStats();
    R.cache = { afterBig: s, afterMany: s2 };
    root.remove();
  }

  // ---- L10: 300 px away is fetched, not animated ----
  {
    const { root, inst } = mk();
    spacer(root, 330);
    const item = { media: { attachment: 901, rev: 'r', thumb: true, blurhash: true }, kind: 'gif', clip: false, animated: true, state: 'local', save: true, width: 96, height: 64, sticker: false, label: 'GIF', statedMedia: true };
    root.appendChild(inst.image(item, { message: 2 }));
    spacer(root, 400);
    const img = () => root.querySelector('.pic[data-att="901"] img');
    await sleep(900);
    R.l10 = { far: { src: (img().getAttribute('src') || '').slice(0, 15), thumbAsked: log.some((m) => m.type === 'thumb' && m.variant === 'thumb' && m.att === 901) } };
    root.scrollTop = 250;
    await sleep(700);
    R.l10.inView = (img().getAttribute('src') || '').slice(0, 15);
    root.scrollTop = 0;
    await sleep(700);
    R.l10.awayAgain = (img().getAttribute('src') || '').slice(0, 15);
    root.remove();
  }
  return R;
})().then((r) => (w.__x4b2 = r), (e) => (w.__x4b2 = { error: String(e && e.stack || e) })); return true; })()`;
wev(T, HARNESS);
const R = await until("the page checks", () => wev(T, `doc.defaultView.__x4b2`), 60000);
if (R.error) throw new Error(R.error);
if (R.noVideo) throw new Error('the clip did not play: ' + JSON.stringify(R));
step(JSON.stringify(R));
if (!R) throw new Error("the harness returned nothing");
const c = R.clipStart;
if (c.mode === "playing") {
  check("clip: plays by itself, muted, looping, no controls, volume 0", c.video.muted && c.video.loop && !c.video.controls && c.video.volume === 0 && !c.video.paused, JSON.stringify(c));
  check("clip: the page asked the host for the copy once, no Play button was needed", R.clipPlayAsked === 1 && c.noPlayButton, String(R.clipPlayAsked));
  check("clip: it is really playing (currentTime advanced)", R.clipAdvanced);
  check("clip: a click on it opens the viewer", R.clickOpensViewer);
  check("M1: a row re-render keeps the same player element, moved into the new row, still playing, no stop sent", R.keep.sameElement && R.keep.inNewRow && R.keep.stillPlaying && R.keep.advanced && R.keep.stops === 0, JSON.stringify(R.keep));
  check("clip: out of view it is paused at once and has not let go yet", R.hidden.paused === true && R.hidden.stopsSoon === 0, JSON.stringify(R.hidden));
  check("clip: after the delay its player is removed and the copy given back (stop sent)", !R.released.player && R.released.mode === "off" && R.released.stops === 1, JSON.stringify(R.released));
  check("clip: visible again, it plays again (a second copy request)", R.again.mode === "playing" && R.again.plays === 2, JSON.stringify(R.again));
} else {
  fail("the test clip did not play in this webview", JSON.stringify(c));
}
check("M8: the page's thumbnail cache stays under its byte budget (two 20 MB pictures kept of four)", R.cache.afterBig.bytes <= R.cache.afterBig.maxBytes && R.cache.afterBig.count === 2, JSON.stringify(R.cache.afterBig));
check("M8: and under its count budget", R.cache.afterMany.count <= R.cache.afterMany.maxCount, JSON.stringify(R.cache.afterMany));
check("L10: a picture 300 px from the view is fetched but shows its blurhash, not the animated bytes", R.l10.far.thumbAsked && R.l10.far.src.startsWith("data:image/png"), JSON.stringify(R.l10.far));
check("L10: in view it animates, out of view it goes back to the blurhash", R.l10.inView.startsWith("data:image/gif") && R.l10.awayAgain.startsWith("data:image/png"), JSON.stringify(R.l10));
shot("b2-01-chat-after-page-checks.png");

if (process.argv.includes("--page-only")) {
  fs.rmSync(clipCopy, { force: true });
  const bad = results.filter((x) => x[1] !== "ok").length;
  step(`${results.length - bad}/${results.length} checks passed (page only)`);
  process.exit(bad ? 1 : 0);
}
// ================================================================ 2. hand-off copies
const exists = (p) => fs.existsSync(p);
async function saveAsOnCard() {
  const before = fs.readdirSync(path.join(run, "saveas")).length;
  await openChat(T);
  wev(T, `(doc.querySelector('.filecard[data-att="39"]').scrollIntoView({ block: 'center' }), true)`);
  await sleep(500);
  cdp("wclick", T, '.filecard[data-att="39"] .factions button:first-child');
  await until("a Saved toast", () => notifications().find((n) => n.buttons.includes("Open")), 20000);
  return before;
}
async function toastOpen() {
  const n0 = openLog().length;
  await until("toast Open clicked", () => clickToast("Open"), 10000);
  await until("the ask first", () => dialog(), 15000);
  clickDialog("Open");
  await until("openExternal stub called", () => openLog().length > n0, 15000);
  return openLog().at(-1).path;
}
// (a) the chat's tab is open: the tab holds the copy until it closes
await saveAsOnCard();
const copyA = await toastOpen();
check("hand-off with the tab open: the engine's tmpfs copy exists", exists(copyA), copyA);
await sleep(8000);
check("... and still exists after longer than the 5 s timer (the open tab holds it)", exists(copyA));
step(`tabs before closing: ${JSON.stringify(tabs())}`);
await openChat(T);
key("ctrl+w");
await until("the chat tab closed", () => !tabs().some((t) => t.startsWith(T)), 15000);
await until("the copy is let go when the tab closes", () => !exists(copyA), 15000);
ok("... and the copy is gone once the tab is closed");
// (b) no tab: the timer lets go 5 s after the hand-off
await saveAsOnCard();
key("ctrl+w");
await until("the chat tab closed (b)", () => !tabs().some((t) => t.startsWith(T)), 15000);
const copyB = await toastOpen();
check("hand-off with no tab open: the copy exists right after", exists(copyB), copyB);
await sleep(2000);
check("... and still 2 s later (the timer has not fired)", exists(copyB));
await until("the copy is let go by the timer", () => !exists(copyB), 20000);
ok("... and it is let go about 5 s after the hand-off (KOURIER_TEST_HANDOFF_MS; 10 minutes by default)");

fs.rmSync(clipCopy, { force: true });
const failed = results.filter((x) => x[1] !== "ok").length;
step(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
