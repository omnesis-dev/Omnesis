// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { isAbort, LibraryRefusal, pathPart, query } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { readingAnchor } from "./reading-anchor.js";
import { Transcript } from "./transcript.js";
import type { App } from "../../app/app.js";
import type { Library } from "../../library/library.js";
import type { AgentEvent, StoredMessage } from "./events.js";

const modelInfo = z.looseObject({
  providerId: z.string(),
  providerLabel: z.string(),
  modelName: z.string(),
  available: z.boolean(),
  configured: z.boolean(),
  confidential: z.boolean().nullish(),
});
export type ModelInfo = z.infer<typeof modelInfo>;

const origin = z.looseObject({
  kind: z.string(),
  watch: z.looseObject({ name: z.string(), condition: z.string(), firedAt: z.number() }).nullish(),
  task: z
    .looseObject({
      title: z.string(),
      state: z.string(),
      due: z.string().nullish(),
      sourceCount: z.number().nullish(),
    })
    .nullish(),
  briefs: z.array(z.looseObject({ messageIndex: z.number() })).nullish(),
});
export type Origin = z.infer<typeof origin>;

const storedMessages = z.array(
  z.looseObject({ role: z.string(), parts: z.array(z.looseObject({ kind: z.string() })) }),
);

const transcriptPage = z.looseObject({
  messages: storedMessages,
  messageCount: z.number().nullish(),
  messagePageInfo: z.looseObject({ nextCursor: z.string().nullish() }).nullish(),
  origin: origin.nullish(),
  terminalFailure: z.looseObject({ code: z.string() }).nullish(),
});
type TranscriptPage = z.infer<typeof transcriptPage>;

const liveSession = transcriptPage.extend({
  sessionId: z.string(),
  conversationId: z.string().nullish(),
  busy: z.boolean().nullish(),
  replayEvents: z.array(z.looseObject({ type: z.string(), payload: z.unknown() })).nullish(),
  eventCursor: z.number().nullish(),
});

const controlsInfo = z.looseObject({
  capabilities: z
    .looseObject({ coalescedQueue: z.boolean().nullish(), queueSendNow: z.boolean().nullish() })
    .nullish(),
  pendingClarification: z
    .looseObject({
      id: z.string(),
      question: z.string(),
      choices: z.array(z.looseObject({ label: z.string(), description: z.string().nullish() })),
    })
    .nullish(),
  queuedMessages: z
    .array(z.looseObject({ id: z.string(), text: z.string(), status: z.string() }))
    .nullish(),
});
export type Controls = z.infer<typeof controlsInfo>;

const PAGE_SIZE = 25;
const MODEL_CHECK_MS = 5_000;
const RECONNECT_MS = 2_000;
const MAX_RETRY_MS = 30_000;
const CONTROLS_MS = 2_000;
const CONTROLS_UNSUPPORTED_MS = 60_000;
const LOOKING_MS = 45_000;
const MAX_QUESTION = 10_000;

/** The last answer about the model of each library, so a new page starts from what is known. */
const knownModels = new WeakMap<Library, ModelInfo>();

/** A question kept until it can be asked, under the identity its turn will have. */
export interface HeldQuestion {
  readonly id: string;
  readonly text: string;
}

const heldQuestion = (text: string | undefined): HeldQuestion | undefined => {
  const question = text?.trim().slice(0, MAX_QUESTION);
  return question ? { id: `sending-${randomUUID()}`, text: question } : undefined;
};

/**
 * One conversation with the library's agent: a new one until its first question is sent, or a
 * stored one that is opened again. It follows the agent's event stream for as long as it shows.
 */
export class Chat extends Model {
  readonly #app: App;
  readonly #library: Library;
  readonly transcript: Transcript;
  readonly #closed = new AbortController();
  /** The place this conversation is shown under, which outlives the arrival of its identifier. */
  readonly key: string;
  #conversation: string | undefined;
  #session: string | undefined;
  #opening: boolean;
  #opensAtAnswer = false;
  #missing = false;
  #model: ModelInfo | undefined;
  #modelFailed = false;
  #origin: Origin | undefined;
  #older: { readonly cursor: string; readonly from: number } | undefined;
  #loadingOlder = false;
  #terminal: "tooLong" | "missing" | "ended" | undefined;
  #failure: string | undefined;
  #interrupted = false;
  #typing = 1;
  #draft: string;
  #research = false;
  /** What was in the composer before an earlier question took its place, while that is edited. */
  #setAside: string | undefined;
  /** Sent by itself as soon as the model is known to answer. */
  #held: HeldQuestion | undefined;
  /** What was sent while no model could answer. It goes out by itself while the composer holds it. */
  #waiting: string | undefined;
  #controls: Controls | undefined;
  #controlsAt = 0;
  #submitting = false;
  #sending = false;
  #stopping = false;
  /** The conversation the library was last told is being looked at. */
  #looking: string | undefined;
  /** Restarts the event stream. */
  #stream = new AbortController();
  #openedAt = Infinity;
  #lastEvent: string | undefined;
  /** Events before this one are part of the messages that were loaded. */
  #cursor = 0;
  /** Events that arrived while the conversation was being created or opened. */
  #early: { readonly id: number; readonly event: AgentEvent }[] = [];

  constructor(app: App, conversation?: string, question?: string) {
    super();
    this.#app = app;
    this.#library = app.library;
    this.#conversation = conversation;
    this.#opening = conversation !== undefined;
    this.#held = heldQuestion(question);
    if (conversation === undefined && !this.#held) {
      this.#held = heldQuestion(this.#list.unsent.held);
      this.#list.unsent.held = undefined;
    }
    this.#model = knownModels.get(app.library);
    this.key = conversation ?? randomUUID();
    this.#draft = this.#drafts.get(conversation ?? "") ?? "";
    if (this.needsModel) this.#keepHeld();
    this.transcript = this.adopt(new Transcript());
    this.own(this.transcript.subscribe(() => this.#report()));
    this.own(() => {
      if (this.#conversation !== undefined) this.#keepHeld();
      else if (this.#held) this.#list.unsent.held = this.#held.text;
      else if (this.waiting) {
        this.#list.unsent.held = this.#waiting;
        if (this.#drafts.get("") === this.#waiting) this.#drafts.delete("");
      }
      this.#closed.abort();
      this.#stream.abort();
      this.#list.setOpen(undefined);
    });
    this.own(app.front.subscribe(() => this.#look()));
    this.own(() => this.#look());
    void this.#watchModel();
    void this.#listen();
    if (conversation !== undefined) void this.#openStored();
    this.every(CONTROLS_MS, () => this.#pollControls());
    // The library believes that somebody is looking for a while only.
    this.every(LOOKING_MS, async () => this.#look());
  }

  get conversation(): string | undefined {
    return this.#conversation;
  }

  /** A stored conversation whose messages have not arrived. */
  get opening(): boolean {
    return this.#opening;
  }

  /** It opens at the start of its last answer, which the owner has not been shown yet. */
  get opensAtAnswer(): boolean {
    return this.#opensAtAnswer;
  }

  /** The conversation is not in the library any more. */
  get missing(): boolean {
    return this.#missing;
  }

  /** The model that answers. Undefined until it is known. */
  get model(): ModelInfo | undefined {
    return this.#model;
  }

  get usable(): boolean {
    return this.#model !== undefined && this.#model.configured && this.#model.available;
  }

  /** It is known that no model can answer. */
  get needsModel(): boolean {
    return this.#model !== undefined && !this.usable;
  }

  /** The conversation's own name, once it has one. */
  get title(): string | undefined {
    return this.#conversation === undefined ? undefined : this.#list.title(this.#conversation);
  }

  get origin(): Origin | undefined {
    return this.#origin;
  }

  get hasOlder(): boolean {
    return this.#older !== undefined;
  }

  /** Why the conversation can take no more questions. */
  get terminal(): "tooLong" | "missing" | "ended" | undefined {
    return this.#terminal;
  }

  /** One sentence about what went wrong, while it matters. */
  get failure(): string | undefined {
    if (this.#modelFailed) {
      return "Omnesis couldn’t reach your AI model. It will try again in a moment.";
    }
    return this.#interrupted ? "Your connection was interrupted. Reconnecting…" : this.#failure;
  }

  /** False while Omnesis clears the failure by itself. */
  get canDismissFailure(): boolean {
    return !this.#modelFailed && !this.#interrupted && !this.#opening;
  }

  get busy(): boolean {
    return this.transcript.busy;
  }

  get stopping(): boolean {
    return this.#stopping && this.busy;
  }

  get draft(): string {
    return this.#draft;
  }

  /** The next question asks for a Deep Research report. */
  get research(): boolean {
    return this.#research;
  }

  get editing(): boolean {
    return this.#setAside !== undefined;
  }

  /** A question on its way that waits for the first word about the model. */
  get held(): HeldQuestion | undefined {
    return this.#held;
  }

  /** The question in the composer is sent as soon as a model can answer it. */
  get waiting(): boolean {
    return this.#waiting !== undefined && this.#waiting === this.#draft;
  }

  get controls(): Controls | undefined {
    return this.#controls;
  }

  get submitting(): boolean {
    return this.#submitting;
  }

  /** A question can be sent while an answer is written. */
  get takesFollowUps(): boolean {
    return this.#session !== undefined && this.#controls?.capabilities?.coalescedQueue === true;
  }

  get canSend(): boolean {
    return (
      this.usable &&
      !this.#opening &&
      !this.#submitting &&
      this.#terminal === undefined &&
      (!this.busy || this.takesFollowUps)
    );
  }

  get #drafts(): Map<string, string> {
    return this.#list.unsent.drafts;
  }

  get #list() {
    return this.#library.conversations;
  }

  /** Tells the sidebar whether an answer is under way here. */
  #report(): void {
    if (this.#conversation !== undefined) this.#list.setWorking(this.#conversation, this.busy);
  }

  /** The page came to the front. */
  present(): void {
    this.#list.setOpen(this.#conversation);
  }

  write(text: string): void {
    this.#draft = text;
    if (text) this.#drafts.set(this.#conversation ?? "", text);
    else this.#drafts.delete(this.#conversation ?? "");
    this.changed();
  }

  /** Moves what is written here to the conversation that has not begun, before what waits there. */
  carryDraft(): void {
    const draft = this.#draft;
    if (!draft || this.#conversation === undefined) return;
    this.write("");
    const waiting = this.#drafts.get("");
    this.#drafts.set("", waiting ? `${draft}\n${waiting}` : draft);
  }

  /** Counts the times the keyboard belongs back in the composer, whose own controls come and go. */
  get typing(): number {
    return this.#typing;
  }

  #backToTyping(): void {
    this.#typing += 1;
    this.changed();
  }

  setResearch(on: boolean): void {
    this.#research = on;
    this.#backToTyping();
  }

  /** Puts an earlier question back in the composer, to be sent as a new one. */
  edit(text: string): void {
    this.#setAside ??= this.#draft;
    this.#backToTyping();
    this.write(text);
  }

  cancelEdit(): void {
    const draft = this.#setAside ?? "";
    this.#setAside = undefined;
    this.#backToTyping();
    this.write(draft);
  }

  /** Returns a question to the composer, before what was typed since. */
  #putBack(question: string): void {
    const before = (rest: string): string => (rest ? `${question}\n${rest}` : question);
    if (this.#setAside !== undefined) this.#setAside = before(this.#setAside);
    this.write(before(this.#draft));
  }

  dismissFailure(): void {
    this.#failure = undefined;
    this.changed();
  }

  /** Sends a question, or lets it wait behind the answer being written. */
  async send(text: string = this.#draft, interrupt = false): Promise<void> {
    const question = heldQuestion(text);
    if (!question) return;
    this.#backToTyping();
    if (!this.canSend) this.#hold(question);
    else await this.#ask(question, interrupt);
  }

  /** Lets a question wait for a model. Any other reason only leaves it in the composer. */
  #hold(question: HeldQuestion): void {
    if (this.usable || this.#opening || this.#terminal || this.#missing || this.#held) return;
    if (this.needsModel || this.#modelFailed) {
      this.#waiting = question.text;
      this.write(question.text);
    } else {
      this.#setAside = undefined;
      this.write("");
      this.#held = question;
    }
    void this.#checkModel();
  }

  /** Puts the held question in the composer. Beside something already written, it only stays there. */
  #keepHeld(): void {
    const held = this.#held;
    if (!held) return;
    this.#held = undefined;
    this.#waiting = held.text;
    this.#putBack(held.text);
  }

  async #ask({ id, text: question }: HeldQuestion, interrupt = false): Promise<void> {
    const research = this.#research;
    this.#research = false;
    this.#setAside = undefined;
    this.#waiting = undefined;
    this.#failure = undefined;
    this.write("");
    const clarification = this.#controls?.pendingClarification;
    if (this.busy || clarification) {
      await this.#submit(question, interrupt, research, clarification?.id);
      return;
    }
    this.#sending = true;
    this.transcript.ask(id, question, research);
    try {
      if (this.#session === undefined) await this.#create(question);
      const body = { text: question, ...(research ? { deepResearch: true } : {}) };
      const receipt = await this.#post(body);
      this.#sending = false;
      this.transcript.confirm(id, receipt.userMessageId);
      if (this.#stopping) await this.#cancel();
      void this.#list.refresh();
    } catch (error) {
      this.#sending = false;
      this.#stopping = false;
      if (isAbort(error)) return;
      this.transcript.withdraw(id);
      this.#research = research;
      this.#putBack(question);
      this.#refused(error);
    }
  }

  /** Stops the answer being written. What there is of it stays. */
  async stop(): Promise<void> {
    if (!this.busy || this.#stopping) return;
    this.#stopping = true;
    this.#failure = undefined;
    this.#backToTyping();
    // A question still on its way is stopped as soon as the library has it.
    if (!this.#sending) await this.#cancel();
  }

  async #cancel(): Promise<void> {
    if (this.#session === undefined) return;
    try {
      await this.#api.send("POST", `/agent/sessions/${pathPart(this.#session)}/cancel`);
    } catch (error) {
      if (isAbort(error)) return;
      this.#stopping = false;
      this.#failure = "The answer couldn’t be stopped. Press Stop to try again.";
      this.changed();
    }
  }

  /** Sends the questions that wait, ending the answer under way. */
  async sendQueuedNow(): Promise<void> {
    const submissionIds = this.queued.map((message) => message.id);
    if (this.#session === undefined || submissionIds.length === 0) return;
    this.#backToTyping();
    await this.#control(`/agent/sessions/${pathPart(this.#session)}/queue/send-now`, {
      submissionIds,
    });
  }

  get queued(): readonly { readonly id: string; readonly text: string }[] {
    return (this.#controls?.queuedMessages ?? []).filter(({ status }) => status === "queued");
  }

  /** Reads the page of messages before the ones shown. */
  async loadOlder(): Promise<void> {
    const older = this.#older;
    if (!older || this.#loadingOlder || this.#conversation === undefined) return;
    this.#loadingOlder = true;
    try {
      const path = `/agent/conversations/${pathPart(this.#conversation)}/messages`;
      const page = await this.#api.json(
        "GET",
        `${path}${query({ limit: PAGE_SIZE, cursor: older.cursor })}`,
        transcriptPage,
        { signal: this.#closed.signal },
      );
      if (this.#older !== older) return;
      const from = older.from - page.messages.length;
      const next = page.messagePageInfo?.nextCursor;
      this.#older =
        next && next !== older.cursor && page.messages.length > 0
          ? { cursor: next, from }
          : undefined;
      const brief = this.#origin?.briefs?.at(-1)?.messageIndex;
      this.transcript.prepend(
        page.messages as unknown as StoredMessage[],
        `before-${older.from}`,
        brief === undefined || brief < older.from,
      );
    } catch (error) {
      if (isAbort(error)) return;
      this.#failure = "Earlier messages couldn’t be loaded. Scroll up to try again.";
      this.changed();
    } finally {
      this.#loadingOlder = false;
    }
  }

  get #api() {
    return this.#library.api;
  }

  /** What went wrong with a question that was not answered. */
  #refused(error: unknown): void {
    if (error instanceof LibraryRefusal && error.status === 503) void this.#checkModel();
    if (this.#session === undefined) {
      this.#failure =
        error instanceof LibraryRefusal
          ? "Omnesis couldn’t start the conversation. Send your message again to retry."
          : "Omnesis can’t reach your library right now. Your question is still here, so send it again once the library is back.";
    } else if (error instanceof LibraryRefusal) {
      if (error.code?.toLowerCase() === "context_window_exceeded") this.#terminal = "tooLong";
      // The library refuses to resume a conversation it no longer has.
      if (error.status === 404) this.#terminal = "missing";
      this.#failure =
        error.status === 409
          ? "This conversation is still working on another question. Try again in a moment."
          : "Omnesis couldn’t send your message. Try again.";
    } else {
      this.#failure =
        "Omnesis may not have received your message. Check the conversation, then send it again if it’s missing.";
    }
    this.changed();
  }

  // The request outlives the page: a question that was sent stays sent when the owner goes on.
  async #post(body: object): Promise<{ userMessageId: string }> {
    const receipt = z.looseObject({ userMessageId: z.string() });
    const path = (): string => `/agent/sessions/${pathPart(this.#session!)}/messages`;
    try {
      return await this.#api.json("POST", path(), receipt, { body });
    } catch (error) {
      if (!(error instanceof LibraryRefusal) || error.status !== 404) throw error;
      // The library let go of a conversation nobody used for a while. It has not seen the question.
      const session = await this.#api.json("POST", this.#sessions, liveSession, {
        body: this.#sessionBody,
      });
      this.#session = session.sessionId;
      return this.#api.json("POST", path(), receipt, { body });
    }
  }

  get #sessions(): string {
    return `/agent/sessions${query({ transcriptLimit: PAGE_SIZE })}`;
  }

  get #sessionBody(): object {
    const { timeZone, locale } = this.#app.hello;
    return {
      ...(this.#conversation === undefined ? {} : { resumeFromId: this.#conversation }),
      timeZone,
      locale,
    };
  }

  /** Starts the conversation the first question belongs to. */
  async #create(question: string): Promise<void> {
    const asked = performance.now();
    const session = await this.#api.json("POST", this.#sessions, liveSession, {
      body: this.#sessionBody,
    });
    this.#drafts.delete("");
    this.#conversation = session.conversationId ?? session.sessionId;
    this.#list.add(this.#conversation, question.slice(0, 80));
    if (!this.disposed) this.#list.setOpen(this.#conversation);
    this.#report();
    this.#attach(session.sessionId, session.eventCursor ?? 0, asked);
    this.#look();
    this.changed();
  }

  /** Follows a session from the point its messages were read at, which was after `asked`. */
  #attach(session: string, cursor: number, asked: number): void {
    this.#session = session;
    this.#cursor = cursor;
    if (this.#openedAt > asked) {
      // A stream that opened later could have missed the first events, so it starts from there.
      this.#lastEvent = String(cursor);
      this.#stream.abort();
    }
    const early = this.#early;
    this.#early = [];
    for (const { id, event } of early) this.#receive(id, event);
    void this.#pollControls();
  }

  /** Opens a stored conversation, however long the library takes to come back. */
  async #openStored(): Promise<void> {
    for (let wait = RECONNECT_MS; !this.disposed; wait = Math.min(wait * 2, MAX_RETRY_MS)) {
      try {
        await this.#load();
        return;
      } catch (error) {
        if (isAbort(error) || this.disposed) return;
        if (error instanceof LibraryRefusal && error.status === 404) {
          this.#opening = false;
          this.#missing = true;
          this.changed();
          return;
        }
        this.#failure =
          "This conversation couldn’t be opened. Omnesis keeps trying while the connection returns.";
        this.changed();
      }
      await delay(wait, undefined, { signal: this.#closed.signal }).catch(() => undefined);
    }
  }

  async #load(): Promise<void> {
    const conversation = this.#conversation!;
    const asked = performance.now();
    try {
      const session = await this.#api.json("POST", this.#sessions, liveSession, {
        body: this.#sessionBody,
        signal: this.#closed.signal,
      });
      this.#show(session, session.busy ?? false);
      this.transcript.replay((session.replayEvents ?? []) as AgentEvent[]);
      this.#attach(session.sessionId, session.eventCursor ?? 0, asked);
    } catch (error) {
      if (!(error instanceof LibraryRefusal) || error.status !== 503) throw error;
      // Without a model the conversation can still be read.
      const path = `/agent/conversations/${pathPart(conversation)}/messages`;
      const page = await this.#api.json(
        "GET",
        `${path}${query({ limit: PAGE_SIZE })}`,
        transcriptPage,
        { signal: this.#closed.signal },
      );
      this.#session = undefined;
      this.#show(page, false);
    }
    this.#look();
  }

  #show(page: TranscriptPage, busy: boolean): void {
    const from = Math.max(0, (page.messageCount ?? page.messages.length) - page.messages.length);
    const opens = this.#opening;
    const cursor = page.messagePageInfo?.nextCursor;
    this.#older = cursor ? { cursor, from } : undefined;
    this.#origin = page.origin ?? undefined;
    this.#terminal = page.terminalFailure
      ? page.terminalFailure.code === "context_window_exceeded"
        ? "tooLong"
        : "ended"
      : undefined;
    this.#opening = false;
    this.#failure = undefined;
    const briefs = (page.origin?.briefs ?? []).map((brief) => brief.messageIndex - from);
    this.transcript.load(page.messages as unknown as StoredMessage[], {
      busy,
      breaks: new Set(briefs),
      from: Math.max(0, briefs.at(-1) ?? 0),
    });
    // Read again after a gap in the events, it stays where the reader is.
    if (!opens) return;
    const { atAnswer, read } = readingAnchor(
      {
        conversation: this.#conversation!,
        busy,
        endsWithAnswer: this.transcript.turns.at(-1)?.role === "assistant",
        messageCount: page.messageCount ?? page.messages.length,
      },
      this.#list.lastRead,
    );
    this.#opensAtAnswer = atAnswer;
    this.#list.lastRead = read;
  }

  /** Follows the agent's events, joining again wherever the stream was left. */
  async #listen(): Promise<void> {
    while (!this.disposed) {
      if (this.#model !== undefined && !this.usable) {
        // Without a model the library has no agent to follow.
        await delay(RECONNECT_MS, undefined, { signal: this.#closed.signal }).catch(
          () => undefined,
        );
        continue;
      }
      this.#stream = new AbortController();
      const signal = AbortSignal.any([this.#stream.signal, this.#closed.signal]);
      try {
        const events = this.#api.events("GET", "/agent/events", {
          signal,
          headers: this.#lastEvent === undefined ? {} : { "last-event-id": this.#lastEvent },
          onOpen: () => this.#connected(),
        });
        for await (const { data, id } of events) {
          if (id !== undefined) this.#lastEvent = id;
          this.#receive(Number(id ?? 0), JSON.parse(data) as AgentEvent);
        }
        if (this.disposed) return;
        if (this.#stream.signal.aborted) continue;
        // The library ends the stream when another model takes over.
        void this.#checkModel();
      } catch (error) {
        if (this.disposed) return;
        // Restarted from another point.
        if (this.#stream.signal.aborted) continue;
        const unavailable = error instanceof LibraryRefusal && error.status === 503;
        if (!unavailable && this.#session !== undefined) this.#interrupted = true;
      } finally {
        this.#openedAt = Infinity;
      }
      this.changed();
      await delay(RECONNECT_MS, undefined, { signal: this.#closed.signal }).catch(() => undefined);
    }
  }

  #connected(): void {
    this.#openedAt = performance.now();
    if (!this.#interrupted) return;
    this.#interrupted = false;
    this.changed();
  }

  #receive(id: number, event: AgentEvent): void {
    if (event.type === "agent.resync") {
      // Some events are gone, so the conversation is read again.
      if (this.#session !== undefined && !this.#opening) void this.#openStored();
      return;
    }
    const session = event.payload?.sessionId;
    if (this.#session === undefined) {
      if (this.#opening || this.busy) this.#early.push({ id, event });
      return;
    }
    if (session !== this.#session || (id > 0 && id <= this.#cursor)) return;
    this.transcript.apply(event);
    if (event.type === "agent.user.message") void this.#pollControls();
    if (event.type === "agent.message.end" || event.type === "agent.error") this.#answered(event);
  }

  #answered(event: AgentEvent): void {
    if (this.busy) return;
    this.#stopping = false;
    // One that ended while the owner looked elsewhere is still to be read.
    this.#list.lastRead =
      this.#app.front.inFront && this.#conversation !== undefined
        ? { watched: this.#conversation }
        : undefined;
    if (event.payload.failure?.code === "context_window_exceeded") this.#terminal = "tooLong";
    const { stopReason } = event.payload;
    const text =
      stopReason === "canceled"
        ? "Response stopped. The answer is incomplete."
        : event.type === "agent.error" || stopReason === "error"
          ? "The response was interrupted. Review the conversation before trying again."
          : "Omnesis finished answering.";
    this.#app.run(this.#app.call("announce", { text }));
    this.#look();
    void this.#pollControls();
    void this.#list.refresh();
  }

  /**
   * Tells the library which conversation the owner is looking at. An answer that ends while the window
   * is behind another one, or hidden, stays unread until they come back.
   */
  #look(): void {
    const id =
      this.#app.front.inFront && !this.#opening && !this.disposed ? this.#conversation : undefined;
    const before = this.#looking;
    this.#looking = id;
    // An unread mark that stays is not worth interrupting for.
    if (before !== undefined && before !== id)
      this.#list.markSeen(before, false).catch(() => undefined);
    if (id !== undefined) this.#list.markSeen(id).catch(() => undefined);
  }

  async #watchModel(): Promise<void> {
    while (!this.disposed) {
      await this.#checkModel();
      await delay(this.usable ? MAX_RETRY_MS : MODEL_CHECK_MS, undefined, {
        signal: this.#closed.signal,
      }).catch(() => undefined);
    }
  }

  async #checkModel(): Promise<void> {
    const before = this.usable;
    try {
      this.#model = await this.#api.json("GET", "/agent/model", modelInfo, {
        signal: this.#closed.signal,
      });
      this.#modelFailed = false;
      knownModels.set(this.#library, this.#model);
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#modelFailed = !this.usable;
    }
    if (!this.usable) this.#keepHeld();
    // A conversation that could only be read can now go on.
    if (!before && this.usable && this.#conversation !== undefined && !this.#session) {
      if (!this.#opening) void this.#openStored();
    }
    this.changed();
    await this.#sendHeld();
  }

  async #sendHeld(): Promise<void> {
    if (!this.canSend) return;
    if (this.waiting) {
      await this.send();
      return;
    }
    const question = this.#held;
    if (question === undefined) return;
    const draft = this.#draft;
    const setAside = this.#setAside;
    this.#held = undefined;
    const sent = this.#ask(question);
    // What was typed since is the next question.
    this.#setAside = setAside;
    if (draft) this.write(draft);
    await sent;
  }

  async #pollControls(): Promise<void> {
    if (this.#session === undefined) return;
    const supported = this.#controls?.capabilities?.coalescedQueue === true;
    const wait = supported ? 0 : CONTROLS_UNSUPPORTED_MS;
    if (this.#controls && Date.now() - this.#controlsAt < wait) return;
    this.#controlsAt = Date.now();
    try {
      this.#setControls(
        await this.#api.json(
          "GET",
          `/agent/sessions/${pathPart(this.#session)}/controls`,
          controlsInfo,
          { signal: this.#closed.signal },
        ),
      );
    } catch {
      // The next look a moment later says more.
    }
  }

  #setControls(controls: Controls): void {
    if (JSON.stringify(controls) === JSON.stringify(this.#controls)) return;
    this.#controls = controls;
    this.changed();
  }

  async #submit(
    text: string,
    interrupt: boolean,
    research: boolean,
    clarificationId: string | undefined,
  ): Promise<void> {
    const sent = await this.#control(`/agent/sessions/${pathPart(this.#session!)}/submissions`, {
      clientMessageId: randomUUID(),
      text,
      mode: interrupt ? "interrupt" : "queue",
      ...(research ? { deepResearch: true } : {}),
      ...(clarificationId === undefined ? {} : { clarificationId }),
    });
    if (sent) return;
    this.#research ||= research;
    this.#putBack(text);
  }

  async #control(path: string, body: object): Promise<boolean> {
    this.#submitting = true;
    this.changed();
    try {
      this.#setControls(await this.#api.json("POST", path, controlsInfo, { body }));
      return true;
    } catch (error) {
      if (!isAbort(error)) this.#refused(error);
      return false;
    } finally {
      this.#submitting = false;
      this.changed();
    }
  }
}
