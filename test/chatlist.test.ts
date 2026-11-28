// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatDescription, cycleUnread, orderChats, statusText, unreadLabel } from "../src/chatlist";
import type { ChatRow } from "../src/wire";

const row = (id: number, o: Partial<ChatRow> = {}): ChatRow =>
  ({ id, title: `c${id}`, network: "signal", unread: 0, markedUnread: false, lastActivity: id, ...o }) as ChatRow;

test("Go to Chat: unread first, each group newest first", () => {
  const list = [row(1, { lastActivity: 50 }), row(2, { unread: 1, lastActivity: 10 }), row(3, { markedUnread: true, lastActivity: 20 }), row(4, { lastActivity: 60 })];
  assert.deepEqual(orderChats(list).map((c) => c.id), [3, 2, 4, 1]);
});

test("description: unread count, network and account", () => {
  assert.equal(chatDescription(row(1, { unread: 3 }), "Anna"), "3 unread · Signal Anna");
  assert.equal(chatDescription(row(1, { network: "whatsapp" }), undefined), "WhatsApp");
  assert.equal(chatDescription(row(1, { markedUnread: true }), "x"), "marked unread · Signal x");
});

test("unread cycle follows the list order and wraps", () => {
  const list = [row(1, { unread: 1 }), row(2), row(3, { unread: 2 }), row(4)];
  assert.equal(cycleUnread(list, undefined, 1)?.id, 1);
  assert.equal(cycleUnread(list, undefined, -1)?.id, 3);
  assert.equal(cycleUnread(list, 1, 1)?.id, 3);
  assert.equal(cycleUnread(list, 3, 1)?.id, 1);
  assert.equal(cycleUnread(list, 1, -1)?.id, 3);
  // The current chat was read by opening it: its place still counts.
  assert.equal(cycleUnread(list, 2, 1)?.id, 3);
  assert.equal(cycleUnread(list, 2, -1)?.id, 1);
  assert.equal(cycleUnread(list, 1, 1)?.id, 3);
  assert.equal(cycleUnread([row(1), row(2)], 1, 1), undefined);
  assert.equal(cycleUnread([row(1, { unread: 1 }), row(2)], 1, 1)?.id, 1);
});

test("status bar words", () => {
  assert.equal(statusText(0), "$(comment-discussion)");
  assert.equal(statusText(4), "$(comment-discussion) 4");
  assert.equal(unreadLabel(1), "1 unread message");
  assert.equal(unreadLabel(5), "5 unread messages");
});
