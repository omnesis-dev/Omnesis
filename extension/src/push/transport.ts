// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PAGE_VISITS_SCHEMA, WEB_SOURCE_ID } from "./documents.js";
import { normalizeGatewayUrl } from "./pairing.js";
import {
  networkReason,
  parseSuccessfulDelivery,
  responseReason,
  type DeliveryOutcome,
} from "./delivery-response.js";
import { boundedRequest } from "./bounded-request.js";
import { boundedGatewayReason } from "./response-body.js";
import type { SourceFrontierReport } from "@omnesis/types";
import type { FetchLike, FetchLikeResponse, QueueItem } from "./types.js";

/**
 * The query parameter that carries the extension's own product version to the
 * gateway, which records it on this browser's device row when it changed.
 * The extension never opens a device socket, so without it the row keeps the
 * version it paired with through every update.
 *
 * A query parameter rather than a header: these requests are already
 * non-simple (bearer + JSON), and a custom header could fail the preflight of
 * a gateway whose CORS policy lists only its standard headers. A gateway that
 * predates the parameter ignores it. It names the build, never the user.
 */
export const CLIENT_VERSION_PARAM = "clientVersion";

/** The version of the frontier report this build sends. */
const FRONTIER_PROTOCOL = 1;

/** Bounded HTTP transport and response classification for the push facade. */
export class PushTransport {
  private readonly base: string;
  private readonly query: string;

  constructor(
    gatewayUrl: string,
    private readonly token: string,
    private readonly fetch: FetchLike,
    private readonly timeoutMs: number,
    clientVersion?: string,
  ) {
    const normalized = normalizeGatewayUrl(gatewayUrl);
    if (normalized !== gatewayUrl) {
      throw new Error("Gateway URL must be its canonical HTTPS origin.");
    }
    this.base = normalized;
    this.query = clientVersion
      ? `?${new URLSearchParams({ [CLIENT_VERSION_PARAM]: clientVersion }).toString()}`
      : "";
  }

  /** The URL of a gateway route, carrying this build's version when known. */
  private url(path: string): string {
    return `${this.base}${path}${this.query}`;
  }

  probeEmptyDocuments(): Promise<FetchLikeResponse> {
    return this.request(this.url("/documents"), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({ documents: [] }),
      redirect: "error",
    });
  }

  /**
   * Whether the gateway takes reports of how current a source is. Null when it
   * could not say: unreachable, or answering with an error of its own.
   */
  async takesFrontiers(): Promise<boolean | null> {
    const response = await this.request(`${this.base}/health`, {
      method: "GET",
      headers: {},
      body: "",
      redirect: "error",
    });
    if (response.status === 429 || response.status >= 500) return null;
    if (response.status < 200 || response.status >= 300) return false;
    const health = JSON.parse(await response.text()) as {
      capabilities?: { sourceFrontiers?: { min?: unknown; max?: unknown } };
    } | null;
    const range = health?.capabilities?.sourceFrontiers;
    return (
      typeof range?.min === "number" &&
      typeof range.max === "number" &&
      range.min <= FRONTIER_PROTOCOL &&
      range.max >= FRONTIER_PROTOCOL
    );
  }

  /** Send one report. False when the gateway has no use for reports like it. */
  async reportFrontier(report: SourceFrontierReport): Promise<boolean> {
    const response = await this.request(this.url(`/sync-state/${WEB_SOURCE_ID}/frontier`), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(report),
      redirect: "error",
    });
    return ![400, 404, 405].includes(response.status);
  }

  /** Deliver one queue item and classify every transport/gateway outcome. */
  async deliver(item: QueueItem): Promise<DeliveryOutcome> {
    if (item.kind === "preview") return this.deliverPreview(item);
    const { path, body } =
      item.kind === "document"
        ? { path: "/documents", body: { documents: [item.doc] } }
        : {
            path: "/analytics/ingest",
            body: {
              tableName: "page_visits",
              sourceId: WEB_SOURCE_ID,
              records: [item.visit],
              // Re-sending the schema is idempotent and creates the DuckDB
              // table on the first visit ingest.
              schema: PAGE_VISITS_SCHEMA,
            },
          };

    let response: FetchLikeResponse;
    try {
      response = await this.request(this.url(path), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(body),
        redirect: "error",
      });
    } catch (error) {
      return { kind: "retry", network: true, reason: networkReason(error) };
    }

    if (response.status >= 200 && response.status < 300) {
      return parseSuccessfulDelivery(
        response,
        item.kind,
        item.kind === "document" ? item.doc.externalId : undefined,
      );
    }
    if ([404, 405, 408, 409, 425, 429, 503].includes(response.status)) {
      return {
        kind: "retry",
        status: response.status,
        reason: await responseReason(response),
        retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
      };
    }
    if (response.status >= 500) {
      return {
        kind: "retry",
        status: response.status,
        reason: await responseReason(response),
      };
    }

    let reason = `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(await response.text()) as { error?: string };
      if (parsed?.error) reason = boundedGatewayReason(parsed.error);
    } catch {
      // Keep the status-line fallback for an empty or non-JSON error body.
    }
    return { kind: "drop", reason, status: response.status };
  }

  /**
   * Upload one page screenshot. A refusal is final for this shot — screenshots
   * switched off, the page excluded, paused or deleted since, the page not
   * stored, an image the gateway does not take — and the shot leaves the
   * queue silently as `suppressed`. A missing or revoked credential is kept
   * for re-pair like any upload, and congestion holds the queue back like any
   * upload; a server error retries this shot alone, a few times, so a gateway
   * that cannot store previews never stops pages syncing.
   */
  private async deliverPreview(
    item: Extract<QueueItem, { kind: "preview" }>,
  ): Promise<DeliveryOutcome> {
    const { contentHash: _contentHash, ...body } = item.preview;
    let response: FetchLikeResponse;
    try {
      response = await this.request(this.url("/documents/preview"), {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(body),
        redirect: "error",
      });
    } catch (error) {
      return { kind: "retry", network: true, reason: networkReason(error) };
    }
    if (response.status >= 200 && response.status < 300) {
      try {
        const parsed = JSON.parse(await response.text()) as { stored?: unknown };
        if (parsed?.stored === true) return { kind: "ok" };
      } catch {
        // Fall through to the invalid-success retry.
      }
      return {
        kind: "retry",
        status: response.status,
        reason: "Invalid gateway success response",
        itemOnly: true,
      };
    }
    if (response.status === 401 || response.status === 403) {
      return { kind: "drop", reason: await responseReason(response), status: response.status };
    }
    // Congestion is the gateway's, and holds every upload back alike.
    if ([408, 425, 429].includes(response.status)) {
      return {
        kind: "retry",
        status: response.status,
        reason: await responseReason(response),
        retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
      };
    }
    // A server error on a screenshot may be the preview store's alone; pages
    // must keep flowing past it.
    if (response.status >= 500) {
      return {
        kind: "retry",
        status: response.status,
        reason: await responseReason(response),
        retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
        itemOnly: true,
      };
    }
    return { kind: "suppressed" };
  }

  private request(input: string, init: Parameters<FetchLike>[1]): Promise<FetchLikeResponse> {
    return boundedRequest(this.fetch, input, init, this.timeoutMs);
  }
}

/** Parse either Retry-After delta-seconds or an HTTP date into milliseconds. */
export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}
