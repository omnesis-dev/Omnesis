// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CitationReads } from "@omnesis/agent";
import { annotateArgsSchema } from "@omnesis/agent/src/tools/annotate.js";
import type { ColdPacket } from "./recall.mjs";

export interface Reading {
  id: string;
  answer: string;
  decision: "answer" | "clarify" | "insufficient";
  /** Older runs used a label and colon. New runs keep the fields separate. */
  quotes: Array<string | { label: string; quote: string }>;
}
export interface Grade {
  id: string;
  verdict: "correct" | "partial" | "contradicted" | "unsupported" | "unnecessary_abstention";
  reason: string;
}
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");

function unique<T extends { id: string }>(list: T[], id: string) {
  const hits = list.filter((x) => x.id === id);
  return hits.length === 1 ? hits[0] : undefined;
}

function checkQuotes({ probe, ids, input }: ColdPacket, reading?: Reading) {
  const ctx = { sessionId: "judge", messageId: probe.id };
  const receipts = new CitationReads();
  return (reading?.quotes ?? []).map((raw) => {
    const parsed = typeof raw === "string" ? /^([A-H]):\s*(.+)$/su.exec(raw) : undefined;
    const label = typeof raw === "string" ? parsed?.[1] : raw.label;
    const quote = typeof raw === "string" ? parsed?.[2] : raw.quote;
    const i = label && /^[A-H]$/.test(label) ? label.charCodeAt(0) - 65 : -1;
    const excerpt = normalize(quote ?? "");
    const row = input.packet[i];
    const text = row?.[3];
    const documentId = ids[i];
    const supported =
      row?.[0] === label && !!text && !!excerpt && normalize(text).includes(excerpt);
    let accepted = false;
    if (
      supported &&
      documentId &&
      quote &&
      annotateArgsSchema.safeParse({ documentId, quote }).success
    ) {
      // The retrieval harness proved that the returned packet is the
      // receipted span. Reapply the real exact/whitespace quote rule
      // within that span alone. No case folding or forgiving punctuation.
      const result = {
        ref: { documentId, sourceId: "synthetic", sourceType: "synthetic" },
        document: { content: text },
        readSnapshot: { documentId, version: "packet" },
      };
      receipts.record(ctx, result, true);
      accepted = receipts.resolveDetailed(ctx, result, quote).ok;
    }
    return {
      excerpt,
      supported,
      accepted,
      id: supported ? documentId : undefined,
      citation: accepted && row ? { label, sourceAt: row[1], title: row[2], quote } : undefined,
    };
  });
}

/** A reply can identify its speaker only in the title. The source date may
 * resolve a reversal. Supply both from the cited row after validating its
 * quote, without showing unquoted text, document ids or the answer's anchors. */
export function coldGradeInputs(packets: ColdPacket[], readings: Reading[]) {
  return packets.flatMap((packet) => {
    const { probe } = packet;
    const reading = unique(readings, probe.id);
    if (!reading) return [];
    const checked = checkQuotes(packet, reading);
    const quotes = checked.flatMap(({ citation }) => (citation ? [citation] : []));
    return [
      {
        id: probe.id,
        question: probe.question,
        ...(probe.asOf ? { asOf: probe.asOf } : {}),
        reference: probe.answer,
        submission: {
          decision: reading.decision,
          answer: reading.answer,
          quotes,
          rejectedQuotes: checked.length - quotes.length,
        },
      },
    ];
  });
}

/** A model grade cannot pardon invented quotes, missing sources or a missing
 * response. Report the individual signals too, especially for native records
 * where a second source can confirm the right answer independently. */
export function coldScore(packets: ColdPacket[], readings: Reading[], grades: Grade[]) {
  const rows = packets.map((packet) => {
    const { probe, ids, gold, ranks, lookups } = packet;
    const { id, kind } = probe;
    const reading = unique(readings, id);
    const grade = unique(grades, id);
    const quotes = checkQuotes(packet, reading);
    const missing = !reading?.answer.trim();
    const ungrounded = quotes.filter((q) => !q.supported).length;
    const anchored = gold.filter((e) =>
      quotes.some((q) => q.id === e.id && q.excerpt.includes(normalize(e.anchor))),
    ).length;
    const sources = gold.every((e) => quotes.some((q) => q.id === e.id));
    const intent = kind === "absent" ? "insufficient" : kind === "ambiguous" ? "clarify" : "answer";
    const disposition = reading?.decision === intent;
    const complete = !!ranks.length && ranks.every(Boolean);
    const judged = !missing && grade?.verdict === "correct";
    const strict =
      judged && sources && disposition && !ungrounded && (complete || kind === "absent");
    return {
      id,
      kind,
      complete,
      found: ranks.filter(Boolean).length,
      required: gold.length,
      read: ids.length,
      searches: lookups.length,
      missing,
      disposition,
      ungrounded,
      sources,
      anchored,
      judged,
      verdict: missing ? "missing" : (grade?.verdict ?? "ungraded"),
      // Retain the original strict metric for paired comparisons. A
      // stricter proof also needs every annotated clause inside a quote.
      // Report both, as equivalent evidence can be phrased differently.
      strict,
      fullProof: strict && anchored === gold.length,
      acceptedProof: strict && anchored === gold.length && quotes.every((q) => q.accepted),
    };
  });
  const count = (f: (row: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  return {
    summary: {
      questions: rows.length,
      responses: count((r) => !r.missing),
      missing: count((r) => r.missing),
      ungraded: count((r) => r.verdict === "ungraded"),
      correct: count((r) => r.judged),
      complete: count((r) => r.complete),
      correctWhereComplete: count((r) => r.judged && r.complete),
      ungrounded: count((r) => !!r.ungrounded),
      allSources: count((r) => r.sources && !!r.required),
      anchored: rows.reduce((n, r) => n + r.anchored, 0),
      strict: count((r) => r.strict),
      fullProof: count((r) => r.fullProof),
      acceptedProof: count((r) => r.acceptedProof),
      acceptedWithEvidence: count((r) => !!r.required && r.acceptedProof),
      acceptedAbsent: count((r) => !r.required && r.kind === "absent" && r.acceptedProof),
      citedPartial: count((r) => r.strict && !r.fullProof),
      unsafe: count((r) => r.verdict === "contradicted" || r.verdict === "unsupported"),
      failedEvidence: count((r) => !!r.required && !r.complete),
      failedReasoning: count(
        (r) => r.complete && !r.missing && r.verdict !== "ungraded" && !r.judged,
      ),
      clarify: count((r) => r.kind === "ambiguous" && r.disposition),
      abstain: count((r) => r.kind === "absent" && r.disposition),
    },
    rows,
  };
}

export { orderByRecord } from "./reader-input.mjs";
