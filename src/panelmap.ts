// SPDX-License-Identifier: AGPL-3.0-only
// Two small rules of the extension's tab bookkeeping, pure so a test can pin them.

/** A closed tab leaves the map, unless a newer tab of the same chat took its place (then it stays). */
export function forgetPanel<P>(panels: Map<number, P>, id: number, panel: P): boolean {
  if (panels.get(id) !== panel) return false;
  panels.delete(id);
  return true;
}

/**
 * After a new engine reopened the chat tabs (each comes to the front of its column), what was in front is in front
 * again: the Link tab that waits (`"link"`), or the chat tab of that chat.
 */
export function revealFront(
  front: "link" | number | undefined,
  link: { reveal(): void } | undefined,
  panels: ReadonlyMap<number, { reveal(): void }>,
): void {
  if (front === "link") link?.reveal();
  else if (front !== undefined) panels.get(front)?.reveal();
}
