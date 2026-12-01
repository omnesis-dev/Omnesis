// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How long one tool call may run on a Codex or Claude Code turn, by lane.
 *
 * Both backends default to a minute, which suits a person waiting on a reply.
 * A background turn's tools do work nobody is waiting on: a knowledge save runs
 * its retrieval checks before it writes, and on a large corpus those take
 * minutes. The HTTP and Anthropic backends, which serve the same role, give a
 * tool the turn's own signal and no deadline. Cutting a background tool at a
 * minute fails a save that would have finished, and the run then starts the
 * same work again.
 */
export const BACKGROUND_TOOL_TIMEOUT_MS = 30 * 60_000;

/** The tool deadline for a lane, or `undefined` for the backend's default. */
export function laneToolTimeoutMs(
  lane: "interactive" | "background" | "inference" | undefined,
): number | undefined {
  return lane === "background" ? BACKGROUND_TOOL_TIMEOUT_MS : undefined;
}
