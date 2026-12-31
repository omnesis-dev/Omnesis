// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Image search: keeps a vector for every kept picture and answers which
 * pictures a query describes.
 *
 * The `image-embedder` assignment turns it on. Pictures are embedded in the
 * background, newest first, a few at a time; a new picture wakes the loop. An
 * unassigned role stops the work and keeps both the pictures and the vectors,
 * so assigning the same model again is instant.
 *
 * Changing the model re-embeds the kept pictures; the originals are never
 * needed. Until the new model has read them all, searches keep using the
 * previous model's vectors, provided its backend is still configured and the
 * query then reaches no service the owner has just left; otherwise searches
 * move to the new model at once and find more as it progresses. The previous vectors are deleted after the switch.
 *
 * A backend that fails is retried with a growing pause and never blamed on a
 * picture. Only an answer about the picture itself counts against it, and only
 * while the model reads others. Any change to the backend, its consent above
 * all, ends the requests under way to it.
 */

import {
  ImageUnreadableError,
  InferenceUrlPolicyError,
  confidentialSignature,
  createLogger,
  isLoopbackInferenceUrl,
  type ImageEmbedCapability,
  type ModelReasonCode,
  type ResolvedAssignment,
} from "@omnesis/core";
import { IMAGE_EMBEDDER_BACKEND_REASON } from "../inference/registry.js";
import { probeImage } from "./dialects.js";
import { HttpImageEmbedder, ImageModelRefusal } from "./http-image-embedder.js";
import { REFERENCE_QUERIES } from "./relevance.js";
import type { InferenceHealth } from "../inference/model-health.js";
import type { DocumentPreviewStore, PreviewUsage } from "../previews/store.js";
import type { ImageIndexClient } from "./image-index-client.js";
import type { ImageIndexCounts, ImageMatch, PendingImage } from "./image-index.js";

const log = createLogger("gateway:image-search");

const BATCH = 16;
const CONCURRENCY = 4;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;
/** Failures in a row before the status says so; one lost request is not an outage. */
const REPORTED_FAILURES = 2;
/** How long the loop waits for a model that was failing to answer one query. */
const CHECK_TIMEOUT_MS = 15_000;

export interface ImageSearchStatus {
  state: "off" | "indexing" | "ready" | "unavailable";
  model: string | null;
  /** The small copies are sent to a service that is not on this machine. */
  remote: boolean;
  /** Host name of that service, when {@link remote}. */
  recipient?: string;
  images: number;
  embedded: number;
  failed: number;
  bytes: number;
  reason?: string;
  /** Set beside `reason` when it is one that clients say in their own words. */
  reasonCode?: ModelReasonCode;
  servingPrevious?: boolean;
}

export interface ImageSearchDeps {
  client: ImageIndexClient;
  store: DocumentPreviewStore;
  /** The `image-embedder` assignment as it stands. */
  resolveAssigned: () => ResolvedAssignment;
  /** What an earlier assignment value resolves to now. */
  resolveValue: (value: string) => ResolvedAssignment;
  getBackendApiKey?: (backendKey: string) => string | undefined;
  health?: InferenceHealth;
  /** Throws while the gateway is short of disk; embedding then waits. */
  assertDiskSpace?: () => void;
  fetchFn?: typeof fetch;
}

/** A usable model: the assignment value that names it, and what embeds with it. */
interface Model {
  value: string;
  /** Host the pictures are sent to, or null when it is this machine. */
  recipient: string | null;
  embedder: ImageEmbedCapability;
  /** The vectors of {@link REFERENCE_QUERIES}, asked for once. */
  reference: () => Promise<Float32Array[]>;
  /** Aborted when the model may not be used any more. */
  retired: AbortController;
}

type Usable = { model: Model } | { reason: string; reasonCode?: ModelReasonCode } | null;

export interface ImageQueryResult {
  matches: ImageMatch[];
  compared: number;
  embedMs: number;
  searchMs: number;
}

export class ImageSearchService {
  private readonly models = new Map<string, { signature: string; model: Model }>();
  private readonly closing = new AbortController();
  /** The last progress read, and the model it is of. */
  private counts: ImageIndexCounts & { model: string | null } = {
    model: null,
    embedded: 0,
    failed: 0,
  };
  private servingValue: string | null = null;
  private failures = 0;
  /** Searches in a row the assigned model failed or kept waiting. */
  private failedSearches = 0;
  private lastFailure: string | null = null;
  /** The model behind the last failure, or null when the gateway itself made the work wait. */
  private failingModel: string | null = null;
  private running: Promise<void> | null = null;
  /** The model the current pass embeds with. */
  private embedding: Model | null = null;
  private wakeRequested = false;
  private retryTimer: NodeJS.Timeout | undefined;
  private reembedding = false;
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly deps: ImageSearchDeps) {}

  /** Follow the preview store and begin embedding whatever has no vector yet. */
  start(): void {
    this.unsubscribe = this.deps.store.subscribe({
      stored: (meta) => {
        this.deps.client.notify("pictureStored", meta.documentId, meta.etag);
        this.picturesChanged();
      },
      deleted: (documentIds) => {
        this.deps.client.notify("picturesDeleted", documentIds);
        this.picturesChanged();
      },
    });
    // Read once here, at startup, and kept in step from then on.
    this.deps.store.usageBySource();
    this.wake();
  }

  /** The assignment or a backend changed. */
  configChanged(): void {
    this.failures = 0;
    this.failedSearches = 0;
    this.lastFailure = null;
    const usable = [this.assignedModel(), this.serving()];
    for (const model of this.models.values()) {
      if (!usable.includes(model.model)) this.retire(model.model);
    }
    this.wake();
  }

  status(): ImageSearchStatus {
    const assigned = this.assigned();
    let images = 0;
    let bytes = 0;
    for (const source of this.usageBySource()) {
      images += source.images;
      bytes += source.bytes;
    }
    // Vectors about to be forgotten no longer count as read.
    const known =
      !this.reembedding && this.counts.model !== null && this.counts.model === this.assignedLabel();
    const { embedded, failed } = known ? this.counts : { embedded: 0, failed: 0 };
    const base = { embedded, failed, images, bytes, remote: false, model: null };
    if (!assigned) return { ...base, state: "off", embedded: 0, failed: 0 };
    if ("reason" in assigned) {
      return {
        ...base,
        state: "unavailable",
        model: this.assignedLabel(),
        reason: assigned.reason,
        ...(assigned.reasonCode ? { reasonCode: assigned.reasonCode } : {}),
      };
    }
    const { value: model, recipient } = assigned.model;
    const service = recipient === null ? {} : { remote: true, recipient };
    if (this.lastFailure && this.failures >= REPORTED_FAILURES) {
      return { ...base, ...service, state: "unavailable", model, reason: this.lastFailure };
    }
    const ready = embedded + failed >= images;
    return {
      ...base,
      ...service,
      model,
      state: ready ? "ready" : "indexing",
      ...(!ready && this.servingValue !== null && this.servingValue !== model
        ? { servingPrevious: true }
        : {}),
    };
  }

  /** What each source's kept pictures take. */
  usageBySource(): PreviewUsage[] {
    return this.deps.store.usageBySource();
  }

  /** Forget the assigned model's vectors and embed every kept picture again. */
  reembed(): void {
    this.reembedding = true;
    // What the server embeds with may have changed under the same name.
    for (const { model } of this.models.values()) this.retire(model);
    this.configChanged();
  }

  /**
   * The pictures `query` describes, best first, or null when image search is
   * off or its model is down. Rejects when the model does not answer in time.
   */
  async search(
    query: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<ImageQueryResult | null> {
    const model = this.serving();
    // A model known to be down would only make every search wait for it.
    if (!model || (this.failures >= REPORTED_FAILURES && this.failingModel === model.value)) {
      return null;
    }
    const embedStart = Date.now();
    let vector: Float32Array;
    let reference: Float32Array[];
    try {
      [vector, reference] = await within(
        signal,
        Promise.all([model.embedder.embedQuery(query, { signal }), model.reference()]),
      );
      if (model.value === this.assignedLabel()) this.failedSearches = 0;
    } catch (error) {
      this.searchFailed(model, error);
      throw error;
    }
    const searchStart = Date.now();
    const { matches, compared } = await within(
      signal,
      this.deps.client.index.search(model.value, vector, reference, limit),
    );
    return {
      matches,
      compared,
      embedMs: searchStart - embedStart,
      searchMs: Date.now() - searchStart,
    };
  }

  /**
   * With every picture read, only searches would notice the model going down,
   * each after waiting for it. The background loop then checks on the model
   * until it answers, and searches go without pictures meanwhile.
   */
  private searchFailed(model: Model, error: unknown): void {
    // The caller gave up, which says nothing about the model.
    if (error instanceof Error && error.name === "AbortError") return;
    if (this.running || model.retired.signal.aborted || model !== this.assignedModel()) return;
    this.failedSearches += 1;
    if (this.failedSearches < REPORTED_FAILURES || this.failures > 0) return;
    this.failures = REPORTED_FAILURES;
    this.failingModel = model.value;
    this.lastFailure = plainReason(error);
    this.wake();
  }

  async close(): Promise<void> {
    this.unsubscribe?.();
    this.closing.abort();
    for (const { model } of this.models.values()) this.retire(model);
    clearTimeout(this.retryTimer);
    await this.running;
    await this.deps.client.close();
  }

  /** The model searches use: the previous one until the assigned one has read every picture. */
  private serving(): Model | null {
    const assigned = this.assigned();
    if (!assigned) return null;
    if (this.servingValue !== null && this.servingValue !== this.assignedLabel()) {
      const previous = this.usable(this.deps.resolveValue(this.servingValue), this.servingValue);
      if (previous && "model" in previous) {
        const { recipient } = previous.model;
        const now = "model" in assigned ? assigned.model.recipient : null;
        // The owner who moved away from a service expects it to hear no more.
        if (recipient === null || recipient === now) return previous.model;
      }
    }
    return "model" in assigned ? assigned.model : null;
  }

  private assignedModel(): Model | null {
    const assigned = this.assigned();
    return assigned && "model" in assigned ? assigned.model : null;
  }

  private retire(model: Model): void {
    model.retired.abort(new Error("The image model's settings changed"));
    if (this.models.get(model.value)?.model === model) this.models.delete(model.value);
  }

  private assigned(): Usable {
    const resolved = this.deps.resolveAssigned();
    return this.usable(resolved, valueOf(resolved));
  }

  private assignedLabel(): string | null {
    return valueOf(this.deps.resolveAssigned());
  }

  private usable(resolved: ResolvedAssignment, value: string | null): Usable {
    if (resolved.kind === "disabled") return null;
    if (resolved.kind === "unresolved")
      return { reason: resolved.reason, reasonCode: resolved.reasonCode };
    if (resolved.kind !== "http" || value === null)
      return { reason: IMAGE_EMBEDDER_BACKEND_REASON };
    if (!resolved.model) {
      return {
        reason: resolved.reason ?? "No image model is chosen.",
        reasonCode: resolved.reasonCode,
      };
    }
    const recipient = isLoopbackInferenceUrl(resolved.url) ? null : new URL(resolved.url).hostname;
    const apiKey = this.deps.getBackendApiKey?.(resolved.backendKey);
    const signature = JSON.stringify([
      resolved.url,
      resolved.apiPathPrefix,
      resolved.allowRemoteInference,
      confidentialSignature(resolved.confidential),
      apiKey,
    ]);
    const known = this.models.get(value);
    if (known?.signature === signature) return { model: known.model };
    if (known) this.retire(known.model);
    const retired = new AbortController();
    const http = new HttpImageEmbedder({
      url: resolved.url,
      apiPathPrefix: resolved.apiPathPrefix,
      model: resolved.model,
      apiKey,
      allowRemoteInference: resolved.allowRemoteInference,
      confidential: resolved.confidential,
      fetchFn: this.deps.fetchFn,
      retired: retired.signal,
    });
    const embedder = this.deps.health
      ? this.deps.health.observe(
          resolved,
          http,
          ["embedImage", "embedQuery"],
          undefined,
          (error) => error instanceof ImageUnreadableError,
        )
      : http;
    const model = {
      value,
      recipient,
      embedder,
      reference: once(() => embedReference(embedder)),
      retired,
    };
    this.models.set(value, { signature, model });
    return { model };
  }

  /** Pictures came or went. While a failed model is left alone, they wait with the others. */
  private picturesChanged(): void {
    if (this.retryTimer === undefined) this.wake();
  }

  /** Run the loop, or once more when it is already running. */
  private wake(): void {
    if (this.closing.signal.aborted) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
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
      try {
        await this.pass();
        this.failures = 0;
        this.lastFailure = null;
      } catch (error) {
        if (this.closing.signal.aborted) return;
        if (this.embedding?.retired.signal.aborted) {
          this.wakeRequested = true;
          continue;
        }
        this.failures += 1;
        this.lastFailure =
          this.failingModel === null
            ? "This gateway is low on storage, so new pictures wait. Pictures it has read can still be found."
            : plainReason(error);
        const delay = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (this.failures - 1));
        log.warn(
          `Embedding pictures stopped (${error instanceof Error ? error.message : String(error)}); trying again in ${Math.round(delay / 1000)}s`,
        );
        this.wakeRequested = false;
        this.retryTimer = setTimeout(() => this.wake(), delay);
        this.retryTimer.unref();
        return;
      }
    }
  }

  /** Embed until nothing is missing, then retire any other model's vectors. */
  private async pass(): Promise<void> {
    const { index } = this.deps.client;
    this.embedding = null;
    const assigned = this.assigned();
    if (!assigned) return this.deps.client.rest();
    if ("reason" in assigned) return;
    const { model } = assigned;
    this.embedding = model;
    this.failingModel = model.value;
    this.servingValue = await index.servingModel();
    if (this.servingValue === null) await this.serve(model.value);
    // Ready before the first search, which would otherwise wait for them.
    await model.reference();
    if (this.servingValue !== null) await index.load(this.servingValue);
    if (this.failures > 0) {
      const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
      await within(signal, model.embedder.embedQuery(REFERENCE_QUERIES[0]!, { signal }));
    }
    if (this.reembedding) {
      while (await index.forget(model.value)) this.closing.signal.throwIfAborted();
      this.counts = { ...this.counts, embedded: 0, failed: 0 };
      this.reembedding = false;
      log.info(`Embedding every kept picture again with ${model.value}`);
    }
    for (;;) {
      this.counts = { model: model.value, ...(await index.counts(model.value)) };
      this.closing.signal.throwIfAborted();
      if (this.assignedModel() !== model || this.reembedding) {
        this.wakeRequested = true;
        return;
      }
      // With no way to embed a query for the previous model, its vectors answer nothing.
      if (this.servingValue !== model.value && this.serving()?.value === model.value) {
        await this.serve(model.value);
      }
      const batch = await index.pending(model.value, BATCH);
      if (batch.length === 0) break;
      this.failingModel = null;
      this.deps.assertDiskSpace?.();
      this.failingModel = model.value;
      await this.embedBatch(model, batch);
      this.failures = 0;
      this.lastFailure = null;
    }
    if (this.servingValue !== model.value) await this.serve(model.value);
    while (await index.forgetOthers(model.value)) this.closing.signal.throwIfAborted();
  }

  private async serve(value: string): Promise<void> {
    await this.deps.client.index.setServingModel(value);
    this.servingValue = value;
  }

  private async embedBatch(model: Model, batch: PendingImage[]): Promise<void> {
    const { index } = this.deps.client;
    const signal = model.retired.signal;
    const queue = [...batch];
    const failed: Array<{ image: PendingImage; unreadable: boolean }> = [];
    let answered = 0;
    let stopped = false;
    const work = async () => {
      for (let image = queue.shift(); image && !stopped; image = queue.shift()) {
        // Asked before every picture: the owner may have just changed who receives them.
        if (this.assignedModel() !== model) return;
        signal.throwIfAborted();
        let vector: Float32Array;
        try {
          vector = await model.embedder.embedImage(
            { bytes: image.bytes, mimeType: image.contentType },
            { signal },
          );
        } catch (error) {
          failed.push({ image, unreadable: error instanceof ImageUnreadableError });
          continue;
        }
        await index.store(model.value, image.documentId, image.etag, vector);
        answered += 1;
      }
    };
    const stop = (error: unknown) => {
      stopped = true;
      throw error;
    };
    const ended = await Promise.allSettled(
      Array.from({ length: CONCURRENCY }, () => work().catch(stop)),
    );
    signal.throwIfAborted();
    const fault = ended.find((one) => one.status === "rejected");
    if (fault) throw fault.reason;
    // A failure while the backend embeds other pictures is about the picture;
    // unless the backend said so, it is retried a few times. When none of the
    // batch succeeded, a picture known to be good tells whether the backend is
    // the one failing.
    if (failed.length > 0 && answered === 0)
      await model.embedder.embedImage(probeImage(), { signal });
    for (const { image, unreadable } of failed) {
      await index.recordFailure(model.value, image.documentId, unreadable);
    }
  }
}

/** `work`, or a rejection as soon as `signal` aborts, whatever `work` itself waits for. */
function within<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function embedReference(embedder: ImageEmbedCapability): Promise<Float32Array[]> {
  const vectors: Float32Array[] = [];
  for (const query of REFERENCE_QUERIES) vectors.push(await embedder.embedQuery(query));
  return vectors;
}

/** `load` run on the first call and shared by later ones; a failure is tried again. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () => {
    loading ??= load().catch((error: unknown) => {
      loading = null;
      throw error;
    });
    return loading;
  };
}

/** The assignment value a resolution came from: the identity vectors are kept under. */
function valueOf(resolved: ResolvedAssignment): string | null {
  switch (resolved.kind) {
    case "http":
      return `${resolved.backendKey}/${resolved.model}`;
    case "unresolved":
    case "disabled":
      return null;
    default:
      return "model" in resolved && typeof resolved.model === "string"
        ? `${resolved.kind}/${resolved.model}`
        : resolved.kind;
  }
}

/** What happened and what to do, for a settings page; the exact error goes to the log. */
function plainReason(error: unknown): string {
  if (error instanceof InferenceUrlPolicyError) {
    return "This model runs on another machine, and this gateway does not allow that. Choose the model again in the portal, under Settings → Models, to allow it.";
  }
  if (error instanceof ImageModelRefusal) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|timed? ?out|aborted/i.test(message)) {
    return "The image model's server is not answering. Omnesis keeps trying.";
  }
  return message.endsWith(".") ? message : `${message}.`;
}
