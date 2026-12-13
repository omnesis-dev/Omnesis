// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Publish through the gateway's own transcript store while legacy conversion is staged. */
import { existsSync, promises as fs } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { FsCognitionTranscriptStore } from "@omnesis/gateway/src/brain/transcripts.js";

const configDir = process.env.OMNESIS_CONFIG_DIR!;
const directory = join(configDir, "briefs", "transcripts");
const staging = join(directory, "2-fixture-run-a1.json.protecting");
const resultPath = join(configDir, "content-protection-publication-result.json");
const originalOpen = fs.open;
const restore = () => {
  fs.open = originalOpen;
  syncBuiltinESMExports();
};
const reportFailure = async (error: unknown) => {
  restore();
  await fs.writeFile(
    resultPath,
    JSON.stringify({
      wrote: false,
      stagedDuringPublication: false,
      writeError: String(error).slice(0, 1024),
    }),
    { mode: 0o600 },
  );
};

fs.open = async (...args: Parameters<typeof originalOpen>) => {
  if (args[0] !== staging) return originalOpen(...args);
  const handle = await originalOpen(...args).catch(async (error: unknown) => {
    await reportFailure(error);
    throw error;
  });
  const originalWrite = handle.writeFile.bind(handle);
  handle.writeFile = async (...writeArgs: Parameters<typeof originalWrite>) => {
    try {
      await originalWrite(...writeArgs);
    } catch (error) {
      await reportFailure(error);
      throw error;
    } finally {
      restore();
    }
    const result: { wrote: boolean; stagedDuringPublication: boolean; writeError?: string } = {
      wrote: false,
      stagedDuringPublication: existsSync(staging),
    };
    let store: FsCognitionTranscriptStore | undefined;
    try {
      store = new FsCognitionTranscriptStore(directory, { configDir, backend: "file" });
      // The converter cannot inspect or replace its original until this real
      // publication finishes and its staging write's promise is released.
      await store.saveAsync({
        runId: "fixture-run",
        attempt: 1,
        kind: "data",
        startedAt: 1,
        finishedAt: 2,
        prompt: "Invented observatory context",
        events: [],
        finalText: "New completed Brain result",
        outcome: "completed",
        usage: null,
      });
      result.wrote = true;
    } catch (error) {
      result.writeError = String(error).slice(0, 1024);
    } finally {
      try {
        await store?.close();
      } catch (error) {
        result.writeError = String(error).slice(0, 1024);
      }
      await fs.writeFile(resultPath, JSON.stringify(result), { mode: 0o600 });
    }
  };
  return handle;
};
syncBuiltinESMExports();

try {
  await import("@omnesis/gateway");
} catch (error) {
  restore();
  throw error;
}
