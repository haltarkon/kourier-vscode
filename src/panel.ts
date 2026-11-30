// SPDX-License-Identifier: AGPL-3.0-only
// A chat in an editor tab: a webview with the timeline (kept by the engine's diffs), the
// header and a composer. The webview draws with VS Code's theme variables only, under a strict
// Content-Security-Policy; everything it may do goes through messages handled here.

import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { Avatars } from "./avatars";
import { codiconFile, mediaRoots, type MediaService } from "./mediahost";
import { attachmentFact, Outbox } from "./media";
import { MEDIA_TYPES, PanelMedia, type MediaFromWebview } from "./panelmedia";
import * as fs from "node:fs";
import type { Client } from "./client";
import { applyOps } from "./diff";
import type { Highlighter } from "./highlight";
import { deleteChoices, deleteQuestion, messageText, reactionPicks } from "./messages";
import { RpcError } from "./rpc";
import { pickPaths } from "./attach";
import { PanelStrip, STRIP_TYPES, type StripFromWebview } from "./panelstrip";
import type { ChatTree } from "./tree";
import { ErrorCode, type ChatDiff, type ChatHeader, type MessageActions, type MessageRow, type Paging } from "./wire";

/** What the webview may ask (`media/chat.js` sends these). */
type FromWebview =
  | { type: "ready" }
  | { type: "send"; text: string; replyTo: number | null }
  | { type: "editSend"; message: number; text: string; offer: number | null; hiddenLost?: boolean }
  | { type: "edit"; message: number | null }
  | { type: "react"; message: number; emoji: string; remove: boolean }
  | { type: "selection"; message: number | null }
  | { type: "copyMessage"; message: number }
  | { type: "deleteAsk"; message: number }
  | { type: "openUntitled"; code: string; lang: string }
  | { type: "older" }
  | { type: "copy"; text: string }
  | { type: "insert"; text: string }
  | { type: "link"; url: string }
  | { type: "avatar"; key: string }
  | MediaFromWebview
  | StripFromWebview;

/** Only web links open, and only after the person said so. */
export function openableLink(url: string): vscode.Uri | undefined {
  let u: vscode.Uri;
  try {
    u = vscode.Uri.parse(url, true);
  } catch {
    return undefined;
  }
  return u.scheme === "https" || u.scheme === "http" ? u : undefined;
}

/**
 * A code block put where `sel` is: lines of their own when it lands at an empty selection at a
 * line's start (else the next line would be glued to its last line), as typed otherwise.
 */
export function blockAt(doc: vscode.TextDocument, sel: vscode.Selection, code: string): string {
  if (!sel.isEmpty || sel.active.character !== 0 || code.endsWith("\n")) return code;
  if (doc.lineAt(sel.active.line).text.length === 0) return code;
  return code + (doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n");
}

export interface PanelHost {
  client(): Client | undefined;
  avatars: Avatars;
  tree: ChatTree;
  extensionUri: vscode.Uri;
  /** The text editor that had the focus last (a webview takes it away). */
  lastEditor(): vscode.TextEditor | undefined;
  /** A panel's view state changed (focus report, read marks, context keys). */
  viewStateChanged(): void;
  /** The selected message of a panel changed (context keys). */
  contextsChanged(): void;
  highlighter: Highlighter;
  media: MediaService;
  /** The viewer tab of a chat (one per chat, reused) shows attachment `att`. */
  openViewer(chat: number, att: number): void;
  log(line: string): void;
  /** Bumped at every reattach to an engine that may be another profile (the page drops its caches). */
  epoch: number;
}

/**
 * A chat tab. Its webview is not kept while the tab is hidden (each costs about 100 MB): the
 * panel keeps the chat's rows from the engine's diffs, and a tab shown again gets them whole
 * (`init`); the page keeps the composer's draft in its webview state.
 */
/** The most answers kept for a page that is not ready. */
export const MAX_QUEUED = 64;

export class ChatPanel {
  readonly panel: vscode.WebviewPanel;
  readonly media: PanelMedia;
  readonly strip: PanelStrip;
  /** The page said `ready` and has not been hidden since. */
  private ready = false;
  private loaded = false;
  /**
   * What came while `chat.open` was answered: the engine writes the answer and the events after
   * it back to back, so they can be handed out before `load` goes on; it applies them on top.
   */
  private early?: { diffs: ChatDiff[]; header?: ChatHeader | null };
  private rows: MessageRow[] = [];
  private header: ChatHeader | null = null;
  private paging: Paging = { hasOlder: false, hasNewer: false, loading: false };
  private closedReason?: string;
  /** Answers for a page that is not ready (state is sent whole at `ready`). */
  private readonly outbox = new Outbox(MAX_QUEUED);
  private loadingOlder = false;
  private disposed = false;
  /** Set by `dispose(true)`: the close of this tab says nothing to the engine. */
  private silent = false;
  /** The message the page has selected (the page tells; its actions come from our rows). */
  selected: number | null = null;

  constructor(
    readonly chat: number,
    private readonly host: PanelHost,
    onDispose: () => void,
    column: vscode.ViewColumn = vscode.ViewColumn.Active,
  ) {
    const row = host.client()?.chat(chat);
    this.panel = vscode.window.createWebviewPanel(
      "kourier.chat",
      row?.title || "Chat",
      { viewColumn: column, preserveFocus: false },
      {
        enableScripts: true,
        localResourceRoots: mediaRoots(host.extensionUri, host.client()),
      },
    );
    this.media = new PanelMedia(chat, {
      service: host.media,
      client: () => host.client(),
      post: (m) => this.post(m),
      webviewUri: (file) => this.panel.webview.asWebviewUri(vscode.Uri.file(file)).toString(),
      openViewer: (c, a) => host.openViewer(c, a),
      fact: (a) => attachmentFact(this.rows, a),
      log: (l) => host.log(l),
    });
    this.strip = new PanelStrip(chat, {
      client: () => host.client(),
      post: (m) => this.post(m),
      pickPaths,
      log: (l) => host.log(l),
    });
    if (row) this.panel.iconPath = host.tree.icon(row);
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m));
    this.panel.onDidChangeViewState(() => {
      // A hidden webview is gone; shown again, its page loads anew and says `ready`.
      if (!this.panel.visible) {
        this.ready = false;
        this.media.pageGone();
        this.strip.pageGone();
        this.setSelected(null);
      }
      host.viewStateChanged();
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      this.media.dispose();
      this.strip.dispose();
      this.selected = null;
      if (!this.silent) host.client()?.close(chat);
      onDispose();
      host.viewStateChanged();
    });
    this.load();
  }

  get active(): boolean {
    return !this.disposed && this.panel.active;
  }

  get visible(): boolean {
    return !this.disposed && this.panel.visible;
  }

  reveal(): void {
    this.panel.reveal(undefined, false);
  }

  /**
   * Closes the tab. `forNewEngine`: its chat id belongs to an engine that is gone, so no `chat.close`
   * may reach the engine that is current now (its ids are another profile's).
   */
  dispose(forNewEngine = false): void {
    this.silent = forNewEngine;
    this.panel.dispose();
  }

  /** Callers waiting for the chat to be open on the engine (`whenOpen`). */
  private openWaiters: (() => void)[] = [];

  /** Resolves true when the chat is open on the engine (waits for a load in progress), false if it cannot be. */
  async whenOpen(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.loaded) return true;
    await new Promise<void>((r) => {
      this.openWaiters.push(r);
      setTimeout(r, 10000);
    });
    return this.loaded && !this.disposed;
  }

  private releaseWaiters(): void {
    const w = this.openWaiters;
    this.openWaiters = [];
    for (const r of w) r();
  }

  /** Paths into this chat's strip once the chat is open (Send as Attachment; nothing is sent). */
  async attachPaths(paths: string[]): Promise<void> {
    if (await this.whenOpen()) await this.strip.addPaths(paths);
    else this.strip.tell("Kourier is not connected.");
  }

  /** The paperclip's dialog, run for this tab (Attach File… with a chat tab in front). */
  async attachFile(): Promise<void> {
    this.panel.reveal(undefined, false);
    await this.attachPaths(await pickPaths());
  }

  /** (Re)opens the chat on the engine: at the start and after a reconnect. */
  async load(): Promise<void> {
    try {
      await this.load_();
    } finally {
      this.releaseWaiters();
    }
  }

  private async load_(): Promise<void> {
    const client = this.host.client();
    if (!client) return;
    let opened;
    const early: { diffs: ChatDiff[]; header?: ChatHeader | null } = { diffs: [] };
    this.early = early;
    try {
      opened = await client.open(this.chat);
    } catch (e) {
      this.early = undefined;
      this.onClosed((e as Error).message);
      return;
    }
    this.early = undefined;
    if (this.disposed) return;
    this.rows = opened.rows;
    this.header = early.header !== undefined ? early.header : opened.header;
    this.paging = opened.paging;
    for (const d of early.diffs) {
      applyOps(this.rows, d.ops);
      this.paging = d.paging;
    }
    this.loaded = true;
    this.closedReason = undefined;
    this.loadingOlder = false;
    this.applyHeader(this.header);
    this.sendState();
    void this.strip.reopened(); // after an engine change the strip is asked for again, as on `ready`
  }

  onDiff(d: ChatDiff): void {
    this.loadingOlder = false;
    if (this.early) {
      this.early.diffs.push(d);
      return;
    }
    if (!this.loaded) return;
    applyOps(this.rows, d.ops);
    this.paging = d.paging;
    if (this.ready) {
      this.panel.webview.postMessage({ type: "ops", ops: d.ops, paging: d.paging });
      this.highlight(d.ops.flatMap((o) => (o.op === "insert" ? o.rows : o.op === "change" ? [o.row] : o.op === "reset" ? o.rows : [])));
    }
    this.checkSelection();
  }

  get chatId(): number {
    return this.chat;
  }

  /** The row of a message id. */
  rowOf(message: number | null): MessageRow | undefined {
    return message === null ? undefined : this.rows.find((r) => r.message === message);
  }

  get selectedRow(): MessageRow | undefined {
    return this.rowOf(this.selected);
  }

  private setSelected(m: number | null): void {
    if (this.selected === m) return;
    this.selected = m;
    this.host.contextsChanged();
  }

  /** A selected message that went away (deleted rows are replaced) leaves no selection. */
  private checkSelection(): void {
    if (this.selected !== null && !this.rowOf(this.selected)) this.setSelected(null);
  }

  /** Code blocks of `rows` go to the highlighter; the tokens come back as `tokens` messages. */
  private highlight(rows: MessageRow[]): void {
    const hl = this.host.highlighter;
    for (const r of rows) {
      r.blocks.forEach((b, i) => {
        if (b.type !== "code") return;
        const lang = hl.languageId(b.lang) ?? b.lang;
        hl.highlight(b.code, lang).then(
          (lines) => {
            if (lines && !this.disposed && this.ready) {
              this.panel.webview.postMessage({ type: "tokens", key: r.key, block: i, code: b.code, lines });
            }
          },
          () => undefined,
        );
      });
    }
  }

  /** The theme or the grammars changed: the open page draws every code block anew. */
  rehighlight(): void {
    if (!this.ready || this.disposed) return;
    this.panel.webview.postMessage({ type: "clearTokens" });
    this.highlight(this.rows);
  }

  // ---- message actions (menu, chords, keys): `message` null = the selected one ----

  private target(message?: number | null): { row: MessageRow; id: number } | undefined {
    const id = message ?? this.selected;
    const row = this.rowOf(id ?? null);
    if (!row || id === null || id === undefined) {
      vscode.window.showInformationMessage("Select a message first.");
      return undefined;
    }
    return { row, id };
  }

  private allowed(row: MessageRow, flag: keyof MessageActions, what: string): boolean {
    if (row.actions[flag]) return true;
    vscode.window.showInformationMessage(`This message cannot be ${what}.`);
    return false;
  }

  focusComposer(): void {
    this.panel.reveal(undefined, false);
    this.post({ type: "focusComposer" });
  }

  /** Send to Chat: the snippet goes into the composer (queued until the page is ready); Enter sends. */
  insertSnippet(text: string): void {
    this.panel.reveal(undefined, false);
    this.post({ type: "insertText", text });
  }

  replyTo(message?: number | null): void {
    const t = this.target(message);
    if (!t || !this.allowed(t.row, "reply", "replied to")) return;
    this.post({ type: "reply", message: t.id });
  }

  async editMessage(message: number | null | undefined, last = false): Promise<void> {
    const client = this.host.client();
    if (!client) return;
    let id: number | null = null;
    if (!last) {
      const t = this.target(message);
      if (!t || !this.allowed(t.row, "edit", "edited")) return;
      id = t.id;
    }
    try {
      const r = await client.editTarget(this.chat, id);
      this.post({ type: "editing", message: r.message, text: r.text, offer: r.offer, hiddenLost: r.hiddenLost === true });
    } catch (e) {
      // Up in an empty composer with nothing of ours to edit: a quiet word, not a pop-up.
      if (last && e instanceof RpcError && e.code === ErrorCode.notFound) {
        vscode.window.setStatusBarMessage("No message of yours to edit", 3000);
        return;
      }
      this.fail(e);
    }
  }

  async react(message?: number | null): Promise<void> {
    const t = this.target(message);
    if (!t || !this.allowed(t.row, "react", "reacted to")) return;
    const picks = reactionPicks(t.row);
    const pick = await vscode.window.showQuickPick(
      picks.map((p) => ({ label: p.label, pick: p, description: p.label === p.emoji && p.remove ? "Remove" : undefined })),
      { title: "React to Message", placeHolder: "Choose an emoji" },
    );
    if (pick) await this.doReact(t.id, pick.pick.emoji, pick.pick.remove);
  }

  async doReact(message: number, emoji: string, remove: boolean): Promise<void> {
    try {
      await this.host.client()?.react(this.chat, message, emoji, remove);
    } catch (e) {
      this.fail(e);
    }
  }

  async copyText(message?: number | null): Promise<void> {
    const t = this.target(message);
    if (!t || !this.allowed(t.row, "copy", "copied")) return;
    await vscode.env.clipboard.writeText(messageText(t.row));
    vscode.window.setStatusBarMessage("Copied", 2000);
  }

  async deleteMessage(message?: number | null): Promise<void> {
    const t = this.target(message);
    if (!t) return;
    const choices = deleteChoices(t.row.actions, t.row.receipt === "failed");
    if (!choices.length) {
      vscode.window.showInformationMessage("This message cannot be deleted.");
      return;
    }
    const q = deleteQuestion(t.row.actions);
    const pick = await vscode.window.showWarningMessage(q.title, { modal: true, detail: q.detail }, ...choices.map((c) => c.label));
    const choice = choices.find((c) => c.label === pick);
    if (!choice) return;
    try {
      await this.host.client()?.deleteMessage(this.chat, t.id, choice.forEveryone);
    } catch (e) {
      this.fail(e);
    }
  }

  private fail(e: unknown): void {
    vscode.window.showWarningMessage(e instanceof Error ? e.message : String(e));
  }

  onHeader(h: ChatHeader | null): void {
    if (this.early) {
      this.early.header = h;
      return;
    }
    this.header = h;
    this.applyHeader(h);
    if (this.ready) this.panel.webview.postMessage({ type: "header", header: h });
  }

  /** A new engine: the media queue and the copies of the old one are void (`load` reloads the rows). */
  engineReset(): void {
    this.media.reset();
    this.strip.reset();
    this.rows = [];
    this.loaded = false;
  }

  /** The engine is gone: the tab stays, the composer goes quiet. */
  onClosed(reason: string): void {
    this.closedReason = reason;
    if (this.ready) this.panel.webview.postMessage({ type: "closed", reason });
  }

  /** The whole state to a page that is ready (a new one, or one shown again). */
  private sendState(): void {
    if (!this.ready || this.disposed) return;
    const w = this.panel.webview;
    if (this.loaded) {
      w.postMessage({ type: "init", epoch: this.host.epoch, chat: this.chat, header: this.header, rows: this.rows, paging: this.paging });
      this.highlight(this.rows);
    }
    if (this.closedReason !== undefined) w.postMessage({ type: "closed", reason: this.closedReason });
  }

  private applyHeader(h: ChatHeader | null): void {
    if (!h) return;
    this.panel.title = h.title || "Chat";
    this.panel.iconPath = this.host.tree.icon({ id: h.id, title: h.title, avatar: h.avatar });
  }

  /** An answer to the page (sent, sendFailed, avatar): kept until it is ready. */
  private post(m: unknown): void {
    if (this.disposed) return;
    // answers for a page that is gone are void (the next page asks again after `ready`); the rest is kept, capped
    if (this.outbox.put(m, this.ready) === "send") this.panel.webview.postMessage(m);
  }

  private async onMessage(m: FromWebview): Promise<void> {
    const client = this.host.client();
    if (STRIP_TYPES.has(m.type)) {
      await this.strip.onRaw(m);
      return;
    }
    if (MEDIA_TYPES.has(m.type)) {
      await this.media.onMessage(m as MediaFromWebview);
      return;
    }
    switch (m.type) {
      case "ready":
        this.ready = true;
        this.setSelected(null);
        this.sendState();
        for (const q of this.outbox.drain()) this.panel.webview.postMessage(q);
        void this.strip.onReady();
        break;
      case "send": {
        if (!client) return;
        try {
          await client.send(this.chat, m.text, m.replyTo);
          this.post({ type: "sent" });
        } catch (e) {
          const why = e instanceof RpcError ? e.message : `not sent: ${(e as Error).message}`;
          this.post({ type: "sendFailed", reason: why, text: m.text });
        }
        break;
      }
      case "editSend": {
        if (!client) return;
        try {
          await client.edit(this.chat, m.message, m.text, m.offer ?? null);
          this.post({ type: "sent" });
        } catch (e) {
          const why = e instanceof RpcError ? e.message : `not saved: ${(e as Error).message}`;
          // The page may have been dropped meanwhile: the edit comes back as an edit.
          this.post({
            type: "sendFailed",
            reason: why,
            text: m.text,
            message: m.message,
            offer: m.offer ?? null,
            hiddenLost: m.hiddenLost === true,
          });
        }
        break;
      }
      case "edit":
        await this.editMessage(m.message, m.message === null);
        break;
      case "react":
        await this.doReact(m.message, m.emoji, m.remove);
        break;
      case "selection":
        this.setSelected(m.message);
        break;
      case "copyMessage":
        await this.copyText(m.message);
        break;
      case "deleteAsk":
        await this.deleteMessage(m.message);
        break;
      case "openUntitled":
        await this.openUntitled(m.code, m.lang);
        break;
      case "older":
        if (!client || this.loadingOlder) return;
        this.loadingOlder = true;
        client
          .older(this.chat)
          .then((r) => {
            if (!r.more) this.loadingOlder = false;
          })
          .catch(() => (this.loadingOlder = false));
        break;
      case "copy":
        await vscode.env.clipboard.writeText(m.text);
        vscode.window.setStatusBarMessage("Copied", 2000);
        break;
      case "insert":
        await this.insertAtCursor(m.text);
        break;
      case "link": {
        const uri = openableLink(m.url);
        if (!uri) return;
        const pick = await vscode.window.showWarningMessage(
          "Open Link?",
          { modal: true, detail: uri.toString(true) },
          "Open",
        );
        if (pick === "Open") await vscode.env.openExternal(uri);
        break;
      }
      case "avatar": {
        const url = await this.host.avatars.dataUrl(m.key);
        if (url) this.post({ type: "avatar", key: m.key, url });
        break;
      }
    }
  }

  /** Open as Untitled File: the code in an untitled editor beside the chat, in its language. */
  async openUntitled(code: string, lang: string): Promise<void> {
    const language = this.host.highlighter.languageId(lang) ?? "plaintext";
    const doc = await vscode.workspace.openTextDocument({ content: code, language });
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
  }

  async insertAtCursor(text: string): Promise<void> {
    let ed = vscode.window.activeTextEditor;
    const last = this.host.lastEditor();
    if (!ed && last) {
      ed = await vscode.window.showTextDocument(last.document, {
        viewColumn: last.viewColumn,
        selection: last.selection,
        preserveFocus: false,
      });
    }
    if (!ed) {
      vscode.window.showInformationMessage("Open a file to insert the code into.");
      return;
    }
    const target = ed;
    await target.edit((b) => {
      for (const sel of target.selections) b.replace(sel, blockAt(target.document, sel, text));
    });
  }

  private html(): string {
    const webview = this.panel.webview;
    const nonce = randomBytes(16).toString("base64");
    const media = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.host.extensionUri, "media", f));
    const font = fs.existsSync(codiconFile()) ? webview.asWebviewUri(vscode.Uri.file(codiconFile())).toString() : "";
    const csp = [
      "default-src 'none'",
      `img-src data: ${webview.cspSource}`,
      `media-src ${webview.cspSource}`,
      `style-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${media("codicons.css")}">
<link rel="stylesheet" href="${media("chat.css")}">
<title>Chat</title>
</head>
<body data-codicon="${font}">
<header id="head" role="banner"><div id="title"></div><div id="subtitle"></div></header>
<main id="log" role="log" aria-live="polite" tabindex="0"></main>
<footer id="comp">
  <div id="why" hidden></div>
  <div id="mode" hidden><span id="mode-label"></span><button id="mode-close" type="button" title="Cancel (Escape)" aria-label="Cancel">\u00d7</button></div>
  <div id="mode-note" hidden></div>
  <div id="row">
    <textarea id="text" rows="1" aria-label="Message" placeholder="Message"></textarea>
    <button id="send" type="button" title="Send (Enter)">Send</button>
  </div>
</footer>
<script nonce="${nonce}" src="${media("logic.js")}"></script>
<script nonce="${nonce}" src="${media("striplogic.js")}"></script>
<script nonce="${nonce}" src="${media("strip.js")}"></script>
<script nonce="${nonce}" src="${media("mediacore.js")}"></script>
<script nonce="${nonce}" src="${media("icons.js")}"></script>
<script nonce="${nonce}" src="${media("chatmedia.js")}"></script>
<script nonce="${nonce}" src="${media("chat.js")}"></script>
</body>
</html>`;
  }
}
