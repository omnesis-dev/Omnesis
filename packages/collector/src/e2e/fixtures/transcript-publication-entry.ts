// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A loopback driver for production transcript publication in the real gateway process. */
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FsCognitionTranscriptStore } from "@omnesis/gateway/src/brain/transcripts.js";

const configDir = process.env.OMNESIS_CONFIG_DIR!;
let inFlight = false;
let finished = false;
let error: string | undefined;
const control = createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.url === "/state") {
    response.end(JSON.stringify({ inFlight, finished, error }));
    return;
  }
  if (request.url !== "/publish" || request.method !== "POST" || inFlight || finished) {
    response.statusCode = 409;
    response.end("{}");
    return;
  }
  inFlight = true;
  response.statusCode = 202;
  response.end("{}");
  const store = new FsCognitionTranscriptStore(join(configDir, "briefs", "transcripts"));
  void (async () => {
    try {
      const transcript = {
        runId: "large-publication",
        attempt: 1,
        kind: "data" as const,
        startedAt: 1,
        finishedAt: 2,
        prompt: "Invented observatory analysis",
        events: [],
        finalText: "x".repeat(32 * 1024 * 1024),
        outcome: "completed" as const,
        usage: null,
      };
      // Retain the same driver when proving the regression against a build
      // whose production transcript API was synchronous.
      if ("saveAsync" in store) await store.saveAsync(transcript);
      else (store as FsCognitionTranscriptStore).save(transcript);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      inFlight = false;
      await store.close();
      finished = true;
    }
  })();
});
control.listen(0, "127.0.0.1", () => {
  const address = control.address();
  if (!address || typeof address === "string") throw new Error("No control listener");
  void writeFile(join(configDir, "transcript-publication-control"), String(address.port), {
    mode: 0o600,
  });
});
control.unref();
await import("@omnesis/gateway");
