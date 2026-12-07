// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a connected app's watch request is compiling, as it happens.
 *
 * A compile runs for minutes, and its transcript is written to the ledger
 * only once it settles (`compile-run.ts`). Until then the owner could see that
 * a request was compiling and nothing of what the compiler was doing. This
 * keeps the compile's agent events in memory while it runs, keyed by the
 * watch id the request will keep, so the watch's own page can show the
 * transcript growing and turn into the watch once it is one.
 *
 * Memory only, and bounded on every axis: entries per compile, bytes per
 * compile, compiles held, and how long a finished one is kept. Nothing here
 * survives a restart, and nothing needs to: a compile does not survive one
 * either, and a finished compile's full transcript is the ledger's.
 *
 * The entries are the agent events as the ledger's transcript keeps them, so
 * a client renders them with the viewer it already has, with the streamed
 * text of one message coalesced into one entry that grows. Each also carries
 * a short display text for a client without that viewer.
 */

import type { AgentEvent } from "@omnesis/core";

/** How a compile observer is told what happened; given to the compile port. */
export interface CompileObserver {
  /** The ledger run the compile will be stored under, null when nothing records it. */
  begin(runId: string | null): void;
  /** One agent event of the compile, in order. */
  event(event: AgentEvent): void;
  /** How the compile itself ended, before anything is installed. */
  settled(outcome: LiveCompileOutcome): void;
}

export type LiveCompileOutcome = "compiled" | "refused" | "failed" | "timed_out" | "error";

export type LiveCompileEntryKind =
  "request" | "feedback" | "reply" | "thinking" | "tool_call" | "tool_result" | "error";

export interface LiveCompileEntry {
  readonly seq: number;
  /** When the entry began, epoch ms. */
  readonly at: number;
  /** The agent event type, as the stored transcript keeps it. */
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly kind: LiveCompileEntryKind;
  /** A short display text. */
  readonly text: string;
}

export interface LiveCompileDocument {
  watchId: string;
  runId: string | null;
  state: "compiling" | "done";
  /** How the compile ended; null while it runs, or when it never ran a model. */
  outcome: LiveCompileOutcome | null;
  /** The watch's status once it is done, as the owner's watch read reports it. */
  watchStatus: string | null;
  startedAt: number;
  finishedAt: number | null;
  /** Whether older entries were dropped to stay within the bounds. */
  truncated: boolean;
  entries: LiveCompileEntry[];
}

export type LiveCompileSignal =
  | { kind: "entry"; entry: LiveCompileEntry }
  | {
      kind: "done";
      done: Pick<LiveCompileDocument, "outcome" | "watchStatus" | "finishedAt" | "runId">;
    };

export type LiveCompileListener = (signal: LiveCompileSignal) => void;

export interface LiveCompileLimits {
  /** Entries kept per compile; the first (the request) is always kept. */
  maxEntries: number;
  /** Approximate serialized bytes kept per compile. */
  maxBytes: number;
  /** Display text length per entry. */
  maxTextChars: number;
  /** A single entry's payload larger than this is replaced by a notice. */
  maxPayloadBytes: number;
  /** Compiles held at once, finished ones dropped first. */
  maxCompiles: number;
  /** How long a finished compile stays readable. */
  retainMs: number;
  /** Open live streams across every compile. */
  maxListeners: number;
}

export const LIVE_COMPILE_LIMITS: LiveCompileLimits = {
  maxEntries: 400,
  maxBytes: 1_000_000,
  maxTextChars: 4_000,
  maxPayloadBytes: 16_000,
  maxCompiles: 20,
  retainMs: 15 * 60_000,
  maxListeners: 16,
};

interface Held {
  doc: LiveCompileDocument;
  bytes: number[];
  totalBytes: number;
  nextSeq: number;
  /** The entry the streamed text of the current message grows, by message and kind. */
  growing: { key: string; index: number } | null;
  /** Tool names by call id, for the result's display text. */
  tools: Map<string, string>;
  sawUserMessage: boolean;
  listeners: Set<LiveCompileListener>;
}

export class LiveCompileTranscripts {
  private readonly held = new Map<string, Held>();
  private listenerCount = 0;
  private readonly limits: LiveCompileLimits;

  constructor(
    private readonly now: () => number = Date.now,
    limits: Partial<LiveCompileLimits> = {},
  ) {
    this.limits = { ...LIVE_COMPILE_LIMITS, ...limits };
  }

  /** Begin holding a compile for `watchId`, replacing any earlier one; the observer feeds it. */
  start(watchId: string): CompileObserver {
    this.prune();
    const existing = this.held.get(watchId);
    if (existing) this.close(existing);
    const held: Held = {
      doc: {
        watchId,
        runId: null,
        state: "compiling",
        outcome: null,
        watchStatus: null,
        startedAt: this.now(),
        finishedAt: null,
        truncated: false,
        entries: [],
      },
      bytes: [],
      totalBytes: 0,
      nextSeq: 1,
      growing: null,
      tools: new Map(),
      sawUserMessage: false,
      listeners: new Set(),
    };
    this.held.set(watchId, held);
    this.evict();
    return {
      begin: (runId) => {
        if (this.held.get(watchId) === held) held.doc.runId = runId;
      },
      event: (event) => {
        if (this.held.get(watchId) === held && held.doc.state === "compiling") {
          this.record(held, event);
        }
      },
      settled: (outcome) => {
        if (this.held.get(watchId) === held && held.doc.outcome === null) {
          held.doc.outcome = outcome;
        }
      },
    };
  }

  /**
   * The request behind `watchId` is settled: compiled and installed, or not.
   * Tells every live stream, which then ends.
   */
  finish(watchId: string, watchStatus: string | null): void {
    const held = this.held.get(watchId);
    if (!held || held.doc.state === "done") return;
    held.doc.state = "done";
    held.doc.watchStatus = watchStatus;
    held.doc.finishedAt = this.now();
    held.growing = null;
    const { outcome, finishedAt, runId } = held.doc;
    this.emit(held, { kind: "done", done: { outcome, watchStatus, finishedAt, runId } });
    this.close(held);
  }

  /** The compile held for `watchId`, or null. A copy: later entries do not change it. */
  read(watchId: string): LiveCompileDocument | null {
    this.prune();
    const held = this.held.get(watchId);
    if (!held) return null;
    return { ...held.doc, entries: [...held.doc.entries] };
  }

  /** Whether another live stream may open. */
  hasRoom(): boolean {
    return this.listenerCount < this.limits.maxListeners;
  }

  /**
   * Hear a compile's new entries and its end. Null when nothing is held for
   * `watchId`, when it is already done (read it instead), or when every
   * stream slot is taken.
   */
  subscribe(watchId: string, listener: LiveCompileListener): (() => void) | null {
    const held = this.held.get(watchId);
    if (!held || held.doc.state === "done" || !this.hasRoom()) return null;
    held.listeners.add(listener);
    this.listenerCount += 1;
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      if (held.listeners.delete(listener)) this.listenerCount -= 1;
    };
  }

  private record(held: Held, event: AgentEvent): void {
    switch (event.type) {
      case "agent.user.message": {
        held.growing = null;
        const kind = held.sawUserMessage ? "feedback" : "request";
        held.sawUserMessage = true;
        this.append(held, event, kind, event.payload.text);
        return;
      }
      case "agent.text.delta":
      case "agent.thinking.delta": {
        const kind = event.type === "agent.text.delta" ? "reply" : "thinking";
        const key = `${kind}:${event.payload.messageId}`;
        const growing =
          held.growing?.key === key ? held.doc.entries[held.growing.index] : undefined;
        if (growing) {
          const delta = `${String(growing.payload["delta"] ?? "")}${event.payload.delta}`;
          this.replace(held, held.growing!.index, { ...event.payload, delta }, delta);
          return;
        }
        held.growing = { key, index: this.append(held, event, kind, event.payload.delta) };
        return;
      }
      case "agent.tool.start": {
        held.growing = null;
        held.tools.set(event.payload.toolCallId, event.payload.tool);
        const args = event.payload.argsSummary ?? compactJson(event.payload.args);
        this.append(held, event, "tool_call", `${event.payload.tool} ${args}`.trim());
        return;
      }
      case "agent.tool.result": {
        held.growing = null;
        const tool = held.tools.get(event.payload.toolCallId);
        const summary = toolResultText(event.payload.result);
        this.append(held, event, "tool_result", tool ? `${tool}: ${summary}` : summary);
        return;
      }
      case "agent.error":
        held.growing = null;
        this.append(held, event, "error", event.payload.message);
        return;
      default:
        return;
    }
  }

  /** Add an entry; its index. */
  private append(held: Held, event: AgentEvent, kind: LiveCompileEntryKind, text: string): number {
    const entry: LiveCompileEntry = {
      seq: held.nextSeq++,
      at: this.now(),
      type: event.type,
      payload: this.boundedPayload(event.payload as Record<string, unknown>),
      kind,
      // A prompt ends with the request and the diagnostics handed back, after
      // a long fixed preamble: a long one keeps its end.
      text:
        kind === "request" || kind === "feedback"
          ? clipStart(text, this.limits.maxTextChars)
          : this.clip(text),
    };
    held.doc.entries.push(entry);
    const size = entrySize(entry);
    held.bytes.push(size);
    held.totalBytes += size;
    this.trim(held);
    this.emit(held, { kind: "entry", entry });
    return held.doc.entries.length - 1;
  }

  private replace(held: Held, index: number, payload: Record<string, unknown>, text: string): void {
    const previous = held.doc.entries[index]!;
    const entry: LiveCompileEntry = {
      ...previous,
      payload: this.boundedPayload(payload),
      text: this.clip(text),
    };
    held.doc.entries[index] = entry;
    const size = entrySize(entry);
    held.totalBytes += size - held.bytes[index]!;
    held.bytes[index] = size;
    this.trim(held);
    this.emit(held, { kind: "entry", entry });
  }

  /**
   * Drop the oldest entries after the first (the request) until the compile
   * is within its bounds. The newest entry, the one a growing reply writes,
   * is never dropped.
   */
  private trim(held: Held): void {
    const { entries } = held.doc;
    let dropped = 0;
    while (
      entries.length > 2 &&
      (entries.length > this.limits.maxEntries || held.totalBytes > this.limits.maxBytes)
    ) {
      entries.splice(1, 1);
      held.totalBytes -= held.bytes.splice(1, 1)[0]!;
      dropped += 1;
      held.doc.truncated = true;
    }
    if (dropped > 0 && held.growing) {
      const index = held.growing.index - dropped;
      held.growing = index >= 1 ? { key: held.growing.key, index } : null;
    }
  }

  private boundedPayload(payload: Record<string, unknown>): Record<string, unknown> {
    const size = compactJsonLength(payload);
    if (size <= this.limits.maxPayloadBytes) return payload;
    if ("delta" in payload && typeof payload["delta"] === "string") {
      return { ...payload, delta: this.clip(payload["delta"], this.limits.maxPayloadBytes / 2) };
    }
    if ("text" in payload && typeof payload["text"] === "string") {
      return { ...payload, text: clipStart(payload["text"], this.limits.maxPayloadBytes / 2) };
    }
    if ("result" in payload) {
      return {
        ...payload,
        result: {
          kind: "error",
          code: "too_large_to_show_live",
          message: "Too large to show while compiling; the stored transcript has it in full.",
        },
      };
    }
    return { ...payload, args: { omitted: "Too large to show while compiling." } };
  }

  private clip(text: string, max: number = this.limits.maxTextChars): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
  }

  private emit(held: Held, signal: LiveCompileSignal): void {
    for (const listener of [...held.listeners]) {
      try {
        listener(signal);
      } catch {
        // A listener that failed is its stream's to close.
      }
    }
  }

  private close(held: Held): void {
    this.listenerCount -= held.listeners.size;
    held.listeners.clear();
  }

  /** Forget finished compiles past their retention. */
  private prune(): void {
    const cutoff = this.now() - this.limits.retainMs;
    for (const [watchId, held] of this.held) {
      if (held.doc.finishedAt !== null && held.doc.finishedAt < cutoff) {
        this.close(held);
        this.held.delete(watchId);
      }
    }
  }

  /** Keep at most `maxCompiles`, dropping the oldest finished, then the oldest. */
  private evict(): void {
    while (this.held.size > this.limits.maxCompiles) {
      const ordered = [...this.held.entries()].sort(
        ([, a], [, b]) =>
          Number(a.doc.state === "compiling") - Number(b.doc.state === "compiling") ||
          a.doc.startedAt - b.doc.startedAt,
      );
      const [watchId, held] = ordered[0]!;
      this.close(held);
      this.held.delete(watchId);
    }
  }
}

/** The end of a long text, marked as cut at its start. */
function clipStart(text: string, max: number): string {
  return text.length <= max ? text : `…${text.slice(text.length - max + 1)}`;
}

function compactJson(value: unknown): string {
  if (value === undefined) return "";
  try {
    const text = JSON.stringify(value) ?? "";
    return text.length <= 300 ? text : `${text.slice(0, 299)}…`;
  } catch {
    return "";
  }
}

function compactJsonLength(value: unknown): number {
  try {
    return (JSON.stringify(value) ?? "").length;
  } catch {
    return 0;
  }
}

function entrySize(entry: LiveCompileEntry): number {
  return compactJsonLength(entry.payload) + entry.text.length + 64;
}

/** A tool result in a few words: the error, how many results, or what it was. */
export function toolResultText(result: unknown): string {
  if (typeof result !== "object" || result === null) return "done";
  const record = result as Record<string, unknown>;
  if (record["kind"] === "error") return `error: ${String(record["message"] ?? record["code"])}`;
  for (const [field, noun] of [
    ["results", "result"],
    ["rows", "row"],
    ["people", "person"],
    ["documents", "document"],
    ["items", "item"],
  ] as const) {
    const list = record[field];
    if (Array.isArray(list)) {
      return `${list.length} ${list.length === 1 ? noun : noun === "person" ? "people" : `${noun}s`}`;
    }
  }
  if (typeof record["title"] === "string") return record["title"];
  return typeof record["kind"] === "string" ? record["kind"] : "done";
}
