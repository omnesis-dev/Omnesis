// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { markdownBlocks } from "../../app/markdown.js";
import { isAbort, LibraryRefusal, type LibraryApi } from "../../library/api.js";
import { pause } from "../../library/signals.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import {
  liveChange,
  livePath,
  liveSchema,
  type LiveTranscript,
  type Trace,
  type TraceMessage,
} from "./audit.js";
import { plural } from "./shared.js";
import type { App } from "../../app/app.js";

const named = z.looseObject({ kind: z.string() });
const words = z.looseObject({ kind: z.enum(["text", "thinking"]), text: z.string().min(1) });
const call = z.looseObject({
  kind: z.literal("tool_use"),
  toolCallId: z.string().min(1),
  tool: z.string().min(1),
  args: z.unknown(),
});
const result = z.looseObject({
  kind: z.literal("tool_result"),
  toolCallId: z.string().min(1),
  result: z.unknown(),
});

/** Citing a document is not a step of its own: the draft lists what it cites. */
const SILENT = new Set(["annotate", "annotate_many", "cite_record"]);

/** What the tools that read the library do. Any other tool shows under its own name. */
const toolTitles = new Map([
  ["search_many", "Search"],
  ["search_documents", "Search"],
  ["fetch_many", "Open documents"],
  ["fetch_document", "Open document"],
  ["knowledge_fetch", "Read wiki page"],
  ["run_sql", "Run SQL"],
  ["trace_connections", "Trace connections"],
  ["entity_context", "Gather context"],
  ["lookup_people", "Find people"],
  ["count_messages", "Count messages"],
  ["lookup_document_by_url", "Look up URL"],
  ["temporal_query", "Check dates"],
  ["annotation_search", "Search memory"],
  ["task_list", "Check tasks"],
]);

export interface ToolCall {
  readonly id: string;
  readonly tool: string;
  readonly args: unknown;
  /** Absent while the call runs. */
  readonly result: unknown;
}
export type TracePart =
  | { readonly kind: "words"; readonly from: string; readonly text: string }
  | { readonly kind: "call"; readonly call: ToolCall };

/** The words and calls of one attempt in order, each call with the result that came later. */
export function traceParts(messages: readonly TraceMessage[]): TracePart[] {
  const spoken = messages.filter(({ role }) => role === "user" || role === "assistant");
  const results = new Map<string, unknown>();
  for (const { parts } of spoken) {
    for (const part of parts) {
      const found = result.safeParse(part);
      if (found.success && !results.has(found.data.toolCallId)) {
        results.set(found.data.toolCallId, found.data.result);
      }
    }
  }
  const seen = new Set<string>();
  return spoken.flatMap(({ role, parts }) =>
    parts.flatMap((part): TracePart[] => {
      if (!named.safeParse(part).success) return [];
      const text = words.safeParse(part);
      if (text.success) {
        const author = role === "user" ? "Request" : "Omnesis";
        const from = text.data.kind === "thinking" ? "Thinking" : author;
        return [{ kind: "words", from, text: text.data.text }];
      }
      const used = call.safeParse(part);
      if (!used.success) return [];
      const { toolCallId: id, tool, args } = used.data;
      if (SILENT.has(tool) || seen.has(id)) return [];
      seen.add(id);
      return [{ kind: "call", call: { id, tool, args, result: results.get(id) } }];
    }),
  );
}

/** A page draws no more of one value than this; a result can hold whole documents. */
const MOST_CHARACTERS = 40_000;

/** What a tool was given and what it returned, exactly as recorded. */
export function recordFields(app: App, args: unknown, returned: unknown): Children {
  const field = (label: string, value: unknown): Children => {
    if (value === undefined || value === null) return undefined;
    const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    const left = text.length - MOST_CHARACTERS;
    return [
      ui.code({ key: label, label, text: text.slice(0, MOST_CHARACTERS), wrap: true }),
      left > 0 &&
        ui.text({
          key: `${label}-rest`,
          style: "caption",
          tone: "secondary",
          text: `${plural(app, left, "more character")} not shown here.`,
        }),
    ];
  };
  return [field("Arguments", args), field("Result", returned)];
}

/** What the owner opened or closed on a page, by name. */
export class Openings extends Model {
  readonly #changed = new Map<string, boolean>();

  isOpen(name: string, initially = false): boolean {
    return this.#changed.get(name) ?? initially;
  }

  set(name: string, open: boolean): void {
    this.#changed.set(name, open);
    this.changed();
  }
}

export interface Attempt {
  readonly number: number;
  readonly provider: string | null | undefined;
  readonly model: string | null | undefined;
  readonly messages: readonly TraceMessage[];
  readonly stopReason: string | undefined;
  readonly note: string | undefined;
  readonly live: boolean;
}

export function storedAttempt(app: App, trace: Trace): Attempt {
  const cut = trace.truncated || trace.messages.some(({ type }) => type === "trace_truncated");
  const omitted = trace.omittedParts ?? 0;
  return {
    number: trace.attempt,
    provider: trace.provider,
    model: trace.model,
    messages: trace.messages,
    stopReason: trace.terminalStopReason || undefined,
    note: !cut
      ? undefined
      : omitted > 0
        ? `${plural(app, omitted, "step")} could not be kept in this transcript.`
        : "This transcript is incomplete; some activity could not be kept.",
    live: false,
  };
}

export const liveAttempt = (transcript: LiveTranscript, number: number): Attempt => ({
  number,
  provider: transcript.provider,
  model: transcript.model,
  messages: transcript.messages,
  stopReason: undefined,
  note: transcript.omittedParts > 0 ? "Later steps show once the answer is finished." : undefined,
  live: true,
});

/** What Omnesis did to write a draft, one attempt after another. */
export function transcripts(
  app: App,
  openings: Openings,
  attempts: readonly Attempt[],
  omitted: number,
): Children {
  if (attempts.length === 0 && omitted === 0) return undefined;
  return ui.group(
    {
      key: "transcripts",
      name: "audit-transcripts",
      title: attempts.length === 1 ? "Agent transcript" : "Agent transcripts",
      description:
        "What Omnesis did here to write the draft. Only the final draft goes to the privacy check.",
    },
    omitted > 0 &&
      ui.text({
        key: "omitted",
        tone: "secondary",
        text: `${plural(app, omitted, "more attempt")} could not be shown here.`,
      }),
    attempts.map((attempt, index) =>
      attemptNode(app, openings, attempt, attempt.live || (index === 0 && !attempts.at(-1)?.live)),
    ),
  );
}

function attemptNode(app: App, openings: Openings, attempt: Attempt, first: boolean): UiNode {
  const name = `audit-attempt-${attempt.number}`;
  const expanded = openings.isOpen(name, first);
  const model = [attempt.provider, attempt.model].filter(Boolean).join(" / ");
  const parts = expanded ? traceParts(attempt.messages) : [];
  return ui.expander(
    {
      name,
      title: `Attempt ${attempt.number}`,
      subtitle: [model, attempt.stopReason].filter(Boolean).join(" · ") || undefined,
      icon: { symbol: "model" },
      ...(attempt.live ? { status: { kind: "working", label: "Running" } } : {}),
      expanded,
      onToggle: (open) => openings.set(name, open),
    },
    expanded && [
      parts.length === 0 &&
        ui.text({
          key: "none",
          tone: "secondary",
          text: attempt.live ? "Waiting for the first step." : "No steps were recorded.",
        }),
      parts.map((part, index) =>
        part.kind === "call"
          ? callNode(app, openings, `${name}-call-${part.call.id}`, part.call, attempt.live)
          : ui.stack(
              { key: `words-${index}`, gap: "tight" },
              ui.text({ text: part.from, style: "caption", tone: "secondary" }),
              part.from === "Omnesis"
                ? ui.richText({ blocks: markdownBlocks(part.text), compact: true })
                : ui.text({ text: part.text, selectable: true }),
            ),
      ),
      attempt.note !== undefined && ui.text({ key: "note", tone: "secondary", text: attempt.note }),
    ],
  );
}

function callNode(
  app: App,
  openings: Openings,
  name: string,
  { tool, args, result: returned }: ToolCall,
  live: boolean,
): UiNode {
  const expanded = openings.isOpen(name);
  return ui.toolActivity(
    {
      name,
      title: toolTitles.get(tool) ?? tool,
      ...(toolTitles.has(tool) ? { detail: tool } : {}),
      icon: { symbol: "tools" },
      state: live && returned === undefined ? "running" : "done",
      expanded,
      onToggle: (open) => openings.set(name, open),
    },
    expanded && recordFields(app, args, returned),
  );
}

const AGAIN_MS = 2_000;

/** Follows an answer while it is written. Nothing stays once the library holds no transcript. */
export class LiveAnswer extends Model {
  readonly #api: LibraryApi;
  readonly #path: string;
  readonly #closed = new AbortController();
  #transcript: LiveTranscript | undefined;

  constructor(
    api: LibraryApi,
    taskId: string,
    /** The stored record then carries the transcript. */
    private readonly finished: () => void,
  ) {
    super();
    this.#api = api;
    this.#path = livePath(taskId);
    this.own(() => this.#closed.abort());
    void this.#follow();
  }

  get transcript(): LiveTranscript | undefined {
    return this.#transcript;
  }

  #show(transcript: LiveTranscript | undefined): void {
    if (this.disposed) return;
    this.#transcript = transcript;
    this.changed();
  }

  async #follow(): Promise<void> {
    const { signal } = this.#closed;
    while (!signal.aborted) {
      try {
        const now = await this.#api.json("GET", this.#path, liveSchema, { signal });
        if (now.state !== "running") break;
        this.#show(now);
        if (await this.#listen(signal)) break;
      } catch (error) {
        if (isAbort(error)) return;
        // Nothing runs under this name: it ended, or this library keeps no live transcript.
        if (error instanceof LibraryRefusal && error.status === 404) break;
      }
      await pause(AGAIN_MS, signal);
    }
    if (signal.aborted) return;
    const followed = this.#transcript !== undefined;
    this.#show(undefined);
    if (followed) this.finished();
  }

  /** Resolves to whether the answer is finished, rather than the stream lost. */
  async #listen(signal: AbortSignal): Promise<boolean> {
    for await (const { event, data } of this.#api.events("GET", `${this.#path}/events`, {
      signal,
    })) {
      if (event === "done") return true;
      if (event === "snapshot") this.#show(liveSchema.parse(JSON.parse(data)));
      const shown = this.#transcript;
      if (!shown) continue;
      if (event === "begin") {
        const { provider, model } = liveSchema
          .pick({ provider: true, model: true })
          .parse(JSON.parse(data));
        this.#show({ ...shown, provider, model });
      } else if (event === "messages") {
        const { from, messages, omittedParts } = liveChange.parse(JSON.parse(data));
        // A change that starts past what is known means one was missed: read everything again.
        if (from > shown.messages.length) return false;
        this.#show({
          ...shown,
          messages: [...shown.messages.slice(0, from), ...messages],
          omittedParts,
        });
      }
    }
    return false;
  }
}
