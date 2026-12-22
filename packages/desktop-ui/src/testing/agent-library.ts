// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { LibraryApi, type LibraryEvent } from "../library/api.js";
import { StubLibrary, type StubRequest } from "./library-stub.js";

interface Connection {
  /** Where it asked to go on from. */
  readonly after: string | undefined;
  readonly events: LibraryEvent[];
  wake: () => void;
  end: Error | "closed" | undefined;
}

export const testModel = {
  providerId: "replay",
  providerLabel: "Example (API)",
  modelName: "example-1",
  available: true,
  configured: true,
};

// eslint-disable-next-line require-yield -- an open stream on which nothing arrives
async function* silence(signal: AbortSignal): AsyncGenerator<never> {
  if (signal.aborted) return;
  await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
}

/** A library whose agent says what a test sends: its events, and the state it is asked for. */
export class AgentLibrary extends StubLibrary {
  readonly connections: Connection[] = [];
  /** What a session answers beside its identifiers. */
  session: Record<string, unknown> = {};
  controls: Record<string, unknown> = {
    capabilities: { coalescedQueue: true, queueSendNow: true },
  };
  /** Refuses to open the event stream. */
  unreachable: Error | undefined;
  #sequence = 0;
  #messages = 0;
  readonly #events = LibraryApi.prototype.events;

  constructor() {
    super();
    this.on("GET", "/agent/model", testModel);
    this.on("GET", "/agent/conversations", { conversations: [] });
    this.on("POST", "/agent/sessions", ({ body }: StubRequest) => {
      const resumed = (body as { resumeFromId?: string }).resumeFromId;
      return this.answerSession(resumed ?? "c1");
    });
    this.serve("c1");
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the generator has its own `this`
    const library = this;
    LibraryApi.prototype.events = async function* (_method, path, options = {}) {
      // Only conversations are scripted; the library's other streams stay silent.
      if (!path.startsWith("/agent/")) return yield* silence(options.signal ?? this.signal);
      if (library.unreachable) throw library.unreachable;
      const connection: Connection = {
        after: options.headers?.["last-event-id"],
        events: [],
        wake: () => undefined,
        end: undefined,
      };
      library.connections.push(connection);
      options.signal?.addEventListener("abort", () => {
        connection.end = new DOMException("Aborted", "AbortError");
        connection.wake();
      });
      options.onOpen?.();
      while (true) {
        while (connection.events.length > 0) yield connection.events.shift()!;
        if (connection.end === "closed") return;
        if (connection.end) throw connection.end;
        await new Promise<void>((resolve) => (connection.wake = resolve));
      }
    };
  }

  answerSession(id: string): Record<string, unknown> {
    return {
      sessionId: id,
      conversationId: id,
      messages: [],
      busy: false,
      eventCursor: this.#sequence,
      ...this.session,
    };
  }

  /** Answers what an open conversation asks for. */
  serve(id: string): void {
    this.on("GET", `/agent/sessions/${id}/controls`, () => ({ busy: false, ...this.controls }));
    this.on("POST", `/agent/sessions/${id}/submissions`, () => this.controls);
    this.on("POST", `/agent/sessions/${id}/queue/send-now`, () => this.controls);
    this.on("POST", `/agent/sessions/${id}/cancel`, {});
    this.on("POST", `/agent/conversations/${id}/seen`, {});
    this.on("POST", `/agent/sessions/${id}/messages`, () => ({
      messageId: `m${++this.#messages}`,
      userMessageId: `u${this.#messages}`,
    }));
  }

  /** Sends one event of a conversation to every page that follows it. */
  emit(type: string, payload: Record<string, unknown> = {}, session = "c1"): void {
    const id = String(++this.#sequence);
    const data = JSON.stringify({ type, payload: { sessionId: session, ...payload } });
    for (const connection of this.connections) {
      if (connection.end) continue;
      connection.events.push({ event: type, id, data });
      connection.wake();
    }
  }

  /** Breaks the connection, or ends it as a library does that changes its model. */
  drop(end: Error | "closed" = new Error("The connection was lost.")): void {
    for (const connection of this.connections) {
      connection.end ??= end;
      connection.wake();
    }
  }

  override restore(): void {
    super.restore();
    LibraryApi.prototype.events = this.#events;
  }
}
