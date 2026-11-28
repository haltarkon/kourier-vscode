// SPDX-License-Identifier: AGPL-3.0-only
// Code highlighting for the chat tabs (X3): fenced code is tokenized in the extension host with
// the TextMate engine VS Code itself ships, the installed grammars and the active colour theme,
// and the page draws the tokens. The page never tokenizes (a webview has no token colours).
// THIS FILE IS THE CONTRACT between the chat tab and the highlighter: keep these exports.
import * as fs from "node:fs";
import * as vscode from "vscode";
import { HighlightEngine } from "./engine";
import type { ExtensionInfo } from "./langs";

/** One run of a line with one style. */
export interface Token {
  text: string;
  /** `#rrggbb` or `#rrggbbaa`; undefined: the editor's foreground. */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
}

export interface Highlighter {
  /** The lines of `code` as tokens, or null when the language is not known, the block is too
   *  large, or the engine did not load (the page then shows plain monospace). */
  highlight(code: string, lang: string): Promise<Token[][] | null>;
  /** The VS Code language id for a fence tag (`ts` → `typescript`, `rs` → `rust`), or undefined. */
  languageId(tag: string): string | undefined;
  /** Fires when earlier results are stale (the colour theme or the installed grammars changed). */
  readonly onDidChange: vscode.Event<void>;
  dispose(): void;
}

/** The highlighter on VS Code's own TextMate engine, the installed grammars and the active
 *  colour theme. Plain monospace (null) whenever anything fails. */
export function createHighlighter(log: (line: string) => void): Highlighter {
  const emitter = new vscode.EventEmitter<void>();
  const engine = new HighlightEngine({
    appRoot: vscode.env.appRoot,
    extensions: () => vscode.extensions.all as unknown as ExtensionInfo[],
    load: (file) => require(file),
    readText: (file) => fs.promises.readFile(file, "utf8"),
    readBinary: (file) => fs.promises.readFile(file),
    getSetting: (key) => vscode.workspace.getConfiguration().get(key),
    themeKind: () => {
      switch (vscode.window.activeColorTheme.kind) {
        case vscode.ColorThemeKind.Light: return "light";
        case vscode.ColorThemeKind.HighContrast: return "hc-dark";
        case vscode.ColorThemeKind.HighContrastLight: return "hc-light";
        default: return "dark";
      }
    },
    log,
  });
  const changed = () => {
    engine.invalidate();
    emitter.fire();
  };
  const subs = [
    vscode.window.onDidChangeActiveColorTheme(changed),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("workbench.colorTheme") || e.affectsConfiguration("editor.tokenColorCustomizations")) changed();
    }),
    vscode.extensions.onDidChange(changed),
    emitter,
  ];
  return {
    highlight: async (code, lang) => {
      try {
        return await engine.highlight(code, lang);
      } catch (e) {
        log(`highlight: failed: ${(e as Error).message}`);
        return null;
      }
    },
    languageId: (tag) => {
      try { return engine.languageId(tag); } catch { return undefined; }
    },
    onDidChange: emitter.event,
    dispose() {
      for (const s of subs) s.dispose();
    },
  };
}
