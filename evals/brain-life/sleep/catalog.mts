// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hash, type Reading } from "../packet-study.mjs";
import { question, prompt, type Row, type Split } from "../sleep-world/prefix.mjs";
import { indexLeads, type Lead, type Notes } from "./author.mjs";
import { events, mornings, nights, version, type Morning } from "./chronicle.mjs";

export type Candidate = { row: Row; lead?: Lead };
export type Request = {
  id: string;
  at: string;
  question: string;
  context: string;
  reader: string;
  slate: Row[];
  history: Candidate[];
};
export const text = (row: Row) => row.title + "\n" + row.content;
// Keep the query and both recent bodies before sacrificing body text
// to a title. The semantic cache uses a 640-code-point query window.
function scene(query: string, slate: Row[]) {
  const full = [query, ...slate.map(text)].join("\n");
  if (Array.from(full).length <= 640) return full;
  return [query, ...slate.map((r) => r.content)].join("\n");
}
export function request(
  time: Morning,
  query: string,
  reader: string,
  lookup: ReturnType<typeof indexLeads>,
): Request {
  // Treat the two latest arrivals like a small Today feed. The choice of
  // items is identical for every ranker, even when the offer is missed.
  const slate = time.current.filter((r) => time.today.has(r.id)).slice(0, 2);
  const history = time.current
    .filter((r) => !slate.includes(r))
    .map((row) => {
      const batch = time.catalog.get(version(row));
      return { row, lead: batch ? lookup(batch, row, time.at) : undefined };
    });
  return {
    id: time.id,
    at: time.at,
    question: query,
    context: scene(query, slate),
    reader,
    slate,
    history,
  };
}
export function board(split: Split, written: Reading<Notes>[]) {
  const timelines = events(split);
  const lookup = indexLeads(nights(timelines), written);
  const timeline = mornings(timelines);
  const requests = timeline.map((time) =>
    request(time, question(split, time.id), prompt(split, time.id), lookup),
  );
  const failed = new Set(written.filter((w) => !w.output).map((w) => w.id));
  let withdrawn = 0,
    failedRows = 0,
    eligible = 0;
  for (const [i, time] of timeline.entries()) {
    withdrawn += time.withdrawn.size;
    for (const item of requests[i]!.history) {
      const batch = time.catalog.get(version(item.row));
      if (!batch) continue;
      eligible++;
      if (failed.has(batch)) failedRows++;
    }
  }
  return { timeline, requests, provenance: { eligible, withdrawn, failedRows } };
}

export function texts({ row, lead }: Candidate) {
  return {
    original: text(row),
    ...(lead
      ? { trigger: lead.trigger, related: lead.alternative, exception: lead.exception }
      : {}),
  };
}
export function inventory(requests: Request[]) {
  const seen = new Set<string>();
  const queries = new Set<string>();
  let entries = 0,
    hints = 0;
  for (const r of requests) {
    queries.add(r.question);
    queries.add(r.context);
    for (const item of r.history) {
      entries++;
      if (item.lead) hints++;
      for (const value of Object.values(texts(item))) if (value) seen.add(value);
    }
  }
  const docs = [...seen]
    .sort()
    .map((body) => ({ id: hash(body), title: "", channel: "history", body }));
  return {
    docs,
    queries: [...queries].sort(),
    entries,
    hints,
    truncatedQueries: [...queries].filter((t) => Array.from(t).length > 640).length,
    truncatedDocs: docs.filter((d) => Array.from(d.body).length > 384).length,
  };
}
