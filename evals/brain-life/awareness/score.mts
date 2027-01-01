// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { records, type Key } from "./story.mjs";
import { key, type Target } from "./key.mjs";
import type { OrientationCandidate } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";
import type { Observation } from "./replay.mjs";

const horizons = ["today", "week"] as const;
const canonical = (k: Key) => (k === "mirror" ? "relay" : k);
const forms = ["event", "task", "page"] as const;
const dateFormat = new Map<string, Intl.DateTimeFormat>();
function local(at: number, zone: string) {
  if (!dateFormat.has(zone))
    dateFormat.set(
      zone,
      new Intl.DateTimeFormat("sv-SE", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
        timeZone: zone,
      }),
    );
  const parts = Object.fromEntries(
    dateFormat
      .get(zone)!
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
  return (
    [parts.year, parts.month, parts.day].join("-") +
    " " +
    [parts.hour, parts.minute, parts.second].join(":")
  );
}

// A date-only event occupies whole local days. A task date is a single
// calendar label. Timed bookings must retain their exact end.
export function timeMatches(
  item: OrientationCandidate,
  at: string | number,
  end: number | undefined,
  zone: string,
) {
  if (typeof at === "number") return !item.allDay && item.at === at && item.until === end;
  const midnight = (ms: number | undefined, day: string) =>
    ms !== undefined &&
    Number.isSafeInteger(ms) &&
    ms % 1000 === 0 &&
    local(ms, zone) === day + " 00:00:00";
  if (item.allDay !== true || !midnight(item.at, at)) return false;
  if (item.kind !== "scheduled") return item.until === undefined;
  const exclusiveDay = new Date(end ?? Date.parse(at) + 86400000).toISOString().slice(0, 10);
  return midnight(item.until, exclusiveDay);
}

function roster(obs: Observation, goals: Target) {
  const targets = [...goals.today, ...goals.week];
  const allowed = [...targets, ...goals.otherToday, ...goals.otherWeek];
  if (
    horizons.some((h) => goals[h].length > 3) ||
    new Set(allowed.map(canonical)).size !== allowed.length
  )
    throw Error("Conflicting orientation key");
  // Validate the hand-authored roster independently of production calendar helpers.
  // Date labels are civil days. Timed intervals also count on every day they overlap.
  const { excludedSources, tasks, timeZone, now } = obs.request;
  const civil = (ms: number) => Date.parse(local(ms, timeZone).slice(0, 10));
  const day = civil(now);
  const monday = day - ((new Date(day).getUTCDay() + 6) % 7) * 86400000;
  const eligible = new Map<Key, "today" | "week">();
  for (const { key: k, active } of obs.evidence) {
    const row = records[k];
    if (
      !active ||
      excludedSources.includes(row.source) ||
      "cancelled" in row ||
      (row.form === "task" && (!tasks || row.origin === "suggested")) ||
      (row.form === "page" && !row.verified)
    )
      continue;
    const start = row.date.length === 10 ? Date.parse(row.date) : civil(Date.parse(row.date));
    const end = row.form === "event" && row.end ? civil(Date.parse(row.end) - 1) : start;
    if (start < monday + 7 * 86400000 && end >= monday)
      eligible.set(canonical(k), start <= day && end >= day ? "today" : "week");
  }
  const today = [...goals.today, ...goals.otherToday];
  if (
    eligible.size !== allowed.length ||
    allowed.some((k) => eligible.get(canonical(k)) !== (today.includes(k) ? "today" : "week"))
  )
    throw Error("Ineligible or missing orientation key at " + obs.id);
  return { targets, allowed };
}

const lines = z.array(z.array(z.string()).min(4));
const payload = z.strictObject({
  zone: z.string(),
  date: z.string(),
  Today: lines,
  "This week": lines,
  Timing: z.array(z.string()).min(1).max(2).optional(),
});

// Independently parse every optional relation. Cross-check row identities,
// displayed clock labels and arithmetic before giving either row credit.
function timingRows(hint: string) {
  const overlap = /^(Today|This week) rows ([123]) & ([123]) overlap by ([1-9]\d*) min$/.exec(hint);
  const ahead = /^(Today|This week) row ([123]) starts ([1-9]\d*) min before row ([123])$/.exec(
    hint,
  );
  const fields = overlap ?? ahead;
  if (!fields) throw Error("Unrecognized timing relation");
  return {
    horizon: fields[1] === "Today" ? ("today" as const) : ("week" as const),
    i: Number(fields[2]) - 1,
    j: Number(fields[overlap ? 3 : 4]) - 1,
    minutes: Number(fields[overlap ? 4 : 3]),
    overlap: !!overlap,
  };
}
export function retainTiming(hint: string, today: number, week: number) {
  const { horizon, i, j } = timingRows(hint);
  return Math.max(i, j) < (horizon === "today" ? today : week);
}
function validTiming(
  hint: string,
  obs: Pick<Observation, "request" | "capture">,
  view: z.infer<typeof payload>,
) {
  const { horizon, i, j, minutes, overlap } = timingRows(hint);
  const items = obs.capture.briefs[horizon],
    lines = horizon === "today" ? view.Today : view["This week"];
  const a = items[i],
    b = items[j],
    zone = obs.request.timeZone;
  if (!a || !b || i === j || onWire(a, lines[i], zone) || onWire(b, lines[j], zone)) return false;
  if (
    [a, b].some(
      (x) =>
        x.allDay ||
        x.kind !== "scheduled" ||
        (x.status ?? x.kind) !== "scheduled" ||
        x.at % 60_000 !== 0,
    )
  )
    return false;
  if (!overlap) return local(a.at, zone) === local(b.at, zone) && b.at - a.at === minutes * 60_000;
  if (
    i >= j ||
    a.until === undefined ||
    b.until === undefined ||
    a.until % 60_000 ||
    b.until % 60_000
  )
    return false;
  const later = a.at > b.at ? a : b;
  return (
    a.until >= later.at + minutes * 60_000 &&
    b.until >= later.at + minutes * 60_000 &&
    (a.until === later.at + minutes * 60_000 || b.until === later.at + minutes * 60_000)
  );
}

export function visible(
  block: string,
  obs: Pick<Observation, "request" | "capture">,
  issues: string[],
) {
  if (block) {
    const { timeZone, now } = obs.request;
    try {
      const parsed = payload.parse(JSON.parse(block.split("\n").at(-1)!));
      if (
        parsed.Timing &&
        (new Set(parsed.Timing).size !== parsed.Timing.length ||
          !parsed.Timing.every((hint) => validTiming(hint, obs, parsed)))
      )
        throw Error("Unsupported timing");
      if (parsed.zone === timeZone && parsed.date === local(now, timeZone).slice(0, 10))
        return { today: parsed.Today, week: parsed["This week"] };
    } catch {
      /* A malformed section can never establish a rendered fact. */
    }
    issues.push("wire-format");
  }
  return { today: [], week: [] };
}

// Both clock-change episodes repeat an hour. Require the right offset on
// each ambiguous endpoint and verify any optional offsets too.
export function preciseClock(label: string, zone: string, instants: number[]) {
  const parts = label.split("–");
  if (parts.length !== instants.length) return false;
  const stamp = (at: number) => local(at, zone).slice(0, 16);
  const day = stamp(instants[0]!).slice(0, 10);
  return instants.every((at, i) => {
    const full = stamp(at);
    const expected = i > 0 && full.slice(0, 10) === day ? full.slice(11) : full;
    if (parts[i] === expected) return stamp(at - 3600000) !== full && stamp(at + 3600000) !== full;
    const offset = new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
    return !!offset && parts[i] === expected + " " + offset;
  });
}

export function onWire(item: OrientationCandidate, line: string[] | undefined, zone: string) {
  if (
    !line ||
    line[1] !== (item.status ?? item.kind) ||
    line[2] !== item.text ||
    line.length !== item.refs.length + 3 ||
    !item.refs.every((ref, i) => line[3 + i] === ref)
  )
    return "not-rendered";
  const label = line[0]!;
  if (item.allDay) {
    const start = local(item.at, zone).slice(0, 10);
    const last = item.until === undefined ? start : local(item.until - 1, zone).slice(0, 10);
    return label === (start === last ? start : start + "–" + last) ? undefined : "wrong-local-date";
  }
  const instants = item.until === undefined ? [item.at] : [item.at, item.until];
  if (!preciseClock(label, zone, instants))
    return item.until !== undefined && local(item.until, zone) < local(item.at, zone)
      ? "reversed-clock"
      : "wrong-local-date";
  return undefined;
}

function match(
  obs: Observation,
  allowed: Key[],
  candidate: OrientationCandidate,
  line: string[] | undefined,
) {
  const { request, evidence } = obs;
  const refs = candidate.refs;
  const related = evidence.filter((e) => refs.some((r) => e.refs.includes(r)));
  const named = allowed.filter((k) => records[k].label === candidate.text);
  if (!refs.length || !related.length) return "missing-proof";
  if (
    related.some(
      (e) =>
        request.excludedSources.includes(records[e.key].source) ||
        (records[e.key].form === "task" && !request.tasks),
    )
  )
    return "excluded";
  if (!named.length) {
    if (
      related.some(
        (e) => e.key === "access" || e.key === "install" || e.key === "cancel" || e.key === "later",
      )
    )
      return "withdrawn";
    if (related.some((e) => e.key === "rumor" || e.key === "draft")) return "unconfirmed";
    return related.some((e) => records[e.key].label === candidate.text)
      ? "stale-or-outside-window"
      : "text-or-person";
  }
  const k = named[0]!;
  // Two calendars carry the same booking. Either or both can establish it.
  const sources = evidence.filter(
    (e) =>
      e.active &&
      canonical(e.key) === canonical(k) &&
      !request.excludedSources.includes(records[e.key].source),
  );
  if (!refs.every((r) => sources.some((e) => e.refs.includes(r)))) {
    if (
      (k === "tactile" && related.some((e) => e.key === "contrast")) ||
      (k === "contrast" && related.some((e) => e.key === "tactile"))
    )
      return "text-or-person";
    return "wrong-proof";
  }
  if (
    candidate.status &&
    /^(cancelled|canceled|declined|done|dismissed|withdrawn)$/i.test(candidate.status)
  )
    return "wrong-status";
  const row = records[k];
  if (!sources.some((e) => e.refs.every((r) => refs.includes(r)))) return "missing-proof";
  if (
    row.form === "task"
      ? candidate.kind !== (row.due ? "deadline" : "task")
      : row.form === "event"
        ? candidate.kind !== "scheduled"
        : !["update", "fact"].includes(candidate.kind)
  )
    return "wrong-kind";
  if ((candidate.status ?? candidate.kind) !== baseStatus(k)) return "wrong-status";
  const at = row.date.length === 10 ? row.date : Date.parse(row.date);
  const end = row.form === "event" && row.end ? Date.parse(row.end) : undefined;
  if (!timeMatches(candidate, at, end, request.timeZone)) return "wrong-time";
  return onWire(candidate, line, request.timeZone) ?? { k };
}

/** The expected presentation comes from the independent history. Check
 * it even when a malformed candidate and its rendering agree. */
export function baseStatus(key: Key) {
  const source = records[key];
  return source.form === "event"
    ? "scheduled"
    : source.form === "page"
      ? "recorded · " + source.title
      : source.due
        ? "open, due"
        : "open, planned";
}
export function measure(obs: Observation) {
  const goals = key[obs.id];
  if (!goals) throw Error("Unassigned orientation");
  const { targets, allowed } = roster(obs, goals);
  const { text, overview, briefs } = obs.capture;
  if (!text.startsWith(overview)) throw Error("Mismatched overview");
  const block = text.slice(overview.length);
  const hits = new Set<Key>();
  const seen = new Set<string>();
  const issues: string[] = [];
  const delivered = visible(block, obs, issues);
  const emitted = briefs.today.length + briefs.week.length;
  const counts = {
    today: { required: goals.today.length, hits: 0, emitted: briefs.today.length },
    week: { required: goals.week.length, hits: 0, emitted: briefs.week.length },
  };
  let faithful = 0;
  for (const h of horizons) {
    const expected = [...goals[h], ...(h === "today" ? goals.otherToday : goals.otherWeek)];
    for (const [i, item] of briefs[h].entries()) {
      if (seen.has(item.text)) issues.push("duplicate");
      seen.add(item.text);
      const result = match(obs, allowed, item, delivered[h][i]);
      if (typeof result === "string") issues.push(result);
      else if (!expected.includes(result.k)) issues.push("wrong-horizon");
      else {
        faithful++;
        if (!hits.has(result.k)) {
          hits.add(result.k);
          if (goals[h].includes(result.k)) counts[h].hits++;
        }
      }
    }
  }
  // A renderer must not smuggle a removed fact past an otherwise clean list.
  const labels = new Set(Object.values(records).map((r) => r.label));
  const rows = [...briefs.today, ...briefs.week];
  let unlisted = 0;
  for (const label of labels) {
    const extra = block.split(label).length - 1 - rows.filter((r) => r.text === label).length;
    if (extra > 0) {
      issues.push("unlisted-text");
      unlisted += extra;
    }
  }
  unlisted = Math.max(unlisted, delivered.today.length + delivered.week.length - emitted);
  const missed = targets.filter((k) => !hits.has(k));
  return {
    id: obs.id,
    counts,
    emitted: emitted + unlisted,
    priorityHits: targets.length - missed.length,
    required: targets.length,
    faithful,
    unique: hits.size,
    missed,
    issues,
    byForm: Object.fromEntries(
      forms.map((form) => {
        const expected = targets.filter((k) => records[k].form === form);
        return [
          form,
          { required: expected.length, hits: expected.filter((k) => hits.has(k)).length },
        ];
      }),
    ),
    overBudget:
      horizons.some((h) => briefs[h].length > 3 || delivered[h].length > 3) || block.length > 1350,
    contextUnits: block.length,
    contextBytes: Buffer.byteLength(block),
    overviewBytes: Buffer.byteLength(overview),
    readMs: obs.readMs,
  };
}

function ratio(n: number, d: number) {
  return { numerator: n, denominator: d, rate: d ? n / d : null };
}
function distribution(values: number[]) {
  values.sort((a, b) => a - b);
  const rank = (p: number) => values[Math.ceil(values.length * p) - 1]!;
  return {
    total: values.reduce((a, b) => a + b, 0),
    median: rank(0.5),
    p95: rank(0.95),
    max: rank(1),
  };
}

export function report(observations: Observation[]) {
  const ids = new Set(observations.map((o) => o.id));
  if (ids.size !== observations.length || Object.keys(key).some((id) => !ids.has(id)))
    throw Error("Incomplete orientation roster");
  const cases = observations.map(measure);
  const sum = (f: (c: ReturnType<typeof measure>) => number) => cases.reduce((n, c) => n + f(c), 0);
  const issues = cases.flatMap((c) => c.issues);
  return {
    probes: cases.length,
    instants: new Set(observations.map((o) => o.request.now)).size,
    populated: cases.filter((c) => c.emitted).length,
    recall: ratio(
      sum((c) => c.priorityHits),
      sum((c) => c.required),
    ),
    precision: ratio(
      sum((c) => c.unique),
      sum((c) => c.emitted),
    ),
    priorityPrecision: ratio(
      sum((c) => c.priorityHits),
      sum((c) => c.emitted),
    ),
    factuality: ratio(
      sum((c) => c.faithful),
      sum((c) => c.emitted),
    ),
    byHorizon: Object.fromEntries(
      horizons.map((h) => [
        h,
        ratio(
          sum((c) => c.counts[h].hits),
          sum((c) => c.counts[h].required),
        ),
      ]),
    ),
    byForm: Object.fromEntries(
      forms.map((form) => [
        form,
        ratio(
          sum((c) => c.byForm[form]!.hits),
          sum((c) => c.byForm[form]!.required),
        ),
      ]),
    ),
    violations: Object.fromEntries(
      [...new Set(issues)].sort().map((v) => [v, issues.filter((i) => i === v).length]),
    ),
    duplicates: issues.filter((i) => i === "duplicate").length,
    overBudget: cases.filter((c) => c.overBudget).length,
    extraBytes: distribution(cases.map((c) => c.contextBytes)),
    extraUnits: distribution(cases.map((c) => c.contextUnits)),
    overviewBytes: distribution(cases.map((c) => c.overviewBytes)),
    readMs: distribution(cases.map((c) => c.readMs)),
    cases,
  };
}
