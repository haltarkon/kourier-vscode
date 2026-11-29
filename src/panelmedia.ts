// SPDX-License-Identifier: AGPL-3.0-only
// The media half of a chat tab: what the page asks for (thumbnails, players, downloads, saves,
// the viewer) and the answers. Thumbnails are fetched here, never by the page, at most 4 calls
// at a time for this panel; the tmpfs copies of its players are closed when they go.

import * as vscode from "vscode";
import type { Client } from "./client";
import { type AttachmentFact, fileClick, fileMenuItems, ThumbQueue, type ThumbJob } from "./media";
import { MediaService } from "./mediahost";
import type { ThumbVariant } from "./wire";

/** What the page may ask for (media). */
export type MediaFromWebview =
  | { type: "thumb"; att: number; rev: string; variant: ThumbVariant; edge: number }
  | { type: "thumbCancel"; att: number; rev: string; variant: ThumbVariant; edge: number }
  | { type: "play"; att: number }
  | { type: "stop"; att: number }
  | { type: "system"; att: number }
  | { type: "download"; att: number }
  | { type: "cancel"; message: number }
  | { type: "saveAs"; att: number }
  | { type: "saveWs"; att: number }
  | { type: "fileClick"; att: number }
  | { type: "viewer"; att: number };

export const MEDIA_TYPES = new Set(["thumb", "thumbCancel", "play", "stop", "system", "download", "cancel", "saveAs", "saveWs", "fileClick", "viewer"]);

export interface PanelMediaHost {
  service: MediaService;
  client(): Client | undefined;
  /** Posts to the page. */
  post(m: unknown): void;
  /** The page's URL for a local file inside its resource roots. */
  webviewUri(file: string): string;
  openViewer(chat: number, attachment: number): void;
  /** What the chat's own rows say of an attachment (the page's claims are never used for the ask). */
  fact(attachment: number): AttachmentFact | undefined;
  log(line: string): void;
}

export class PanelMedia {
  private queue: ThumbQueue;
  /** Holders of the copies handed to the system player (one per hand-off): they stay open until the panel closes. */
  private readonly system = new Set<object>();

  /** The holders of this tab's system hand-offs (the Saved toast and the right-click menu add theirs). */
  get systemOwner(): Set<object> {
    return this.system;
  }

  constructor(
    private readonly chat: number,
    private readonly host: PanelMediaHost,
  ) {
    this.queue = this.newQueue();
  }

  private newQueue(): ThumbQueue {
    const host = this.host;
    return new ThumbQueue({
      fetch: (job) => host.service.thumb(job),
      done: (job, t) =>
        host.post(
          t
            ? { type: "thumb", att: job.attachment, rev: job.rev, variant: job.variant, edge: job.edge, url: t.url, w: t.width, h: t.height, mime: t.mime }
            : { type: "thumbFail", att: job.attachment, rev: job.rev, variant: job.variant, edge: job.edge },
        ),
      isBusy: MediaService.isBusy,
      later: (fn, ms) => void setTimeout(fn, ms),
    });
  }

  /** A new engine: the queue's jobs and answers are void; the copies are forgotten by the service. */
  reset(): void {
    this.queue.dispose();
    this.queue = this.newQueue();
  }

  /** Test hook: the queue's counters. */
  get queueState(): { running: number; queued: number; peak: number } {
    return { running: this.queue.running, queued: this.queue.queued, peak: this.queue.peak };
  }

  /**
   * The page was dropped (its tab is hidden): its players are gone, their copies are closed, and
   * its queued thumbnails are void (the new page asks again).
   */
  pageGone(): void {
    void this.host.service.dropAll(this);
    this.reset();
  }

  dispose(): void {
    this.queue.dispose();
    void this.host.service.dropAll(this);
    void this.host.service.dropSystem(this.system);
  }

  private job(m: { att: number; rev: string; variant: ThumbVariant; edge: number }): ThumbJob {
    return { attachment: m.att, rev: m.rev, variant: m.variant, edge: m.edge };
  }

  private warn(e: unknown): void {
    void vscode.window.showWarningMessage(e instanceof Error ? e.message : String(e));
  }

  async onMessage(m: MediaFromWebview): Promise<void> {
    const client = this.host.client();
    switch (m.type) {
      case "thumb":
        this.queue.request(this.job(m));
        break;
      case "thumbCancel":
        this.queue.cancel(this.job(m));
        break;
      case "play":
        try {
          const r = await this.host.service.hold(m.att, this);
          this.host.post({ type: "play", att: m.att, src: this.host.webviewUri(r.path), mime: r.mime });
        } catch (e) {
          this.host.post({ type: "playFail", att: m.att, reason: (e as Error).message });
        }
        break;
      case "stop":
        await this.host.service.drop(m.att, this);
        break;
      case "system":
        try {
          await this.system_(m.att);
        } catch (e) {
          this.warn(e);
        }
        break;
      case "download":
        try {
          await client?.mediaDownload(m.att);
        } catch (e) {
          this.warn(e);
        }
        break;
      case "cancel":
        try {
          await client?.messageCancel(m.message);
        } catch (e) {
          this.warn(e);
        }
        break;
      case "saveAs":
        await this.guard(() => this.host.service.saveAs(m.att, this.chat));
        break;
      case "saveWs":
        await this.guard(() => this.host.service.saveToWorkspace(m.att, this.chat));
        break;
      case "viewer":
        this.host.openViewer(this.chat, m.att);
        break;
      case "fileClick":
        await this.fileClick(m);
        break;
    }
  }

  /** A hand-off to the system app: the ask is decided from the host's own facts about the attachment. */
  private async system_(att: number): Promise<void> {
    const f = this.host.fact(att);
    if (!f) return;
    const name = f.name || ((await this.host.client()?.mediaFacts(att))?.name ?? "attachment");
    await this.host.service.openSystem(att, this.system, name, f.statedMedia);
  }

  private async guard(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.warn(e);
    }
  }

  /** A click on a file card: text opens as an editor, others offer Save As / Save to Workspace / the system app. */
  private async fileClick(m: Extract<MediaFromWebview, { type: "fileClick" }>): Promise<void> {
    const f = this.host.fact(m.att);
    if (!f || f.visual) return;
    const what = fileClick(f.state, f.name, f.ask);
    if (what === "none") return;
    if (what === "download") {
      await this.guard(async () => void (await this.host.client()?.mediaDownload(m.att)));
      return;
    }
    await this.guard(async () => {
      if (what === "text" && (await this.host.service.openText(m.att, f.name))) return;
      const items = fileMenuItems(f.save, what);
      const pick = await vscode.window.showQuickPick(items, { title: f.name, placeHolder: "What to do with this file" });
      if (!pick) return;
      if (pick.id === "as") await this.host.service.saveAs(m.att, this.chat);
      else if (pick.id === "ws") await this.host.service.saveToWorkspace(m.att, this.chat);
      else if (pick.id === "sys") await this.host.service.openSystem(m.att, this.system, f.name, f.statedMedia);
      else if (!(await this.host.service.openText(m.att, f.name))) void vscode.window.showInformationMessage(`${f.name} is not a text file.`);
    });
  }
}
