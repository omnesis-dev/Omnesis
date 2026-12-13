#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Holds the MCP Events push streams (`events/stream`) of a Claude Code
 * session's Omnesis watches, for the plugin's hooks module.
 *
 * Started by the module with Node or Bun and no dependencies. It reads its
 * configuration as JSON on standard input — `{ url, streams: [{ watchId,
 * ticket, cursor }] }` — and holds one stream per watch, each opened with
 * that watch's delivery ticket. It writes one JSON object per line on
 * standard output:
 *
 * - `{"type":"event","watchId","firingId","label","cursor","test"}` for a
 *   firing;
 * - `{"type":"lifecycle","watchId","state","eventId","label","reason",
 *   "approvalId","refusalAnswerTaskId","instructions","cursor"}` when the
 *   watch's lifecycle moved (compiling, approval, pause, an instruction
 *   change, its end); optional fields are left out when absent;
 * - `{"type":"answer","watchId","eventId","taskId","decision","cursor"}` when
 *   the owner approved or denied an Answer about one of the watch's firings
 *   that was held for approval;
 * - `{"type":"cursor","watchId","cursor"}` when the position to resume from
 *   moved without a firing (null: start again at the log's head);
 * - `{"type":"stopped","watchId","reason"}` when the gateway refuses the
 *   ticket for good or says its watch has ended (`not found`, on opening or
 *   in the stream's end), which ends that stream; a refusal while access is
 *   held (`forbidden`) is waited out instead;
 * - `{"type":"log","message"}` for what is worth a debug line.
 *
 * A stream that drops, ends or stays silent for three heartbeats is reopened
 * from the last cursor it read, after a backoff with jitter that grows with
 * each failure in a row. It exits once every stream has stopped.
 */

import { pathToFileURL } from "node:url";
import { canonicalResource } from "./resource-url.mjs";

export const EVENT = "omnesis.watch.fired";
export const ANSWER_DECIDED_EVENT = "omnesis.answer.decided";
export const PROTOCOL_VERSION = "2026-07-28";
const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const USER_AGENT = "omnesis-watches-plugin/1";

/** The heartbeat interval asked for; the gateway may clamp it. */
export const REQUESTED_HEARTBEAT_MS = 30_000;
/** Silence for this many heartbeats reopens a stream. */
const SILENT_HEARTBEATS = 3;
/** How long to wait after the gateway refuses the stream while its access is held. */
export const REFUSED_WAIT_MS = 5 * 60_000;
/** A cursor a heartbeat carries is reported at most this often. */
const HEARTBEAT_CURSOR_EVERY_MS = 10 * 60_000;

const FORBIDDEN = -32024;
const NOT_FOUND = -32023;
const INVALID_PARAMS = -32602;

/** Reasons a stream stops for good, by the HTTP status the gateway answered. */
const STOPPING_STATUS = new Map([
  [401, "ticket_refused"],
  [403, "watches_off"],
  [404, "no_push_streams"],
]);

/**
 * How long to wait before reopening, after `failures` failures in a row:
 * one second doubled each time up to a minute, less up to half at random.
 */
export function backoffMs(failures, random = Math.random) {
  const ceiling = Math.min(60_000, 1_000 * 2 ** Math.max(0, failures - 1));
  return Math.round(ceiling * (0.5 + random() / 2));
}

/** Reads server-sent events into JSON-RPC messages, frame by frame. */
export class SseReader {
  #buffer = "";

  /** The messages the text completes; a partial frame waits for the rest. */
  push(text) {
    // The network may split a CRLF boundary between two chunks.
    if (this.#buffer.endsWith("\r") && text.startsWith("\n")) {
      this.#buffer = this.#buffer.slice(0, -1);
    }
    this.#buffer += text.replace(/\r\n/g, "\n");
    const messages = [];
    let boundary = this.#buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = this.#buffer.slice(0, boundary);
      this.#buffer = this.#buffer.slice(boundary + 2);
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data.length > 0) {
        try {
          messages.push(JSON.parse(data));
        } catch {
          // A frame that is not JSON carries nothing for a stream.
        }
      }
      boundary = this.#buffer.indexOf("\n\n");
    }
    return messages;
  }
}

function requestBody(stream) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "events/stream",
    params: {
      name: EVENT,
      includeLifecycle: true,
      includeAnswers: true,
      arguments: { watchId: stream.watchId },
      ...(stream.cursor ? { cursor: stream.cursor } : {}),
      heartbeatMs: REQUESTED_HEARTBEAT_MS,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "omnesis-watches-plugin", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": { extensions: { [EVENTS_EXTENSION]: {} } },
      },
    },
  });
}

function requestHeaders(stream) {
  return {
    Authorization: `Bearer ${stream.ticket}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": USER_AGENT,
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": "events/stream",
    "Mcp-Name": EVENT,
  };
}

/**
 * One attempt at a stream: open it and read it until it ends. Resolves what
 * happened — `{ outcome: "stopped", reason }` for good, `{ outcome:
 * "retry", connected }` otherwise — and keeps `stream.cursor` at the last
 * position read.
 */
export async function readStreamOnce({ url, stream, emit, fetchImpl, signal, now }) {
  const abort = new AbortController();
  const onAbort = () => abort.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  let silence;
  let connected = false;
  try {
    const response = await fetchImpl(url, {
      redirect: "error",
      method: "POST",
      headers: requestHeaders(stream),
      body: requestBody(stream),
      signal: abort.signal,
    });
    const stopping = STOPPING_STATUS.get(response.status);
    if (stopping) {
      await response.body?.cancel?.().catch(() => {});
      return { outcome: "stopped", reason: stopping };
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      emit({ type: "log", message: `${stream.watchId}: HTTP ${response.status}` });
      return { outcome: "retry", connected };
    }
    const handle = (message) => handleMessage({ message, stream, emit, now });
    if (!response.headers.get("content-type")?.includes("text/event-stream")) {
      const settled = handle(JSON.parse(await response.text()));
      return settled ?? { outcome: "retry", connected };
    }
    let heartbeatMs = REQUESTED_HEARTBEAT_MS;
    const arm = () => {
      clearTimeout(silence);
      silence = setTimeout(() => abort.abort(), heartbeatMs * SILENT_HEARTBEATS);
    };
    arm();
    const reader = new SseReader();
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      arm();
      for (const message of reader.push(decoder.decode(chunk, { stream: true }))) {
        if (message?.method === "notifications/events/active") {
          connected = true;
          const asked = message.params?.heartbeatMs;
          if (Number.isInteger(asked) && asked > 0) heartbeatMs = asked;
          arm();
        }
        const settled = handle(message);
        if (settled) return { ...settled, connected };
      }
    }
    return { outcome: "retry", connected };
  } catch (error) {
    if (!signal?.aborted) {
      emit({ type: "log", message: `${stream.watchId}: ${error?.name ?? "Error"}` });
    }
    return { outcome: "retry", connected };
  } finally {
    clearTimeout(silence);
    signal?.removeEventListener("abort", onAbort);
    abort.abort();
  }
}

/** One message of a stream; returns how the attempt ends, or nothing to read on. */
function handleMessage({ message, stream, emit, now }) {
  if (!message || typeof message !== "object") return undefined;
  const params = message.params ?? {};
  switch (message.method) {
    case "notifications/events/active":
      if (typeof params.cursor === "string") moveCursor(stream, params.cursor, emit, now, true);
      if (params.truncated === true) {
        emit({ type: "log", message: `${stream.watchId}: older firings are no longer kept` });
      }
      return undefined;
    case "notifications/events/event": {
      const data = params.data ?? {};
      if (
        params.name === "omnesis.watch.lifecycle" &&
        typeof params.cursor === "string" &&
        typeof data.state === "string" &&
        typeof params.eventId === "string"
      ) {
        stream.cursor = params.cursor;
        stream.reportedAt = now();
        emit({
          type: "lifecycle",
          watchId: typeof data.watchId === "string" ? data.watchId : stream.watchId,
          state: data.state,
          eventId: params.eventId,
          label: typeof data.label === "string" ? data.label : "",
          ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
          ...(typeof data.approvalId === "string" ? { approvalId: data.approvalId } : {}),
          ...(typeof data.refusalAnswerTaskId === "string"
            ? { refusalAnswerTaskId: data.refusalAnswerTaskId }
            : {}),
          ...(typeof data.instructions === "string" ? { instructions: data.instructions } : {}),
          cursor: params.cursor,
        });
        return ["refused", "denied", "ended"].includes(data.state)
          ? { outcome: "stopped", reason: data.state }
          : undefined;
      }
      if (params.name === ANSWER_DECIDED_EVENT) {
        if (
          typeof params.cursor !== "string" ||
          typeof params.eventId !== "string" ||
          typeof data.taskId !== "string" ||
          (data.decision !== "approved" && data.decision !== "denied")
        ) {
          return undefined;
        }
        stream.cursor = params.cursor;
        stream.reportedAt = now();
        emit({
          type: "answer",
          watchId: typeof data.watchId === "string" ? data.watchId : stream.watchId,
          eventId: params.eventId,
          taskId: data.taskId,
          decision: data.decision,
          cursor: params.cursor,
        });
        return undefined;
      }
      if (typeof params.cursor !== "string" || typeof data.firingId !== "string") return undefined;
      stream.cursor = params.cursor;
      stream.reportedAt = now();
      emit({
        type: "event",
        watchId: typeof data.watchId === "string" ? data.watchId : stream.watchId,
        firingId: data.firingId,
        label: typeof data.label === "string" && data.label ? data.label : (data.condition ?? ""),
        cursor: params.cursor,
        test: data.test === true,
      });
      return undefined;
    }
    case "notifications/events/heartbeat":
      if (typeof params.cursor === "string") moveCursor(stream, params.cursor, emit, now, false);
      return undefined;
    case "notifications/events/terminated":
      // The watch has ended: its ticket is revoked and nothing will come.
      if (params.error?.code === NOT_FOUND) {
        return { outcome: "stopped", reason: "watch_not_found" };
      }
      emit({ type: "log", message: `${stream.watchId}: the gateway ended the stream` });
      return { outcome: "retry" };
    default:
      break;
  }
  if (message.id !== 1) return undefined;
  if (message.error) {
    const code = message.error.code;
    // Refused while the connection, its agent or the watch is held: the
    // ticket still stands and works again once access returns.
    if (code === FORBIDDEN) return { outcome: "retry", refused: true };
    if (code === NOT_FOUND) return { outcome: "stopped", reason: "watch_not_found" };
    if (code === INVALID_PARAMS && stream.cursor) {
      // A cursor the gateway cannot read: start again at the log's head.
      stream.cursor = null;
      emit({ type: "cursor", watchId: stream.watchId, cursor: null });
    }
    emit({ type: "log", message: `${stream.watchId}: error ${code}` });
  }
  return { outcome: "retry" };
}

function moveCursor(stream, cursor, emit, now, always) {
  if (stream.cursor === cursor) return;
  stream.cursor = cursor;
  const at = now();
  if (!always && at - (stream.reportedAt ?? 0) < HEARTBEAT_CURSOR_EVERY_MS) return;
  stream.reportedAt = at;
  emit({ type: "cursor", watchId: stream.watchId, cursor });
}

/**
 * Hold one stream until the gateway refuses its ticket for good or `signal`
 * aborts, reopening it from its last cursor after each drop.
 */
export async function holdStream({
  url,
  stream,
  emit,
  fetchImpl = fetch,
  signal,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random = Math.random,
  now = Date.now,
}) {
  const held = { ...stream, reportedAt: 0 };
  let failures = 0;
  while (!signal?.aborted) {
    const result = await readStreamOnce({ url, stream: held, emit, fetchImpl, signal, now });
    if (result.outcome === "stopped") {
      emit({ type: "stopped", watchId: held.watchId, reason: result.reason });
      return result.reason;
    }
    failures = result.connected ? 1 : failures + 1;
    if (signal?.aborted) break;
    await sleep(result.refused ? REFUSED_WAIT_MS : backoffMs(failures, random));
  }
  return "aborted";
}

async function readStdin(input) {
  let text = "";
  for await (const chunk of input) text += chunk;
  return text;
}

/** Read the configuration, hold every stream, and resolve once all have stopped. */
export async function main({ input = process.stdin, output = process.stdout } = {}) {
  const config = JSON.parse(await readStdin(input));
  const emit = (line) => output.write(`${JSON.stringify(line)}\n`);
  if (typeof config?.url !== "string" || !Array.isArray(config.streams)) {
    emit({ type: "log", message: "no configuration" });
    return;
  }
  const resource = canonicalResource(config.url);
  if (!resource) {
    emit({ type: "log", message: "watch delivery held: invalid MCP resource" });
    return;
  }
  await Promise.all(
    config.streams
      .filter((stream) => {
        if (typeof stream?.watchId !== "string" || typeof stream?.ticket !== "string") return false;
        if (canonicalResource(stream.resource) === resource) return true;
        emit({
          type: "log",
          message: "watch delivery held: ticket resource is missing or changed",
        });
        return false;
      })
      .map((stream) => holdStream({ url: config.url, stream, emit })),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (error) => {
      process.stderr.write(`omnesis-events: ${error?.message ?? error}\n`);
      process.exit(1);
    },
  );
}
