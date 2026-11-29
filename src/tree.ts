// SPDX-License-Identifier: AGPL-3.0-only
// The chat list in the side bar: one row per chat with its avatar, the last message, and the
// unread count as the row's decoration; the view's badge is the unread total.

import * as vscode from "vscode";
import type { Avatars } from "./avatars";
import type { Client } from "./client";
import type { ChatRow } from "./wire";

/** The scheme of the rows' resource URIs (only for the decorations). */
export const SCHEME = "kourier-chat";

export function chatUri(id: number): vscode.Uri {
  return vscode.Uri.from({ scheme: SCHEME, path: `/${id}` });
}

/** The badge text of an unread count: VS Code shows two characters at most. */
export function badgeText(n: number): string {
  return n > 99 ? "99" : String(n);
}

export function previewLine(c: ChatRow): string {
  if (c.typing || !c.previewAuthor) return c.preview;
  return `${c.previewAuthor}: ${c.preview}`;
}

export class ChatTree implements vscode.TreeDataProvider<ChatRow>, vscode.FileDecorationProvider {
  private readonly changed = new vscode.EventEmitter<ChatRow | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly decorations = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this.decorations.event;
  view?: vscode.TreeView<ChatRow>;
  private shownUnread = new Map<number, string>();

  /** A new engine: what was shown for its ids is void. */
  reset(): void {
    this.shownUnread = new Map();
  }

  constructor(
    private readonly client: () => Client | undefined,
    private readonly avatars: Avatars,
  ) {}

  /** The list or the unread counts changed. */
  refresh(): void {
    const c = this.client();
    const rows = c?.chats ?? [];
    const changedUris: vscode.Uri[] = [];
    const now = new Map<number, string>();
    for (const r of rows) {
      const key = `${r.unread}/${r.mentions}/${r.markedUnread}/${r.muted}`;
      now.set(r.id, key);
      if (this.shownUnread.get(r.id) !== key) changedUris.push(chatUri(r.id));
    }
    for (const id of this.shownUnread.keys()) if (!now.has(id)) changedUris.push(chatUri(id));
    this.shownUnread = now;
    this.changed.fire(undefined);
    if (changedUris.length) this.decorations.fire(changedUris);
    if (this.view) {
      const total = c?.unreadTotal ?? 0;
      this.view.badge = total
        ? { value: total, tooltip: total === 1 ? "1 unread message" : `${total} unread messages` }
        : undefined;
    }
  }

  getChildren(element?: ChatRow): ChatRow[] {
    if (element) return [];
    return this.client()?.chats ?? [];
  }

  getTreeItem(c: ChatRow): vscode.TreeItem {
    const item = new vscode.TreeItem(c.title || " ", vscode.TreeItemCollapsibleState.None);
    item.id = `chat-${c.id}`;
    item.resourceUri = chatUri(c.id);
    item.description = previewLine(c);
    const tip = new vscode.MarkdownString();
    tip.appendText(c.title);
    if (c.timeLabel) tip.appendText(`  ·  ${c.timeLabel}`);
    if (c.preview) {
      tip.appendMarkdown("\n\n");
      tip.appendText(previewLine(c));
    }
    item.tooltip = tip;
    item.iconPath = this.icon(c);
    item.command = { command: "kourier.openChat", title: "Open Chat", arguments: [c.id] };
    item.contextValue = c.group ? "group" : "person";
    item.accessibilityInformation = {
      label: c.unread ? `${c.title}, ${c.unread} unread, ${previewLine(c)}` : `${c.title}, ${previewLine(c)}`,
    };
    return item;
  }

  /** The avatar if it is written, else the monogram; asks for the picture once. */
  icon(c: { id: number; title: string; avatar: string | null }): vscode.Uri {
    if (c.avatar) {
      const have = this.avatars.cached(c.avatar);
      if (have) return have;
      this.avatars.photo(c.avatar).then((uri) => {
        if (uri) this.changed.fire(undefined);
      });
    }
    return this.avatars.monogram(c.title, c.id);
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== SCHEME) return undefined;
    const id = Number(uri.path.slice(1));
    const c = this.client()?.chat(id);
    if (!c) return undefined;
    if (c.unread > 0) {
      const d = new vscode.FileDecoration(
        badgeText(c.unread),
        c.mentions ? `${c.unread} unread, ${c.mentions} mentioning you` : `${c.unread} unread`,
        c.muted ? undefined : new vscode.ThemeColor("list.highlightForeground"),
      );
      return d;
    }
    if (c.markedUnread) return new vscode.FileDecoration("●", "Marked as unread");
    return undefined;
  }
}
