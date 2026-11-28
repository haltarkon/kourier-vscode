// SPDX-License-Identifier: AGPL-3.0-only
// Pure rules of the chat switcher (no VS Code): the order of "Go to Chat…", what its rows say,
// and the cycle of "Next / Previous Unread Chat". Tested without VS Code.

import type { ChatRow } from "./wire";

/** A chat the person has not read: unread messages, or marked unread by hand. */
export function isUnread(c: Pick<ChatRow, "unread" | "markedUnread">): boolean {
  return c.unread > 0 || c.markedUnread;
}

/**
 * Every chat for the switcher: unread ones first, each group by last activity (newest first).
 * Equal activity keeps the list's own order.
 */
export function orderChats(chats: readonly ChatRow[]): ChatRow[] {
  return chats
    .map((c, i) => ({ c, i }))
    .sort((a, b) => {
      const ua = isUnread(a.c) ? 0 : 1;
      const ub = isUnread(b.c) ? 0 : 1;
      return ua - ub || b.c.lastActivity - a.c.lastActivity || a.i - b.i;
    })
    .map((x) => x.c);
}

const NETWORKS: Record<string, string> = {
  signal: "Signal",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  threema: "Threema",
  fake: "Test Network",
};

export function networkName(key: string): string {
  return NETWORKS[key.toLowerCase()] ?? (key ? key[0].toUpperCase() + key.slice(1) : "");
}

/** The switcher row's description: the unread count, then network and account. */
export function chatDescription(c: ChatRow, accountName: string | undefined): string {
  const parts: string[] = [];
  if (c.unread > 0) parts.push(`${c.unread} unread`);
  else if (c.markedUnread) parts.push("marked unread");
  const net = networkName(c.network);
  parts.push(accountName ? `${net} ${accountName}` : net);
  return parts.filter(Boolean).join(" · ");
}

/**
 * The unread chat after (`dir` 1) or before (`dir` -1) `current` in the list's own order, wrapping
 * around. `current` may be read by now (opening it marked it): its place in the list still counts.
 * No current chat: the first (next) or the last (previous) unread one. Undefined: none is unread.
 */
export function cycleUnread(chats: readonly ChatRow[], current: number | undefined, dir: 1 | -1): ChatRow | undefined {
  const n = chats.length;
  if (!chats.some(isUnread)) return undefined;
  const at = current === undefined ? -1 : chats.findIndex((c) => c.id === current);
  let i = at < 0 ? (dir === 1 ? -1 : n) : at;
  for (let k = 0; k < n; k++) {
    i = (i + dir + n) % n;
    if (isUnread(chats[i]) && chats[i].id !== current) return chats[i];
  }
  // The only unread chat is the current one.
  return chats.find(isUnread);
}

/** The status bar item's words. */
export function unreadLabel(total: number): string {
  return total === 0 ? "No unread messages" : total === 1 ? "1 unread message" : `${total} unread messages`;
}

export function statusText(total: number): string {
  return total > 0 ? `$(comment-discussion) ${total}` : "$(comment-discussion)";
}
