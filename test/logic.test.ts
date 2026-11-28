// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { deleteChoices, deleteQuestion, messageText, reactionPicks } from "../src/messages";
import type { MessageActions } from "../src/wire";

// The page's own logic file (plain JS, shared with the page).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const L: any = createRequire(__filename)("../../media/logic.js");

const acts = (o: Partial<MessageActions> = {}): MessageActions => ({
  reply: false, react: false, edit: false, copy: false, deleteForMe: false, deleteForEveryone: false, takeBack: false, ...o,
});
const msg = (o: Record<string, unknown> = {}) => ({
  kind: "message", message: 7, own: false, author: "Bob", receipt: "none", reactions: [],
  blocks: [{ type: "text", spans: [{ text: "hello" }, { text: " world" }] }], actions: acts(), ...o,
});

test("menu context carries exactly what actions allow", () => {
  const ctx = L.menuContext(3, msg({ actions: acts({ reply: true, edit: true, deleteForMe: true }) }));
  assert.equal(ctx.webviewSection, "message");
  assert.equal(ctx.preventDefaultContextMenuItems, true);
  assert.equal(ctx.chat, 3);
  assert.equal(ctx.message, 7);
  assert.deepEqual(
    Object.entries(ctx).filter(([k, v]) => k.startsWith("kourier") && v === true).map(([k]) => k),
    ["kourierReply", "kourierEdit", "kourierDelete"],
  );
  const tb = L.menuContext(3, msg({ receipt: "failed", actions: acts({ takeBack: true, deleteForMe: true, deleteForEveryone: true }) }));
  assert.equal(tb.kourierTakeBack, true);
  assert.equal(tb.kourierDelete, false);
  assert.equal(tb.kourierFailed, true);
  assert.equal(L.menuContext(3, msg()).kourierDelete, false);
});

test("delete buttons follow the flags", () => {
  assert.deepEqual(deleteChoices(acts({ deleteForMe: true, deleteForEveryone: true }), false).map((c) => c.label), ["Delete for Everyone", "Delete for Me"]);
  assert.deepEqual(deleteChoices(acts({ deleteForMe: true }), false), [{ label: "Delete for Me", forEveryone: false }]);
  assert.deepEqual(deleteChoices(acts({ takeBack: true, deleteForMe: true }), false), [{ label: "Cancel Sending", forEveryone: false }]);
  assert.equal(deleteChoices(acts({ takeBack: true }), true)[0].label, "Delete");
  assert.deepEqual(deleteChoices(acts(), false), []);
  assert.equal(deleteQuestion(acts({ deleteForMe: true })).title, "Delete Message?");
});

test("message text and reaction picks", () => {
  assert.equal(messageText(msg() as never), "hello world");
  assert.equal(messageText({ blocks: [{ type: "text", spans: [{ text: "a" }] }, { type: "code", lang: "rs", code: "x" }] } as never), "a\nx");
  const none = reactionPicks({ reactions: [] });
  assert.equal(none.length, 10);
  assert.ok(none.every((p) => !p.remove));
  const mine = reactionPicks({ reactions: [{ emoji: "🔥", count: 1, mine: true }] });
  assert.deepEqual(mine[0], { label: "Remove My Reaction", emoji: "🔥", remove: true });
  assert.equal(mine.find((p) => p.emoji === "🔥" && p.label === "🔥")?.remove, true);
});

test("selection moves skip markers and stop at the ends", () => {
  const rows = [{ kind: "date" }, msg({ message: 1 }), { kind: "unread" }, msg({ message: 2 }), msg({ message: 3 })];
  assert.equal(L.move(rows, -1, "up"), 4);
  assert.equal(L.move(rows, -1, "down"), 1);
  assert.equal(L.move(rows, 1, "down"), 3);
  assert.equal(L.move(rows, 4, "down"), 4);
  assert.equal(L.move(rows, 3, "up"), 1);
  assert.equal(L.move(rows, 1, "up"), 1);
  assert.equal(L.move(rows, 3, "home"), 1);
  assert.equal(L.move(rows, 1, "end"), 4);
  assert.equal(L.move([{ kind: "date" }], -1, "up"), -1);
});

test("composer: reply, edit, cancel and the draft", () => {
  let s = L.composer();
  assert.equal(L.submit(s, "  "), null);
  assert.deepEqual(L.submit(s, "hi"), { type: "send", text: "hi", replyTo: null });
  s = L.startReply(s, msg({ message: 9, blocks: [{ type: "text", spans: [{ text: "a  long\nline" }] }] }));
  assert.deepEqual(s.reply, { message: 9, author: "Bob", snippet: "a long line" });
  assert.deepEqual(L.submit(s, "re"), { type: "send", text: "re", replyTo: 9 });
  // Edit keeps the draft and the reply; Escape brings both back.
  s = L.startEdit(s, "my draft", 4, 17);
  assert.equal(s.reply, null);
  // The offer the editor was given travels with the save.
  assert.deepEqual(L.submit(s, "new"), { type: "editSend", message: 4, text: "new", offer: 17, hiddenLost: false });
  assert.deepEqual(L.submit(L.startEdit(L.composer(), "", 4), "x"), { type: "editSend", message: 4, text: "x", offer: null, hiddenLost: false });
  assert.equal(L.startReply(s, msg()), s);
  const c = L.cancel(s);
  assert.equal(c.text, "my draft");
  assert.equal(c.state.reply.message, 9);
  assert.equal(c.state.edit, null);
  // Opening another edit keeps the first draft.
  const s2 = L.startEdit(L.startEdit(L.composer(), "d0", 1), "edited text", 2);
  assert.equal(L.cancel(s2).text, "d0");
  assert.equal(L.draftToKeep(s2, "edited text"), "d0");
  // A finished edit restores the draft; a finished reply just ends.
  assert.equal(L.finish(s).text, "my draft");
  assert.deepEqual(L.finish(L.startReply(L.composer(), msg())).state.reply, null);
  assert.equal(L.cancel(L.composer()).handled, false);
  assert.equal(L.cancel(L.startReply(L.composer(), msg())).handled, true);
});

test("snippet cuts long text", () => {
  const long = "x".repeat(200);
  assert.equal(Array.from(L.snippet(msg({ blocks: [{ type: "text", spans: [{ text: long }] }] }), 20)).length, 20);
});

test("edit-edit-in-progress-lost-on-tab-switch: the edit survives a dropped page", () => {
  let s = L.startReply(L.composer(), msg({ message: 9 }));
  s = L.startEdit(s, "my draft", 4, 17);
  const kept = JSON.parse(JSON.stringify(L.stateToKeep(s, "typed edit")));
  const r = L.restore(kept);
  assert.equal(r.text, "typed edit");
  assert.deepEqual(r.state.edit, { message: 4, offer: 17, hiddenLost: false });
  // Enter still sends the edit with the same offer.
  assert.deepEqual(L.submit(r.state, r.text), { type: "editSend", message: 4, text: "typed edit", offer: 17, hiddenLost: false });
  // Escape brings back the hidden draft and the reply.
  const c = L.cancel(r.state);
  assert.equal(c.text, "my draft");
  assert.equal(c.state.reply.message, 9);
  // Without an edit only the draft is kept; an empty state restores nothing.
  assert.deepEqual(L.stateToKeep(L.composer(), "d"), { draft: "d" });
  assert.deepEqual(L.restore({ draft: "d" }), { state: L.composer(), text: "d" });
  assert.deepEqual(L.restore(undefined), { state: L.composer(), text: "" });
});

test("edit-failed-edit-while-hidden-becomes-new-message: a failed edit comes back as an edit", () => {
  // The page was dropped: a plain composer gets the failure of an edit.
  const f = L.failed(L.composer(), "", { reason: "x", text: "T", message: 4, offer: 17 });
  assert.equal(f.text, "T");
  assert.deepEqual(f.state.edit, { message: 4, offer: 17, hiddenLost: false });
  assert.deepEqual(L.submit(f.state, "T"), { type: "editSend", message: 4, text: "T", offer: 17, hiddenLost: false });
  // A draft typed meanwhile is kept hidden, not lost.
  const g = L.failed(L.composer(), "other", { reason: "x", text: "T", message: 4, offer: null });
  assert.equal(L.cancel(g.state).text, "other");
  // The page was not dropped: the edit stays and the text only comes back into an empty composer.
  const e = L.startEdit(L.composer(), "", 4, 17);
  assert.equal(L.failed(e, "", { reason: "x", text: "T", message: 4, offer: 17 }).state, e);
  assert.equal(L.failed(e, "more", { reason: "x", text: "T", message: 4, offer: 17 }).text, null);
  // A failed new message is still a plain message.
  const p = L.failed(L.composer(), "", { reason: "x", text: "T" });
  assert.equal(p.state.edit, null);
  assert.equal(p.text, "T");
});

test("edit-caption-cannot-be-emptied-from-vscode: a blank edit is sent, a blank message is not", () => {
  const s = L.startEdit(L.composer(), "", 4, 17);
  assert.deepEqual(L.submit(s, ""), { type: "editSend", message: 4, text: "", offer: 17, hiddenLost: false });
  assert.deepEqual(L.submit(s, "  "), { type: "editSend", message: 4, text: "  ", offer: 17, hiddenLost: false });
  assert.equal(L.submit(L.composer(), " "), null);
});

test("a reply being written survives a dropped page", () => {
  const s = L.startReply(L.composer(), msg({ message: 9, author: "Ann" }));
  const kept = JSON.parse(JSON.stringify(L.stateToKeep(s, "my answer")));
  const r = L.restore(kept);
  assert.equal(r.text, "my answer");
  assert.deepEqual(r.state.reply, s.reply);
  assert.deepEqual(L.submit(r.state, r.text), { type: "send", text: "my answer", replyTo: 9 });
  // A damaged or old state gives no reply; the draft still comes back.
  assert.deepEqual(L.restore({ draft: "d", reply: { message: "9" } }), { state: L.composer(), text: "d" });
  assert.equal(L.restore({ draft: "d", reply: { message: 9 } }).state.reply.author, "");
  // Without a reply nothing more is kept than the draft.
  assert.deepEqual(L.stateToKeep(L.cancel(s).state, "d"), { draft: "d" });
});

test("edit-hidden-lost: a quiet note while editing a message with hidden text the composer cannot show", () => {
  const note = "Some hidden text can't be shown here. It stays hidden where you leave the text around it unchanged.";
  let s = L.startReply(L.composer(), msg({ message: 9 }));
  s = L.startEdit(s, "my draft", 4, 17, true);
  assert.equal(L.editNote(s), note);
  // Only while editing such a message.
  assert.equal(L.editNote(L.startEdit(L.composer(), "", 4, 17)), "");
  assert.equal(L.editNote(L.startEdit(L.composer(), "", 4, 17, false)), "");
  assert.equal(L.editNote(L.composer()), "");
  assert.equal(L.editNote(L.startReply(L.composer(), msg({ message: 9 }))), "");
  assert.equal(L.editNote(L.cancel(s).state), "");
  assert.equal(L.editNote(L.finish(s).state), "");
  // Another edit opened over it says its own.
  assert.equal(L.editNote(L.startEdit(s, "x", 5, 18, false)), "");
  // It survives a dropped page; a state kept by older page code has no note.
  const kept = JSON.parse(JSON.stringify(L.stateToKeep(s, "typed edit")));
  const r = L.restore(kept);
  assert.equal(L.editNote(r.state), note);
  assert.equal(L.cancel(r.state).text, "my draft");
  assert.equal(L.editNote(L.restore({ draft: "d", edit: { message: 4, offer: 17 }, text: "t" }).state), "");
  // The save carries it; a failure brings it back when the page was dropped meanwhile.
  const action = L.submit(s, "new");
  assert.deepEqual(action, { type: "editSend", message: 4, text: "new", offer: 17, hiddenLost: true });
  const f = L.failed(L.composer(), "", { reason: "x", text: "new", message: 4, offer: 17, hiddenLost: action.hiddenLost });
  assert.equal(L.editNote(f.state), note);
  // A failure from an older host without the field: the edit comes back without a note.
  assert.equal(L.editNote(L.failed(L.composer(), "", { reason: "x", text: "T", message: 4, offer: 17 }).state), "");
  // The page was not dropped: the open edit keeps its own note.
  assert.equal(L.failed(s, "", { reason: "x", text: "new", message: 4, offer: 17 }).state, s);
});

test("Send to Chat: how the snippet joins the draft", () => {
  assert.equal(L.joinDraft("", "a\nb"), "a\nb\n");
  assert.equal(L.joinDraft("", "a\n"), "a\n");
  assert.equal(L.joinDraft("hi", "x"), "hi\n\nx\n");
  assert.equal(L.joinDraft("hi\n", "x"), "hi\n\nx\n");
  assert.equal(L.joinDraft("hi\n\n", "x"), "hi\n\nx\n");
  assert.equal(L.joinDraft("hi\n\n\n", "x"), "hi\n\n\nx\n");
  // twice in a row: the second lands after the first with a blank line between
  assert.equal(L.joinDraft(L.joinDraft("", "one"), "two"), "one\n\ntwo\n");
});
