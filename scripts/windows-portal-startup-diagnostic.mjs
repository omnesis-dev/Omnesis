// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Temporary diagnostic preload for the isolated Playwright gateway only.
import { get } from "node:https";
import { isMainThread } from "node:worker_threads";

if (isMainThread) {
  const port = Number(process.env.OMNESIS_GATEWAY_PORT);
  if (port !== 17800) throw new Error("Expected the isolated Playwright gateway port");
  const started = Date.now();
  function probe(hostname, path) {
    return new Promise((resolve) => {
      const request = get(
        { hostname, port, path, rejectUnauthorized: false, signal: AbortSignal.timeout(1000) },
        (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            if (body.length < 8192) body += chunk;
          });
          response.on("end", () => resolve({ hostname, path, status: response.statusCode, body }));
          response.on("error", (error) =>
            resolve({ hostname, path, error: error.code ?? error.message }),
          );
        },
      );
      request.setTimeout(1000, () => request.destroy(new Error("probe timeout")));
      request.on("error", (error) =>
        resolve({ hostname, path, error: error.code ?? error.message }),
      );
    });
  }
  async function sample() {
    const results = await Promise.all(
      ["127.0.0.1", "localhost"].flatMap((host) =>
        ["/health", "/.well-known/omnesis-startup"].map((path) => probe(host, path)),
      ),
    );
    console.log(
      `[portal-startup-diagnostic] ${JSON.stringify({ elapsedMs: Date.now() - started, results })}`,
    );
  }
  void sample();
  const interval = setInterval(() => {
    void sample();
  }, 10_000);
  interval.unref();
  const stop = setTimeout(() => clearInterval(interval), 90_000);
  stop.unref();
}
