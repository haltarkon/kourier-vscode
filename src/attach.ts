// SPDX-License-Identifier: AGPL-3.0-only
// Attach File…: the open dialog for files and folders, and the file: URIs of Send as Attachment.

import * as vscode from "vscode";
import { stubbedPaths } from "./stripcore";
import { testHook } from "./testhooks";

/** The dialog of the paperclip and of Attach File…: many files and folders; their paths. */
export async function pickPaths(): Promise<string[]> {
  const stub = stubbedPaths(testHook("KOURIER_TEST_OPEN_DIALOG"));
  if (stub) return stub;
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: true,
    openLabel: "Attach",
    title: "Attach File",
  });
  return (picked ?? []).filter((u) => u.scheme === "file").map((u) => u.fsPath);
}

/** The `file:` URIs of an Explorer menu call `(uri, uris)`: their paths (other schemes are left out). */
export function filePaths(uri?: vscode.Uri, uris?: vscode.Uri[]): { paths: string[]; left: number } {
  const list = uris && uris.length ? uris : uri ? [uri] : [];
  const paths: string[] = [];
  let left = 0;
  for (const u of list) {
    if (u instanceof vscode.Uri && u.scheme === "file") {
      if (!paths.includes(u.fsPath)) paths.push(u.fsPath);
    } else left++;
  }
  return { paths, left };
}
