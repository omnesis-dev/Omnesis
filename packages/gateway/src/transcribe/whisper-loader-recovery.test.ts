// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);

test("the default Whisper loader recovers a failed CommonJS initialization in the same process", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-whisper-loader-recovery-"));
  const entry = join(dir, "runtime.cjs");
  const binding = join(dir, "native-binding.cjs");
  const probe = join(dir, "probe.mjs");
  // Replace only the optional package's resolution. Its missing native binding
  // reproduces a repairable top-level failure without a model or inference.
  writeFileSync(entry, 'module.exports = { Whisper: require("./native-binding.cjs").Whisper };\n');
  writeFileSync(
    probe,
    `import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";
registerHooks({ resolve(specifier, context, nextResolve) {
  return specifier === "smart-whisper"
    ? { url: ${JSON.stringify(pathToFileURL(entry).href)}, shortCircuit: true }
    : nextResolve(specifier, context);
} });
const { defaultWhisperLoader } = await import(${JSON.stringify(new URL("./whisper-transcriber.ts", import.meta.url).href)});
await assert.rejects(defaultWhisperLoader(), { code: "MODULE_NOT_FOUND" });
writeFileSync(${JSON.stringify(binding)}, ${JSON.stringify("module.exports = { Whisper: class FixtureWhisper {} };\n")});
const recovered = await defaultWhisperLoader();
assert.equal(typeof recovered.Whisper, "function");
assert.equal((await defaultWhisperLoader()).Whisper, recovered.Whisper);
process.stdout.write("recovered same-process runtime");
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
    expect(result.stdout).toBe("recovered same-process runtime");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
