// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Embeds pictures and queries through an HTTP backend. The backend's request
 * shape is found on first use and kept for the life of the instance.
 *
 * A reply's body is never logged or surfaced: a backend can echo the picture
 * or the query in an error.
 */

import {
  ImageUnreadableError,
  createLogger,
  fetchWithInferenceUrlPolicy,
  normalizeApiPathPrefix,
  retryRateLimitedRequest,
} from "@omnesis/core";
import { readBoundedResponseBytes } from "@omnesis/source-sdk";
import { detectDialect, isBackendFault, vectorOf } from "./dialects.js";
import type {
  ConfidentialInferenceConfig,
  EmbeddableImage,
  ImageEmbedCapability,
} from "@omnesis/core";
import type { EmbeddingInput, ImageEmbeddingDialect } from "./dialects.js";

const log = createLogger("gateway:image-search:http");

const REQUEST_TIMEOUT_MS = 60_000;
/** Far above any embedding written out as text. */
const MAX_REPLY_BYTES = 4 * 1024 * 1024;

export interface HttpImageEmbedderOptions {
  /** Base URL of the backend, without its API path prefix. */
  url: string;
  apiPathPrefix?: string;
  model: string;
  apiKey?: string;
  allowRemoteInference?: boolean;
  confidential?: ConfidentialInferenceConfig;
  fetchFn?: typeof fetch;
  /** Ends every request, whoever asked, once the backend must not be used any more. */
  retired?: AbortSignal;
}

/**
 * The model service refused, for a reason its owner can act on. The message
 * is written for the owner.
 */
export class ImageModelRefusal extends Error {}

/** What an error status of the service means to its owner. */
function failureOf(status: number, model: string): Error {
  if (status === 401 || status === 403) {
    return new ImageModelRefusal(
      "The model service refused the key. Check the backend's API key in Settings → Models.",
    );
  }
  if (status === 402 || status === 429) {
    return new ImageModelRefusal(
      "The model service's usage limit was reached. Omnesis keeps trying.",
    );
  }
  if (status === 404 || status === 405) {
    return new ImageModelRefusal(
      `The model service does not offer ${model} any more. Check it, or choose another image search model.`,
    );
  }
  return new Error(`Image model ${model} answered HTTP ${status}`);
}

export class HttpImageEmbedder implements ImageEmbedCapability {
  readonly modelId: string;
  private readonly base: string;
  private detecting: Promise<ImageEmbeddingDialect> | null = null;

  constructor(private readonly opts: HttpImageEmbedderOptions) {
    this.modelId = opts.model;
    this.base = `${opts.url.replace(/\/+$/, "")}${normalizeApiPathPrefix(opts.apiPathPrefix)}`;
  }

  embedImage(image: EmbeddableImage, opts?: { signal?: AbortSignal }): Promise<Float32Array> {
    return this.embed({ image }, opts?.signal);
  }

  embedQuery(query: string, opts?: { signal?: AbortSignal }): Promise<Float32Array> {
    return this.embed({ query }, opts?.signal);
  }

  async dispose(): Promise<void> {}

  private async embed(input: EmbeddingInput, signal?: AbortSignal): Promise<Float32Array> {
    const dialect = await this.dialect();
    signal?.throwIfAborted();
    const response = await this.post(dialect.path, dialect.body(this.modelId, input), signal);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const failure = failureOf(response.status, this.modelId);
      // The service may come back with another model, which may speak another shape.
      if (response.status === 404 || response.status === 405) {
        this.detecting = null;
      } else if ("image" in input && response.status < 500 && !isBackendFault(response.status)) {
        throw new ImageUnreadableError(failure.message);
      }
      throw failure;
    }
    const vector = vectorOf(await response.json().catch(() => null));
    if (!vector) throw new Error(`Image model ${this.modelId} returned no vector`);
    return unitVector(vector);
  }

  /** Concurrent first calls share one detection; a failed one is retried by the next call. */
  private dialect(): Promise<ImageEmbeddingDialect> {
    this.detecting ??= detectDialect(this.modelId, (path, body) => this.post(path, body)).then(
      (verdict) => {
        if (verdict.dialect) {
          log.info(
            `${this.modelId} embeds pictures (${verdict.dims} dimensions, ${verdict.dialect.id})`,
          );
          return verdict.dialect;
        }
        throw isBackendFault(verdict.status)
          ? failureOf(verdict.status, this.modelId)
          : new ImageModelRefusal(
              verdict.mismatched
                ? `${this.modelId} does not relate pictures to words as this server runs it. Choose another image search model.`
                : `${this.modelId} cannot read pictures here. Choose another image search model.`,
            );
      },
    );
    const detecting = this.detecting;
    detecting.catch(() => {
      if (this.detecting === detecting) this.detecting = null;
    });
    return detecting;
  }

  private post(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const deadline = AbortSignal.any(
      [signal, this.opts.retired, timeout].filter((one) => one !== undefined),
    );
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.opts.apiKey) headers["Authorization"] = `Bearer ${this.opts.apiKey}`;
    const payload = JSON.stringify(body);
    return retryRateLimitedRequest(
      async () => {
        const response = await fetchWithInferenceUrlPolicy(
          `${this.base}${path}`,
          { method: "POST", headers, body: payload, signal: deadline },
          {
            allowRemoteInference: this.opts.allowRemoteInference === true,
            fetchFn: this.opts.fetchFn,
            confidential: this.opts.confidential,
          },
        );
        if (!response.ok) return response;
        const reply = await readBoundedResponseBytes(response, MAX_REPLY_BYTES);
        if (!reply) throw new Error(`Image model ${this.modelId} answered with too much data`);
        return new Response(Buffer.from(reply), response);
      },
      { signal: deadline },
    );
  }
}

/** `values` scaled to length 1, so a dot product of two is their cosine similarity. */
function unitVector(values: readonly number[]): Float32Array {
  const norm = Math.hypot(...values);
  if (norm === 0) throw new Error("The image model returned a zero vector");
  return Float32Array.from(values, (value) => value / norm);
}
