// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Model } from "../../runtime/model.js";
import { EvidenceList } from "./evidence.js";
import {
  annotations,
  documentsIn,
  list,
  type AgentEvent,
  type Payload,
  type PlanItem,
  type StoredMessage,
  type ToolResult,
} from "./events.js";
import { turnFailure } from "./failures.js";
import {
  citationsOf,
  newCall,
  newTurn,
  storedTurns,
  type ActivityCard,
  type ResearcherPart,
  type ToolPart,
  type Turn,
} from "./history.js";
import { batchItems, batchOf, toolCard, toolLines } from "./tools.js";

/** How long a passing card shows each result, rests on the last, and takes to leave. */
const LINE_MS = 350;
const HOLD_MS = 450;
const FADE_MS = 300;
/** What a card is given at least once something waits behind it, and once that is the answer. */
const MIN_VISIBLE_MS = 500;
const MIN_VISIBLE_BEFORE_TEXT_MS = 167;
const FADE_BEFORE_TEXT_MS = 100;
/** Text that has been still for this long shows that more is being prepared. */
const QUIET_MS = 350;

const MAX_RESEARCH_DOCUMENTS = 200;

/** Events that add to an answer, and so wait behind a card that is showing its results. */
const APPENDS = new Set([
  "agent.text.delta",
  "agent.thinking.delta",
  "agent.tool.input_start",
  "agent.tool.start",
  "agent.tool.result",
]);

interface Showing {
  readonly part: ToolPart;
  readonly lines: number;
  readonly since: number;
  timer: NodeJS.Timeout | undefined;
}

/** The turns of one conversation, built from its stored messages and the events after them. */
export class Transcript extends Model {
  #turns: Turn[] = [];
  #busy = false;
  #researching = false;
  #plan: readonly PlanItem[] = [];
  #evidence = new EvidenceList();
  /** Events that arrived while a card was still showing its results. */
  #held: AgentEvent[] = [];
  readonly #showing = new Map<ActivityCard, Showing>();
  #quiet = false;
  #quietTimer: NodeJS.Timeout | undefined;
  /** Applying what already happened: nothing passes by. */
  #replaying = false;

  constructor() {
    super();
    this.own(() => this.#stopTimers());
  }

  get turns(): readonly Turn[] {
    return this.#turns;
  }

  get busy(): boolean {
    return this.#busy;
  }

  get plan(): readonly PlanItem[] {
    return this.#busy ? this.#plan : [];
  }

  get evidence(): EvidenceList {
    return this.#evidence;
  }

  /** The researchers of a Deep Research question under way. */
  get researchers(): readonly ResearcherPart[] {
    if (!this.#researching) return [];
    const parts = this.#turns.at(-1)?.parts ?? [];
    return parts.filter((part): part is ResearcherPart => part.kind === "researcher");
  }

  /** True while an answer is under way and nothing on the page shows it. */
  get waiting(): boolean {
    if (!this.#busy) return false;
    const turn = this.#turns.at(-1);
    if (!turn || turn.role === "user") return true;
    if (turn.done) return false;
    // A card on its way out, or one resting on its last result, is still activity.
    if (turn.parts.some((part) => part.kind === "tool" && part.cards.length > 0)) return false;
    const tail = turn.parts.at(-1);
    if (!tail) return true;
    switch (tail.kind) {
      case "text":
        return this.#quiet;
      case "thinking":
        return false;
      case "tool":
        return tail.result !== undefined;
      case "researcher":
        return tail.status !== undefined;
    }
  }

  /** Shows a stored conversation in place of whatever was here. */
  load(
    messages: readonly StoredMessage[],
    options: {
      readonly busy: boolean;
      readonly breaks?: ReadonlySet<number>;
      readonly from?: number;
    },
  ): void {
    this.#stopTimers();
    this.#held = [];
    this.#plan = [];
    this.#quiet = true;
    const shown = this.#turns;
    this.#turns = storedTurns(messages, "", options.breaks);
    // Read again after a gap, the turns that were already shown stay where they are.
    for (const [index, turn] of this.#turns.entries()) {
      const before = shown[index];
      if (before?.role !== turn.role || before.text !== turn.text) break;
      turn.key = before.key;
      turn.revision = before.revision + 1;
    }
    this.#busy = options.busy;
    this.#researching = false;
    this.#evidence = new EvidenceList();
    this.#evidence.addMessages(messages.slice(options.from ?? 0));
    const last = this.#turns.at(-1);
    if (options.busy && last?.role === "assistant") last.done = false;
    this.changed();
  }

  /** Puts an earlier page before what is shown. */
  prepend(messages: readonly StoredMessage[], page: string, inScope: boolean): void {
    this.#turns = [...storedTurns(messages, `${page}-`), ...this.#turns];
    if (inScope) {
      const earlier = new EvidenceList();
      earlier.addMessages(messages);
      this.#evidence.addEarlier(earlier);
    }
    this.changed();
  }

  /** Shows a question the moment it is sent. */
  ask(id: string, text: string, research: boolean): void {
    this.#turns = [...this.#turns, newTurn("user", id, text)];
    this.#plan = [];
    this.#busy = true;
    this.#researching = research;
    this.changed();
  }

  /** Gives a question the identity the library gave it, or drops it when it already arrived. */
  confirm(id: string, stored: string): void {
    if (this.#turns.some((turn) => turn.id === stored)) this.withdraw(id, true);
    else {
      const turn = this.#turns.find((candidate) => candidate.id === id);
      if (turn) turn.id = stored;
    }
  }

  /** Takes back a question that was not sent. */
  withdraw(id: string, busy = false): void {
    this.#turns = this.#turns.filter((turn) => turn.id !== id);
    this.#busy = busy;
    this.changed();
  }

  /** Applies events that happened before this conversation was opened. */
  replay(events: readonly AgentEvent[]): void {
    this.#replaying = true;
    for (const event of events) this.#apply(event);
    this.#replaying = false;
    this.changed();
  }

  apply(event: AgentEvent): void {
    if (APPENDS.has(event.type) && this.#gate()) {
      this.#held.push(event);
      this.#hurry();
    } else {
      this.#apply(event);
    }
    this.changed();
  }

  #apply({ type, payload }: AgentEvent): void {
    switch (type) {
      case "agent.user.message":
        return this.#asked(payload);
      case "agent.message.start":
        return this.#started(payload.messageId);
      case "agent.text.delta":
        return this.#text(payload.delta ?? "");
      case "agent.thinking.delta":
        return this.#thinking(payload.delta ?? "");
      case "agent.tool.input_start":
      case "agent.tool.start":
        return this.#called(payload);
      case "agent.tool.child.start":
        return this.#childStarted(payload);
      case "agent.tool.child.result":
        return this.#childFinished(payload);
      case "agent.tool.result":
        return this.#returned(payload);
      case "agent.subagent.spawned":
        return this.#researcherStarted(payload);
      case "agent.subagent.event":
        return this.#researcherRead(payload);
      case "agent.subagent.result":
        return this.#researcherFinished(payload);
      case "agent.citations.update":
        return this.#evidence.addReferences(payload.added ?? []);
      case "agent.message.end":
        return this.#ended(payload);
      case "agent.error":
        return this.#failed(payload);
    }
  }

  #asked({ userMessageId, text = "", submissionIds = [] }: Payload): void {
    const id = userMessageId ?? `asked-${this.#turns.length}`;
    if (this.#turns.some((turn) => turn.id === id)) return;
    const tail = this.#turns.at(-1);
    const own =
      this.#turns.find((turn) => submissionIds.includes(turn.id)) ??
      (tail?.role === "user" && tail.text === text ? tail : undefined);
    if (own) {
      own.id = id;
      own.text = text;
      own.revision++;
      this.#turns = this.#turns.filter((turn) => turn === own || !submissionIds.includes(turn.id));
    } else {
      this.#turns = [...this.#turns, newTurn("user", id, text)];
    }
    this.#plan = [];
    this.#busy = true;
  }

  #started(messageId: string | undefined): void {
    this.#busy = true;
    if (messageId === undefined || this.#turns.some((turn) => turn.id === messageId)) return;
    const last = this.#turns.at(-1);
    // An answer that was already under way when this conversation opened.
    if (last?.role === "assistant" && !last.done) last.id = messageId;
    else this.#turns = [...this.#turns, newTurn("assistant", messageId)];
  }

  /** The answer being written. */
  #open(): Turn {
    const last = this.#turns.at(-1);
    if (last?.role === "assistant" && !last.done) {
      last.revision++;
      return last;
    }
    const turn = newTurn("assistant", `answer-${this.#turns.length}`);
    this.#turns = [...this.#turns, turn];
    this.#busy = true;
    return turn;
  }

  #text(delta: string): void {
    const turn = this.#open();
    this.#dropThinking(turn);
    const tail = turn.parts.at(-1);
    if (tail?.kind === "text") tail.text += delta;
    else if (delta) turn.parts.push({ kind: "text", text: delta });
    this.#quiet = false;
    clearTimeout(this.#quietTimer);
    this.#quietTimer = setTimeout(() => {
      this.#quiet = true;
      this.changed();
    }, QUIET_MS);
    if (delta.trim()) this.#hurry();
  }

  #thinking(delta: string): void {
    const turn = this.#open();
    const tail = turn.parts.at(-1);
    if (tail?.kind === "thinking") tail.text += delta;
    else turn.parts.push({ kind: "thinking", text: delta });
  }

  /** Reasoning shows only while it is the latest thing. */
  #dropThinking(turn: Turn): void {
    if (turn.parts.at(-1)?.kind === "thinking") turn.parts.pop();
  }

  #call(id: string | undefined): ToolPart | undefined {
    for (const turn of this.#turns.toReversed()) {
      for (const part of turn.parts) {
        if (part.kind === "tool" && part.id === id) {
          turn.revision++;
          return part;
        }
      }
    }
    return undefined;
  }

  #called({ toolCallId = "", tool = "", args, argsSummary }: Payload): void {
    const { presentation } = toolCard(tool);
    if (presentation === "silent" || presentation === "subagent") return;
    let part = this.#call(toolCallId);
    if (!part) {
      const turn = this.#open();
      this.#dropThinking(turn);
      part = newCall(toolCallId, tool, args, argsSummary);
      turn.parts.push(part);
    }
    part.args = args ?? part.args;
    part.summary = argsSummary ?? part.summary;
    if (presentation !== "ephemeral") return;
    const items = batchOf(tool) ? batchItems(part.args) : [part.args];
    items.forEach((item, index) => {
      const card = this.#card(part, index);
      card.args = item;
      if (!batchOf(tool)) card.summary = part.summary;
    });
  }

  #card(part: ToolPart, index: number): ActivityCard {
    const key = `${part.id}-${index}`;
    let card = part.cards.find((candidate) => candidate.key === key);
    if (!card) {
      card = {
        key,
        tool: batchOf(part.tool) ?? part.tool,
        args: undefined,
        summary: undefined,
        lines: [],
        failed: false,
        line: 0,
        phase: "running",
      };
      part.cards.push(card);
    }
    return card;
  }

  #childStarted({ toolCallId, childIndex = 0, argsSummary }: Payload): void {
    const part = this.#call(toolCallId);
    if (!part || !batchOf(part.tool) || part.result) return;
    this.#card(part, childIndex).summary = argsSummary;
  }

  #childFinished({ toolCallId, childIndex = 0, result }: Payload): void {
    const part = this.#call(toolCallId);
    if (!part || !batchOf(part.tool) || !result || part.result) return;
    this.#show(part, this.#card(part, childIndex), result);
  }

  #returned({ toolCallId, result }: Payload): void {
    if (!result) return;
    if (result.kind === "plan.updated") {
      this.#plan = list(result.items) as readonly PlanItem[];
      return;
    }
    this.#evidence.add(result);
    const part = this.#call(toolCallId);
    if (!part) return;
    part.result = result;
    const { presentation } = toolCard(part.tool);
    if (presentation === "citation") {
      this.#open().citations += annotations(result).length || citationsOf(part.tool, part.args);
    }
    if (presentation !== "ephemeral") return;
    const results = batchOf(part.tool) ? (list(result.items) as ToolResult[]) : [result];
    for (const card of [...part.cards]) {
      const index = Number(card.key.slice(part.id.length + 1));
      if (card.phase === "running") this.#show(part, card, results[index] ?? result);
    }
  }

  /** Lets the results of a finished call pass by, one after another, before its card leaves. */
  #show(part: ToolPart, card: ActivityCard, result: ToolResult): void {
    if (card.phase !== "running") return;
    if (this.#replaying) {
      part.cards = part.cards.filter((candidate) => candidate !== card);
      return;
    }
    card.phase = "showing";
    card.lines = toolLines(card.tool, result);
    card.failed = result.kind === "error";
    const lines = card.lines.length;
    const showing: Showing = { part, lines, since: Date.now(), timer: undefined };
    this.#showing.set(card, showing);
    const step = (): void => {
      if (card.line + 1 < lines) {
        showing.timer = setTimeout(() => {
          card.line++;
          this.#touch(part);
          step();
        }, LINE_MS);
      } else {
        showing.timer = setTimeout(() => this.#fade(card, FADE_MS), LINE_MS + HOLD_MS);
      }
    };
    step();
  }

  #touch(part: ToolPart): void {
    const turn = this.#turns.findLast((candidate) => candidate.parts.includes(part));
    if (turn) turn.revision++;
    this.changed();
  }

  /** Something waits behind the cards that are showing, so they leave as soon as they were seen. */
  #hurry(): void {
    const text = this.#held.some(
      (event) => event.type === "agent.text.delta" && event.payload.delta?.trim(),
    );
    const beforeText = text || this.#held.length === 0;
    for (const [card, showing] of this.#showing) {
      if (card.phase !== "showing") continue;
      clearTimeout(showing.timer);
      const least = beforeText ? MIN_VISIBLE_BEFORE_TEXT_MS : MIN_VISIBLE_MS;
      showing.timer = setTimeout(
        () => this.#fade(card, beforeText ? FADE_BEFORE_TEXT_MS : FADE_MS),
        Math.max(0, least - (Date.now() - showing.since)),
      );
    }
  }

  #fade(card: ActivityCard, milliseconds: number): void {
    const showing = this.#showing.get(card);
    if (!showing) return;
    card.phase = "fading";
    this.#touch(showing.part);
    showing.timer = setTimeout(() => {
      this.#remove(card);
      this.#release();
      this.#touch(showing.part);
    }, milliseconds);
  }

  #remove(card: ActivityCard): void {
    const showing = this.#showing.get(card);
    if (!showing) return;
    clearTimeout(showing.timer);
    this.#showing.delete(card);
    showing.part.cards = showing.part.cards.filter((candidate) => candidate !== card);
  }

  /** Whether a finished call is still showing its results. A batch never holds the answer back. */
  #gate(): boolean {
    for (const { part } of this.#showing.values()) if (!batchOf(part.tool)) return true;
    return false;
  }

  /** Lets the answer continue. At its end nothing waits any longer. */
  #release(all = false): void {
    if (all) for (const card of [...this.#showing.keys()]) this.#remove(card);
    while (this.#held.length > 0 && (all || !this.#gate())) {
      this.#apply(this.#held.shift()!);
      if (all) for (const card of [...this.#showing.keys()]) this.#remove(card);
    }
    if (this.#held.length > 0) this.#hurry();
  }

  #researcherStarted(payload: Payload): void {
    this.#release(true);
    const id = payload.subagentId ?? "";
    if (this.#researcher(id)) return;
    const turn = this.#open();
    this.#dropThinking(turn);
    turn.parts.push({
      kind: "researcher",
      id,
      specialist: payload.specialist ?? "",
      title: payload.title || payload.task || payload.specialist || "Research",
      documents: [],
      status: undefined,
    });
  }

  #researcher(id: string | undefined): ResearcherPart | undefined {
    for (const turn of this.#turns.toReversed()) {
      for (const part of turn.parts) {
        if (part.kind === "researcher" && part.id === id) {
          turn.revision++;
          return part;
        }
      }
    }
    return undefined;
  }

  #researcherRead({ subagentId, event }: Payload): void {
    const type = event?.type;
    if (type !== "agent.tool.result" && type !== "agent.tool.child.result") return;
    const found = documentsIn(event?.payload?.result);
    const part = found.length > 0 ? this.#researcher(subagentId) : undefined;
    if (!part) return;
    const known = new Set(part.documents.map((document) => document.id));
    for (const { documentId, title, sourceId } of found) {
      if (known.has(documentId) || part.documents.length >= MAX_RESEARCH_DOCUMENTS) continue;
      known.add(documentId);
      part.documents = [
        ...part.documents,
        { id: documentId, title: title || "Document", sourceId },
      ];
    }
  }

  #researcherFinished({ subagentId, status }: Payload): void {
    const part = this.#researcher(subagentId);
    if (part) part.status = status ?? "complete";
  }

  #ended({ messageId, stopReason, failure }: Payload): void {
    // The answer goes on after the calls it ended with.
    if (stopReason === "tool_use" && !failure) return;
    this.#release(true);
    const turn =
      this.#turns.find((candidate) => candidate.id === messageId) ??
      // An answer stopped before its first word has no turn of its own yet.
      (failure || stopReason === "canceled" ? this.#open() : this.#turns.at(-1));
    if (turn?.role === "assistant") {
      if (failure) turn.failure = turnFailure(failure);
      if (stopReason === "canceled") turn.ending = "stopped";
      if (stopReason === "max_tokens") turn.ending = "truncated";
    }
    this.#finish(turn);
  }

  #failed(payload: Payload): void {
    // The end of the answer says these with more detail.
    if (payload.code === "context_window_exceeded" || payload.code === "output_truncated") return;
    this.#release(true);
    const turn = this.#turns.find(({ id }) => id === payload.messageId) ?? this.#open();
    turn.failure = turnFailure(payload);
    this.#finish(turn);
  }

  #finish(turn: Turn | undefined): void {
    this.#busy = false;
    this.#researching = false;
    if (turn?.role !== "assistant") return;
    turn.done = true;
    turn.revision++;
    turn.parts = turn.parts.filter((part) => {
      if (part.kind === "thinking") return false;
      if (part.kind === "tool") {
        part.cards = [];
        return toolCard(part.tool).presentation === "persistent";
      }
      return true;
    });
  }

  #stopTimers(): void {
    clearTimeout(this.#quietTimer);
    for (const card of [...this.#showing.keys()]) this.#remove(card);
  }
}

/** The last line of the reasoning so far. */
export const latestThought = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/[*_#`]/g, "").trim())
    .filter(Boolean)
    .at(-1) ?? "";
