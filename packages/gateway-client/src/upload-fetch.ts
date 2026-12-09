// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, fetchAllowingSlowResponse } from "@omnesis/core";
import { SyncError } from "@omnesis/types";

const log = createLogger("collector:http:upload");
const CHUNK_BYTES = 64 * 1024;

/** Prebuffered uploads honor transport backpressure before starting the response deadline. */
export async function fetchUpload(
  url: string,
  init: RequestInit,
  options: {
    bytes: Uint8Array;
    deviceName: string;
    idleTimeoutMs: number;
    responseTimeoutMs?: number;
    onUploaded?: () => void;
  },
): Promise<Response> {
  const { bytes, deviceName, idleTimeoutMs, responseTimeoutMs, onUploaded } = options;
  const controller = new AbortController();
  const signal = init.signal
    ? AbortSignal.any([init.signal, controller.signal])
    : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = (): void => {
    if (timer !== undefined) clearTimeout(timer);
  };
  const armUpload = (): void => {
    clear();
    timer = setTimeout(
      () =>
        controller.abort(
          new SyncError(
            "transient",
            `Uploads from ${deviceName} to the gateway stopped making progress; timed out after ${Math.round(idleTimeoutMs / 1000)} s. Check the connection; committed pages will resume on retry.`,
          ),
        ),
      idleTimeoutMs,
    );
    timer.unref();
  };
  const startedAt = Date.now();
  let queued = 0;
  let settled = false;
  async function* body(): AsyncGenerator<Uint8Array> {
    for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES) {
      signal.throwIfAborted();
      const chunk = bytes.subarray(offset, offset + CHUNK_BYTES);
      yield chunk;
      // The consumer requests another chunk only after its transport write
      // has drained. A model deadline must not include this upload wait.
      queued += chunk.byteLength;
      if (settled) return;
      armUpload();
    }
    if (settled) return;
    clear();
    log.debug(`Upload transport drained ${queued} bytes in ${Date.now() - startedAt}ms`);
    onUploaded?.();
    if (responseTimeoutMs !== undefined) {
      timer = setTimeout(
        () =>
          controller.abort(
            new SyncError(
              "transient",
              `The gateway did not finish responding within ${Math.round(responseTimeoutMs / 1000)} s after the upload completed`,
            ),
          ),
        responseTimeoutMs,
      );
      timer.unref();
    }
  }
  const headers = new Headers(init.headers);
  headers.set("Content-Length", String(bytes.byteLength));
  armUpload();
  try {
    const response = await fetchAllowingSlowResponse(url, {
      ...init,
      headers,
      body: body() as unknown as BodyInit,
      signal,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    // These endpoints return bounded JSON, not event streams. Finish the
    // response under the same deadline, then let callers parse it normally.
    const data = await response.arrayBuffer();
    return new Response([204, 205, 304].includes(response.status) ? null : data, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    settled = true;
    clear();
    log.debug(
      `Upload finished after ${Date.now() - startedAt}ms; ${queued}/${bytes.byteLength} bytes queued to transport`,
    );
  }
}
