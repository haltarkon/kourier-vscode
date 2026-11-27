// SPDX-License-Identifier: AGPL-3.0-only
// Kourier in VS Code: the chat list in the side bar, each chat in a tab, all of it drawn from
// the one `kourier-engine` every window of the user shares over a socket (decisions D1-D4 of
// the research note). This file wires the pieces: the connection, the tree, the tabs, the focus
// report the engine needs for notifications and read marks, and the Link tab of a new account.

import * as vscode from "vscode";
import { Avatars } from "./avatars";
import { Client } from "./client";
import { connectOrStart, defaultSocket } from "./engine";
import { LinkPanel } from "./link";
import { pickNetwork } from "./linkflow";
import { ChatPanel, type PanelHost } from "./panel";
import { Connection } from "./rpc";
import { ChatTree } from "./tree";
import type { NotifyEvent } from "./wire";

let state: Kourier | undefined;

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
  private readonly view: vscode.TreeView<unknown>;
  private current?: Client;
  private connecting?: Promise<void>;
  private readonly panels = new Map<number, ChatPanel>();
  private link?: LinkPanel;
  private editor?: vscode.TextEditor;
  private readonly subs: vscode.Disposable[] = [];
  private disposed = false;
  /** Chats a read mark was asked for and not answered yet. */
  private marking = new Set<number>();

  constructor(context: vscode.ExtensionContext) {
    this.extensionUri = context.extensionUri;
    this.avatars = new Avatars(() => this.current);
    this.tree = new ChatTree(() => this.current, this.avatars);
    const view = vscode.window.createTreeView("kourier.chats", {
      treeDataProvider: this.tree,
      showCollapseAll: false,
    });
    this.tree.view = view;
    this.view = view as vscode.TreeView<unknown>;
    this.editor = vscode.window.activeTextEditor;
    this.subs.push(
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
    this.setState("connecting");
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
  connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    this.connecting = this.doConnect().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  private async doConnect(): Promise<void> {
    if (this.client()) return;
    const cfg = vscode.workspace.getConfiguration("kourier");
    const binary = cfg.get<string>("enginePath") || "kourier-engine";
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
      const sock = await connectOrStart({ binary, args, socket, log: (l) => this.log(l) });
      client = new Client(new Connection(sock));
      this.wire(client);
      await client.start(`vscode ${vscode.version}`);
    } catch (e) {
      this.failed(`Cannot reach the Kourier engine: ${(e as Error).message}`);
      return;
    }
    if (this.disposed) {
      client.dispose();
      return;
    }
    this.current = client;
    this.setLinkContext(client);
    this.setState("connected");
    const fixture = client.hello?.fixture ? ", test network" : "";
    this.log(
      `hello: engine ${client.hello?.engine ?? "?"}${fixture}, ${client.accounts.length} account(s), ${client.chats.length} chat(s)`,
    );
    this.tree.refresh();
    for (const p of this.panels.values()) void p.load();
    this.viewStateChanged();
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
      this.link?.onChats();
    });
    client.on("accounts", () => {
      if (client !== this.current) return;
      this.log(`${client.accounts.length} account(s)`);
      this.setLinkContext(client);
      this.link?.onAccounts();
    });
    client.on("loginView", (v) => {
      if (client === this.current) this.link?.onView(v);
    });
    client.on("chatDiff", (d) => this.panels.get(d.chat)?.onDiff(d));
    client.on("chatHeader", (h) => this.panels.get(h.chat)?.onHeader(h.header));
    client.on("notify", (n) => this.onNotify(n));
    client.on("closed", (reason) => {
      if (client !== this.current) return;
      this.log(`disconnected: ${reason}`);
      this.current = undefined;
      for (const p of this.panels.values()) p.onClosed(`Not connected: ${reason}.`);
      this.link?.onClosed(reason);
      this.tree.refresh();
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
    this.link = new LinkPanel(this, () => (this.link = undefined));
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
    const panel = new ChatPanel(id, this, () => this.panels.delete(id));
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
    const c = this.client();
    if (!c) return;
    let active: number | null = null;
    const visible: number[] = [];
    for (const [id, p] of this.panels) {
      if (p.active) active = id;
      if (p.visible) visible.push(id);
    }
    c.focus({ focused: vscode.window.state.focused, activeChat: active, visibleChats: visible });
    this.markVisibleRead();
  }

  /** A chat is read when its tab is the active one of a focused window. */
  private markVisibleRead(): void {
    const c = this.client();
    if (!c || !vscode.window.state.focused) return;
    for (const [id, p] of this.panels) {
      if (!p.active) continue;
      const row = c.chat(id);
      if (!row || (row.unread === 0 && !row.markedUnread) || this.marking.has(id)) continue;
      this.marking.add(id);
      c.markRead(id)
        .catch((e) => this.log(`read mark failed: ${(e as Error).message}`))
        .finally(() => this.marking.delete(id));
    }
  }

  private onNotify(n: NotifyEvent): void {
    if (!vscode.workspace.getConfiguration("kourier").get<boolean>("notifications", true)) return;
    const p = this.panels.get(n.chat);
    if (p?.active && vscode.window.state.focused) return;
    const row = this.client()?.chat(n.chat);
    const title = row?.title || n.title || "a chat";
    const text = n.mentionsMe
      ? `You were mentioned in ${title}`
      : row?.group
        ? `New message in ${title}`
        : `New message from ${title}`;
    void vscode.window.showInformationMessage(text, "Open").then((pick) => {
      if (pick) this.openChat(n.chat);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const p of [...this.panels.values()]) p.dispose();
    this.panels.clear();
    this.link?.dispose();
    this.current?.dispose();
    this.current = undefined;
    for (const s of this.subs) s.dispose();
    this.avatars.dispose();
  }
}
