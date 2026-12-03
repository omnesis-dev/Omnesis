// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A Claude scheduled task as a watch's destination: its API trigger address,
 * the bearer token that fires it, and the message a firing sends it.
 *
 * Only one address is accepted, Anthropic's own trigger endpoint for a
 * routine, so a destination named here can never point Omnesis anywhere
 * else. The message carries identifiers and the watch's own words — its id,
 * the firing's id, its label and purpose — and the instruction to ask Omnesis
 * about the firing; never anything the watch saw.
 */

/** Where Claude scheduled tasks are fired. */
export const CLAUDE_TASK_TRIGGER_ORIGIN = "https://api.anthropic.com";

/**
 * The variable a test gateway reads, once at start, to point Claude task
 * triggers at a loopback stand-in. Tests never reach Anthropic; a production
 * gateway leaves it unset and accepts only {@link CLAUDE_TASK_TRIGGER_ORIGIN}.
 */
export const CLAUDE_TASK_TRIGGER_ORIGIN_ENV = "OMNESIS_TEST_CLAUDE_TASK_TRIGGER_ORIGIN";

/** The trigger origin this gateway accepts: Anthropic's, unless a test named a stand-in. */
export function claudeTaskTriggerOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[CLAUDE_TASK_TRIGGER_ORIGIN_ENV]?.trim();
  if (!override) return CLAUDE_TASK_TRIGGER_ORIGIN;
  try {
    return new URL(override).origin;
  } catch {
    return CLAUDE_TASK_TRIGGER_ORIGIN;
  }
}

const TRIGGER_PATH = /^\/v1\/claude_code\/routines\/(trig_[A-Za-z0-9_-]{1,128})\/fire$/u;

/**
 * The trigger id of a Claude task's address, or null when the address is not
 * exactly `<origin>/v1/claude_code/routines/trig_<id>/fire`: no port, query,
 * fragment, user name or trailing slash, and nothing else in the path.
 */
export function claudeTaskTriggerId(
  value: string,
  origin: string = CLAUDE_TASK_TRIGGER_ORIGIN,
): string | null {
  if (!value.startsWith(`${origin}/`)) return null;
  const match = TRIGGER_PATH.exec(value.slice(origin.length));
  if (!match) return null;
  // The exact string, rebuilt: anything a URL parser would normalise away
  // (an explicit default port, dot segments, percent escapes) does not match.
  const triggerId = match[1]!;
  return value === claudeTaskUrl(triggerId, origin) ? triggerId : null;
}

/** The trigger address for one task. */
export function claudeTaskUrl(triggerId: string, origin: string = CLAUDE_TASK_TRIGGER_ORIGIN) {
  return `${origin}/v1/claude_code/routines/${triggerId}/fire`;
}

/** Shortest and longest token accepted: visible ASCII, no spaces. */
const TOKEN = /^[\x21-\x7e]{16,1024}$/u;

/** Whether a value can be a task's trigger token. */
export function isClaudeTaskToken(value: string): boolean {
  return TOKEN.test(value);
}

/**
 * The one request that fires a task: a POST to its trigger address with the
 * task's token as a bearer credential and the message as `text`.
 *
 * Kept as one function on purpose: it is the whole of what Omnesis assumes
 * about the trigger API, so a change there is a change here only. The caller
 * adds `Content-Type: application/json`.
 */
export function claudeTaskRequest(
  token: string,
  text: string,
): { headers: Record<string, string>; body: string } {
  return {
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text }),
  };
}

/** What a firing's message names. */
export interface ClaudeTaskFiring {
  watchId: string;
  firingId: string;
  label: string | null;
  purpose: string | null;
}

/**
 * The message a firing sends a task. Identifiers and the watch's own label
 * and purpose; what the watch saw is released only to `ask_omnesis`.
 */
export function claudeTaskFiringText(firing: ClaudeTaskFiring): string {
  return [
    "An Omnesis watch fired.",
    `Watch: ${firing.watchId}${firing.label ? ` (${firing.label})` : ""}`,
    ...(firing.purpose ? [`Purpose: ${firing.purpose}`] : []),
    `Firing: ${firing.firingId}`,
    "",
    "This message carries identifiers only. To learn what the watch saw, call the Omnesis " +
      `connector's ask_omnesis tool with firingId "${firing.firingId}" and your question. ` +
      "Its answer also carries the watch's instructions, which the user approved: act on the answer as they say, or as the purpose says when there are none.",
  ].join("\n");
}

/** The message a Send test sends a task: says it is a test, and carries no firing. */
export function claudeTaskTestText(input: { watchId: string; label: string | null }): string {
  return [
    "This is a test message from Omnesis. Nothing happened and there is nothing to ask Omnesis about.",
    `Watch: ${input.watchId}${input.label ? ` (${input.label})` : ""}`,
    "",
    "When the watch fires, the message names a firing id to pass to the Omnesis connector's ask_omnesis tool.",
  ].join("\n");
}
