// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { z } from "zod";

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

// Only synthetic prompts cross this boundary. Keep model input off argv and
// keep CLI diagnostics and the user's CLI configuration out of recordings.
export async function codexTurn(
  cwd: string,
  model: string,
  system: string,
  prompt: string,
  signal: AbortSignal,
) {
  const args = [
    "exec",
    "--ignore-user-config",
    "--ephemeral",
    "--skip-git-repo-check",
    "-s",
    "read-only",
    ...[
      "shell_tool",
      "unified_exec",
      "apps",
      "plugins",
      "multi_agent",
      "memories",
      "shell_snapshot",
      "hooks",
      "view_image",
      "image_generation",
      "code_mode",
    ].flatMap((f) => ["--disable", f]),
    "-c",
    'approval_policy="never"',
    "-c",
    "features.skip_host_skill_discovery=true",
    "-c",
    "suppress_unstable_features_warning=true",
    "-c",
    "allow_login_shell=false",
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    "notify=[]",
    "-c",
    "mcp_servers={}",
    "-c",
    'web_search="disabled"',
    "-c",
    'model_reasoning_effort="low"',
    "--json",
    "-m",
    model,
    "-",
  ];
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      "codex",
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
      (err, out) => (err ? reject(new Error("Codex turn failed")) : resolve(out)),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(JSON.stringify({ system, input: prompt }));
  });
  return parseTurn(stdout);
}
