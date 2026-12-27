// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
export const model = "gpt-6-luna";
export function infer(dir: string, input: string) {
  const answerPath = join(dir, "answer.json");
  const schemaPath = join(dir, "response-schema.json");
  const run = spawnSync(
    "codex",
    [
      "exec",
      "--ignore-user-config",
      "--disable",
      "shell_tool",
      "--disable",
      "unified_exec",
      "--disable",
      "plugins",
      "--disable",
      "hooks",
      "--disable",
      "apps",
      "--ephemeral",
      "--skip-git-repo-check",
      "--sandbox",
      "read-only",
      "-c",
      'web_search="disabled"',
      "-c",
      'model_reasoning_effort="medium"',
      "-m",
      model,
      "--json",
      "--output-schema",
      schemaPath,
      "-o",
      answerPath,
      "-",
    ],
    { cwd: dir, input, encoding: "utf8", timeout: 3600000, maxBuffer: 32 * 1024 * 1024 },
  );
  writeFileSync(join(dir, "events.jsonl"), run.stdout ?? "", { mode: 0o600 });
  writeFileSync(join(dir, "stderr.log"), run.stderr ?? "", { mode: 0o600 });
  if (run.status !== 0)
    throw Error("Model attempt failed. Inspect private log. Automatic retries disabled.");
}
