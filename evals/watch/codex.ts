// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { resolveManagedCodexNativeCommand, resolveCodexRuntimeCommand } from "@omnesis/agent";
import { sanitizeManagedCodexModelCatalog } from "@omnesis/agent/src/codex-managed-model-catalog.js";
import { managedCodexProcessArgs } from "@omnesis/agent/src/codex-managed-process.js";

const count = z.number().int().nonnegative();
const usage = z.object({ input_tokens: count, cached_input_tokens: count, output_tokens: count });
const item = z.object({
  type: z.string(),
  text: z.string().optional(),
  phase: z.string().nullish(),
});

export function parseTurn(stdout: string) {
  let text: string | undefined;
  let tokens: z.infer<typeof usage> | undefined;
  for (const line of stdout.split("\n").filter(Boolean)) {
    const event = z
      .object({ type: z.string(), item: z.unknown().optional(), usage: z.unknown().optional() })
      .parse(JSON.parse(line));
    if (tokens || event.type === "error" || event.type === "turn.failed")
      throw new Error("Invalid Codex turn");
    if (event.type === "item.started" || event.type === "item.completed") {
      const result = item.parse(event.item);
      if (result.type === "reasoning") continue;
      if (result.type !== "agent_message") throw new Error("Unexpected Codex item");
      if (event.type === "item.started" || result.phase === "commentary") continue;
      if (text !== undefined) throw new Error("Unexpected Codex item");
      text = result.text;
    }
    if (event.type === "turn.completed") tokens = usage.parse(event.usage);
  }
  if (!text || !tokens || tokens.cached_input_tokens > tokens.input_tokens)
    throw new Error("Incomplete Codex result");
  return {
    text,
    inputTokens: tokens.input_tokens - tokens.cached_input_tokens,
    cachedTokens: tokens.cached_input_tokens,
    outputTokens: tokens.output_tokens,
  };
}

// The model catalog can opt back into native tools independently of the
// process flags. Use the same pinned binary and tool policy as the agent.
async function resolveCatalog(models: string[]) {
  const { command, packageVersion } = await resolveManagedCodexNativeCommand(
    await resolveCodexRuntimeCommand(),
  );
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const cache = z
    .object({ models: z.array(z.object({ slug: z.string() }).passthrough()) })
    .parse(JSON.parse(await readFile(join(home, "models_cache.json"), "utf8")));
  const catalog = sanitizeManagedCodexModelCatalog(
    { models: cache.models.filter((m) => models.includes(m.slug)) },
    models,
    packageVersion ?? "",
  );
  const stamp = createHash("sha256")
    .update(JSON.stringify([packageVersion, catalog]))
    .digest("hex");
  return { command, catalog, stamp };
}

// Record only a digest of the managed version and the exact sanitized
// entries. The full cache and machine paths never enter the experiment.
export async function codexCatalogStamp(models: string[]) {
  return (await resolveCatalog(models)).stamp;
}

// The external guard and CLI share a working directory. Keep the exact
// prepared bytes in memory so even an in-place change is detectable.
export async function writeCodexCatalog(
  cwd: string,
  catalog: ReturnType<typeof sanitizeManagedCodexModelCatalog>,
) {
  const path = join(cwd, "catalog.json");
  const bytes = Buffer.from(JSON.stringify(catalog));
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  return {
    path,
    async verifyCatalog() {
      const stat = await lstat(path);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size !== bytes.length ||
        !(await readFile(path)).equals(bytes)
      )
        throw Error("The prepared model catalog changed");
    },
  };
}

export async function prepareCodex(cwd: string, models: string[]) {
  const { command, catalog, stamp } = await resolveCatalog(models);
  return { command, cwd, stamp, ...(await writeCodexCatalog(cwd, catalog)) };
}

// Only synthetic prompts cross this boundary. Keep model input off argv and
// keep CLI diagnostics and the user's CLI configuration out of recordings.
// Keep the exit boundary distinct from a malformed completed stream.
// A process error or parser exception may contain an entire private turn.
function turnFailure(category: "exit" | "protocol") {
  return Object.assign(new Error("Codex turn failed"), { category });
}

export async function codexTurn(
  { command, cwd, path }: Awaited<ReturnType<typeof prepareCodex>>,
  model: string,
  system: string,
  prompt: string,
  signal: AbortSignal,
  outputSchemaPath?: string,
  parse: typeof parseTurn = parseTurn,
) {
  const args = [
    ...managedCodexProcessArgs([
      "exec",
      "--ignore-user-config",
      "--ephemeral",
      "--skip-git-repo-check",
      "-s",
      "read-only",
      "-c",
      'approval_policy="never"',
      "-c",
      "suppress_unstable_features_warning=true",
      "-c",
      'model_reasoning_effort="low"',
      "-c",
      "model_catalog_json=" + JSON.stringify(path),
    ]),
    "--json",
    ...(outputSchemaPath ? ["--output-schema", outputSchemaPath] : []),
    "-m",
    model,
    "-",
  ];
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        signal,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          CODEX_HOME: process.env.CODEX_HOME,
          LANG: process.env.LANG,
        },
      },
      (err, out) => (err ? reject(turnFailure("exit")) : resolve(out)),
    );
    child.stdin?.on("error", () => reject(turnFailure("exit")));
    child.stdin?.end(JSON.stringify({ system, input: prompt }));
  });
  try {
    return parse(stdout);
  } catch {
    throw turnFailure("protocol");
  }
}
