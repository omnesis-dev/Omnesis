// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Image descriptions: has the `image-captioner` model describe the kept small
 * copy of every document that is a picture, for search and the agent to read.
 *
 * The assignment turns it on. Pictures are described in the background, newest
 * first, a few at a time; a new picture wakes the loop. An unassigned role
 * stops the work and keeps the descriptions, as does another model: only a
 * request to describe them again replaces what is there, one at a time.
 *
 * A picture that is replaced has its description hidden at once, whether or
 * not a model is assigned to write the next one, and also while the model is
 * busy with other pictures.
 *
 * A description is written before its picture is marked as done, and a picture
 * that already has one is only marked. A crash in between repeats the mark and
 * loses nothing.
 *
 * A backend that fails is retried with a growing pause, or after as long as it
 * asked for, and pictures that arrive meanwhile wait for it too. After a pause
 * it is first shown two known pictures, which cost next to nothing. An error or
 * an empty reply counts against a picture only once the same model has just
 * told those two apart, or has described another picture meanwhile.
 */

import { createHash } from "node:crypto";
import {
  InferenceUrlPolicyError,
  createLogger,
  isLoopbackInferenceUrl,
  type CompleteCapability,
  type CompletionOptions,
  type ModelReasonCode,
  type ResolvedAssignment,
} from "@omnesis/core";
import { readStoredCaptions } from "../data/document-captions.js";
import { pictureDocumentsAmong } from "../data/picture-documents.js";
import { InsufficientStorageError } from "../http/errors.js";
import { UnreadableReplyError } from "../inference/http-completer.js";
import { IMAGE_CAPTIONER_BACKEND_REASON } from "../inference/registry.js";
import {
  CAPTION_MAX_TOKENS,
  CAPTION_PROMPT,
  CAPTION_PROMPT_VERSION,
  readCaption,
} from "./prompt.js";
import { MAX_ATTEMPTS } from "./state.js";
import { httpStatus, probeVision, retryAfterMs } from "./vision-probe.js";
import type { Db } from "../data/types.js";
import type { DocumentPreviewStore } from "../previews/store.js";
import type { WriteGate } from "../write-gate.js";
import type { CaptionStateClient } from "./client.js";
import type { CaptionCounts, CaptionState, CaptionStateName, PictureToDescribe } from "./state.js";

const log = createLogger("gateway:image-captions");

const CONCURRENCY = 2;
const BATCH = 8;
/** Pictures looked up per step; each step is a few milliseconds of the main thread. */
const PAGE = 200;
/** Descriptions looked up at a time in a store whose pages may not be in memory yet. */
const RECONCILE_PAGE = 50;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;
/** The longest a service that names its own pause is left alone. */
const RETRY_AFTER_MAX_MS = 60 * 60_000;
/** When a model that does not see is asked again: a server can refuse pictures only while it starts. */
const ASK_AGAIN_MS = 60 * 60_000;
/** For how long a restarted gateway relies on having seen the model read pictures. */
const SEEN_LATELY_MS = 60 * 60_000;
/** Failures in a row before the status says so; one lost request is not an outage. */
const REPORTED_FAILURES = 2;
/** Calls in a row the server did not answer before the rest of a batch waits for a check of the model. */
const UNANSWERED_IN_A_ROW = 2;
/** How long the list of sources with pictures is kept. */
const SOURCES_KEPT_MS = 60_000;

export interface ImageCaptionStatus {
  state: "off" | "describing" | "ready" | "unavailable";
  /** Pictures with a current description. */
  described: number;
  /** Kept pictures that can be described. */
  images: number;
  /** Pictures the model had nothing to say about. */
  nothing: number;
  /** Pictures the model could not describe. */
  failed: number;
  /** Pictures still to describe; the older ones are not among them when only new ones are. */
  waiting: number;
  reason?: string;
  /** Set beside `reason` when it is one that clients say in their own words. */
  reasonCode?: ModelReasonCode;
}

export interface ImageCaptionDetails extends ImageCaptionStatus {
  model: string | null;
  /** The service the pictures are sent to, when it is not this machine. */
  recipient?: string;
  /** Whether pictures kept before the model was chosen are described too. */
  describeExisting: boolean;
  /** Those of `waiting` the owner asked to describe again; what they have serves meanwhile. */
  again: number;
  /** The sources the described and describable pictures come from, the largest first. */
  sources: string[];
  /** The failed ones can be tried again on their own. */
  retriesFailed: true;
}

export interface ImageCaptionDeps {
  /** The document store, for reading. */
  db: Db;
  store: DocumentPreviewStore;
  /** Lists the kept pictures without holding the main thread. */
  client: CaptionStateClient;
  writeGate: Pick<
    WriteGate,
    "setDocumentCaption" | "hideReplacedCaptions" | "touchDocumentCaptions"
  >;
  /** Whether readers are given the descriptions; without it they always are. */
  shown?: () => boolean;
  /** The `image-captioner` assignment as it stands, and the value it was set to. */
  resolveAssigned: () => ResolvedAssignment;
  assignmentValue: () => string | null;
  /** What calls the assigned model, or null when it cannot be used now. */
  load: (resolved: ResolvedAssignment) => CompleteCapability | null;
  getBackendApiKey?: (backendKey: string) => string | undefined;
  describeExisting: () => boolean;
  /** Whether the owner lets the model have this source's pictures. */
  describes: (sourceId: string) => boolean;
  /** Throws while the gateway is short of disk; the work then waits. */
  assertDiskSpace?: () => void;
}

interface Model {
  value: string;
  /** Tells it from every other model and server, without a secret in it, and the same after a restart. */
  id: string;
  completer: CompleteCapability;
  /** Aborted when the model may not be used any more. */
  retired: AbortController;
  /** Whether it was seen to read pictures; a string says why it does not. */
  sees?: true | string;
  /** When {@link sees} was found out. */
  askedAt: number;
  /** Whether it was ever seen to read pictures, so a server error is not blindness. */
  saw: boolean;
}

type Usable = { model: Model } | { reason: string; reasonCode?: ModelReasonCode } | null;

export class ImageCaptionService {
  private readonly state: CaptionState;
  private readonly closing = new AbortController();
  private model: { signature: string; model: Model } | null = null;
  private counts: CaptionCounts | null = null;
  private sourcesRead: { at: number; ids: string[] } | null = null;
  private failures = 0;
  private lastFailure: string | null = null;
  /** Until when a backend that failed is left alone. */
  private pausedUntil = 0;
  /** The next model is checked however lately it was seen to read pictures. */
  private checkNext = false;
  private running: Promise<void> | null = null;
  private sorting: Promise<void> | null = null;
  private wakeRequested = false;
  private retryTimer: NodeJS.Timeout | undefined;
  private reconciled = false;
  /** The sources' choices may differ from what the queue was sorted for. */
  private choicesChanged = true;
  /** Pictures a call failed on, and when each may be tried again. */
  private readonly setAside = new Map<string, number>();
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly deps: ImageCaptionDeps) {
    this.state = deps.store.captionState();
  }

  /** Follow the preview store and begin describing whatever is waiting. */
  start(): void {
    const changed = () => {
      this.counts = null;
      this.wake();
    };
    this.unsubscribe = this.deps.store.subscribe({
      stored: () => {
        // The loop may be minutes into a picture; a replaced one is hidden without it.
        // What goes wrong here goes wrong again in the loop, which reports it.
        if (this.running) void this.sortNewPictures().catch(() => undefined);
        changed();
      },
      deleted: changed,
    });
    this.wake();
  }

  /** The assignment, a backend, its credentials or the settings changed. */
  configChanged(): void {
    this.counts = null;
    this.sourcesRead = null;
    this.choicesChanged = true;
    const assigned = this.assigned();
    const current = assigned && "model" in assigned ? assigned.model : null;
    if (this.model && this.model.model !== current) this.retire();
    // A key that changed is not part of what a cloud account resolves to.
    if (this.lastFailure !== null || typeof current?.sees === "string") {
      this.retire();
      this.checkNext = true;
    }
    this.failures = 0;
    this.lastFailure = null;
    this.pausedUntil = 0;
    this.setAside.clear();
    this.wake();
  }

  /**
   * Describe every picture again. Each description stays until its successor
   * is there. Asked while the same model is still at it, it only goes on.
   */
  redescribe(): void {
    this.state.askAgain(`${this.deps.assignmentValue()} ${CAPTION_PROMPT_VERSION}`);
    this.configChanged();
  }

  /** Try the pictures the model could not describe once more. */
  retryFailed(): void {
    this.state.askFailedAgain();
    this.configChanged();
  }

  status(): ImageCaptionStatus {
    const { state, described, images, nothing, failed, waiting, reason, reasonCode } = this.read();
    return {
      state,
      described,
      images,
      nothing,
      failed,
      waiting,
      ...(reason === undefined ? {} : { reason }),
      ...(reasonCode === undefined ? {} : { reasonCode }),
    };
  }

  details(): ImageCaptionDetails {
    return { ...this.read(), sources: this.sources() };
  }

  /** Read once a minute at most: a source with only other pictures is looked through whole. */
  private sources(): string[] {
    const now = Date.now();
    if (!this.sourcesRead?.ids.length || now - this.sourcesRead.at > SOURCES_KEPT_MS) {
      const ids = this.deps.store.usageBySource().map(({ sourceId }) => sourceId);
      this.sourcesRead = { at: now, ids: ids.filter((id) => this.state.hasPicturesOf(id)) };
    }
    return this.sourcesRead.ids;
  }

  private read(): Omit<ImageCaptionDetails, "sources"> {
    const resolved = this.deps.resolveAssigned();
    const assigned = this.assigned(resolved);
    const { images, described, nothing, failed, waiting, again } = (this.counts ??=
      this.state.counts(assigned ? this.arrivedSince() : null));
    const recipient = assigned ? recipientOf(resolved) : null;
    const base = {
      images,
      described,
      nothing,
      failed,
      waiting: assigned ? waiting : 0,
      again: assigned ? again : 0,
      model: this.deps.assignmentValue(),
      describeExisting: this.deps.describeExisting(),
      retriesFailed: true as const,
      ...(recipient === null ? {} : { recipient }),
    };
    if (!assigned) return { ...base, state: "off" };
    if ("reason" in assigned) {
      return {
        ...base,
        state: "unavailable",
        reason: assigned.reason,
        ...(assigned.reasonCode ? { reasonCode: assigned.reasonCode } : {}),
      };
    }
    if (typeof assigned.model.sees === "string") {
      return { ...base, state: "unavailable", reason: assigned.model.sees };
    }
    if (this.lastFailure !== null && this.failures >= REPORTED_FAILURES) {
      return { ...base, state: "unavailable", reason: this.lastFailure };
    }
    return { ...base, state: waiting > 0 ? "describing" : "ready" };
  }

  async close(): Promise<void> {
    this.unsubscribe?.();
    this.closing.abort();
    this.retire();
    clearTimeout(this.retryTimer);
    await this.deps.client.close();
    await Promise.allSettled([this.running, this.sorting]);
  }

  private arrivedSince(): string | null {
    return this.deps.describeExisting() ? null : this.state.assignedSince();
  }

  private retire(): void {
    if (!this.model) return;
    const { model } = this.model;
    this.model = null;
    model.retired.abort(new Error("The image description model's settings changed"));
    void model.completer.dispose().catch(() => undefined);
  }

  private assignedModel(): Model | null {
    const assigned = this.assigned();
    return assigned && "model" in assigned ? assigned.model : null;
  }

  private assigned(resolved: ResolvedAssignment = this.deps.resolveAssigned()): Usable {
    if (resolved.kind === "disabled") return null;
    if (resolved.kind === "unresolved")
      return { reason: resolved.reason, reasonCode: resolved.reasonCode };
    if (
      resolved.kind !== "http" &&
      resolved.kind !== "anthropic" &&
      resolved.kind !== "codex" &&
      resolved.kind !== "claude-code"
    ) {
      return { reason: IMAGE_CAPTIONER_BACKEND_REASON };
    }
    if (recipientOf(resolved) !== null && !resolved.allowRemoteInference) {
      return { reason: REMOTE_NOT_ALLOWED, reasonCode: "remote_inference_disabled" };
    }
    if (!resolved.available) {
      return {
        reason: resolved.reason ?? "The image description model is not available.",
        reasonCode: resolved.reasonCode,
      };
    }
    const signature = JSON.stringify([
      { ...resolved, reason: undefined, reasonCode: undefined },
      resolved.kind === "http" ? this.deps.getBackendApiKey?.(resolved.backendKey) : null,
    ]);
    if (this.model?.signature === signature) return { model: this.model.model };
    this.retire();
    let completer: CompleteCapability | null;
    try {
      completer = this.deps.load(resolved);
    } catch (error) {
      return { reason: plainReason(error) };
    }
    if (!completer) return { reason: "The image description model cannot be used right now." };
    const id = createHash("sha256")
      .update(
        JSON.stringify({
          ...resolved,
          reason: undefined,
          reasonCode: undefined,
          modelControls: undefined,
        }),
      )
      .digest("hex");
    const seenAt = this.state.modelSeenAt(id);
    const model: Model = {
      value: this.deps.assignmentValue() ?? completer.modelId,
      id,
      completer,
      retired: new AbortController(),
      askedAt: seenAt ?? 0,
      saw: seenAt !== null,
    };
    if (seenAt !== null && Date.now() - seenAt < SEEN_LATELY_MS && !this.checkNext) {
      model.sees = true;
    }
    this.checkNext = false;
    this.model = { signature, model };
    return { model };
  }

  /** Run the loop, or once more when it is already running. */
  private wake(): void {
    if (this.closing.signal.aborted) return;
    clearTimeout(this.retryTimer);
    this.wakeRequested = true;
    this.running ??= this.run().finally(() => {
      this.running = null;
      // A wake that arrived after the loop's last check starts it again.
      if (this.wakeRequested) this.wake();
    });
  }

  private async run(): Promise<void> {
    while (this.wakeRequested && !this.closing.signal.aborted) {
      this.wakeRequested = false;
      const used = { model: null as Model | null };
      try {
        const end = await this.pass(used);
        if (end === "paused") {
          this.wakeIn(Math.max(1, this.pausedUntil - Date.now()));
          continue;
        }
        this.failures = 0;
        this.lastFailure = null;
        if (end === "later") this.wakeIn(RETRY_MAX_MS);
      } catch (error) {
        if (this.closing.signal.aborted) return;
        if (used.model?.retired.signal.aborted) {
          this.wakeRequested = true;
          continue;
        }
        this.failures += 1;
        this.lastFailure = plainReason(error);
        const delay = Math.max(
          Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (this.failures - 1)),
          Math.min(RETRY_AFTER_MAX_MS, retryAfterMs(error) ?? 0),
        );
        this.pausedUntil = Date.now() + delay;
        log.warn(
          `Describing pictures stopped (${error instanceof Error ? error.message : String(error)}); trying again in ${Math.round(delay / 1000)}s`,
        );
        this.wakeRequested = false;
        this.wakeIn(delay);
        return;
      }
    }
  }

  private wakeIn(delay: number): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.wake(), delay);
    this.retryTimer.unref();
  }

  /**
   * Describe until nothing is waiting, or something is worth another look
   * `later`, or the backend is being left alone.
   */
  private async pass(used: { model: Model | null }): Promise<"done" | "later" | "paused"> {
    if (this.choicesChanged) {
      this.choicesChanged = false;
      for (const { sourceId } of this.deps.store.usageBySource()) {
        this.state.sortAgain(sourceId, this.deps.describes(sourceId));
      }
    }
    await this.sortNewPictures();
    if (!this.reconciled) await this.reconcile();
    while (this.state.markAgain(PAGE)) await this.step();
    await this.followShown();
    const assigned = this.assigned();
    if (!assigned) {
      this.state.unassigned();
      return "done";
    }
    // Noted even while every picture is described, for an owner who turns that off later.
    this.state.assignedSince();
    if ("reason" in assigned) return "later";
    if (Date.now() < this.pausedUntil) return "paused";
    const { model } = assigned;
    used.model = model;
    if (typeof model.sees === "string") {
      if (Date.now() - model.askedAt < ASK_AGAIN_MS) return "later";
      model.sees = undefined;
    }
    for (;;) {
      this.closing.signal.throwIfAborted();
      if (this.assignedModel() !== model) {
        this.wakeRequested = true;
        return "done";
      }
      for (const [documentId, until] of this.setAside) {
        if (until <= Date.now()) this.setAside.delete(documentId);
      }
      const batch = this.state
        .next(BATCH + this.setAside.size, this.arrivedSince())
        .filter(({ documentId }) => !this.setAside.has(documentId))
        .slice(0, BATCH);
      if (batch.length === 0) return this.setAside.size > 0 ? "later" : "done";
      this.deps.assertDiskSpace?.();
      if (model.sees === undefined && !(await this.checkSight(model))) return "later";
      await this.describeBatch(model, batch);
      if (model.sees !== true) return "later";
      this.failures = 0;
      this.lastFailure = null;
      // Pictures that arrived meanwhile are sorted in before older ones are described.
      if (this.wakeRequested) return "done";
    }
  }

  /** Whether the model reads pictures. Rejects when the backend is the one failing. */
  private async checkSight(model: Model): Promise<boolean> {
    model.sees = undefined;
    const verdict = await probeVision(model.completer, model.retired.signal);
    if (!verdict.sees && model.saw && (httpStatus(verdict.error) ?? 0) >= 500) throw verdict.error;
    model.askedAt = Date.now();
    model.saw ||= verdict.sees;
    this.state.noteModelSees(verdict.sees ? model.id : null);
    model.sees = verdict.sees || `This model cannot describe pictures: ${verdict.detail}`;
    if (!verdict.sees)
      log.warn(`${model.value} was not used to describe pictures: ${verdict.detail}`);
    return verdict.sees;
  }

  /** Find out which new pictures are documents of their own, and hide what described the picture before. */
  private sortNewPictures(): Promise<void> {
    return (this.sorting ??= this.sortPages().finally(() => (this.sorting = null)));
  }

  private async sortPages(): Promise<void> {
    for (;;) {
      const page = this.state.unsorted(PAGE);
      if (page.length === 0) return;
      const ids = page.map(({ documentId }) => documentId);
      const pictures = pictureDocumentsAmong(this.deps.db, ids);
      const stored = readStoredCaptions(this.deps.db, ids);
      const replaced = page.filter(({ documentId, etag }) => {
        const caption = stored.get(documentId);
        return caption !== undefined && caption.text !== "" && caption.pictureEtag !== etag;
      });
      if (replaced.length > 0) await this.deps.writeGate.hideReplacedCaptions(replaced);
      const againSince = this.state.againSince();
      this.state.sort(
        page.map(({ documentId, sourceId, etag }) => {
          const caption = stored.get(documentId);
          const describes = this.deps.describes(sourceId);
          let state: CaptionStateName = describes ? "waiting" : "withheld";
          if (!pictures.has(documentId)) state = "other";
          else if (caption && caption.text !== "" && caption.pictureEtag === etag) {
            state = !describes || caption.createdAt >= againSince ? "described" : "again";
          }
          return { documentId, etag, state };
        }),
      );
      await this.step();
    }
  }

  /**
   * Put a picture marked as described back in line when its description is not
   * there, as after the document store was restored from a backup.
   */
  private async reconcile(): Promise<void> {
    if (this.state.counts(null).described === 0) {
      this.reconciled = true;
      return;
    }
    for (let after = ""; ;) {
      const page = await this.deps.client.index.pictures(after, RECONCILE_PAGE);
      if (page.length === 0) break;
      const described = page.filter(({ state }) => state === "described");
      const stored = readStoredCaptions(
        this.deps.db,
        described.map(({ documentId }) => documentId),
      );
      const missing = described.filter(({ documentId, etag }) => {
        const caption = stored.get(documentId);
        return !caption || caption.text === "" || caption.pictureEtag !== etag;
      });
      this.state.sort(missing.map((picture) => ({ ...picture, state: "waiting" as const })));
      after = page.at(-1)!.documentId;
      await this.step();
    }
    this.reconciled = true;
    await this.deps.client.rest();
  }

  /**
   * Once readers are given the descriptions, or no longer are, have the index
   * read them all again: it holds the words as they were given to it.
   */
  private async followShown(): Promise<void> {
    const shown = this.deps.shown?.() ?? true;
    if (this.state.indexedAsShown() === shown) return;
    for (let after: string | null = ""; after !== null;) {
      after = await this.deps.writeGate.touchDocumentCaptions(after, PAGE);
      await this.step();
    }
    this.state.noteIndexedAsShown(shown);
    // Switched meanwhile: the next pass starts over.
    if ((this.deps.shown?.() ?? true) !== shown) this.wakeRequested = true;
  }

  /** Let other work run between two steps of a long list. */
  private async step(): Promise<void> {
    this.counts = null;
    await new Promise((resolve) => setImmediate(resolve));
    this.closing.signal.throwIfAborted();
  }

  private async describeBatch(model: Model, batch: PictureToDescribe[]): Promise<void> {
    const signal = model.retired.signal;
    const queue = [...batch];
    const silent: PictureToDescribe[] = [];
    const failed: PictureToDescribe[] = [];
    let described = 0;
    let unanswered = 0;
    let stopped = false;
    const work = async () => {
      for (let picture = queue.shift(); picture && !stopped; picture = queue.shift()) {
        // Asked before every picture: the owner may have just changed who receives them.
        if (this.assignedModel() !== model) return;
        signal.throwIfAborted();
        if (this.alreadyDone(picture)) continue;
        // Chosen after the batch was read, or the picture was asked for again.
        if (!this.deps.describes(picture.sourceId)) {
          this.mark(picture, this.describedAmong([picture])(picture) ? "described" : "withheld");
          continue;
        }
        // A deleted document's copy goes after it, and is nobody's to see meanwhile.
        if (!pictureDocumentsAmong(this.deps.db, [picture.documentId]).has(picture.documentId)) {
          this.mark(picture, "other");
          continue;
        }
        if (picture.attempts >= MAX_ATTEMPTS) {
          // The gateway went down during each of its calls.
          this.settleFailures([picture]);
          continue;
        }
        const kept = this.deps.store.read(picture.documentId);
        if (!kept || kept.meta.etag !== picture.etag) continue;
        this.state.beginAttempt(picture.documentId);
        let text: string;
        try {
          const reply = await ask(model.completer, {
            images: [{ bytes: kept.bytes, mimeType: kept.meta.contentType }],
            maxTokens: CAPTION_MAX_TOKENS,
            temperature: 0,
            withoutThinking: true,
            signal,
          });
          unanswered = 0;
          text = readCaption(reply.text);
          if (text === "" && reply.truncated) {
            throw new Error("The model used all the room for its answer before it gave one");
          }
        } catch (error) {
          const status = httpStatus(error);
          if (signal.aborted || (status !== undefined && refusesEveryPicture(status))) {
            this.state.withdrawAttempt(picture.documentId);
            throw error;
          }
          log.warn(
            `Could not describe ${picture.documentId}: ${error instanceof Error ? error.message : String(error)}`,
          );
          failed.push(picture);
          if (status !== undefined && status < 500) unanswered = 0;
          else if (++unanswered >= UNANSWERED_IN_A_ROW) stopped = true;
          continue;
        }
        if (text === "") {
          silent.push(picture);
          continue;
        }
        signal.throwIfAborted();
        // Replaced while the model looked at it: its successor has its own turn.
        if (this.deps.store.describe(picture.documentId)?.etag !== picture.etag) continue;
        const written = await this.deps.writeGate.setDocumentCaption({
          documentId: picture.documentId,
          text,
          pictureEtag: picture.etag,
          model: model.completer.modelId,
          promptVersion: CAPTION_PROMPT_VERSION,
          createdAt: new Date().toISOString(),
        });
        // Replaced while the writer was busy: what was just written is of the old picture.
        const now = this.deps.store.describe(picture.documentId);
        if (now && now.etag !== picture.etag) {
          await this.deps.writeGate.hideReplacedCaptions([
            { documentId: picture.documentId, etag: now.etag },
          ]);
        }
        this.mark(picture, written ? "described" : "other");
        described += 1;
      }
    };
    const stop = (error: unknown) => {
      stopped = true;
      throw error;
    };
    const ended = await Promise.allSettled(
      Array.from({ length: CONCURRENCY }, () => work().catch(stop)),
    );
    const undecided = [...silent, ...failed];
    const saysNothing = () => {
      for (const { documentId } of undecided) this.state.withdrawAttempt(documentId);
    };
    if (signal.aborted) saysNothing();
    signal.throwIfAborted();
    const fault = ended.find((one) => one.status === "rejected");
    if (fault) {
      model.sees = undefined;
      saysNothing();
      throw fault.reason;
    }
    if (failed.length > 0 || (silent.length > 0 && described === 0)) {
      let sees: boolean;
      try {
        sees = await this.checkSight(model);
      } catch (error) {
        saysNothing();
        // It failed on known pictures too: an outage, not a lost request.
        this.failures = Math.max(this.failures, REPORTED_FAILURES - 1);
        throw error;
      }
      if (!sees) {
        saysNothing();
        return;
      }
    }
    const hasDescription = this.describedAmong(silent);
    for (const picture of silent) {
      this.mark(picture, hasDescription(picture) ? "described" : "nothing");
    }
    this.settleFailures(failed);
    for (const { documentId } of failed) {
      this.setAside.set(documentId, Date.now() + RETRY_MAX_MS);
    }
  }

  /** Leave alone those of `pictures` that have had their last attempt. */
  private settleFailures(pictures: readonly PictureToDescribe[]): void {
    const hasDescription = this.describedAmong(pictures);
    for (const picture of pictures) {
      this.state.settleFailure(picture.documentId, picture.etag, hasDescription(picture));
    }
    this.counts = null;
  }

  /** Tells which of `pictures` have a description of what they show now. */
  private describedAmong(
    pictures: readonly PictureToDescribe[],
  ): (picture: PictureToDescribe) => boolean {
    const stored = readStoredCaptions(
      this.deps.db,
      pictures.map(({ documentId }) => documentId),
    );
    return ({ documentId, etag }) => {
      const caption = stored.get(documentId);
      return caption !== undefined && caption.text !== "" && caption.pictureEtag === etag;
    };
  }

  /** Mark a picture whose description was written just before the gateway stopped. */
  private alreadyDone(picture: PictureToDescribe): boolean {
    const { documentId, etag, again } = picture;
    const caption = readStoredCaptions(this.deps.db, [documentId]).get(documentId);
    if (!caption || caption.text === "" || caption.pictureEtag !== etag) return false;
    if (again && caption.createdAt < this.state.againSince()) return false;
    this.mark(picture, "described");
    return true;
  }

  private mark({ documentId, etag }: PictureToDescribe, state: CaptionStateName): void {
    this.state.mark(documentId, etag, state);
    this.counts = null;
  }
}

/** A refusal that would meet any other picture too: the key, the account or a limit. */
function refusesEveryPicture(status: number): boolean {
  return status === 401 || status === 402 || status === 403 || status === 429;
}

/** The model's reply, and whether it ran out of room, where its client can tell. */
async function ask(
  completer: CompleteCapability,
  options: CompletionOptions,
): Promise<{ text: string; truncated?: boolean }> {
  return completer.completeWithUsage
    ? completer.completeWithUsage(CAPTION_PROMPT, options)
    : { text: await completer.complete(CAPTION_PROMPT, options) };
}

const REMOTE_NOT_ALLOWED =
  "This model runs on another machine, and this gateway does not allow that. Choose the model again in the portal, under Settings → Models, to allow it.";

/** Who receives the pictures, or null when it is this machine. */
function recipientOf(resolved: ResolvedAssignment): string | null {
  switch (resolved.kind) {
    case "http":
      return isLoopbackInferenceUrl(resolved.url) ? null : new URL(resolved.url).hostname;
    case "anthropic":
    case "claude-code":
      return "Anthropic";
    case "codex":
      return "OpenAI";
    default:
      return null;
  }
}

/** What happened and what to do, for a settings page; the exact error goes to the log. */
function plainReason(error: unknown): string {
  if (error instanceof InferenceUrlPolicyError) return REMOTE_NOT_ALLOWED;
  if (error instanceof InsufficientStorageError) {
    return "This gateway is low on storage, so new pictures wait. Descriptions already written stay.";
  }
  const status = httpStatus(error);
  if (status === 401 || status === 403) {
    return "The image description model's service refused the key. Check it under Settings → Models.";
  }
  if (status === 402 || status === 429) {
    return "The image description model's service has reached a limit. Omnesis keeps trying.";
  }
  if (error instanceof UnreadableReplyError) {
    return "The image description model's service sent a reply Omnesis cannot read. Omnesis keeps trying.";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (
    status !== undefined ||
    /fetch failed|ECONNREFUSED|ENOTFOUND|timed? ?out|aborted/i.test(message)
  ) {
    return "The image description model is not answering. Omnesis keeps trying.";
  }
  return message.endsWith(".") ? message : `${message}.`;
}
