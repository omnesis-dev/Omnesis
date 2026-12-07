// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Following a `create_watch` answer to the end of its compile, as the tools
 * tell an agent to: an answer that the watch is still compiling is followed
 * with `get_watch` until its status is something else.
 */

/** A watch tool's answer, as an MCP client receives it. */
export interface WatchToolAnswer {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown;
}

function statusOf(answer: WatchToolAnswer): { status?: string; watchId?: string } {
  const content = answer.structuredContent;
  return content && typeof content === "object"
    ? (content as { status?: string; watchId?: string })
    : {};
}

/**
 * The answer for a created watch once its compile has finished: `created`
 * itself when it was not compiling, or else the first `get_watch` answer whose
 * status is no longer `compiling` (a watch, or `refused` with its reason).
 */
export async function untilCompiled(
  created: WatchToolAnswer,
  getWatch: (watchId: string) => Promise<WatchToolAnswer>,
  timeoutMs = 120_000,
): Promise<WatchToolAnswer> {
  const { status, watchId } = statusOf(created);
  if (created.isError || status !== "compiling" || !watchId) return created;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const read = await getWatch(watchId);
    if (read.isError) {
      throw new Error(`get_watch failed for compiling watch ${watchId}: ${JSON.stringify(read)}`);
    }
    if (statusOf(read).status !== "compiling") return read;
    if (Date.now() > deadline) {
      throw new Error(`watch ${watchId} was still compiling after ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
