// SPDX-License-Identifier: AGPL-3.0-only
// The private runtime directory's leftovers (no VS Code import: unit-tested).

import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Removes the avatar directories of extension hosts that are gone: a window that was killed
 * never ran `dispose`. Each directory is named after its process (`avatars-<pid>-…`).
 */
export function sweepAvatarDirs(base: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(base);
  } catch {
    return;
  }
  for (const name of names) {
    const pid = Number(/^avatars-(\d+)-/.exec(name)?.[1]);
    if (!pid || pid === process.pid || alive(pid)) continue;
    fs.rmSync(path.join(base, name), { recursive: true, force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
