// SPDX-License-Identifier: AGPL-3.0-only
// Media in the extension host: thumbnails (cached, fetched here, never by a webview), the core's
// tmpfs copies, saving (the CORE writes the bytes through `media.save`), the system app, text
// files as read-only editors. The pure rules are in `media.ts`.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Client } from "./client";
import {
  askBeforeSystemOpen,
  Copies,
  dataUrl,
  isLocalScheme,
  jobKey,
  keepBothName,
  languageFallback,
  Lru,
  looksBinary,
  oneComponent,
  TEXT_CAP,
  THUMB_CACHE_BYTES,
  textByName,
  type Thumb,
  type ThumbJob,
} from "./media";
import { RpcError } from "./rpc";
import { testHook, testHooksOn } from "./testhooks";
import { ErrorCode, type OpenResult } from "./wire";

/** The scheme of text files shown read-only. */
export const FILE_SCHEME = "kourier-file";

/** VS Code's own icon font (read-only, VS Code's files); `KOURIER_CODICON_PATH` overrides it (tests of the fallback). */
export function codiconFile(): string {
  return testHook("KOURIER_CODICON_PATH") || path.join(vscode.env.appRoot, "out", "media", "codicon.ttf");
}

/** The directory of VS Code's media files: one more `localResourceRoot`, nothing is copied. */
export function codiconRoot(): vscode.Uri {
  return vscode.Uri.joinPath(vscode.Uri.file(vscode.env.appRoot), "out", "media");
}

/** The resource roots of a media-showing webview: our files, the core's tmpfs copies, VS Code's font. */
export function mediaRoots(extensionUri: vscode.Uri, client: Client | undefined): vscode.Uri[] {
  const roots = [vscode.Uri.joinPath(extensionUri, "media"), codiconRoot()];
  const dir = client?.hello?.mediaDir;
  if (dir) roots.push(vscode.Uri.file(dir));
  return roots;
}

export { testHooksOn };

/** A holder of tmpfs copies: a panel's players, a hand-off to the system player. */
export type Holder = object;

export class MediaService implements vscode.TextDocumentContentProvider {
  readonly thumbs = new Lru<Thumb>(THUMB_CACHE_BYTES);
  readonly copies: Copies<Holder, OpenResult>;
  private readonly texts = new Map<string, string>();
  /**
   * Hand-offs (the Saved toast's Open, the right-click menu) of a chat with no open tab: their copies are
   * let go `handoffMs` after the hand-off. With a tab open, the tab holds them until it closes.
   */
  private readonly timed = new Map<ReturnType<typeof setTimeout>, Set<Holder>>();
  /** How long a hand-off of a chat without a tab keeps its copy (10 minutes). */
  handoffMs = Number(testHook("KOURIER_TEST_HANDOFF_MS")) || 10 * 60 * 1000;
  /** The hand-off holders of a chat's open tab (the extension sets it); undefined: no tab. */
  ownerOf: (chat: number) => Set<Holder> | undefined = () => undefined;
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;
  private readonly subs: vscode.Disposable[] = [];

  constructor(
    private readonly client: () => Client | undefined,
    private readonly log: (line: string) => void,
  ) {
    this.copies = new Copies<Holder, OpenResult>(
      (a) => this.need().mediaOpen(a),
      (a) => this.client()?.mediaClose(a) ?? Promise.resolve(),
    );
    this.subs.push(
      vscode.workspace.onDidCloseTextDocument((d) => {
        if (d.uri.scheme === FILE_SCHEME) this.texts.delete(d.uri.toString());
      }),
    );
  }

  private need(): Client {
    const c = this.client();
    if (!c) throw new Error("Kourier is not connected to its engine.");
    return c;
  }

  /** A new engine (possibly a new profile): nothing keyed on the old one's ids stays. */
  reset(): void {
    this.thumbs.clear();
    this.copies.forgetAll();
    this.clearTimed(false);
    this.texts.clear();
  }

  private clearTimed(drop: boolean): void {
    for (const [t, owner] of this.timed) {
      clearTimeout(t);
      if (drop) void this.dropSystem(owner);
    }
    this.timed.clear();
  }

  dispose(): void {
    this.clearTimed(true);
    for (const s of this.subs) s.dispose();
    this.changed.dispose();
    this.thumbs.clear();
  }

  // ---- thumbnails ----

  /** From the cache, else from the engine; only the allow-listed types become `data:` URLs. */
  async thumb(job: ThumbJob): Promise<Thumb | undefined> {
    const key = jobKey(job);
    const have = this.thumbs.get(key);
    if (have) return have;
    const r = await this.need().mediaThumb(job.attachment, job.rev, job.variant, job.edge);
    const url = dataUrl(r.mime, r.data);
    if (!url) {
      this.log(`thumbnail of attachment ${job.attachment} refused: type ${r.mime}`);
      return undefined;
    }
    const t: Thumb = { url, width: r.width, height: r.height, mime: r.mime };
    // the big viewer pictures would push hundreds of small chat thumbnails out of the one cache
    if (job.variant !== "full") this.thumbs.set(key, t, url.length);
    return t;
  }

  static isBusy(e: unknown): boolean {
    return e instanceof RpcError && e.code === ErrorCode.busy;
  }

  // ---- copies, the system app ----

  hold(attachment: number, holder: Holder): Promise<OpenResult> {
    return this.copies.hold(attachment, holder);
  }

  drop(attachment: number, holder: Holder): Promise<void> {
    return this.copies.drop(attachment, holder);
  }

  dropAll(holder: Holder): Promise<void> {
    return this.copies.dropAll(holder);
  }

  /**
   * `vscode.env.openExternal`, or, when the test hook `KOURIER_OPEN_LOG` names a file (hidden run), a line
   * appended there instead: a check must never start an application on the person's desktop.
   */
  async openExternal(uri: vscode.Uri): Promise<boolean> {
    const logFile = testHook("KOURIER_OPEN_LOG");
    if (logFile) {
      fs.appendFileSync(logFile, JSON.stringify({ uri: uri.toString(), path: uri.fsPath }) + "\n");
      return true;
    }
    return vscode.env.openExternal(uri);
  }

  /** Lets go of every copy an owner's system hand-offs hold (its panel or viewer closed). */
  async dropSystem(owner: Set<Holder>): Promise<void> {
    const hs = [...owner];
    owner.clear();
    for (const h of hs) await this.dropAll(h);
  }

  /**
   * Open with the system's app: the tmpfs copy (kept open for a holder of its own, put in `owner`,
   * until the owner lets go), after a question unless the sender's stated type and the copy's
   * sniffed type are both picture, sound or video. A decline drops only this hand-off's hold, so a
   * player or an earlier hand-off of the same copy keeps it.
   */
  async openSystem(attachment: number, owner: Set<Holder>, name: string, statedMedia: boolean): Promise<boolean> {
    const holder: Holder = {};
    owner.add(holder);
    const res = await this.hold(attachment, holder).catch(async (e) => {
      owner.delete(holder);
      throw e;
    });
    if (askBeforeSystemOpen(statedMedia, res.mime)) {
      const pick = await vscode.window.showWarningMessage(
        `Open ${name} with the system's app?`,
        { modal: true, detail: "The file is opened by another application on this computer." },
        "Open",
      );
      if (pick !== "Open") {
        owner.delete(holder);
        await this.drop(attachment, holder);
        return false;
      }
    }
    return this.openExternal(vscode.Uri.file(res.path));
  }

  /**
   * A hand-off from the Saved toast or the right-click menu: held by the chat's open tab (let go when
   * it closes), else let go `handoffMs` after the hand-off. The same ask as every hand-off.
   */
  async handOff(chat: number | undefined, attachment: number, name: string, statedMedia: boolean): Promise<boolean> {
    const tab = chat === undefined ? undefined : this.ownerOf(chat);
    if (tab) return this.openSystem(attachment, tab, name, statedMedia);
    const owner = new Set<Holder>();
    const ok = await this.openSystem(attachment, owner, name, statedMedia);
    if (owner.size > 0) {
      const t = setTimeout(() => {
        this.timed.delete(t);
        void this.dropSystem(owner);
      }, this.handoffMs);
      t.unref?.();
      this.timed.set(t, owner);
    }
    return ok;
  }

  // ---- saving ----

  private async nameOf(attachment: number): Promise<string> {
    try {
      return oneComponent((await this.need().mediaFacts(attachment)).name);
    } catch {
      return "attachment";
    }
  }

  private async saved(chat: number | undefined, attachment: number, name: string, file: string): Promise<void> {
    const pick = await vscode.window.showInformationMessage(`Saved ${name}.`, "Show in Folder", "Open");
    if (pick === "Show in Folder") await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(file));
    // the same road as every system hand-off: the engine's tmpfs copy, after the ask (never the saved file)
    else if (pick === "Open") await this.handOff(chat, attachment, name, false).catch((e) => this.failedSave(e));
  }

  private failedSave(e: unknown): void {
    const why = e instanceof RpcError && e.code === ErrorCode.saveFailed ? `Could not save: ${e.message}` : e instanceof Error ? e.message : String(e);
    void vscode.window.showWarningMessage(why);
  }

  /** Save As…: VS Code's dialog, starting in ~/Downloads; its own overwrite question is `replace`. */
  async saveAs(attachment: number, chat?: number): Promise<string | undefined> {
    const name = await this.nameOf(attachment);
    let dir = path.join(os.homedir(), "Downloads");
    if (!fs.existsSync(dir)) dir = os.homedir();
    let target: vscode.Uri | undefined;
    const forced = testHook("KOURIER_TEST_SAVE_AS");
    if (forced) target = vscode.Uri.file(path.join(forced, name));
    else target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(dir, name)), title: "Save As", saveLabel: "Save" });
    if (!target) return undefined;
    if (!isLocalScheme(target.scheme)) {
      void vscode.window.showWarningMessage("Kourier saves files on this computer only: pick a local folder.");
      return undefined;
    }
    const file = target.fsPath;
    try {
      await this.need().mediaSave(attachment, path.dirname(file), path.basename(file), true);
    } catch (e) {
      this.failedSave(e);
      return undefined;
    }
    void this.saved(chat, attachment, path.basename(file), file);
    return file;
  }

  /** Save to Workspace: the first folder; on `EXISTS` Replace / Keep both / Cancel. */
  async saveToWorkspace(attachment: number, chat?: number): Promise<string | undefined> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      void vscode.window.showInformationMessage("Open a folder first: there is no workspace folder to save into.");
      return undefined;
    }
    if (!isLocalScheme(folder.uri.scheme)) {
      void vscode.window.showWarningMessage("Saving into a remote or virtual workspace is not supported: use Save As… and pick a local folder.");
      return undefined;
    }
    const dir = folder.uri.fsPath;
    let name = await this.nameOf(attachment);
    let replace = false;
    for (let tries = 0; tries < 20; tries++) {
      try {
        await this.need().mediaSave(attachment, dir, name, replace);
        const file = path.join(dir, name);
        void this.saved(chat, attachment, name, file);
        return file;
      } catch (e) {
        if (!(e instanceof RpcError && e.code === ErrorCode.exists)) {
          this.failedSave(e);
          return undefined;
        }
        const pick = await vscode.window.showWarningMessage(
          `${name} already exists in ${folder.name}.`,
          { modal: true },
          "Replace",
          "Keep both",
        );
        if (pick === "Replace") replace = true;
        else if (pick === "Keep both") name = keepBothName(name, (c) => fs.existsSync(path.join(dir, c)));
        else return undefined;
      }
    }
    return undefined;
  }

  // ---- text files ----

  /**
   * Opens a text-like file as a read-only editor: `media.open`, the copy read here (at most 5 MiB,
   * a NUL byte means binary), `media.close` right after. Returns false when it is not text (the
   * caller offers Save As / the system app).
   */
  async openText(attachment: number, name: string): Promise<boolean> {
    // The size the core recorded refuses an over-cap file before any copy is made.
    const facts = await this.need().mediaFacts(attachment).catch(() => undefined);
    if (facts && typeof facts.size === "number" && facts.size > TEXT_CAP) {
      void vscode.window.showInformationMessage(`${name} is larger than 5 MB: use Save As… or Open with the system app.`);
      return true;
    }
    const holder = {};
    let text: string | undefined;
    try {
      const res = await this.hold(attachment, holder);
      if (res.size > TEXT_CAP) {
        void vscode.window.showInformationMessage(`${name} is larger than 5 MB: use Save As… or Open with the system app.`);
        return true;
      }
      const bytes = await fs.promises.readFile(res.path);
      if (!looksBinary(bytes)) text = new TextDecoder("utf-8").decode(bytes);
    } finally {
      await this.drop(attachment, holder);
    }
    if (text === undefined) return false;
    await this.showText(attachment, name, text);
    return true;
  }

  /** Shows `text` as the read-only `kourier-file:` editor of `name` (its language from the name). */
  async showText(attachment: number, name: string, text: string): Promise<void> {
    const uri = vscode.Uri.from({ scheme: FILE_SCHEME, path: `/${attachment}/${name.replace(/\//g, "_")}` });
    this.texts.set(uri.toString(), text);
    this.changed.fire(uri);
    const doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId === "plaintext") {
      const lang = languageFallback(name);
      if (lang && lang !== "plaintext") await vscode.languages.setTextDocumentLanguage(doc, lang).then(undefined, () => undefined);
    }
    await vscode.window.showTextDocument(doc, { preview: true, preserveFocus: false });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.toString()) ?? "";
  }

  /** Whether the file's name says text (the click on a file card). */
  static textByName = textByName;
}
