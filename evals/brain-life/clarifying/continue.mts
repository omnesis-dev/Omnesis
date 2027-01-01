// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Transport experiment. The gateway is still the only party that can
 * record a citation, persist a question or accept a fused answer. */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { jsonReply, MAX_ROUNDS, type RunModel } from "../dialogue-protocol.mjs";
import { digest } from "../dialogue-run.mjs";
import {
  compile,
  draft,
  guidance,
  direct,
  naming,
  namedDelivery,
  byOutcome,
  outcomes,
  outcomeGuide,
  namingGuide,
  seek,
  type Ask,
  type RecordProof,
  type Reply,
} from "./draft.mjs";

const offer = z.object({
  properties: z.object({ next: z.object({ anyOf: z.array(z.record(z.string(), z.unknown())) }) }),
});
const option = z.object({
  properties: z.object({ tool: z.object({ enum: z.tuple([z.string()]) }) }),
});
const lookups = new Set(["knowledge_recall", "knowledge_fetch", "search_many", "fetch_many"]);
const insufficient = z.strictObject({ insufficient: z.string().trim().min(1).max(400) });
type Format = "draft" | "names" | "outcomes";
type Method = Format | "prefetch";
type Step = "seek" | Format;
const lookup = z.strictObject({ tool: z.string(), arguments: z.record(z.string(), z.unknown()) });
const decision = {
  seek: z.strictObject({ next: lookup }),
  outcomes: z.strictObject({ next: z.union([lookup, outcomes, insufficient]) }),
  names: z.strictObject({ next: z.union([lookup, direct, naming, insufficient]) }),
  draft: z.strictObject({ next: z.union([lookup, draft, insufficient]) }),
};
const message = z.object({
  role: z.string(),
  content: z.string().nullable(),
  tool_calls: z
    .array(
      z.object({
        id: z.string(),
        function: z.object({ name: z.string(), arguments: z.string() }),
      }),
    )
    .optional(),
  tool_call_id: z.string().optional(),
});
type Conversation = z.infer<typeof message>[];
const recorded = z.object({
  kind: z.literal("annotate.batch"),
  items: z.array(
    z.object({
      kind: z.literal("annotate.recorded"),
      documentId: z.string(),
      quote: z.string(),
      ref: z.object({ documentId: z.string() }),
    }),
  ),
});
const asked = z.object({
  kind: z.literal("structured"),
  resultType: z.literal("conversation.clarification"),
  data: z.object({ id: z.uuid() }).passthrough(),
});
type Action = RecordProof | Ask;
type Tail = [Ask, Reply] | [Reply];
type Pending = { prefix: string; sent: Action; tail: Tail };

// The ordinary conversation bridge has independently validated the envelope,
// history, registered source identities, exact projected card and tool IDs.
// Require the actual successful receipts too. Drop the continuation wholesale
// on a failure. A later user message can never complete a previous plan.
function accepted(p: Pending, history: Conversation) {
  const calls = history.at(-2)?.tool_calls,
    receipt = history.at(-1);
  if (
    history.length < 3 ||
    receipt?.role !== "tool" ||
    !receipt.content ||
    history.at(-2)?.role !== "assistant" ||
    calls?.length !== 1 ||
    digest(history.slice(0, -2)) !== p.prefix
  )
    return false;
  const call = calls[0]!;
  if (
    !call.id ||
    receipt.tool_call_id !== call.id ||
    call.function.name !== p.sent.tool ||
    !isDeepStrictEqual(JSON.parse(call.function.arguments), p.sent.arguments)
  )
    return false;
  const raw: unknown = JSON.parse(receipt.content);
  if (p.sent.tool === "ask_clarification") return asked.safeParse(raw).success;
  const result = recorded.safeParse(raw);
  const expected = p.sent.arguments.annotations;
  return (
    result.success &&
    result.data.items.length === expected.length &&
    result.data.items.every(
      (r, i) =>
        r.documentId === expected[i]!.documentId &&
        r.ref.documentId === r.documentId &&
        r.quote === expected[i]!.quote,
    )
  );
}

// Use the actual tool schemas. This is a replacement for how the reader
// groups its final actions. Its lookup actions and round limits are the same.
export function planOffer(schema: unknown, step: Step = "draft") {
  const { anyOf } = offer.parse(schema).properties.next;
  const available = new Set<string>();
  const reads = anyOf.filter((item) => {
    const tool = option.safeParse(item);
    if (!tool.success) return false;
    const name = tool.data.properties.tool.enum[0];
    available.add(name);
    return lookups.has(name);
  });
  const strict = (value: z.ZodType) => {
    const { $schema, ...body } = z.toJSONSchema(value, { target: "draft-7" });
    if (!$schema) throw Error("Invalid response schema");
    return body;
  };
  const endings =
    step === "seek"
      ? []
      : step === "names"
        ? [direct, naming, insufficient]
        : step === "outcomes"
          ? [outcomes, insufficient]
          : [draft, insufficient];
  return {
    available,
    format: {
      type: "object",
      properties: { next: { anyOf: [...reads, ...endings.map(strict)] } },
      additionalProperties: false,
      required: ["next"],
    },
  };
}

const free = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
const encode = (next: unknown) => JSON.stringify({ next });
export function planned(base: RunModel, method: Method = "draft"): RunModel {
  let pending: Pending | undefined;
  return async (system, input, signal, schema, cited) => {
    const last = pending;
    pending = undefined;
    signal.throwIfAborted();
    const history = z.array(message).parse(JSON.parse(input));
    const user = history.findLastIndex((m) => m.role === "user");
    const left = MAX_ROUNDS - (history.length - 1 - user) / 2;
    if (user < 0 || left < 1 || !Number.isInteger(left)) throw Error("Unexpected turn history");
    const formatAfterRead = method === "prefetch" ? "outcomes" : method;
    const step: Step = method !== "draft" && user === history.length - 1 ? "seek" : formatAfterRead;
    const { format, available } = planOffer(schema, step);
    if (last && accepted(last, history)) {
      const [next, reply] = last.tail;
      if ("answer" in next) return { ...free, text: encode(next) };
      if (available.has(next.tool) && reply && left >= 2) {
        pending = { prefix: digest(history), sent: next, tail: [reply] };
        return { ...free, text: encode(next) };
      }
    }
    if (left < 3 || !available.has("annotate_many") || !available.has("ask_clarification"))
      return base(system, input, signal, schema, cited);
    // Every question in this bank requires personal evidence. Start
    // the first read locally using the last two owner messages only.
    // No earlier answer, candidate, document or private key is a hint.
    if (method === "prefetch" && step === "seek" && available.has("knowledge_recall")) {
      const question = history
        .filter((m) => m.role === "user")
        .slice(-2)
        .map((m) => m.content?.trim())
        .join("\n")
        .trim();
      if (history[user]!.content?.trim() && question.length <= 640) {
        return {
          ...free,
          text: encode({ tool: "knowledge_recall", arguments: { question, limit: 8 } }),
        };
      }
    }
    const instructions =
      step === "seek"
        ? seek
        : step === "names"
          ? namingGuide
          : step === "outcomes"
            ? outcomeGuide
            : guidance;
    if (!format.properties.next.anyOf.length) return base(system, input, signal, schema, cited);
    const out = await base(system + "\n" + instructions, input, signal, format, cited);
    let text = "";
    try {
      const { next } = decision[step].parse(jsonReply(out.text));
      if ("tool" in next) {
        if (lookups.has(next.tool) && available.has(next.tool)) text = encode(next);
      } else if ("insufficient" in next) {
        text = encode({ answer: next.insufficient });
      } else {
        const [sent, ...tail] =
          step === "draft"
            ? compile(draft.parse(next), !!cited, left)
            : "groups" in next
              ? byOutcome(next, history[user]!.content ?? "", !!cited, left)
              : namedDelivery(next, !!cited, left);
        if (tail.length) pending = { prefix: digest(history), sent, tail };
        text = encode(sent);
      }
    } catch {
      // Preserve paid usage on malformed or inconsistent decisions. The
      // ordinary bridge rejects the empty translation. Do not silently retry.
    }
    return { ...out, text };
  };
}

// Exercise both continuations with real gateway receipts but no model.
// Derive two labels from the first visible body. They are transport
// placeholders, never a score or part of the paid schema.
export function scripted(run: RunModel, method: Method = "draft"): RunModel {
  return async (...args) => {
    const out = await run(...args);
    const history = z.array(message).parse(JSON.parse(args[1]));
    const response = z
      .object({
        tool: z.string().optional(),
        arguments: z.unknown(),
        answer: z.string().optional(),
      })
      .parse(jsonReply(out.text));
    if (response.tool !== "annotate_many") {
      return { ...out, text: encode(response.tool ? response : { insufficient: response.answer }) };
    }
    const { documentId, quote } = z
      .object({ annotations: z.array(z.object({ documentId: z.string(), quote: z.string() })) })
      .parse(response.arguments).annotations[0]!;
    const first = history.filter((m) => m.role === "user").length === 1;
    const candidates = ["A", "B"].map((label, i) => ({
      label,
      result: first ? i + 1 : 1,
      identity: first
        ? [{ documentId, quote: i === 0 ? quote.slice(0, 32) : quote.slice(-32) }]
        : [],
    }));
    const proposal: z.infer<typeof draft> = {
      scope: "one",
      candidates,
      question: first ? "Which set?" : "",
      facts: first ? [] : [{ proof: [{ documentId, quote }], say: "Synthetic transport check." }],
    };
    if (method === "outcomes" || method === "prefetch") {
      const names = first
        ? candidates.flatMap((c) => c.identity)
        : [{ documentId, quote: quote.slice(0, 32) }];
      return {
        ...out,
        text: encode({
          groups: names.map((name) => ({
            names: [name],
            facts: [{ proof: [{ documentId, quote }], say: "Synthetic transport check." }],
          })),
          prompt: "Which set?",
          compareWords: "",
        }),
      };
    }
    const decision =
      method === "draft"
        ? proposal
        : first
          ? {
              names: candidates.flatMap((c) => c.identity),
              question: proposal.question,
            }
          : { facts: proposal.facts };
    return { ...out, text: encode(decision) };
  };
}
