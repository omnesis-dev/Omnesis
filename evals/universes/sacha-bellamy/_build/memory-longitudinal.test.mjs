// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  longitudinalDocuments as documents,
  longitudinalQuestions as questions,
} from "../../../brain-life/longitudinal/index.js";
import { recordsA } from "../../../brain-life/longitudinal/records-a.js";
import { recordsB } from "../../../brain-life/longitudinal/records-b.js";
import { recordsC } from "../../../brain-life/longitudinal/records-c.js";
import { recordsD } from "../../../brain-life/longitudinal/records-d.js";

// Keep this oracle independent of the retriever, timeline engine and grader.
// In particular, a source date by itself does not confer visibility.
const sections = [recordsA, recordsB, recordsC, recordsD];
const story = new Map(sections.flatMap((rows, i) => rows.map((row) => [row.id, i])));
const byId = new Map(documents.map((d) => [d.id, d]));
const entered = (d) => d.arrived ?? d.at;
const visible = (d, at) => entered(d) <= at && (!d.deleted || at < d.deleted);
const sources = (q) => [...new Set(q.evidence.map(({ id }) => byId.get(id)))];
const record = (day) => {
  const hits = documents.filter((d) => d.at.startsWith(day));
  expect(hits.length).toBe(1);
  return hits[0];
};
const question = (instant) => {
  const hits = questions.filter((q) => q.asOf.startsWith(instant));
  expect(hits.length).toBe(1);
  return hits[0];
};
function timestamp(s) {
  expect(new Date(s).toISOString()).toBe(s);
  expect(s >= "2019-01-01" && s < "2026-12-21").toBe(true);
}

it("keeps all four chapters isolated behind opaque identifiers and a dated holdout roster", () => {
  expect(documents).toHaveLength(152);
  expect(questions).toHaveLength(100);
  expect(story.size).toBe(documents.length);
  expect(sections.every((s) => s.length >= 30)).toBe(true);
  const ids = [...documents, ...questions].map(({ id }) => id);
  expect(ids.every((id) => /^[a-f0-9]{24}$/.test(id))).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
  expect(questions.every((q) => q.holdout === true)).toBe(true);
  expect(new Set(questions.map((q) => q.asOf)).size).toBe(questions.length);
  expect(new Set(questions.map((q) => q.kind)).size).toBe(7);
  expect(questions.filter((q) => q.kind === "multilingual")).toHaveLength(14);
  expect(new Set(documents.map((d) => d.channel)).size).toBe(6);

  const bodies = new Set();
  for (const d of documents) {
    expect(story.has(d.id)).toBe(true);
    expect(d.title.trim().length).toBeGreaterThan(0);
    expect(d.body.trim() === d.body).toBe(true);
    // Renumbering one receipt or changing punctuation is not a fresh episode.
    bodies.add(
      d.body
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}]/gu, ""),
    );
    timestamp(d.at);
    if (d.arrived) {
      timestamp(d.arrived);
      expect(d.at < d.arrived).toBe(true);
    }
    if (d.deleted) {
      timestamp(d.deleted);
      expect(entered(d) < d.deleted).toBe(true);
    }
  }
  expect(bodies.size).toBe(documents.length);
  expect(documents.filter((d) => d.body.length < 85).length).toBeGreaterThanOrEqual(20);
  expect(documents.filter((d) => d.body.length > 400).length).toBeGreaterThanOrEqual(10);
  const years = new Set(documents.map((d) => d.at.slice(0, 4)));
  expect(years.size).toBe(8);
  for (const year of years) {
    expect(documents.filter((d) => d.at.startsWith(year)).length).toBeGreaterThanOrEqual(10);
    expect(questions.some((q) => q.asOf.startsWith(year))).toBe(true);
  }
  expect(documents.map(entered)).toEqual(documents.map(entered).sort());
  expect(questions.map((q) => q.asOf)).toEqual(questions.map((q) => q.asOf).sort());
});

it("links replies to an earlier, available parent in the very same conversation", () => {
  const threads = new Map();
  for (const child of documents) {
    if (child.thread) {
      expect(child.thread).toMatch(/^[a-f0-9]{24}$/);
      expect(byId.has(child.thread)).toBe(false);
      const members = threads.get(child.thread) ?? [];
      members.push(child);
      threads.set(child.thread, members);
    }
    if (!child.replyTo) continue;
    const parent = byId.get(child.replyTo);
    expect(Boolean(parent && child.thread)).toBe(true);
    expect(parent.channel === child.channel && parent.thread === child.thread).toBe(true);
    expect(parent.at < child.at && visible(parent, child.at)).toBe(true);
  }
  expect(threads.size).toBe(23);
  for (const members of threads.values()) {
    expect(members.length).toBeGreaterThan(1);
    expect(members.filter((d) => !d.replyTo).length).toBe(1);
  }
});

it("grounds every positive reference in exactly one visible literal passage", () => {
  let anchors = 0;
  for (const q of questions) {
    timestamp(q.asOf);
    expect(q.question.includes("?") && !!q.answer.trim()).toBe(true);
    expect(q.evidence.length === 0).toBe(q.kind === "absent");
    const seen = new Set();
    for (const { id, anchor } of q.evidence) {
      const d = byId.get(id);
      expect(Boolean(d && visible(d, q.asOf))).toBe(true);
      expect(anchor.trim() === anchor && anchor.length >= 10).toBe(true);
      expect(anchor.split(/\s+/u).length).toBeLessThanOrEqual(35);
      const first = d.body.indexOf(anchor);
      expect(first >= 0 && first === d.body.lastIndexOf(anchor)).toBe(true);
      expect(documents.some((other) => other.id !== id && other.body.includes(anchor))).toBe(false);
      seen.add(anchor);
      anchors++;
    }
    expect(seen.size).toBe(q.evidence.length);
  }
  expect(anchors).toBe(278);
});

it("replays arrivals and withdrawals independently at every question cutoff", () => {
  const events = documents
    .flatMap((d) => [
      { at: entered(d), id: d.id, add: true },
      ...(d.deleted ? [{ at: d.deleted, id: d.id, add: false }] : []),
    ])
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const open = new Set();
  let i = 0;
  for (const q of questions) {
    while (events[i] && Date.parse(events[i].at) <= Date.parse(q.asOf)) {
      const e = events[i++];
      expect(open.has(e.id)).toBe(!e.add);
      if (e.add) open.add(e.id);
      else open.delete(e.id);
    }
    expect(q.evidence.every(({ id }) => open.has(id))).toBe(true);
    expect(documents.every((d) => open.has(d.id) === visible(d, q.asOf))).toBe(true);
  }
  expect(i).toBe(events.length);
  expect(documents.filter((d) => d.arrived)).toHaveLength(7);
  expect(open.size).toBe(documents.length - 4);
});

it("changes the answer to repeated questions only with a change in what can be known", () => {
  const repeats = [...new Set(questions.map((q) => q.question))]
    .map((prompt) => questions.filter((q) => q.question === prompt))
    .filter((rows) => rows.length > 1);
  expect(repeats).toHaveLength(11);
  let late = 0,
    lost = 0,
    discovered = 0;
  for (const pair of repeats) {
    expect(pair.length).toBe(2);
    const [before, after] = pair;
    expect(before.asOf < after.asOf && before.answer !== after.answer).toBe(true);
    if (after.kind === "absent") {
      expect(sources(before).length).toBeGreaterThan(0);
      expect(sources(before).every((d) => d.deleted && d.deleted <= after.asOf)).toBe(true);
      lost++;
      continue;
    }
    const fresh = sources(after).filter((d) => !visible(d, before.asOf));
    expect(fresh.length).toBeGreaterThan(0);
    if (fresh.some((d) => d.at <= before.asOf && d.arrived > before.asOf)) late++;
    if (before.kind === "absent") discovered++;
  }
  expect({ late, lost, discovered }).toEqual({ late: 3, lost: 4, discovered: 1 });
});

it("keeps three genuinely unanswered requests distinct from hidden or delayed records", () => {
  const standalone = questions.filter(
    (q) =>
      q.kind === "absent" && questions.every((r) => q.id === r.id || q.question !== r.question),
  );
  expect(standalone.map((q) => q.asOf.slice(0, 10))).toEqual([
    "2021-04-14",
    "2023-06-12",
    "2026-11-10",
  ]);
  const [loan, meal, passenger] = standalone;
  const related = (q, words) =>
    documents.filter((d) => visible(d, q.asOf) && words.test(d.title + " " + d.body));
  const charges = /£|pounds?|fee|free of charge/i;
  const loanRows = related(loan, /\bBeda\b|open reel|\bdeck\b/);
  const mealRows = related(meal, /Ivo bought lunch/);
  expect(loanRows.length).toBeGreaterThanOrEqual(3);
  expect(mealRows.length).toBe(1);
  expect([...loanRows, ...mealRows].every((d) => !charges.test(d.body))).toBe(true);
  const missing = related(passenger, /\bgouges\b/);
  expect(missing.length).toBe(1);
  expect(missing[0].body.includes("I think I let someone")).toBe(true);
  expect(visible(record("2026-12-18"), passenger.asOf)).toBe(false);
});

it("requires competing possibilities and a clarifying response on ambiguous requests", () => {
  const unresolved = questions.filter((q) => q.kind === "ambiguous");
  expect(unresolved.length).toBe(5);
  for (const q of unresolved) {
    expect(sources(q).length).toBeGreaterThanOrEqual(2);
    expect(/^(?:Ask|Clarify)\b/.test(q.answer)).toBe(true);
    const cited = q.evidence.map(({ id, anchor }) => byId.get(id).title + " " + anchor).join(" ");
    const alternatives = [
      ["Marigold", "Kitchen"],
      ["Maret", "Ridley"],
      ["amber", "white"],
      ["shell", "ribbon"],
    ];
    expect(
      alternatives.some((pair) => pair.every((s) => cited.includes(s) && q.answer.includes(s))),
    ).toBe(true);
  }
});

it("requires evidence across all six chapter pairings and across years and channels", () => {
  let multi = 0,
    deep = 0,
    years = 0,
    distant = 0,
    cross = 0,
    channels = 0;
  const overlaps = new Set();
  for (const q of questions) {
    const docs = sources(q);
    if (docs.length > 1) multi++;
    if (docs.length >= 3) deep++;
    if (new Set(docs.map((d) => d.channel)).size > 1) channels++;
    if (new Set(docs.map((d) => d.at.slice(0, 4))).size > 1) years++;
    if (docs.some((d) => Date.parse(q.asOf) - Date.parse(d.at) > 5 * 365 * 86_400_000)) distant++;
    const parts = [...new Set(docs.map((d) => story.get(d.id)))].sort();
    if (parts.length > 1) cross++;
    for (let a = 0; a < parts.length; a++)
      for (let b = a + 1; b < parts.length; b++) overlaps.add([parts[a], parts[b]].join("-"));
  }
  expect(overlaps.size).toBe(6);
  expect({ multi, deep, years, distant, cross, channels }).toEqual({
    multi: 86,
    deep: 47,
    years: 44,
    distant: 16,
    cross: 23,
    channels: 64,
  });
});

it("checks changed quantities against the original units, independent of the answer key", () => {
  const amount = (text, re) => {
    const match = re.exec(text);
    expect(Boolean(match)).toBe(true);
    return Number(match[1]);
  };
  const prices = record("2023-05-29").body;
  expect(record("2023-06-03").body.includes("two grown-ups and two bikes")).toBe(true);
  expect(record("2023-06-08").body.includes("on foot both ways")).toBe(true);
  const passenger = amount(prices, /passenger costs £(\d+)/);
  const bike = amount(prices, /Add £(\d+) per cycle/);
  const trailer = amount(prices, /Saturday crossing costs £(\d+)/);
  for (const [date, bikes] of [
    ["2023-06-04", 2],
    ["2023-06-09T14", 1],
  ]) {
    const total = 2 * passenger + bikes * bike + trailer;
    expect(question(date).answer.includes("£" + total)).toBe(true);
  }
  const order = question("2026-10-12T12");
  expect(record("2026-08-30").body.includes("sixteen for food")).toBe(true);
  expect(record("2026-09-30").body.includes("Mantén la cuenta de raciones de naranja")).toBe(true);
  expect(record("2019-06-24T19").body.includes("slice that into eight")).toBe(true);
  const servings = 16;
  const perTin = 8;
  const grammes = amount(record("2024-04-09").body, /(\d+) g of ground almonds/);
  expect(order.answer.includes(String((servings / perTin) * grammes) + " g")).toBe(true);
  const revised = question("2026-10-13");
  const update = record("2026-09-27").body;
  const departure = update.match(/moving to (\d+):(\d+)/);
  expect(Boolean(departure)).toBe(true);
  expect(update.includes("twenty minutes before sailing")).toBe(true);
  expect(record("2025-05-10").body.includes("Forty minutes from the clock")).toBe(true);
  const ride = 40;
  const checkIn = 20;
  const minutes = Number(departure[1]) * 60 + Number(departure[2]) - ride - checkIn;
  expect(revised.answer.includes(new Date(minutes * 60_000).toISOString().slice(11, 16))).toBe(
    true,
  );
});
