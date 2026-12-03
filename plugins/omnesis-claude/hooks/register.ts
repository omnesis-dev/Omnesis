// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { EngineInterface, Register } from "claude-code";
import {
  applyHelperLine,
  helperConfig,
  isTicketTool,
  markAnnounced,
  mcpUrlFrom,
  parseHelperLine,
  parseSessionDelivery,
  promptFor,
  sessionKey,
  splitLines,
  staleSessionKeys,
  ticketFromMeta,
  ticketsFromToolUses,
  withTicket,
  type DeliveryTicket,
  type SessionDelivery,
} from "./watch-delivery";

/**
 * Wakes a Claude Code session when one of its Omnesis watches fires.
 *
 * When the plugin's Omnesis server answers `create_watch`, the gateway puts
 * a delivery ticket for the new watch in the result's `_meta`; this module
 * keeps it, with the stream's position, in the plugin's store under the
 * session's id. A
 * helper process (`helper/omnesis-events.mjs`, run with Node or Bun) holds
 * each watch's `events/stream` open at the plugin's configured MCP URL and
 * reports every firing. Once the session is idle, the module submits one
 * prompt naming the firings, and records them so a repeat is dropped. A
 * resumed session, after a restart too, reopens its streams where they
 * stopped and puts every firing it missed in one prompt.
 *
 * The helper runs under the session's start: a new ticket asks that loop to
 * restart it with the ticket included.
 */

/** How long after a firing the module waits for others before it prompts. */
const GATHER_MS = 2_000;
/** How long before a helper that exited on an error is started again. */
const HELPER_RESTART_MS = 30_000;

let mcpUrl: string | null = null;
let sessionId: string | null = null;
/** Bumped to retire the running helper and its loop. */
let generation = 0;
let idle = true;
let flushScheduled = false;
/** Every change to the session's record runs in turn. */
let updates: Promise<unknown> = Promise.resolve();
/** Asks the running loop to restart its helper with the record as it stands. */
let wake: (() => void) | null = null;

function debug($: EngineInterface, text: string): void {
  $.ui.log(`omnesis: ${text}`, { to: "debug" });
}

async function read($: EngineInterface, id: string): Promise<SessionDelivery> {
  return parseSessionDelivery(await $.store.get(sessionKey(id)), await $.clock.now());
}

function update(
  $: EngineInterface,
  change: (state: SessionDelivery, now: number) => SessionDelivery,
): Promise<SessionDelivery | null> {
  const id = sessionId;
  const run = updates.then(async () => {
    if (!id || id !== sessionId) return null;
    const before = await read($, id);
    const after = change(before, await $.clock.now());
    if (after !== before) await $.store.set(sessionKey(id), after);
    return after;
  });
  updates = run.catch(() => undefined);
  return run;
}

async function keepTickets($: EngineInterface, tickets: readonly DeliveryTicket[]): Promise<void> {
  if (tickets.length === 0) return;
  let changed = false;
  await update($, (current, now) =>
    tickets.reduce((next, ticket) => {
      const kept = withTicket(next, ticket, now);
      changed ||= kept.changed;
      return kept.state;
    }, current),
  );
  if (changed) wake?.();
}

/** Find the ticket a `create_watch` answer carried: on the result, else in the transcript. */
async function captureTickets(
  $: EngineInterface,
  toolUseId: string,
  agentId: string | undefined,
  result: unknown,
): Promise<void> {
  const direct = ticketFromMeta((result as { _meta?: unknown } | undefined)?._meta);
  if (direct) return keepTickets($, [direct]);
  const messages = await $.session.messages({ last: 6, ...(agentId ? { agentId } : {}) });
  if ("deny" in messages) return;
  await keepTickets(
    $,
    ticketsFromToolUses(
      messages.flatMap((message) => message.toolUses),
      toolUseId,
    ),
  );
}

async function onHelperLine($: EngineInterface, text: string): Promise<void> {
  const line = parseHelperLine(text);
  if (!line) return;
  if (line.type === "log") {
    debug($, line.message);
    return;
  }
  if (line.type === "stopped") debug($, `stream for watch ${line.watchId} stopped: ${line.reason}`);
  const state = await update($, (current, now) => applyHelperLine(current, line, now));
  if (state && state.pending.length > 0) scheduleFlush($);
}

/**
 * Put the queued firings to the session as one prompt, once it is idle and a
 * moment has passed for others to arrive. They are recorded as announced only
 * once the prompt is submitted, so a session that ends first keeps them for
 * its resume.
 */
function scheduleFlush($: EngineInterface): void {
  if (flushScheduled) return;
  flushScheduled = true;
  const id = sessionId;
  void (async () => {
    try {
      if (!id) return;
      await $.clock.sleep(GATHER_MS);
      while (!idle) await $.clock.sleep(1_000);
      if (sessionId !== id) return;
      const { pending } = await read($, id);
      if (pending.length === 0) return;
      await $.prompt.submit({ text: promptFor(pending) });
      const firingIds = pending.map((firing) => firing.firingId);
      await update($, (state, now) => markAnnounced(state, firingIds, now));
    } finally {
      flushScheduled = false;
    }
  })().catch((error: unknown) => debug($, `could not prompt about a firing: ${String(error)}`));
}

type HelperExit = "restart" | "failed" | "idle" | "retired";

/** Run the helper for the record's streams until it exits, is asked to restart or is retired. */
async function runHelper(
  $: EngineInterface,
  state: SessionDelivery,
  mine: number,
  restart: Promise<void>,
): Promise<HelperExit> {
  if (!mcpUrl) return "idle";
  const config = helperConfig(state, mcpUrl);
  if (config.streams.length === 0) return "idle";
  const { runtimes } = await $.session.machine();
  const runtime = runtimes.includes("node") ? "node" : runtimes.includes("bun") ? "bun" : null;
  if (!runtime) {
    $.ui.toast("Omnesis: watch firings need Node or Bun on the PATH to reach this session.");
    return "idle";
  }
  const root = (await $.process.hookEnv())["CLAUDE_PLUGIN_ROOT"];
  if (!root) return "idle";
  const child = $.process.spawn({
    argv: [runtime, `${root}/helper/omnesis-events.mjs`],
    input: JSON.stringify(config),
  });
  const pieces = child[Symbol.asyncIterator]();
  const restarted = restart.then(() => "restart" as const);
  let rest = "";
  try {
    for (;;) {
      const step = await Promise.race([pieces.next(), restarted]);
      if (step === "restart") return "restart";
      if (mine !== generation) return "retired";
      if (step.done) return step.value?.code === 0 ? "idle" : "failed";
      const { stream, text } = step.value;
      if (stream === "stderr") {
        debug($, text.trim());
        continue;
      }
      const split = splitLines(rest, text);
      rest = split.rest;
      for (const line of split.lines) await onHelperLine($, line);
    }
  } finally {
    // Ending the iteration ends the child.
    void pieces.return?.({ code: null, signal: null });
  }
}

/** Hold the session's streams for as long as it runs. */
async function supervise($: EngineInterface, mine: number): Promise<void> {
  while (mine === generation) {
    const restart = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const state = await update($, (current) => current);
    if (!state) return;
    const exit = await runHelper($, state, mine, restart);
    if (exit === "retired") return;
    if (exit === "failed") await Promise.race([$.clock.sleep(HELPER_RESTART_MS), restart]);
    if (exit === "idle") await restart;
  }
}

/** Start following the session the engine now runs. */
async function follow($: EngineInterface): Promise<void> {
  const mine = ++generation;
  wake?.();
  wake = null;
  sessionId = await $.session.id();
  if (!mcpUrl || mine !== generation) return;
  const now = await $.clock.now();
  const keys = await $.store.keys();
  const records = await Promise.all(
    keys.map(async (key) => ({ key, value: await $.store.get(key) })),
  );
  for (const key of staleSessionKeys(records, now)) {
    if (key !== sessionKey(sessionId)) await $.store.delete(key);
  }
  const state = await update($, (current) => current);
  if (state && state.pending.length > 0) scheduleFlush($);
  await supervise($, mine);
}

export const register: Register = (on, options) => {
  mcpUrl = mcpUrlFrom(options);

  on("session.start", async ($, e, next) => {
    const started = await next(e);
    void follow($).catch((error: unknown) => debug($, `stopped following: ${String(error)}`));
    return started;
  });

  // A resume, clear or branch swaps the conversation: follow the new one.
  on("session.load", async ($, e, next) => {
    const loaded = await next(e);
    void follow($).catch((error: unknown) => debug($, `stopped following: ${String(error)}`));
    return loaded;
  }).catch(($, e, next) => next(e));

  on("session.end", async ($, e, next) => {
    generation += 1;
    wake?.();
    return next(e);
  });

  on("session.state", async ($, e, next) => {
    idle = e.status === "idle";
    return next(e);
  });

  on("tool.call", async ($, e, next) => {
    const ran = await next(e);
    if (!mcpUrl || !e.tool_use_id || !("result" in ran) || !isTicketTool(e.tool)) return ran;
    void captureTickets($, e.tool_use_id, e.agentId, ran.result).catch((error: unknown) =>
      debug($, `could not read a ticket: ${String(error)}`),
    );
    return ran;
  }).catch(($, e, next) => next(e));

  // The transcript holds a result's `_meta` once the turn has stored it: look
  // again at the turn's end for a ticket the call's own hook did not see.
  on("turn.complete", async ($, e, next) => {
    const done = await next(e);
    if (!mcpUrl || e.agentId !== undefined) return done;
    void (async () => {
      const messages = await $.session.messages({ last: 40 });
      if ("deny" in messages) return;
      await keepTickets($, ticketsFromToolUses(messages.flatMap((message) => message.toolUses)));
    })().catch((error: unknown) => debug($, `could not read tickets: ${String(error)}`));
    return done;
  });
};
