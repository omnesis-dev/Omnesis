// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { canonicalResource } from "../helper/resource-url.mjs";

/**
 * The watch-delivery logic of the Omnesis plugin, as pure functions: what a
 * session keeps about its watches' push streams, how a watch id is read from
 * a `create_watch` result and a delivery ticket from a `get_watch_ticket`
 * result, how the helper's lines change that record, and the prompt a firing
 * becomes.
 *
 * After the session's own `create_watch` call on the omnesis plugin's MCP server
 * returns a watch, the hooks module asks the same server's `get_watch_ticket`
 * for that watch. The answer is a delivery ticket: a receive-only bearer that
 * opens the MCP `events/stream` for that one watch, with the event log's
 * position when it was issued. The gateway offers that tool only to this
 * client, and the plugin hides it from the model, so a watch's firings reach
 * the session that created it.
 * The plugin keeps each session's tickets and stream positions in its store,
 * keyed by the session id, so a resumed session reopens its streams where they
 * stopped. Firings are queued until they have been put to the session as a
 * prompt, and a firing already put is never put again.
 *
 * Nothing here reads the clock, the store or the network: the hooks module
 * does, and hands the values in.
 */

/**
 * The plugin that declares the Omnesis MCP server. This plugin declares no
 * server of its own: it calls that one, which carries the session's sign-in.
 */
export const PLUGIN_NAME = "omnesis";

/** The MCP server the omnesis plugin's `.mcp.json` declares. */
export const MCP_SERVER_NAME = "omnesis";

/** That server's name as /mcp lists it, which `$.mcp.connect` takes from another plugin. */
export const MCP_SERVER_LISTED_NAME = `plugin:${PLUGIN_NAME}:${MCP_SERVER_NAME}`;

/**
 * How Claude Code names the tools of the omnesis plugin's MCP server:
 * `mcp__plugin_<plugin>_<server>__<tool>`. Another server's `create_watch`,
 * whatever it is called, never makes the plugin ask for a ticket.
 */
export const OMNESIS_TOOL_PREFIX = `mcp__plugin_${PLUGIN_NAME}_${MCP_SERVER_NAME}__`;

/** The one tool after whose result the plugin asks for a delivery ticket. */
export const TICKET_TOOL = `${OMNESIS_TOOL_PREFIX}create_watch`;

/** The server's tool that issues a watch's delivery ticket, as the server names it. */
export const GET_TICKET_TOOL = "get_watch_ticket";

/** The same tool as Claude Code names it; the plugin hides it from the model. */
export const HIDDEN_TICKET_TOOL = `${OMNESIS_TOOL_PREFIX}${GET_TICKET_TOOL}`;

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
  /** Where the ticket's first stream starts, including compilation and approval receipts. */
  cursor: string;
  /** The authenticated MCP resource that issued this bearer. */
  resource: string;
}

/** One watch's push stream as the session keeps it. */
export interface WatchStream {
  watchId: string;
  ticket: string;
  /** Where the next stream starts; null for the log's head. */
  cursor: string | null;
  /** Why the gateway refused the ticket, while it does; a new ticket clears it. */
  stopped: string | null;
  /** Null holds legacy tickets whose destination cannot be established. */
  resource: string | null;
}

/** A firing the session has not been told about yet. */
export interface PendingFiring {
  firingId: string;
  watchId: string;
  label: string;
  refusalAnswerTaskId?: string;
  state?: "refused" | "denied";
  reason?: string;
}

export interface LifecycleStatus {
  state: string;
  label: string;
  reason?: string;
  approvalId?: string;
}

export interface SessionDelivery {
  streams: Record<string, WatchStream>;
  statuses?: Record<string, LifecycleStatus>;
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
        resource: canonicalResource(raw["resource"]),
      };
    }
  }
  const pending = Array.isArray(value["pending"])
    ? value["pending"].flatMap((raw): PendingFiring[] =>
        isRecord(raw) &&
        nonEmptyString(raw["firingId"]) &&
        nonEmptyString(raw["watchId"]) &&
        typeof raw["label"] === "string"
          ? [
              {
                firingId: raw["firingId"],
                watchId: raw["watchId"],
                label: raw["label"],
                ...(raw["state"] === "refused" || raw["state"] === "denied"
                  ? {
                      state: raw["state"],
                      ...(typeof raw["reason"] === "string" ? { reason: raw["reason"] } : {}),
                      ...(typeof raw["refusalAnswerTaskId"] === "string"
                        ? { refusalAnswerTaskId: raw["refusalAnswerTaskId"] }
                        : {}),
                    }
                  : {}),
              },
            ]
          : [],
      )
    : [];
  const announced = Array.isArray(value["announced"])
    ? value["announced"].filter(nonEmptyString)
    : [];
  const updatedAt = typeof value["updatedAt"] === "number" ? value["updatedAt"] : now;
  const statuses = isRecord(value["statuses"])
    ? Object.fromEntries(
        Object.entries(value["statuses"]).flatMap(([id, status]) =>
          isRecord(status) && nonEmptyString(status["state"]) && typeof status["label"] === "string"
            ? [
                [
                  id,
                  {
                    state: status["state"],
                    label: status["label"],
                    ...(typeof status["reason"] === "string" ? { reason: status["reason"] } : {}),
                    ...(typeof status["approvalId"] === "string"
                      ? { approvalId: status["approvalId"] }
                      : {}),
                  },
                ],
              ]
            : [],
        ),
      )
    : {};
  return {
    streams,
    pending,
    announced,
    updatedAt,
    ...(Object.keys(statuses).length ? { statuses } : {}),
  };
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

/** Whether a call is the omnesis plugin's MCP server's `create_watch`. */
export function isTicketTool(tool: string): boolean {
  return tool === TICKET_TOOL;
}

/** A result's content blocks: the blocks themselves, or an MCP result's `content`. */
function contentBlocks(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  if (isRecord(result) && Array.isArray(result["content"])) return result["content"];
  return [];
}

function texts(result: unknown): string[] {
  return contentBlocks(result).flatMap((block) =>
    isRecord(block) && block["type"] === "text" && typeof block["text"] === "string"
      ? [block["text"]]
      : [],
  );
}

/**
 * The id of the watch a `create_watch` result made, or null for a refusal or
 * a watch still compiling. The result is its content blocks, as the
 * `tool.call` hook sees an MCP tool's, or an MCP result with its structured
 * content.
 */
export function watchIdFromCreateResult(result: unknown): string | null {
  return findWatchId(result, 0);
}

/** Bounded traversal of the MCP object, content blocks, and JSON text envelopes. */
function findWatchId(value: unknown, depth: number): string | null {
  if (depth > 6) return null;
  if (typeof value === "string") {
    try {
      return findWatchId(JSON.parse(value), depth + 1);
    } catch {
      return /^Watch (\S{1,128})(?: \(| is compiling)/.exec(value)?.[1] ?? null;
    }
  }
  if (Array.isArray(value)) {
    for (const part of value.slice(0, 30)) {
      const id = findWatchId(part, depth + 1);
      if (id) return id;
    }
    return null;
  }
  if (!isRecord(value) || value["isError"] === true) return null;
  if (nonEmptyString(value["watchId"]) && value["watchId"].length <= 128) return value["watchId"];
  for (const key of ["structuredContent", "content", "result", "text"]) {
    const id = findWatchId(value[key], depth + 1);
    if (id) return id;
  }
  return null;
}

function ticketFrom(value: unknown): DeliveryTicket | null {
  if (!isRecord(value)) return null;
  if (value["event"] !== undefined && value["event"] !== WATCH_EVENT) return null;
  if (!nonEmptyString(value["watchId"]) || !nonEmptyString(value["ticket"])) return null;
  const resource = canonicalResource(value["resource"]);
  if (!resource) return null;
  return {
    watchId: value["watchId"],
    ticket: value["ticket"],
    cursor: nonEmptyString(value["cursor"]) ? value["cursor"] : "",
    resource,
  };
}

/**
 * The ticket a `get_watch_ticket` result carries for `watchId`: its
 * structured content, or else the same object as the JSON of its text.
 */
export function ticketFromResult(result: unknown, watchId: string): DeliveryTicket | null {
  if (!isRecord(result) || result["isError"] === true) return null;
  let ticket = ticketFrom(result["structuredContent"]);
  if (!ticket) {
    for (const text of texts(result)) {
      try {
        ticket = ticketFrom(JSON.parse(text));
      } catch {
        continue;
      }
      if (ticket) break;
    }
  }
  return ticket && ticket.watchId === watchId ? ticket : null;
}

/**
 * Keep a ticket. A ticket the session already holds changes nothing, and one
 * the gateway refused stays stopped. A new ticket for a watch the session already streams replaces the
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
  if (known && known.ticket === ticket.ticket && known.resource === ticket.resource) {
    return { state, changed: false };
  }
  const stream: WatchStream = {
    watchId: ticket.watchId,
    ticket: ticket.ticket,
    cursor: known?.resource === ticket.resource ? known.cursor : ticket.cursor || null,
    stopped: null,
    resource: ticket.resource,
  };
  return {
    state: { ...state, streams: { ...state.streams, [ticket.watchId]: stream }, updatedAt: now },
    changed: true,
  };
}

/** One line the helper writes on its standard output. */
export type HelperLine =
  | {
      type: "lifecycle";
      watchId: string;
      state: string;
      eventId: string;
      label: string;
      reason?: string;
      approvalId?: string;
      refusalAnswerTaskId?: string;
      cursor: string;
    }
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
    case "lifecycle":
      return nonEmptyString(value["watchId"]) &&
        nonEmptyString(value["state"]) &&
        nonEmptyString(value["eventId"]) &&
        nonEmptyString(value["cursor"])
        ? {
            type: "lifecycle",
            watchId: value["watchId"],
            state: value["state"],
            eventId: value["eventId"],
            cursor: value["cursor"],
            label: typeof value["label"] === "string" ? value["label"] : "",
            ...(typeof value["approvalId"] === "string" ? { approvalId: value["approvalId"] } : {}),
            ...(typeof value["refusalAnswerTaskId"] === "string"
              ? { refusalAnswerTaskId: value["refusalAnswerTaskId"] }
              : {}),
            ...(typeof value["reason"] === "string" ? { reason: value["reason"] } : {}),
          }
        : null;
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
    case "lifecycle": {
      const next = withCursor(state, line.watchId, line.cursor);
      const statuses = {
        ...next.statuses,
        [line.watchId]: {
          state: line.state,
          label: line.label,
          ...(line.approvalId ? { approvalId: line.approvalId } : {}),
          ...(line.reason ? { reason: line.reason } : {}),
        },
      };
      const wake = line.state === "refused" || line.state === "denied";
      const known =
        next.announced.includes(line.eventId) ||
        next.pending.some((entry) => entry.firingId === line.eventId);
      return {
        ...next,
        statuses,
        updatedAt: now,
        pending:
          wake && !known
            ? [
                ...next.pending,
                {
                  firingId: line.eventId,
                  watchId: line.watchId,
                  label: line.label,
                  state: line.state as "refused" | "denied",
                  ...(line.refusalAnswerTaskId
                    ? { refusalAnswerTaskId: line.refusalAnswerTaskId }
                    : {}),
                  ...(line.reason ? { reason: line.reason } : {}),
                },
              ].slice(-PENDING_LIMIT)
            : next.pending,
      };
    }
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
  if (firing.state)
    return `Watch ${labelText(firing)} was ${firing.state}.${firing.reason ? ` ${firing.reason}` : ""}${firing.refusalAnswerTaskId ? ` Read the explanation with get_answer_status taskId=${firing.refusalAnswerTaskId}.` : ""} Do not retry automatically or ask the user to report approval.`;
  return `Watch ${labelText(firing)} fired (firing ${firing.firingId}); ask Omnesis about it with ask_omnesis firingId=${firing.firingId}`;
}

/** The prompt that tells the session about its queued firings: one, or all together. */
export function promptFor(pending: readonly PendingFiring[]): string {
  if (pending.length === 1) return firingLine(pending[0]!);
  return [
    `${pending.length} Omnesis watch updates arrived while this session was not reading them:`,
    ...pending.map((firing) => `- ${firingLine(firing)}`),
  ].join("\n");
}

/** What the helper is started with: the MCP URL and each stream it holds. */
export interface HelperConfig {
  url: string;
  streams: Array<{ watchId: string; ticket: string; cursor: string | null; resource: string }>;
}

export function helperConfig(state: SessionDelivery, url: string): HelperConfig {
  const resource = canonicalResource(url);
  return {
    url,
    streams: Object.values(state.streams)
      .filter(
        (stream) => resource !== null && stream.resource === resource && stream.stopped === null,
      )
      .map(({ watchId, ticket, cursor }) => ({ watchId, ticket, cursor, resource: resource! })),
  };
}

/**
 * The plugin's configured MCP URL, or null when it is not one the helper may
 * send a ticket to: HTTPS, or plain HTTP to this machine alone.
 */
export function mcpUrlFrom(options: Readonly<Record<string, unknown>>): string | null {
  return canonicalResource(options["omnesis_mcp_url"]);
}
