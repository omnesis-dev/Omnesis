// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One source's pictures: which are worth keeping, and their small copies.
 *
 * A video or a PDF is handed over like a picture, and its copy is its first
 * frame or page. The owner decides on those apart ({@link KeptCopies}), and the
 * rules about decoration are not for them: a one-page PDF is small and is no
 * icon. One that gives no copy here gets no document either, since the copy is
 * all that document would be for.
 *
 * The rules are the same for every source. Decoration is left out
 * (`isDecorativePicture`). A small file, or one shown in a message's body, that
 * comes again and again — a signature, a sticker — is kept for the first
 * {@link MAX_DOCUMENTS_PER_FILE} documents it appears in: those have the copy
 * and, without text, a document. Later ones stay a mention in the item that
 * carried them, and keep their text when they have any. Only documents the
 * gateway still holds count, so a message that moved does not lose its picture
 * to the place it left.
 *
 * A copy is made at once, while the source holds the bytes, and only the copy
 * is held until the page is written and it is sent: most sources cannot fetch
 * the file a second time cheaply, and a page of originals is too much to
 * hold. One the gateway could not take is offered again at the source's next
 * sync. Copies are held in memory only, up to {@link MAX_HELD_BYTES}, so a
 * restart loses those not yet sent; they are made again when the source next
 * reads the picture, which a resync makes it do.
 *
 * Once the owner stops keeping copies, nothing new is kept: no copy, and no
 * document for a picture without text. A picture that already has such a
 * document keeps it, and with it the copy the owner was told would stay.
 *
 * Nothing here throws into the source. A damaged record is replaced by an
 * empty one: pictures are then judged anew as the source reads them. A file
 * whose decoding twice never ended, because the process went down with it, is
 * kept without a copy and not decoded again until a resync.
 */

import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import {
  createLogger,
  isDecorativePicture,
  isPictureMimeType,
  isRepeatableDecoration,
  isStillMimeType,
  toErrorMessage,
} from "@omnesis/core";
import { isDamagedLedger, PictureLedger, type PictureVerdict } from "./picture-ledger.js";
import type {
  AttachedPicture,
  DocumentPreviewOutcome,
  RenderedDocumentPreview,
  SourcePictures,
  SourcePreviewSink,
} from "@omnesis/source-sdk";
import type { PictureRenderer, PictureRendering } from "@omnesis/attachments";

const log = createLogger("collector:previews").child("pictures");

/** Documents of one source that may keep the very same file. */
export const MAX_DOCUMENTS_PER_FILE = 3;
/** The most documents asked about when counting those that keep one file. */
const MAX_COUNTED_DOCUMENTS = 100;
/** Decodes of one file left unfinished before it is no longer decoded. */
const MAX_UNFINISHED_DECODES = 2;
/** The most copies one source holds while they wait to be sent. */
const MAX_HELD_BYTES = 32 * 1024 * 1024;

/** Of which files the owner has this source keep copies. */
export interface KeptCopies {
  pictures: boolean;
  /** The first frame of videos and the first page of PDFs. */
  stills: boolean;
}

export interface PictureDeskOptions {
  sink: SourcePreviewSink;
  renderer: Pick<PictureRenderer, "render">;
  /** Where the ledger lives; in memory without one. Opened when first needed. */
  ledgerPath?: string;
  /** What copies are kept of now. Pictures alone by default. */
  saving?: KeptCopies;
  /** Which of these documents the gateway holds already. */
  storedDocuments?: (externalIds: readonly string[]) => Promise<readonly string[]>;
  maxHeldBytes?: number;
}

/** A copy not yet with the gateway. */
interface HeldCopy {
  externalId: string;
  contentHash: string;
  copy: RenderedDocumentPreview;
  still: boolean;
  /** With the outbox now; otherwise waiting for the next sync. */
  offered: boolean;
}

export class PictureDesk implements SourcePictures {
  private openedLedger?: PictureLedger;
  private saving: KeptCopies;
  private readonly held = new Map<string, HeldCopy>();
  private heldBytes = 0;
  /** Documents kept on the page being read, which the gateway cannot hold yet. */
  private readonly onThisPage = new Set<string>();
  /** Files being decoded now, and for how many documents. */
  private readonly decoding = new Map<string, number>();
  private overflowed = false;
  private damageReported = false;
  private closed = false;

  constructor(private readonly options: PictureDeskOptions) {
    this.saving = options.saving ?? { pictures: true, stills: false };
  }

  private get ledger(): PictureLedger {
    // Never reopened after `close`: a removed source would leave a file behind.
    if (this.closed) throw new Error("the source's pictures are closed");
    this.openedLedger ??= this.openLedger();
    return this.openedLedger;
  }

  /** Use the record, replacing it first when its file turns out to be damaged. */
  private record<T>(use: (ledger: PictureLedger) => T): T {
    try {
      return use(this.ledger);
    } catch (err) {
      if (this.closed || !isDamagedLedger(err)) throw err;
      this.reportDamage(err);
      closeQuietly(this.openedLedger);
      this.openedLedger = undefined;
      if (this.options.ledgerPath) removePictureLedger(this.options.ledgerPath);
      return use(this.ledger);
    }
  }

  private openLedger(): PictureLedger {
    const path = this.options.ledgerPath;
    if (path === undefined) return new PictureLedger(":memory:");
    try {
      try {
        return new PictureLedger(path);
      } catch (err) {
        if (!isDamagedLedger(err)) throw err;
        this.reportDamage(err);
        removePictureLedger(path);
        return new PictureLedger(path);
      }
    } catch (err) {
      log.warn(
        `Could not open the picture record; pictures are remembered until a restart: ${toErrorMessage(err)}`,
      );
      return new PictureLedger(":memory:");
    }
  }

  private reportDamage(err: unknown): void {
    if (this.damageReported) return;
    this.damageReported = true;
    log.warn(`The picture record was damaged and is started again: ${toErrorMessage(err)}`);
  }

  /** Whether anything was ever recorded, without creating a ledger to find out. */
  private get hasRecords(): boolean {
    return (
      this.openedLedger !== undefined ||
      (this.options.ledgerPath !== undefined && existsSync(this.options.ledgerPath))
    );
  }

  /** The owner's choice may change while the source runs. */
  setSaving(saving: KeptCopies): void {
    this.saving = saving;
    for (const held of [...this.held.values()]) if (!this.keeps(held.still)) this.drop(held);
  }

  private keeps(still: boolean): boolean {
    return still ? this.saving.stills : this.saving.pictures;
  }

  async consider(picture: AttachedPicture): Promise<boolean> {
    const still = isStillMimeType(picture.mimeType);
    if (this.closed || !(still || isPictureMimeType(picture.mimeType))) return false;
    if (!this.keeps(still)) return picture.read !== "text" && this.isDescribed(picture.externalId);
    try {
      return await this.decide(picture, still);
    } catch (err) {
      if (!this.closed) log.warn(`Could not keep a picture: ${toErrorMessage(err)}`);
      return false;
    }
  }

  isDescribed(externalId: string): boolean {
    if (this.closed || !this.hasRecords) return false;
    try {
      return this.record((ledger) => ledger.get(externalId))?.described === true;
    } catch (err) {
      log.debug(`Could not look up a picture: ${toErrorMessage(err)}`);
      return false;
    }
  }

  /** A sync is starting: offer again what the gateway could not take before. */
  beginSync(fromStart: boolean): void {
    if (this.closed) return;
    this.onThisPage.clear();
    if (fromStart && this.hasRecords) {
      try {
        this.record((ledger) => ledger.wantAllCopies());
      } catch (err) {
        log.warn(`Could not mark small copies to be made again: ${toErrorMessage(err)}`);
      }
    }
    for (const held of [...this.held.values()]) if (!held.offered) this.offer(held);
  }

  /** The page was written or given up: the gateway can be asked about its documents. */
  endPage(): void {
    this.onThisPage.clear();
  }

  /** The pictures kept on the page being read. */
  pageDocuments(): string[] {
    return [...this.onThisPage];
  }

  /** Whether this document's copy was made on an earlier page and still waits. */
  waitsFromEarlierPage(externalId: string): boolean {
    return this.held.has(externalId) && !this.onThisPage.has(externalId);
  }

  /** The documents whose copy the gateway could not take, waiting for the next sync. */
  unsent(): string[] {
    return [...this.held.values()].filter((held) => !held.offered).map((held) => held.externalId);
  }

  close(): void {
    if (this.closed) return;
    // A decode cut short by an orderly stop says nothing about the picture.
    for (const contentHash of this.decoding.keys()) this.decodeEnded(contentHash);
    this.closed = true;
    this.held.clear();
    this.onThisPage.clear();
    closeQuietly(this.openedLedger);
  }

  /** The source was removed: nothing about its pictures stays on this machine. */
  forget(): void {
    this.close();
    if (this.options.ledgerPath) removePictureLedger(this.options.ledgerPath);
  }

  private async decide(picture: AttachedPicture, still: boolean): Promise<boolean> {
    const { externalId, data } = picture;
    const contentHash = createHash("sha256").update(data).digest("hex");
    const prior = this.record((ledger) => ledger.get(externalId));
    const known = prior?.contentHash === contentHash ? prior : undefined;
    let verdict = known?.verdict;
    let copyState = known?.copy ?? "wanted";
    let copy: RenderedDocumentPreview | null = null;
    let nothingToShow = false;

    const copyMissing = copyState === "wanted" && !this.holds(externalId, contentHash);
    if (verdict === undefined || (verdict === "kept" && copyMissing)) {
      const judged = await this.judge(picture, still, contentHash, verdict);
      verdict = judged.verdict;
      copy = judged.copy;
      nothingToShow = judged.nothingToShow;
      if (judged.neverCopied) copyState = "refused";
    }

    const pointless =
      still && (nothingToShow || copyState === "refused") && prior?.described !== true;
    const described =
      verdict === "kept" &&
      !pointless &&
      (picture.read === "no-text" ||
        (picture.read === "failed" && (await this.mayDescribe(externalId, prior?.described))));
    // The source was removed, or closed, while the picture was being read.
    if (this.closed) return false;
    this.record((ledger) =>
      ledger.put({ externalId, contentHash, verdict, described, copy: copyState }),
    );
    if (verdict === "kept") this.onThisPage.add(externalId);
    if (copy && this.keeps(still)) {
      this.hold({ externalId, contentHash, copy, still, offered: false });
    }
    return described;
  }

  /** Decide on a picture and, when it is kept, make its copy. */
  private async judge(
    picture: AttachedPicture,
    still: boolean,
    contentHash: string,
    settled: PictureVerdict | undefined,
  ): Promise<{
    verdict: PictureVerdict;
    copy: RenderedDocumentPreview | null;
    neverCopied: boolean;
    /** This machine makes no copy of the file, now or ever. */
    nothingToShow: boolean;
  }> {
    const file = { bytes: picture.data.byteLength, inline: picture.inline };
    const drop = (verdict: PictureVerdict) => ({
      verdict,
      copy: null,
      neverCopied: true,
      nothingToShow: true,
    });
    const undecided = settled === undefined && !still;
    if (undecided) {
      if (isDecorativePicture(file)) return drop("decorative");
      if (
        isRepeatableDecoration(file) &&
        (await this.keptOftenEnough(contentHash, picture.externalId))
      ) {
        return drop("repeated");
      }
    }
    if (!this.mayDecode(contentHash)) return drop("kept");
    let decorative = false;
    let rendering: PictureRendering;
    try {
      rendering = await this.options.renderer.render(
        picture.data,
        (shape) => {
          decorative = undecided && isDecorativePicture({ ...file, ...shape });
          return !decorative;
        },
        { stills: still },
      );
    } catch (err) {
      // Out of time, or too many waiting: the picture is kept, and its copy is
      // still wanted.
      log.debug(`No small copy this time: ${toErrorMessage(err)}`);
      return { verdict: "kept", copy: null, neverCopied: false, nothingToShow: false };
    } finally {
      this.decodeDone(contentHash);
    }
    if (decorative) return drop("decorative");
    const copy = rendering.kind === "decoded" ? rendering.copy : null;
    return {
      verdict: "kept",
      copy,
      neverCopied: copy === null && rendering.kind !== "unavailable",
      nothingToShow: copy === null,
    };
  }

  /**
   * Whether enough other documents keep this same file already. A document the
   * gateway no longer holds is forgotten and does not count. When the gateway
   * cannot say, the picture is not refused.
   */
  private async keptOftenEnough(contentHash: string, externalId: string): Promise<boolean> {
    const elsewhere = this.record((ledger) =>
      ledger.keptElsewhere(contentHash, externalId, MAX_COUNTED_DOCUMENTS),
    );
    if (elsewhere.length < MAX_DOCUMENTS_PER_FILE) return false;
    const written = elsewhere.filter((id) => !this.onThisPage.has(id));
    if (elsewhere.length - written.length >= MAX_DOCUMENTS_PER_FILE) return true;
    if (!this.options.storedDocuments) return false;
    let stored: Set<string>;
    try {
      stored = new Set(await this.options.storedDocuments(written));
    } catch {
      return false;
    }
    const gone = written.filter((id) => !stored.has(id));
    this.record((ledger) => {
      for (const id of gone) ledger.forget(id);
    });
    return elsewhere.length - gone.length >= MAX_DOCUMENTS_PER_FILE;
  }

  /**
   * Note that this file is about to be decoded, before it is, so that a decode
   * that takes the process down is still known afterwards. False once that has
   * happened {@link MAX_UNFINISHED_DECODES} times.
   */
  private mayDecode(contentHash: string): boolean {
    const running = this.decoding.get(contentHash) ?? 0;
    if (running === 0) {
      const unfinished = this.record((ledger) => ledger.unfinishedDecodes(contentHash));
      if (unfinished >= MAX_UNFINISHED_DECODES) {
        log.warn("A picture whose decoding twice did not finish is left without a small copy");
        return false;
      }
      this.record((ledger) => ledger.decodeStarted(contentHash));
    }
    this.decoding.set(contentHash, running + 1);
    return true;
  }

  private decodeDone(contentHash: string): void {
    const running = (this.decoding.get(contentHash) ?? 1) - 1;
    if (running > 0) {
      this.decoding.set(contentHash, running);
      return;
    }
    this.decoding.delete(contentHash);
    if (!this.closed) this.decodeEnded(contentHash);
  }

  private decodeEnded(contentHash: string): void {
    try {
      this.record((ledger) => ledger.decodeEnded(contentHash));
    } catch (err) {
      log.debug(`Could not note that a decode ended: ${toErrorMessage(err)}`);
    }
  }

  /**
   * Whether a picture whose text could not be read this time may be given a
   * description: only when that replaces no text an earlier read stored.
   */
  private async mayDescribe(
    externalId: string,
    wasDescribed: boolean | undefined,
  ): Promise<boolean> {
    if (wasDescribed) return true;
    if (!this.options.storedDocuments) return false;
    try {
      return !(await this.options.storedDocuments([externalId])).includes(externalId);
    } catch {
      return false;
    }
  }

  private holds(externalId: string, contentHash: string): boolean {
    return this.held.get(externalId)?.contentHash === contentHash;
  }

  private hold(entry: HeldCopy): void {
    this.drop(this.held.get(entry.externalId));
    const limit = this.options.maxHeldBytes ?? MAX_HELD_BYTES;
    // Copies waiting for another sync make room, the oldest first.
    for (const other of [...this.held.values()]) {
      if (this.heldBytes + entry.copy.bytes.byteLength <= limit) break;
      if (!other.offered) this.drop(other);
    }
    if (this.heldBytes + entry.copy.bytes.byteLength > limit) {
      if (!this.overflowed) {
        this.overflowed = true;
        log.info("The gateway is taking small copies too slowly; some wait for a resync");
      }
      return;
    }
    this.held.set(entry.externalId, entry);
    this.heldBytes += entry.copy.bytes.byteLength;
    this.offer(entry);
  }

  private drop(entry: HeldCopy | undefined): void {
    if (!entry || this.held.get(entry.externalId) !== entry) return;
    this.held.delete(entry.externalId);
    this.heldBytes -= entry.copy.bytes.byteLength;
  }

  private offer(entry: HeldCopy): void {
    entry.offered = true;
    this.options.sink
      .offer({
        externalId: entry.externalId,
        render: () =>
          this.held.get(entry.externalId) === entry
            ? Promise.resolve(entry.copy)
            : Promise.reject(new Error("a newer copy replaced it")),
      })
      .then(
        (outcome) => this.settle(entry, outcome),
        () => this.settle(entry, "deferred"),
      )
      .catch((err: unknown) => {
        log.warn(`Could not record a small copy's outcome: ${toErrorMessage(err)}`);
      });
  }

  private settle(entry: HeldCopy, outcome: DocumentPreviewOutcome): void {
    if (this.closed || this.held.get(entry.externalId) !== entry) return;
    if (outcome === "deferred") {
      entry.offered = false;
      return;
    }
    this.drop(entry);
    this.record((ledger) =>
      outcome === "not-found"
        ? ledger.forget(entry.externalId)
        : ledger.settle(entry.externalId, entry.contentHash, outcome),
    );
  }
}

/** Delete a ledger and the files SQLite keeps beside it. */
export function removePictureLedger(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
}

function closeQuietly(ledger: PictureLedger | undefined): void {
  try {
    ledger?.close();
  } catch (err) {
    log.debug(`Could not close the picture record: ${toErrorMessage(err)}`);
  }
}
