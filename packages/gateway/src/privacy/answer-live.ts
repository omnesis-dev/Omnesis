// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What an answer's agent turn is doing, as it happens.
 *
 * A turn can run for minutes, and its transcript is stored only when it ends
 * (`persistGenerationAudit`). Until then the owner's audit view could say an
 * answer was being drafted and nothing of how. This holds each running
 * answer's transcript in memory, keyed by its task, so that view can show the
 * searches and reads as they are made.
 *
 * The transcript is read from the turn's session rather than copied out of
 * it: the session is the transcript, and a copy would have to be kept in step
 * with every event. Reading costs something, so it happens only when someone
 * looks: on a read, or for an open stream at most once per `emitMs`. A turn
 * nobody watches costs one flag write per event.
 *
 * Each message goes through the projection the stored trace goes through and
 * then the one the audit view applies to a stored trace, so what is shown
 * live is what the stored transcript will show. A message is projected again
 * only when it changed, which keeps a long turn's cost proportional to what
 * is new.
 *
 * Memory only, and gone the moment the answer's trace is stored or the answer
 * fails: from then on the exchange itself carries the transcript.
 */

import {
  MAX_ANSWER_PARENT_TRACE_PARTS,
  sanitizeAnswerTraceMessages,
} from "../agent/answer-trace.js";
import { sanitizePresentedTraceMessages } from "./presentation.js";
import type { ChatMessage } from "@omnesis/agent";
import type {
  PrivacyLiveAnswerMessages,
  PrivacyLiveAnswerTranscript,
} from "@omnesis/types/privacy";

/** The running turn, as the store reads it. */
export interface LiveAnswerSource {
  readonly provider: string;
  readonly model: string;
  /** The turn's messages so far, the one being written included. */
  read(): ReadonlyArray<ChatMessage>;
}

/** How a turn tells the store what happened; given to the answer agent. */
export interface LiveAnswerObserver {
  /** The turn reached its model. */
  begin(source: LiveAnswerSource): void;
  /** The turn's messages changed. */
  changed(): void;
  /** The turn is over: its messages are read one last time and the source let go. */
  end(): void;
}

export type LiveAnswerSignal =
  | { kind: "begin"; provider: string; model: string }
  | ({ kind: "messages" } & PrivacyLiveAnswerMessages)
  | { kind: "done"; finishedAt: number };

export type LiveAnswerListener = (signal: LiveAnswerSignal) => void;

export interface LiveAnswerLimits {
  /** Answers held at once; the oldest is ended to make room. */
  maxHeld: number;
  /** Open live streams across every answer. */
  maxListeners: number;
  /** The least time between two reads of a turn for its open streams. */
  emitMs: number;
}

export const LIVE_ANSWER_LIMITS: LiveAnswerLimits = {
  maxHeld: 64,
  maxListeners: 16,
  emitMs: 200,
};

interface Projected {
  /** What the message looked like when it was projected. */
  print: string;
  parts: unknown[];
}

interface Held {
  doc: PrivacyLiveAnswerTranscript;
  source: LiveAnswerSource | null;
  /** The turn changed since it was last read. */
  dirty: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** Projections by position in the turn's own messages. */
  projected: (Projected | undefined)[];
  /** One key per shown message, to tell which changed. */
  keys: string[];
  listeners: Set<LiveAnswerListener>;
}

export class LiveAnswerTranscripts {
  private readonly held = new Map<string, Held>();
  private listenerCount = 0;
  private readonly limits: LiveAnswerLimits;

  constructor(
    private readonly now: () => number = Date.now,
    limits: Partial<LiveAnswerLimits> = {},
  ) {
    this.limits = { ...LIVE_ANSWER_LIMITS, ...limits };
  }

  /** Begin holding the answer of `taskId`, replacing any earlier turn of it. */
  start(taskId: string): LiveAnswerObserver {
    const existing = this.held.get(taskId);
    if (existing) this.end(taskId, existing);
    const held: Held = {
      doc: {
        taskId,
        state: "running",
        startedAt: this.now(),
        finishedAt: null,
        provider: null,
        model: null,
        messages: [],
        omittedParts: 0,
      },
      source: null,
      dirty: false,
      timer: null,
      projected: [],
      keys: [],
      listeners: new Set(),
    };
    this.held.set(taskId, held);
    while (this.held.size > this.limits.maxHeld) {
      const [oldestId, oldest] = this.held.entries().next().value!;
      this.end(oldestId, oldest);
    }
    const current = (): boolean => this.held.get(taskId) === held;
    return {
      begin: (source) => {
        if (!current()) return;
        held.source = source;
        held.doc.provider = source.provider;
        held.doc.model = source.model;
        this.emit(held, { kind: "begin", provider: source.provider, model: source.model });
        this.touch(held);
      },
      changed: () => {
        if (current()) this.touch(held);
      },
      end: () => {
        if (!current()) return;
        this.refresh(held);
        held.source = null;
      },
    };
  }

  /** The answer's trace is stored, or the answer failed: tell every stream, and forget it. */
  finish(taskId: string): void {
    const held = this.held.get(taskId);
    if (held) this.end(taskId, held);
  }

  /** The transcript held for `taskId`, or null. A copy: later messages do not change it. */
  read(taskId: string): PrivacyLiveAnswerTranscript | null {
    const held = this.held.get(taskId);
    if (!held) return null;
    this.refresh(held);
    return { ...held.doc, messages: [...held.doc.messages] };
  }

  /** Whether another live stream may open. */
  hasRoom(): boolean {
    return this.listenerCount < this.limits.maxListeners;
  }

  /**
   * Hear an answer's transcript change and end. Null when nothing is held for
   * `taskId` or every stream slot is taken.
   */
  subscribe(taskId: string, listener: LiveAnswerListener): (() => void) | null {
    const held = this.held.get(taskId);
    if (!held || !this.hasRoom()) return null;
    held.listeners.add(listener);
    this.listenerCount += 1;
    if (held.dirty) this.schedule(held);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      if (held.listeners.delete(listener)) this.listenerCount -= 1;
    };
  }

  private touch(held: Held): void {
    held.dirty = true;
    if (held.listeners.size > 0) this.schedule(held);
  }

  private schedule(held: Held): void {
    if (held.timer !== null) return;
    held.timer = setTimeout(() => {
      held.timer = null;
      this.refresh(held);
    }, this.limits.emitMs);
    held.timer.unref?.();
  }

  /** Read the turn if it changed, and tell open streams what is different. */
  private refresh(held: Held): void {
    if (held.timer !== null) {
      clearTimeout(held.timer);
      held.timer = null;
    }
    if (!held.dirty || !held.source) return;
    held.dirty = false;
    const raw = held.source.read();
    const projected: (Projected | undefined)[] = [];
    const messages: unknown[] = [];
    const keys: string[] = [];
    let retained = 0;
    let omitted = 0;
    raw.forEach((message, index) => {
      const observable = message.parts.reduce(
        (count, part) => count + (part.kind === "thinking" ? 0 : 1),
        0,
      );
      if (observable === 0) return;
      const room = MAX_ANSWER_PARENT_TRACE_PARTS - retained;
      if (room <= 0) {
        omitted += observable;
        return;
      }
      const print = fingerprint(message);
      const before = held.projected[index];
      const entry = before?.print === print ? before : { print, parts: project(message) };
      projected[index] = entry;
      const parts = entry.parts.length > room ? entry.parts.slice(0, room) : entry.parts;
      retained += parts.length;
      omitted += Math.max(0, observable - parts.length);
      if (parts.length === 0) return;
      messages.push({ role: message.role, parts });
      keys.push(`${index}|${print}|${parts.length}`);
    });
    let from = 0;
    while (from < keys.length && from < held.keys.length && keys[from] === held.keys[from]) {
      from += 1;
    }
    const unchanged =
      from === keys.length && keys.length === held.keys.length && omitted === held.doc.omittedParts;
    held.projected = projected;
    held.keys = keys;
    held.doc.messages = messages;
    held.doc.omittedParts = omitted;
    if (unchanged) return;
    this.emit(held, {
      kind: "messages",
      from,
      messages: messages.slice(from),
      omittedParts: omitted,
    });
  }

  /** Mark a held answer done, tell its streams so they end, and forget it. */
  private end(taskId: string, held: Held): void {
    this.refresh(held);
    if (held.timer !== null) {
      clearTimeout(held.timer);
      held.timer = null;
    }
    held.source = null;
    held.doc.state = "done";
    held.doc.finishedAt = this.now();
    this.emit(held, { kind: "done", finishedAt: held.doc.finishedAt });
    this.listenerCount -= held.listeners.size;
    held.listeners.clear();
    if (this.held.get(taskId) === held) this.held.delete(taskId);
  }

  private emit(held: Held, signal: LiveAnswerSignal): void {
    for (const listener of [...held.listeners]) {
      try {
        listener(signal);
      } catch {
        // A listener that failed is its stream's to close.
      }
    }
  }
}

/**
 * A message's parts only ever gain a part or, for the text being written,
 * characters; so its part count and text length say whether it changed.
 */
function fingerprint(message: ChatMessage): string {
  let text = 0;
  for (const part of message.parts) {
    if (part.kind === "text") text += part.text.length;
  }
  return `${message.role}|${message.parts.length}|${text}`;
}

/** One message's observable parts, as the audit view shows a stored trace's. */
function project(message: ChatMessage): unknown[] {
  const { messages } = sanitizePresentedTraceMessages(sanitizeAnswerTraceMessages([message]));
  for (const presented of messages) {
    const parts = (presented as { parts?: unknown }).parts;
    if (Array.isArray(parts)) return parts;
  }
  return [];
}
