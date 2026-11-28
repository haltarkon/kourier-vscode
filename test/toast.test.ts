// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { quickReplyTarget, replyPrompt, toastText } from "../src/toast";
import type { ChatRow, NotifyEvent } from "../src/wire";

const n = (o: Partial<NotifyEvent> = {}): NotifyEvent => ({ chat: 1, message: 1, title: "", mentionsMe: false, author: "", preview: "", ...o });
const grp = { title: "Team", group: true };
const dm = { title: "Anna", group: false };

test("toast text from what is non-empty", () => {
  assert.equal(toastText(n({ author: "Bob", preview: "hi" }), grp), "Team: Bob: hi");
  assert.equal(toastText(n({ author: "Anna", preview: "hi" }), dm), "Anna: hi");
  assert.equal(toastText(n({ preview: "hi" }), undefined), "hi");
  assert.equal(toastText(n(), undefined), "New message");
  assert.equal(toastText(n(), dm), "New message from Anna");
  assert.equal(toastText(n(), grp), "New message in Team");
  assert.equal(toastText(n({ mentionsMe: true }), grp), "You were mentioned in Team");
});

const c = (id: number, o: Partial<ChatRow> = {}): ChatRow =>
  ({ id, title: `c${id}`, unread: 0, markedUnread: false, lastActivity: id, previewAuthor: "", preview: "", ...o }) as ChatRow;

test("quick reply target: the last notify, else the newest unread chat, else none", () => {
  const chats = [c(1, { unread: 1, lastActivity: 5, preview: "p1", previewAuthor: "A" }), c(2, { unread: 1, lastActivity: 9, preview: "p2" }), c(3)];
  assert.deepEqual(quickReplyTarget(chats, n({ chat: 3, author: "Z", preview: "zz" })), { chat: 3, author: "Z", preview: "zz" });
  assert.equal(quickReplyTarget(chats, n({ chat: 99 }))?.chat, 2);
  assert.equal(quickReplyTarget(chats, undefined)?.chat, 2);
  assert.equal(quickReplyTarget([c(1), c(2)], undefined), undefined);
});

test("reply prompt", () => {
  assert.equal(replyPrompt({ author: "Bob", preview: "hi" }), "Bob: hi");
  assert.equal(replyPrompt({ author: "", preview: "hi" }), "hi");
  assert.equal(replyPrompt({ author: "", preview: "" }), undefined);
});
