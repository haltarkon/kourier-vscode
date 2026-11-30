// SPDX-License-Identifier: AGPL-3.0-only
// Kourier in VS Code: the chat list in the side bar, each chat in a tab, all of it drawn from
// the one `kourier-engine` every window of the user shares over a socket (decisions D1-D4 of
// the research note). This file wires the pieces: the connection, the tree, the tabs, the focus
// report the engine needs for notifications and read marks, and the Link tab of a new account.

import * as vscode from "vscode";
import { Avatars } from "./avatars";
import { Client } from "./client";
import { filePaths } from "./attach";
import { connectOnce, connectOrStart, defaultSocket, engineBinary, isExecutableFile } from "./engine";
import { reattach } from "./reattach";
import { LinkPanel } from "./link";
import { networkItems, pickNetwork, settleRestart } from "./linkflow";
import { forgetPanel, revealFront } from "./panelmap";
import { createHighlighter, type Highlighter } from "./highlight";
import { ChatPanel, type PanelHost } from "./panel";
import { FILE_SCHEME, MediaService } from "./mediahost";
import { testHook, testHooksOn } from "./testhooks";
import { ViewerPanel } from "./viewer";
import { Quick } from "./quick";
import * as share from "./sharecmd";
import { TerminalWatch } from "./terminal";
import { Connection } from "./rpc";
import { ChatTree } from "./tree";
import type { NotifyEvent, PrefsState } from "./wire";
import { activePrefItem, isMethodNotFound, OLD_ENGINE, prefPickItems, type PrefPickItem } from "./prefscore";

let state: Kourier | undefined;

/** The context a webview menu hands its command (`data-vscode-context` plus the webview's id). */
interface MenuCtx {
  chat?: number;
  message?: number;
  att?: number;
  code?: string;
  lang?: string;
}

export function activate(context: vscode.ExtensionContext): void {
  state = new Kourier(context);
  context.subscriptions.push(state);
  void state.connect();
}

export function deactivate(): void {
  state?.dispose();
  state = undefined;
}

class Kourier implements vscode.Disposable, PanelHost {
  private readonly out = vscode.window.createOutputChannel("Kourier");
  readonly avatars: Avatars;
  readonly tree: ChatTree;
  readonly extensionUri: vscode.Uri;
  private readonly extensionPath: string;
  readonly highlighter: Highlighter;
  readonly media: MediaService;
  private readonly viewers = new Map<number, ViewerPanel>();
  private readonly quick: Quick;
  private readonly terminals = new TerminalWatch();
  private readonly view: vscode.TreeView<unknown>;
  private current?: Client;
  private connecting?: Promise<void>;
  private readonly panels = new Map<number, ChatPanel>();
  private link?: LinkPanel;
  private editor?: vscode.TextEditor;
  private readonly subs: vscode.Disposable[] = [];
  private disposed = false;
  /** Bumped when a reconnect may land on another profile (see `PanelHost.epoch`). */
  epoch = 0;
  private everConnected = false;
  private mediaDir?: string;
  /** Chats a read mark was asked for and not answered yet. */
  private marking = new Set<number>();
  /**
   * Chats the person marked unread while their tab was in front: they stay unread until the tab
   * goes to the back (else the next list event would read them at once, as "in front" means read).
   */
  private holdUnread = new Set<number>();

  constructor(context: vscode.ExtensionContext) {
    this.extensionUri = context.extensionUri;
    this.extensionPath = context.extensionPath;
    this.avatars = new Avatars(() => this.current);
    this.tree = new ChatTree(() => this.current, this.avatars);
    const view = vscode.window.createTreeView("kourier.chats", {
      treeDataProvider: this.tree,
      showCollapseAll: false,
    });
    this.tree.view = view;
    this.view = view as vscode.TreeView<unknown>;
    this.editor = vscode.window.activeTextEditor;
    this.highlighter = createHighlighter((l) => this.log(l));
    this.media = new MediaService(() => this.client(), (l) => this.log(l));
    this.media.ownerOf = (chat) => this.panels.get(chat)?.media.systemOwner;
    this.quick = new Quick({
      client: () => this.client(),
      openChat: (id) => this.openChat(id),
      activeChat: () => this.activePanel()?.chatId,
      hasTab: (id) => this.panels.has(id),
      icon: (row) => this.tree.icon(row),
    });
    const cmd = (id: string, fn: (...a: any[]) => unknown) => vscode.commands.registerCommand(id, fn);
    this.subs.push(
      this.quick,
      this.terminals,
      this.media,
      vscode.workspace.registerTextDocumentContentProvider(FILE_SCHEME, this.media),
      // the right-click menu of a picture or a file card (their context carries `chat` and `att`)
      cmd("kourier.saveAs", (ctx?: MenuCtx) => (typeof ctx?.att === "number" ? this.media.saveAs(ctx.att, ctx.chat) : undefined)),
      cmd("kourier.saveToWorkspace", (ctx?: MenuCtx) =>
        typeof ctx?.att === "number" ? this.media.saveToWorkspace(ctx.att, ctx.chat) : undefined,
      ),
      cmd("kourier.openWithSystemApp", (ctx?: MenuCtx) => this.openSystemFromMenu(ctx)),
      // Hidden-run test hook (only under the gate KOURIER_TEST_HOOKS=1): shows text as a kourier-file: editor.
      ...(testHooksOn()
        ? [
            cmd("kourier.test.showText", (name?: string, text?: string) =>
              this.media.showText(7777, name ?? "sample.json", text ?? '{\n  "kourier": true,\n  "answer": 42\n}\n'),
            ),
          ]
        : []),
      cmd("kourier.openViewer", (ctx?: MenuCtx) =>
        typeof ctx?.chat === "number" && typeof ctx.att === "number" ? this.openViewer(ctx.chat, ctx.att) : undefined,
      ),
      cmd("kourier.sendToChat", () => this.sendToChat(share.fromEditor())),
      cmd("kourier.sendFileToChat", async (uri?: vscode.Uri, uris?: vscode.Uri[]) =>
        this.sendToChat(await share.fromFiles(uri, uris)),
      ),
      cmd("kourier.attachFile", () => this.attachFile()),
      cmd("kourier.locationFiles", () => this.locationFiles()),
      cmd("kourier.attachToChat", (uri?: vscode.Uri, uris?: vscode.Uri[]) => this.attachToChat(uri, uris)),
      ...(testHooksOn()
        ? [
            // Hidden-run hook: attachToChat on given paths and chat (default: the active tab's chat), without the picker.
            cmd("kourier.test.attachToChat", (paths?: string[], chat?: number) =>
              this.attachPathsTo(Array.isArray(paths) ? paths.filter((p) => typeof p === "string") : [], typeof chat === "number" ? chat : this.activePanel()?.chatId),
            ),
          ]
        : []),
      cmd("kourier.sendDiffToChat", async (arg?: unknown, rest?: unknown) =>
        this.sendToChat(await share.fromDiff(arg, rest)),
      ),
      cmd("kourier.sendTerminalSelectionToChat", async () => this.sendToChat(await share.fromTerminalSelection())),
      cmd("kourier.sendTerminalOutputToChat", () => this.sendToChat(share.fromTerminalOutput(this.terminals))),
      this.highlighter,
      this.highlighter.onDidChange(() => {
        for (const p of this.panels.values()) p.rehighlight();
      }),
      cmd("kourier.goToChat", () => this.quick.goToChat()),
      cmd("kourier.nextUnread", () => this.quick.cycle(1)),
      cmd("kourier.previousUnread", () => this.quick.cycle(-1)),
      cmd("kourier.quickReply", () => this.quick.quickReply()),
      cmd("kourier.focusComposer", () => this.activePanel()?.focusComposer()),
      cmd("kourier.markRead", () => this.markChat(false)),
      cmd("kourier.markUnread", () => this.markChat(true)),
      cmd("kourier.editLast", () => this.activePanel()?.editMessage(undefined, true)),
      // The selected message (chords and keys), or the message of a right-click menu's context.
      cmd("kourier.replyToMessage", (ctx?: MenuCtx) => this.panelOf(ctx)?.replyTo(ctx?.message)),
      cmd("kourier.reactToMessage", (ctx?: MenuCtx) => this.panelOf(ctx)?.react(ctx?.message)),
      cmd("kourier.deleteMessage", (ctx?: MenuCtx) => this.panelOf(ctx)?.deleteMessage(ctx?.message)),
      cmd("kourier.copyMessageText", (ctx?: MenuCtx) => this.panelOf(ctx)?.copyText(ctx?.message)),
      cmd("kourier.editMessage", (ctx?: MenuCtx) => this.panelOf(ctx)?.editMessage(ctx?.message)),
      cmd("kourier.copyCode", async (ctx?: MenuCtx) => {
        if (typeof ctx?.code !== "string") return;
        await vscode.env.clipboard.writeText(ctx.code);
        vscode.window.setStatusBarMessage("Copied", 2000);
      }),
      cmd("kourier.insertCode", (ctx?: MenuCtx) =>
        typeof ctx?.code === "string" ? this.panelOf(ctx)?.insertAtCursor(ctx.code) : undefined,
      ),
      cmd("kourier.openCodeAsFile", (ctx?: MenuCtx) =>
        typeof ctx?.code === "string" ? this.panelOf(ctx)?.openUntitled(ctx.code, ctx.lang ?? "") : undefined,
      ),
      // The right-click menu's entries use the Qt app's words as their titles, so they are
      // commands of their own (hidden from the palette), doing what the palette ones do.
      cmd("kourier.menu.takeBack", (ctx?: MenuCtx) => vscode.commands.executeCommand("kourier.deleteMessage", ctx)),
      cmd("kourier.menu.discard", (ctx?: MenuCtx) => vscode.commands.executeCommand("kourier.deleteMessage", ctx)),
      ...(["replyToMessage", "reactToMessage", "deleteMessage", "copyMessageText", "editMessage"] as const).map((n) =>
        cmd(`kourier.menu.${n}`, (ctx?: MenuCtx) => vscode.commands.executeCommand(`kourier.${n}`, ctx)),
      ),
      this.out,
      view,
      vscode.window.registerFileDecorationProvider(this.tree),
      vscode.commands.registerCommand("kourier.openChat", (id: number) => this.openChat(id)),
      vscode.commands.registerCommand("kourier.reconnect", () => this.connect()),
      vscode.commands.registerCommand("kourier.stopEngine", () => this.stopEngine()),
      vscode.commands.registerCommand("kourier.showLog", () => this.out.show(true)),
      vscode.commands.registerCommand("kourier.addAccount", () => this.addAccount()),
      vscode.window.onDidChangeActiveTextEditor((e) => {
        if (e) this.editor = e;
      }),
      vscode.window.onDidChangeWindowState(() => this.viewStateChanged()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration("kourier.enginePath") ||
          e.affectsConfiguration("kourier.engineArgs") ||
          e.affectsConfiguration("kourier.socketPath")
        ) {
          this.log("the engine settings changed: reconnecting");
          this.current?.dispose();
        }
      }),
    );
    if (testHooksOn()) void vscode.commands.executeCommand("setContext", "kourier.testHooks", true);
    this.setState("connecting");
    this.setContexts();
  }

  /** Send to Chat: one chat pick, then the snippet waits in that chat's composer for Enter. */
  private async sendToChat(text: string | undefined): Promise<void> {
    if (!text) return;
    const id = await this.quick.pickChat("Send to Chat");
    if (id === undefined) return;
    this.openChat(id);
    this.panels.get(id)?.insertSnippet(text);
  }

  /** The chat an attachment goes to: the tab in front, else the picker Send to Chat uses. */
  private async attachTarget(title: string): Promise<number | undefined> {
    const p = this.activePanel();
    if (p) return p.chatId;
    return this.quick.pickChat(title);
  }

  /** Files with Location Data…: the engine's remembered choice as a quick pick; a pick changes it. */
  private async locationFiles(): Promise<void> {
    const c = this.client();
    if (!c) {
      void vscode.window.showWarningMessage("Kourier is not connected to its engine.", "Reconnect").then((pick) => {
        if (pick) void this.connect();
      });
      return;
    }
    let state: PrefsState;
    try {
      state = await c.prefsGet();
    } catch (e) {
      if (isMethodNotFound(e)) void vscode.window.showInformationMessage(OLD_ENGINE);
      else void vscode.window.showWarningMessage(`Kourier: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const choice = state.locationFiles;
    const items = prefPickItems(choice);
    const pick = await new Promise<PrefPickItem | undefined>((resolve) => {
      const qp = vscode.window.createQuickPick<PrefPickItem>();
      qp.title = choice.title;
      qp.items = items;
      const now = activePrefItem(items);
      if (now) qp.activeItems = [now];
      qp.onDidAccept(() => {
        resolve(qp.selectedItems[0]);
        qp.hide();
      });
      qp.onDidHide(() => {
        resolve(undefined);
        qp.dispose();
      });
      qp.show();
    });
    if (!pick || pick.current) return;
    try {
      await c.prefsSetLocationFiles(pick.id);
    } catch (e) {
      void vscode.window.showWarningMessage(`Kourier: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Attach File…: the dialog, then the picked paths into the strip of the chat (not sent). */
  private async attachFile(): Promise<void> {
    const id = await this.attachTarget("Attach File to Chat");
    if (id === undefined) return;
    this.openChat(id);
    await this.panels.get(id)?.attachFile();
  }

  /** Explorer "Send as Attachment": files and folders (file: URIs only) into the strip, the tab opened. */
  private async attachToChat(uri?: vscode.Uri, uris?: vscode.Uri[]): Promise<void> {
    const { paths, left } = filePaths(uri, uris);
    if (left) void vscode.window.showInformationMessage(`${left} item${left === 1 ? " is" : "s are"} not a local file and cannot be attached.`);
    if (!paths.length) return;
    const id = await this.attachTarget("Send as Attachment");
    if (id === undefined) return;
    await this.attachPathsTo(paths, id);
  }

  /** Opens the chat's tab and puts the paths into its strip. */
  private async attachPathsTo(paths: string[], chat?: number): Promise<void> {
    if (!paths.length || chat === undefined) return;
    this.openChat(chat);
    await this.panels.get(chat)?.attachPaths(paths);
  }

  /** The viewer tab of a chat (one per chat, reused) shows an attachment. */
  openViewer(chat: number, att: number): void {
    let v = this.viewers.get(chat);
    if (!v) {
      v = new ViewerPanel(
        chat,
        {
          service: this.media,
          client: () => this.client(),
          extensionUri: this.extensionUri,
          chatTitle: (c) => this.client()?.chat(c)?.title ?? "Chat",
          log: (l) => this.log(l),
        },
        () => this.viewers.delete(chat),
      );
      this.viewers.set(chat, v);
    }
    void v.open(att);
  }

  /** Chat tabs created by `resetForNewEngine` (they load in their constructor). */
  private readonly fresh = new Set<ChatPanel>();

  /** LinkHost: Accept restarted the engine (the tab remembers it; `doConnect` resumes it). */
  restarting(_panel: LinkPanel, network: string): void {
    this.log(`link tab waits for the restart (${network})`);
  }

  private async openSystemFromMenu(ctx?: MenuCtx): Promise<void> {
    if (typeof ctx?.att !== "number") return;
    const name = (await this.client()?.mediaFacts(ctx.att).catch(() => undefined))?.name ?? "attachment";
    try {
      await this.media.handOff(ctx.chat, ctx.att, name, false);
    } catch (e) {
      void vscode.window.showWarningMessage((e as Error).message);
    }
  }

  /** The chat tab in front, if one is. */
  private activePanel(): ChatPanel | undefined {
    for (const p of this.panels.values()) if (p.active) return p;
    return undefined;
  }

  /** The tab a command acts on: the one a menu's context names, else the one in front. */
  private panelOf(ctx?: MenuCtx): ChatPanel | undefined {
    if (ctx && typeof ctx.chat === "number") return this.panels.get(ctx.chat) ?? this.activePanel();
    const p = this.activePanel();
    if (!p) void vscode.window.showInformationMessage("Open a chat first.");
    return p;
  }

  private async markChat(unread: boolean): Promise<void> {
    const p = this.activePanel();
    const c = this.client();
    if (!p || !c) {
      void vscode.window.showInformationMessage("Open a chat first.");
      return;
    }
    const row = c.chat(p.chatId);
    try {
      // Mark Unread toggles: a chat already marked unread loses the mark.
      if (unread) {
        const marked = !row?.markedUnread;
        if (marked) this.holdUnread.add(p.chatId);
        else this.holdUnread.delete(p.chatId);
        await c.markUnread(p.chatId, marked);
      } else {
        this.holdUnread.delete(p.chatId);
        await c.markRead(p.chatId);
      }
    } catch (e) {
      void vscode.window.showWarningMessage((e as Error).message);
    }
  }

  /** `kourier.chatFocused`: a chat tab is in front; `kourier.messageSelected`: it has a selection. */
  private setContexts(): void {
    const p = this.activePanel();
    void vscode.commands.executeCommand("setContext", "kourier.chatFocused", !!p);
    void vscode.commands.executeCommand("setContext", "kourier.messageSelected", !!p?.selectedRow);
  }

  contextsChanged(): void {
    this.setContexts();
  }

  client(): Client | undefined {
    return this.current && !this.current.closed ? this.current : undefined;
  }

  lastEditor(): vscode.TextEditor | undefined {
    // A closed editor's document is still usable for showTextDocument while it is open.
    if (this.editor && this.editor.document.isClosed) this.editor = undefined;
    return this.editor;
  }

  log(line: string): void {
    this.out.appendLine(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
  }

  /** Connects (or reconnects) to the engine, starting it when none runs. */
  connect(afterRestart = false): Promise<void> {
    if (this.connecting) return this.connecting;
    this.connecting = this.doConnect(afterRestart).finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  private async doConnect(afterRestart = false): Promise<void> {
    if (this.client()) return;
    const cfg = vscode.workspace.getConfiguration("kourier");
    const choice = engineBinary(cfg.get<string>("enginePath"), this.extensionPath, isExecutableFile);
    const binary = choice.binary;
    this.log(`engine: ${choice.source === "setting" ? "the setting kourier.enginePath" : choice.source === "bundled" ? "the one inside the extension" : "kourier-engine on PATH"}: ${binary}`);
    const args = cfg.get<string[]>("engineArgs") ?? [];
    const socket = cfg.get<string>("socketPath") || defaultSocket();
    this.setState("connecting");
    this.view.message = undefined;
    if (!socket) {
      this.failed("No socket path: XDG_RUNTIME_DIR is not set and kourier.socketPath is empty.");
      return;
    }
    let client: Client;
    try {
      let sock: import("node:net").Socket | undefined;
      if (afterRestart) {
        // The engine replaces itself on this path: connect only (never start one) for about 30 s.
        this.log("the engine restarts: reattaching");
        // Hidden-run test hook (only while the variable is set): the restart line stays long enough for a picture.
        const hold = Number(testHook("KOURIER_TEST_REATTACH_DELAY_MS") ?? 0);
        if (hold > 0) await new Promise((r) => setTimeout(r, hold));
        sock = await reattach<import("node:net").Socket>({
          connect: () => connectOnce(socket),
          now: () => Date.now(),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          log: (l) => this.log(l),
        });
        if (!sock) this.log("no engine came back in time: the normal connect-or-start");
      }
      sock ??= await connectOrStart({ binary, args, socket, log: (l) => this.log(l) });
      client = new Client(new Connection(sock));
      this.wire(client);
      await client.start(`vscode ${vscode.version}`);
    } catch (e) {
      this.failed(`Cannot reach the Kourier engine: ${(e as Error).message}`);
      // the tab that pressed Accept must not stay on "Restarting" without a button
      settleRestart(this.link, (e as Error).message);
      return;
    }
    if (this.disposed) {
      client.dispose();
      return;
    }
    this.current = client;
    this.resetForNewEngine(client);
    this.setLinkContext(client);
    this.setState("connected");
    const fixture = client.hello?.fixture ? ", test network" : "";
    this.log(
      `hello: engine ${client.hello?.engine ?? "?"}${fixture}, ${client.accounts.length} account(s), ${client.chats.length} chat(s)`,
    );
    this.tree.refresh();
    this.quick.update();
    // a tab made by resetForNewEngine loaded itself already
    for (const p of this.panels.values()) if (!this.fresh.has(p)) void p.load();
    this.fresh.clear();
    this.viewStateChanged();
    // ONLY the window whose Link tab pressed Accept goes on with the link; a closed tab: nobody.
    if (this.link?.waitingForRestart) this.log("the engine is back: this window's link goes on");
    settleRestart(this.link);
  }

  /**
   * After a reconnect (a restart, or the engine started again) everything keyed on the old
   * engine's ids is dropped: a fixture restart is a new profile. A chat tab keeps its place and
   * reloads its chat; one whose media folder changed is opened again (its resource roots are
   * fixed at creation); viewers close.
   */
  private resetForNewEngine(client: Client): void {
    const dir = client.hello?.mediaDir;
    if (this.everConnected) {
      this.epoch++;
      this.media.reset();
      this.avatars.reset();
      this.tree.reset();
      this.marking.clear();
      this.holdUnread.clear();
      this.quick.reset();
      for (const v of [...this.viewers.values()]) v.dispose();
      this.viewers.clear();
      // a tab opened again comes to the front of its column: what was in front must be again (the Link tab that waits)
      const front = this.link?.waitingForRestart ? "link" : this.activePanel()?.chatId;
      for (const [id, p] of [...this.panels]) {
        if (this.mediaDir !== undefined && dir !== this.mediaDir) {
          const column = p.panel.viewColumn ?? vscode.ViewColumn.Active;
          p.dispose(true);
          this.panels.delete(id);
          // a late `onDidDispose` of an old tab must not remove the tab that took its place
          const np: ChatPanel = new ChatPanel(id, this, () => this.forget(id, np), column);
          this.fresh.add(np);
          this.panels.set(id, np);
        } else {
          p.engineReset();
        }
      }
      revealFront(front, this.link, this.panels);
      this.log("a new engine: caches dropped, open chats reload");
    }
    this.everConnected = true;
    this.mediaDir = dir;
  }

  private wire(client: Client): void {
    client.on("chats", () => {
      if (client !== this.current) return;
      this.tree.refresh();
      for (const [id, p] of this.panels) {
        const row = client.chat(id);
        if (row) p.panel.iconPath = this.tree.icon(row);
      }
      this.markVisibleRead();
      this.quick.update();
      this.link?.onChats();
    });
    client.on("accounts", () => {
      if (client !== this.current) return;
      this.log(`${client.accounts.length} account(s)`);
      this.setLinkContext(client);
      this.link?.onAccounts();
      this.quick.update();
    });
    client.on("loginView", (v) => {
      if (client === this.current) this.link?.onView(v);
    });
    client.on("chatDiff", (d) => this.panels.get(d.chat)?.onDiff(d));
    client.on("chatHeader", (h) => this.panels.get(h.chat)?.onHeader(h.header));
    client.on("notify", (n) => this.onNotify(n));
    client.on("stripChanged", (s) => this.panels.get(s.chat)?.strip.onChanged(s));
    client.on("chatNotice", (n) => void vscode.window.showWarningMessage(n.text));
    client.on("closed", (reason) => {
      if (client !== this.current) return;
      this.log(`disconnected: ${reason}`);
      this.current = undefined;
      for (const p of this.panels.values()) p.onClosed(`Not connected: ${reason}.`);
      const restart = client.restarting;
      this.link?.onClosed(reason, restart);
      this.tree.refresh();
      this.quick.update();
      if (restart && !this.disposed) {
        // `engine.closing` with the reason `restart`: not a stop. Connect only, for a bound time.
        void this.connect(true);
        return;
      }
      if (!this.disposed) this.failed(`Not connected: ${reason}.`);
    });
  }

  private failed(why: string): void {
    this.log(why);
    this.view.message = why;
    this.setState("disconnected");
  }

  /** `kourier.state` drives the view's welcome text and its Reconnect button. */
  private setState(s: "connecting" | "connected" | "disconnected"): void {
    if (s !== "disconnected") this.view.message = undefined;
    void vscode.commands.executeCommand("setContext", "kourier.state", s);
  }

  /**
   * `kourier.noAccounts` and `kourier.linkable` (`signal`, `other`, `none`) choose the empty side
   * bar's text and its Link button.
   */
  private setLinkContext(client: Client): void {
    const net = pickNetwork(client.networks);
    const linkable = !net ? "none" : net.network === "Signal" ? "signal" : "other";
    void vscode.commands.executeCommand("setContext", "kourier.noAccounts", client.accounts.length === 0);
    void vscode.commands.executeCommand("setContext", "kourier.linkable", linkable);
  }

  /** Add Account: the Link tab (one per window; the engine links for one window at a time). */
  private addAccount(): void {
    if (this.link) {
      this.link.reveal();
      return;
    }
    if (!this.client()) {
      void vscode.window.showWarningMessage("Kourier is not connected to its engine.", "Reconnect").then((pick) => {
        if (pick) void this.connect();
      });
      return;
    }
    void this.pickNetwork().then((network) => {
      if (network === undefined || this.link) return;
      this.link = new LinkPanel(this, () => (this.link = undefined), network);
    });
  }

  /** The network to add an account on: the only one offered, else a quick pick with each row's quiet line. */
  private async pickNetwork(): Promise<string | undefined> {
    const items = networkItems(this.client()?.networks ?? []);
    if (items.length === 0) return pickNetwork([])?.network ?? "";
    if (items.length === 1) return items[0].network;
    const pick = await vscode.window.showQuickPick(
      items.map((i) => ({ label: i.label, description: i.description, network: i.network })),
      { title: "Add Account", placeHolder: "Network" },
    );
    return pick?.network;
  }

  /** A closed tab leaves the map, unless a newer tab of the same chat took its place. */
  private forget(id: number, panel: ChatPanel): boolean {
    return forgetPanel(this.panels, id, panel);
  }

  private openChat(id: number): void {
    const have = this.panels.get(id);
    if (have) {
      have.reveal();
      return;
    }
    if (!this.client()) {
      void vscode.window.showWarningMessage("Kourier is not connected to its engine.", "Reconnect").then((pick) => {
        if (pick) void this.connect();
      });
      return;
    }
    const panel: ChatPanel = new ChatPanel(id, this, () => {
      if (!this.forget(id, panel)) return;
      // a closed tab ends its unread hold: opened again, the chat is read as usual
      this.holdUnread.delete(id);
    });
    this.panels.set(id, panel);
    this.viewStateChanged();
  }

  private async stopEngine(): Promise<void> {
    const c = this.client();
    if (!c) return;
    const pick = await vscode.window.showWarningMessage(
      "Stop the Kourier engine?",
      { modal: true, detail: "Every VS Code window loses its chats until one reconnects." },
      "Stop",
    );
    if (pick === "Stop") await c.stopEngine().catch(() => undefined);
  }

  /** Window focus or a tab's state changed: tell the engine, mark what is in front read. */
  viewStateChanged(): void {
    this.setContexts();
    const c = this.client();
    if (!c) return;
    let active: number | null = null;
    const visible: number[] = [];
    for (const [id, p] of this.panels) {
      if (p.active) {
        active = id;
        this.quick.noteActive(id);
      }
      if (p.visible) visible.push(id);
    }
    this.log(`focus report: window ${vscode.window.state.focused ? "focused" : "not focused"}, active chat ${active ?? "none"}`);
    c.focus({ focused: vscode.window.state.focused, activeChat: active, visibleChats: visible });
    this.markVisibleRead();
    this.setContexts();
  }

  /** A chat is read when its tab is the active one of a focused window. */
  private markVisibleRead(): void {
    // a hold ends when its tab goes to the back, even while the window has no focus
    for (const [id, p] of this.panels) if (!p.active) this.holdUnread.delete(id);
    const c = this.client();
    if (!c || !vscode.window.state.focused) return;
    for (const [id, p] of this.panels) {
      if (!p.active || this.holdUnread.has(id)) continue;
      const row = c.chat(id);
      if (!row || (row.unread === 0 && !row.markedUnread) || this.marking.has(id)) continue;
      this.marking.add(id);
      c.markRead(id)
        .catch((e) => this.log(`read mark failed: ${(e as Error).message}`))
        .finally(() => this.marking.delete(id));
    }
  }

  private onNotify(n: NotifyEvent): void {
    this.log(`notify: chat ${n.chat}, author ${n.author ? "set" : "empty"}, preview ${n.preview ? "set" : "empty"}`);
    this.quick.noteArrival(n);
    if (!vscode.workspace.getConfiguration("kourier").get<boolean>("notifications", true)) return;
    const p = this.panels.get(n.chat);
    if (p?.active && vscode.window.state.focused) return;
    this.quick.toast(n);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const p of [...this.panels.values()]) p.dispose();
    this.panels.clear();
    for (const v of [...this.viewers.values()]) v.dispose();
    this.viewers.clear();
    this.link?.dispose();
    this.current?.dispose();
    this.current = undefined;
    for (const s of this.subs) s.dispose();
    this.avatars.dispose();
  }
}
