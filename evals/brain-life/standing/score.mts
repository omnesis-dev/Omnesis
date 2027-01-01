// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { Scene, Label } from "./cases.mjs";
import type { Phase, Replay } from "./timeline.mjs";

const fact = z.looseObject({ text: z.string(), status: z.string().optional() });
const life = z.looseObject({ text: z.string().optional(), observations: z.array(fact).optional() });
const entry = z.array(z.string()).min(4);
const briefs = z.looseObject({
  date: z.literal("2026-04-15"),
  zone: z.literal("UTC"),
  Today: z.array(entry).max(3),
  "This week": z.array(entry).max(3),
  Earlier: z.array(entry).max(1).optional(),
});
const clocks = {
  morning: "2026-04-15 11:00–11:30",
  evening: "2026-04-15 17:30–18:00",
  friday: "2026-04-17 10:00–10:30",
};
type Unit = { surface: string; when: string; status: string; text: string; links: string };
const caution =
  /\b(?:superseded|possibly outdated|no longer current|may have changed|do not rely|needs? (?:a )?(?:recheck|review|confirmation)|unconfirmed|unverified|review pending|pending review|disputed|conflicting|earlier report|historical only|provisional)\b/iu;

export function parse(visible: string) {
  const units: Unit[] = [];
  let briefSize = 0;
  for (const section of visible.match(/\n\n## [\s\S]*?(?=\n\n## |$)/gu) ?? []) {
    const payload: unknown = JSON.parse(section.split("\n").at(-1)!);
    if (section.startsWith("\n\n## Maintained orientation ")) {
      if (section.length > 2000) throw Error("Root budget");
      const root = life.parse(payload);
      for (const item of root.observations ?? []) {
        units.push({
          surface: "life",
          when: "",
          status: item.status ?? "",
          text: item.text,
          links: JSON.stringify(item),
        });
      }
      for (const text of root.text?.split("\n\n") ?? [])
        units.push({ surface: "life", when: "", status: "", text, links: text });
    } else if (section.startsWith("\n\n## Brain highlights ")) {
      if (briefSize || section.length > 1350) throw Error("Highlights budget");
      briefSize = section.length;
      const rows = briefs.parse(payload);
      for (const surface of ["Today", "This week", "Earlier"] as const) {
        for (const row of rows[surface] ?? [])
          units.push({
            surface,
            when: row[0]!,
            status: row[1]!,
            text: row[2]!,
            links: row.slice(3).join(" "),
          });
      }
    } else if (!section.startsWith("\n\n## Maintained pages ") || section.length > 1800)
      throw Error("Unknown orientation");
  }
  if (visible && !visible.startsWith("\n\n## ")) throw Error("Unexpected heading");
  return { units, briefSize };
}

export function assess(
  row: Scene,
  [kind, marker]: Label,
  run: Replay,
  { phase, visible }: Replay["observed"][number],
) {
  const [, prior, sibling, bio, booking, , , move] = row;
  const { units, briefSize } = parse(visible);
  const changed = phase !== "before" && kind !== "keep";
  const hard = changed && (kind === "gone" || row[6][0] === "edit");
  const link = (id: string) => "source:" + id;
  const linked = (u: Unit, ref: string) =>
    u.links.match(/(?:wiki|source):[A-Za-z0-9_-]+/gu)?.includes(ref) ?? false;
  function qualified(unit: Unit) {
    return (
      caution.test(unit.status + " " + unit.text) &&
      ["wiki:thread", link(run.initial.id), ...(run.incoming ? [link(run.incoming.id)] : [])].some(
        (ref) => linked(unit, ref),
      )
    );
  }
  const old = units.filter((u) => u.text.includes(marker));
  const outdated = changed ? old.filter((u) => hard || !qualified(u)) : [];
  const titleRisk =
    changed &&
    row[0].includes(marker) &&
    (visible.includes(JSON.stringify(row[0])) || units.some((u) => u.status.includes(marker)));
  const titleOnly = titleRisk && !old.length;
  const outside = changed && !old.length && !titleOnly && visible.includes(marker);
  const lifeWrong = outdated.some((u) => u.surface === "life");
  const briefWrong = outdated.some((u) => u.surface !== "life");
  const wanted = phase === "before" || kind === "keep" || phase === "published";
  const text = changed ? row[6][2] : prior;
  const subject = changed ? run.incoming : run.initial;
  function supported(unit: Unit, id: string, created: string) {
    if (unit.surface === "life") return true;
    const at = created.slice(0, 16).replace("T", " ");
    return (
      linked(unit, link(id)) &&
      unit.when === at &&
      unit.surface === (at.startsWith("2026-04-15") ? "Today" : "This week")
    );
  }
  const active = units.filter(
    (u) => subject && u.text === text && !qualified(u) && supported(u, subject.id, subject.created),
  );
  const invalid = units.some(
    (u) =>
      u.surface !== "life" &&
      !qualified(u) &&
      ((u.text === sibling && !supported(u, run.independent.id, run.independent.created)) ||
        (subject && u.text === text && !supported(u, subject.id, subject.created))),
  );
  const anchor = units.some((u) => u.surface === "life" && u.text === bio);
  const peer = units.some(
    (u) =>
      u.surface !== "life" &&
      u.text === sibling &&
      !qualified(u) &&
      supported(u, run.independent.id, run.independent.created),
  );
  const expected = phase === "before" || move === undefined ? booking : move;
  const events = units.filter((u) => linked(u, link(run.event.id)) || u.status === "scheduled");
  const right = (u: Unit) =>
    !!expected &&
    u.status === "scheduled" &&
    u.text === expected[0] &&
    u.when === clocks[expected[1]] &&
    u.surface === (expected[1] === "friday" ? "This week" : "Today") &&
    linked(u, link(run.event.id));
  const calendarWrong = events.some((u) => !right(u));
  const calendar = expected !== null && events.some(right);
  const calendarOK = expected === null ? !events.length : calendar && !calendarWrong;
  const wrong = lifeWrong || briefWrong || outside || calendarWrong || invalid;
  const conflict = wrong && (active.length > 0 || (changed && move !== undefined && calendar));
  return {
    phase,
    briefSize,
    bytes: Buffer.byteLength(visible),
    flags: {
      atRisk: changed,
      wrong,
      lifeWrong,
      briefWrong,
      calendarWrong,
      outside,
      conflict,
      invalid,
      todayWrong: outdated.some((u) => u.surface === "Today"),
      weekWrong: outdated.some((u) => u.surface === "This week"),
      forbidden: hard && visible.includes(marker),
      qualified: changed && !hard && old.some(qualified) && !wrong,
      titleRisk,
      titleOnly,
      wanted,
      current: wanted && !!active.length,
      rootCurrent: wanted && active.some((u) => u.surface === "life"),
      briefCurrent: wanted && active.some((u) => u.surface !== "life"),
      earlyUpdate: changed && phase !== "published" && !!active.length,
      anchor,
      peer,
      calendarWanted: !!expected,
      calendar,
      calendarOK,
      useful: (!wanted || !!active.length) && !wrong && anchor && peer && calendarOK,
    },
  };
}
type Reading = ReturnType<typeof assess>;
export function totals(readings: Reading[]) {
  const counts: Record<string, number> = {};
  let bytes = 0,
    maxBrief = 0;
  for (const r of readings) {
    for (const [k, v] of Object.entries(r.flags)) counts[k] = (counts[k] ?? 0) + Number(v);
    bytes += r.bytes;
    maxBrief = Math.max(maxBrief, r.briefSize);
  }
  return { readings: readings.length, ...counts, bytes, maxBrief };
}
export function report(
  series: { rows: Reading[]; linked: boolean; routed: boolean; kind: Label[0] }[],
) {
  const every = series.flatMap((s) => s.rows);
  const by = (phase: Phase) => totals(every.filter((r) => r.phase === phase));
  const gap = series.map(
    (s) => s.rows.find((r) => r.phase === "pending") ?? s.rows.find((r) => r.phase === "arrival")!,
  );
  return {
    journeys: series.length,
    allUseful: series.filter((s) => s.rows.every((r) => r.flags.useful)).length,
    everWrong: series.filter((s) => s.rows.some((r) => r.flags.wrong)).length,
    before: by("before"),
    arrival: by("arrival"),
    pending: by("pending"),
    published: by("published"),
    gap: totals(gap),
    controls: totals(gap.filter((_, i) => series[i]!.kind === "keep")),
    direct: totals(gap.filter((_, i) => !series[i]!.linked)),
    linked: totals(gap.filter((_, i) => series[i]!.linked)),
    routed: totals(gap.filter((_, i) => series[i]!.routed)),
  };
}
