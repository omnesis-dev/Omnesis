// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, toErrorMessage } from "@omnesis/core";
import { SyncError, type SyncIssue } from "@omnesis/types";
import { copyEntry, ImmichCopyLedger, type CopyLedgerEntry } from "./copy-ledger.js";
import { missingPermissionRemedy, type ImmichClient } from "./client.js";
import type {
  PictureRenderFn,
  RenderedDocumentPreview,
  SourcePreviewSink,
} from "@omnesis/source-sdk";
import type { ImmichAsset } from "./types.js";

const log = createLogger("source:immich");

/** The API-key permission that serves pictures. Only copies need it. */
export const PICTURE_PERMISSION = "asset.view";

/**
 * Pictures offered at the end of one sync. The collector copies two at a time
 * for all its sources together, in the order they were offered, so this is
 * also how long another source's picture can wait behind a photo library.
 */
const OFFERS_PER_SYNC = 100;
/** One picture's download, so that a stalled server does not hold a place in that queue. */
const DOWNLOAD_TIMEOUT_MS = 60_000;

export interface PictureCopiesOptions {
  client: ImmichClient;
  previews: SourcePreviewSink;
  renderPicture: PictureRenderFn;
  /** The ledger's file, or `:memory:`. */
  ledgerPath: string;
  nowMs?: () => number;
  offersPerSync?: number;
}

/**
 * The small copies of one library's photos, and of a still from each video.
 *
 * Immich keeps a preview of every asset, about 1440 pixels wide; the copy is
 * made from that, so the original is never downloaded. A sync only notes
 * which pictures are wanted. Once it has nothing left to read it offers a
 * batch, and when that batch is done it asks for another sync, which is short
 * and offers the next one. The text of a new library is so complete long
 * before its pictures are, and what is left survives a restart.
 */
export class ImmichPictureCopies {
  private readonly nowMs: () => number;
  private readonly offersPerSync: number;
  private readonly closing = new AbortController();
  /** Known once the key was seen to have the permission; asked again after a refusal. */
  private permitted = false;
  private batchUnderWay = false;
  /** Offers made and not answered yet. */
  private readonly unanswered = new Set<CopyLedgerEntry>();
  private onMore?: () => void;

  /**
   * Undefined when the ledger cannot be opened: without a record every picture
   * would be copied again each day, and the library's text does not need it.
   */
  static open(opts: PictureCopiesOptions): ImmichPictureCopies | undefined {
    try {
      return new ImmichPictureCopies(opts, new ImmichCopyLedger(opts.ledgerPath));
    } catch (err) {
      log.warn(
        `No small image copies are made: could not open ${opts.ledgerPath}: ${toErrorMessage(err)}`,
      );
      return undefined;
    }
  }

  private constructor(
    private readonly opts: PictureCopiesOptions,
    private readonly ledger: ImmichCopyLedger,
  ) {
    this.nowMs = opts.nowMs ?? Date.now;
    this.offersPerSync = opts.offersPerSync ?? OFFERS_PER_SYNC;
  }

  /**
   * Why no picture can be read, or undefined when they can. Asked of the key
   * itself, so that a library is not worked through one refusal at a time.
   */
  async refusal(signal?: AbortSignal): Promise<SyncIssue | undefined> {
    if (this.permitted) return undefined;
    const key = await this.opts.client.apiKeyMe({ signal });
    const granted = Array.isArray(key?.permissions) ? key.permissions : [];
    this.permitted = granted.includes("all") || granted.includes(PICTURE_PERMISSION);
    if (this.permitted) return undefined;
    return {
      code: "partial-read",
      scope: "partition",
      kind: "permission",
      count: 1,
      subject: "Small image copies",
      message: `No small image copies are made, because the Immich API key is missing the ${PICTURE_PERMISSION} permission. Everything else keeps syncing.`,
      remediation: missingPermissionRemedy(PICTURE_PERMISSION),
    };
  }

  /** The source starts over: every picture is wanted again. */
  startOver(): void {
    this.ledger.clear();
  }

  /** Note assets a sync read; one already copied is wanted again only if its picture changed. */
  want(assets: readonly ImmichAsset[]): void {
    this.ledger.want(assets.map(copyEntry));
  }

  forget(assetIds: readonly string[]): void {
    this.ledger.forget(assetIds);
  }

  /** Offer the next batch, with the last page of a sync. */
  offerWaiting(): void {
    if (this.batchUnderWay) return;
    const batch = this.ledger.due(this.nowMs(), this.offersPerSync);
    if (batch.length === 0) return;
    this.batchUnderWay = true;
    void Promise.all(this.offer(batch)).then((decided) => {
      this.batchUnderWay = false;
      if (this.closing.signal.aborted) return;
      // A batch in which nothing was decided means Immich or the gateway is
      // not taking pictures now; the next scheduled sync tries again.
      if (decided.some(Boolean) && this.ledger.due(this.nowMs(), 1).length > 0) this.onMore?.();
    });
  }

  /** Offer these assets' pictures whether or not they were copied before. */
  offerAgain(assets: readonly ImmichAsset[]): void {
    void Promise.all(this.offer(assets.map(copyEntry)));
  }

  /** Called when a batch is done and more pictures wait. */
  onMoreWaiting(callback: () => void): () => void {
    this.onMore = callback;
    return () => {
      if (this.onMore === callback) this.onMore = undefined;
    };
  }

  close(): void {
    if (this.closing.signal.aborted) return;
    this.closing.abort();
    // Cut short by the close, which says nothing about the pictures: whoever
    // opens the record next offers them at once.
    this.ledger.withdrawn([...this.unanswered]);
    this.unanswered.clear();
    this.ledger.close();
  }

  /** One promise per picture: whether its offer was decided, one way or the other. */
  private offer(batch: readonly CopyLedgerEntry[]): Promise<boolean>[] {
    this.ledger.offered(batch, this.nowMs());
    return batch.map(async (entry) => {
      let read = false;
      this.unanswered.add(entry);
      const outcome = await this.opts.previews.offer({
        externalId: entry.assetId,
        render: () => {
          read = true;
          return this.render(entry.assetId);
        },
      });
      // Closed meanwhile: the offer was withdrawn and is made again.
      if (this.closing.signal.aborted) return false;
      this.unanswered.delete(entry);
      // Never asked for its picture: the page it was made on was not written.
      if (outcome === "deferred" && !read) this.ledger.withdrawn([entry]);
      else this.ledger.settled(entry, outcome);
      return outcome !== "deferred";
    });
  }

  private async render(assetId: string): Promise<RenderedDocumentPreview | null> {
    const signal = AbortSignal.any([this.closing.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
    let picture;
    try {
      picture = await this.opts.client.assetPreview(assetId, { signal });
    } catch (err) {
      if (err instanceof SyncError && err.kind === "permission") this.permitted = false;
      log.debug(`Could not read the picture of asset ${assetId}: ${toErrorMessage(err)}`);
      throw err;
    }
    return picture ? this.opts.renderPicture(picture.data, picture.mimeType) : null;
  }
}
