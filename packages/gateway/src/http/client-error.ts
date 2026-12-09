// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { REQUEST_BODY_INCOMPLETE, REQUEST_BODY_INCOMPLETE_MESSAGE } from "./incomplete-body.js";
import type { ServerType } from "@hono/node-server";
import type { Duplex } from "node:stream";

/** Parser-error replies are small; a peer that cannot accept one must not retain its socket. */
const ERROR_FLUSH_TIMEOUT_MS = 1_000;

/**
 * Answer a request whose body was cut off by the client closing its side of
 * the connection with 408 instead of Node's default 400.
 *
 * Node's HTTP parser, not the app, sees that case first: the connection ends
 * before `Content-Length` bytes arrived (`HPE_INVALID_EOF_STATE`), and with
 * no `clientError` listener Node writes a bare `400 Bad Request`. A client
 * cannot tell that from a verdict on its payload, and the phone gives up on a
 * batch that keeps drawing one. The body was never wrong, only incomplete, so
 * the answer is the 408 the app gives a body that stopped arriving (see
 * `incomplete-body.ts`). Every other parser error keeps Node's own response.
 */
export function attachClientErrorResponses(server: ServerType): void {
  server.on("clientError", (err: NodeJS.ErrnoException, socket: Duplex) => {
    // As Node does: answer only while nothing of a response has gone out.
    const response = (socket as Duplex & { _httpMessage?: { headersSent?: boolean } })._httpMessage;
    if (socket.writable && !response?.headersSent) {
      // Ending flushes queued TLS/socket writes; destroying immediately after
      // write() can discard the response before the peer receives it.
      const deadline = setTimeout(() => socket.destroy(), ERROR_FLUSH_TIMEOUT_MS);
      deadline.unref();
      const clearDeadline = () => clearTimeout(deadline);
      socket.once("close", clearDeadline);
      socket.end(
        responseFor(
          err.code,
          (err as NodeJS.ErrnoException & { timeoutSeconds?: number }).timeoutSeconds,
        ),
        () => {
          socket.off("close", clearDeadline);
          clearDeadline();
          socket.destroy();
        },
      );
    } else {
      socket.destroy(err);
    }
  });
}

const INCOMPLETE_BODY = JSON.stringify({
  error: REQUEST_BODY_INCOMPLETE_MESSAGE,
  code: REQUEST_BODY_INCOMPLETE,
});

function responseFor(code: string | undefined, timeoutSeconds?: number): string {
  switch (code) {
    case "HPE_INVALID_EOF_STATE":
      return (
        "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Type: application/json\r\n" +
        `Content-Length: ${Buffer.byteLength(INCOMPLETE_BODY)}\r\n\r\n${INCOMPLETE_BODY}`
      );
    // Node's defaults (lib/_http_server.js), which a listener replaces.
    case "HPE_HEADER_OVERFLOW":
      return "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n";
    case "HPE_CHUNK_EXTENSIONS_OVERFLOW":
      return "HTTP/1.1 413 Payload Too Large\r\nConnection: close\r\n\r\n";
    case "ERR_HTTP_REQUEST_TIMEOUT":
    case "ERR_HTTP_UPLOAD_IDLE_TIMEOUT": {
      const body = JSON.stringify({
        code: "UPLOAD_TIMEOUT",
        error:
          timeoutSeconds === undefined
            ? "The upload to the gateway timed out before the request body arrived"
            : `The upload to the gateway stopped making progress for ${timeoutSeconds} s`,
        ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
      });
      return (
        "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Type: application/json\r\n" +
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
      );
    }
    default:
      return "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n";
  }
}
