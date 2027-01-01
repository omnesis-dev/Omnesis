// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type Children } from "../../runtime/element.js";
import type { Formats } from "../../app/formats.js";

const count = z.number().nullish();
const words = z.array(z.string()).nullish();

/** What one stage of a search says about itself, whether it ran or was left out. */
const stage = z.looseObject({
  status: z.string().nullish(),
  reason: z.string().nullish(),
  durationMs: count,
  candidates: count,
  eventDocuments: count,
  ranking: z.string().nullish(),
  embedMs: count,
  sqlMs: count,
  method: z.string().nullish(),
  rrfK: count,
  bm25Weight: count,
  vectorWeight: count,
  temporalWeight: count,
  imageWeight: count,
  resultCount: count,
});
type Stage = z.infer<typeof stage>;

const filters = z.looseObject({
  documentTypes: words,
  sourceIds: words,
  personFilters: z.array(z.looseObject({ roles: words, refs: z.array(z.string()) })).nullish(),
  tags: words,
  dateFrom: z.string().nullish(),
  dateTo: z.string().nullish(),
});

const timeWindow = z.looseObject({
  text: z.string(),
  start: z.string(),
  endExclusive: z.string(),
});

/** The part of a search's answer that explains how it was found. */
export const diagnosticsFields = {
  query: z
    .looseObject({
      original: z.string().nullish(),
      effectiveText: z.string().nullish(),
      parsedFilters: filters.nullish(),
      temporal: z.looseObject({ windows: z.array(timeWindow).nullish() }).nullish(),
    })
    .nullish(),
  timing: z
    .looseObject({
      totalMs: count,
      bm25Ms: count,
      bm25Candidates: count,
      vectorMs: count,
      vectorCandidates: count,
    })
    .nullish(),
  stages: z
    .looseObject({
      bm25: stage.nullish(),
      vector: stage.nullish(),
      temporal: stage.nullish(),
      image: stage.nullish(),
      fusion: stage.nullish(),
    })
    .nullish(),
  models: z.looseObject({ embedding: z.string().nullish() }).nullish(),
};
type Explained = z.infer<z.ZodObject<typeof diagnosticsFields, z.core.$loose>>;

/** How one result earned its place. */
export const scoreBreakdown = z.looseObject({
  bm25Rank: count,
  vectorRank: count,
  temporalRank: count,
  imageRank: count,
  imageStrength: count,
  rrfScore: count,
  rankBonus: count,
  typeBoost: count,
  relevanceBoost: count,
  finalScore: count,
});

/** The filter as the owner typed it, from the roles the library read it as. */
function personFilter(roles: readonly string[] | null | undefined): string {
  if (!roles) return "with";
  const is = (...expected: string[]): boolean =>
    roles.length === expected.length && expected.every((role) => roles.includes(role));
  if (is("recipient", "attendee")) return "to";
  return is("sender", "author", "owner") ? "from" : "person";
}

function filterLine(parsed: z.infer<typeof filters> | null | undefined): string {
  const all = (label: string, values: readonly string[] | null | undefined): string[] =>
    (values ?? []).map((value) => `${label}:${value}`);
  const lines = [
    ...all("type", parsed?.documentTypes),
    ...all("source", parsed?.sourceIds),
    ...(parsed?.personFilters ?? []).flatMap(({ roles, refs }) => all(personFilter(roles), refs)),
    ...all("tag", parsed?.tags),
    ...all("after", parsed?.dateFrom ? [parsed.dateFrom] : []),
    ...all("before", parsed?.dateTo ? [parsed.dateTo] : []),
  ];
  return lines.join(" · ") || "none";
}

/** "last week → 2026-09-28 – 2026-10-04": a phrase about time and the days it covers. */
function windowLine(window: z.infer<typeof timeWindow>, timeZone: string): string {
  // Swedish writes a date the way ISO 8601 does.
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone });
  const first = day.format(Date.parse(window.start));
  const last = day.format(Date.parse(window.endExclusive) - 1);
  return `${window.text} → ${first === last ? first : `${first} – ${last}`}`;
}

function counted(count: number, noun: string, formats: Formats): string {
  return `${formats.number(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function stageLine(report: Stage, formats: Formats, model?: string | null): string {
  if (report.status === "skipped") return report.reason ? `skipped — ${report.reason}` : "skipped";
  const split = [
    report.embedMs != null && `embed=${report.embedMs}ms`,
    report.sqlMs != null && `sql=${report.sqlMs}ms`,
  ].filter(Boolean);
  const parts = [
    model,
    report.candidates != null && counted(report.candidates, "candidate", formats),
    report.durationMs != null && `${report.durationMs}ms`,
    report.eventDocuments != null && `${formats.number(report.eventDocuments)} about the window`,
    report.ranking === "time" && "listed by time",
    split.length > 0 && `(${split.join(", ")})`,
  ].filter(Boolean);
  return parts.join(" · ") || "ran";
}

function fusionLine(report: Stage, formats: Formats): string {
  const results = counted(report.resultCount ?? 0, "result", formats);
  if (report.method === "bm25-only") return `BM25-only → ${results}`;
  if (report.method !== "rrf") return results;
  const settings = [
    report.rrfK != null && `k=${report.rrfK}`,
    report.bm25Weight != null && `bm25=${report.bm25Weight}`,
    report.vectorWeight != null && `vector=${report.vectorWeight}`,
    report.temporalWeight != null && `time=${report.temporalWeight}`,
    report.imageWeight != null && `image=${report.imageWeight}`,
  ].filter(Boolean);
  return `RRF(${settings.join(", ")}) → ${results}`;
}

/** A library that reports no stages still says how long the two searches took. */
const timed = (ms: number | null | undefined, candidates: number | null | undefined) =>
  ms == null ? undefined : { status: "ran", durationMs: ms, candidates };

/** How the library read a search and what each of its stages did: what the web portal shows. */
export function searchDiagnostics(
  { query, timing, stages, models }: Explained,
  { formats, timeZone }: { formats: Formats; timeZone: string },
): Children {
  const windows = query?.temporal?.windows ?? [];
  const bm25 = stages?.bm25 ?? timed(timing?.bm25Ms, timing?.bm25Candidates);
  const vector = stages?.vector ?? timed(timing?.vectorMs, timing?.vectorCandidates);
  const fusion = stages?.fusion;
  const lines: [name: string, title: string, text: string | false | null | undefined][] = [
    ["bm25", "BM25", bm25 && stageLine(bm25, formats)],
    ["vector", "Vector", vector && stageLine(vector, formats, models?.embedding)],
    ["temporal", "Time window", stages?.temporal && stageLine(stages.temporal, formats)],
    ["image", "Image", stages?.image && stageLine(stages.image, formats)],
    ["fusion", "Fusion", fusion?.status === "ran" && fusionLine(fusion, formats)],
  ];
  const ran = lines.filter(([, , text]) => text);
  const line = (name: string, title: string, subtitle: string) =>
    ui.row({ name: `search-diagnostics-${name}`, title, subtitle });
  return [
    ui.group(
      { key: "diagnostics-query", name: "search-diagnostics-query", title: "Query" },
      query?.original != null && line("original", "Original", `“${query.original}”`),
      query?.effectiveText && line("effective", "Effective", `“${query.effectiveText}”`),
      windows.length > 0 &&
        line("time", "Time", windows.map((window) => windowLine(window, timeZone)).join("; ")),
      line("filters", "Filters", filterLine(query?.parsedFilters)),
    ),
    ui.group(
      {
        key: "diagnostics-stages",
        name: "search-diagnostics-stages",
        title: "Stages",
        description: timing?.totalMs == null ? undefined : `Took ${timing.totalMs}ms`,
      },
      ran.length > 0
        ? ran.map(([name, title, text]) => line(name, title, text as string))
        : line("none", "None", "no stages ran"),
    ),
  ];
}

/** "BM25: #4 · Vec: #1 · Final: 0.0325": the ranks and scores behind one result. */
export function scoreLine(score: z.infer<typeof scoreBreakdown> | null | undefined): string {
  if (!score) return "";
  const rank = (label: string, value: number | null | undefined) =>
    value != null && `${label}: #${value}`;
  const boost = (label: string, value: number | null | undefined) =>
    value != null && `${label}: ${value.toFixed(3)}x`;
  return [
    rank("BM25", score.bm25Rank),
    rank("Vec", score.vectorRank),
    rank("Time", score.temporalRank),
    rank("Image", score.imageRank),
    score.imageStrength != null && `Match strength: ${score.imageStrength.toFixed(2)}`,
    score.rrfScore != null && `RRF: ${score.rrfScore.toFixed(4)}`,
    score.rankBonus != null && `Rank bonus: +${score.rankBonus.toFixed(3)}`,
    boost("Type", score.typeBoost),
    boost("Relevance", score.relevanceBoost),
    score.finalScore != null && `Final: ${score.finalScore.toFixed(4)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
