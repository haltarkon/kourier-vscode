// SPDX-License-Identifier: AGPL-3.0-only
// Pure rules of the message actions on the extension side (no VS Code): the text a copy takes,
// the delete question and its buttons, the reaction picks. The words are the Qt app's.

import type { MessageActions, MessageRow } from "./wire";

/** The text of a message for Copy Text: its text blocks and code, in order. */
export function messageText(row: Pick<MessageRow, "blocks">): string {
  const parts: string[] = [];
  for (const b of row.blocks) {
    if (b.type === "text") parts.push(b.spans.map((s) => s.text).join(""));
    else if (b.type === "code") parts.push(b.code);
  }
  return parts.join("\n");
}

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🎉", "🔥", "👀", "✅"] as const;

export interface DeleteChoice {
  label: string;
  forEveryone: boolean;
}

/**
 * The delete buttons the flags allow, as the Qt app's dialog shows them: Delete for Everyone and
 * Delete for Me; a message nobody has yet only gets the one take-back entry ("Cancel Sending",
 * "Delete" when it failed).
 */
export function deleteChoices(a: MessageActions, failed: boolean): DeleteChoice[] {
  if (a.takeBack) return [{ label: failed ? "Delete" : "Cancel Sending", forEveryone: false }];
  const out: DeleteChoice[] = [];
  if (a.deleteForEveryone) out.push({ label: "Delete for Everyone", forEveryone: true });
  if (a.deleteForMe) out.push({ label: "Delete for Me", forEveryone: false });
  return out;
}

/** The question and its explanation (the Qt app's own sentences). */
export function deleteQuestion(a: MessageActions): { title: string; detail: string } {
  if (a.takeBack) return { title: "Cancel Sending?", detail: "Nobody has the message yet. It is taken back." };
  return {
    title: "Delete Message?",
    detail: a.deleteForEveryone
      ? "Deleting it for everyone removes it from this conversation for all members. Deleting it for yourself removes it from your devices only."
      : "The message is removed from your devices. The other members keep it.",
  };
}

export interface ReactionPick {
  label: string;
  emoji: string;
  remove: boolean;
}

/**
 * The picks of React…: the common emoji (the one we reacted with removes it), and "Remove My
 * Reaction" first when one of the chips is ours.
 */
export function reactionPicks(row: Pick<MessageRow, "reactions">): ReactionPick[] {
  const mine = row.reactions.find((r) => r.mine)?.emoji;
  const out: ReactionPick[] = [];
  if (mine) out.push({ label: "Remove My Reaction", emoji: mine, remove: true });
  for (const e of QUICK_REACTIONS) out.push({ label: e, emoji: e, remove: e === mine });
  return out;
}
