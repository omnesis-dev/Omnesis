// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { connect } from "node:net";
import { createServer, type Server } from "node:http";
import { afterEach, expect, test } from "vitest";
import { attachClientErrorResponses } from "./client-error.js";
import { attachUploadTimeout } from "./upload-timeout.js";

let server: Server;
afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});
async function listen(responseDelayMs = 0) {
  server = createServer((request, response) => {
    request.resume();
    request.on("end", () => setTimeout(() => response.end("done"), responseDelayMs));
    request.on("error", () => {});
  });
  attachClientErrorResponses(server);
  attachUploadTimeout(server, () => 120);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}
function exchange(port: number, progress: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(
        "POST / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: 8\r\n\r\nx",
      );
      if (progress) {
        let remaining = 7;
        const timer = setInterval(() => {
          socket.write("x");
          if (--remaining === 0) clearInterval(timer);
        }, 25);
        socket.once("close", () => clearInterval(timer));
      }
    });
    let body = "";
    socket.on("data", (chunk) => {
      body += chunk.toString();
    });
    socket.on("close", () => resolve(body));
    socket.on("error", reject);
  });
}

test("a progressing upload can take longer than the inactivity limit", async () => {
  expect(await exchange(await listen(), true)).toContain("HTTP/1.1 200");
});
test("a body that stops arriving gets a useful retryable timeout", async () => {
  const reply = await exchange(await listen(), false);
  expect(reply).toContain("HTTP/1.1 408");
  expect(reply).toContain('"code":"UPLOAD_TIMEOUT"');
});

test("the upload deadline stops once the body arrived, even when processing takes longer", async () => {
  expect(await exchange(await listen(200), true)).toContain("HTTP/1.1 200");
});
