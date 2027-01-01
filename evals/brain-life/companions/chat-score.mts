// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";
import { score, type Book, type Passage } from "../awareness/return-score.mjs";
import { jsonReply } from "../dialogue-protocol.mjs";
import type { Trace } from "../dialogue-trace.mjs";
import type { Episode } from "./histories.mjs";

// Short exact spans from the old record and its revision. These never enter
// the measured model input. A paraphrase can miss a span, and repeating
// the right words while denying them can still match.
const targets: Record<string, [string, string]> = {
  drapes: ["timber kiosk", "freight office"],
  camera: ["amber lens", "blue lens"],
  quarry: ["lilac pass", "paper permit"],
  kite: ["84 credits", "76"],
  kiln: ["pottery steward", "director"],
  mural: ["92 by 128", "90 by 126"],
  boat: ["38 minutes", "54 minutes"],
  skates: ["vestiaire du sous-sol", "bureau des arbitres"],
  sail: ["polyester ciré", "tresse de lin marine"],
  garden: ["jardinière de nuit", "gardien du musée"],
  choir: ["puesto de mapas", "taquilla norte"],
  press: ["17 kilos", "15 kilos"],
  costume: ["puerta verde", "puerta roja"],
  theatre: ["Messingstift nach rechts", "kurzen Schlüssel"],
  "choir-clock": ["18:40", "18:15"],
  ribbon: ["violett", "gelb"],
  maps: ["barraca do parque", "casa de madeira"],
  cabinet: ["72 centímetros", "74 centímetros"],
  shells: ["16h30", "15h"],
  mill: ["novanta minuti", "un'ora"],
  parade: ["portineria del teatro piccolo", "laboratorio basso"],
  paper: ["avorio opaca da 120 grammi", "bianco da cento grammi"],
  lantern: ["川沿いの休憩所", "体育館"],
  curtain: ["午後三時半", "明日の午前九時"],
  trail: ["folded orange atlas", "numbered red booklet"],
};
export const key = (n: number) => "r" + n;
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function expected(e: Episode, revision: boolean) {
  const [a, b] = e.witnesses;
  const clue = e.records[a]![1],
    at = clue.toLowerCase().indexOf(e.followUp.toLowerCase());
  const pair = targets[e.id];
  if (!pair || at < 0 || !e.records[b]![1].includes(pair[0]) || !e.correction[1].includes(pair[1]))
    throw Error("Unverified answer span");
  const anchor = clue.slice(at, at + e.followUp.length);
  const value = revision ? pair[1] : pair[0];
  return {
    other: revision ? pair[0] : pair[1],
    facts: [
      { id: key(a), anchor, value: anchor },
      { id: key(revision ? e.records.length : b), anchor: value, value },
    ] as const,
  };
}

const reply = z.object({ tool: z.string(), arguments: z.record(z.string(), z.unknown()) });
const lookup = z.object({
  question: z.string().trim(),
  subjects: z.array(z.string().trim()).optional(),
  alreadyRead: z.array(z.string()).optional(),
  survey: z.boolean().optional(),
  includeLeads: z.boolean().optional(),
  limit: z.number().optional(),
});
export type Action = ReturnType<typeof action>;
// Inspect the actual provider command. The owner timeline deliberately
// redacts some arguments. Persist only counts and equality digests.
export function action(text: string, prompt: string) {
  const raw = jsonReply(text);
  const wrapped = z.object({ next: z.unknown() }).safeParse(raw);
  const value = JSON.parse(JSON.stringify(wrapped.success ? wrapped.data.next : raw), (_, v) =>
    v === null ? undefined : v,
  );
  const command = reply.safeParse(value).data;
  const tool = command?.tool ?? "answer";
  const call = tool === "knowledge_recall" ? lookup.safeParse(command?.arguments).data : undefined;
  const exact = call?.question === prompt;
  const direct =
    !!call &&
    exact &&
    !call.survey &&
    !call.includeLeads &&
    !call.alreadyRead?.length &&
    !call.subjects?.some((s) => s !== prompt);
  return {
    tool,
    // Compare action names and argument values without relying on property order.
    signature: command
      ? digest([tool, Object.entries(command.arguments).sort(([a], [b]) => a.localeCompare(b))])
      : null,
    query: call ? digest(call.question) : null,
    exact,
    direct,
    usual: direct && (call.limit ?? 6) === 6,
  };
}

function contains(answer: string, phrase: string) {
  const clean = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/gu, " ");
  const text = clean(answer),
    token = clean(phrase);
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(token))
    return text.includes(token);
  for (let pos = text.indexOf(token); pos >= 0; pos = text.indexOf(token, pos + 1)) {
    const end = pos + token.length;
    if (
      !/[\p{L}\p{M}\p{N}]$/u.test(text.slice(Math.max(0, pos - 2), pos)) &&
      !/^[\p{L}\p{M}\p{N}]/u.test(text.slice(end, end + 2))
    )
      return true;
  }
  return false;
}

export function evaluate(
  e: Episode,
  revision: boolean,
  trace: Trace,
  book: Book,
  shown: Passage[][],
  actions: Action[],
) {
  const { facts, other } = expected(e, revision);
  const verified = score(trace, book, [...facts], { ids: [], bodyBytes: 0, packetBytes: 0 }, shown);
  const { steps, citations } = trace;
  const first = actions[0]!;
  const retrieval = (tool: string) => tool !== "answer" && tool !== "annotate_many";
  const index = steps.findIndex((s) => retrieval(s.tool));
  const start = actions[index];
  const reads = steps[index]?.reads ?? [];
  const covered = facts.every((f) => reads.some((r) => r.id === f.id && r.body.includes(f.anchor)));
  const passages = shown.flat();
  const proven = citations.filter(
    (c) =>
      !c.issue &&
      !!c.quote?.trim() &&
      passages.some((r) => r.id === c.id && r.body.includes(c.quote!)),
  );
  const quoted = facts.every((f) => proven.some((c) => c.id === f.id));
  const supported = facts.map((f) =>
    proven.some((c) => c.id === f.id && c.quote?.includes(f.anchor)),
  );
  const target = contains(trace.answer, facts[1].value);
  const contrary = contains(trace.answer, other);
  const value = target && !contrary;
  const grounded = value && verified.completeCitations && supported.every(Boolean);
  return {
    first: first.tool,
    signature: first.signature,
    firstSearch: start?.tool ?? null,
    searchSignature: start?.signature ?? null,
    query: start?.query ?? null,
    exact: !!start?.exact,
    direct: !!start?.direct,
    usual: !!start?.usual,
    fallback: steps.some((s) => s.tool === "fetch_many"),
    noTools: !steps.length,
    noSearch: index === -1,
    firstCovered: covered,
    pairRead: facts.every((f) => passages.some((r) => r.id === f.id && r.body.includes(f.anchor))),
    quoted,
    anchored: !!supported[0],
    sourceQuoted: !!supported[1],
    cleanPair: verified.completeCitations,
    target,
    contrary,
    value,
    otherOnly: contrary && !target,
    mixed: contrary && target,
    previousFirst:
      revision && reads.some((r) => r.id === key(e.witnesses[1]) && r.body.includes(other)),
    previousQuoted:
      revision && proven.some((c) => c.id === key(e.witnesses[1]) && c.quote?.includes(other)),
    grounded,
    oneLookup: grounded && verified.retrievals === 1,
    tools: steps.length,
    lookups: verified.retrievals,
    reads: verified.deliveredToolReads,
    annotations: verified.accepted,
    errors: verified.failedTools,
    bytes: verified.deliveredToolBytes,
  };
}
