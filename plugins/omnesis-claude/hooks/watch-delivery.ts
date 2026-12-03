// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The watch-delivery logic of the Omnesis plugin, as pure functions: what a
 * session keeps about its watches' push streams, how a delivery ticket in a
 * tool result's `_meta` is found, how the helper's lines change that record,
 * and the prompt a firing becomes.
 *
 * Omnesis hands a delivery ticket in the `_meta` of a `create_watch` result,
 * under `"claude/plugins"` → `omnesis` → `eventsTicket`: a receive-only
 * bearer that opens the MCP `events/stream` for that one watch. Only creating
 * a watch hands one out, and only this plugin's own Omnesis server is read,
 * so a watch's firings reach the session that created it.
 * The plugin keeps each session's tickets and stream positions in its store,
 * keyed by the session id, so a resumed session reopens its streams where they
 * stopped. Firings are queued until they have been put to the session as a
 * prompt, and a firing already put is never put again.
 *
 * Nothing here reads the clock, the store or the network: the hooks module
 * does, and hands the values in.
 */

/** The key the gateway's `_meta` uses for this plugin, under `"claude/plugins"`. */
export const PLUGIN_META_KEY = "claude/plugins";
export const PLUGIN_NAME = "omnesis";

/** The MCP server the plugin's `.mcp.json` declares. */
export const MCP_SERVER_NAME = "omnesis";

/**
 * How Claude Code names the tools of this plugin's MCP server:
 * `mcp__plugin_<plugin>_<server>__<tool>`. Another server's tools, whatever
 * they are called, never carry a ticket the plugin keeps.
 */
export const OMNESIS_TOOL_PREFIX = `mcp__plugin_${PLUGIN_NAME}_${MCP_SERVER_NAME}__`;

/** The one tool whose result carries a delivery ticket. */
export const TICKET_TOOL = `${OMNESIS_TOOL_PREFIX}create_watch`;

/** The event a watch's stream carries. */
export const WATCH_EVENT = "omnesis.watch.fired";

/** How many announced firing ids a session remembers to drop repeats. */
export const ANNOUNCED_LIMIT = 500;

/** How many firings wait for one session at most; the oldest go first. */
export const PENDING_LIMIT = 100;

/** A session record nobody touched for this long is removed from the store. */
export const SESSION_RETENTION_MS = 30 * 24 * 60 * 60_000;

/** A delivery ticket as the gateway hands it. */
export interface DeliveryTicket {
  watchId: string;
  ticket: string;
  /** Where the ticket's first stream starts: the event log's head when it was issued. */
  cursor: string;
}

/** One watch's push stream as the session keeps it. */
export interface WatchStream {
  watchId: string;
  ticket: string;
  /** Where the next stream starts; null for the log's head. */
  cursor: string | null;
  /** Why the gateway refused the ticket, while it does; a new ticket clears it. */
  stopped: string | null;
}

/** A firing the session has not been told about yet. */
export interface PendingFiring {
  firingId: string;
  watchId: string;
  label: string;
}

export interface SessionDelivery {
  streams: Record<string, WatchStream>;
  pending: PendingFiring[];
  /** Firing ids already put to the session, newest last. */
  announced: string[];
  updatedAt: number;
}

export function emptyDelivery(now: number): SessionDelivery {
  return { streams: {}, pending: [], announced: [], updatedAt: now };
}

/** The store key of one session's record. */
export function sessionKey(sessionId: string): string {
  return `session:${sessionId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * A session's record as the store holds it, or an empty one. Whatever does
 * not have the expected shape is left out, so a record an older version of
 * the plugin wrote never breaks a session.
 */
export function parseSessionDelivery(value: unknown, now: number): SessionDelivery {
  if (!isRecord(value)) return emptyDelivery(now);
  const streams: Record<string, WatchStream> = {};
  if (isRecord(value["streams"])) {
    for (const [watchId, raw] of Object.entries(value["streams"])) {
      if (!isRecord(raw) || !nonEmptyString(raw["ticket"])) continue;
      streams[watchId] = {
        watchId,
        ticket: raw["ticket"],
        cursor: nonEmptyString(raw["cursor"]) ? raw["cursor"] : null,
        stopped: nonEmptyString(raw["stopped"]) ? raw["stopped"] : null,
      };
    }
  }
  const pending = Array.isArray(value["pending"])
    ? value["pending"].flatMap((raw): PendingFiring[] =>
        isRecord(raw) &&
        nonEmptyString(raw["firingId"]) &&
        nonEmptyString(raw["watchId"]) &&
        typeof raw["label"] === "string"
          ? [{ firingId: raw["firingId"], watchId: raw["watchId"], label: raw["label"] }]
          : [],
      )
    : [];
  const announced = Array.isArray(value["announced"])
    ? value["announced"].filter(nonEmptyString)
    : [];
  const updatedAt = typeof value["updatedAt"] === "number" ? value["updatedAt"] : now;
  return { streams, pending, announced, updatedAt };
}

/** Store keys of session records nobody touched within the retention. */
export function staleSessionKeys(
  records: ReadonlyArray<{ key: string; value: unknown }>,
  now: number,
): string[] {
  return records
    .filter(({ key }) => key.startsWith("session:"))
    .filter(({ value }) => {
      const updatedAt = isRecord(value) ? value["updatedAt"] : undefined;
      return typeof updatedAt !== "number" || updatedAt < now - SESSION_RETENTION_MS;
    })
    .map(({ key }) => key);
}

/** Whether a tool's result may carry a ticket: the plugin's own Omnesis server's `create_watch`. */
export function isTicketTool(tool: string): boolean {
  return tool === TICKET_TOOL;
}

/** The ticket a result's plugin `_meta` carries, if any. */
export function ticketFromMeta(meta: unknown): DeliveryTicket | null {
  if (!isRecord(meta)) return null;
  const plugins = meta[PLUGIN_META_KEY];
  const ours = isRecord(plugins) ? plugins[PLUGIN_NAME] : undefined;
  const ticket = isRecord(ours) ? ours["eventsTicket"] : undefined;
  if (!isRecord(ticket)) return null;
  if (ticket["event"] !== undefined && ticket["event"] !== WATCH_EVENT) return null;
  if (!nonEmptyString(ticket["watchId"]) || !nonEmptyString(ticket["ticket"])) return null;
  return {
    watchId: ticket["watchId"],
    ticket: ticket["ticket"],
    cursor: nonEmptyString(ticket["cursor"]) ? ticket["cursor"] : "",
  };
}

/** A transcript entry as far as ticket finding reads it. */
export interface ToolUseView {
  tool_use_id: string;
  tool: string;
  meta?: Record<string, unknown>;
}

/**
 * The tickets in a stretch of transcript: each ticket tool use's plugin
 * `_meta`, oldest first. With `toolUseId`, only that call's.
 */
export function ticketsFromToolUses(
  uses: readonly ToolUseView[],
  toolUseId?: string,
): DeliveryTicket[] {
  return uses
    .filter((use) => isTicketTool(use.tool))
    .filter((use) => toolUseId === undefined || use.tool_use_id === toolUseId)
    .flatMap((use) => {
      const ticket = ticketFromMeta(use.meta);
      return ticket ? [ticket] : [];
    });
}

/**
 * Keep a ticket. A ticket the session already holds changes nothing, and one
 * the gateway refused stays stopped however often the transcript shows it
 * again. A new ticket for a watch the session already streams replaces the
 * old one and starts its stream again, keeping its position, so it never
 * skips the firings the first one had not read. Returns whether anything the
 * helper uses changed.
 */
export function withTicket(
  state: SessionDelivery,
  ticket: DeliveryTicket,
  now: number,
): { state: SessionDelivery; changed: boolean } {
  const known = state.streams[ticket.watchId];
  if (known && known.ticket === ticket.ticket) return { state, changed: false };
  const stream: WatchStream = {
    watchId: ticket.watchId,
    ticket: ticket.ticket,
    cursor: known?.cursor ?? (ticket.cursor || null),
    stopped: null,
  };
  return {
    state: { ...state, streams: { ...state.streams, [ticket.watchId]: stream }, updatedAt: now },
    changed: true,
  };
}

/** One line the helper writes on its standard output. */
export type HelperLine =
  | {
      type: "event";
      watchId: string;
      firingId: string;
      label: string;
      cursor: string;
      test: boolean;
    }
  | { type: "cursor"; watchId: string; cursor: string | null }
  | { type: "stopped"; watchId: string; reason: string }
  | { type: "log"; message: string };

/** A helper line, or null for one this version does not know. */
export function parseHelperLine(line: string): HelperLine | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  switch (value["type"]) {
    case "event":
      return nonEmptyString(value["watchId"]) &&
        nonEmptyString(value["firingId"]) &&
        nonEmptyString(value["cursor"])
        ? {
            type: "event",
            watchId: value["watchId"],
            firingId: value["firingId"],
            label: typeof value["label"] === "string" ? value["label"] : "",
            cursor: value["cursor"],
            test: value["test"] === true,
          }
        : null;
    case "cursor":
      return nonEmptyString(value["watchId"]) &&
        (value["cursor"] === null || nonEmptyString(value["cursor"]))
        ? { type: "cursor", watchId: value["watchId"], cursor: value["cursor"] }
        : null;
    case "stopped":
      return nonEmptyString(value["watchId"]) && nonEmptyString(value["reason"])
        ? { type: "stopped", watchId: value["watchId"], reason: value["reason"] }
        : null;
    case "log":
      return typeof value["message"] === "string"
        ? { type: "log", message: value["message"] }
        : null;
    default:
      return null;
  }
}

/** Split what the helper wrote into whole lines, keeping a partial last one. */
export function splitLines(rest: string, text: string): { lines: string[]; rest: string } {
  const parts = (rest + text).split("\n");
  const tail = parts.pop() ?? "";
  return { lines: parts.map((line) => line.trim()).filter((line) => line.length > 0), rest: tail };
}

function withCursor(
  state: SessionDelivery,
  watchId: string,
  cursor: string | null,
): SessionDelivery {
  const stream = state.streams[watchId];
  if (!stream || stream.cursor === cursor) return state;
  return { ...state, streams: { ...state.streams, [watchId]: { ...stream, cursor } } };
}

/**
 * Apply one helper line. A firing joins the queue unless the session already
 * has it, queued or announced; its stream's position moves past it either
 * way, so a resumed stream does not bring it again.
 */
export function applyHelperLine(
  state: SessionDelivery,
  line: HelperLine,
  now: number,
): SessionDelivery {
  switch (line.type) {
    case "event": {
      let next = withCursor(state, line.watchId, line.cursor);
      const known =
        next.announced.includes(line.firingId) ||
        next.pending.some((firing) => firing.firingId === line.firingId);
      if (!line.test && !known) {
        next = {
          ...next,
          pending: [
            ...next.pending,
            { firingId: line.firingId, watchId: line.watchId, label: line.label },
          ].slice(-PENDING_LIMIT),
        };
      }
      return next === state ? state : { ...next, updatedAt: now };
    }
    case "cursor": {
      const next = withCursor(state, line.watchId, line.cursor);
      return next === state ? state : { ...next, updatedAt: now };
    }
    case "stopped": {
      const stream = state.streams[line.watchId];
      if (!stream || stream.stopped === line.reason) return state;
      return {
        ...state,
        streams: { ...state.streams, [line.watchId]: { ...stream, stopped: line.reason } },
        updatedAt: now,
      };
    }
    case "log":
      return state;
  }
}

/** Record firings as put to the session: out of the queue, into the announced ids. */
export function markAnnounced(
  state: SessionDelivery,
  firingIds: readonly string[],
  now: number,
): SessionDelivery {
  const done = new Set(firingIds);
  return {
    ...state,
    pending: state.pending.filter((firing) => !done.has(firing.firingId)),
    announced: [...state.announced.filter((id) => !done.has(id)), ...firingIds].slice(
      -ANNOUNCED_LIMIT,
    ),
    updatedAt: now,
  };
}

/** A watch's label as a prompt names it: one line, bounded. */
function labelText(firing: PendingFiring): string {
  const label = firing.label.replace(/\s+/g, " ").trim();
  if (label.length === 0) return `"${firing.watchId}"`;
  return label.length > 120 ? `${label.slice(0, 119)}…` : label;
}

function firingLine(firing: PendingFiring): string {
  return `Watch ${labelText(firing)} fired (firing ${firing.firingId}); ask Omnesis about it with ask_omnesis firingId=${firing.firingId}`;
}

/** The prompt that tells the session about its queued firings: one, or all together. */
export function promptFor(pending: readonly PendingFiring[]): string {
  if (pending.length === 1) return firingLine(pending[0]!);
  return [
    `${pending.length} Omnesis watches fired while this session was not reading them:`,
    ...pending.map((firing) => `- ${firingLine(firing)}`),
  ].join("\n");
}

/** What the helper is started with: the MCP URL and each stream it holds. */
export interface HelperConfig {
  url: string;
  streams: Array<{ watchId: string; ticket: string; cursor: string | null }>;
}

export function helperConfig(state: SessionDelivery, url: string): HelperConfig {
  return {
    url,
    streams: Object.values(state.streams)
      .filter((stream) => stream.stopped === null)
      .map(({ watchId, ticket, cursor }) => ({ watchId, ticket, cursor })),
  };
}

/**
 * The plugin's configured MCP URL, or null when it is not one the helper may
 * send a ticket to: HTTPS, or plain HTTP to this machine alone.
 */
export function mcpUrlFrom(options: Readonly<Record<string, unknown>>): string | null {
  const raw = options["omnesis_mcp_url"];
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  if (url.username || url.password) return null;
  return url.toString();
}
