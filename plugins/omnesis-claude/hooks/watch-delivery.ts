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
 * The plugin that declares the Omnesis MCP server carrying the session's sign-in.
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

/**
 * The tool that collects a held Answer. Once the session has read an answer
 * with it, the owner's decision on that answer is no news to the session.
 */
export const ANSWER_STATUS_TOOL = `${OMNESIS_TOOL_PREFIX}get_answer_status`;

/** How an answer the session collected is remembered among the announced ids. */
const COLLECTED_ANSWER_PREFIX = "answer-task:";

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
  /** The owner's decision on an Answer about one of the watch's firings that was held. */
  answerTaskId?: string;
  decision?: "approved" | "denied";
}

/** How long an ended watch's status stays on the status line. */
export const TERMINAL_STATUS_MS = 10 * 60_000;

/** How many watches the status line shows at most, most recently changed first. */
export const STATUS_LINE_LIMIT = 3;

/** States after which a watch has nothing more to say. */
const TERMINAL_STATES = new Set(["refused", "denied", "ended"]);

/** Where one of the session's watches stands, as its status line shows it. */
export interface LifecycleStatus {
  state: string;
  label: string;
  reason?: string;
  approvalId?: string;
  /** Where its instructions stand: a change waiting for the owner, or the owner's decision. */
  instructions?: string;
  /** The state before this one, when it changed; a paused watch approved again was resumed. */
  previousState?: string;
  /** How many firings reached this session, and when the latest did. */
  firings?: number;
  lastFiredAt?: number;
  /** When this status last changed; absent in a record an older version wrote. */
  updatedAt?: number;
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
                ...(nonEmptyString(raw["answerTaskId"]) &&
                (raw["decision"] === "approved" || raw["decision"] === "denied")
                  ? { answerTaskId: raw["answerTaskId"], decision: raw["decision"] }
                  : {}),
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
                    ...(typeof status["instructions"] === "string"
                      ? { instructions: status["instructions"] }
                      : {}),
                    ...(typeof status["previousState"] === "string"
                      ? { previousState: status["previousState"] }
                      : {}),
                    ...(typeof status["firings"] === "number"
                      ? { firings: status["firings"] }
                      : {}),
                    ...(typeof status["lastFiredAt"] === "number"
                      ? { lastFiredAt: status["lastFiredAt"] }
                      : {}),
                    ...(typeof status["updatedAt"] === "number"
                      ? { updatedAt: status["updatedAt"] }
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
 * Read an issued watch id, including one still compiling. Older gateways
 * can return a request id alone until compilation finishes.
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
  // A different gateway can use the same watch id. A replacement stream
  // must not inherit the previous gateway's labels, decisions or firing ids.
  if (known?.resource && known.resource !== ticket.resource) {
    const statuses = { ...state.statuses };
    delete statuses[ticket.watchId];
    state = {
      ...state,
      statuses,
      pending: state.pending.filter((entry) => entry.watchId !== ticket.watchId),
    };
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
      instructions?: string;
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
  | {
      type: "answer";
      watchId: string;
      eventId: string;
      taskId: string;
      decision: "approved" | "denied";
      cursor: string;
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
            ...(typeof value["instructions"] === "string"
              ? { instructions: value["instructions"] }
              : {}),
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
    case "answer":
      return nonEmptyString(value["watchId"]) &&
        nonEmptyString(value["eventId"]) &&
        nonEmptyString(value["taskId"]) &&
        nonEmptyString(value["cursor"]) &&
        (value["decision"] === "approved" || value["decision"] === "denied")
        ? {
            type: "answer",
            watchId: value["watchId"],
            eventId: value["eventId"],
            taskId: value["taskId"],
            decision: value["decision"],
            cursor: value["cursor"],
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
      const prior = next.statuses?.[line.watchId];
      const previousState = prior?.state !== line.state ? prior?.state : prior?.previousState;
      // A gateway may send a transition without a label, as older ones do for
      // a watch the owner removed; the watch keeps the name it was shown by.
      const label = line.label || prior?.label || "";
      const statuses = {
        ...withoutEndedStatuses(next.statuses, now),
        [line.watchId]: {
          state: line.state,
          label,
          ...(line.approvalId ? { approvalId: line.approvalId } : {}),
          ...(line.reason ? { reason: line.reason } : {}),
          ...(line.instructions ? { instructions: line.instructions } : {}),
          ...(previousState ? { previousState } : {}),
          ...(prior?.firings ? { firings: prior.firings } : {}),
          ...(prior?.lastFiredAt ? { lastFiredAt: prior.lastFiredAt } : {}),
          updatedAt: now,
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
                  label,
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
        const prior = next.statuses?.[line.watchId];
        next = {
          ...next,
          pending: [
            ...next.pending,
            { firingId: line.firingId, watchId: line.watchId, label: line.label },
          ].slice(-PENDING_LIMIT),
          statuses: {
            ...withoutEndedStatuses(next.statuses, now),
            [line.watchId]: {
              ...(prior ?? { state: "approved" }),
              label: line.label || prior?.label || "",
              firings: (prior?.firings ?? 0) + 1,
              lastFiredAt: now,
              updatedAt: now,
            },
          },
        };
      }
      return next === state ? state : { ...next, updatedAt: now };
    }
    case "answer": {
      const next = withCursor(state, line.watchId, line.cursor);
      const known =
        next.announced.includes(line.eventId) ||
        next.announced.includes(`${COLLECTED_ANSWER_PREFIX}${line.taskId}`) ||
        next.pending.some((entry) => entry.firingId === line.eventId);
      if (known) return next === state ? state : { ...next, updatedAt: now };
      return {
        ...next,
        pending: [
          ...next.pending,
          {
            firingId: line.eventId,
            watchId: line.watchId,
            label: next.statuses?.[line.watchId]?.label ?? "",
            answerTaskId: line.taskId,
            decision: line.decision,
          },
        ].slice(-PENDING_LIMIT),
        updatedAt: now,
      };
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

/** Whether a status is of a watch that ended long enough ago to leave the status line. */
function endedLongAgo(status: LifecycleStatus, now: number): boolean {
  return TERMINAL_STATES.has(status.state) && (status.updatedAt ?? 0) <= now - TERMINAL_STATUS_MS;
}

/** The statuses without those of watches that ended long ago, which the session forgets. */
function withoutEndedStatuses(
  statuses: Record<string, LifecycleStatus> | undefined,
  now: number,
): Record<string, LifecycleStatus> {
  return Object.fromEntries(
    Object.entries(statuses ?? {}).filter(([, status]) => !endedLongAgo(status, now)),
  );
}

/**
 * The watches the status line shows: most recently changed first, at most
 * {@link STATUS_LINE_LIMIT}. A watch that ended — refused, denied or removed —
 * stays for {@link TERMINAL_STATUS_MS}, long enough to be seen.
 */
export function visibleStatuses(
  state: SessionDelivery,
  now: number,
): Array<[string, LifecycleStatus]> {
  return currentStatuses(state, now)
    .sort(([, a], [, b]) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, STATUS_LINE_LIMIT);
}

function currentStatuses(state: SessionDelivery, now: number): Array<[string, LifecycleStatus]> {
  return Object.entries(state.statuses ?? {}).filter(([, status]) => !endedLongAgo(status, now));
}

/**
 * The line under the status lines that counts the watches they leave out, and
 * where to see them all; null when every watch is shown.
 */
export function moreStatusesLine(
  state: SessionDelivery,
  now: number,
  portalOrigin: string | null,
): string | null {
  const more = currentStatuses(state, now).length - STATUS_LINE_LIMIT;
  if (more <= 0) return null;
  const where = portalOrigin ? ` — Open ${portalOrigin}/portal/watches` : "";
  return `Omnesis: +${more} more ${more === 1 ? "watch" : "watches"}${where}`;
}

/** The words for a watch's state; a paused watch approved again was resumed. */
export function stateText(status: LifecycleStatus): string {
  if (status.state === "approved" && status.previousState === "paused") return "resumed";
  if (status.state === "approved") return "active";
  if (status.state === "ended") return "removed";
  return status.state.replaceAll("_", " ");
}

/**
 * The sentences gateways put in a reason while a change of a watch's
 * instructions waits for the owner. The status line says that in its own
 * words, so they are left out of the reason it shows.
 */
const PENDING_CHANGE_SENTENCES = [
  "A change of its instructions waits for the owner's approval.",
  "Change awaiting your approval.",
];

/**
 * A watch's state and reason as the owner reads them: its state, then
 * "change awaiting your approval" while a change of its instructions waits,
 * then whatever else the gateway said.
 */
export function statusSummary(status: LifecycleStatus): string {
  const pending = status.instructions === "pending";
  let reason = status.reason ?? "";
  if (pending) {
    for (const sentence of PENDING_CHANGE_SENTENCES) reason = reason.replace(sentence, "");
    reason = reason.replace(/\s+/g, " ").trim();
  }
  const change = pending ? " · change awaiting your approval" : "";
  return `${stateText(status)}${change}${reason ? ` — ${oneLine(reason, 200)}` : ""}`;
}

function oneLine(text: string, max: number): string {
  return text.replace(/[\x00-\x1f]/g, " ").slice(0, max);
}

/**
 * One watch's status line: its label, state, firings so far, the reason the
 * gateway gave and, while it waits for approval, where the owner approves it.
 * `timeOf` formats the latest firing's time.
 */
export function statusLine(
  watchId: string,
  status: LifecycleStatus,
  portalOrigin: string | null,
  timeOf: (at: number) => string,
): string {
  const label = oneLine(status.label || watchId, 120);
  const firings =
    status.firings && status.lastFiredAt
      ? ` · fired ${status.firings === 1 ? "once" : `${status.firings} times`}, last at ${timeOf(status.lastFiredAt)}`
      : "";
  let link = "";
  if (portalOrigin && status.state === "awaiting_approval") {
    const approval = status.approvalId ? `/approvals/${encodeURIComponent(status.approvalId)}` : "";
    link = ` — Open ${portalOrigin}/portal/watches${approval}`;
  } else if (portalOrigin && status.instructions === "pending") {
    link = ` — Review ${portalOrigin}/portal/watches/${encodeURIComponent(watchId)}/instructions`;
  }
  const [state, reason] = splitSummary(statusSummary(status));
  return `Omnesis: ${label} · ${state}${firings}${reason}${link}`;
}

/** A summary's state and its reason, which the firings count goes between. */
function splitSummary(summary: string): [string, string] {
  const at = summary.indexOf(" — ");
  return at < 0 ? [summary, ""] : [summary.slice(0, at), summary.slice(at)];
}

/**
 * The Answer task a session's `get_answer_status` call collected: the task it
 * named, when the call came back with the outcome rather than an error or
 * word that generation or owner approval is still pending. Null for any other call.
 */
export function collectedAnswerTask(
  tool: string,
  input: Record<string, unknown>,
  result: unknown,
  isError: boolean,
): string | null {
  if (tool !== ANSWER_STATUS_TOOL || isError) return null;
  const taskId = input["taskId"];
  if (!nonEmptyString(taskId)) return null;
  if (isRecord(result) && result["isError"] === true) return null;
  // Claude Code may expose the structured reply as a JSON string in
  // tool.call. A pending check must leave the eventual decision wake intact.
  const blocks = typeof result === "string" ? [result] : texts(result);
  let reply: unknown = isRecord(result) ? (result["structuredContent"] ?? result) : undefined;
  if ((!isRecord(reply) || !("status" in reply)) && blocks.length === 1) {
    try {
      reply = JSON.parse(blocks[0]!);
    } catch {
      // Older hosts expose only the gateway's human-readable answer.
    }
  }
  if (isRecord(reply) && reply["isError"] === true) return null;
  if (isRecord(reply) && "status" in reply) {
    if (reply["taskId"] !== undefined && reply["taskId"] !== taskId) return null;
    const status = reply["status"];
    return status === "released" || status === "released_with_reductions" || status === "denied"
      ? taskId
      : null;
  }
  if (!blocks.some(nonEmptyString)) return null;
  const waiting = blocks.some(
    (text) =>
      text.startsWith("Omnesis requires user approval") ||
      text.startsWith("Omnesis is still preparing this answer"),
  );
  return waiting ? null : taskId;
}

/**
 * The session collected an Answer itself: a queued notice that the owner
 * decided it is dropped, and one that arrives later is not queued.
 */
export function markAnswerCollected(
  state: SessionDelivery,
  taskId: string,
  now: number,
): SessionDelivery {
  const marker = `${COLLECTED_ANSWER_PREFIX}${taskId}`;
  const queued = state.pending
    .filter((entry) => entry.answerTaskId === taskId)
    .map((entry) => entry.firingId);
  if (queued.length === 0 && state.announced.includes(marker)) return state;
  return markAnnounced(state, [...queued, marker], now);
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
  if (firing.answerTaskId)
    return `The owner ${firing.decision} the held Omnesis answer about watch ${labelText(firing)}; call get_answer_status taskId=${firing.answerTaskId} to read the outcome.`;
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
