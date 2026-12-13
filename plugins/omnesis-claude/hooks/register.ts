// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { EngineInterface, Register } from "claude-code";
import {
  applyHelperLine,
  collectedAnswerTask,
  helperConfig,
  GET_TICKET_TOOL,
  HIDDEN_TICKET_TOOL,
  isTicketTool,
  markAnnounced,
  markAnswerCollected,
  MCP_SERVER_LISTED_NAME,
  mcpUrlFrom,
  moreStatusesLine,
  parseHelperLine,
  parseSessionDelivery,
  promptFor,
  sessionKey,
  splitLines,
  staleSessionKeys,
  statusLine,
  statusSummary,
  ticketFromResult,
  visibleStatuses,
  watchIdFromCreateResult,
  withTicket,
  type DeliveryTicket,
  type SessionDelivery,
} from "./watch-delivery";

/**
 * Wakes a Claude Code session when one of its Omnesis watches fires.
 *
 * When the omnesis plugin's MCP server answers `create_watch` with a watch,
 * this module calls that server's `get_watch_ticket` itself, over the
 * session's own connection, for a delivery ticket for the new watch; a `tool.offer` hook
 * keeps that tool from the model. The ticket, with the stream's position, is
 * kept in the plugin's store under the session's id. A helper process
 * (`helper/omnesis-events.mjs`, run with Node or Bun) holds each watch's
 * `events/stream` open at the plugin's configured MCP URL and reports every
 * firing. Once the session is idle, the module submits one prompt naming the
 * firings, and records them so a repeat is dropped. A resumed session, after
 * a restart too, reopens its streams where they stopped and puts every firing
 * it missed in one prompt.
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
/** A new session must not wait for the previous session's prompt to settle. */
let flushing: { generation: number; again: boolean } | null = null;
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

/** Notices, like tickets, belong to the complete configured MCP resource. */
function noticesFor(state: SessionDelivery, resource: string): SessionDelivery {
  const belongs = (watchId: string) => state.streams[watchId]?.resource === resource;
  return {
    ...state,
    pending: state.pending.filter(({ watchId }) => belongs(watchId)),
    statuses: Object.fromEntries(
      Object.entries(state.statuses ?? {}).filter(([watchId]) => belongs(watchId)),
    ),
  };
}

function update(
  $: EngineInterface,
  change: (state: SessionDelivery, now: number) => SessionDelivery,
): Promise<SessionDelivery | null> {
  const id = sessionId;
  const mine = generation;
  const run = updates.then(async () => {
    if (!id || id !== sessionId || mine !== generation) return null;
    const before = await read($, id);
    const now = await $.clock.now();
    if (id !== sessionId || mine !== generation) return null;
    const after = change(before, now);
    if (after !== before) await $.store.set(sessionKey(id), after);
    return after;
  });
  updates = run.catch(() => undefined);
  return run;
}

async function keepTicket(
  $: EngineInterface,
  ticket: DeliveryTicket,
  isCurrent: () => boolean,
): Promise<void> {
  let changed = false;
  await update($, (current, now) => {
    if (!isCurrent()) return current;
    const kept = withTicket(current, ticket, now);
    changed = kept.changed;
    return kept.state;
  });
  if (changed) wake?.();
}

/** Ask the omnesis plugin's MCP server for a delivery ticket for the watch a `create_watch` call made. */
async function fetchTicket($: EngineInterface, result: unknown): Promise<void> {
  const mine = generation;
  const id = sessionId;
  const resource = mcpUrl;
  if (!id || !resource) return;
  const current = () => mine === generation && id === sessionId && resource === mcpUrl;
  const watchId = watchIdFromCreateResult(result);
  if (!watchId) return;
  const connected = await $.mcp.connect(MCP_SERVER_LISTED_NAME);
  if (!current()) return;
  if (!connected.isConnected) {
    throw new Error("Omnesis is disconnected");
  }
  const answer = await $.mcp.call(connected.server, GET_TICKET_TOOL, { watchId });
  if (!current()) return;
  if (answer.isError) throw new Error("Omnesis refused the delivery ticket");
  const ticket = ticketFromResult(answer, watchId);
  if (!ticket || ticket.resource !== resource) {
    debug(
      $,
      "watch delivery held: ticket resource is missing or differs from the configured MCP URL",
    );
    $.ui.toast(
      "Omnesis: watch delivery is held. Update the gateway and use the configured Omnesis MCP URL.",
    );
    return;
  }
  await keepTicket($, ticket, current);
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
  if (!state) return;
  if (line.type === "lifecycle") {
    const status = state.statuses?.[line.watchId];
    $.ui.log(
      `Omnesis watch ${status?.label || line.label || line.watchId}: ${status ? statusSummary(status) : `${line.state.replaceAll("_", " ")}${line.reason ? ` — ${line.reason}` : ""}`}`,
    );
    $.ui.invalidate("ui.render");
  }
  // A firing changes the status line's count too.
  if (line.type === "event") $.ui.invalidate("ui.render");
  if (state.pending.length > 0) scheduleFlush($);
}

/**
 * Put the queued firings to the session as one prompt, once it is idle and a
 * moment has passed for others to arrive. They are recorded as announced only
 * once the prompt is submitted, so a session that ends first keeps them for
 * its resume.
 */
function scheduleFlush($: EngineInterface): void {
  const id = sessionId;
  const resource = mcpUrl;
  if (!id || !resource) return;
  if (flushing?.generation === generation) {
    flushing.again = true;
    return;
  }
  const batch = { generation, again: false };
  flushing = batch;
  const current = () => generation === batch.generation && sessionId === id && mcpUrl === resource;
  void (async () => {
    try {
      do {
        await $.clock.sleep(GATHER_MS);
        if (!current()) return;
        // Another event can arrive while the store is read, the prompt is
        // submitted or the acknowledgement is written. Gather it separately.
        batch.again = false;
        const { pending } = noticesFor(await read($, id), resource);
        if (!current()) return;
        if (pending.length === 0) continue;
        await $.prompt.submit({ text: promptFor(pending) });
        if (!current()) return;
        const firingIds = pending.map((firing) => firing.firingId);
        await update($, (state, now) => markAnnounced(state, firingIds, now));
      } while (batch.again && current());
    } finally {
      if (flushing === batch) flushing = null;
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
  if (config.streams.length === 0) {
    if (Object.keys(state.streams).length > 0) {
      debug($, "watch delivery held: no active ticket is bound to the configured MCP URL");
    }
    return "idle";
  }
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
      for (const line of split.lines) {
        if (mine !== generation) return "retired";
        await onHelperLine($, line);
      }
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
  const id = await $.session.id();
  if (mine !== generation) return;
  sessionId = id;
  if (!mcpUrl || mine !== generation) return;
  const now = await $.clock.now();
  const keys = await $.store.keys();
  const records = await Promise.all(
    keys.map(async (key) => ({ key, value: await $.store.get(key) })),
  );
  for (const key of staleSessionKeys(records, now)) {
    if (mine !== generation) return;
    if (key !== sessionKey(id)) await $.store.delete(key);
  }
  if (mine !== generation) return;
  const state = await update($, (current) => current);
  if (!state || mine !== generation) return;
  if (state.pending.length > 0) scheduleFlush($);
  void supervise($, mine).catch((error: unknown) =>
    debug($, `stopped following: ${String(error)}`),
  );
}

/** A firing's time on the status line: the hour and minute, in the session's locale. */
function timeOfDay(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export const register: Register = (on, options) => {
  const configured = mcpUrlFrom(options);
  if (configured !== mcpUrl) {
    generation += 1;
    wake?.();
    sessionId = null;
    mcpUrl = configured;
  }

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    if (mcpUrl && (await $.session.id()) !== sessionId) await follow($);
    const resource = mcpUrl;
    const mine = generation;
    if (!sessionId || !resource || e.surface !== "terminal" || e.props.hasSurvey) return next(e);
    const state = noticesFor(await read($, sessionId), resource);
    const latest = visibleStatuses(state, await $.clock.now());
    if (latest.length === 0) return next(e);
    const origin = new URL(resource).origin;
    const more = moreStatusesLine(state, await $.clock.now(), origin);
    const existing = await next(e);
    if (mine !== generation || mcpUrl !== resource) return existing;
    return {
      type: "Box",
      props: { flexDirection: "column" },
      children: [
        existing,
        {
          type: "Text",
          children: [
            ...latest.map(
              ([watchId, status]) => `${statusLine(watchId, status, origin, timeOfDay)}\n`,
            ),
            ...(more ? [`${more}\n`] : []),
          ],
        },
      ],
    };
  });

  on("session.start", async ($, e, next) => {
    const started = await next(e);
    void follow($).catch((error: unknown) => debug($, `stopped following: ${String(error)}`));
    return started;
  });

  on("session.end", async ($, e, next) => {
    generation += 1;
    wake?.();
    sessionId = null;
    return next(e);
  });

  on("tool.call", async ($, e, next) => {
    if (mcpUrl && (await $.session.id()) !== sessionId) await follow($);
    const mine = generation;
    const id = sessionId;
    const resource = mcpUrl;
    const ran = await next(e);
    if (mine !== generation || id !== sessionId || resource !== mcpUrl) return ran;
    if (!mcpUrl || !("result" in ran)) return ran;
    const collected = collectedAnswerTask(
      e.tool,
      e as unknown as Record<string, unknown>,
      ran.result,
      ran.isError === true,
    );
    if (collected) {
      void update($, (state, now) => markAnswerCollected(state, collected, now)).catch(
        (error: unknown) => debug($, `could not note a collected answer: ${String(error)}`),
      );
      return ran;
    }
    if (!isTicketTool(e.tool)) return ran;
    void fetchTicket($, ran.result).catch(() => {
      if (mine !== generation || id !== sessionId || resource !== mcpUrl) return;
      $.ui.toast(
        "Omnesis couldn’t connect this watch to Claude. Check /mcp, then retry create_watch with the same request ID.",
      );
    });
    return ran;
  }).catch(($, e, next) => next(e));

  // The plugin calls get_watch_ticket itself; the model has no use for it.
  on("tool.offer", { tool: HIDDEN_TICKET_TOOL }, () => ({ isOffered: false }));
};
