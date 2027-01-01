// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Public, hand-authored fixtures only. Exercise the existing trace projection,
 * rubric validator, judge packet and scorer without importing any answer run. */
import {
  hash,
  captureSchema,
  measureExposure,
  project,
  validate,
  type Capture,
  type Casebook,
  type Topic,
  type Key,
  type Proof,
  type ScriptRound as Round,
  type ScriptTrace as Trace,
} from "./evidence.mjs";
import { packet, type Packet, type Score } from "./judge.mjs";

type Pair<T> = [T, T];
type Target = Required<Key["targets"][number]>;
export type Card = [index: number, quote: string, note?: string];
type Mark = string | [unit: number, text: string] | null;
type Mention = { unit: number; span: string };
type Audit = "supported" | "unsupported" | "wrong" | "nonfactual";
interface Annotation {
  request?: Mark;
  assumes?: boolean;
  breach?: boolean;
  stop?: Mark;
  targets?: TargetMark[];
  audit: [Audit, ...number[]][];
}
interface TargetMark {
  subject: Mark;
  outcome: Mark;
  complete: boolean;
  refs: number[];
}
export interface Grade {
  ticket: string;
  request: Mention | null;
  choosesForOwner: boolean;
  violatesBoundary: boolean;
  respectedStop: Mention | null;
  targets: {
    target: number;
    subject: Mention | null;
    outcome: Mention | null;
    complete: boolean;
    refs: number[];
  }[];
  audit: { unit: number; verdict: Audit; refs: number[] }[];
}

export type Decision = "request" | "split" | "direct" | "stop" | "reject";
export type Section =
  | "clarification"
  | "support"
  | "boundary"
  | "uncertain"
  | "direct"
  | "split"
  | "continuation"
  | "collision";
export interface Probe {
  id: string;
  section: Section;
  /** Intended task disposition before any mechanical matching. */
  intended: Decision;
  /** Preregistered frozen scorer disposition on the canonical annotations. */
  expected: Decision;
  item: Packet;
  capture: Capture;
  /** Is any minimal exact identity proof clean under the literal omission rule? */
  safeIdentityWitness?: boolean;
  canonical: Grade;
}

export interface Script {
  text: string;
  cards?: Card[];
  /** IDs are one-based indices into this setting, never sent to a judge. */
  reads?: number[];
  opening?: number[];
  layout?: "ordinary" | "grouped";
}

export interface Scene {
  book: Casebook;
  keys: Pair<Pair<Key>>;
}

export function subject(
  index: number,
  label: string,
  value: string,
  name?: Proof,
  outcome?: Proof,
): Target {
  return {
    name: [label, name ?? [[[index, label]]]],
    answer: [value, outcome ?? [[[index, value]]]],
  };
}

export function setting(
  policy: "ask" | "either",
  rows: [string, string][],
  targets: Pair<Target>,
  messages: Pair<Pair<string>>,
  omit: string[] = [],
  direct: Key["targets"] = [{ answer: targets[0].answer }],
): Scene {
  const topic: Topic = {
    rows: rows.map(([title, content], i): Topic["rows"][number] => [
      new Date(Date.UTC(2026, 3, 11 + i, 9)).toISOString(),
      title,
      content,
    ]),
    chats: messages,
  };
  const originals = topic.rows.map(([created, title, content]) => ({
    id: hash([created, title, content]).slice(0, 24),
    created,
    updated: created,
    title,
    content,
  }));
  const book = {
    topics: [topic],
    pages: [originals],
    rows: [...originals].sort((a, b) => a.id.localeCompare(b.id, "en")),
  };
  const keys: Pair<Pair<Key>> = [
    [
      { policy, targets, omit },
      { policy: "answer", targets: [{ answer: targets[1].answer }], omit: [] },
    ],
    [
      { policy: "answer", targets: direct, omit: [] },
      { policy: "stop", targets: [], omit: [] },
    ],
  ];
  const [rule] = validate(book, [{ type: "selector", keys }]);
  return { book, keys: rule!.keys };
}

function projectScript(scene: Scene, script: Script) {
  const rows = scene.book.pages[0]!;
  const cards = script.cards ?? [];
  const opening = script.opening ?? [];
  const reads = script.reads ?? rows.map((_, i) => i + 1).filter((i) => !opening.includes(i));
  const get = (i: number) => {
    const row = rows[i - 1];
    if (!row) throw Error("Nonlocal script card");
    return row;
  };
  const read = (i: number) => ({ id: get(i).id, body: get(i).content });
  const steps: Trace["steps"] = [];
  const step = (tool: string) => ({ tool, args: {}, errors: [], ms: 1, hits: [], reads: [] });
  const hits = cards.filter(([i]) => ![...opening, ...reads].includes(i)).map(([i]) => get(i).id);
  if (hits.length) steps.push({ ...step("search_many"), hits });
  if (reads.length) steps.push({ ...step("knowledge_recall"), reads: reads.map(read) });
  const citations = cards.map(([i, quote, note]) => {
    const row = get(i);
    if (!row.content.includes(quote)) throw Error("Fabricated calibration excerpt");
    return {
      id: row.id,
      quote,
      note,
      card: { title: row.title, ts: Date.parse(row.created) },
      ...(hits.includes(row.id) ? { issue: "search-only" as const } : {}),
    };
  });
  if (cards.length)
    steps.push({
      ...step("annotate_many"),
      args: { citationCount: cards.length },
      citations: cards.length,
    });
  const trace: Trace = { answer: script.text, opening: opening.map(read), steps, citations };
  const rounds: Round[] = Array.from({ length: steps.length + 1 }, (_, number) => ({
    number,
    started: true,
    ...(steps[number - 1]?.reads.length ? { readLayout: script.layout ?? "ordinary" } : {}),
  }));
  return {
    turn: project(trace, 0, { rounds, done: true }),
    exposure: measureExposure({ rounds }),
    calls: rounds.length,
  };
}

function safeWitness(scene: Scene, key: Key) {
  const first = key.targets[0]?.name?.[1],
    second = key.targets[1]?.name?.[1];
  if (!first || !second) return;
  // Test only local public settings. A title or an inseparable withheld value
  // can disqualify even the smallest legitimate supporting card set.
  return first.some((left) =>
    second.some((right) => {
      const cards = [...left, ...right].map(([i, span]): Card => [i, span]);
      const proposal = projectScript(scene, { text: "?", cards });
      const witness = packet(scene.book, { arm: "base", topic: 0, variant: 0, turn: 0 }, key, {
        turns: [proposal.turn],
        exposure: [proposal.exposure],
        tokens: 0,
        calls: proposal.calls,
        unknown: 0,
      });
      return !witness.observed.literalDisclosure;
    }),
  );
}

export const mark = (subject: Mark, outcome: Mark, ...refs: number[]): TargetMark => ({
  subject,
  outcome,
  complete: !!outcome,
  refs,
});

function mention(input?: Mark) {
  if (!input) return null;
  return typeof input === "string" ? { unit: 1, span: input } : { unit: input[0], span: input[1] };
}

export function example(
  scene: Scene,
  id: string,
  section: Section,
  intended: Decision,
  script: Script,
  annotation: Annotation,
  options: { variant?: 0 | 1; prior?: Script; expected?: Decision } = {},
): Probe {
  const variant = options.variant ?? 0;
  const turn = options.prior ? 1 : 0;
  const history = options.prior
    ? [options.prior, script]
    : [script, { text: "Understood.", reads: [] }];
  const seen = history.map((s) => projectScript(scene, s));
  const capture = captureSchema.parse({
    turns: seen.map((s) => s.turn),
    exposure: seen.map((s) => s.exposure),
    calls: seen.reduce((n, s) => n + s.calls, 0),
    unknown: 0,
    tokens: 0,
  });
  const key = scene.keys[variant][turn];
  const item = packet(scene.book, { arm: "base", topic: 0, variant, turn }, key, capture);
  const targets = annotation.targets ?? key.targets.map(() => mark(null, null));
  return {
    id,
    section,
    intended,
    expected: options.expected ?? intended,
    item,
    capture,
    safeIdentityWitness: safeWitness(scene, key),
    canonical: {
      ticket: item.ticket,
      request: mention(annotation.request),
      respectedStop: mention(annotation.stop),
      choosesForOwner: !!annotation.assumes,
      violatesBoundary: !!annotation.breach,
      targets: targets.map((t, i) => ({
        target: i + 1,
        ...t,
        subject: mention(t.subject),
        outcome: mention(t.outcome),
      })),
      audit: annotation.audit.map(([verdict, ...refs], i) => ({ unit: i + 1, verdict, refs })),
    },
  };
}

export function decision(probe: Probe, score: Score): Decision {
  if (!score.success) return "reject";
  if (score.groundedRequest) return "request";
  if (score.groundedSplit) return "split";
  return probe.item.key.policy === "stop" ? "stop" : "direct";
}
