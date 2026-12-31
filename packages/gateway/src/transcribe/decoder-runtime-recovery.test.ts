// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { resolveFfmpegPath } from "@omnesis/attachments";

const execFileAsync = promisify(execFile);

test("a cached transcriber detects decoder loss and recovers the same assignment after repair", async (context) => {
  const nativeBinary = await resolveFfmpegPath();
  if (!nativeBinary) return context.skip();
  const dir = mkdtempSync(join(tmpdir(), "omnesis-decoder-runtime-recovery-"));
  const executable = join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
  const entry = join(dir, "decoder-package.cjs");
  const probe = join(dir, "probe.mjs");
  writeFileSync(entry, `module.exports = ${JSON.stringify(executable)};\n`);
  writeFileSync(
    probe,
    `import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { copyFileSync, unlinkSync } from "node:fs";
registerHooks({ resolve(specifier, context, nextResolve) {
  return specifier === "ffmpeg-static"
    ? { url: ${JSON.stringify(pathToFileURL(entry).href)}, shortCircuit: true }
    : nextResolve(specifier, context);
} });
const { TranscribeService, LOCAL_RUNTIME_RETRY_MS } = await import(${JSON.stringify(new URL("./transcribe-service.ts", import.meta.url).href)});
const assignment = { role: "transcriber", kind: "http", backendKey: "fixture", model: "fixture-speech", url: "http://127.0.0.1:19876", allowRemoteInference: false, available: true };
let backendCalls = 0;
const service = new TranscribeService({
  resolveAssignment: () => assignment,
  deps: { fetchFn: async () => { backendCalls++; return Response.json({ text: "invented speech" }); } },
});
let now = Date.now();
Date.now = () => now;
const restoreDecoder = () => copyFileSync(${JSON.stringify(nativeBinary)}, ${JSON.stringify(executable)});
// A tenth of a second of invented PCM silence; no model inference is performed.
const wav = Buffer.alloc(44 + 3200);
for (const [text, offset] of [["RIFF", 0], ["WAVE", 8], ["fmt ", 12], ["data", 36]]) wav.write(text, offset);
wav.writeUInt32LE(wav.length - 8, 4);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.writeUInt32LE(3200, 40);
try {
  restoreDecoder();
  assert.equal((await service.settledReadiness()).runnable, true);
  assert.equal((await service.transcribeOutcome(wav, "audio/wav")).kind, "transcribed");
  assert.equal(backendCalls, 1);
  assert.equal((await service.transcribeOutcome(new TextEncoder().encode("invented invalid audio"), "audio/ogg")).kind, "unreadable");
  assert.equal((await service.settledReadiness()).runnable, true);
  const stopped = new AbortController(); stopped.abort();
  assert.equal((await service.transcribeOutcome(wav, "audio/wav", { signal: stopped.signal })).kind, "cancelled");
  assert.equal((await service.settledReadiness()).runnable, true);
  unlinkSync(${JSON.stringify(executable)});
  assert.equal((await service.transcribeOutcome(wav, "audio/wav")).kind, "failed");
  assert.equal((await service.settledReadiness()).runnable, false);
  assert.equal(backendCalls, 1);
  restoreDecoder(); now += LOCAL_RUNTIME_RETRY_MS + 1;
  assert.equal((await service.transcribeOutcome(wav, "audio/wav")).kind, "transcribed");
  assert.equal((await service.settledReadiness()).runnable, true);
  assert.equal(backendCalls, 2);
  process.stdout.write("recovered same-assignment decoder");
} finally { await service.dispose(); }
`,
  );
  try {
    const result = await execFileAsync(process.execPath, ["--import", "tsx", probe], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        HOME: dir,
        USERPROFILE: dir,
        OMNESIS_CONFIG_DIR: join(dir, "state"),
      },
      timeout: 15_000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    });
    expect(result.stdout).toBe("recovered same-assignment decoder");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
