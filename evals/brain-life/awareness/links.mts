// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  BRIEF_CHARACTERS,
  renderOrientationBriefs,
} from "@omnesis/gateway/src/brain/knowledge/orientation-briefs.js";
import { orientationWindow } from "@omnesis/gateway/src/brain/knowledge/orientation-clock.js";
import { focusProbe } from "./links-focus.mjs";
import { episodes, type Episode } from "./links-story.mjs";
import type { OrientationCandidate as Item } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";

const now = Date.parse("2026-10-14T10:05Z");
const settings = {
  now,
  rootMaxChars: 8000,
  excludedSources: [],
  tasks: false,
  timeZone: "UTC",
  proposeExcerpts: true,
};
const day = 86_400_000;

// Collected independently of the first twelve. Nearby records can
// also mention today. Place both records on the same local date, vary
// which arrived first and align appointment intervals to their text.
export function sameDay(kind: "same-day" | "companions" = "same-day"): Episode[] {
  const text = z.string().trim().min(1).max(160);
  const input = readFileSync(
    new URL(
      kind === "companions" ? "./links-companions.json" : "./links-day.json",
      import.meta.url,
    ),
    "utf8",
  );
  const minute = z.number().int().min(0).max(1440);
  const rows = z
    .array(
      z.strictObject({
        id: text,
        question: text,
        scheduled: z.boolean(),
        appointment: z.tuple([minute, minute]).optional(),
        current: text,
        background: text,
        previous: text,
        undated: text,
        nearby: text,
        side: text,
        compare: text,
      }),
    )
    .length(kind === "companions" ? 14 : 18)
    .parse(JSON.parse(input));
  return rows.map((e, i) => {
    const { appointment } = e;
    if (e.scheduled !== !!appointment || (appointment && appointment[0] >= appointment[1]))
      throw Error("Missing or invalid appointment interval");
    return { ...e, nearbyMinutesAgo: i % 2 ? 10 : 70 };
  });
}
export const variants = [
  "standing",
  "previous",
  "both",
  "ambiguous",
  "unrelated",
  "undated",
  "mixed",
] as const;
type Variant = (typeof variants)[number];
// These fixture rows put the background on only one subject. A second
// current document can appear in the same opening as a distractor.
export function proposedPair(rows: readonly { ref: string; companion?: string }[]) {
  const current = rows.findIndex((r) => r.ref === "source:a");
  const prior = rows.findIndex((r) => r.ref === "source:c");
  return current >= 0 && prior > current && rows[prior]!.companion === "source:a";
}

// Score both the displayed history and its separate proposal to open an
// original. Repeat with reversed IDs and order to catch accidental tie breaks.
function assess(e: Episode, variant: Variant, reverse: boolean) {
  const window = orientationWindow({ ...settings, query: e.question });
  const midnight = Math.floor(now / day) * day;
  const upcoming = e.appointment ? midnight + e.appointment[0] * 60_000 : now + 90 * 60_000;
  const today: Item = e.scheduled
    ? {
        at: upcoming,
        until: e.appointment ? midnight + e.appointment[1] * 60_000 : upcoming + 900_000,
        kind: "scheduled",
        text: e.current,
        refs: ["source:a"],
        priority: 60,
      }
    : {
        at: now - 30 * 60_000,
        kind: "update",
        text: e.current,
        status: "recorded",
        refs: ["wiki:w", "source:a"],
        priority: 70,
      };
  const neighbor: Item = {
    at: now - (e.nearbyMinutesAgo ?? 2 * 24 * 60) * 60_000,
    kind: "update",
    text: e.nearby,
    status: "recorded",
    refs: ["wiki:x", "source:b"],
    priority: 70,
  };
  const past = (text: string, ref: string): Item => ({
    text,
    at: now - 14 * day,
    kind: "fact",
    status: "recorded",
    refs: ["wiki:w", "source:" + ref],
    priority: 70,
  });
  const context = past(e.background, "c");
  const history = past(e.previous, "d");
  const alternate = past(e.background, "e");
  const entries = {
    standing: [context],
    previous: [history],
    both: [history, context],
    ambiguous: [context, alternate],
    unrelated: [past(e.nearby, "f")],
    undated: [past(e.undated, "g")],
    mixed: [past(e.undated, "g"), context],
  }[variant];
  const rows = [today, neighbor, ...entries];
  const flip = (s: string) =>
    reverse
      ? s.replace(
          /^source:([a-g])$/,
          (_, key: string) => "source:" + "gfedcba"["abcdefg".indexOf(key)],
        )
      : s;
  const render = (list: Item[]) =>
    renderOrientationBriefs(
      reverse ? list.map((r) => ({ ...r, refs: r.refs.map(flip) })).reverse() : list,
      window,
    );
  const baseline = render([today, neighbor]);
  const view = render(rows);
  if (
    JSON.stringify(view.briefs) !== JSON.stringify(baseline.briefs) ||
    view.text.length > BRIEF_CHARACTERS
  )
    throw Error("Historical context displaced a calendar item or overflowed");
  const line = view.earlier;
  if (
    line
      ? !view.text.includes('"Earlier":' + JSON.stringify([line]))
      : view.text.includes('"Earlier":')
  )
    throw Error("Earlier line differs from the rendered prompt");
  function check(text: readonly string[], ref: string) {
    const original = rows.find((item) => item.refs.includes(ref));
    if (
      !original ||
      original.text !== text[2] ||
      text.at(-1) !== flip(ref) ||
      !view.text.includes(JSON.stringify(text))
    )
      throw Error("Mixed source or passage");
  }
  const selected = line && flip(line.at(-1)!);
  if (line && selected) check(line, selected);
  const proposed = view.proposals.map((p) => {
    const ref = flip("source:" + p.documentId);
    check(p.line, ref);
    return { ref, companion: p.companionId ? flip("source:" + p.companionId) : undefined };
  });
  const sources = proposed.map((row) => row.ref);
  if (new Set(sources).size !== proposed.length || proposed.length > 3)
    throw Error("Unexpected read budget");
  const expected = variant === "standing" || variant === "both" || variant === "mixed";
  const supported = selected === "source:c" && expected;
  const current = sources.includes("source:a");
  const pair = supported && proposedPair(proposed);
  return {
    id: e.id,
    variant,
    expected,
    selected: selected ?? null,
    current,
    pair,
    supported,
    proposals: proposed.length,
    nearby: sources.includes("source:b"),
    previous: selected === "source:d" || selected === "source:g",
    extra: !!selected && !supported,
    characters: view.text.length - baseline.text.length,
  };
}
// Change the question on the same evidence. Blanket suppression of a
// distracting record loses credit when the owner asks for it explicitly.
function controls(stories: readonly Episode[]) {
  return stories.flatMap((e) =>
    (["side", "compare"] as const).map((kind) => {
      const request = { ...e, question: e[kind] };
      const first = assess(request, "standing", false);
      const other = assess(request, "standing", true);
      if (JSON.stringify(first) !== JSON.stringify(other))
        throw Error("Unstable comparison in " + e.id);
      return {
        id: e.id,
        kind,
        target: first.nearby,
        current: first.current,
        extra: kind === "side" && (first.current || first.selected !== null),
        complete: first.nearby && (kind === "side" || first.current),
      };
    }),
  );
}

export function probeLinks(stories: readonly Episode[] = episodes) {
  const rows = stories.flatMap((e) =>
    variants.map((variant) => {
      const row = assess(e, variant, false);
      const other = assess(e, variant, true);
      if (JSON.stringify(row) !== JSON.stringify(other))
        throw Error("Unstable evidence ordering in " + e.id);
      return row;
    }),
  );
  const checks = controls(stories);
  const side = checks.filter((r) => r.kind === "side");
  const compare = checks.filter((r) => r.kind === "compare");
  return {
    rows,
    checks,
    controls: {
      cases: checks.length,
      soloHits: side.filter((r) => r.target).length,
      soloExtra: side.filter((r) => r.extra).length,
      both: compare.filter((r) => r.complete).length,
      facts: checks.filter((r) => r.target).length + compare.filter((r) => r.current).length,
      required: checks.length + compare.length,
    },
    totals: {
      cases: rows.length,
      expected: rows.filter((x) => x.expected).length,
      supported: rows.filter((x) => x.supported).length,
      current: rows.filter((x) => x.current).length,
      pair: rows.filter((x) => x.pair).length,
      proposals: rows.reduce((sum, r) => sum + r.proposals, 0),
      nearby: rows.filter((r) => r.nearby).length,
      previous: rows.filter((x) => x.previous).length,
      extra: rows.filter((x) => x.extra).length,
      characters: rows.reduce((sum, x) => sum + x.characters, 0),
    },
  };
}
if (import.meta.main) {
  const [kind, ...rest] = process.argv.slice(2);
  if (
    rest.length ||
    (kind !== undefined && kind !== "same-day" && kind !== "companions" && kind !== "focus")
  )
    throw Error("Expected links.mts [same-day|companions|focus]");
  process.stdout.write(
    JSON.stringify(kind === "focus" ? focusProbe() : probeLinks(kind ? sameDay(kind) : episodes)) +
      "\n",
  );
}
