// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual upper bound for question-blind Today and This week. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { z } from "zod";
import {
  BRIEF_HEADER,
  renderOrientationBriefs,
} from "@omnesis/gateway/src/brain/knowledge/orientation-briefs.js";
import { calendarCandidates } from "@omnesis/gateway/src/brain/knowledge/orientation-calendar.js";
import { orientationWindow } from "@omnesis/gateway/src/brain/knowledge/orientation-clock.js";
import { ownerLifeOverview } from "@omnesis/gateway/src/brain/knowledge/orientation-root.js";
import { taskCandidates } from "@omnesis/gateway/src/brain/knowledge/orientation-tasks.js";
import { wikiCandidates } from "@omnesis/gateway/src/brain/knowledge/orientation-wiki.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { ownerRouteLookup } from "@omnesis/gateway/src/brain/knowledge/page-directory.js";
import { withKnowledgeLookups } from "@omnesis/gateway/src/brain/knowledge/read-lookups.js";
import { exchanges } from "./companion-choice.mjs";
import { key } from "./key.mjs";
import { pressureKey } from "./pressure-key.mjs";
import { replayPressure, type Reading } from "./pressure-replay.mjs";
import { pressureCase } from "./pressure.mjs";
import { replay, type Observation } from "./replay.mjs";
import { measure, onWire, visible as visibleRows } from "./score.mjs";
import type { OrientationCandidate } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";

type View = Observation["capture"];
type Sample = { series: "base"; row: Observation } | { series: "crowded"; row: Reading };
type Request = Parameters<typeof exchanges>[0]["requests"][number];
type Horizon = "today" | "week";
const shown = ({ briefs }: View) => [...briefs.today, ...briefs.week];
const check = () => undefined;

// Reconstruct from the saved snapshot with no access to the later question.
// Preserve raw provider order, including both copies of a mirrored booking.
function collect(
  db: Database.Database,
  { request, capture }: Pick<Observation, "request" | "capture">,
) {
  if (request.query || !isDeepStrictEqual(captureOwnerOrientation(db, request), capture))
    throw Error("Changed or contaminated snapshot");
  return db.transaction(() =>
    withKnowledgeLookups(db, () => {
      const { canOpen, otherPages } = ownerRouteLookup(db, check);
      const root = ownerLifeOverview(db, request.now, request.rootMaxChars, check, canOpen, "");
      const w = orientationWindow(request);
      const tasks = taskCandidates(db, w, check);
      const calendar = calendarCandidates(db, w, check);
      const wiki = wikiCandidates(db, w, check, canOpen, calendar);
      const items = [...tasks, ...calendar, ...wiki.current];
      // Blank queries cannot open older facts. The directory reads the
      // already captured projection list and never opens another page.
      const directory = (briefs: View["briefs"]) => {
        const { text, refs } = otherPages(root.linked, {
          query: "",
          displayed: [...briefs.today, ...briefs.week],
        });
        return { overview: root.text + text, directoryRefs: refs };
      };
      const render = (subset: OrientationCandidate[]) => {
        const { briefs, text } = renderOrientationBriefs(subset, w);
        const view = directory(briefs);
        return { briefs, ...view, text: view.overview + text };
      };
      const full = render(items);
      if (
        full.text !== capture.text ||
        !isDeepStrictEqual(full.briefs, capture.briefs) ||
        !isDeepStrictEqual(full.directoryRefs, capture.directoryRefs)
      )
        throw Error("Original packet did not round trip");
      return { items, render, directory };
    }),
  )();
}

// The two calendars can carry copies of a single booking. Resolve by
// complete supporting identities, so a shared source cannot merge tasks.
function identity(sample: Sample, entry: OrientationCandidate) {
  const covers = (r: { refs: string[] }) => r.refs.every((ref) => entry.refs.includes(ref));
  const keys = new Set<string>(
    sample.series === "base"
      ? sample.row.evidence
          .filter((e) => e.active && covers(e))
          .map((e) => (e.key === "mirror" ? "relay" : e.key))
      : sample.row.evidence
          .filter((e) => !e.blocked && covers(e))
          .map((e) => (e.key === "copy" ? "call" : e.key)),
  );
  if (keys.size !== 1) throw Error("Ambiguous support");
  return [...keys][0]!;
}
function verify(sample: Sample, capture: View) {
  const result =
    sample.series === "base"
      ? measure({ ...sample.row, capture })
      : pressureCase({ ...sample.row, capture });
  if (
    result.issues.length ||
    result.faithful !== shown(capture).length ||
    result.unique !== result.faithful ||
    ("overflow" in result ? result.overflow : result.overBudget)
  )
    throw Error("Unfaithful display");
}

function inventory(samples: Sample[]) {
  const rows = new Map<string, Horizon>();
  const priority = new Set<string>();
  const commitments = new Set<string>();
  const add = (id: string, horizon: Horizon, required: boolean) => {
    if (rows.has(id) && rows.get(id) !== horizon) throw Error("Conflicting calendar labels");
    rows.set(id, horizon);
    if (required) priority.add(id);
  };
  for (const sample of samples) {
    verify(sample, sample.row.capture);
    if (sample.series === "base") {
      const goals = key[sample.row.id]!;
      for (const h of ["today", "week"] as const) {
        for (const id of goals[h]) add(id === "mirror" ? "relay" : id, h, true);
        for (const id of h === "today" ? goals.otherToday : goals.otherWeek)
          add(id === "mirror" ? "relay" : id, h, false);
      }
    } else {
      const targets = pressureKey[sample.row.id]!.targets;
      for (const e of sample.row.evidence) {
        const id = e.key === "copy" ? "call" : e.key;
        if (!e.blocked) add(id, e.horizon, targets.includes(id));
      }
    }
  }
  const sample = samples[0]!;
  // Sensitivity check for protecting only commitments, current bookings
  // and the next appointment alongside any already supported answer.
  const { now } = sample.row.request;
  const items = shown(sample.row.capture);
  const next = Math.min(
    ...items.filter((e) => e.kind === "scheduled" && e.at > now).map((e) => e.at),
  );
  for (const e of items) {
    if (e.kind === "deadline" || e.kind === "task") {
      priority.add(identity(sample, e));
      commitments.add(identity(sample, e));
    } else if (
      e.kind === "scheduled" &&
      (e.at === next || (e.at <= now && now < (e.until ?? e.at + 1)))
    ) {
      commitments.add(identity(sample, e));
    }
  }
  return { rows, protected: [...priority], commitments: [...commitments] };
}

function cost(view: View) {
  return {
    bytes: Buffer.byteLength(view.text),
    length: view.text.length,
    wire: Buffer.byteLength(JSON.stringify(view.text)),
    units: view.text.length - view.overview.length,
  };
}
type Opening = ReturnType<typeof collect> & { samples: Sample[]; requests: Request[] };
// An exploratory fourth slot uses an exact existing line. Preserve the
// renderer's order and timing hints for the first three entries. A fourth
// entry gets no new timing hint and cannot renumber an old endpoint.
function fourthSlot(
  { samples, directory }: Opening,
  selection: (keys: ReadonlySet<string>) => View,
  rows: ReadonlyMap<string, Horizon>,
  visible: ReadonlySet<string>,
  keys: ReadonlySet<string>,
) {
  const first = new Set(keys),
    extra = new Set<string>();
  for (const horizon of ["today", "week"] as const) {
    const subset = [...keys].filter((key) => rows.get(key) === horizon);
    if (subset.length <= 3) continue;
    const id = subset.findLast((key) => !visible.has(key));
    if (!id || subset.length > 4) throw Error("Unexpected extension");
    extra.add(id);
    first.delete(id);
  }
  const kept = selection(first);
  if (!extra.size) return kept;
  const added = selection(extra);
  for (const sample of samples) {
    verify(sample, kept);
    verify(sample, added);
  }
  const block = (view: View) => {
    const text = view.text.slice(view.overview.length);
    if (!text.startsWith(BRIEF_HEADER)) throw Error("Expected a nonempty orientation");
    return z
      .strictObject({
        zone: z.string(),
        date: z.string(),
        Today: z.array(z.array(z.string())),
        "This week": z.array(z.array(z.string())),
        Timing: z.array(z.string()).optional(),
      })
      .parse(JSON.parse(text.slice(BRIEF_HEADER.length)));
  };
  const data = block(kept),
    more = block(added);
  if (more.zone !== data.zone || more.date !== data.date) throw Error("Calendar mismatch");
  data.Today.push(...more.Today);
  data["This week"].push(...more["This week"]);
  const briefs = {
    today: [...kept.briefs.today, ...added.briefs.today],
    week: [...kept.briefs.week, ...added.briefs.week],
  };
  const view = directory(briefs);
  const body = BRIEF_HEADER + JSON.stringify(data);
  const combined = { briefs, ...view, text: view.overview + body };
  const issues: string[] = [];
  const wire = visibleRows(body, { request: samples[0]!.row.request, capture: combined }, issues);
  if (
    issues.length ||
    wire.today.length !== briefs.today.length ||
    wire.week.length !== briefs.week.length ||
    briefs.today.some((item, i) => onWire(item, wire.today[i], data.zone)) ||
    briefs.week.some((item, i) => onWire(item, wire.week[i], data.zone))
  )
    throw Error("Invalid extended orientation");
  return combined;
}
function score(opening: Opening) {
  const { samples, requests, items, render } = opening;
  const sample = samples[0]!;
  const baseline = sample.row.capture;
  const visible = new Set(shown(baseline).map((e) => identity(sample, e)));
  const scene = { ...inventory(samples), visible, requests };
  const budget = cost(baseline);
  if (requests.some((q) => q.parts.flat().some((id) => !scene.rows.has(id))))
    throw Error("Unreachable passive evidence");
  const ids = items.map((e) => identity(sample, e));
  const available = new Map<string, Horizon>();
  for (const id of new Set(ids)) {
    const h = scene.rows.get(id);
    if (!h) throw Error("Unrecognized reader candidate");
    available.set(id, h);
  }
  const original = exchanges(scene);
  const urgent = exchanges({ ...scene, protected: scene.commitments });
  const relaxed = exchanges({ ...scene, protected: [] });
  const four = exchanges(scene, 4);
  const selection = (keys: ReadonlySet<string>) =>
    render(items.filter((_, i) => keys.has(ids[i]!)));
  const priced = (limit: 3 | 4, locks = scene.protected) => {
    let kept = budget;
    const measured = exchanges({ ...scene, protected: locks, rows: available }, limit, (keys) => {
      const view =
        limit === 3 ? selection(keys) : fourthSlot(opening, selection, available, visible, keys);
      const actual = new Set(shown(view).map((e) => identity(sample, e)));
      if (actual.size !== shown(view).length || !isDeepStrictEqual(actual, keys)) return false;
      const charge = cost(view);
      if (
        charge.bytes > budget.bytes ||
        charge.wire > budget.wire ||
        charge.units > budget.units ||
        charge.length > budget.length
      )
        return false;
      if (view.briefs.today.length <= 3 && view.briefs.week.length <= 3)
        for (const s of samples) verify(s, view);
      kept = charge;
      return true;
    });
    const added = measured.selection.filter((id) => !visible.has(id));
    const removed = [...visible].filter((id) => !measured.selection.includes(id));
    if (removed.some((id) => locks.includes(id))) throw Error("Lost priority");
    return { ...measured, kept, edits: { added, removed } };
  };
  const packed = priced(3);
  const expanded = priced(4);
  const cautious = priced(4, [...scene.protected, ...scene.commitments]);
  return {
    series: sample.series,
    now: sample.row.request.now,
    probes: requests.map((r) => r.id),
    wanted: requests.flatMap((r) => r.parts.filter((p) => p.length)).length,
    known: requests.filter((r) => r.parts.every((p) => p.length)).map((r) => r.id),
    joint: requests.filter((r) => new Set(r.parts.flat()).size > 1).map((r) => r.id),
    answerable: requests.filter((r) => r.parts.some((p) => p.length)).length,
    covered: scene.protected.filter((id) => visible.has(id)).length,
    missingFromPool: requests.flatMap((r) => r.parts.flat()).filter((id) => !available.has(id)),
    original: original.original,
    packed: packed.best,
    ceiling: original.best,
    urgent: urgent.best,
    relaxed: relaxed.best,
    four: four.best,
    inspected: packed.inspected,
    before: budget,
    after: packed.kept,
    expanded: expanded.best,
    afterFour: expanded.kept,
    cautious: cautious.best,
    afterCautious: cautious.kept,
    edits: { packed: packed.edits, expanded: expanded.edits, cautious: cautious.edits },
    blocked: original.blocked,
    expandedInspected: expanded.inspected,
  };
}

function tally(rows: ReturnType<typeof score>[]) {
  const sum = (read: (r: ReturnType<typeof score>) => number) =>
    rows.reduce((s, r) => s + read(r), 0);
  const known = new Set(rows.flatMap((r) => r.known));
  const joint = new Set(rows.flatMap((r) => r.joint));
  const outcomes = (
    method:
      "original" | "packed" | "ceiling" | "relaxed" | "four" | "expanded" | "urgent" | "cautious",
  ) => {
    const complete = rows.flatMap((r) => r[method].complete);
    return {
      complete: complete.length,
      known: complete.filter((id) => known.has(id)).length,
      joint: complete.filter((id) => joint.has(id)).length,
      parts: sum((r) => r[method].parts),
      gained: rows.flatMap((r) =>
        r[method].complete.filter((id) => !r.original.complete.includes(id)),
      ),
    };
  };
  return {
    openings: rows.length,
    instants: new Set(rows.map((r) => r.now)).size,
    probes: sum((r) => r.probes.length),
    answerable: sum((r) => r.answerable),
    known: known.size,
    joint: joint.size,
    wanted: sum((r) => r.wanted),
    covered: sum((r) => r.covered),
    missingFromPool: sum((r) => r.missingFromPool.length),
    original: outcomes("original"),
    packed: outcomes("packed"),
    ceiling: outcomes("ceiling"),
    urgent: outcomes("urgent"),
    relaxed: outcomes("relaxed"),
    four: outcomes("four"),
    expanded: outcomes("expanded"),
    cautious: outcomes("cautious"),
    afterCautious: sum((r) => r.afterCautious.bytes),
    blocked: rows.flatMap((r) => r.blocked),
    expandedInspected: sum((r) => r.expandedInspected),
    inspected: sum((r) => r.inspected),
    before: sum((r) => r.before.bytes),
    after: sum((r) => r.after.bytes),
    afterFour: sum((r) => r.afterFour.bytes),
  };
}

export async function companions() {
  const dir = mkdtempSync(join(tmpdir(), "awareness-companions-"));
  try {
    const path = (now: number) => join(dir, now + ".db");
    const save = (now: number, bytes: Buffer) =>
      writeFileSync(path(now), bytes, { flag: "wx", mode: 0o600 });
    const samples: Sample[] = [
      ...replay(save).map((row) => ({ series: "base" as const, row })),
      ...replayPressure(save).map((row) => ({ series: "crowded" as const, row })),
    ];
    const groups = new Map<string, Opening>();
    const anchors = new Map<string, Opening>();
    for (const sample of samples) {
      const { request, capture, id } = sample.row;
      const group = JSON.stringify([sample.series, request]);
      if (request.query) throw Error("Question before freeze");
      let entry = groups.get(group);
      if (!entry) {
        const db = new Database(path(request.now), { readonly: true, fileMustExist: true });
        try {
          entry = { ...collect(db, { request, capture }), samples: [], requests: [] };
          groups.set(group, entry);
        } finally {
          db.close();
        }
      } else if (!isDeepStrictEqual(entry.samples[0]!.row.capture, capture))
        throw Error("Multiple packets for one opening");
      entry.samples.push(sample);
      const anchor = sample.series + "/" + id;
      if (anchors.has(anchor)) throw Error("Repeated anchor");
      anchors.set(anchor, entry);
    }
    // All blank views and candidate inventories exist before the scorer
    // opens the passive requests. Neither labels nor questions reach collect.
    const { roster } = await import("./passive-plan.mjs");
    const { passiveKey } = await import("./passive-key.mjs");
    const probes = roster();
    if (probes.length !== Object.keys(passiveKey).length)
      throw Error("Missing passive assignments");
    for (const [id, series, anchor] of probes) {
      const opening = anchors.get(series + "/" + anchor);
      if (!opening || !passiveKey[id]?.length) throw Error("Unknown assignment");
      opening.requests.push({ id, parts: passiveKey[id]!.map((slot) => slot.needs) });
    }
    const results = [...groups.values()].filter((g) => g.requests.length).map(score);
    return {
      frozen: groups.size,
      all: tally(results),
      base: tally(results.filter((r) => r.series === "base")),
      crowded: tally(results.filter((r) => r.series === "crowded")),
      results,
    };
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("No options in offline replay");
  process.stdout.write(JSON.stringify(await companions()) + "\n");
}
