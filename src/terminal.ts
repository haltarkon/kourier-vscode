// SPDX-License-Identifier: AGPL-3.0-only
// What each terminal's latest command printed, read through VS Code's shell integration. A
// shell execution's `read()` yields only what is written after the first read, so it starts at
// once; per terminal only the latest execution is kept (a rolling window of its raw output).

import * as vscode from "vscode";

/** The raw output window kept per terminal. */
export const WINDOW = 256 * 1024;

export interface Run {
  /** The execution this run belongs to. */
  execution: vscode.TerminalShellExecution;
  commandLine: string;
  /** The end of the raw output: at most `WINDOW` characters, starting at a line start once the
   * output was longer (the cut line is dropped, so no escape sequence is left half). */
  raw: string;
  /** Line breaks seen in all of it (also those that left the window). */
  lineBreaks: number;
  done: boolean;
  exitCode: number | undefined;
}

export class TerminalWatch implements vscode.Disposable {
  private readonly runs = new Map<vscode.Terminal, Run>();
  private readonly subs: vscode.Disposable[] = [];

  constructor() {
    this.subs.push(
      vscode.window.onDidStartTerminalShellExecution((e) => void this.read(e.terminal, e.execution)),
      vscode.window.onDidEndTerminalShellExecution((e) => {
        const run = this.runs.get(e.terminal);
        if (run && run.execution === e.execution) {
          // the command line can be unsure (or empty) at the start and settled by the end
          if (e.execution.commandLine.value) run.commandLine = e.execution.commandLine.value;
          run.done = true;
          run.exitCode = e.exitCode;
        }
      }),
      vscode.window.onDidCloseTerminal((t) => this.runs.delete(t)),
    );
  }

  /** Lines of a run's output that left its window (line breaks seen less those still kept). */
  static gone(run: Run): number {
    let kept = 0;
    for (let i = run.raw.indexOf("\n"); i >= 0; i = run.raw.indexOf("\n", i + 1)) kept++;
    return Math.max(0, run.lineBreaks - kept);
  }

  /** The latest run of a terminal, if shell integration saw one. */
  last(t: vscode.Terminal): Run | undefined {
    return this.runs.get(t);
  }

  private async read(terminal: vscode.Terminal, execution: vscode.TerminalShellExecution): Promise<void> {
    const run: Run = { execution, commandLine: execution.commandLine.value ?? "", raw: "", lineBreaks: 0, done: false, exitCode: undefined };
    this.runs.set(terminal, run);
    try {
      for await (const data of execution.read()) {
        if (this.runs.get(terminal) !== run) return; // a newer command took over
        run.raw += data;
        for (let i = data.indexOf("\n"); i >= 0; i = data.indexOf("\n", i + 1)) run.lineBreaks++;
        if (run.raw.length > WINDOW) {
          const end = run.raw.slice(-WINDOW);
          const nl = end.indexOf("\n");
          run.raw = nl >= 0 ? end.slice(nl + 1) : end;
        }
      }
    } catch {
      // the terminal went away while reading
    }
  }

  dispose(): void {
    for (const s of this.subs) s.dispose();
    this.runs.clear();
  }
}
