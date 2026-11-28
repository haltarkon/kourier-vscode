// SPDX-License-Identifier: AGPL-3.0-only
// Pure rules of the notification toast and of Quick Reply's target (no VS Code).

import type { ChatRow, NotifyEvent } from "./wire";

/**
 * The toast's words, "<title>: <author>: <preview>" from what is non-empty. A direct chat's
 * author is its title, so it is not repeated. Nothing known at all: "New message".
 */
export function toastText(n: NotifyEvent, row: Pick<ChatRow, "title" | "group"> | undefined): string {
  const title = (row?.title || n.title || "").trim();
  const author = n.author.trim();
  const preview = n.preview.trim();
  const who = author && author !== title && (row?.group ?? true) ? author : "";
  if (!author && !preview) {
    if (!title) return "New message";
    if (n.mentionsMe) return `You were mentioned in ${title}`;
    return row?.group ? `New message in ${title}` : `New message from ${title}`;
  }
  return [title, who, preview].filter(Boolean).join(": ");
}

export interface ReplyTarget {
  chat: number;
  /** Shown as "<author>: <preview>" above the input when known. */
  author: string;
  preview: string;
}

/** What Quick Reply answers: the last notification of this session, else the newest unread chat. */
export function quickReplyTarget(chats: readonly ChatRow[], last: NotifyEvent | undefined): ReplyTarget | undefined {
  if (last) {
    const row = chats.find((c) => c.id === last.chat);
    if (row) {
      const author = last.author || row.previewAuthor;
      return { chat: row.id, author, preview: last.preview || (last.author ? "" : row.preview) };
    }
  }
  let best: ChatRow | undefined;
  for (const c of chats) {
    if (c.unread <= 0 && !c.markedUnread) continue;
    if (!best || c.lastActivity > best.lastActivity) best = c;
  }
  return best && { chat: best.id, author: best.previewAuthor, preview: best.preview };
}

/** The input box's prompt: "<author>: <preview>", or what is known of it. */
export function replyPrompt(t: Pick<ReplyTarget, "author" | "preview">): string | undefined {
  return [t.author, t.preview].filter(Boolean).join(": ") || undefined;
}
