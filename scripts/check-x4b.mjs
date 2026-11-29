#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X4b proof on a hidden run: KOURIER_MEDIA=1 KOURIER_CDP_PORT=9441 scripts/run-hidden.sh
//   node scripts/check-x4b.mjs <dir for the screenshots> [--nofont]
// Pictures, albums, GIF and sticker, voice note, video, file cards, states, Download through
// chat.diff, the viewer tab, a read-only text editor, Save As / Save to Workspace (Keep both), and the
// system app (openExternal is stubbed by the run: its calls are lines of .run/open.log).
// --nofont: the run had KOURIER_CODICON_PATH=/nonexistent; checks only the text badge fallback.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const run = path.join(here, "..", ".run");
const out = process.argv[2];
if (!out) throw new Error("usage: check-x4b.mjs <out dir> [--nofont]");
const nofont = process.argv.includes("--nofont");
fs.mkdirSync(out, { recursive: true });
process.env.KOURIER_CDP_PORT ||= "9441";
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
const chord = async (k) => {
  key("ctrl+alt+k");
  await sleep(250);
  key(k);
  await sleep(400);
};
const QI = ".quick-input-widget";
const quickVisible = () => ev(`(() => { const w = document.querySelector('${QI}'); return !!w && getComputedStyle(w).display !== 'none'; })()`);
const quickRows = () => ev(`[...document.querySelectorAll('${QI} .monaco-list-row')].map(r => r.getAttribute('aria-label'))`) ?? [];
const notifications = () =>
  ev(`[...document.querySelectorAll('.notifications-toasts .notification-list-item')].map(n => ({ text: n.querySelector('.notification-list-item-message')?.textContent ?? '', buttons: [...n.querySelectorAll('.monaco-button')].map(b => b.textContent) }))`) ?? [];
const dialog = () =>
  ev(`(() => { const d = document.querySelector('.monaco-dialog-box'); return d ? { text: d.textContent, buttons: [...d.querySelectorAll('.dialog-buttons .monaco-button')].map(b => b.textContent.trim()) } : null; })()`);
const clickDialog = (label) =>
  ev(`(() => { const e = [...document.querySelectorAll('.monaco-dialog-box .dialog-buttons .monaco-button')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!e) return false; e.click(); return true; })()`);
const openLog = () => fs.readFileSync(path.join(run, "open.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const saved = (dir) => fs.readdirSync(dir).filter((f) => f !== "main.rs");
const wsDir = path.join(run, "ws-a");
const saveAsDir = path.join(run, "saveas");
const scroll = (title, sel) => wev(title, `(() => { const e = doc.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.scrollIntoView({ block: 'center' }); return true; })()`);
const palette = async (text) => {
  key("ctrl+shift+p");
  await until("palette", () => quickVisible());
  cdp("type", text);
  await sleep(700);
  key("Enter");
  await sleep(800);
};

async function openChatByQuickPick(name) {
  await chord("g");
  await until("quick pick", () => quickVisible());
  cdp("type", name.toLowerCase());
  await sleep(600);
  key("Enter");
  await until(`tab ${name}`, () => wev(name, `doc.querySelectorAll('#log > *').length > 0`), 40000);
  await sleep(1200);
}

await until("window A", () => cdp("windows").includes(A), 120000);
await until("chat list", () => ev(`document.querySelectorAll('.monaco-list-row').length > 0`), 60000);
// The extension activates after startup (onStartupFinished) and loads its list: the chords do nothing before that
// (the first final run of the round failed here with "quick pick" after a cold start).
await sleep(20000);

if (nofont) {
  // ------------------------------------------------------------ the text badge fallback
  await openChatByQuickPick("Rue Thistle");
  scroll("Rue Thistle", '.filecard[data-att="39"]');
  await sleep(500);
  const r = wev("Rue Thistle", `(() => { const c = doc.querySelector('.filecard[data-att="39"]'); const ci = c.querySelector('.ci'); const b = c.querySelector('.badge');
    return { icons: doc.body.classList.contains('icons'), ci: getComputedStyle(ci).display, badge: getComputedStyle(b).display, badgeText: b.textContent, fontAttr: doc.body.dataset.codicon }; })()`);
  step(JSON.stringify(r));
  check("without the icon font the card shows a text badge", !r.icons && r.ci === "none" && r.badge !== "none" && r.badgeText === "PDF", JSON.stringify(r));
  shot("16-file-card-no-font.png");
  const failed = results.filter((x) => x[1] !== "ok").length;
  step(`${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

// ================================================================ Rue Thistle: picture, GIF, sticker, voice, video, file
await openChatByQuickPick("Rue Thistle");
const T = "Rue Thistle";

// the CSP of the page
const csp = wev(T, `doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content`);
step(`CSP: ${csp}`);
check("CSP: img-src data:, media-src and font-src from the webview source only, nothing widened", /img-src data: /.test(csp) && /media-src /.test(csp) && /font-src /.test(csp) && !/unsafe|\*\s|;\s*(img|media|font)-src \*/.test(csp.replace(/https:\/\/\*\.vscode-cdn\.net/g, "")), csp);

// 1. the picture preview
scroll(T, '.pic[data-att="1"]');
await until("the picture thumbnail", () => wev(T, `(() => { const i = doc.querySelector('.pic[data-att="1"] img'); return !!i && i.src.startsWith('data:image/jpeg') && i.naturalWidth > 0; })()`), 30000);
const pic = wev(T, `(() => { const b = doc.querySelector('.pic[data-att="1"]'); const r = b.getBoundingClientRect(); const i = b.querySelector('img'); return { h: Math.round(r.height), w: Math.round(r.width), src: i.src.slice(0, 22), nw: i.naturalWidth }; })()`);
check("picture preview: JPEG data URL, at most 240 px tall", pic.h <= 240 && pic.h > 100, JSON.stringify(pic));
shot("01-picture-preview.png");

// 2. GIF and sticker: animated bytes only while visible
scroll(T, '.pic[data-att="41"]');
await until("the GIF's bytes", () => wev(T, `doc.querySelector('.pic[data-att="41"] img')?.src.startsWith('data:image/gif')`), 30000);
await until("the sticker's bytes", () => wev(T, `doc.querySelector('.pic[data-att="42"] img')?.src.startsWith('data:image/gif')`), 30000);
const stick = wev(T, `Math.round(doc.querySelector('.pic[data-att="42"]').getBoundingClientRect().height)`);
check("animated sticker: at most 160 px tall", stick <= 160, `${stick}px`);
shot("02-gif-and-sticker.png");
wev(T, `(doc.getElementById('log').scrollTop = 0, true)`);
await until("the GIF leaves the view", () => wev(T, `!doc.querySelector('.pic[data-att="41"] img')?.src.startsWith('data:image/gif')`), 15000);
const away = wev(T, `doc.querySelector('.pic[data-att="41"] img').getAttribute('src')?.slice(0, 20) ?? null`);
check("a GIF out of view loses its animated bytes (blurhash or nothing)", away === null || away.startsWith("data:image/png"), String(away));
scroll(T, '.pic[data-att="41"]');
await until("the GIF plays again", () => wev(T, `doc.querySelector('.pic[data-att="41"] img')?.src.startsWith('data:image/gif')`), 15000);
ok("the GIF gets its bytes back when it is visible again");

// what this VS Code's webview can play (canPlayType), for the report
const can = wev(T, `(() => { const a = doc.createElement('audio'), v = doc.createElement('video'); const t = (e, m) => e.canPlayType(m) || 'no';
  return { 'ogg/opus': t(a, 'audio/ogg; codecs=opus'), mp3: t(a, 'audio/mpeg'), wav: t(a, 'audio/wav'), flac: t(a, 'audio/flac'), 'aac (audio/aac)': t(a, 'audio/aac'), 'aac in mp4': t(a, 'audio/mp4; codecs="mp4a.40.2"'),
    'h264': t(v, 'video/mp4; codecs="avc1.42E01E"'), 'hevc': t(v, 'video/mp4; codecs="hvc1.1.6.L93.B0"'), vp8: t(v, 'video/webm; codecs="vp8"'), vp9: t(v, 'video/webm; codecs="vp9"') }; })()`);
step(`canPlayType in this VS Code's webview: ${JSON.stringify(can)}`);
ok("what the webview can play (canPlayType)", JSON.stringify(can));

// 3. the voice note
scroll(T, '.filecard.voice');
await sleep(500);
cdp("wclick", T, ".filecard.voice .factions .play");
await until("the voice player", () => wev(T, `['playable', 'system'].includes(doc.querySelector('.player[data-att="40"]')?.dataset.state)`), 30000);
const voice = wev(T, `(() => { const p = doc.querySelector('.player[data-att="40"]'); const a = p.querySelector('audio'); return { state: p.dataset.state, text: p.textContent, hasAudio: !!a, ready: a ? a.readyState : -1 }; })()`);
step(`voice note: ${JSON.stringify(voice)}`);
shot("03-voice-note.png");
let voicePlays = voice.state === "playable";
if (voicePlays) ok("voice note plays in the chat (audio element, metadata loaded)", JSON.stringify(voice));
else {
  ok("voice note cannot play in VS Code's webview: the row offers the system player", voice.text);
  const before = openLog().length;
  cdp("wclick", T, ".player[data-att=\"40\"] button");
  await sleep(1500);
  if (dialog()) {
    step(`ask first: ${JSON.stringify(dialog())}`);
    clickDialog("Open");
    await sleep(800);
  }
  await until("openExternal stub called", () => openLog().length > before, 10000);
  const call = openLog().at(-1);
  check("Open in system player calls openExternal with the tmpfs copy (stubbed)", /kourier|media/.test(call.path), call.path.replace(/[^/]*$/, "..."));
}

// 4. the video clip (a GIF clip: kind video, clip true): remote -> Download -> chat.diff -> local, then it plays BY ITSELF
//    muted and looping while visible (never with sound, no controls), pauses when it leaves the view, lets go of its
//    copy after a while, and a click on it opens the viewer. The fixture clip may not decode here: then the attempt
//    (the page asked the host for the copy and tried to play it) and the fallback (the still picture stays) are proven.
scroll(T, '.pic[data-att="43"]');
await sleep(800);
const CLIP = `(() => { const b = doc.querySelector('.pic[data-att="43"]'); if (!b) return null; const v = b.querySelector('video'); const w = b.closest('.media');
  return { clip: b.classList.contains('clip'), mode: b.dataset.clip ?? null, why: b.dataset.clipWhy ?? null, play: !!b.querySelector('.play'), dl: !!w.querySelector('.mstate .dl'), player: !!b.querySelector('.player'),
    img: !!b.querySelector('img')?.getAttribute('src'), video: v ? { muted: v.muted, loop: v.loop, controls: v.controls, paused: v.paused, volume: v.volume, t: v.currentTime, rs: v.readyState } : null }; })()`;
const v0 = wev(T, CLIP);
check("a remote clip shows a Download button, no Play button and no player yet", v0.clip && v0.dl && !v0.play && !v0.player && v0.mode === "off", JSON.stringify(v0));
shot("04-video-remote.png");
cdp("wclick", T, '.media .mstate .dl');
await until("the clip row changed through chat.diff and the clip tried to play", () => ["playing", "fallback"].includes(wev(T, CLIP)?.mode ?? ""), 40000);
ok("Download changed the row through chat.diff (the clip is local and went on by itself, no click)");
scroll(T, '.pic[data-att="43"]');
await sleep(2500);
const clip1 = wev(T, CLIP);
step(`clip: ${JSON.stringify(clip1)}`);
shot("05-video-downloaded.png");
let clipPlays = clip1.mode === "playing";
if (clipPlays) {
  check("the clip plays by itself: muted, looping, no controls, volume 0, not paused", clip1.video && clip1.video.muted && clip1.video.loop && !clip1.video.controls && clip1.video.volume === 0 && !clip1.video.paused, JSON.stringify(clip1.video));
} else {
  check("the clip cannot play in this webview: the attempt is recorded and the still picture stays", clip1.mode === "fallback" && !!clip1.why && !clip1.player && clip1.img, JSON.stringify(clip1));
  ok("clip fallback reason", clip1.why);
}
shot("06-video-player.png");
// a click on the clip opens the viewer
cdp("wclick", T, '.pic[data-att="43"]');
await until("the viewer opened from the clip", () => json("weval", `!!doc.getElementById('stage')`)?.some((x) => x.title?.startsWith("Viewer") && x.value), 30000);
ok("a click on the clip opens the viewer");
// the viewer tab of the clip is closed again, so it does not sit in the tab row of the pictures that follow (07-16)
const TABS = `[...document.querySelectorAll('.tabs-container .tab')].map(t => t.getAttribute('aria-label') || '')`;
key("ctrl+w");
await until("the clip's viewer tab closed", () => !(ev(TABS) ?? []).some((t) => t.startsWith("Viewer")), 15000);
ok("the leftover viewer tab of the clip is closed", JSON.stringify(ev(TABS)));
// out of view: the clip pauses at once, lets go of its copy after a while
await openChatByQuickPick(T);
wev(T, `(doc.getElementById('log').scrollTop = 0, true)`);
if (clipPlays) {
  await until("the clip pauses out of view", () => wev(T, `doc.querySelector('.pic[data-att="43"] video')?.paused === true`), 10000);
  ok("a clip out of view is paused at once");
  await until("the clip lets go of its copy", () => wev(T, `!doc.querySelector('.pic[data-att="43"] .player') && doc.querySelector('.pic[data-att="43"]').dataset.clip === 'off'`), 40000);
  ok("a clip out of view for 20 s removes its player and lets go of the copy");
  scroll(T, '.pic[data-att="43"]');
  await until("the clip plays again", () => wev(T, CLIP)?.mode === "playing", 20000);
  ok("the clip plays again when it is visible again");
} else {
  const f = wev(T, CLIP);
  check("a fallback clip stays a still picture out of view", f.mode === "fallback" && !f.player, JSON.stringify(f));
}

// 5. the file card
scroll(T, '.filecard[data-att="39"]');
await sleep(500);
const card = wev(T, `(() => { const c = doc.querySelector('.filecard[data-att="39"]'); const ci = c.querySelector('.ci'); const b = c.querySelector('.badge');
  return { name: c.querySelector('.fname').textContent, detail: c.querySelector('.fdetail').textContent, icon: ci.className, iconShown: getComputedStyle(ci).display !== 'none', badgeShown: getComputedStyle(b).display !== 'none', icons: doc.body.classList.contains('icons') }; })()`);
step(`file card: ${JSON.stringify(card)}`);
check("file card: name, detail and the codicon from VS Code's own font", card.name === "Flight plan.pdf" && /PDF/.test(card.detail) && card.icon.includes("codicon-file-pdf") && card.icons && card.iconShown && !card.badgeShown, JSON.stringify(card));
shot("07-file-card.png");
// Save As… (the run writes into .run/saveas instead of opening the dialog)
cdp("wclick", T, '.filecard[data-att="39"] .factions button:first-child');
await until("Save As wrote the file", () => saved(saveAsDir).length === 1, 20000);
const sa = saved(saveAsDir)[0];
check("Save As… wrote the file through media.save (extension never writes bytes)", fs.statSync(path.join(saveAsDir, sa)).size > 1000, `${sa}, ${fs.statSync(path.join(saveAsDir, sa)).size} bytes`);
await until("a Saved toast with Show in Folder / Open", () => notifications().find((n) => n.buttons.includes("Show in Folder") && n.buttons.includes("Open")), 10000);
ok("a notification offers Show in Folder / Open");
shot("08-saved-toast.png");
// Save to Workspace, twice: EXISTS -> Keep both
cdp("wclick", T, '.filecard[data-att="39"] .factions button:nth-child(2)');
await until("Save to Workspace wrote the file", () => saved(wsDir).length === 1, 20000);
const ws1 = saved(wsDir)[0];
ok("Save to Workspace wrote into the workspace folder", ws1);
cdp("wclick", T, '.filecard[data-att="39"] .factions button:nth-child(2)');
await until("the EXISTS question", () => dialog(), 15000);
const q = dialog();
check("EXISTS asks Replace / Keep both / Cancel", ["Replace", "Keep both"].every((b) => q.buttons.includes(b)) && /already exists/.test(q.text), JSON.stringify(q));
shot("09-keep-both.png");
clickDialog("Keep both");
await until("the kept copy", () => saved(wsDir).length === 2, 20000);
const names = saved(wsDir).sort();
check("Keep both wrote 'name (1).ext'", names.some((n) => /\(1\)\.pdf$/.test(n)), names.join(", "));
// click on the card: the menu, then the system app (asks first: the PDF's stated type is not media)
cdp("wclick", T, '.filecard[data-att="39"] .fname');
await until("the file menu", () => quickVisible() && quickRows().length >= 3, 15000);
const menu = quickRows();
check("a click on a non-text file offers Save As / Save to Workspace / the system app", ["Save As…", "Save to Workspace", "Open with the System App"].every((l) => menu.some((m) => m?.startsWith(l))), JSON.stringify(menu));
shot("10-file-menu.png");
cdp("type", "Open with the System");
await sleep(500);
key("Enter");
await until("the ask-first question", () => dialog(), 15000);
const ask = dialog();
check("Open with the System App asks first for a file of stated non-media type", /system's app/.test(ask.text), ask.text.slice(0, 80));
shot("11-open-system-ask.png");
const before = openLog().length;
clickDialog("Open");
await until("openExternal stub called (PDF)", () => openLog().length > before, 10000);
ok("after the question openExternal got the tmpfs copy (stubbed, nothing launched)", openLog().at(-1).path.replace(/[^/]*$/, "..."));
// Open as Text on a binary file is refused (the NUL check) after media.open, read, media.close
cdp("wclick", T, '.filecard[data-att="39"] .fname');
await until("the file menu again", () => quickVisible() && quickRows().length >= 3, 15000);
cdp("type", "Open as Text");
await sleep(500);
key("Enter");
await until("the not-a-text-file note", () => notifications().find((n) => /not a text file/.test(n.text)), 15000);
ok("a binary file is refused as text (NUL byte check)");

// 6. a text document in the read-only editor, its language from the name
await palette("Test: Show Sample Text File");
await until("the sample.json editor", () => ev(`[...document.querySelectorAll('.tabs-container .tab')].some(t => (t.getAttribute('aria-label') ?? '').includes('sample.json'))`), 15000);
await sleep(1000);
await until("the language item", () => ev(`[...document.querySelectorAll('.statusbar-item')].some(e => (e.getAttribute('aria-label') ?? '') === 'JSON' || e.textContent.trim() === 'JSON')`), 10000).catch(() => null);
const lang = ev(`[...document.querySelectorAll('.statusbar-item')].map(e => e.textContent.trim()).find(t => t === 'JSON') ?? null`);
const textBefore = ev(`document.querySelector('.monaco-editor .view-lines')?.textContent`);
cdp("click", 700, 300);
cdp("type", "ZZZ");
await sleep(600);
const textAfter = ev(`document.querySelector('.monaco-editor .view-lines')?.textContent`);
step(`language item: ${lang}; text before ${JSON.stringify(textBefore?.slice(0, 30))}`);
check("the kourier-file: editor has the language of the file name (JSON)", /json/i.test(lang ?? ""), String(lang));
check("the kourier-file: editor is read-only (typing changes nothing)", textBefore && textBefore === textAfter && !textAfter.includes("ZZZ"), `${textAfter?.slice(0, 40)}`);
shot("12-text-file-editor.png");
key("Escape");

// ================================================================ the viewer tab (from Rue Thistle's picture)
await openChatByQuickPick("Rue Thistle");
scroll(T, '.pic[data-att="1"]');
await sleep(500);
cdp("wclick", T, '.pic[data-att="1"]');
await until("the viewer shows the picture", () => wev("Viewer", `(() => { const i = doc.querySelector('#stage img'); return !!i && i.naturalWidth > 0; })()`), 30000);
const vw = wev("Viewer", `(() => ({ src: doc.querySelector('#stage img').src.slice(0, 40), level: doc.getElementById('level').textContent, prev: doc.getElementById('prev').disabled, next: doc.getElementById('next').disabled, name: doc.getElementById('name').textContent }))()`);
step(`viewer: ${JSON.stringify(vw)}`);
check("viewer: the JPEG comes from the tmpfs copy through asWebviewUri, not as data:", /vscode-resource|vscode-cdn/.test(vw.src) && !vw.src.startsWith("data:"), vw.src);
check("viewer: the oldest picture has Previous disabled and Next enabled", vw.prev && !vw.next, JSON.stringify(vw));
shot("13-viewer-fit.png");
const lv = (s) => wev("Viewer", s);
cdp("wclick", "Viewer", "#one");
await sleep(400);
check("viewer: 100 %", lv(`doc.getElementById('level').textContent`) === "100%");
lv(`(() => { const s = doc.getElementById('stage'); s.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: 200, clientY: 150, bubbles: true, cancelable: true })); return true; })()`);
await sleep(300);
const afterWheel = lv(`doc.getElementById('level').textContent`);
check("viewer: the wheel zooms", afterWheel !== "100%" && afterWheel !== "Fit" && parseInt(afterWheel) > 100, afterWheel);
const t0 = lv(`doc.querySelector('#stage img').style.transform`);
lv(`(() => { const s = doc.getElementById('stage'); s.dispatchEvent(new MouseEvent('mousedown', { clientX: 300, clientY: 300, button: 0, bubbles: true, cancelable: true }));
  doc.defaultView.dispatchEvent(new MouseEvent('mousemove', { clientX: 240, clientY: 260, bubbles: true })); doc.defaultView.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return true; })()`);
await sleep(300);
const t1 = lv(`doc.querySelector('#stage img').style.transform`);
check("viewer: dragging pans", t0 !== t1, `${t0} -> ${t1}`);
cdp("wclick", "Viewer", "#out");
await sleep(300);
shot("14-viewer-zoomed.png");
cdp("wclick", "Viewer", "#fit");
await sleep(300);
check("viewer: Fit", lv(`doc.getElementById('level').textContent`) === "Fit");
// next: the newer GIF
const nameBefore = lv(`doc.getElementById('name').textContent`);
cdp("wclick", "Viewer", "#next");
await until("next picture", () => wev("Viewer", `doc.getElementById('name').textContent`) !== nameBefore, 20000);
await sleep(1000);
const nx = lv(`(() => ({ name: doc.getElementById('name').textContent, img: !!doc.querySelector('#stage img'), prev: doc.getElementById('prev').disabled, next: doc.getElementById('next').disabled, src: doc.querySelector('#stage img')?.src.slice(0, 30) ?? null }))()`);
check("viewer: Next shows the newer item (the GIF) and enables Previous", nx.img && !nx.prev, JSON.stringify(nx));
shot("15-viewer-next.png");
cdp("wclick", "Viewer", "#next");
await sleep(2500);
const nx2 = lv(`(() => ({ name: doc.getElementById('name').textContent, video: !!doc.querySelector('#stage video'), note: doc.getElementById('note')?.textContent ?? null, next: doc.getElementById('next').disabled }))()`);
step(`viewer, third item: ${JSON.stringify(nx2)}`);
check("viewer: the newest item (the video) shows a player or the system-player offer; Next is disabled", (nx2.video || /cannot be played/.test(nx2.note ?? "")) && nx2.next, JSON.stringify(nx2));
shot("16-viewer-video.png");
cdp("wclick", "Viewer", "#prev");
await sleep(1500);
check("viewer: Previous goes back", lv(`doc.getElementById('name').textContent`) === nx.name);
// toolbar: Save As… and the system app from the viewer
const savedBefore = saved(saveAsDir).length;
cdp("wclick", "Viewer", "#saveas");
await until("viewer Save As", () => saved(saveAsDir).length > savedBefore, 20000);
ok("viewer: Save As… saved the shown file", saved(saveAsDir).join(", "));
const olBefore = openLog().length;
cdp("wclick", "Viewer", "#system");
await sleep(2000);
if (dialog()) {
  step(`viewer system app asked: ${dialog().text.slice(0, 80)}`);
  clickDialog("Open");
  await sleep(600);
}
await until("viewer system app stub", () => openLog().length > olBefore, 10000);
ok("viewer: Open with the System App called the stub");

// ================================================================ Sol Vireo: sticker and albums
await openChatByQuickPick("Sol Vireo");
const S = "Sol Vireo";
scroll(S, ".album");
await sleep(1500);
const albums = wev(S, `[...doc.querySelectorAll('.album')].map(a => ({ tiles: a.querySelectorAll('.tile').length, more: a.querySelector('.more')?.textContent ?? null, loaded: [...a.querySelectorAll('img')].filter(i => i.src.startsWith('data:')).length, rows: a.querySelectorAll('.arow').length, w: Math.round(a.getBoundingClientRect().width) }))`);
step(`albums: ${JSON.stringify(albums)}`);
const big = albums.find((a) => a.more);
check("an album shows a '+N' tile from total", !!big && /^\+\d+$/.test(big.more), JSON.stringify(big));
check("album tiles follow the rows (2 rows; tiles + N = the 9 pictures)", big && big.rows === 2 && big.tiles + Number(big.more.slice(1)) === 9, JSON.stringify(big));
check("album tiles got their thumbnails", albums.every((a) => a.loaded === a.tiles), JSON.stringify(albums.map((a) => [a.tiles, a.loaded])));
shot("17-album.png");
const stk = wev(S, `(() => { const b = doc.querySelector('.pic.sticker'); if (!b) return null; b.scrollIntoView({ block: 'center' }); return Math.round(b.getBoundingClientRect().height); })()`);
check("a static sticker is at most 160 px tall", stk !== null && stk <= 160, `${stk}px`);
// the pointer on the sticker's own row (not the GIF row above it)
cdp("whover", S, ".msg:has(.pic.sticker)");
await sleep(400);
const hov = wev(S, `(() => { const m = doc.querySelector('.msg:has(.pic.sticker)'); const g = doc.querySelector('.msg:has(.pic[data-clip])'); return { sticker: !!m && m.matches(':hover'), gifHovered: !!g && g.matches(':hover') }; })()`);
check("the sticker's row is under the pointer, the GIF row is not", hov.sticker && !hov.gifHovered, JSON.stringify(hov));
shot("18-sticker.png");

// ================================================================ Ari Kestrel: states
await openChatByQuickPick("Ari Kestrel");
const K = "Ari Kestrel";
wev(K, `(doc.getElementById('log').scrollTop = doc.getElementById('log').scrollHeight, true)`);
await sleep(1500);
const states = wev(K, `[...doc.querySelectorAll('.mstate')].map(s => ({ cls: s.className.replace('mstate ', ''), text: s.textContent, buttons: [...s.querySelectorAll('button')].map(b => b.textContent) }))`);
step(`states: ${JSON.stringify(states)}`);
const has = (cls, text, button) => states.some((s) => s.cls === cls && (!text || s.text.includes(text)) && (button === undefined || (button === null ? s.buttons.length === 0 : s.buttons.includes(button))));
check("unavailable: the engine's note and Ask your phone", has("unavailable", "Not available on this device", "Ask your phone"));
check("expired: the note and Ask your phone", has("expired", "No longer available", "Ask your phone"));
check("asking your phone: the note, no action", has("asking", "Asking your phone", null));
check("no answer: the note and Retry", has("noanswer", "did not answer", "Retry"));
check("the phone no longer has it: the note, no action", has("nomessage", "no longer has", null));
check("not on the phone either: the note, no action", has("nofile", "Not on your phone", null));
check("a remote picture has a Download button", has("remote", "", "Download"));
shot("19-states.png");
// Download of the remote picture changes the row (chat.diff): att 38
scroll(K, '.pic[data-att="38"]');
await sleep(500);
cdp("wclick", K, '.media:has(.pic[data-att="38"]) .mstate .dl');
await until("the remote picture became local", () => wev(K, `(() => { const w = doc.querySelector('.pic[data-att="38"]')?.closest('.media'); return !!w && !w.querySelector('.mstate'); })()`), 40000);
ok("Download changed a picture row through chat.diff (state local, buttons gone)");
await sleep(1500);
const dl = wev(K, `doc.querySelector('.pic[data-att="38"] img')?.src.slice(0, 15)`);
check("the downloaded picture's preview follows the new rev", /^data:image\//.test(dl ?? ""), String(dl));
shot("20-after-download.png");

const failed = results.filter((x) => x[1] !== "ok").length;
step(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
