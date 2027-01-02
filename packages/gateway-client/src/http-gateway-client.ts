// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  AudioRejectedError,
  AudioUnreadableError,
  MAX_TRANSCRIPTION_MS,
  TRANSCRIBE_AUDIO_UNREADABLE_CODE,
  TRANSCRIBE_REPORT_UNREADABLE_HEADER,
  assertNotCloudflareAccessRefusal,
  createLogger,
  fetchAllowingSlowResponse,
  isCloudflareRefusalError,
  toErrorMessage,
} from "@omnesis/core";
import { SyncError } from "@omnesis/types";
import {
  DEFAULT_PAGE_DOCUMENT_BYTES,
  encodedJsonBytes,
  isMembershipInventoryContext,
  RetainedStateUnsupportedError,
} from "@omnesis/source-sdk";
import { DEFAULT_OCR_REQUEST_TIMEOUT_SECONDS, type OmnesisConfig } from "@omnesis/config";
import {
  legacyDocuments,
  withoutWithheldParts,
  type GatewayPeerCapabilities,
  type WithheldDocumentParts,
} from "./legacy-documents.js";
import {
  DEFAULT_MAX_BACKPRESSURE_WAITS,
  DEFAULT_OCR_TIMEOUT_COOLDOWN_MS,
  OCR_RESPONSE_GRACE_MS,
  OCR_TIMEOUTS_BEFORE_COOLDOWN,
  TRANSCRIBE_RESPONSE_GRACE_MS,
  DEFAULT_UPSERT_CHUNK,
  DEFAULT_UPSERT_CHUNK_BYTES,
} from "./tunables.js";
import { GatewayHealthError } from "./source-contract.js";
import type {
  AnalyticsPageIngest,
  AccountDescriptor,
  GatewayClient,
  MembershipInventoryContext,
  MembershipInventoryPage,
  SourceWatermark,
  InitialSourceInventory,
  SyncCursor,
  SyncState,
  SourceStats,
  SourceSyncMeta,
  IndexStats,
  ListDocumentsOptions,
  ListedDocument,
  GatewaySearchQuery,
  GatewaySearchResponse,
  AnalyticsTableSchema,
  AnalyticsCatalogEntry,
  DocumentEventProfilePublication,
  DocumentTemporalProjectionSpec,
  ReconcileResponse,
  SnapshotAbsenceOutcome,
  SnapshotClaim,
  DocumentCountResponse,
  DocumentExistsResponse,
  DocumentVersionExpectation,
  DeleteAllResponse,
  DocumentIdsResponse,
  DbSizeResponse,
  IngestAnalyticsResponse,
  UpsertWithCursorResponse,
  PendingStructuredPage,
  DocumentPreviewUpload,
  DocumentPreviewUploadResult,
  ContentPassProgress,
} from "@omnesis/source-sdk";
import type {
  DocumentInput,
  AccountId,
  FilterListPublication,
  SourceFrontierReport,
  SourceId,
  SourceType,
  ProviderId,
  ResyncContent,
} from "@omnesis/types";
import type {
  TranscriptionResult,
  AudioTranscribeFn,
  OcrResult,
  EdgeDeclaration,
} from "@omnesis/core";

const log = createLogger("collector:http");

const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 1000;
const MAX_TIMER_MS = 2_147_483_647;

function validateTimerMs(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new RangeError(`${name} must be a positive safe integer no greater than ${MAX_TIMER_MS}`);
  }
  return value;
}

function isRetryable(status: number): boolean {
  return status >= 500 || status === 429;
}

/**
 * A response the gateway sent and we refused to accept — as opposed to a
 * request that never produced one. The two arrive at the same `catch`, and
 * only the transport failure may be named after the request that caused it;
 * this one's message is matched verbatim by callers (`Gateway error 404:`),
 * so it must survive unchanged.
 */
class GatewayResponseError extends Error {}

/** The status `/inference/transcribe` answers for audio that decodes to no audio. */
const UNPROCESSABLE_CONTENT = 422;
/** The status `/inference/transcribe` answers for a malformed request, such as an empty body. */
const BAD_REQUEST = 400;
/** The status `/inference/transcribe` answers for audio over its size cap. */
const PAYLOAD_TOO_LARGE = 413;
/** The 4xx answers to `/inference/transcribe` that concern the one recording, not the transcriber. */
const TRANSCRIBE_ITEM_STATUSES: readonly number[] = [
  UNPROCESSABLE_CONTENT,
  BAD_REQUEST,
  PAYLOAD_TOO_LARGE,
];

/** A transient `/inference/*` failure, with the HTTP status that reported it. */
class InferenceBackendError extends SyncError {
  constructor(
    readonly status: number,
    message: string,
    opts: { retryAfterMs?: number } = {},
  ) {
    super("transient", message, opts);
  }
}

/**
 * Whether a thrown value is the transport giving out rather than the gateway
 * answering. Read against the whole cause chain: `fetch()` rejects with a bare
 * `TypeError: fetch failed` and names the socket, DNS or TLS failure only in
 * `cause`. `terminated` is a response body that stopped arriving mid-read.
 */
function isTransportFailure(message: string): boolean {
  return (
    message.includes("fetch") ||
    message.includes("ECONNREFUSED") ||
    message.includes("ECONNRESET") ||
    message.includes("connect") ||
    message.includes("terminated") ||
    message.includes("other side closed")
  );
}

/** A read-only compatibility probe can safely retry its own deadline. */
function hasTimeoutCause(error: unknown): boolean {
  const seen = new Set<Error>();
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    if (cause.name === "TimeoutError") return true;
    seen.add(cause);
  }
  return false;
}

/**
 * Parse a `Retry-After` header (numeric seconds, as the gateway emits) into a
 * positive millisecond hint. Returns undefined for an absent, non-numeric, or
 * non-positive value.
 */
function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** How long one preview upload may take before it counts as a transient failure. */
const PREVIEW_UPLOAD_TIMEOUT_MS = 60_000;

/** Codes for a gateway that keeps no previews for this source at all. */
const PREVIEWS_UNSUPPORTED_CODES = new Set(["PREVIEWS_UNAVAILABLE", "PREVIEWS_NOT_ACCEPTED"]);

/**
 * What a preview upload's refusal means for the uploader. Exported for its
 * table test; the client is the only caller.
 */
export function classifyPreviewUploadResponse(
  status: number,
  code: string | undefined,
  retryAfterMs?: number,
): DocumentPreviewUploadResult {
  if (status >= 200 && status < 300) return { outcome: "stored" };
  if (status === 404) {
    // Any other 404 is a gateway that predates the route.
    return code === "PREVIEW_DOCUMENT_NOT_FOUND"
      ? { outcome: "not-found" }
      : { outcome: "unsupported", code };
  }
  if (status === 409 && code !== undefined && PREVIEWS_UNSUPPORTED_CODES.has(code)) {
    return { outcome: "unsupported", code };
  }
  if (status === 408 || status === 429 || status >= 500 || status === 401) {
    return {
      outcome: "transient",
      reason: `gateway answered ${status}${code ? ` ${code}` : ""}`,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  return { outcome: "refused", status, code };
}

/**
 * HTTP implementation of GatewayClient.
 * Sends documents and sync state to the gateway over REST.
 */
export class HttpGatewayClient implements GatewayClient {
  private ocrRequestTimeoutMs: number;
  private readonly ocrTimeoutCooldownMs: number;
  private readonly ocrResponseGraceMs: number;
  private readonly transcribeRequestTimeoutMs: number;
  private readonly sourceWriteEpoch = new AsyncLocalStorage<{
    sourceId: SourceId;
    writeEpoch: number;
  }>();
  private ocrCooldownUntil = 0;
  /** OCR requests that reached the deadline since one last succeeded. */
  private ocrTimeoutsSinceSuccess = 0;
  private readonly beforeRequest?: () => Promise<GatewayPeerCapabilities | void>;
  /**
   * Whether the gateway the last compatibility check reached stores document
   * items and parts. Assumed while no check reports otherwise.
   */
  private peerDocumentItems = true;
  private readonly withheldParts?: WithheldDocumentParts;
  /** The most encoded document bytes one page-commit request carries. */
  private readonly pageDocumentBytes: number;

  constructor(
    private baseUrl: string,
    private apiKey: string,
    opts?: {
      ocrRequestTimeoutMs?: number;
      ocrTimeoutCooldownMs?: number;
      /** How long past the OCR deadline to wait for the gateway's answer. */
      ocrResponseGraceMs?: number;
      /** How long to wait for a transcript before giving the request up. */
      transcribeRequestTimeoutMs?: number;
      /**
       * Revalidate peer compatibility before each request, including retries.
       * What it reports the gateway can store shapes the documents sent next.
       */
      beforeRequest?: () => Promise<GatewayPeerCapabilities | void>;
      /** Where later parts withheld from a gateway without `documentItems` are recorded. */
      withheldParts?: WithheldDocumentParts;
      /**
       * The most encoded document bytes one sync-page request carries; see
       * `writeLeadingPageDocuments`. Defaults to `DEFAULT_PAGE_DOCUMENT_BYTES`.
       */
      pageDocumentBytes?: number;
    },
  ) {
    this.beforeRequest = opts?.beforeRequest;
    this.withheldParts = opts?.withheldParts;
    this.pageDocumentBytes = opts?.pageDocumentBytes ?? DEFAULT_PAGE_DOCUMENT_BYTES;
    this.ocrRequestTimeoutMs = validateTimerMs(
      "ocrRequestTimeoutMs",
      opts?.ocrRequestTimeoutMs ?? DEFAULT_OCR_REQUEST_TIMEOUT_SECONDS * 1000,
    );
    this.ocrTimeoutCooldownMs = validateTimerMs(
      "ocrTimeoutCooldownMs",
      opts?.ocrTimeoutCooldownMs ?? DEFAULT_OCR_TIMEOUT_COOLDOWN_MS,
    );
    this.ocrResponseGraceMs = opts?.ocrResponseGraceMs ?? OCR_RESPONSE_GRACE_MS;
    this.transcribeRequestTimeoutMs = validateTimerMs(
      "transcribeRequestTimeoutMs",
      opts?.transcribeRequestTimeoutMs ?? MAX_TRANSCRIPTION_MS + TRANSCRIBE_RESPONSE_GRACE_MS,
    );
  }

  /**
   * `documents` as the gateway the last compatibility check reached can store
   * them (see {@link legacyDocuments}), recording the later parts left out.
   */
  private documentsForPeer<T extends DocumentInput>(documents: T[]): T[] {
    if (this.peerDocumentItems) return documents;
    const legacy = legacyDocuments(documents);
    for (const [sourceId, ids] of legacy.withheld) this.withheldParts?.record(sourceId, ids);
    return legacy.documents;
  }

  /** Ids naming a source's documents, less the later parts withheld from this gateway. */
  private idsForPeer(sourceId: string, ids: string[] | undefined): string[] | undefined {
    if (this.peerDocumentItems || !this.withheldParts) return ids;
    return withoutWithheldParts(ids, this.withheldParts.ids(sourceId));
  }

  /**
   * Send one request. `init` may be a function, called after each
   * compatibility check, for a body that depends on what that check found.
   */
  private async request(
    path: string,
    init: RequestInit | (() => RequestInit) = {},
    guardRetries = MAX_RETRIES,
  ) {
    let options: RequestInit = typeof init === "function" ? {} : init;
    let lastError: Error | null = null;
    // Cap backpressure waits separately from retries — at 10 waits
    // of up to 30s each, total cap ≈ 5 min before we give up and
    // let the source-sync iteration error. Prevents an infinite
    // loop if the gateway is permanently overloaded.
    const MAX_BACKPRESSURE_WAITS = DEFAULT_MAX_BACKPRESSURE_WAITS;
    let backpressureWaits = 0;
    let extraGuardWaits = 0;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      // A compatibility refusal must not be retried as though it were a
      // transport error, nor send the guarded request — so the guard runs
      // before the request and its refusal propagates verbatim. But the guard
      // makes its own HTTP call, and a dropped socket on *that* is the same
      // blip the request below rides out. Leaving it unhandled is how one
      // closed keep-alive connection ended a sync that had nothing wrong with
      // it, reported as a bare `fetch failed` that named neither the check nor
      // the host.
      try {
        const peer = await this.beforeRequest?.();
        if (peer) this.peerDocumentItems = peer.documentItems;
      } catch (err) {
        if (isCloudflareRefusalError(err)) throw err;
        const guardMessage = toErrorMessage(err);
        const transient =
          err instanceof GatewayHealthError
            ? isRetryable(err.status)
            : isTransportFailure(guardMessage) || hasTimeoutCause(err);
        const probe = attempt + extraGuardWaits;
        if (transient && probe < guardRetries) {
          const delay = INITIAL_BACKOFF_MS * Math.pow(2, probe);
          log.warn(
            `Gateway compatibility check before ${path}: ${guardMessage}, retrying in ${delay}ms (attempt ${probe + 1}/${guardRetries})`,
          );
          if (options.signal) await wait(delay, undefined, { signal: options.signal });
          else await new Promise((resolve) => setTimeout(resolve, delay));
          // Extra health probes must never extend the mutation retry budget.
          if (attempt === MAX_RETRIES) {
            extraGuardWaits++;
            attempt--;
          }
          continue;
        }
        throw err;
      }
      if (typeof init === "function") options = init();
      try {
        const url = `${this.baseUrl}${path}`;
        const res = await fetch(url, {
          ...options,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.apiKey}`,
            "User-Agent": "omnesis-collector",
            ...options.headers,
          },
        });
        await assertNotCloudflareAccessRefusal(url, res);

        if (!res.ok) {
          const body = await res.text();
          // Backpressure path (C8): gateway returns 503 + Retry-After
          // when its writer-worker queue is full. Honor the header
          // exactly and DON'T count this against the retry budget —
          // queue-full is transient and self-heals as the writer
          // drains; if we count it as a failure, the source-sync
          // gives up and the data sits unsynced for a full interval.
          if (res.status === 503 && backpressureWaits < MAX_BACKPRESSURE_WAITS) {
            backpressureWaits++;
            const retryAfterHeader = res.headers.get("Retry-After");
            const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
            const delay =
              Number.isFinite(retryAfterSec) && retryAfterSec > 0
                ? Math.min(retryAfterSec, 30) * 1000
                : 1000;
            log.info(
              `Gateway 503 backpressure on ${path}, waiting ${delay}ms (Retry-After=${retryAfterHeader ?? "n/a"}, ${backpressureWaits}/${MAX_BACKPRESSURE_WAITS})`,
            );
            await new Promise((r) => setTimeout(r, delay));
            // Don't burn a retry-budget slot on backpressure —
            // it's a transient signal, not a failure. The for
            // loop's increment fires on `continue`, so decrement
            // first to keep `attempt` flat.
            attempt--;
            continue;
          }
          if (attempt < MAX_RETRIES && isRetryable(res.status)) {
            const delay = INITIAL_BACKOFF_MS * Math.pow(2, attempt);
            log.warn(
              `Gateway returned ${res.status} for ${path}, retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`,
            );
            await new Promise((r) => setTimeout(r, delay));
            continue;
          }
          throw new GatewayResponseError(`Gateway error ${res.status}: ${body}`);
        }

        return res.json();
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (lastError instanceof GatewayResponseError) throw lastError;
        if (isCloudflareRefusalError(lastError)) throw lastError;

        // Network errors (fetch throws) are retryable. Read the whole cause
        // chain: `fetch()` rejects with a bare `TypeError: fetch failed` and
        // names the socket, DNS or TLS failure only in `cause`, so matching
        // the top message alone misses everything but the word "fetch".
        const transportMessage = toErrorMessage(lastError);

        if (attempt < MAX_RETRIES && isTransportFailure(transportMessage)) {
          const delay = INITIAL_BACKOFF_MS * Math.pow(2, attempt);
          log.warn(
            `Network error for ${path}: ${transportMessage}, retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`,
          );
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }

        // Name the request. A transport failure's own message is a category
        // ("fetch failed") and its stack holds only undici internals, so an
        // unnamed one reaches the operator as a source in `error` with no way
        // to tell which host stopped answering.
        throw new Error(`Gateway request ${options.method ?? "GET"} ${path} failed`, {
          cause: err,
        });
      }
    }

    throw lastError ?? new Error("Request failed after retries");
  }

  async upsertDocuments(documents: DocumentInput[]): Promise<void> {
    if (documents.length === 0) return;
    const context = this.sourceWriteEpoch.getStore();
    const writeEpochs = context
      ? Object.fromEntries(
          [...new Set(documents.map((document) => document.sourceId))]
            .filter((sourceId) => sourceId === context.sourceId)
            .map((sourceId) => [sourceId, context.writeEpoch]),
        )
      : undefined;
    // Chunk large batches into smaller per-request payloads. Some
    // sources (whatsapp per-day-per-chat, browser-history per-day)
    // submit 100-200 docs in one call —
    // and the gateway's writer worker holds the EXCLUSIVE COMMIT
    // lock for the full duration of one upsert (typically 7-12s
    // for a 200-doc batch on a real DB). With single-in-flight
    // dispatch in the writer-proxy, every other request — including
    // user-priority cli/portal writes — waits at least that long.
    //
    // Splitting into ~UPSERT_CHUNK chunks turns one 12s op into
    // four 3s ops. Same total throughput (gateway-side batched
    // SAVEPOINT amortises the fsync cost across the chunks),
    // but the priority queue gets four preemption points where
    // it can dispatch a higher-priority op. User-perceived
    // latency under collector ingest improves accordingly.
    //
    // Sequential chunking (not parallel) preserves the
    // collector's existing per-source serialisation semantics:
    // a single source-sync produces docs in deterministic order
    // and the gateway sees them in that order.
    //
    // Chunks are also bounded by serialized size: a handful of maximum-size
    // text exports (10 MiB each) in one 50-document chunk would exceed the
    // gateway's request-body ceiling and fail with a non-retryable 413, so a
    // chunk closes when adding the next document would carry it past
    // DEFAULT_UPSERT_CHUNK_BYTES. A document larger than that on its own is
    // still sent alone rather than refused here.
    for (const chunk of chunkDocuments(
      documents,
      DEFAULT_UPSERT_CHUNK,
      DEFAULT_UPSERT_CHUNK_BYTES,
    )) {
      await this.request("/documents", () => ({
        method: "POST",
        body: JSON.stringify({ documents: this.documentsForPeer(chunk), writeEpochs }),
      }));
    }
  }

  async transcribe(
    audio: Uint8Array,
    mimeType: string,
    opts?: Parameters<AudioTranscribeFn>[2],
  ): Promise<TranscriptionResult | null> {
    // No transcriber to run (the backend reporting `available: false`, or a
    // 4xx such as the 404 of a gateway without the route) returns null — the
    // source records the item as waiting for a transcriber and the page
    // advances as normal.
    //
    // A recording the gateway will not transcribe throws an item-scoped,
    // non-transient `AudioRejectedError` naming why, so the source records the
    // real reason instead of "no transcriber": no bytes at all (never sent; a
    // gateway answers 400 for them), more bytes than the gateway accepts (413),
    // or a request it refused as malformed (400). Every gateway version
    // answers these statuses, so they need no opt-in header.
    //
    // A *transient* backend failure (5xx, or the gateway momentarily
    // unreachable) instead throws a `SyncError("transient")`. That propagates
    // up through the source's page `pMap`, fails the sync page, and leaves the
    // cursor un-advanced so the page retries next tick — a flaky transcriber
    // doesn't silently drop audio attachments from a durable index.
    //
    // Audio the gateway decoded to nothing (a 422 with the unreadable-audio
    // code, which it sends only because this request asks for it) throws an
    // `AudioUnreadableError`, so the source can stop sending those bytes.
    //
    // Sends raw bytes (no base64 inflation) with the audio MIME type as
    // Content-Type; the gateway holds them only for the request. The gateway
    // owns the transcription deadline, which for a long recording on a slow
    // host runs to hours; the client waits past it and only cuts the
    // request off itself when the gateway does not answer at all.
    if (audio.byteLength === 0) {
      throw new AudioRejectedError("empty", "the audio file is empty");
    }
    const qs = opts?.language ? `?language=${encodeURIComponent(opts.language)}` : "";
    let contextHeader = opts?.context
      ? encodeURIComponent(JSON.stringify(opts.context))
      : undefined;
    if (contextHeader && contextHeader.length > 8192) {
      // Optional context must not prevent an otherwise valid audio upload.
      contextHeader = undefined;
    }
    const controller = new AbortController();
    let timedOut = false;
    const deadlineMs = this.transcribeRequestTimeoutMs;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, deadlineMs);
    timeout.unref();
    try {
      const res = await this.inferenceFetch(
        "/inference/transcribe",
        qs,
        audio,
        mimeType,
        "transcribe",
        controller.signal,
        {
          [TRANSCRIBE_REPORT_UNREADABLE_HEADER]: "1",
          ...(contextHeader ? { "x-omnesis-transcription-context": contextHeader } : {}),
        },
        TRANSCRIBE_ITEM_STATUSES,
      );
      if (res === null) return null;
      if (res.status === UNPROCESSABLE_CONTENT) {
        const refusal = (await res.json().catch(() => ({}))) as { code?: unknown };
        if (refusal.code === TRANSCRIBE_AUDIO_UNREADABLE_CODE) throw new AudioUnreadableError();
        return null;
      }
      if (res.status === PAYLOAD_TOO_LARGE) {
        throw new AudioRejectedError(
          "too-large",
          `the audio (${audio.byteLength} bytes) is larger than the gateway transcribes`,
        );
      }
      if (res.status === BAD_REQUEST) {
        const refusal = (await res.json().catch(() => ({}))) as { error?: unknown };
        const detail = typeof refusal.error === "string" ? `: ${refusal.error}` : "";
        throw new AudioRejectedError("refused", `the gateway refused the audio (400)${detail}`);
      }
      const data = (await res.json()) as {
        available?: boolean;
        text?: unknown;
        language?: unknown;
        durationSec?: unknown;
      };
      if (data.available === false || typeof data.text !== "string") return null;
      return {
        text: data.text,
        language: typeof data.language === "string" ? data.language : undefined,
        durationSec: typeof data.durationSec === "number" ? data.durationSec : undefined,
      };
    } catch (err) {
      if (timedOut) {
        throw new SyncError(
          "transient",
          `transcribe request got no answer within ${deadlineMs}ms`,
          { cause: err },
        );
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Change the per-request OCR deadline, for an operator whose OCR backend
   * needs longer than the default to read a dense page. Applies to requests
   * started after the call.
   */
  setOcrRequestTimeoutMs(ms: number | undefined): void {
    this.ocrRequestTimeoutMs = validateTimerMs(
      "ocrRequestTimeoutMs",
      ms ?? DEFAULT_OCR_REQUEST_TIMEOUT_SECONDS * 1000,
    );
  }

  /**
   * Recognize text in an image through the gateway.
   *
   * A request that is refused because OCR is paused was never sent: it throws
   * a transient `SyncError` carrying `retryAfterMs`. A request that reached the
   * deadline throws a transient `SyncError` without one — whether the gateway
   * stopped it there (504) or the client stopped waiting a grace period later.
   */
  async ocr(
    image: Uint8Array,
    mimeType: string,
    opts?: { language?: string; pages?: number[] },
  ): Promise<OcrResult | null> {
    const cooldownRemainingMs = this.ocrCooldownUntil - Date.now();
    if (cooldownRemainingMs > 0) {
      throw new SyncError("transient", "OCR requests paused after a request timeout", {
        retryAfterMs: cooldownRemainingMs,
      });
    }
    // OCR that cannot run (a 4xx response or the backend reporting
    // `available: false`) returns null. Successful OCR with no recognized text
    // returns a non-null result with an empty `text` value.
    //
    // A *transient* backend failure (5xx, or the gateway momentarily
    // unreachable) instead throws a `SyncError("transient")`. The collector's
    // optional OCR boundary converts that to a non-fatal unextracted result;
    // direct callers can still distinguish it from OCR that could not run.
    //
    // Sends raw bytes (no base64 inflation) with the attachment MIME type as
    // Content-Type. The gateway holds the OCR deadline; the client waits a
    // grace period past it so the gateway's answer arrives first, and only
    // cuts the request off itself when the gateway does not answer at all.
    const params = new URLSearchParams();
    if (opts?.language) params.set("language", opts.language);
    if (opts?.pages && opts.pages.length > 0) params.set("pages", opts.pages.join(","));
    const qs = params.toString() ? `?${params.toString()}` : "";
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.ocrRequestTimeoutMs + this.ocrResponseGraceMs);
    timeout.unref();
    try {
      const res = await this.inferenceFetch(
        "/inference/ocr",
        qs,
        image,
        mimeType,
        "OCR",
        controller.signal,
      );
      if (res === null) return null;
      const data = (await res.json()) as {
        available?: boolean;
        text?: unknown;
        language?: unknown;
        pages?: unknown;
        pageTexts?: unknown;
      };
      this.ocrTimeoutsSinceSuccess = 0;
      if (data.available === false || typeof data.text !== "string") return null;
      return {
        text: data.text,
        language: typeof data.language === "string" ? data.language : undefined,
        pages: typeof data.pages === "number" ? data.pages : undefined,
        pageTexts: Array.isArray(data.pageTexts)
          ? data.pageTexts.map((t) => (typeof t === "string" ? t : ""))
          : undefined,
      };
    } catch (err) {
      const gatewayTimedOut = err instanceof InferenceBackendError && err.status === 504;
      if (timedOut || gatewayTimedOut) {
        this.ocrTimeoutsSinceSuccess += 1;
        if (this.ocrTimeoutsSinceSuccess >= OCR_TIMEOUTS_BEFORE_COOLDOWN) {
          this.ocrCooldownUntil = Math.max(
            this.ocrCooldownUntil,
            Date.now() + this.ocrTimeoutCooldownMs,
          );
        }
        throw new SyncError(
          "transient",
          `OCR request timed out after ${this.ocrRequestTimeoutMs}ms`,
          { cause: err },
        );
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * POST raw binary bytes to an `/inference/*` endpoint, applying the shared
   * transport-level transient-vs-permanent policy for OCR/transcription:
   *
   * - 2xx → returns the `Response` so the caller can parse the JSON body.
   * - 4xx (e.g. 404 = backend not enabled, 415 = unsupported type) → returns
   *   `null`. The gateway permanently cannot process this input; successful
   *   extraction with no content is represented by a non-null empty result.
   *   `passStatuses` are 4xx returned to the caller instead, for ones whose
   *   meaning the caller reads.
   * - 5xx, or `fetch` rejecting (gateway unreachable, connection reset,
   *   timeout) → throws `SyncError("transient")`; the caller decides whether
   *   its operation is durable/retryable or optional enrichment.
   *
   * Unlike `request()`, this does NOT retry in-band: OCR/transcription bodies
   * can be tens of MB. Re-posting megabytes three times per blip would only
   * amplify the load on a struggling gateway.
   */
  private async inferenceFetch(
    path: string,
    qs: string,
    body: Uint8Array,
    mimeType: string,
    label: string,
    signal?: AbortSignal,
    extraHeaders?: Record<string, string>,
    passStatuses: readonly number[] = [],
  ): Promise<Response | null> {
    let res: Response;
    try {
      await this.beforeRequest?.();
      res = await fetchAllowingSlowResponse(`${this.baseUrl}${path}${qs}`, {
        method: "POST",
        headers: {
          ...extraHeaders,
          "Content-Type": mimeType || "application/octet-stream",
          Authorization: `Bearer ${this.apiKey}`,
          "User-Agent": "omnesis-collector",
        },
        body: body as unknown as BodyInit,
        signal,
      });
      await assertNotCloudflareAccessRefusal(`${this.baseUrl}${path}`, res);
    } catch (err) {
      if (isCloudflareRefusalError(err)) throw err;
      // Fetch rejection is transient; surface it so the caller applies its own
      // durability policy.
      const msg = err instanceof Error ? err.message : String(err);
      throw new SyncError("transient", `${label} backend unreachable: ${msg}`, { cause: err });
    }
    if (res.ok || passStatuses.includes(res.status)) return res;
    // 5xx, 429 (rate limited) and 408 (request timeout) are transient — the
    // backend is momentarily overloaded or stalled, not permanently unable to
    // extract this input. Surface them so the caller applies its durability
    // policy. Mirrors `isRetryable`.
    if (res.status >= 500 || res.status === 429 || res.status === 408) {
      const detail = await res.text().catch(() => "");
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      throw new InferenceBackendError(
        res.status,
        `${label} backend error ${res.status}${detail ? `: ${detail}` : ""}`,
        retryAfterMs !== undefined ? { retryAfterMs } : {},
      );
    }
    // Other 4xx — the gateway permanently won't extract this input (backend
    // disabled, unsupported type, bad request). Treat as genuinely-no-content.
    log.debug(`${label} request returned ${res.status} — treating as no content`);
    return null;
  }

  /**
   * Upload one document preview as multipart form data. Sent once: a caller
   * that holds a queue of previews owns the retry schedule, and re-posting
   * half a megabyte three times per blip would only add to the load on a
   * gateway that is already struggling.
   */
  async putDocumentPreview(upload: DocumentPreviewUpload): Promise<DocumentPreviewUploadResult> {
    const form = new FormData();
    form.set("providerId", upload.providerId);
    form.set("sourceId", upload.sourceId);
    form.set("externalId", upload.externalId);
    form.set("width", String(upload.width));
    form.set("height", String(upload.height));
    form.set("capturedAt", upload.capturedAt);
    form.set(
      "image",
      new Blob([upload.bytes as unknown as BlobPart], { type: upload.contentType }),
      "preview",
    );
    const path = "/documents/preview";
    let res: Response;
    try {
      await this.beforeRequest?.();
      res = await fetch(`${this.baseUrl}${path}`, {
        redirect: "manual",
        method: "PUT",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "User-Agent": "omnesis-collector",
        },
        body: form,
        signal: AbortSignal.timeout(PREVIEW_UPLOAD_TIMEOUT_MS),
      });
    } catch (err) {
      return { outcome: "transient", reason: toErrorMessage(err) };
    }
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { storedAt?: unknown } | null;
      return {
        outcome: "stored",
        ...(typeof body?.storedAt === "string" ? { storedAt: body.storedAt } : {}),
      };
    }
    const code = await res
      .json()
      .then((body: unknown) =>
        body && typeof body === "object" && typeof (body as { code?: unknown }).code === "string"
          ? (body as { code: string }).code
          : undefined,
      )
      .catch(() => undefined);
    return classifyPreviewUploadResponse(
      res.status,
      code,
      parseRetryAfterMs(res.headers.get("retry-after")),
    );
  }

  async deleteDocuments(
    providerId: ProviderId,
    sourceId: SourceId,
    externalIds: string[],
  ): Promise<void> {
    if (externalIds.length === 0) return;
    const context = this.sourceWriteEpoch.getStore();
    const writeEpoch = context?.sourceId === sourceId ? context.writeEpoch : undefined;
    await this.request("/documents/delete", () => ({
      method: "POST",
      body: JSON.stringify({
        providerId,
        sourceId,
        externalIds: this.idsForPeer(sourceId, externalIds),
        writeEpoch,
      }),
    }));
  }

  async reconcileSnapshot(
    providerId: ProviderId,
    sourceId: SourceId,
    presentExternalIds: string[],
    membershipCoverage?: "all-history",
    snapshotParamsFingerprint?: string,
  ): Promise<number> {
    const data = await this.reconcileSnapshotResponse(
      providerId,
      sourceId,
      presentExternalIds,
      membershipCoverage,
      snapshotParamsFingerprint,
    );
    return data.deleted;
  }

  async reconcileSnapshotAbsence(
    providerId: ProviderId,
    sourceId: SourceId,
    presentExternalIds: string[],
    membershipCoverage?: "all-history",
    snapshotParamsFingerprint?: string,
  ): Promise<SnapshotAbsenceOutcome | undefined> {
    const data = await this.reconcileSnapshotResponse(
      providerId,
      sourceId,
      presentExternalIds,
      membershipCoverage,
      snapshotParamsFingerprint,
    );
    return data.absence;
  }

  private async reconcileSnapshotResponse(
    providerId: ProviderId,
    sourceId: SourceId,
    presentExternalIds: string[],
    membershipCoverage?: "all-history",
    snapshotParamsFingerprint?: string,
  ): Promise<ReconcileResponse> {
    const context = this.sourceWriteEpoch.getStore();
    const writeEpoch = context?.sourceId === sourceId ? context.writeEpoch : undefined;
    // Generated outside request(), whose transient retries reuse this exact
    // body. A committed response that is lost in transit must not count the
    // same completed snapshot as fresh absence evidence on the retry.
    const observationId = randomUUID();
    return (await this.request("/documents/reconcile", () => ({
      method: "POST",
      body: JSON.stringify({
        providerId,
        sourceId,
        presentExternalIds: this.idsForPeer(sourceId, presentExternalIds),
        membershipCoverage,
        snapshotParamsFingerprint,
        writeEpoch,
        observationId,
      }),
    }))) as ReconcileResponse;
  }

  async getDocumentCount(sourceId: SourceId): Promise<number> {
    const data = (await this.request(
      `/documents/count/${encodeURIComponent(sourceId)}`,
    )) as DocumentCountResponse;
    return data.count;
  }

  async getSourceStats(sourceId: SourceId): Promise<SourceStats> {
    return this.request(`/documents/stats/${encodeURIComponent(sourceId)}`);
  }

  async getWipeEpoch(sourceId: SourceId): Promise<number | undefined> {
    const data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}`);
    return typeof data.wipeEpoch === "number" ? data.wipeEpoch : undefined;
  }

  async getFilterListDigests(sourceId: SourceId): Promise<Record<string, string> | undefined> {
    const data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}`);
    const digests: unknown = data.filterListDigests;
    if (typeof digests !== "object" || digests === null) return undefined;
    return Object.fromEntries(
      Object.entries(digests).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  }

  async getSourceContainerListState(sourceId: SourceId): Promise<
    | {
        fields: string[];
        digests: Record<string, string>;
      }
    | undefined
  > {
    try {
      const data = await this.request(
        `/sync-state/${encodeURIComponent(sourceId)}/container-lists`,
      );
      if (
        !Array.isArray(data.fields) ||
        !data.fields.every((field: unknown) => typeof field === "string") ||
        typeof data.digests !== "object" ||
        data.digests === null
      )
        return undefined;
      return {
        fields: data.fields as string[],
        digests: Object.fromEntries(
          Object.entries(data.digests).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Gateway error 404:"))
        return undefined;
      throw error;
    }
  }

  async beginSyncAttempt(
    sourceId: SourceId,
    options: { signal?: AbortSignal; attemptId?: string } = {},
  ): Promise<number | undefined> {
    try {
      // A file change can be the only wake-up during a gateway restart.
      // Allow 31s of backoff for its preflight before starting any work.
      const data = await this.request(
        `/sync-state/${encodeURIComponent(sourceId)}/begin`,
        {
          method: "POST",
          signal: options.signal,
          body: JSON.stringify({ attemptId: options.attemptId }),
        },
        5,
      );
      return typeof data.wipeEpoch === "number" ? data.wipeEpoch : undefined;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Gateway error 404:")) {
        return undefined;
      }
      throw error;
    }
  }

  async revokeSyncAttempt(
    sourceId: SourceId,
    writeEpoch?: number,
    attemptId?: string,
  ): Promise<boolean> {
    const data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}/revoke`, {
      method: "POST",
      body: JSON.stringify({ writeEpoch, attemptId }),
    });
    return data.revoked === true;
  }

  async claimSyncLease(
    sourceId: SourceId,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ granted: boolean; holder?: string; reason?: string; expiresAt?: number }> {
    try {
      const data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}/lease`, {
        method: "POST",
        signal: options.signal,
        body: JSON.stringify({}),
      });
      return {
        granted: data.granted === true,
        holder: typeof data.holder === "string" ? data.holder : undefined,
        reason: typeof data.reason === "string" ? data.reason : undefined,
        expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : undefined,
      };
    } catch (error) {
      // A gateway without the lease route hosts one device per source.
      if (error instanceof Error && error.message.startsWith("Gateway error 404:")) {
        return { granted: true };
      }
      throw error;
    }
  }

  async releaseSyncLease(sourceId: SourceId): Promise<boolean> {
    try {
      const data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}/lease`, {
        method: "DELETE",
      });
      return data.released === true;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Gateway error 404:")) return false;
      throw error;
    }
  }

  runWithSourceWriteEpoch<T>(
    sourceId: SourceId,
    writeEpoch: number,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.sourceWriteEpoch.run({ sourceId, writeEpoch }, operation);
  }

  async getSyncState(sourceId: SourceId): Promise<SyncState | null> {
    const data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}`);
    if (!data.cursor) return null;
    return {
      sourceId,
      cursor: data.cursor,
      lastSyncedAt: data.lastSyncedAt,
      hasMeta: data.hasMeta,
      initialInventory: data.initialInventory,
      wipeEpoch: data.wipeEpoch,
      contentPasses: data.contentPasses,
    };
  }

  async getSourceBootstrapState(sourceId: SourceId): Promise<SyncCursor | null> {
    let data: unknown;
    try {
      data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}/bootstrap-state`);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Gateway error 404:")) {
        // Preserve the legacy envelope: getSyncState intentionally discards
        // its epoch when there is no checkpoint. Supported collectors claim
        // an epoch before their first write, and every reset advances it.
        const state: unknown = await this.request(`/sync-state/${encodeURIComponent(sourceId)}`);
        if (state && typeof state === "object" && !Array.isArray(state) && "cursor" in state) {
          const cursor = state.cursor;
          if (
            cursor &&
            typeof cursor === "object" &&
            !Array.isArray(cursor) &&
            Object.keys(cursor).length > 0
          )
            return { ...cursor };
          if (
            cursor === null &&
            "lastSyncedAt" in state &&
            state.lastSyncedAt === null &&
            "wipeEpoch" in state &&
            state.wipeEpoch === 0
          )
            return null;
        }
        throw new RetainedStateUnsupportedError(
          "Gateway cannot retain source identities across a reset. Update the gateway before initializing this source.",
          { cause: error },
        );
      }
      throw error;
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || !("cursor" in data)) {
      throw new Error("Gateway returned invalid source bootstrap state");
    }
    const cursor = data.cursor;
    if (cursor === null) return null;
    if (typeof cursor !== "object" || Array.isArray(cursor)) {
      throw new Error("Gateway returned invalid source bootstrap state");
    }
    return { ...cursor };
  }

  async getInitialSourceInventory(sourceId: SourceId): Promise<InitialSourceInventory | undefined> {
    const data = await this.request(`/sync-state/${encodeURIComponent(sourceId)}`);
    return data.initialInventory;
  }

  async setSyncState(sourceId: SourceId, cursor: SyncCursor, meta?: SourceSyncMeta): Promise<void> {
    await this.request(`/sync-state/${encodeURIComponent(sourceId)}`, {
      method: "POST",
      body: JSON.stringify({ cursor, ...meta }),
    });
  }

  async setSourceMeta(sourceId: SourceId, meta: SourceSyncMeta): Promise<void> {
    await this.request(`/sync-state/${encodeURIComponent(sourceId)}/meta`, {
      method: "POST",
      body: JSON.stringify(meta),
    });
  }

  async getMembershipInventory(
    sourceId: SourceId,
    writeEpoch: number,
    paramsFingerprint: string,
  ): Promise<MembershipInventoryContext | undefined> {
    try {
      const response: unknown = await this.request(
        `/sync-state/${encodeURIComponent(sourceId)}/membership-inventory?writeEpoch=${writeEpoch}&paramsFingerprint=${encodeURIComponent(paramsFingerprint)}`,
      );
      if (!isMembershipInventoryContext(response)) {
        throw new Error("Gateway returned an invalid membership inventory checkpoint");
      }
      return response;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Gateway error 404:"))
        return undefined;
      throw error;
    }
  }

  async reconcileMembershipInventory(
    sourceId: SourceId,
    page: { id: string; pendingPageId: string; writeEpoch: number },
  ): Promise<{
    completed: true;
    absence?: SnapshotAbsenceOutcome;
    membershipInventory: MembershipInventoryContext;
  }> {
    return this.request(
      `/sync-state/${encodeURIComponent(sourceId)}/membership-inventory/reconcile`,
      {
        method: "POST",
        body: JSON.stringify(page),
      },
    );
  }

  async getPendingStructuredPage(sourceId: SourceId): Promise<PendingStructuredPage | null> {
    return this.request(`/sync-state/${encodeURIComponent(sourceId)}/pending-page`);
  }

  async prepareStructuredPage(
    sourceId: SourceId,
    page: Omit<PendingStructuredPage, "cursorCommitted"> & { writeEpoch: number },
  ): Promise<PendingStructuredPage> {
    return this.request(`/sync-state/${encodeURIComponent(sourceId)}/pending-page`, () => ({
      method: "POST",
      body: JSON.stringify(
        this.peerDocumentItems
          ? page
          : { ...page, result: this.resultForPeer(sourceId, page.result) },
      ),
    }));
  }

  /** A structured page's result as the gateway the last check reached can store it. */
  private resultForPeer(
    sourceId: SourceId,
    result: PendingStructuredPage["result"],
  ): PendingStructuredPage["result"] {
    return {
      ...result,
      ...(result.documents !== undefined
        ? { documents: this.documentsForPeer(result.documents) }
        : {}),
      ...(result.deletedExternalIds !== undefined
        ? { deletedExternalIds: this.idsForPeer(sourceId, result.deletedExternalIds) }
        : {}),
      ...(result.presentExternalIds !== undefined
        ? { presentExternalIds: this.idsForPeer(sourceId, result.presentExternalIds) }
        : {}),
    };
  }

  async acknowledgeStructuredPage(
    sourceId: SourceId,
    page: { id: string; writeEpoch: number },
  ): Promise<{ acknowledged: boolean }> {
    return this.request(`/sync-state/${encodeURIComponent(sourceId)}/pending-page`, {
      method: "DELETE",
      body: JSON.stringify(page),
    });
  }

  async abandonStructuredPage(
    sourceId: SourceId,
    page: { id: string; writeEpoch: number },
  ): Promise<{ abandoned: boolean }> {
    return this.request(`/sync-state/${encodeURIComponent(sourceId)}/pending-page/abandon`, {
      method: "POST",
      body: JSON.stringify(page),
    });
  }

  /**
   * Push the full list of per-source URL canonicalizers to the gateway.
   * Sent at collector startup before the first sync runs; gateway holds
   * the registry in memory and applies it during ingest + URL lookup.
   * Replaces whatever was previously registered.
   */
  async setUrlCanonicalizers(
    canonicalizers: Array<{
      hosts: string[];
      rules: Array<{ match: string; replacement: string }>;
    }>,
  ): Promise<void> {
    await this.request("/admin/url-canonicalizers", {
      method: "POST",
      body: JSON.stringify({ canonicalizers }),
    });
  }

  /** Publish one coherent generation of every declaration that affects URL linking. */
  async setLinkDeclarations(input: {
    canonicalizers: Array<{
      hosts: string[];
      rules: Array<{ match: string; replacement: string }>;
    }>;
    traversalHubPrefixes: string[];
    fallbackRepresentationPrefixes: string[];
    referenceOnlyPrefixes: string[];
    patterns: Array<{ regex: string }>;
    sourceAttributions?: Record<string, string>;
  }): Promise<void> {
    await this.request("/admin/link-declarations", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  /**
   * Push the full list of per-source-type score priors to the gateway.
   * Sent at collector startup; the gateway merges these with the user's
   * `search.sourcePriors.weights` from `omnesis.json` (user keys win).
   * Replaces the collector-declared layer in full; built-in gateway defaults
   * are unaffected.
   */
  async setSourcePriorDefaults(
    entries: Array<{ sourceIdPrefix: string; weight: number }>,
  ): Promise<void> {
    await this.request("/admin/source-prior-defaults", {
      method: "POST",
      body: JSON.stringify({ entries }),
    });
  }

  /**
   * Push the complete descriptor-derived URL role sets. Sent at collector
   * startup; traversal hubs suppress noisy graph pivots, fallback
   * representations yield inbound URLs to owners while remaining connected,
   * and reference-only documents never claim inbound URLs. Replaces the
   * collector-declared layers atomically.
   */
  async setUrlGraphRoles(
    traversalHubPrefixes: string[],
    fallbackRepresentationPrefixes: string[],
    referenceOnlyPrefixes: string[],
  ): Promise<void> {
    await this.request("/admin/url-graph-roles", {
      method: "POST",
      body: JSON.stringify({
        traversalHubPrefixes,
        fallbackRepresentationPrefixes,
        referenceOnlyPrefixes,
      }),
    });
  }

  /** @deprecated Use setUrlGraphRoles. Retained for older collector clients. */
  async setUrlHubSources(prefixes: string[]): Promise<void> {
    await this.request("/admin/url-hub-sources", {
      method: "POST",
      body: JSON.stringify({ prefixes }),
    });
  }

  /**
   * Declare the self-identity hooks of the sources this collector hosts, from
   * `defineSource.selfIdentity`. Sent on collector startup and after every
   * source add. The gateway merges entries by source type across collectors,
   * so a push never erases a sibling's, and runs its self-detection pass to
   * resolve a source's self-authored PersonMentions to the self person
   * without branching on a source name.
   */
  async declareSelfIdentitySources(
    entries: Array<{ sourceType: string; aliasPrefix: string; accountPattern?: string }>,
  ): Promise<void> {
    await this.request("/admin/self-identity-sources", {
      method: "POST",
      body: JSON.stringify({ entries }),
    });
  }

  /**
   * Push the url-id patterns declared by every KNOWN source type (every
   * loaded source definition's `urlPatterns`), not just the added ones.
   * Sent at collector startup; the gateway holds the set in memory and
   * uses it as the link-extraction keep-gate so a link to a not-yet-added
   * source survives and resolves once that source is ingested.
   * Replaces whatever was previously registered.
   */
  async setKnownUrlPatterns(patterns: Array<{ regex: string }>): Promise<void> {
    await this.request("/admin/known-url-patterns", {
      method: "POST",
      body: JSON.stringify({ patterns }),
    });
  }

  /**
   * Push the union of every KNOWN source type's `ownedWebDomains` (every
   * loaded source definition's declared web hosts), not just the added ones.
   * Sent at collector startup; the gateway holds the set in memory and serves
   * it on the public `GET /owned-web-domains` route so the browser-capture
   * source can skip hosts already owned by another source. Replaces
   * whatever was previously registered.
   */
  async setOwnedWebDomains(domains: string[]): Promise<void> {
    await this.request("/admin/owned-web-domains", {
      method: "POST",
      body: JSON.stringify({ domains }),
    });
  }

  /**
   * Push the `documentEventProfile` of every KNOWN source type (every loaded
   * source definition's declaration), not just the added ones. Sent at
   * collector startup; the gateway persists the set so subscription
   * compilation can project each source's queryable document surface across a
   * restart the collector has not yet reconnected after. Replaces whatever was
   * previously stored.
   */
  async setDocumentEventProfiles(entries: DocumentEventProfilePublication[]): Promise<void> {
    await this.request("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({ entries }),
    });
  }

  /**
   * Push the union of external widget-vendor origins declared by every KNOWN
   * `link-widget` source (every loaded descriptor's `widgetOrigins`), not just
   * the added ones. Sent at collector startup; the gateway holds the aggregate
   * in memory and folds it into the portal's Content-Security-Policy so a
   * source's hosted widget (Plaid Link, …) can load its vendor SDK + iframe in
   * the browser. Replaces whatever was previously registered.
   */
  async setWidgetOrigins(origins: {
    script: string[];
    frame: string[];
    connect: string[];
  }): Promise<void> {
    await this.request("/admin/widget-origins", {
      method: "POST",
      body: JSON.stringify(origins),
    });
  }

  async setWidgetRenderers(renderers: Array<{ kind: string; modulePath: string }>): Promise<void> {
    await this.request("/admin/widget-renderers", {
      method: "POST",
      body: JSON.stringify({ renderers }),
    });
  }

  /**
   * Re-derive `source_url` on every existing document row using the
   * currently-registered canonicalizers. Idempotent. The collector
   * calls this after registering canonicalizers so documents ingested
   * before the canonicalizers existed get re-canonicalized in place.
   * Background mode is opt-in; older gateways may still wait for completion.
   */
  async recomputeSourceUrls(options?: { background?: boolean }): Promise<void> {
    const query = options?.background === true ? "?background=true" : "";
    await this.request(`/admin/url-canonicalizers/recompute-source-urls${query}`, {
      method: "POST",
      body: "{}",
    });
  }

  async upsertWithCursor(args: {
    inventoryPage?: MembershipInventoryPage;
    snapshotParamsFingerprint?: string;
    initialInventory?: InitialSourceInventory;
    pendingPageId?: string;
    providerId: ProviderId;
    sourceId: SourceId;
    documents?: DocumentInput[];
    documentTemporalProjections?: DocumentTemporalProjectionSpec[];
    deletedExternalIds?: string[];
    presentExternalIds?: string[];
    /** Complete membership inventory; requires this page's stable observationId on HTTP. */
    membershipCoverage?: "all-history";
    /** See `SyncResult.presentClaims`. Mutually exclusive with the above. */
    presentClaims?: SnapshotClaim[];
    observationId?: string;
    /** Source-declared structural edges for this page. */
    edges?: EdgeDeclaration[];
    hasMore: boolean;
    cursor: SyncCursor;
    /** Wipe epoch read at sync start; lets the gateway reject stale writes. */
    wipeEpoch?: number;
    /** Forward-looking consent deadline (ISO) the source reported this page. */
    consentExpiresAt?: string | null;
    watermark?: SourceWatermark;
    meta?: Omit<SourceSyncMeta, "contentRetention">;
    filterLists?: FilterListPublication[];
    sourceVersion?: number;
    fullReadComplete?: boolean;
    /** How current the page leaves the source; see `SourceFrontierReport`. */
    frontier?: SourceFrontierReport;
  }): Promise<UpsertWithCursorResponse> {
    return (await this.request("/documents/with-cursor", () => {
      if (this.peerDocumentItems) return { method: "POST", body: JSON.stringify(args) };
      // Documents first: what they withhold is left out of the ids after them.
      const documents = args.documents && this.documentsForPeer(args.documents);
      return {
        method: "POST",
        body: JSON.stringify({
          ...args,
          documents,
          deletedExternalIds: this.idsForPeer(args.sourceId, args.deletedExternalIds),
          presentExternalIds: this.idsForPeer(args.sourceId, args.presentExternalIds),
        }),
      };
    })) as UpsertWithCursorResponse;
  }

  async writeLeadingPageDocuments(args: {
    providerId: ProviderId;
    sourceId: SourceId;
    documents: DocumentInput[];
    documentTemporalProjections?: DocumentTemporalProjectionSpec[];
    initialInventory?: InitialSourceInventory;
    wipeEpoch?: number;
    sourceVersion?: number;
  }): Promise<{ remaining: DocumentInput[]; refused?: UpsertWithCursorResponse }> {
    const { documents, ...page } = args;
    const slices = pageDocumentSlices(documents, this.pageDocumentBytes);
    if (slices.length === 1) return { remaining: documents };
    // A gateway that does not store parts is sent only first parts, and
    // refuses a page without a cursor. Asked now, not at the last request,
    // since what it answers decides whether to slice at all.
    const peer = await this.beforeRequest?.();
    if (peer) this.peerDocumentItems = peer.documentItems;
    if (!this.peerDocumentItems) return { remaining: documents };
    let sent = 0;
    for (const slice of slices.slice(0, -1)) {
      const response = (await this.request("/documents/with-cursor", () => ({
        method: "POST",
        body: JSON.stringify({
          ...page,
          documents: this.documentsForPeer(slice),
          hasMore: true,
        }),
      }))) as UpsertWithCursorResponse;
      if (response.rejected || response.rejectedAsRemoved)
        return { remaining: documents.slice(sent), refused: response };
      sent += slice.length;
    }
    return { remaining: documents.slice(sent) };
  }

  async writeContentPassDocuments(args: {
    providerId: ProviderId;
    sourceId: SourceId;
    documents: DocumentInput[];
    documentTemporalProjections?: DocumentTemporalProjectionSpec[];
    contentPass: { content: ResyncContent; requestedAt: string };
    wipeEpoch?: number;
    sourceVersion?: number;
  }): Promise<{ written: string[]; refused?: UpsertWithCursorResponse }> {
    const { documents, ...page } = args;
    const written: string[] = [];
    if (documents.length === 0) return { written };
    for (const slice of pageDocumentSlices(documents, this.pageDocumentBytes)) {
      const response = (await this.request("/documents/with-cursor", () => ({
        method: "POST",
        body: JSON.stringify({ ...page, documents: this.documentsForPeer(slice), hasMore: true }),
      }))) as UpsertWithCursorResponse;
      if (response.rejected || response.rejectedAsRemoved) return { written, refused: response };
      written.push(...(response.written ?? []));
    }
    return { written };
  }

  async commitContentPass(
    sourceId: SourceId,
    content: ResyncContent,
    progress: ContentPassProgress,
  ): Promise<boolean> {
    const answer = await this.request(
      `/sync-state/${encodeURIComponent(sourceId)}/content-passes/${content}`,
      { method: "POST", body: JSON.stringify(progress) },
    );
    return answer.live === true;
  }

  async listDocuments(
    opts: ListDocumentsOptions,
  ): Promise<{ documents: ListedDocument[]; hasMore: boolean; nextCursor?: string }> {
    const params = new URLSearchParams();
    if (opts.updatedSince) params.set("updatedSince", opts.updatedSince);
    if (opts.excludeSourceIds && opts.excludeSourceIds.length > 0) {
      params.set("excludeSources", opts.excludeSourceIds.join(","));
    }
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    // Gateway expects `?cursor=` (the opaque
    // pageInfo.nextCursor from the previous page). Accept the legacy
    // `afterId` field as an alias for one cycle.
    const cursor = opts.cursor ?? opts.afterId;
    if (cursor) params.set("cursor", cursor);

    const qs = params.toString();
    // Gateway returns the canonical `Page<T>` envelope:
    //   { items: ListedDocument[], pageInfo: { hasMore, limit, nextCursor? } }
    // Re-shape into the `{ documents, hasMore, nextCursor }` tuple the
    // existing collector code expects so we don't have to rewrite every
    // call site (sole user, but iOS/CLI/portal already migrated; the
    // collector consumer surface is the last holdout).
    type PageEnvelope = {
      items: ListedDocument[];
      pageInfo: { hasMore: boolean; limit: number; nextCursor?: string };
    };
    const data: PageEnvelope = await this.request(`/documents/list${qs ? `?${qs}` : ""}`);
    return {
      documents: data.items ?? [],
      hasMore: data.pageInfo?.hasMore ?? false,
      nextCursor: data.pageInfo?.nextCursor,
    };
  }

  async checkExistingExternalIds(
    providerId: ProviderId,
    sourceId: SourceId,
    externalIds: string[],
  ): Promise<string[]> {
    if (externalIds.length === 0) return [];
    const data = (await this.request("/documents/exists", {
      method: "POST",
      body: JSON.stringify({ providerId, sourceId, externalIds }),
    })) as DocumentExistsResponse;
    return data.existingIds;
  }

  async checkExistingDocumentVersions(
    providerId: ProviderId,
    sourceId: SourceId,
    expectedContentHashes: readonly DocumentVersionExpectation[],
  ): Promise<string[] | undefined> {
    if (expectedContentHashes.length > 500)
      throw new RangeError("Version checks accept at most 500 identifiers");
    if (expectedContentHashes.length === 0) return [];
    const versions = new Map<string, string>();
    for (const { externalId, contentHash } of expectedContentHashes) {
      if (versions.has(externalId) && versions.get(externalId) !== contentHash)
        throw new TypeError("Conflicting expected document versions");
      versions.set(externalId, contentHash);
    }
    try {
      const data = (await this.request("/documents/exists", {
        method: "POST",
        body: JSON.stringify({
          providerId,
          sourceId,
          externalIds: [...versions.keys()],
          expectedContentHashes: [...versions].map(([externalId, contentHash]) => ({
            externalId,
            contentHash,
          })),
        }),
      })) as DocumentExistsResponse;
      if (!Array.isArray(data.matchingIds) || data.matchingIds.some((id) => typeof id !== "string"))
        return undefined;
      return [...new Set(data.matchingIds.filter((id) => versions.has(id)))];
    } catch (error) {
      if (error instanceof GatewayResponseError && /^Gateway error (400|404):/.test(error.message))
        return undefined;
      throw error;
    }
  }

  async deleteAllBySource(sourceId: SourceId): Promise<number> {
    const data = (await this.request(
      `/documents/delete-all/source/${encodeURIComponent(sourceId)}`,
      { method: "POST" },
    )) as DeleteAllResponse;
    return data.deleted;
  }

  async deleteAllByProvider(providerId: ProviderId): Promise<number> {
    const data = (await this.request(
      `/documents/delete-all/provider/${encodeURIComponent(providerId)}`,
      { method: "POST" },
    )) as DeleteAllResponse;
    return data.deleted;
  }

  async listDocumentIds(): Promise<string[]> {
    const data = (await this.request("/documents/ids")) as DocumentIdsResponse;
    return data.ids;
  }

  async getDbSize(): Promise<number | null> {
    const data = (await this.request("/db-size")) as DbSizeResponse;
    return data.sizeBytes;
  }

  async getIndexStats(): Promise<IndexStats | null> {
    try {
      const data = await this.request("/index/stats");
      if (!data.enabled) return null;
      return data as IndexStats;
    } catch {
      return null;
    }
  }

  async search(query: GatewaySearchQuery): Promise<GatewaySearchResponse> {
    return this.request("/search", {
      method: "POST",
      body: JSON.stringify(query),
    });
  }

  async ingestAnalyticsPage(page: AnalyticsPageIngest): Promise<IngestAnalyticsResponse> {
    // A page may upsert records, delete rows, or both — only skip the round
    // trip when there is nothing to do. A schema-only call (empty
    // records, no deletes, schema given) still goes through: it registers or
    // refreshes the table and its catalog row without inserting any rows.
    if (
      page.records.length === 0 &&
      (page.deletedKeys?.length ?? 0) === 0 &&
      (page.deletedIds?.length ?? 0) === 0 &&
      page.presentKeys === undefined &&
      page.presentIds === undefined &&
      !page.schema &&
      !page.pendingPageId
    ) {
      return { ingested: 0 };
    }
    const context = this.sourceWriteEpoch.getStore();
    const inheritedWriteEpoch =
      page.sourceId && context?.sourceId === page.sourceId ? context.writeEpoch : undefined;
    return (await this.request("/analytics/ingest", {
      method: "POST",
      body: JSON.stringify({
        tableName: page.tableName,
        pendingPageId: page.pendingPageId,
        writeOrdinal: page.writeOrdinal,
        records: page.records,
        schema: page.schema,
        sourceId: page.sourceId,
        deletedKeys: page.deletedKeys,
        presentKeys: page.presentKeys,
        deletedIds: page.deletedIds,
        deleteKeyColumn: page.deleteKeyColumn,
        presentIds: page.presentIds,
        writeEpoch: page.writeEpoch ?? inheritedWriteEpoch,
        observationId: page.observationId,
        snapshotParamsFingerprint: page.snapshotParamsFingerprint,
      }),
    })) as IngestAnalyticsResponse;
  }

  async getAnalyticsCatalog(): Promise<AnalyticsCatalogEntry[]> {
    const data = await this.request("/analytics/catalog");
    return data.tables ?? [];
  }

  async queryAnalytics(
    sql: string,
    limit?: number,
    sourceId?: string,
  ): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
    const data = await this.request("/analytics/sql", {
      method: "POST",
      body: JSON.stringify({ sql, limit, sourceId }),
    });
    const columns: string[] = data.columns ?? [];
    const rawRows: unknown[][] = data.rows ?? [];
    // Gateway returns rows as arrays-of-cells; sources are far easier to
    // write against keyed records, so zip here once.
    const rows = rawRows.map((row) => {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < columns.length; i++) {
        obj[columns[i]!] = row[i];
      }
      return obj;
    });
    return { columns, rows };
  }

  async getConfig(): Promise<{ config: OmnesisConfig; version: number }> {
    return this.request("/config");
  }

  async getAdminConfig(): Promise<{ config: OmnesisConfig; version: number }> {
    return this.request("/admin/config");
  }

  async ping(): Promise<boolean> {
    try {
      await fetch(`${this.baseUrl}/health`);
      return true;
    } catch {
      return false;
    }
  }

  // ── Admin source registry mirror (migration bridge) ──────────────────────
  //
  // The collector still owns the canonical source list (collector.json) but
  // pushes its state to the gateway so the portal/admin API see a fully
  // registered source set instead of "discovered" ghosts.

  async bulkUpsertSources(
    // The canonical body shape is `BulkUpsertSourcesBody.sources` from
    // `packages/gateway/src/http/schemas/admin.ts`. Mirrored here so the
    // collector doesn't take a runtime dependency on the gateway package;
    // any drift surfaces as a 400 from the schema validator on the
    // gateway side. The branded ID fields are required so a misuse like
    // passing a raw `string` won't compile.
    sources: Array<{
      /** Optional explicit id (overrides type:accountId derivation). */
      id?: SourceId;
      type: SourceType;
      accountId: AccountId;
      /**
       * What the source declares about this account. Omitted when it declares
       * nothing, which is most of them.
       */
      account?: AccountDescriptor;
      config?: Record<string, unknown>;
      memberConfig?: Record<string, unknown>;
      enabled?: boolean;
    }>,
  ): Promise<{
    count: number;
    sources: Array<{ id: string; updated: boolean; memberConfigApplied?: boolean }>;
    /**
     * Per-entry rejections (e.g. the source is hosted by another device).
     * The HTTP call succeeds with partial results; callers registering
     * specific accounts must check their entries actually landed.
     */
    errors: Array<{ entry: unknown; error: string }>;
  }> {
    const path = sources.some((source) => source.memberConfig !== undefined)
      ? "/devices/sources/bulk-upsert-member-config"
      : "/devices/sources/bulk-upsert";
    return this.request(path, {
      method: "POST",
      body: JSON.stringify({ sources }),
    });
  }

  async deleteAdminSource(sourceId: SourceId): Promise<void> {
    // The collector's own tokens may not have admin scope; this route is
    // gated by admin in middleware, so the call may 403 for non-admin
    // collectors. Silent-fail is acceptable — the gateway-side delete only
    // matters for keeping the registry tidy.
    await this.request(`/admin/sources/${encodeURIComponent(sourceId)}`, {
      method: "DELETE",
    });
  }
}

/**
 * Cut a sync page's documents into consecutive slices of at most `maxBytes`
 * encoded bytes each, for `writeLeadingPageDocuments`.
 *
 * The parts of one whole are adjacent on a page, and a whole is kept in one
 * slice unless it alone is larger than `maxBytes`; then it is cut between its
 * parts like any other run of documents. A document larger than `maxBytes` on
 * its own is a slice of its own. Every slice holds at least one document, and
 * an empty page is one empty slice.
 */
export function pageDocumentSlices<T extends DocumentInput>(
  documents: readonly T[],
  maxBytes: number,
): T[][] {
  // Runs of adjacent documents that belong to one whole.
  const wholes: Array<{ documents: T[]; sizes: number[]; bytes: number }> = [];
  let previousBase: string | undefined;
  for (const document of documents) {
    const base = document.continuation?.of ?? document.externalId;
    // One separating comma per document in the page's array.
    const size = encodedJsonBytes(document) + 1;
    const whole = wholes.at(-1);
    if (whole && base === previousBase) {
      whole.documents.push(document);
      whole.sizes.push(size);
      whole.bytes += size;
    } else {
      wholes.push({ documents: [document], sizes: [size], bytes: size });
    }
    previousBase = base;
  }
  const slices: T[][] = [];
  let current: T[] = [];
  let currentBytes = 0;
  const add = (document: T, size: number): void => {
    if (current.length > 0 && currentBytes + size > maxBytes) {
      slices.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(document);
    currentBytes += size;
  };
  for (const whole of wholes) {
    // A whole that fits a slice but not the rest of this one starts the next.
    if (current.length > 0 && currentBytes + whole.bytes > maxBytes && whole.bytes <= maxBytes) {
      slices.push(current);
      current = [];
      currentBytes = 0;
    }
    whole.documents.forEach((document, index) => add(document, whole.sizes[index]!));
  }
  slices.push(current);
  return slices;
}

/**
 * Split a batch into request-sized chunks: at most `maxItems` documents and,
 * approximately, at most `maxBytes` of serialized JSON per chunk. Sizes are
 * estimated from each document's serialized length, so the per-request
 * envelope (`writeEpochs`, brackets) adds only a few bytes on top.
 */
export function chunkDocuments<T>(
  documents: readonly T[],
  maxItems: number,
  maxBytes: number,
): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 0;
  for (const document of documents) {
    const bytes = JSON.stringify(document).length + 1;
    const wouldOverflow =
      current.length > 0 && (current.length >= maxItems || currentBytes + bytes > maxBytes);
    if (wouldOverflow) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(document);
    currentBytes += bytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
