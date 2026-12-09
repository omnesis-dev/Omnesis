// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import type { ServerType } from "@hono/node-server";

const log = createLogger("gateway:http:upload");

/** Body uploads have an inactivity deadline, never a fixed total transfer time. */
export function attachUploadTimeout(server: ServerType, timeoutMs: () => number): void {
  if ("requestTimeout" in server) server.requestTimeout = 0;
  server.on("request", (request) => {
    if (
      request.complete ||
      (!request.headers["content-length"] && !request.headers["transfer-encoding"])
    )
      return;
    const limit = timeoutMs();
    const startedAt = Date.now();
    const initialBytes = request.socket.bytesRead;
    const expectedBytes = request.headers["content-length"] ?? "chunked";
    const timedOut = (): void => {
      if (request.complete) return;
      log.warn(
        `Upload idle timeout: ${request.method} ${(request.url ?? "/").split("?")[0]}, ${Date.now() - startedAt}ms elapsed, ${request.socket.bytesRead - initialBytes} additional transport bytes after headers, expected body ${expectedBytes} bytes`,
      );
      const error = Object.assign(new Error("Upload stopped making progress"), {
        code: "ERR_HTTP_UPLOAD_IDLE_TIMEOUT",
        timeoutSeconds: Math.round(limit / 1000),
      });
      server.emit("clientError", error, request.socket);
    };
    // Node's socket timer resets on transport activity without consuming the
    // request stream before Hono's body parser can read it.
    request.setTimeout(limit, timedOut);
    const clear = (): void => {
      request.off("timeout", timedOut);
      request.setTimeout(0);
    };
    request.once("end", clear);
    request.once("close", clear);
  });
}
