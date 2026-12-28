// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managedCodexProcessArgs } from "@omnesis/agent/src/codex-managed-process.js";
import { parseTurn, prepareCodex } from "../watch/codex.js";

export const model = "gpt-6-luna";
type Invoke = (
  dir: string,
  input: string,
  failed?: (run: SpawnSyncReturns<string>) => void,
) => void;

/** Keep the synchronous replay adapters free of inference. Only a manual
 * live invocation can prepare the pinned runtime and a tool-free catalog.
 * The work directory is empty except for that catalog, separate from
 * any reports, references or earlier turns. */
export async function withInference(mode: string | undefined, work: (invoke: Invoke) => void) {
  if (mode !== "live") {
    work(() => {
      throw Error("Model access requires a live run");
    });
    return;
  }
  if (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test")
    throw Error("Live evaluation requires a manual run");
  const temp = mkdtempDisposableSync(join(tmpdir(), "life-cli-"));
  try {
    const { command, path, cwd } = await prepareCodex(temp.path, [model]);
    work((dir, input, failed) => {
      const answerPath = join(dir, "answer.json");
      const run = spawnSync(
        command,
        [
          ...managedCodexProcessArgs([
            "exec",
            "--ignore-user-config",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "-c",
            'approval_policy="never"',
            "-c",
            "suppress_unstable_features_warning=true",
            "-c",
            'model_reasoning_effort="medium"',
            "-c",
            "model_catalog_json=" + JSON.stringify(path),
          ]),
          "-m",
          model,
          "--json",
          "--output-schema",
          join(dir, "response-schema.json"),
          "-o",
          answerPath,
          "-",
        ],
        {
          cwd,
          input,
          encoding: "utf8",
          timeout: 3600000,
          maxBuffer: 32 * 1024 * 1024,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            CODEX_HOME: process.env.CODEX_HOME,
            LANG: process.env.LANG,
          },
        },
      );
      writeFileSync(join(dir, "events.jsonl"), run.stdout ?? "", { flag: "wx", mode: 0o600 });
      writeFileSync(join(dir, "stderr.log"), run.stderr ?? "", { flag: "wx", mode: 0o600 });
      if (run.status !== 0 || run.error || run.signal !== null || !(run.pid > 0)) {
        failed?.(run);
        throw Error("Model attempt failed. Inspect private log. Automatic retries disabled.");
      }
      const turn = parseTurn(run.stdout);
      if (
        JSON.stringify(JSON.parse(turn.text)) !==
        JSON.stringify(JSON.parse(readFileSync(answerPath, "utf8")))
      )
        throw Error("Unmatched inference output");
    });
  } finally {
    temp.remove();
  }
}
