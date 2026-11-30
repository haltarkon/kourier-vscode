// SPDX-License-Identifier: AGPL-3.0-only
// Kourier: Files with Location Data…: the quick pick's items from the engine's `prefs.get` words
// (pure: tested without VS Code), and the test for an engine that does not know the method.

import { RpcError } from "./rpc";
import type { PrefChoice } from "./wire";

/** The words when the engine has no `prefs.get` (an older engine). */
export const OLD_ENGINE = "This engine cannot change it; update Kourier.";

/** JSON-RPC's "method not found". */
const METHOD_NOT_FOUND = -32601;

export interface PrefPickItem {
  label: string;
  description?: string;
  detail: string;
  id: string;
  /** The standing choice: marked "Current" and opened active. */
  current: boolean;
}

/** One item per choice, in the engine's order; the standing one says "Current". */
export function prefPickItems(p: PrefChoice): PrefPickItem[] {
  return p.choices.map((c) => {
    const current = c.id === p.value;
    return { label: c.label, ...(current ? { description: "Current" } : {}), detail: c.detail, id: c.id, current };
  });
}

/** The item to open active: the standing choice (the first when none stands). */
export function activePrefItem(items: PrefPickItem[]): PrefPickItem | undefined {
  return items.find((i) => i.current) ?? items[0];
}

/** An engine without `prefs.get` answers "method not found". */
export function isMethodNotFound(e: unknown): boolean {
  return e instanceof RpcError && e.code === METHOD_NOT_FOUND;
}
