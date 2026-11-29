#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Drives a VS Code window of run-hidden.sh over the Chrome DevTools Protocol (Node >= 22).
//   node scripts/cdp.mjs [--port 9431] [--title ws-a] <command> ...
//     windows                     the windows' titles
//     shot <png>                  screenshot of the window
//     eval <js>                   evaluate in the workbench, print the JSON result
//     wait <js> [ms]              poll until the workbench expression is truthy
//     click <x> <y> | type <text> | key <Enter|ctrl+p|...>
//     weval <js>                  evaluate in each chat tab's page (`doc` is its document) of this
//                                 window, print [{title, value}]
//     wwait <title> <js> [ms]     poll until that chat tab's expression is truthy
//     wclick <title> <selector>   click the middle of the last element matching <selector> in that chat
//                                 tab (the tab must be in front)
// A chat tab is named by a part of its header title, the viewer tab by "Viewer: <file name>", the Link tab by "Link: <heading>" ("" = any).
const args = process.argv.slice(2);
let port = Number(process.env.KOURIER_CDP_PORT || 9431);
let title = "";
for (;;) {
  if (args[0] === "--port") port = Number(args.splice(0, 2)[1]);
  else if (args[0] === "--title") title = args.splice(0, 2)[1];
  else break;
}
const [cmd, ...rest] = args;

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const pages = targets.filter((t) => t.type === "page" && /workbench\.html/.test(t.url));
if (cmd === "windows") {
  console.log(JSON.stringify(pages.map((p) => p.title)));
  process.exit(0);
}
const page = pages.find((p) => p.title.includes(title));
if (!page) {
  console.error("no window", JSON.stringify(pages.map((p) => p.title)));
  process.exit(2);
}

async function open(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.error) throw new Error(r.error.message);
    if (r.result?.exceptionDetails) {
      throw new Error(r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails));
    }
    return r.result?.result?.value;
  };
  return { ws, send, evaluate };
}

const main = await open(page);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The webview frames of this window: targets of their own (out-of-process frames). */
function webviewTargets(all) {
  return all.filter(
    (t) => t.type === "iframe" && t.url.startsWith("vscode-webview://") && (!t.parentId || t.parentId === page.id),
  );
}

// A chat tab is named by its header's title, the Link tab by "Link: " and its page's heading.
const IN_DOC = (expr) =>
  `(() => { const f = document.getElementById('active-frame'); const doc = f && f.contentDocument;` +
  ` if (!doc) return { skip: true }; const chat = doc.getElementById('log'); const link = doc.getElementById('page'); const viewer = doc.getElementById('stage');` +
  ` if (!chat && !link && !viewer) return { skip: true };` +
  ` const title = chat ? doc.getElementById('title').textContent : viewer ? 'Viewer: ' + (doc.getElementById('name')?.textContent ?? '') : 'Link: ' + (doc.querySelector('#page .title')?.textContent ?? '');` +
  ` return { title, value: (${expr}) }; })()`;

async function chatTabs(expr) {
  const all = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const out = [];
  for (const t of webviewTargets(all)) {
    // A hidden tab's frame can stay silent: skip it after a few seconds.
    const c = await Promise.race([open(t), sleep(4000).then(() => null)]).catch(() => null);
    if (!c) continue;
    try {
      const r = await Promise.race([c.evaluate(IN_DOC(expr)), sleep(4000).then(() => { throw new Error("no answer"); })]);
      if (r && !r.skip) out.push({ ...r, url: t.url });
    } catch (e) {
      out.push({ error: String(e), url: t.url });
    } finally {
      c.ws.close();
    }
  }
  return out;
}

/** A key with modifiers: `Enter`, `ctrl+p`, `shift+Enter`. */
async function key(chord) {
  const parts = chord.split("+");
  const k = parts.pop();
  const modifiers = parts.reduce((a, m) => a | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 })[m], 0);
  const codes = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, Tab: 9, Backspace: 8, Home: 36, End: 35 };
  const vk = codes[k] ?? k.toUpperCase().charCodeAt(0);
  const code = k.length === 1 ? "Key" + k.toUpperCase() : k;
  const text = k === "Enter" && !modifiers ? "\r" : undefined;
  await main.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, modifiers, windowsVirtualKeyCode: vk });
  if (text) await main.send("Input.dispatchKeyEvent", { type: "char", key: k, code, modifiers, text });
  await main.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers, windowsVirtualKeyCode: vk });
}

async function click(x, y) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await main.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 1, clickCount: 1 });
  }
}

const fs = await import("node:fs");
try {
  if (cmd === "shot") {
    const r = await main.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(rest[0], Buffer.from(r.result.data, "base64"));
    console.log(rest[0]);
  } else if (cmd === "eval") {
    console.log(JSON.stringify(await main.evaluate(rest[0]), null, 1));
  } else if (cmd === "wait") {
    const deadline = Date.now() + Number(rest[1] ?? 20000);
    for (;;) {
      if (await main.evaluate(rest[0])) break;
      if (Date.now() > deadline) throw new Error("timeout: " + rest[0]);
      await sleep(250);
    }
    console.log("ok");
  } else if (cmd === "click") {
    await click(Number(rest[0]), Number(rest[1]));
    console.log("clicked", rest[0], rest[1]);
  } else if (cmd === "type") {
    await main.send("Input.insertText", { text: rest[0] });
  } else if (cmd === "key") {
    await key(rest[0]);
  } else if (cmd === "weval") {
    console.log(JSON.stringify(await chatTabs(rest[0]), null, 1));
  } else if (cmd === "wwait") {
    const [want, expr, ms] = rest;
    const deadline = Date.now() + Number(ms ?? 20000);
    for (;;) {
      const tabs = await chatTabs(expr);
      const hit = tabs.find((t) => t.title?.includes(want) && t.value);
      if (hit) {
        console.log(JSON.stringify(hit.value));
        break;
      }
      if (Date.now() > deadline) throw new Error(`timeout: ${want}: ${expr} (${JSON.stringify(tabs)})`);
      await sleep(400);
    }
  } else if (cmd === "wclick" || cmd === "whover") {
    // whover: the pointer moves onto the element (no press), e.g. to show a row's hover state in a picture
    const [want, selector] = rest;
    const sel = JSON.stringify(selector);
    const tabs = await chatTabs(
      `(() => { const all = doc.querySelectorAll(${sel}); const e = all[all.length - 1]; if (!e) return null;` +
        ` e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect();` +
        ` const a = document.getElementById('active-frame').getBoundingClientRect();` +
        ` return { x: a.left + r.left + r.width / 2, y: a.top + r.top + r.height / 2 }; })()`,
    );
    const tab = tabs.find((t) => t.title?.includes(want) && t.value);
    if (!tab) throw new Error(`no visible ${selector} in a tab "${want}": ${JSON.stringify(tabs)}`);
    const id = new URL(tab.url).searchParams.get("id");
    const frame = await main.evaluate(
      `(() => { for (const f of document.querySelectorAll('iframe')) {` +
        ` if (!f.src.includes(${JSON.stringify(id)})) continue; const r = f.getBoundingClientRect();` +
        ` if (r.width && r.height) return { x: r.left, y: r.top }; } return null; })()`,
    );
    if (!frame) throw new Error(`the tab "${want}" is not visible`);
    const x = frame.x + tab.value.x;
    const y = frame.y + tab.value.y;
    if (cmd === "whover") {
      await main.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
      console.log("hovered", Math.round(x), Math.round(y));
    } else {
      await click(x, y);
      console.log("clicked", Math.round(x), Math.round(y));
    }
  } else {
    console.error("unknown command; see the head of this file");
    process.exit(2);
  }
} finally {
  main.ws.close();
}
