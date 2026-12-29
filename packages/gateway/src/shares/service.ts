// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  ATTACHMENT_PART_CHARS,
  buildAttachmentDocuments,
  createLogger,
  toErrorMessage,
} from "@omnesis/core";
import { redactSecrets } from "@omnesis/provider-web/redact-secrets";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { BadRequestError, HttpError } from "../http/errors.js";
import {
  dayKeyFor,
  OMNESIS_NOTES_PROVIDER_ID,
  OMNESIS_NOTES_SOURCE_ID,
  type NoteEntry,
} from "../sources/omnesis-notes/index.js";
import { getNoteEntry } from "../sources/omnesis-notes/storage.js";
import { extractItem, type ExtractionDeps } from "./extract.js";
import { classifyUpload } from "./file-policy.js";
import { ShareStaging } from "./staging.js";
import {
  shareExternalId,
  shareDocumentId,
  nextItem,
  nextRemoval,
  readItems,
  readOriginal,
  shareDigest,
  type NewItem,
  type StoredItem,
  type Result,
} from "./storage.js";
import type Database from "better-sqlite3";
import type { WriteGate } from "../write-gate.js";
import type { DocumentPreviewService } from "../previews/service.js";
import type { PictureRenderer } from "@omnesis/attachments";
import type { shareMetadata } from "../http/schemas/notes.js";
import type { z } from "zod";

const log = createLogger("gateway:shares");
type Metadata = z.infer<typeof shareMetadata>;
export interface ShareDeps extends ExtractionDeps {
  db: Database.Database;
  writer: Pick<WriteGate, "writeShare">;
  project: (day: string) => void;
  ingest: (docs: DocumentInput[]) => Promise<unknown>;
  remove: (ids: string[]) => Promise<unknown>;
  noteAgentEnabled?: () => boolean;
  /** Where the small copies of shared pictures are kept; none are made without it. */
  /** Whether shared pictures keep a small copy: the Image Understanding experiment. */
  imageUnderstanding?: () => boolean;
  previews?: {
    keep: DocumentPreviewService["keep"];
    /** The small copies of a note's pictures, by document id. */
    refsFor: DocumentPreviewService["refsFor"];
  };
  renderer?: Pick<PictureRenderer, "render">;
}
function missing(): never {
  throw new HttpError(404, "SHARE_NOT_FOUND", "Share not found");
}
function documentFor(row: StoredItem): DocumentInput {
  const result = row.result!;
  const parent: DocumentInput = {
    providerId: ProviderId(OMNESIS_NOTES_PROVIDER_ID),
    sourceId: SourceId(OMNESIS_NOTES_SOURCE_ID),
    externalId: row.day,
    title: row.day,
    content: "",
    contentHash: "",
    metadata: {},
    sourceCreatedAt: row.capturedAt,
    sourceUpdatedAt: row.capturedAt,
  };
  const doc = buildAttachmentDocuments(
    parent,
    row.name,
    {
      text: result.text || row.name,
      pages: result.pages,
      truncated: result.status === "partial",
      extra: {
        ...result.extra,
        shareNoteId: row.noteId,
        sharePosition: row.position,
        shareStatus: result.status,
        ...(row.item.kind === "url" ? { retainedLinkUrls: [row.item.url] } : {}),
        fetchedAt: result.fetchedAt,
      },
    },
    {
      mimeType: row.mimeType,
      sizeBytes: row.size,
      sourceUrl: row.item.kind === "url" ? row.item.url : undefined,
    },
  )[0]!;
  // A daily document can contain several deliberate shares of the same file.
  const externalId = shareExternalId(row);
  return {
    ...doc,
    externalId,
    continuation: { of: externalId, part: 1, parts: 1 },
    title: result.title || row.name,
  };
}
export class ShareService {
  private readonly staging: ShareStaging;
  private initialized?: Promise<void>;
  private working?: Promise<void>;
  private stopped = false;
  private wakeAgain = false;
  private retry?: NodeJS.Timeout;
  private active?: { id: string; controller: AbortController };
  private renderer?: Pick<PictureRenderer, "render">;
  constructor(private readonly deps: ShareDeps) {
    this.renderer = deps.renderer;
    this.staging = new ShareStaging(join(deps.cacheDir, "incoming"));

    this.wake();
  }
  private initialize() {
    return (this.initialized ??= this.staging.reconcile(this.deps.db).catch((error: unknown) => {
      this.initialized = undefined;
      throw error;
    }));
  }
  async accept(meta: Metadata, files: Map<number, File>, deviceId: string | null) {
    await this.initialize();
    const digest = createHash("sha256").update(JSON.stringify([meta, deviceId]));
    const items: NewItem[] = [];
    let committed = false;
    try {
      for (const [i, item] of meta.items.entries()) {
        const key = randomUUID();
        if (item.kind === "file") {
          const file = files.get(i);
          if (!file) throw new BadRequestError("Missing file");
          const bytes = new Uint8Array(await file.arrayBuffer());
          digest.update(createHash("sha256").update(bytes).digest());
          const mimeType = classifyUpload(item.name, item.mimeType, bytes);
          // Older clients may request an original for an image. Never put
          // those bytes in the database, even if the declared MIME lied.
          const retain = !!item.keepOriginal && !mimeType.startsWith("image/");
          const row: NewItem = {
            key,
            item: {
              ...item,
              mimeType,
              keepOriginal: retain,
              qrText: mimeType.startsWith("image/")
                ? item.qrText?.map((value) => redactSecrets(value))
                : undefined,
            },
            name: item.name,
            mimeType,
            size: file.size,
          };
          items.push(row);
          if (retain) row.original = bytes;
          else row.secret = await this.staging.put(key, bytes);
        } else {
          const name =
            item.kind === "url" ? item.title?.trim() || new URL(item.url).hostname : "Shared text";
          items.push({
            item: item.kind === "text" ? { ...item, text: redactSecrets(item.text) } : item,
            key,
            name,
            mimeType: item.kind === "url" ? "text/uri-list" : "text/plain",
            size: Buffer.byteLength(item.kind === "url" ? item.url : item.text),
          });
        }
      }
      const capturedAt = new Date(meta.capturedAt).toISOString();
      const annotation = meta.text?.trim();
      const receivedAt = new Date();
      const entry: NoteEntry = {
        id: meta.id,
        capturedAt,
        updatedAt: capturedAt,
        receivedAt: receivedAt.toISOString(),
        day: dayKeyFor(capturedAt, meta.capturedUtcOffsetSeconds),
        capturedTimeZoneId: meta.capturedTimeZoneId ?? null,
        capturedUtcOffsetSeconds: meta.capturedUtcOffsetSeconds ?? null,
        latitude: null,
        longitude: null,
        placeName: null,
        surface: meta.surface,
        deviceId,
        text: annotation || (items.length === 1 ? "Shared item" : `Shared ${items.length} items`),
        fromOwner: !!annotation,
        noteAgentOff: this.deps.noteAgentEnabled?.() === false,
      };
      const hash = digest.digest("hex");
      committed = await this.deps.writer.writeShare({
        op: "capture",
        appendTo: meta.appendTo,
        entry,
        digest: hash,
        items,
      });
      if (!committed && shareDigest(this.deps.db, meta.id) !== hash)
        throw new HttpError(
          409,
          "SHARE_CONFLICT",
          "This capture ID already belongs to another note",
        );
      const id = meta.appendTo ?? entry.id;
      // When the device captured the share against when it arrived here tells a slow
      // client apart from a slow gateway (#2355).
      const lag = receivedAt.getTime() - Date.parse(capturedAt);
      log.info(
        `Share ${id} ${committed ? "accepted" : "already held"}: ${items.length} item(s) from ${meta.surface}, received ${lag}ms after capture`,
      );
      this.deps.project(getNoteEntry(this.deps.db, id)?.day ?? entry.day);
      this.wake();
      return { id, status: committed ? "pending" : this.receipt(id).status };
    } finally {
      if (!committed) await Promise.all(items.map((row) => this.staging.discard(row.key)));
    }
  }
  receipt(id: string, summary = false) {
    const rows = readItems(this.deps.db, id);
    if (!rows.length) missing();
    const documentIds = rows.map((r) => shareDocumentId(this.deps.db, r));
    const previews = this.keepsPictures()
      ? this.deps.previews?.refsFor(documentIds.filter((d) => d !== undefined))
      : undefined;
    const items = rows.map((r, i) => ({
      kind: r.item.kind,
      name: r.name,
      size: r.size,
      title:
        r.result?.title ||
        (r.item.kind === "url"
          ? r.item.title
          : r.item.kind === "text"
            ? r.item.text.trim().slice(0, 120).split(/\r?\n/, 1)[0]?.toWellFormed()
            : undefined),
      enrich: r.item.kind === "url" ? r.item.enrich : undefined,
      documentId: documentIds[i],
      preview: documentIds[i] && previews?.get(documentIds[i]),
      refreshState: r.pending ? undefined : r.result?.refreshState,
      status: r.pending || r.dirty ? "pending" : r.result?.status,
      text: summary ? undefined : r.result?.text,
      hasOriginal: r.hasOriginal,
      mimeType: r.mimeType,
      url: r.item.kind === "url" ? r.item.url : undefined,
      offsetSeconds: r.item.kind === "url" ? r.item.offsetSeconds : undefined,
      fetchedAt: r.result?.fetchedAt,
      pages: r.result?.pages,
    }));
    return {
      id,
      items,
      status: items.some((i) => i.status === "pending")
        ? "pending"
        : items.every((i) => i.status === "ready")
          ? "ready"
          : "partial",
    };
  }
  original(id: string, index: number) {
    const row = readItems(this.deps.db, id)[index];
    if (!row?.hasOriginal) missing();
    return readOriginal(this.deps.db, row.key) ?? missing();
  }
  async refresh(id: string, index: number, enrich: "metadata" | "full") {
    const row = readItems(this.deps.db, id)[index];
    if (!row) missing();
    if (row.item.kind !== "url") throw new BadRequestError("Expected a link");
    if (
      !(await this.deps.writer.writeShare({
        op: "refresh",
        key: row.key,
        revision: row.revision,
        item: { ...row.item, enrich },
      }))
    )
      throw new HttpError(409, "SHARE_BUSY", "Share already processing");
    this.wake();
    return { id, status: "pending" };
  }
  deleted(id: string) {
    if (this.active?.id === id) this.active.controller.abort();
    this.wake();
  }
  private async drain() {
    await this.initialize();
    const { db, writer } = this.deps;
    const deferred: string[] = [];
    while (!this.stopped) {
      const removal = nextRemoval(db, deferred);
      if (removal) {
        try {
          await this.staging.discard(removal.key);
          await this.staging.discardCopy(removal.key);
          await this.deps.remove([shareExternalId(removal)]);
          await writer.writeShare({ op: "removed", key: removal.key });
        } catch {
          deferred.push(removal.key);
        }
        continue;
      }
      const row = nextItem(db, deferred);
      if (!row) {
        if (deferred.length) this.scheduleRetry();
        return;
      }
      const { key, revision } = row;
      if (!row.pending) {
        try {
          await this.deps.ingest([documentFor(row)]);
          if (row.secret) await this.keepSmallCopy(row);
          await writer.writeShare({ op: "projected", key, revision });
          if (row.secret) await this.staging.discardCopy(key);
        } catch {
          // One rejected document must not block other uploads or their cleanup.
          deferred.push(key);
        }
        continue;
      }
      const controller = new AbortController();
      this.active = { id: row.noteId, controller };
      let result: Result;
      let copySecret: string | undefined;
      try {
        result = await extractItem(
          this.deps,
          row,
          async () =>
            row.secret ? this.staging.get(key, row.secret) : (readOriginal(db, key) ?? missing()),
          controller.signal,
        );
        if (result.text.length > ATTACHMENT_PART_CHARS)
          result = {
            ...result,
            text: result.text.slice(0, ATTACHMENT_PART_CHARS).toWellFormed(),
            status: "partial",
          };
      } catch {
        result = { status: "failed", text: row.item.kind === "url" ? row.item.url : "" };
      }
      if (!this.stopped) copySecret = await this.stageSmallCopy(row, controller.signal);
      this.active = undefined;
      if (this.stopped) return;
      if (row.item.kind === "file" && row.item.qrText?.length) {
        // QR data is inert attachment text, never another link to fetch.
        const qr = [...new Set(row.item.qrText)].map((value) => "QR: " + value).join("\n");
        result = {
          ...result,
          text: [qr, result.text]
            .filter(Boolean)
            .join("\n")
            .slice(0, ATTACHMENT_PART_CHARS)
            .toWellFormed(),
          status:
            result.status === "no-text"
              ? "ready"
              : result.status === "ready" && qr.length + result.text.length < ATTACHMENT_PART_CHARS
                ? "ready"
                : "partial",
        };
      }
      if (revision > 0 && row.result) {
        if (
          result.status !== "ready" &&
          !(result.status === "partial" && !row.result.fetchedAt && result.fetchedAt)
        ) {
          if (row.result.fetchedAt && row.result.text)
            result = { ...row.result, status: "partial" };
          result.refreshState = "failed";
        } else {
          result.refreshState =
            row.result.text === result.text && row.result.title === result.title
              ? "unchanged"
              : "updated";
        }
      }
      await writer.writeShare({ op: "finish", key, revision, result, copySecret });
      if (row.secret) await this.staging.discard(key);
      this.deps.project(row.day);
    }
  }
  /**
   * Stage the small copy of a shared picture and return its key. There is one
   * attempt, since the original is deleted once its text was read: a picture
   * that cannot be copied goes without.
   */
  private async stageSmallCopy(row: StoredItem, signal: AbortSignal): Promise<string | undefined> {
    if (
      !this.deps.previews ||
      !this.keepsPictures() ||
      !row.secret ||
      !row.mimeType.startsWith("image/")
    )
      return undefined;
    if (signal.aborted) return undefined;
    try {
      this.renderer ??= new (await import("@omnesis/attachments")).PictureRenderer();
      const rendering = await this.renderer.render(await this.staging.get(row.key, row.secret));
      if (rendering.kind !== "decoded" || !rendering.copy) return undefined;
      return await this.staging.putCopy(row.key, rendering.copy);
    } catch (error) {
      log.warn(`A shared picture has no small copy: ${toErrorMessage(error)}`);
      return undefined;
    }
  }
  private keepsPictures(): boolean {
    return this.deps.imageUnderstanding?.() ?? false;
  }
  /** Keep the staged small copy with its document, which exists by now. */
  private async keepSmallCopy(row: StoredItem) {
    try {
      await this.deps.previews?.keep({
        providerId: OMNESIS_NOTES_PROVIDER_ID,
        sourceId: OMNESIS_NOTES_SOURCE_ID,
        externalId: shareExternalId(row),
        ...(await this.staging.getCopy(row.key, row.secret!)),
      });
    } catch (error) {
      log.warn(`The small copy of a shared picture was not kept: ${toErrorMessage(error)}`);
    }
  }
  private scheduleRetry() {
    if (this.stopped || this.retry) return;
    log.warn("Pending share processing failed, retrying");
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.wake();
    }, 30000).unref();
  }
  private wake() {
    if (this.stopped) return;
    if (this.working) {
      this.wakeAgain = true;
      return;
    }
    this.working = this.drain()
      .catch(() => {
        this.scheduleRetry();
      })
      .finally(() => {
        this.working = undefined;
        if (this.wakeAgain) {
          this.wakeAgain = false;
          this.wake();
        }
      });
  }
  async idle() {
    while (this.working) await this.working;
  }
  async dispose() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.active?.controller.abort();
    await this.idle();
  }
}
