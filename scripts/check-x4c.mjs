#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The X4c2 strip proof, chunks C1 and C2, on a hidden run:
//   KOURIER_UPLOADS=1 KOURIER_CDP_PORT=9451 KOURIER_ENGINE=... \
//   KOURIER_TEST_OPEN_DIALOG='["<abs>/notes-one.txt","<abs>/notes-two.md"]' scripts/run-hidden.sh
//   node scripts/check-x4c.mjs [dir for the screenshots]
// Cases: paste a picture; paste one over 4 MiB (chunks); attach two files by the command (stubbed dialog);
// the "Send as file" toggle and its focus (F10); remove by the x and by Delete; a send with a Markdown caption.
// C2: (7) Explorer "Send as Attachment" of a folder (the hidden command, driven by a keybinding with args written into the
// run's keybindings.json) -> folder dialog -> "Send as one archive" -> one chip; (8) the located picture under "Ask each
// time": the location dialog, Don't Send, then Send with Location -> sent, composer cleared (F1), dialog does not come back
// (N1); (9) the upload bar and its x in the --fixture-uploads chat; (10) synthetic DragEvents: the VS Code URI list with 3
// files, File objects only, dragenter's defaultPrevented (U2); (11) hide/show the tab and a webview reload keep the strip;
// (12) an engine restart (the engine's PID, found by its socket in /proc, is terminated) clears the chips (F4).
// X4c3 (15): the remembered location choice: located.jpg as a file, the question, "Remember my choice" + Don't Send; send
// again: no dialog and the engine's refusal words stay on the chip (refusal-reason); the command "Kourier: Files with
// Location Data…" shows "Never send" as current (location-setting); pick "Ask each time" (the chip's words change at
// once); send again: the dialog is back and its hint line names the command; Don't Send. The pref ends at ask.
// Needs KOURIER_UPLOADS=1 and the fixtures in ../x4c-fixtures (the chat of the uploads: KOURIER_UPLOADS_CHAT).
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const out = process.argv[2];
if (out) fs.mkdirSync(out, { recursive: true });
process.env.KOURIER_CDP_PORT ||= "9451";
const A = "ws-a";
const T = "Sol Vireo";
const N = 15;
const FIX = path.resolve(here, "..", "..", "x4c-fixtures");
const RUN = path.resolve(here, "..", ".run");
const SOCK = path.join(RUN, "sock", "engine.sock");
const U = process.env.KOURIER_UPLOADS_CHAT || "Juno Kestrel";

const cdp = (...a) => execFileSync("node", [path.join(here, "cdp.mjs"), "--title", A, ...a], { encoding: "utf8", timeout: 60000 }).trim();
const json = (...a) => {
  const t = cdp(...a);
  return t && t !== "undefined" ? JSON.parse(t) : null;
};
const ev = (js) => json("eval", js);
let cur = T; // the chat tab the page helpers talk to
const wev = (expr) => json("weval", expr).find((x) => x.title?.includes(cur))?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (k) => cdp("key", k);
const step = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);
const shot = (name) => out && step(`shot ${cdp("shot", path.join(out, name))}`);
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
const QI = ".quick-input-widget";
const quickVisible = () => ev(`(() => { const w = document.querySelector('${QI}'); return !!w && getComputedStyle(w).display !== 'none'; })()`);
async function palette(text) {
  key("ctrl+shift+p");
  await until("palette", () => quickVisible());
  cdp("type", text);
  await sleep(700);
  key("Enter");
  await sleep(800);
}
async function openChat(name, mayBeEmpty = false) {
  key("ctrl+alt+k");
  await sleep(250);
  key("g");
  await until("quick pick", () => quickVisible());
  cdp("type", name.toLowerCase());
  await sleep(600);
  key("Enter");
  const was = cur;
  cur = name;
  try {
    await until(`tab ${name}`, () => wev(mayBeEmpty ? `!!doc.getElementById('text')` : `doc.querySelectorAll('#log > *').length > 0`), 40000);
  } finally {
    cur = was;
  }
  await sleep(1200);
}

// ---- page helpers (run in the chat tab's page; async work is parked on the window and polled)
const chips = () => wev(`[...doc.querySelectorAll('#strip .chip')].map(c => ({ id: c.dataset.id, name: c.querySelector('.cname')?.textContent, img: !!c.querySelector('.thumb img'), cb: c.querySelector('[data-role=asfile]')?.checked ?? null }))`) ?? [];
const chipCount = () => chips().length;
async function clearChips() {
  for (let i = 0; i < 20 && chipCount(); i++) {
    wev(`(doc.querySelector('#strip .chip .cx')?.click(), true)`);
    await sleep(500);
  }
  if (chipCount()) throw new Error("could not clear the strip");
}
/** Pastes a canvas PNG of w x h (noise: random pixels, so it stays big) into the composer; resolves once parked. */
function pastePng(w, h, noise) {
  wev(`(() => { const win = doc.defaultView; win.__pasted = []; if (!win.__pl) { win.__pl = true; win.addEventListener('message', (e) => { if (e.data && e.data.type === 'stripPasted') win.__pasted.push({ ok: e.data.ok, done: e.data.done, error: e.data.error }); }); }
    win.__pasteDone = false;
    (async () => { const c = doc.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d'); const im = g.createImageData(${w}, ${h});
      if (${noise}) { for (let o = 0; o < im.data.length; o += 65536) win.crypto.getRandomValues(im.data.subarray(o, Math.min(o + 65536, im.data.length))); for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255; }
      else { for (let i = 0; i < im.data.length; i += 4) { im.data[i] = (i >> 4) & 255; im.data[i + 1] = 90; im.data[i + 2] = 200; im.data[i + 3] = 255; } }
      g.putImageData(im, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const file = new win.File([blob], 'pasted.png', { type: 'image/png' });
      const dt = new win.DataTransfer(); dt.items.add(file);
      win.__pasteSize = blob.size;
      doc.getElementById('text').focus();
      doc.getElementById('text').dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      win.__pasteDone = true; })(); return true; })()`);
}
const pasteInfo = () => wev(`({ done: doc.defaultView.__pasteDone, size: doc.defaultView.__pasteSize, answers: doc.defaultView.__pasted })`);


// ---- C2 helpers
const KEYS = { folder: "ctrl+alt+j", located: "ctrl+alt+l", docs: "ctrl+alt+m" };
/** Writes the user keybinding that runs the hidden attach command with these paths, and presses it. */
async function attachByHook(which, paths) {
  const k = KEYS[which];
  fs.writeFileSync(path.join(RUN, "udd", "User", "keybindings.json"), JSON.stringify([{ key: k, command: "kourier.test.attachToChat", args: paths }]));
  await sleep(2500); // VS Code watches the file
  key(k);
}
const dialogOpen = (kind) => wev(`!!doc.querySelector('dialog.${kind}[open]')`);
const dialogText = (kind) => wev(`(() => { const d = doc.querySelector('dialog.${kind}'); return d ? { title: d.querySelector('h2')?.textContent ?? '', text: d.innerText, buttons: [...d.querySelectorAll('button')].map(b => ({ t: b.textContent, a: b.dataset.answer ?? null, dis: b.disabled, p: b.classList.contains('primary') })), names: [...d.querySelectorAll('.dnames li')].map(l => l.textContent) } : null; })()`);
const ownCount = () => wev(`doc.querySelectorAll('#log .msg.own').length`);
const composer = () => wev(`doc.getElementById('text').value`);
const setText = (t) => wev(`(() => { const e = doc.getElementById('text'); e.focus(); e.value = ${JSON.stringify(t)}; e.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); return true; })()`);
const fileUri = (p) => "file://" + p;
/** Layout of a visible dialog: inside the frame, no overflow. */
const dialogLayout = (kind) => wev(`(() => { const d = doc.querySelector('dialog.${kind}'); const r = d.getBoundingClientRect(); const w = doc.defaultView.innerWidth, h = doc.defaultView.innerHeight; return { inside: r.left >= 0 && r.top >= 0 && r.right <= w && r.bottom <= h, over: d.scrollWidth > d.clientWidth + 1, w: Math.round(r.width), h: Math.round(r.height) }; })()`);

// ---- cases
const results = [];
// KOURIER_ONLY="13,14": run only these cases (the reversal and mutant proofs); the final proof runs all
const ONLY = process.env.KOURIER_ONLY ? process.env.KOURIER_ONLY.split(",").map(Number) : null;
async function run(n, name, fn) {
  if (ONLY && !ONLY.includes(n)) return;
  try {
    await fn();
    results.push(true);
    console.log(`ok ${n}/${N} ${name}`);
  } catch (e) {
    results.push(false);
    console.log(`FAIL ${n}/${N} ${name}: ${e.message}`);
    try {
      shot(`fail-${n}.png`);
    } catch {
      // no picture
    }
  }
}
const assert = (c, m) => {
  if (!c) throw new Error(m);
};

await until("window A", () => cdp("windows").includes(A), 120000);
await until("chat list", () => ev(`document.querySelectorAll('.monaco-list-row').length > 0`), 60000);
await sleep(20000);
await openChat(T);
await clearChips();

await run(1, "paste a picture: a chip with a preview", async () => {
  pastePng(64, 64, false);
  const c = await until("chip with preview", () => chips().find((x) => x.img), 30000);
  assert(c.name, "chip has no name");
  const w = wev(`(() => { const i = doc.querySelector('#strip .chip .thumb img'); return { src: i.src.slice(0, 15), nw: i.naturalWidth }; })()`);
  assert(w.src.startsWith("data:image/") && w.nw > 0, JSON.stringify(w));
  shot("c1-pasted-picture.png");
});

await run(2, "paste over 4 MiB: chunks, then a chip", async () => {
  await clearChips();
  pastePng(1300, 1300, true);
  await until("paste parked", () => pasteInfo()?.done, 30000);
  const size = pasteInfo().size;
  assert(size > 4 * 1024 * 1024, `the PNG is only ${size} bytes`);
  const c = await until("chip", () => chipCount() === 1 && chips()[0], 90000);
  const a = pasteInfo().answers;
  const want = Math.ceil(size / (4 * 1024 * 1024));
  assert(a.length === want && a.every((x) => x.ok) && a[a.length - 1].done && a.slice(0, -1).every((x) => !x.done), `size ${size}, answers ${JSON.stringify(a)}`);
  assert(c.name, "no name");
  shot("c2-pasted-big.png");
});

await run(3, "attach two files by the command: two chips", async () => {
  await clearChips();
  await palette("Kourier: Attach File");
  const cs = await until("two chips", () => chipCount() === 2 && chips(), 30000);
  const names = cs.map((c) => c.name).sort();
  assert(names.join() === "notes-one.txt,notes-two.md", names.join());
  shot("c3-attached-two.png");
  shot("strip-chips.png");
});

await run(4, "Send as file toggle; Space keeps the focus on that checkbox (F10)", async () => {
  await clearChips();
  pastePng(64, 64, false);
  await until("chip", () => chips().find((x) => x.img && x.cb !== null), 30000);
  assert(chips()[0].cb === false, "starts ticked");
  cdp("wclick", cur, '#strip .chip [data-role="asfile"]');
  await until("ticked", () => chips()[0]?.cb === true, 15000);
  // the chip may be redrawn: focus must sit on its checkbox now (the click focused it)
  const id = chips()[0].id;
  const focused = () => wev(`(() => { const a = doc.activeElement; return !!a && a.dataset.role === 'asfile' && a.closest('.chip')?.dataset.id === ${JSON.stringify(id)}; })()`);
  assert(focused(), "the checkbox lost the focus after the click");
  key(" ");
  await until("unticked by Space", () => chips()[0]?.cb === false, 15000);
  await sleep(1200); // the next state
  assert(focused(), "focus left the checkbox after Space and the next state");
  key(" ");
  await until("ticked by Space", () => chips()[0]?.cb === true, 15000);
  await sleep(1200);
  assert(focused(), "focus left the checkbox after the second Space");
  shot("c4-as-file.png");
  shot("send-as-file.png");
});

await run(5, "x on a chip and Delete on a focused chip remove it", async () => {
  await clearChips();
  await palette("Kourier: Attach File");
  await until("two chips", () => chipCount() === 2, 30000);
  cdp("wclick", cur, '#strip .chip .cx');
  await until("one chip", () => chipCount() === 1, 15000);
  const left = chips()[0].id;
  wev(`(doc.querySelector('#strip .chip').focus(), true)`);
  await sleep(300);
  const onChip = wev(`doc.activeElement?.classList.contains('chip') && doc.activeElement.dataset.id === ${JSON.stringify(left)}`);
  assert(onChip, "the chip did not take the focus");
  key("Delete");
  await until("no chip", () => chipCount() === 0, 15000);
  // the lead's fix 1: the x taken by the KEYBOARD hands the focus to the neighbour chip, then to the text box
  await palette("Kourier: Attach File");
  await until("two chips again", () => chipCount() === 2, 30000);
  const ids = chips().map((c) => c.id);
  wev(`(doc.querySelector('#strip .chip .cx').focus(), true)`);
  await sleep(300);
  key("Enter");
  await until("one chip", () => chipCount() === 1, 15000);
  await sleep(800);
  const onRest = wev(`doc.activeElement?.classList.contains('chip') && doc.activeElement.dataset.id === ${JSON.stringify(ids[1])}`);
  assert(onRest, "after Enter on the first x the focus is not on the remaining chip: " + wev(`doc.activeElement?.tagName + '.' + doc.activeElement?.className`));
  wev(`(doc.querySelector('#strip .chip .cx').focus(), true)`);
  await sleep(300);
  key("Enter");
  await until("no chip", () => chipCount() === 0, 15000);
  await sleep(800);
  assert(wev(`doc.activeElement?.id === 'text'`), "after the last chip the focus is not in the text box: " + wev(`doc.activeElement?.tagName + '.' + doc.activeElement?.className`));
  // a removal by MOUSE: the click moves the focus into the chip it removes, the text box gets it back
  await palette("Kourier: Attach File");
  await until("two chips for the mouse", () => chipCount() === 2, 30000);
  wev(`(doc.getElementById('text').focus(), true)`);
  cdp("wclick", cur, '#strip .chip .cx');
  await until("one chip by mouse", () => chipCount() === 1, 15000);
  await sleep(800);
  assert(wev(`doc.activeElement?.id === 'text'`), "after a removal by mouse the focus is not in the text box: " + wev(`doc.activeElement?.tagName + '.' + doc.activeElement?.className`));
});

await run(6, "a send with a Markdown caption: in the timeline, composer empty", async () => {
  await clearChips();
  await palette("Kourier: Attach File");
  await until("two chips", () => chipCount() === 2, 30000);
  const before = wev(`doc.querySelectorAll('#log .msg.own').length`);
  wev(`(() => { const t = doc.getElementById('text'); t.focus(); t.value = '**bold** and \`code\`'; t.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); return true; })()`);
  await sleep(600);
  cdp("wclick", cur, "#send");
  await until("two more own messages or one with files", () => wev(`doc.querySelectorAll('#log .msg.own').length`) > before, 40000);
  await until("composer empty and no chips", () => wev(`doc.getElementById('text').value === ''`) && chipCount() === 0, 30000);
  const m = wev(`(() => { const all = [...doc.querySelectorAll('#log .msg.own')]; const m = all.slice(${before}).map(e => ({ text: e.textContent, strong: e.querySelector('.text b')?.textContent ?? null, code: e.querySelector('code')?.textContent ?? null, html: e.innerHTML.slice(0, 600) })); return m; })()`);
  step(JSON.stringify(m));
  assert(m.some((x) => x.strong === "bold" && x.code === "code"), "no message with bold and code: " + JSON.stringify(m));
  assert(m.some((x) => /notes-one\.txt/.test(x.text)) && m.some((x) => /notes-two\.md/.test(x.text)), "the files are not in the timeline: " + JSON.stringify(m));
  shot("c6-sent.png");
});



await run(7, "Send as Attachment of a folder: folder dialog, one archive, one chip", async () => {
  await openChat(T);
  await clearChips();
  await attachByHook("folder", [path.join(FIX, "folder")]);
  await until("folder dialog", () => dialogOpen("folder"), 30000);
  await sleep(500);
  const d = dialogText("folder");
  step(JSON.stringify(d));
  assert(d.title && d.text.length > 20, "the dialog has no words from the engine");
  const zip = d.buttons.find((b) => b.a === "zip");
  assert(zip && !zip.dis && /\.zip/i.test(zip.t), "no enabled zip button: " + JSON.stringify(d.buttons));
  assert(d.buttons.some((b) => b.a === "add") && d.buttons.some((b) => b.a === "cancel"), "add/cancel missing");
  const lay = dialogLayout("folder");
  assert(lay.inside && !lay.over, JSON.stringify(lay));
  shot("folder-dialog.png");
  cdp("wclick", cur, 'dialog.folder [data-answer="zip"]');
  await until("dialog closed", () => !dialogOpen("folder"), 15000);
  const cs = await until("one archive chip", () => chipCount() === 1 && chips(), 30000);
  assert(/folder/i.test(cs[0].name), "chip name: " + cs[0].name);
  step("archive chip: " + cs[0].name);
  await sleep(3000);
  assert(chipCount() === 1 && !dialogOpen("folder"), "the strip or the dialog changed afterwards");
});

await run(8, "located picture under Ask each time: location dialog, Don't Send, Send with Location, no second dialog", async () => {
  await clearChips();
  await attachByHook("located", [path.join(FIX, "located.jpg")]);
  const c = await until("chip of the located picture", () => chips().find((x) => /located/.test(x.name ?? "")), 30000);
  assert(c, "no chip");
  // a located picture only asks when it goes as a file (the networks clean stills otherwise)
  cdp("wclick", cur, '#strip .chip [data-role="asfile"]');
  await until("sent as file ticked", () => chips()[0]?.cb === true, 15000);
  const before = ownCount();
  setText("here I am");
  await sleep(700);
  cdp("wclick", cur, "#send");
  await until("location dialog", () => dialogOpen("location"), 30000);
  await sleep(500);
  const d = dialogText("location");
  step(JSON.stringify(d));
  assert(d.title && d.text.length > 20, "no words from the engine");
  assert(d.names.some((n) => /located/.test(n)), "the dialog does not name the picture: " + JSON.stringify(d.names));
  assert(d.buttons.length >= 2, "buttons: " + JSON.stringify(d.buttons));
  const lay = dialogLayout("location");
  assert(lay.inside && !lay.over, JSON.stringify(lay));
  shot("location-dialog.png");
  const hold = d.buttons.find((b) => b.t !== "" && !b.p);
  const send = d.buttons.find((b) => b.p);
  assert(hold && send, "no primary / other button");
  step(`buttons: send="${send.t}" hold="${hold.t}"`);
  // Don't Send
  cdp("wclick", cur, `dialog.location .dfoot button:not(.primary)`);
  await until("dialog closed", () => !dialogOpen("location"), 15000);
  await sleep(2500);
  assert(!dialogOpen("location"), "the dialog came back after Don't Send");
  assert(chipCount() === 1 && ownCount() === before && composer() === "here I am", `held: chips ${chipCount()}, own ${ownCount()}, text "${composer()}"`);
  // again, Send with Location
  cdp("wclick", cur, "#send");
  await until("location dialog again", () => dialogOpen("location"), 30000);
  await sleep(500);
  cdp("wclick", cur, `dialog.location .dfoot button.primary`);
  await until("sent", () => ownCount() > before, 40000);
  await until("composer cleared and chips gone", () => composer() === "" && chipCount() === 0, 30000);
  // N1: watch several seconds: the dialog must not open again
  let reopened = false;
  for (let i = 0; i < 16; i++) {
    if (dialogOpen("location")) reopened = true;
    await sleep(500);
  }
  assert(!reopened, "the location dialog opened again after the send");
  assert(composer() === "" && chipCount() === 0, "the composer or strip refilled");
});

await run(9, "upload bar of a sent file and its x (Cancel sending)", async () => {
  await openChat(U, true);
  cur = U;
  try {
  await clearChips();
  await attachByHook("docs", [path.join(FIX, "docs", "notes-one.txt")]);
  await until("chip", () => chipCount() === 1, 30000);
  cdp("wclick", U, "#send");
  await until("a message with an upload bar", () => wev(`!!doc.querySelector('#log .mstate progress')`), 40000);
  const bar = wev(`(() => { const b = doc.querySelector('#log .mstate'); const x = b.querySelector('button'); return { label: b.querySelector('.plabel')?.textContent, has: !!b.querySelector('progress'), xt: x?.textContent ?? null, title: x?.title ?? null, n: doc.querySelectorAll('#log .mstate progress').length }; })()`);
  step(JSON.stringify(bar));
  assert(bar.has && bar.xt === "✕" && bar.title === "Cancel sending", JSON.stringify(bar));
  shot("upload-bar.png");
  cdp("wclick", U, `#log .mstate button[title="Cancel sending"]`);
  await until("the bar is gone", () => wev(`doc.querySelectorAll('#log .mstate progress').length`) < bar.n, 30000);
  step("after cancel: " + JSON.stringify(wev(`[...doc.querySelectorAll('#log .msg.own')].slice(-2).map(e => e.textContent.slice(0, 80))`)));
  } finally {
    cur = T;
  }
});

await run(10, "synthetic drops: VS Code URI list, File objects, dragenter prevented", async () => {
  await openChat(T);
  await clearChips();
  const uris = [path.join(FIX, "docs", "notes-one.txt"), path.join(FIX, "docs", "notes-two.md"), path.join(FIX, "plain", "plain.jpg")].map(fileUri);
  const enter = wev(`(() => { const win = doc.defaultView; const dt = new win.DataTransfer();
    dt.setData('application/vnd.code.uri-list', ${JSON.stringify(uris.join("\r\n"))}); dt.setData('text/uri-list', ${JSON.stringify(uris[0])});
    win.__dt = dt; const t = doc.getElementById('text');
    const e1 = new win.DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }); t.dispatchEvent(e1);
    const e2 = new win.DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }); t.dispatchEvent(e2);
    const z = doc.querySelector('.dropzone');
    return { types: [...dt.types], enterPrevented: e1.defaultPrevented, overPrevented: e2.defaultPrevented, zoneShown: !!z && !z.hidden, zoneText: z?.textContent }; })()`);
  step(JSON.stringify(enter));
  assert(enter.enterPrevented && enter.overPrevented, "dragenter/dragover not prevented: " + JSON.stringify(enter));
  assert(enter.zoneShown && enter.zoneText, "no drop overlay: " + JSON.stringify(enter));
  await sleep(500);
  shot("drop-overlay.png");
  wev(`(() => { const win = doc.defaultView; doc.getElementById('text').dispatchEvent(new win.DragEvent('drop', { dataTransfer: win.__dt, bubbles: true, cancelable: true })); return true; })()`);
  const cs = await until("3 chips", () => chipCount() === 3 && chips(), 30000);
  assert(cs.map((c) => c.name).sort().join() === "notes-one.txt,notes-two.md,plain.jpg", cs.map((c) => c.name).join());
  assert(wev(`doc.querySelector('.dropzone').hidden`), "overlay stays after the drop");
  await clearChips();
  // File objects only: the bytes path
  const f = wev(`(() => { const win = doc.defaultView; const dt = new win.DataTransfer(); dt.items.add(new win.File(['hello bytes'], 'dropped.txt', { type: 'text/plain' }));
    const t = doc.getElementById('text'); const e1 = new win.DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }); t.dispatchEvent(e1);
    t.dispatchEvent(new win.DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    t.dispatchEvent(new win.DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return { types: [...dt.types], prevented: e1.defaultPrevented }; })()`);
  step(JSON.stringify(f));
  assert(f.prevented, "dragenter of Files not prevented");
  const c2 = await until("a chip from the bytes", () => chipCount() === 1 && chips(), 30000);
  assert(c2[0].name === "dropped.txt", "chip name: " + c2[0].name);
});

await run(11, "hide/show and a webview reload keep the strip", async () => {
  await clearChips();
  await attachByHook("docs", [path.join(FIX, "docs", "notes-one.txt"), path.join(FIX, "docs", "notes-two.md")]);
  await until("two chips", () => chipCount() === 2, 30000);
  const names = () => chips().map((c) => c.name).sort().join();
  const want = names();
  assert(want === "notes-one.txt,notes-two.md", want);
  wev(`(doc.defaultView.__marker = 7, true)`);
  // hide: another editor in front
  key("ctrl+p");
  await until("quick open", () => quickVisible());
  cdp("type", "main.rs");
  await sleep(700);
  key("Enter");
  await sleep(1500);
  await openChat(T);
  await until("chips after show", () => chipCount() === 2, 30000);
  const kept = wev(`doc.defaultView.__marker === 7`);
  step(`after hide/show: ${names()}; page kept alive: ${kept}`);
  assert(names() === want, "after hide/show: " + names());
  // a real reload of the webviews
  await palette("Developer: Reload Webviews");
  await sleep(3000);
  await until("tab again", () => wev(`doc.querySelectorAll('#log > *').length > 0`), 60000);
  await until("chips after the reload", () => chipCount() === 2, 40000);
  const gone = wev(`doc.defaultView.__marker === undefined`);
  step(`after Reload Webviews: ${names()}; page was really reloaded: ${gone}`);
  assert(names() === want, "after reload: " + names());
  assert(gone, "the webview was not reloaded (marker survived), so the reload case proves nothing");
  shot("strip-after-reload.png");
});

await run(12, "an engine restart clears the chips (F4)", async () => {
  const engine = () => {
    for (const pid of fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
      try {
        const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
        if (path.basename(cmd[0] ?? "") === "kourier-engine" && cmd.includes(SOCK)) return { pid: Number(pid), start: fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ")[19] };
      } catch {
        // gone
      }
    }
    return null;
  };
  assert(chipCount() === 2, "start state: two chips, got " + chipCount());
  const e0 = engine();
  assert(e0, "no engine process for the run's socket");
  step(`engine ${e0.pid}: terminating it (found by its socket path in /proc)`);
  process.kill(e0.pid, "SIGTERM");
  await until("the tab says not connected", () => /Not connected/.test(wev(`doc.body.innerText`) ?? ""), 30000);
  await palette("Kourier: Reconnect");
  const e1 = await until("a new engine", () => { const e = engine(); return e && (e.pid !== e0.pid || e.start !== e0.start) && e; }, 90000);
  step(`new engine ${e1.pid}`);
  await until("strip cleared", () => chipCount() === 0, 60000);
  const st = wev(`({ strip: doc.getElementById('strip').hidden, notice: doc.querySelector('#strip .snotice')?.textContent ?? '' })`);
  step(JSON.stringify(st));
  assert(st.strip, "the strip is still shown");
});

// ---- the lead's fix 3: the timeline's end
const logBox = () => wev(`(() => { const l = doc.getElementById('log'); const last = l.lastElementChild; const lr = l.getBoundingClientRect(); const r = last.getBoundingClientRect(); return { top: l.scrollTop, h: l.scrollHeight, c: l.clientHeight, lastBottom: Math.round(r.bottom), logBottom: Math.round(lr.bottom) }; })()`);
const attachNow = async (n) => { await palette("Kourier: Attach File"); await until(`${n} chips`, () => chipCount() === n, 30000); await sleep(800); };

await run(13, "a timeline at its end stays at its end when the strip appears, and an own send is seen", async () => {
  await openChat(T);
  await clearChips();
  await sleep(800);
  wev(`(() => { const l = doc.getElementById('log'); l.scrollTop = l.scrollHeight; return true; })()`);
  await sleep(800);
  const b0 = logBox();
  assert(b0.h > b0.c + 100, "the timeline is too short to scroll: " + JSON.stringify(b0));
  await attachNow(2);
  const b1 = logBox();
  step(JSON.stringify([b0, b1]));
  assert(b1.c < b0.c, "the strip did not shorten the timeline: " + JSON.stringify(b1));
  assert(b1.lastBottom <= b1.logBottom + 1, "the newest row slid under the edge: " + JSON.stringify(b1));
  shot("strip-chips.png");
  const before = ownCount();
  setText("end check");
  await sleep(400);
  cdp("wclick", cur, "#send");
  await until("own send", () => ownCount() > before, 40000);
  await until("chips gone", () => chipCount() === 0, 30000);
  await sleep(1500);
  const b2 = logBox();
  step(JSON.stringify(b2));
  assert(b2.lastBottom <= b2.logBottom + 1, "the own send is not seen at the end: " + JSON.stringify(b2));
});

await run(14, "a timeline scrolled up stays where it is when the strip appears", async () => {
  await clearChips();
  await sleep(800);
  wev(`(() => { const l = doc.getElementById('log'); l.scrollTop = Math.max(0, l.scrollTop - 600); return true; })()`);
  await sleep(800);
  const b0 = logBox();
  assert(b0.top > 50, "scrolled to the very top, nothing to prove: " + JSON.stringify(b0));
  await attachNow(2);
  const b1 = logBox();
  step(JSON.stringify([b0, b1]));
  assert(b1.top === b0.top, "scrollTop moved: " + JSON.stringify([b0, b1]));
  await clearChips();
});

await run(15, "the remembered location choice is seen and changed from the palette", async () => {
  await clearChips();
  await attachByHook("located", [path.join(FIX, "located.jpg")]);
  await until("chip of the located picture", () => chips().find((x) => /located/.test(x.name ?? "")), 30000);
  cdp("wclick", cur, '#strip .chip [data-role="asfile"]');
  await until("sent as file ticked", () => chips()[0]?.cb === true, 15000);
  const before = ownCount();
  setText("one more");
  await sleep(700);
  cdp("wclick", cur, "#send");
  await until("location dialog", () => dialogOpen("location"), 30000);
  await sleep(500);
  cdp("wclick", cur, "dialog.location .remember input");
  await sleep(300);
  assert(wev(`doc.querySelector('dialog.location .remember input').checked`) === true, "Remember my choice is not ticked");
  cdp("wclick", cur, "dialog.location .dfoot button:not(.primary)");
  await until("dialog closed", () => !dialogOpen("location"), 15000);
  await until("the chip says why it stays", () => /Settings/.test(wev(`doc.querySelector('#strip .chip .creason')?.textContent ?? ''`) ?? ""), 15000);
  // send again: no dialog, the file stays with the engine's refusal words
  cdp("wclick", cur, "#send");
  await sleep(3000);
  assert(!dialogOpen("location"), "the dialog came back under Never send");
  const reason = wev(`doc.querySelector('#strip .chip .creason')?.textContent ?? ''`);
  step("refusal: " + reason);
  assert(chipCount() === 1 && ownCount() === before && /Not sent/.test(reason), `kept: chips ${chipCount()}, own ${ownCount()}, reason "${reason}"`);
  shot("refusal-reason.png");
  // the command shows the standing choice
  await palette("Kourier: Files with Location Data");
  const title = () => ev(`document.querySelector('${QI} .quick-input-title')?.textContent ?? ''`);
  await until("the setting's quick pick", () => title() === "Files with location data");
  await sleep(600);
  const rows = ev(`[...document.querySelectorAll('${QI} .monaco-list-row')].map(r => ({ text: r.innerText.replace(/\\s+/g, ' ').trim(), focused: r.classList.contains('focused') }))`);
  step(JSON.stringify(rows));
  assert(rows.length === 3, "rows: " + JSON.stringify(rows));
  const cur3 = rows.find((r) => /Never send/.test(r.text));
  assert(cur3 && /Current/.test(cur3.text) && cur3.focused, "Never send is not the current, active row: " + JSON.stringify(rows));
  assert(rows.filter((r) => /Current/.test(r.text)).length === 1, "more than one Current: " + JSON.stringify(rows));
  shot("location-setting.png");
  cdp("type", "Ask each");
  await sleep(700);
  key("Enter");
  await until("the picker closed", () => !quickVisible(), 15000);
  // the strip's words follow the new value at once (published again by the engine)
  await until("the chip's words say Send asks again", () => /asks again/.test(wev(`doc.querySelector('#strip .chip .creason')?.textContent ?? ''`) ?? ""), 15000);
  cdp("wclick", cur, "#send");
  await until("location dialog again", () => dialogOpen("location"), 30000);
  await sleep(500);
  const d = dialogText("location");
  assert(d.text.includes('You can change this with "Kourier: Files with Location Data\u2026".'), "the hint line: " + d.text);
  assert(!/in Settings/.test(d.text), "the engine's Settings hint is shown: " + d.text);
  shot("location-dialog-hint.png");
  cdp("wclick", cur, "dialog.location .dfoot button:not(.primary)");
  await until("dialog closed", () => !dialogOpen("location"), 15000);
  assert(chipCount() === 1 && ownCount() === before, "the held file went");
  await clearChips();
});

const failed = results.filter((r) => !r).length;
console.log(`${results.length - failed}/${ONLY ? results.length : N} cases ok`);
process.exit(failed ? 1 : 0);
