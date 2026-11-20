// SPDX-License-Identifier: AGPL-3.0-only
// Applying the engine's list ops (kourier-wire `ListDiff::apply`, the same rules).

import type { ListDiff } from "./wire";

/** Applies `ops` in order to `list` (in place) and returns it. */
export function applyOps<R>(list: R[], ops: ListDiff<R>[]): R[] {
  for (const op of ops) {
    switch (op.op) {
      case "reset":
        list.splice(0, list.length, ...op.rows);
        break;
      case "insert": {
        const at = Math.min(op.at, list.length);
        list.splice(at, 0, ...op.rows);
        break;
      }
      case "remove": {
        const at = Math.min(op.at, list.length);
        list.splice(at, Math.min(op.n, list.length - at));
        break;
      }
      case "move":
        if (op.from < list.length) {
          const [row] = list.splice(op.from, 1);
          list.splice(Math.min(op.to, list.length), 0, row);
        }
        break;
      case "change":
        if (op.at < list.length) list[op.at] = op.row;
        break;
    }
  }
  return list;
}
