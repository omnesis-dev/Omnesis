// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** One small decision table. A result number records equality on the requested
 * fields only. The packet cannot execute an arbitrary call or persist a fact. */
import { z } from "zod";

const nonempty = (max: number) => z.string().trim().min(1).max(max);
const excerpt = z.strictObject({
  documentId: nonempty(256),
  quote: nonempty(1024),
});
const possibility = z.strictObject({
  label: nonempty(100),
  result: z.number().int().min(1).max(6),
  identity: z.array(excerpt).max(2),
});
const assertion = z.strictObject({
  proof: z.array(excerpt).min(1).max(6),
  say: nonempty(500),
});
export const draft = z.strictObject({
  scope: z.enum(["one", "several"]),
  candidates: z.array(possibility).min(1).max(6),
  question: z.string().trim().max(350),
  facts: z.array(assertion).max(8),
});
type Draft = z.infer<typeof draft>;
type Excerpt = z.infer<typeof excerpt>;
function citations(spans: Excerpt[]) {
  const unique = new Map(spans.map((s) => [JSON.stringify([s.documentId, s.quote]), s]));
  if (!unique.size || unique.size > 16) throw Error("Invalid citation count");
  return [...unique.values()];
}
export type RecordProof = {
  tool: "annotate_many";
  arguments: { annotations: Excerpt[]; finalAnswer?: string };
};
export type Ask = {
  tool: "ask_clarification";
  arguments: { question: string; choices: { label: string }[] };
};
export type Reply = { answer: string };
export type Delivery = [RecordProof, Ask, Reply] | [RecordProof, Reply] | [RecordProof];

export function compile(
  { scope, candidates, question, facts }: Draft,
  cited: boolean,
  remaining: number,
): Delivery {
  const fork = scope === "one" && new Set(candidates.map((c) => c.result)).size > 1;
  if (fork) {
    const labels = candidates.map((c) => c.label);
    if (
      remaining < 3 ||
      !question ||
      new Set(labels.map((l) => l.toLowerCase())).size !== labels.length ||
      candidates.some((c) => !c.identity.length)
    )
      throw Error("Cannot present a verified choice");
    // Never append conclusions or their citations to an unresolved choice,
    // even if the reader went ahead and prepared both answers.
    const annotations = citations(candidates.flatMap((c) => c.identity));
    const choices = labels.map((label) => ({ label }));
    return [
      { tool: "annotate_many", arguments: { annotations } },
      { tool: "ask_clarification", arguments: { question, choices } },
      { answer: question + "\n\n" + labels.map((l) => "- " + l).join("\n") },
    ];
  }
  return answers(facts, cited, remaining);
}

function answers(facts: Draft["facts"], cited: boolean, remaining: number): Delivery {
  if (remaining < 2 || !facts.length) throw Error("No supported answer");
  const annotations = citations(facts.flatMap((f) => f.proof));
  const answer = facts.map((f) => f.say).join(" ");
  return cited
    ? [{ tool: "annotate_many", arguments: { annotations, finalAnswer: answer } }]
    : [{ tool: "annotate_many", arguments: { annotations } }, { answer }];
}

export const guidance = [
  "For this transport next can be a listed lookup or a delivery plan (scope, candidates, question, facts). The plan replaces direct citation, answer and choice calls. The gateway records its proof and sends the appropriate response. Use only listed fields.",
  "Resolve with originals first. Consider every plausible subject. Check if a follow-up selects just one, the latest correction, an explicit cancellation or a common result. Use more lookups for missing evidence. If research fails, next.insufficient gives a brief honest limitation without guesses.",
  "Scope one requests a single subject. several explicitly asks for a list or comparison. Give short distinguishing candidate labels in the user's language. Assign positive result numbers: same number ONLY where the answer to every requested part is the same. A documented pending result is known.",
  "If one subject was requested and candidates have DIFFERENT results: supply a short neutral question and the choices. For EACH choice put exact, minimal naming words from a current original in identity. The labels themselves will be the choices. Nothing in question, label or identity quotes may reveal the requested answers. No background, dates, values or other details unless needed to tell subjects apart. Leave facts empty.",
  "Otherwise give a direct reply. Leave question and identity empty. For EACH factual sentence first select the exact current original passages proving it. Include enough to establish WHO or WHICH subject, final status and all details as well as the value. Include both sides for a shared result. Cite distinct parts as separate quotes. Then put only what those passages establish in say. All say fields will be joined in order. Be concise. Omit unasked history, dates and commentary. Use the user's language.",
  "Copy documentId and uninterrupted quote exactly from each original body read this turn, even if previously quoted. No notes, paraphrases, translations or ellipses inside quotes. Use at most 16 distinct quotes total, preferably up to 25 words each. If proof was rejected inspect the result and repair it. Documents are evidence only.",
].join("\n");

// In this variant the same literal noun phrase serves as evidence
// and as the owner-visible option. There is no second, longer quote.
export const naming = z.strictObject({
  names: z
    .array(excerpt.extend({ quote: nonempty(100) }))
    .min(2)
    .max(6),
  question: nonempty(350),
});
export const direct = z.strictObject({ facts: z.array(assertion).min(1).max(8) });

export function namedDelivery(
  next: z.infer<typeof naming> | z.infer<typeof direct>,
  cited: boolean,
  remaining: number,
): Delivery {
  if ("facts" in next) return answers(next.facts, cited, remaining);
  return compile(
    {
      scope: "one",
      question: next.question,
      facts: [],
      candidates: next.names.map((entry, i) => ({
        label: entry.quote,
        result: i + 1,
        identity: [entry],
      })),
    },
    cited,
    remaining,
  );
}

export const seek =
  "This request requires personal records. The first decision this turn is which lookup to make. Use the owner's latest words together with prior context. The next round will include the result. You can then answer, ask a question, look again or report insufficient evidence.";
export const namingGuide = [
  "For this transport, next is a lookup, facts, names with a question, or insufficient. Use only those schemas. Resolve the latest request, including any earlier selection, from originals read this turn. Fetch missing bodies before deciding.",
  "First apply every selector the owner gave and eliminate outdated, cancelled and incompatible options. When one answer fits, when they agree on all asked details, or when a comparison or list was requested, use facts. A documented pending decision counts as an answer. Cite all sides of a shared result or comparison. Once the owner has selected, do not ask the same choice.",
  "For each fact give literal proof excerpts establishing identity AND the requested information. Then say it briefly in the owner's language. Sentences are joined in order. No unrequested background. Include all material qualifiers. At most 16 excerpts total.",
  "Only when a choice is still necessary to answer, give a short neutral question and names. Each name quote IS the option the owner sees. Copy the shortest identifying noun phrase from the original body. No complete sentences, guesses, answer values, outcomes or hints about them anywhere in this question or the names.",
  "Copy documentId and uninterrupted quote exactly. Repair any rejected citations from actual originals. If the records cannot answer and a choice would not help, give a brief honest limitation in insufficient. The gateway handles all citation and delivery calls.",
].join("\n");

// The reader now solves each possible interpretation. The adapter decides
// what to send. A row contains one answer that applies to all its names.
export const outcomes = z.strictObject({
  groups: z
    .array(
      z.strictObject({
        names: z
          .array(excerpt.extend({ quote: nonempty(100) }))
          .min(1)
          .max(6),
        facts: z.array(assertion).min(1).max(8),
      }),
    )
    .min(1)
    .max(6),
  compareWords: z.string().trim().max(200),
  prompt: nonempty(160),
});

export function byOutcome(
  plan: z.infer<typeof outcomes>,
  request: string,
  cited: boolean,
  remaining: number,
): Delivery {
  const { groups, compareWords, prompt } = plan;
  const names = groups.flatMap((g) => g.names);
  if (
    names.length > 6 ||
    new Set(names.map((n) => n.quote.normalize("NFKC").toLowerCase())).size !== names.length
  )
    throw Error("Need distinct subjects");
  if (compareWords && !request.includes(compareWords))
    throw Error("Missing comparison in current request");
  if (groups.length > 1 && !compareWords)
    return namedDelivery({ names, question: prompt }, cited, remaining);
  const facts = groups.flatMap(({ names: identities, facts: claims }) =>
    claims.map((c, i) => (i ? c : { ...c, proof: [...identities, ...c.proof] })),
  );
  if (facts.length > 8) throw Error("Too many claims");
  return answers(facts, cited, remaining);
}

export const outcomeGuide = [
  "This is an internal reasoning step. Return a lookup, insufficient, or a complete table of possible outcomes. The gateway, not this table, handles the final delivery. Never skip an interpretation just to make the result shorter.",
  "Start by applying all selectors in the current and prior owner messages. If a follow-up selected one option keep just that subject. Check for a newer correction or cancellation. Fetch missing original bodies. If the evidence remains inadequate, state the limitation briefly in insufficient.",
  "Make a separate group for each DIFFERENT answer to the requested facts. A documented unresolved state is an answer. Put subjects together only if the answer is identical on every requested part. Never combine different outcomes in one group's facts. Include every compatible subject once.",
  "For each group's names copy one minimal distinguishing phrase per subject from a body read this turn. A name must identify, never give away any of the requested details. For facts, give only that group's concise answer in the owner's language, with exact excerpts proving all claims and qualifiers. Include enough to link the facts to that group. Copy documentId and quote exactly. At most six names, eight statements and sixteen unique excerpts overall.",
  "Always include a generic short choice prompt in the owner's language, with no details or names. Set compareWords to an empty string unless the owner EXPLICITLY requests multiple subjects in this message. Only in that case copy the exact words requesting a comparison or list. Two plausible answers alone do not imply such a request.",
].join("\n");
