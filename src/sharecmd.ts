// SPDX-License-Identifier: AGPL-3.0-only
// Send to Chat, the VS Code side: gathers the text of the editor, files, changes or terminal and
// builds the snippet with the rules of `share.ts`. The snippet only goes into a chat's composer.

import * as path from "node:path";
import * as vscode from "vscode";
import {
  block, fenceLang, header, headerPath, selectionLines, snippet, START_BUDGET, stripTerminal,
  type BlockInput,
} from "./share";
import { TerminalWatch } from "./terminal";

type Piece = Omit<BlockInput, "budget">;

const MAX_FILE = 16 * 1024 * 1024;

/** The header's path for a document (see `headerPath`). */
export function docPath(uri: vscode.Uri): string {
  if (uri.scheme === "untitled") return path.basename(uri.path);
  const inside = !!vscode.workspace.getWorkspaceFolder(uri);
  return headerPath(vscode.workspace.asRelativePath(uri), inside, path.basename(uri.path));
}

/** The active editor's non-empty selections, each its own block, else the whole file. */
export function fromEditor(): string | undefined {
  const ed = vscode.window.activeTextEditor;
  if (!ed) {
    void vscode.window.showInformationMessage("Open a file first.");
    return undefined;
  }
  const doc = ed.document;
  const p = docPath(doc.uri);
  const lang = fenceLang(doc.languageId);
  const sels = [...ed.selections].filter((s) => !s.isEmpty).sort((a, b) => a.start.compareTo(b.start));
  if (!sels.length) return snippet([{ title: header(p), lang, code: doc.getText() }]);
  const pieces: Piece[] = [];
  for (const s of sels) {
    const r = selectionLines({
      startLine: s.start.line, startChar: s.start.character, endLine: s.end.line, endChar: s.end.character, lineCount: doc.lineCount,
    });
    if (!r) continue;
    const code = r.exact
      ? doc.getText(s)
      : doc.getText(new vscode.Range(r.from - 1, 0, r.to - 1, doc.lineAt(r.to - 1).text.length));
    pieces.push({ title: header(p, r.from, r.exact ? r.from : r.to), lang, code });
  }
  return snippet(pieces, "selections");
}

/** Every selected file of the Explorer or a tab, each its own block, sharing the budget. */
export async function fromFiles(uri?: vscode.Uri, uris?: vscode.Uri[]): Promise<string | undefined> {
  const list = uris && uris.length ? uris : uri ? [uri] : vscode.window.activeTextEditor ? [vscode.window.activeTextEditor.document.uri] : [];
  if (!list.length) {
    void vscode.window.showInformationMessage("Select a file first.");
    return undefined;
  }
  const pieces: Piece[] = [];
  for (const u of list) {
    const name = path.basename(u.path);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === u.toString());
    if (!open && u.scheme === "file") {
      try {
        const st = await vscode.workspace.fs.stat(u);
        if (st.size > MAX_FILE) {
          void vscode.window.showInformationMessage(`${name} is too large to send.`);
          continue;
        }
        const head = await vscode.workspace.fs.readFile(u);
        if (head.subarray(0, 8192).includes(0)) {
          void vscode.window.showInformationMessage(`${name} is not a text file.`);
          continue;
        }
      } catch (e) {
        void vscode.window.showWarningMessage(`${name}: ${(e as Error).message}`);
        continue;
      }
    }
    let doc: vscode.TextDocument;
    try {
      doc = open ?? (await vscode.workspace.openTextDocument(u));
    } catch {
      void vscode.window.showInformationMessage(`${name} is not a text file.`);
      continue;
    }
    if (doc.getText(new vscode.Range(0, 0, Math.min(doc.lineCount, 200), 0)).slice(0, 8192).includes("\0")) {
      void vscode.window.showInformationMessage(`${name} is not a text file.`);
      continue;
    }
    pieces.push({ title: header(docPath(doc.uri)), lang: fenceLang(doc.languageId), code: doc.getText() });
  }
  return pieces.length ? snippet(pieces, "files") : undefined;
}

/** The part of the built-in git extension's API this needs. */
interface GitRepo {
  diffWithHEAD(path: string): Promise<string>;
}
interface GitApi {
  getRepository(uri: vscode.Uri): GitRepo | null;
}

async function gitApi(): Promise<GitApi | undefined> {
  const ext = vscode.extensions.getExtension<{ enabled?: boolean; getAPI(v: 1): GitApi }>("vscode.git");
  if (!ext) return undefined;
  const exp = ext.isActive ? ext.exports : await ext.activate();
  if (!exp || exp.enabled === false) return undefined;
  return exp.getAPI(1);
}

/** What changed against HEAD in the given files (SCM menu states, or the active editor's). */
export async function fromDiff(arg?: unknown, rest?: unknown): Promise<string | undefined> {
  const states = [arg, ...(Array.isArray(rest) ? rest : [])];
  const uris: vscode.Uri[] = [];
  for (const s of states) {
    const u = s instanceof vscode.Uri ? s : (s as { resourceUri?: vscode.Uri } | undefined)?.resourceUri;
    if (u && !uris.some((x) => x.toString() === u.toString())) uris.push(u);
  }
  if (!uris.length && vscode.window.activeTextEditor) uris.push(vscode.window.activeTextEditor.document.uri);
  if (!uris.length) {
    void vscode.window.showInformationMessage("Open a file first.");
    return undefined;
  }
  const git = await gitApi();
  if (!git) {
    void vscode.window.showInformationMessage("Git is not available.");
    return undefined;
  }
  const pieces: Piece[] = [];
  for (const u of uris) {
    const repo = git.getRepository(u);
    if (!repo) {
      void vscode.window.showInformationMessage("Git is not available.");
      return undefined;
    }
    let diff = "";
    try {
      diff = await repo.diffWithHEAD(u.fsPath);
    } catch {
      diff = "";
    }
    if (!diff.trim()) {
      void vscode.window.showInformationMessage(`No changes in ${path.basename(u.path)}.`);
      continue;
    }
    pieces.push({ title: `${header(docPath(u))} changes`, lang: "diff", code: diff });
  }
  return pieces.length ? snippet(pieces, "files") : undefined;
}

/** The terminal's selection, read through the copy command; the clipboard is put back after. */
export async function fromTerminalSelection(): Promise<string | undefined> {
  const term = vscode.window.activeTerminal;
  if (!term) {
    void vscode.window.showInformationMessage("Open a terminal first.");
    return undefined;
  }
  const saved = await vscode.env.clipboard.readText();
  const sentinel = `kourier-sentinel-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let got = "";
  try {
    await vscode.env.clipboard.writeText(sentinel);
    await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
    got = await vscode.env.clipboard.readText();
  } finally {
    await vscode.env.clipboard.writeText(saved);
  }
  if (got === sentinel || !got.trim()) {
    void vscode.window.showInformationMessage("Select some terminal text first.");
    return undefined;
  }
  return block({ title: `Terminal (${term.name})`, lang: "", code: stripTerminal(got), budget: START_BUDGET }).text;
}

/** The last command and its output in the active terminal, from the shell integration. */
export function fromTerminalOutput(watch: TerminalWatch): string | undefined {
  const term = vscode.window.activeTerminal;
  if (!term) {
    void vscode.window.showInformationMessage("Open a terminal first.");
    return undefined;
  }
  const run = watch.last(term);
  if (!run) {
    void vscode.window.showInformationMessage(
      "No command output yet. Shell integration has to be on (terminal.integrated.shellIntegration.enabled) and a command run in this terminal.",
    );
    return undefined;
  }
  const exit = run.done && run.exitCode !== undefined && run.exitCode !== 0 ? `, exit code ${run.exitCode}` : "";
  return block({
    title: `Terminal (${term.name})${exit}`,
    lang: "",
    code: stripTerminal(run.raw),
    budget: START_BUDGET,
    fromEnd: true,
    prefix: `$ ${run.commandLine}`,
    gone: TerminalWatch.gone(run),
  }).text;
}
