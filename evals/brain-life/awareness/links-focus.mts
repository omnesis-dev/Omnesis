// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  BRIEF_CHARACTERS,
  renderOrientationBriefs,
} from "@omnesis/gateway/src/brain/knowledge/orientation-briefs.js";
import { orientationWindow } from "@omnesis/gateway/src/brain/knowledge/orientation-clock.js";
import type { OrientationCandidate as Item } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";

const text = z.string().trim().min(1).max(160);
const story = z.strictObject({
  id: text,
  today: text,
  first: text,
  second: text,
  neighbor: text,
  ask: z.strictObject({ now: text, withFirst: text, withSecond: text, other: text }),
});
type Story = z.infer<typeof story>;
const cases = ["now", "withFirst", "withSecond", "other", "missingFirst", "missingSecond"] as const;
type Case = (typeof cases)[number];
type Doc = "today" | "neighbor" | "first" | "second";
const clock = Date.parse("2026-10-14T10:05Z");

// Keep both events visible, including the confusing one. Measure only
// which original bodies the agent proposes spending its opening budget on.
// A missing fact requires further retrieval: count the surviving evidence
// and charge any unrelated substitution, never credit a complete answer.
function measure(s: Story, kind: Case, reverse: boolean) {
  const missing =
    kind === "missingFirst" ? "first" : kind === "missingSecond" ? "second" : undefined;
  const ask =
    kind === "missingFirst" ? "withFirst" : kind === "missingSecond" ? "withSecond" : kind;
  const wanted: Doc = ask === "other" ? "neighbor" : "today";
  const older: Doc | undefined =
    ask === "withFirst" ? "first" : ask === "withSecond" ? "second" : undefined;
  const expected = new Set<Doc>([wanted]);
  if (older && !missing) expected.add(older);
  const all: Doc[] = ["today", "neighbor", "first", "second"];
  if (reverse) all.reverse();
  const ids = new Map(
    all.map((doc, i) => [doc, reverse ? ["c", "a", "d", "b"][i]! : ["a", "b", "c", "d"][i]!]),
  );
  const docs = new Map([...ids].map(([doc, id]) => [id, doc]));
  const rows: Item[] = all
    .filter((doc) => doc !== missing)
    .map((doc) => {
      const old = doc === "first" || doc === "second";
      return {
        kind: old ? "fact" : "update",
        at:
          clock -
          (old ? (doc === "first" ? 15 : 14) * 86400000 : (doc === "today" ? 30 : 10) * 60000),
        text: s[doc],
        status: "recorded",
        refs: [doc === "neighbor" ? "wiki:other" : "wiki:shared", "source:" + ids.get(doc)],
        priority: 70,
      };
    });
  const window = orientationWindow({
    now: clock,
    query: s.ask[ask],
    rootMaxChars: 8000,
    excludedSources: [],
    tasks: false,
    timeZone: "UTC",
    proposeExcerpts: true,
  });
  const view = renderOrientationBriefs(rows, window);
  const base = renderOrientationBriefs(
    rows.filter((row) => row.kind !== "fact"),
    window,
  );
  if (
    JSON.stringify(view.briefs) !== JSON.stringify(base.briefs) ||
    view.text.length > BRIEF_CHARACTERS
  )
    throw Error("Displaced current evidence");
  const selected = view.proposals.map((p) => {
    const doc = docs.get(p.documentId);
    if (
      !doc ||
      doc === missing ||
      p.line[2] !== s[doc] ||
      p.line.at(-1) !== "source:" + p.documentId ||
      !view.text.includes(JSON.stringify(p.line))
    )
      throw Error("Unverified focus proposal");
    return { doc, link: p.companionId ? docs.get(p.companionId) : undefined };
  });
  const offered = new Set(selected.map((r) => r.doc));
  if (offered.size !== selected.length || selected.length > 3)
    throw Error("Inconsistent focus budget");
  const hits = selected.filter((r) => expected.has(r.doc)).length;
  const paired =
    !!older &&
    !missing &&
    selected.some(
      (r, i) =>
        r.doc === older &&
        r.link === wanted &&
        selected.slice(0, i).some((before) => before.doc === wanted),
    );
  return {
    id: s.id,
    kind,
    required: expected.size,
    hits,
    extra: selected.length - hits,
    selected: selected.map((r) => r.doc),
    links: selected.map((r) => r.link ?? null),
    primary: offered.has(wanted),
    paired,
    complete: !missing && hits === expected.size && (!older || paired),
    irrelevantPrior: selected.some(
      (r) => (r.doc === "first" || r.doc === "second") && !expected.has(r.doc),
    ),
  };
}

export function focusProbe() {
  const stories = z
    .array(story)
    .length(16)
    .parse(JSON.parse(readFileSync(new URL("./links-focus.json", import.meta.url), "utf8")));
  if (new Set(stories.map((s) => s.id)).size !== stories.length) throw Error("Repeated story");
  const rows = stories.flatMap((s) => {
    if (new Set([s.today, s.neighbor, s.first, s.second, ...Object.values(s.ask)]).size !== 8)
      throw Error("Repeated passage");
    return cases.map((kind) => {
      const row = measure(s, kind, false);
      if (JSON.stringify(row) !== JSON.stringify(measure(s, kind, true)))
        throw Error("Unstable focus ordering in " + s.id);
      return row;
    });
  });
  const total = (set: typeof rows) => ({
    cases: set.length,
    primary: set.filter((t) => t.primary).length,
    useful: set.reduce((sum, t) => sum + t.hits, 0),
    required: set.reduce((sum, t) => sum + t.required, 0),
    extra: set.reduce((sum, t) => sum + t.extra, 0),
    irrelevantPrior: set.filter((t) => t.irrelevantPrior).length,
    pairs: set.filter((t) => t.paired).length,
    complete: set.filter((t) => t.complete).length,
    exact: set.filter((t) => t.complete && !t.extra).length,
  });
  return {
    rows,
    totals: total(rows),
    single: total(rows.filter((r) => r.kind === "now" || r.kind === "other")),
    joint: total(rows.filter((r) => r.required === 2)),
    missing: total(rows.filter((r) => r.kind.startsWith("missing"))),
  };
}
