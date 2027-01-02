// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { BRIEF_CHARACTERS, renderOrientationBriefs } from "./orientation-briefs.js";
import { calendarLocales, calendarWords, monthTerm, namesCalendarDate } from "./calendar-cues.js";
import { orientationWindow } from "./orientation-clock.js";
import type { OrientationCandidate } from "./orientation-types.js";

const now = Date.parse("2026-11-01T05:35:00Z");
const view = (query = "", timeZone = "America/New_York", at = now) =>
  orientationWindow({
    timeZone,
    now: at,
    query,
    rootMaxChars: 8000,
    tasks: true,
    excludedSources: [],
  });
function event(o: Partial<OrientationCandidate> = {}): OrientationCandidate {
  return {
    kind: "scheduled",
    text: "Studio listening slot",
    at: now + 900000,
    until: now + 2400000,
    priority: 60,
    refs: ["source:room"],
    ...o,
  };
}
describe("owner highlights", () => {
  function report(
    id: string,
    text = "The new shelf layout remains provisional pending a lighting check. ".repeat(3),
    at = now - 60_000,
  ): OrientationCandidate {
    return {
      kind: "update",
      text,
      at,
      refs: ["wiki:" + id, "source:" + id],
      priority: 70,
      status: "recorded · Studio / Workspace",
      subject: "wiki:" + id + "#claim:layout",
    };
  }

  it("adds one whole extra update in spare room without changing the original timing notes", () => {
    const first = event({ at: now, until: now + 1800000 });
    const second = event({ refs: ["source:rent"], text: "Instrument hire" });
    const spare = report("fabric");
    const rows = [first, second];
    const baseline = renderOrientationBriefs(rows, view());
    expect(baseline.timing).toHaveLength(1);
    const result = renderOrientationBriefs(rows, view(), undefined, undefined, () => [
      report("clay", "The glaze is cooling under supervision. ".repeat(5), now - 86400000),
      report("room"),
      spare,
    ]);
    expect(result.briefs.today).toEqual([
      ...baseline.briefs.today,
      { ...spare, text: spare.text.trim() },
    ]);
    expect(result.briefs.week).toHaveLength(0);
    expect(result.timing).toEqual(baseline.timing);
    expect(result.text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    expect(result.proposals).toEqual([]);
  });

  it("keeps a short update and its long citations together, and never clips an oversized row", () => {
    const wide = report("amber", "A glaze test is scheduled before the first workshop.");
    wide.refs.push("source:" + "a".repeat(110), "source:" + "b".repeat(110));
    const picked = renderOrientationBriefs([wide], view());
    expect(picked.briefs.today).toEqual([wide]);
    expect(
      renderOrientationBriefs([], view(), undefined, undefined, () => [
        report("future", undefined, now + 60000),
        report("unchanged", "a".repeat(361)),
        { ...wide, status: "b".repeat(480) },
        event(),
      ]).text,
    ).toBe("");
  });

  it("cannot use a spare update for a new original or displace a proposed source", () => {
    const w = { ...view("What time is the Studio listening slot?"), proposeExcerpts: true };
    const first = event();
    const before = renderOrientationBriefs([first], w);
    expect(before.proposals).toHaveLength(1);
    const unused = (): never => {
      throw new Error("The proposal has priority.");
    };
    expect(renderOrientationBriefs([first], w, undefined, undefined, unused)).toEqual(before);
    const alone = renderOrientationBriefs(
      [],
      { ...view("new shelf layout"), proposeExcerpts: true },
      undefined,
      undefined,
      () => [report("birch")],
    );
    expect(alone.briefs.today).toHaveLength(1);
    expect(alone.proposals).toEqual([]);
  });

  it("prefers an exact reference to several ordinary words when spending the last slot", () => {
    const q = view("What is the status of light test LM904 in the studio?");
    const exact = report("piano", "Shipment LM904 remains on hold awaiting inspection. ".repeat(4));
    const overlap = report(
      "gallery",
      "The studio light test depends on the gallery manager confirming access. ".repeat(3),
    );
    expect(
      renderOrientationBriefs([], q, undefined, undefined, () => [overlap, exact]).briefs.today,
    ).toMatchObject([{ refs: exact.refs }]);
  });

  it("skips date parsing and earlier evidence when there is no current candidate", () => {
    const unused = (): never => {
      throw new Error("Empty brief should have no work");
    };
    const window = {
      ...view(),
      get query(): string {
        return unused();
      },
    };
    expect(renderOrientationBriefs([], window, unused)).toEqual({
      briefs: { today: [], week: [] },
      text: "",
      proposals: [],
    });
  });

  it("only verifies older evidence when a current activity has room to use it", () => {
    let reads = 0;
    const older = () => {
      reads++;
      return [];
    };
    const w = view("Where is the studio listening slot?", "UTC", Date.parse("2027-01-12T12:00Z"));
    const rows = [
      "Acorn rehearsal",
      "Canvas pickup",
      "Sundial fitting",
      "Tea blending",
      "Plum recital",
      "Pine seminar",
    ].map((text, i) => {
      const at = w.now + (i < 3 ? 0 : 86400000) + i * 3600000;
      return event({ text, refs: ["source:r" + i], at, until: at + 1800000 });
    });
    const full = renderOrientationBriefs(rows, w, older);
    expect(full.briefs.today).toHaveLength(3);
    expect(full.briefs.week).toHaveLength(3);
    expect(reads).toBe(0);
    renderOrientationBriefs([rows[0]!], w, older);
    expect(reads).toBe(1);
  });
  it("uses both offsets for a repeated hour and the local week rather than seven elapsed days", () => {
    const w = view();
    expect((w.weekEnd - w.weekStart) / 3600000).toBe(169);
    const { text, briefs } = renderOrientationBriefs([event()], w);
    expect(text).toContain("2026-11-01 01:50 GMT-4–01:15 GMT-5");
    expect(briefs.today).toHaveLength(1);
    const short = view("", "America/New_York", Date.parse("2026-03-08T14:00:00Z"));
    expect((short.weekEnd - short.weekStart) / 3600000).toBe(167);
  });
  it("does not conflate two commitments with the same original and never repeats one in both sections", () => {
    const pair = ["Book the room", "Collect the projector"].map((text, i) =>
      event({ text, kind: "task", refs: ["loop:l" + i, "source:room"], subject: "loop:l" + i }),
    );
    const { briefs } = renderOrientationBriefs([...pair, pair[0]!], view());
    expect(briefs.today.map((x) => x.text).sort()).toEqual(pair.map((x) => x.text));
    expect(briefs.week).toEqual([]);
  });
  it("keeps whole statements, valid handles and both horizons within a single prompt bound", () => {
    const rows = Array.from({ length: 20 }, (_, i) =>
      event({
        text: "Tentative " + i + " " + '"'.repeat(65) + " only with a permit",
        refs: ["source:room" + i],
        at: now - i * 8640000,
        until: now - i * 8640000 + 3600000,
      }),
    );
    const { text, briefs } = renderOrientationBriefs(rows, view());
    expect(text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    expect(briefs.today.length).toBeGreaterThan(0);
    expect(briefs.week.length).toBeGreaterThan(0);
    expect(briefs.today.length).toBeLessThanOrEqual(3);
    expect(briefs.week.length).toBeLessThanOrEqual(3);
    const rendered = JSON.parse(text.slice(text.indexOf("{")));
    for (const item of [...briefs.today, ...briefs.week]) {
      const line = [...rendered.Today, ...rendered["This week"]].find((v) => v[2] === item.text);
      expect(line.slice(3)).toEqual(item.refs);
      expect(line[2]).toMatch(/only with a permit$/);
    }
  });
  it("never shortens a condition, revives a boundary or reverses the order of displayed digits", () => {
    const w = view();
    const { text } = renderOrientationBriefs(
      [
        event({ text: "x".repeat(180) + " if permitted" }),
        event({ text: "Door \u202E218" }),
        event({ refs: ["source:invalid key"] }),
        event({ refs: [] }),
        event({ at: w.weekEnd, until: w.weekEnd + 1000 }),
        event({ at: w.weekStart - 1000, until: w.weekStart }),
        event({ at: NaN }),
      ],
      w,
    );
    expect(text).toBe("");
  });
});

it("keeps both parts of a lopsided question and lets unrelated time slots stay empty", () => {
  const at = (n: number) => now + (n + 1) * 3600000;
  const noise = Array.from({ length: 9 }, (_, i) =>
    event({
      text: "Reserve workshop " + i,
      at: at(i),
      until: at(i) + 600000,
      refs: ["source:n" + i],
    }),
  );
  const a = event({
    text: "Return porcelain shutters to the greenhouse loading platform",
    at: at(8),
    until: at(8) + 900000,
  });
  const b = event({
    text: "Dry fabric samples",
    at: at(7),
    until: at(7) + 900000,
    refs: ["source:sample"],
  });
  const input = [...noise.slice(0, 7), a, b];
  const passive = renderOrientationBriefs(input, view());
  const focused = renderOrientationBriefs(
    input,
    view("When do I return the greenhouse loading platform porcelain shutters and dry the fabric?"),
  );
  expect(focused.briefs.today.map((x) => x.text)).toEqual([a.text, b.text]);
  expect(focused.text.length).toBeLessThan(passive.text.length);
});

it("derives only exact scheduled overlap from the displayed endpoints", () => {
  const lower = event({ text: "Set up signs", at: now, until: now + 55 * 60000 });
  const inside = event({
    text: "Drop off keys",
    at: now + 15 * 60000,
    until: now + 40 * 60000,
    refs: ["source:drop"],
  });
  const read = (a: OrientationCandidate, b: OrientationCandidate) =>
    renderOrientationBriefs([a, b], view()).text;
  expect(read(lower, inside)).toContain("rows 1 & 2 overlap by 25 min");
  for (const partial of [
    { status: "invitation" },
    { status: "tentative" },
    { until: inside.until! + 1 },
    { allDay: true },
    { refs: [] },
    { until: undefined },
    { at: lower.until!, until: now + 60 * 60000 },
  ]) {
    expect(read(lower, { ...inside, ...partial })).not.toContain("overlap by");
  }
});

it("identifies the earlier repeated hour even when question ranking flips the row order", () => {
  const a = event({ text: "Antenna", at: now, until: now + 300000 });
  const b = event({
    text: "Velvet receiver panel installation",
    at: now + 3600000,
    until: now + 3900000,
    priority: 120,
    refs: ["source:panel"],
  });
  const { text, briefs } = renderOrientationBriefs(
    [a, b],
    view("When is the receiver panel installation?"),
  );
  expect(briefs.today[0]!.text).toBe(b.text);
  expect(text).toContain("Today row 2 starts 60 min before row 1");
});

it.each(["ZX-421", "zx_421", "ZX/421", "ZX421"])(
  "prefers the exact reference %s even when another item shares the surrounding words",
  (query) => {
    const others = Array.from({ length: 7 }, (_, i) =>
      event({
        text:
          "Glaze workshop visitor " +
          ["ZX-421-S", "ZX-421-2", "ZX-422", "ZX-421-B", "YX-421", "ZX421S", "ZX-429"][i],
        refs: ["source:d" + i],
      }),
    );
    const exact = event({
      text: "Pickup ZX-421",
      at: now + 6 * 3600_000,
      until: undefined,
      refs: ["source:pickup"],
    });
    const { briefs } = renderOrientationBriefs(
      [...others, exact],
      view("When is the glaze workshop visitor " + query + "?"),
    );
    expect(briefs.today[0]?.text).toBe(exact.text);
  },
);

describe("a named occurrence of a recurring booking", () => {
  const monday = Date.parse("2026-10-26T10:00:00Z");
  const series = [27, 28, 29, 30].map((day) => {
    const at = Date.parse("2026-10-" + day + "T09:00:00Z");
    return event({
      at,
      until: at + 3600000,
      text: "Ceramics induction",
      refs: ["source:kiln" + day],
    });
  });
  const show = (query: string, rows = series, zone = "UTC", at = monday) =>
    renderOrientationBriefs(rows, { ...view(query, zone, at), proposeExcerpts: true });
  const ids = (query: string, rows = series) =>
    show(query, rows).proposals.map((p) => p.documentId);

  it.each([
    "Which room for ceramics induction on Friday?",
    "Which room for Friday’s ceramics induction?",
    "Where is Friday’s ceramics induction?",
    "What time is Friday's ceramics induction?",
    "When is Friday’s ceramics induction?",
    "Ceramics induction le vendredi",
    "À quelle heure est Ceramics induction le vendredi ?",
    "Ceramics induction am Freitag",
    "Ceramics induction on 2026-10-30",
  ])("keeps the requested day ahead of nearer repeats in %s", (query) => {
    for (const rows of [series, [...series].reverse()]) {
      const { briefs, proposals, text } = show(query, rows);
      expect(briefs.week[0]?.refs).toEqual(["source:kiln30"]);
      expect(briefs.week).toHaveLength(3);
      expect(proposals.map((p) => p.documentId)).toEqual(["kiln30"]);
      expect(text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    }
  });
  it("recognizes every spelled month used in localized booking dates", () => {
    for (const locale of calendarLocales) {
      const formatter = new Intl.DateTimeFormat(locale, { timeZone: "UTC", month: "long" });
      for (let i = 0; i < 12; i++) {
        const name = formatter.format(Date.UTC(2026, i, 1)).toLowerCase();
        expect(calendarWords(name)).toEqual([name]);
        expect(monthTerm(name)).toEqual("month:" + i);
        expect(namesCalendarDate(name.endsWith("月") ? name + "12日" : "12 " + name)).toBe(true);
      }
    }
  });
  it.each(["November", "novembre", "noviembre", "novembro"])(
    "a month by itself cannot open a different subject (%s)",
    (month) => {
      const item = event({ text: month + " quilt awards" });
      const ids = (q: string) =>
        renderOrientationBriefs([item], { ...view(q), proposeExcerpts: true }).proposals.map(
          (p) => p.documentId,
        );
      expect(ids("Induction in " + month)).toEqual([]);
      expect(ids("Quilt awards in " + month)).toEqual(["room"]);
    },
  );
  it("uses the owner's Friday even while the UTC label is Thursday", () => {
    const rows = series.map((row) => {
      const at = row.at - 10 * 3600000;
      return { ...row, at, until: at + 600000 };
    });
    const question = "Ceramics induction on Friday";
    expect(show(question, rows, "Asia/Tokyo").proposals.map((p) => p.documentId)).toEqual([
      "kiln30",
    ]);
    // In UTC none of the four appointments is on Friday.
    expect(show(question, rows, "UTC").proposals).toEqual([]);
  });
  it("keeps a lone mismatch as a link, even when a wiki update cites that booking", () => {
    const tuesday = series[0]!;
    const duplicate = event({
      at: monday,
      kind: "update",
      text: "Details for ceramics induction",
      refs: ["wiki:notice", "source:kiln27"],
    });
    for (const query of ["Ceramics induction on Friday", "Ceramics induction on 2026-10-30"]) {
      const only = show(query, [tuesday]);
      expect(only.briefs.week[0]?.refs).toEqual(["source:kiln27"]);
      expect(only.proposals).toEqual([]);
      expect(ids(query, [duplicate, tuesday])).toEqual([]);
      expect(ids(query, [series[3]!])).toEqual(["kiln30"]);
    }
    expect(ids("Ceramics induction tomorrow", [tuesday])).toEqual(["kiln27"]);
    expect(ids("Ceramics induction", [tuesday])).toEqual(["kiln27"]);
  });
  it("keeps a shorter suffix from hiding a named series, even on the requested date", () => {
    const short = { ...series[3]!, text: "Induction", refs: ["source:short"] };
    const query = "Where is ceramics induction on Friday?";
    for (const rows of [
      [short, ...series],
      [...series, short],
    ]) {
      expect(ids(query, rows)).toEqual(["kiln30"]);
      expect(
        ids(
          query,
          rows.filter((r) => r !== series[3]),
        ),
      ).toEqual([]);
    }
  });
  it.each(["Friday", "viernes", "vendredi", "Freitag"])(
    "treats %s alone as a date for both a calendar entry and a wiki update",
    (label) => {
      const tuesday = series[0]!;
      const rows = [
        { ...tuesday, text: label + " rehearsal" },
        {
          ...tuesday,
          kind: "update" as const,
          text: "Preview for " + label,
          refs: ["wiki:entry", "source:note"],
        },
      ];
      expect(ids("What happens on " + label + "?", rows)).toEqual([]);
      expect(ids(label + " rehearsal", rows)).toContain("kiln27");
    },
  );
  it("uses an exact one-word title with a day, even after every sibling disappears", () => {
    const rows = series.map((r) => ({ ...r, text: "Weaving" }));
    expect(ids("Where is weaving on Friday?", rows)).toEqual(["kiln30"]);
    expect(ids("Weaving on Friday", rows.slice(0, 1))).toEqual([]);
    expect(ids("Weaving on 2026-10-30", rows.slice(0, 1))).toEqual([]);
    expect(ids("Weaving 2026-10-30", rows)).toEqual(["kiln30"]);
    expect(ids("Weaving on Friday", rows.slice(-1))).toEqual(["kiln30"]);
    expect(ids("Weaving next Friday", rows)).toEqual(ids("Weaving", rows));
    expect(
      ids(
        "Where is weaving on Friday?",
        rows.map((r) => ({ ...r, text: "Weaving practice" })),
      ),
    ).toEqual(["kiln27", "kiln28", "kiln29"]);
  });
  it("keeps other days as leads when the named occurrence is missing", () => {
    for (const query of ["Ceramics induction on Saturday", "Ceramics induction on 2026-10-31"]) {
      const result = show(query);
      expect(result.proposals).toEqual([]);
      expect(result.briefs.week).toHaveLength(3);
    }
    // An update pointing at an occurrence from another day cannot give
    // its original a second way into the opening.
    const duplicate = event({
      kind: "update",
      at: monday - 60000,
      until: monday,
      text: "Ceramics induction",
      refs: ["wiki:notice", "source:kiln27"],
    });
    expect(ids("Ceramics induction on Friday", [duplicate, ...series])).toEqual(["kiln30"]);
  });
  it("leaves comparisons, separate subjects, unclear and invalid dates alone", () => {
    const ordinary = ids("Which room for ceramics induction?");
    expect(ordinary).toEqual(["kiln27", "kiln28", "kiln29"]);
    for (const query of [
      "Ceramics induction on Tuesday and Friday",
      "Ceramics induction on Friday 2026-10-30",
      "Compare the ceramics induction on Friday",
      "Ceramics induction next Friday",
      "Ceramics induction on Friday next week",
      "Ceramics induction for tomorrow or Friday",
      "Ceramics induction mañana",
      "Ceramics induction on 2026-10-62",
      "Both rooms for ceramics induction on Friday",
      "Les deux séances de ceramics induction le vendredi",
      "The two rooms for ceramics induction on Friday",
      "Friday lunch and ceramics induction",
      "Can you compare Friday’s ceramics induction?",
      "Is the lunch before Friday’s ceramics induction?",
      "When is next Friday's ceramics induction?",
      "Which room for induction on Friday?",
    ])
      expect(ids(query)).toEqual(ordinary);
    const saturday = Date.parse("2026-10-31T12:00:00Z");
    expect(show("Ceramics induction on Tuesday", series, "UTC", saturday).proposals).toEqual(
      show("Ceramics induction", series, "UTC", saturday).proposals,
    );
    expect(
      show("Ceramics induction on 2026-10-27", series, "UTC", saturday).proposals.map(
        (p) => p.documentId,
      ),
    ).toEqual(["kiln27"]);
  });
  it("uses local calendar dates for an adjacent day without changing other occurrences", () => {
    const when = series[1]!.at;
    const rows = [...series].reverse();
    for (const [term, day] of [
      ["today", "28"],
      ["tomorrow", "29"],
      ["yesterday", "27"],
      ["demain", "29"],
      ["oggi", "28"],
      ["hoy", "28"],
    ] as const) {
      expect(
        show("Room for ceramics induction " + term + "?", rows, "UTC", when).proposals.map(
          (p) => p.documentId,
        ),
      ).toEqual(["kiln" + day]);
    }
    expect(
      show("Room for tomorrow’s ceramics induction?", rows, "UTC", when).proposals.map(
        (p) => p.documentId,
      ),
    ).toEqual(["kiln29"]);
  });
  it("separates a Monday booking from Sunday and withholds a previous session even through a shared page", () => {
    const when = Date.parse("2026-11-01T18:00Z");
    const query = "When is ceramics induction tomorrow?";
    const old = series[3]!;
    const at = Date.parse("2026-11-02T10:00Z");
    const monday = { ...old, at, until: at + 1800000, refs: ["source:mon"] };
    const duplicate = event({
      at: when,
      kind: "update",
      text: "Ceramics induction details",
      refs: ["wiki:note", old.refs[0]!],
    });
    const other = event({ at, text: "Another class" });
    const result = show(query, [old, monday, duplicate, other], "UTC", when);
    expect(result.proposals.map((p) => p.documentId)).toEqual(["mon"]);
    expect(result.text).toContain('"Requested date":[["2026-11-02 10:00');
    expect(result.text).not.toContain(other.text);
    expect(result.briefs.week).toHaveLength(1);
    expect(result.briefs.week[0]?.refs).toEqual(old.refs);
    expect(show(query, [old, duplicate], "UTC", when).proposals).toEqual([]);
    const span = { ...old, until: Date.parse("2026-10-31T00:30Z") };
    expect(show(query, [span, monday], "UTC", when).proposals.map((p) => p.documentId)).toEqual([
      "mon",
    ]);
    expect(show(query, [{ ...old, until: at + 100 }, monday], "UTC", when).proposals).toEqual([]);
    expect(show(query, [{ ...old, until: at + 1 }, duplicate], "UTC", when).proposals).toEqual([]);
    for (const q of [
      "",
      "Ceramics induction",
      "When is ceramics induction tomorrow or next month?",
      "Compare both rooms for ceramics induction tomorrow",
      "What is on tomorrow?",
    ]) {
      expect(show(q, [old, duplicate, monday], "UTC", when).text).not.toContain("Requested date");
    }
  });

  it("preserves alternatives at the requested time and ignores a series crossing midnight", () => {
    const query = "Ceramics induction on Friday";
    const friday = series[3]!;
    const twin = { ...friday, refs: ["source:twin"] };
    const result = show(query, [series[0]!, friday, twin]);
    expect(result.ambiguousBooking).toBe(true);
    expect(result.proposals.map((p) => p.alternativeId).sort()).toEqual(["kiln30", "twin"]);
    const span = [{ ...series[0]!, until: series[1]!.at }, ...series.slice(1)];
    expect(ids(query, span)).toEqual(ids("Ceramics induction", span));
  });
  it("keeps both Friday sessions and preserves exact reference priority", () => {
    const friday = series[3]!;
    const at = friday.at + 3 * 3600000;
    const extra = { ...friday, at, until: at + 3600000, refs: ["source:second"] };
    expect(ids("Ceramics induction on Friday", [...series, extra])).toEqual(["kiln30", "second"]);
    const ticket = { ...extra, text: "Return card ZX-421", refs: ["source:ticket"] };
    const result = show("Check ZX-421 for ceramics induction on Friday", [...series, ticket]);
    expect(result.briefs.week[0]?.refs).toEqual(ticket.refs);
    expect(result.proposals.map((p) => p.documentId)).toEqual(["ticket", "kiln30"]);
  });
});

it("covers a second subject before another nearly identical appointment and its overlap", () => {
  const rows = [
    "Morning orchid trials with Rumi",
    "Morning orchid trials with Sal",
    "Studio inventory",
    "Deliver glassware to the van",
    "Morning orchid trials at the terrace",
    "Handle incoming post",
    "Illustration workshop",
    "Schedule conference calls",
  ].map((text, index) => {
    const at = now + (index === 2 ? 0 : index === 3 ? 5 : index === 4 ? 2 : index) * 3600000;
    return event({ text, at, until: at + 1800000, refs: ["source:x" + index] });
  });
  const { briefs, text } = renderOrientationBriefs(
    rows,
    view("Which morning orchid trials are before the glassware delivery?", "UTC"),
  );
  expect(briefs.today.map((row) => row.text)).toContain("Deliver glassware to the van");
  expect(briefs.today.length).toBeLessThanOrEqual(3);
  expect(text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
});

it("uses a spare slot only for a named pair and keeps crowded alternatives as links", () => {
  const pair = ["first", "second"].map((id) =>
    event({ text: "Studio rehearsal today", refs: ["source:" + id] }),
  );
  const show = (query: string, more: OrientationCandidate[] = []) =>
    renderOrientationBriefs([...pair, ...more], { ...view(query), proposeExcerpts: true });
  const ask = "Where is the studio rehearsal?";
  expect(show(ask).proposals).toHaveLength(2);
  const leads = renderOrientationBriefs(pair, view(ask));
  expect(leads.briefs.today).toHaveLength(1);
  expect(leads.briefs.today[0]!.refs.sort()).toEqual(["source:first", "source:second"]);
  expect(leads.proposals).toEqual([]);
  expect(show("Which rehearsal today?").proposals).toEqual([]);
  expect(show("What is happening today?").briefs.today).toHaveLength(1);
  const full = show(ask, [
    event({ text: "Lunch delivery", refs: ["source:delivery"] }),
    event({ text: "Poster design", refs: ["source:poster"] }),
  ]);
  expect(full.briefs.today).toHaveLength(3);
  expect(full.text).toContain("source:first");
  expect(full.text).toContain("source:second");
  expect(full.proposals).toEqual([]);
  expect(full.text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
});

it("reserves reads for independent records when two matching bookings have different statuses", () => {
  const pair = ["scheduled", "tentative"].map((status) =>
    event({ text: "AC123 studio workshop", status, refs: ["source:" + status] }),
  );
  const others = ["parcel delivery", "orchard rehearsal"].map((text, i) =>
    event({
      text,
      at: now - (i + 1) * 86400000,
      until: undefined,
      refs: ["source:other" + i],
    }),
  );
  const result = renderOrientationBriefs([...pair, ...others], {
    ...view("Where are the AC123 studio workshop, parcel delivery and orchard rehearsal?"),
    proposeExcerpts: true,
  });
  expect(result.briefs.today.flatMap((r) => r.refs).sort()).toEqual([
    "source:scheduled",
    "source:tentative",
  ]);
  expect(result.proposals.map((p) => p.documentId).sort()).toEqual(["other0", "other1"]);
});

it("opens only originals whose specific reference agrees with the question", () => {
  const rows = ["XZ482", "XZ483"].map((code, i) =>
    event({ text: code + " clay samples", at: now + (1 + i) * 60_000, refs: ["source:" + code] }),
  );
  const opens = (query: string) =>
    renderOrientationBriefs(rows, { ...view(query), proposeExcerpts: true }).proposals.map(
      (p) => p.documentId,
    );
  expect(opens("XZ482 clay samples")).toEqual(["XZ482"]);
  expect(opens("XZ481 clay samples")).toEqual([]);
  expect(opens("XZ482 and XZ483 clay samples").sort()).toEqual(["XZ482", "XZ483"]);
});

describe("historical context and original selection", () => {
  const query = "Marine volunteers kiln booking";
  const dated = (text: string, key: string, historical = false, wiki = "forge") =>
    event({
      text,
      kind: historical ? "fact" : "update",
      status: "recorded",
      at: historical ? Date.parse("2026-10-21T14:05:00Z") : now - 60000,
      until: undefined,
      refs: ["wiki:" + wiki, "source:" + key],
    });
  const old = dated("The marine volunteers share the amber forge.", "history", true);
  const fresh = dated("The amber forge requires a kiln booking.", "today");
  function show(rows: OrientationCandidate[], ask = query) {
    return renderOrientationBriefs(rows, { ...view(ask), proposeExcerpts: true });
  }
  it("dates a single older connection separately and leaves the two calendar views intact", () => {
    const { briefs, text, proposals } = show([fresh, old]);
    expect(briefs).toEqual(show([fresh]).briefs);
    expect(JSON.parse(text.slice(text.indexOf("{"))).Earlier).toEqual([
      ["2026-10-21 10:05", "recorded", old.text, ...old.refs],
    ]);
    expect(proposals.map((p) => p.documentId).sort()).toEqual(["history", "today"]);
    expect(text.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
  });
  it("does not reuse one competing booking as the source of an Earlier fact", () => {
    const pair = ["history", "copy"].map((id) =>
      event({ text: "Materials delivery", refs: ["source:" + id] }),
    );
    expect(show([fresh, old]).earlier).toBeDefined();
    const result = show([fresh, old, ...pair]);
    expect(result.earlier).toBeUndefined();
    expect(result.text).not.toContain(old.text);
    expect(result.proposals.map((p) => p.documentId)).toEqual(["today"]);
  });
  it("requires two independent observations with complementary clues and one clear connection", () => {
    const rival = dated("The marine volunteers rent the amber forge.", "rival", true);
    for (const rows of [
      [old],
      [fresh, old, rival],
      [fresh, { ...old, refs: ["wiki:another", "source:history"] }],
      [fresh, { ...old, refs: fresh.refs }],
      [fresh, { ...old, refs: [...old.refs, "source:other"] }],
      [fresh, { ...old, text: "The marine volunteers have a blue studio." }],
      [fresh, { ...old, text: "The amber forge hosts marine artists." }],
      [fresh, { ...old, at: now }],
      [fresh, { ...old, text: old.text + " Kiln booking." }],
      [
        { ...fresh, text: "Box 12345 for the kiln booking." },
        { ...old, text: "The marine volunteers hold ticket 12345." },
      ],
      [
        { ...fresh, text: fresh.text + " XZ481" },
        { ...old, text: old.text + " XZ482" },
      ],
    ])
      expect(show(rows).text, JSON.stringify(rows)).not.toContain('"Earlier"');
    expect(show([old, fresh], "").text).not.toContain(old.text);
    expect(show([old, fresh], query + " XY478").text).not.toContain(old.text);
  });
  it("uses a shared detail unique to one current item and drops an ambiguous link", () => {
    const ask = "Which swatch should I use for the green banners today?";
    const older = dated(
      "The weaver keeps each swatch on a square of unbleached linen.",
      "rule",
      true,
    );
    const update = dated("The weaver chose the striped swatch for the green banners.", "textile");
    expect(show([update, older], ask).earlier?.[2]).toBe(older.text);
    const unrelated = dated("The weaver will visit the museum at noon.", "visit", false, "trip");
    expect(show([update, unrelated, older], ask).earlier).toBeUndefined();
    const end = update.at + 120_000;
    const timed = { ...older, validUntil: end };
    expect(show([update, timed], ask).validUntil).toBe(end);
    expect(show([update, unrelated, timed], ask).validUntil).toBeUndefined();
    for (const text of [
      "The weaver left the swatch on the front step.",
      "The weaver finished pressing the mottled swatch.",
    ])
      expect(show([update, { ...older, text }], ask).earlier, text).toBeUndefined();
  });
  it("does not carry a completed handoff into a new collection", () => {
    const ask = "Où est le colis du relieur noir aujourd’hui ?";
    const oldParcel = dated("Le relieur a déposé le colis au casier bleu.", "previous", true);
    const update = dated("Le colis noir du relieur attend dans le casier rouge.", "now");
    expect(show([update, oldParcel], ask).earlier).toBeUndefined();
    expect(
      show(
        [update, { ...oldParcel, text: "Le relieur conserve le colis au casier du magasin." }],
        ask,
      ).earlier,
    ).toBeDefined();
  });
  it("requires informative links for an appointment, including across two different parts of a question", () => {
    const ask = "Where is my lesson with the apprentice today?";
    const current = event({ text: "Lesson today in the ceramics workshop." });
    const rule = dated("The apprentice keeps a toolbox in the ceramics workshop.", "box", true);
    const links = (text: string) => show([current, { ...rule, text }], ask).earlier;
    expect(links(rule.text)?.[2]).toBe(rule.text);
    expect(links("The apprentice keeps a toolbox in the ceramics lab.")).toBeUndefined();
    const generic = event({ text: "Marcação para o curso de cerâmica na praça." });
    const other = dated("O curso muda para o pátio central.", "old-course", true);
    expect(show([generic, other], "Onde começa o curso de cerâmica hoje?").earlier).toBeUndefined();
  });
  it("keeps an alternative with two overlapping clues but does not open a lone ambiguous word", () => {
    const first = dated("The nature walk is outside today.", "park");
    const second = dated("The nature walk starts in the library.", "hall", false, "council");
    const remote = dated("Nature photography classes.", "art", false, "art");
    const read = (row: OrientationCandidate) =>
      show([first, row], "Is the nature walk outside or inside today?").proposals.map(
        (r) => r.documentId,
      );
    expect(read(second)).toContain("hall");
    expect(read(remote)).toEqual(["park"]);
  });
  it("recognizes repeated interrogatives and requires an independent link for a time-only match", () => {
    const one = dated("The woodland kiosk has the new shuttle tickets today.", "first");
    const two = dated("The shuttle tickets allow unlimited rides today.", "second", false, "recap");
    const open = (text: string) =>
      show(
        [one, { ...two, text }],
        "What can I buy at the woodland kiosk today and what will it get me?",
      ).proposals.map((r) => r.documentId);
    expect(open(two.text)).toContain("second");
    expect(open("An unrelated sale starts today.")).not.toContain("second");
  });
  it("does not treat a literal today as a different subject for two current records", () => {
    const main = dated("The spring lantern parade is in the village square.", "main");
    const ids = (when: string) =>
      show(
        [
          main,
          dated("The spring lantern sale is " + when + " by the school.", "shop", false, "shop"),
        ],
        "Where is the spring lantern parade " + when + "?",
      ).proposals.map((p) => p.documentId);
    expect(ids("today")).toEqual(["main"]);
    expect(ids("tomorrow")).toContain("shop");
  });
  it("keeps a short subject modifier when two events share the entire longer title", () => {
    const first = dated("El taller de luz en Jardín Alto comienza a las cinco.", "lamps");
    const second = dated(
      "El taller de mosaicos en Jardín Alto comienza a las dos.",
      "tiles",
      false,
      "other",
    );
    const older = dated(
      "El taller de luz en Jardín Alto ofrece linternas para todos.",
      "older",
      true,
    );
    const ask = "¿Cuándo comienza el taller de luz en Jardín Alto y hay linternas?";
    expect(show([first, second, older], ask).proposals).toContainEqual(
      expect.objectContaining({ documentId: "older", companionId: "lamps" }),
    );
    expect(show([first, second, older], ask.replace("de luz ", "")).earlier).toBeUndefined();
  });
  it("an attached noun can protect an additional record beside two exact terms", () => {
    const a = dated("Die neue Karte für die Brücke kommt heute per Post.", "letter");
    const b = dated(
      "Die neue Karte für die Brücke liegt beim Hafenmeister.",
      "counter",
      false,
      "other",
    );
    const ids = (q: string) => show([a, b], q).proposals.map((p) => p.documentId);
    expect(ids("Karte für die Brücke heute?")).not.toContain("counter");
    expect(ids("Karte für die Brücke heute Fähre?")).not.toContain("counter");
    expect(ids("Karte für die Brücke heute Hafen?")).toContain("counter");
    expect(ids("Hafen?")).toEqual([]);
  });
  it("can identify a named subject independently even when the new notice repeats all three words", () => {
    const ask = "Which room holds the harbour portrait session on opening night?";
    const current = dated(
      "The harbour portrait session on opening night uses Studio Silver at Reed Lodge.",
      "current",
    );
    const origin = dated(
      "The harbour portrait session at Reed Lodge is the evening class for junior artists.",
      "origin",
      true,
    );
    const repeated = dated("The harbour portrait session at Reed Lodge.", "copy", true);
    const other = dated(
      "The harbour portrait session at Reed Lodge is the evening class for older artists.",
      "peer",
      true,
    );
    const temporary = dated(
      "The harbour portrait session at Reed Lodge ran through the afternoon handover.",
      "temporary",
      true,
    );
    const text = show([current, origin], ask).text;
    expect(text).toContain(origin.text);
    for (const candidates of [
      [current, repeated],
      [current, temporary],
      [current, origin, other],
      [current, { ...origin, text: origin.text.replace("Reed", "Alder") }],
      [
        { ...current, text: "The harbour portrait session at Reed Lodge is in Studio Silver." },
        origin,
      ],
      [current, { ...origin, refs: ["wiki:other", "source:origin"] }],
    ])
      expect(show(candidates, ask).text).not.toContain('"Earlier"');
  });
  it("demands independent detail before a different page uses the last read", () => {
    const other = dated(
      "The kiln booking for the visiting divers has a separate deposit.",
      "dive",
      false,
      "mural",
    );
    const docs = (ask: string) =>
      show([old, fresh, other], ask)
        .proposals.map((p) => p.documentId)
        .sort();
    expect(docs(query)).toEqual(["history", "today"]);
    expect(show([old, fresh, other]).text).toContain(other.text);
    expect(docs(query + " and the visiting divers")).toEqual(["dive", "history", "today"]);
    const disputed = {
      ...other,
      text: "The kiln booking for the amber forge still needs a deposit.",
    };
    expect(show([old, fresh, disputed]).proposals.map((p) => p.documentId)).toContain("dive");
  });
  it("uses an older request to point to a current decision without volunteering the old place", () => {
    const target = dated("The amber forge moved to the harbour.", "notice");
    const neighbor = dated(
      "Marine volunteers have access to the harbour office.",
      "unrelated",
      false,
      "office",
    );
    const prior = dated(
      "The marine volunteers went to the amber forge near the bridge.",
      "history",
      true,
    );
    const ask = "Which harbour for the marine volunteers?";
    const base = show([target, neighbor], ask);
    expect(base.proposals.map((p) => p.documentId)).not.toContain("notice");
    const withPast = show([target, neighbor, prior], ask);
    expect(withPast.text).toEqual(base.text);
    expect(withPast.proposals.map((p) => p.documentId)).toContain("notice");
    expect(withPast.proposals.map((p) => p.documentId)).not.toContain("history");
    // Two equally plausible destinations cannot choose one another's sources.
    const other = dated("The amber forge moved to the harbour office.", "alternative");
    const tied = show([target, neighbor, other, prior], ask);
    expect(tied.proposals).toEqual(show([target, neighbor, other], ask).proposals);
  });
  it("keeps a past event out of contextual leads even when it names no date", () => {
    const positive = { ...old, text: "The marine volunteers are based at the amber forge." };
    for (const text of [
      "The marine volunteers signed in at the amber forge.",
      "The marine volunteers were at the amber forge.",
      "The marine volunteers went to the amber forge yesterday.",
    ]) {
      expect(show([fresh, { ...old, text }]).text).not.toContain('"Earlier"');
    }
    expect(show([fresh, positive]).text).toContain(positive.text);
    expect(
      show([
        fresh,
        { ...old, text: "The marine volunteers use the amber forge for painted tiles." },
      ]).text,
    ).toContain("painted tiles");
  });
  it("requires a shared phrase or further independent evidence for a calendar link", () => {
    const notice = dated(
      "The signal horn kit marks the official end of the junior relay.",
      "team",
      true,
    );
    const opening = (text: string) =>
      show([notice, event({ text })], "When is the signal for the relay scheduled?");
    expect(opening("Signal horn kit for the relay").text).toContain(notice.text);
    expect(opening("Signal kit and horn for the relay").text).not.toContain(notice.text);
    expect(opening("Signal horn kit for a ceremony").text).not.toContain(notice.text);
  });
  it("connects two independently requested halves of the same page and keeps stronger matches ahead", () => {
    const rule = dated("Copper festival permits are for the visiting musicians.", "rule", true);
    const update = dated("Copper registration forms are available by the marquee.", "form");
    const ask = "Where are the copper festival permits registration forms?";
    expect(show([update, rule], ask).proposals.map((p) => p.documentId)).toEqual(["form", "rule"]);
    const other = dated(
      "Use the copper festival permits registration forms for drummers only.",
      "alternative",
      false,
      "other",
    );
    const scoped = show([update, rule, other], ask + " For drummers.");
    expect(scoped.proposals.map((p) => p.documentId)).toEqual(["alternative"]);
    expect(scoped.earlier).toBeUndefined();
    expect(
      show([update, { ...rule, text: "Copper permits are for the musicians." }], ask).earlier,
    ).toBeUndefined();
  });
  it.each([
    ["morning", "evening"],
    ["afternoon", "morning"],
    ["matin", "soir"],
    ["mattina", "pomeriggio"],
    ["manhã", "tarde"],
  ])("does not carry a %s workshop rule over to the %s session", (prior, session) => {
    const visit = dated("The " + session + " windmill workshop meets outside.", "class");
    const question = "Does the " + session + " windmill workshop accept vouchers?";
    const permit = (slot: string) =>
      dated("The " + slot + " windmill workshop accepts vouchers.", "old", true);
    expect(show([visit, permit(prior)], question).earlier).toBeUndefined();
    const different = "Does the " + prior + " windmill workshop accept vouchers?";
    expect(show([visit, permit("")], different).earlier).toBeUndefined();
    expect(show([visit, permit(session)], question).earlier?.[2]).toBe(permit(session).text);
  });
  it("selects the requested attribute on a shared subject even without a new keyword for the current record", () => {
    const current = dated("The windmill workshop starts at noon outside.", "time");
    const ink = dated("The windmill workshop stores brushes in the porcelain cup.", "tools", true);
    const fee = dated(
      "The windmill workshop accepts vouchers for the entrance fee.",
      "tickets",
      true,
    );
    const other = dated("The windmill garden is open at noon.", "garden", false, "garden");
    const rows = [other, current, ink, fee];
    const question = "When is the windmill workshop";
    expect(show(rows, question + "?").earlier).toBeUndefined();
    for (const [detail, doc] of [
      ["where are the brushes", "tools"],
      ["can I use vouchers", "tickets"],
    ] as const) {
      const pick = show(rows, question + " and " + detail + "?");
      expect(pick.proposals).toContainEqual(
        expect.objectContaining({ documentId: doc, companionId: "time" }),
      );
    }
    const ask = question + " and where are the brushes?";
    for (const conflict of [
      dated("The windmill workshop puts brushes in the red case.", "second", true),
      dated("The windmill workshop charged for brushes last year.", "expired", true),
      dated("The windmill workshop in hall 17 stores brushes by the door.", "other-room", true),
    ]) {
      const check = [current, fee, conflict];
      if (conflict.refs.includes("source:second")) check.push(ink);
      expect(show(check, ask).earlier).toBeUndefined();
    }
  });

  it("distinguishes an explicit secondary subject from a mention of the common title", () => {
    const policy = dated("The marine volunteers share the amber forge.", "policy", true);
    const shift = dated("The kiln booking at the amber forge includes the cobalt shelf.", "shift");
    const extra = (text: string, ask: string) =>
      show([shift, policy, dated(text, "extra", false, "secondary")], ask).proposals.map(
        (p) => p.documentId,
      );
    const ask = query + " and storage?";
    expect(extra("The amber forge has dry storage above the entrance.", ask)).not.toContain(
      "extra",
    );
    expect(extra("The cobalt shelf holds dry storage after the firing.", ask)).toContain("extra");
    expect(
      extra("The corner storage can hold the volunteers' samples.", query + " and corner storage?"),
    ).toContain("extra");
    expect(
      extra("The painting kiln belongs to the visiting artists.", query + " and painting kiln?"),
    ).toContain("extra");
  });
  it("keeps a weak update on a crowded day only when another clue ties it to a strong match", () => {
    const primary = event({ text: "Design meeting for the copper fountain in the atrium" });
    const peers = Array.from({ length: 6 }, (_, i) =>
      event({
        text: "Other activity " + i,
        refs: ["source:noise" + i],
        at: now + 3600000 * (i + 1),
        until: undefined,
      }),
    );
    const candidate = dated("The outdoor platform needs an additional licensed engineer.", "note");
    candidate.at -= 24 * 3600_000;
    candidate.status = "recorded · Design";
    const ask = "Design meeting for the copper fountain and outdoor lobby";
    const see = (text: string) => show([primary, ...peers, { ...candidate, text }], ask);
    expect(see(candidate.text).text).not.toContain(candidate.text);
    expect(
      see("The outdoor platform needs an additional licensed engineer at the atrium.").text,
    ).toContain("outdoor platform");
  });
  it("requires a descriptive passage for a repeated place absent from the question", () => {
    const record = event({ text: "Heritage festival pottery demo at Willow Landing." });
    const policy = dated("Willow Landing is the designated spot with ramp access.", "guide", true);
    const ask = "When is the pottery demo at the heritage festival?";
    const pair = show([policy, record], ask);
    expect(pair.earlier?.[2]).toBe(policy.text);
    expect(pair.proposals.map((r) => r.documentId)).toEqual(["room", "guide"]);
    expect(pair.proposals.at(-1)?.companionId).toBe("room");
    for (const text of [
      "Willow Landing was the original spot with ramp access.",
      "Willow Square is beside the landing.",
      "Willow Landing is changing on Tuesday.",
    ]) {
      expect(show([{ ...policy, text }, record], ask).earlier).toBeUndefined();
    }
    const repeated = dated(policy.text, "another", false, "other");
    expect(show([policy, record, repeated], ask).earlier).toBeUndefined();
  });
  it.each(["finished", "have finished", "have already finished"])(
    "recognizes a completed action before a frequency word (%s)",
    (verb) => {
      const summary = dated(
        `The marine volunteers ${verb} the tiles of every kiln at the amber forge.`,
        "earlier",
        true,
      );
      expect(show([summary, fresh]).earlier).toBeUndefined();
    },
  );
  it.each([
    ["at 10 am", "at 10 pm"],
    ["at 9:45 a.m.", "at 9:45 p.m."],
    ["at 10:15", "at 15:10"],
    ["today only", "today"],
    ["à midi demain", ""],
  ])("refuses an earlier %s against %s", (before, after) => {
    expect(
      show([
        { ...old, text: old.text + " " + before },
        { ...fresh, text: fresh.text + " " + after },
      ]).earlier,
    ).toBeUndefined();
  });
  it("asks for a second record in comparisons and avoids treating a day as a subject", () => {
    const main = dated("The vintage kettle and stove need a wooden stand today.", "letter");
    const peer = dated(
      "The iron stove needs a separate fireproof base.",
      "material",
      false,
      "guide",
    );
    const irrelevant = dated("The uniforms will be washed today.", "uniform", false, "closet");
    const ids = (q: string) =>
      show([main, peer, irrelevant], q)
        .proposals.map((r) => r.documentId)
        .sort();
    expect(ids("Which stand goes with the vintage kettle and stove today?")).toEqual(["letter"]);
    expect(ids("Compare the stand for the vintage kettle and stove today.")).toEqual([
      "letter",
      "material",
    ]);
    expect(ids("When is payment due for the vintage kettle and stove?")).toEqual(["letter"]);
    expect(ids("What happens today?")).toEqual([]);
  });
  it("uses a three-letter word to distinguish records that share a longer label", () => {
    const plan = dated("Both rail tickets have a luggage limit.", "rail");
    const side = dated("The bus tickets have assigned seats.", "bus", false, "seats");
    const ask = (q: string) => show([plan, side], q).proposals.map((r) => r.documentId);
    expect(ask("Bus tickets luggage limit?")).toContain("bus");
    expect(ask("Luggage limit for the tickets?")).not.toContain("bus");
    expect(ask("Bus?")).toEqual([]);
  });
  it("recognizes a short proper name as part of the same two-word name", () => {
    const guide = dated("Ari Nolan inspects the carpet weaving at the loom.", "woven", true);
    const meeting = event({ text: "Loom inspection with Ari Nolan" });
    const ask = "What time is the loom check for the carpet weaving?";
    expect(show([meeting, guide], ask).text).toContain(guide.text);
    for (const [one, two] of [
      ["Ari Nolan", "Tim Nolan"],
      ["Ari Nolan at the studio", "Tim Nolan at the studio"],
      ["Ari Nolan at the studio", "Ari Jensen at the studio"],
      ["The Loomhouse", "The Loomhouse"],
      ["red Nolan", "red Nolan"],
      ["Ari Nolan", "Ari in Nolan"],
    ]) {
      expect(
        show(
          [
            { ...meeting, text: meeting.text.replace("Ari Nolan", one) },
            { ...guide, text: guide.text.replace("Ari Nolan", two) },
          ],
          ask,
        ).text,
      ).not.toContain('"Earlier"');
    }
  });
  it("leaves past arrangements and unrequested numbers out of an automatic link", () => {
    for (const qualifier of [
      "last season",
      "in the spring",
      "on Monday",
      "im Januar",
      "en novembre",
      "in 2020",
      "using PIN 03",
      "at 7:30",
      "previously",
    ]) {
      const datedClaim = { ...old, text: old.text.slice(0, -1) + " " + qualifier + "." };
      expect(show([fresh, datedClaim]).text, qualifier).not.toContain('"Earlier"');
      expect(show([fresh, old, datedClaim]).text, qualifier).toContain(old.text);
    }
    const weekly = { ...old, text: old.text + " On Monday." };
    expect(show([fresh, weekly], query + " on Monday").text).toContain(weekly.text);
  });
  it("links an appointment through two outside terms and a shared cue, keeping names and codes separate", () => {
    const guide = dated("Valen’s parcel stall is managed by the island guild.", "register", true);
    const visit = event({ text: "Parcel pickup at Valen stall" });
    const ask = "Who manages the parcel pickup?";
    const opening = show([guide, visit], ask);
    expect(opening.proposals.map((p) => p.documentId).sort()).toEqual(["register", "room"]);
    expect(opening.text).toContain("Valen’s");
    const rival = {
      ...guide,
      refs: ["wiki:second", "source:rival"],
      text: "Valen keeps another parcel stall for the printing guild.",
    };
    for (const rows of [
      [guide, { ...visit, text: "Parcel pickup at Valen studio" }],
      [guide, { ...visit, text: "Island guild pickup at Valen stall" }],
      [guide, { ...visit, refs: guide.refs }],
      [guide, visit, rival],
      [
        { ...guide, text: guide.text + " AB828" },
        { ...visit, text: visit.text + " AB829" },
      ],
      [
        { ...guide, text: "Valen’s parcel stall 202411." },
        { ...visit, text: "Valen parcel pickup 202411." },
      ],
    ])
      expect(show(rows, ask).text).not.toContain('"Earlier"');
  });
  it("compares the unmatched codes after a common ticket has matched", () => {
    const visit = event({ text: "AB123 Orchard pickup with Delta guild at gate E4" });
    const prior = dated("AB123 Delta guild uses orchard pickup gate E3.", "guide", true);
    const rival = dated(prior.text, "report");
    const ask = "AB123 Orchard pickup gate E4";
    expect(show([visit, prior, rival], ask).proposals.map((p) => p.documentId)).toEqual(["room"]);
    expect(show([visit, prior], "AB123 Orchard pickup gate").text).not.toContain('"Earlier"');
    expect(
      show([visit, rival], "AB123 Orchard pickup gate E3 and E4")
        .proposals.map((p) => p.documentId)
        .sort(),
    ).toEqual(["report", "room"]);
  });
  it("does not attach a different short code to an appointment or candidate original", () => {
    const guide = dated("Delta guild uses orchard pickup gate E3.", "past", true);
    const recent = event({ text: "Orchard pickup with Delta guild at gate E4" });
    const other = dated("Delta guild uses orchard pickup gate E3.", "other");
    const ask = "Orchard pickup gate E4";
    expect(show([guide, recent, other], ask).proposals.map((p) => p.documentId)).toEqual(["room"]);
    expect(show([guide, recent], ask).text).not.toContain('"Earlier"');
    expect(show([guide, recent], "Orchard pickup gate").text).not.toContain('"Earlier"');
    expect(show([{ ...guide, text: guide.text.replace("E3", "E4") }, recent], ask).text).toContain(
      '"Earlier"',
    );
  });
  it.each([
    ["8am", "D4"],
    ["10kg", "B7"],
    ["12km", "P9"],
  ])("does not mistake %s for a conflicting identifier", (unit, gate) => {
    const recent = event({ text: "Orchard pickup gate " + gate });
    expect(
      show([recent], unit + " orchard pickup gate").proposals.map((p) => p.documentId),
    ).toEqual(["room"]);
  });
  it("reserves a third read for a distinct requested subject", () => {
    const events = ["Ceramics class", "Weaving lesson", "Choir"].map((text, i) =>
      event({
        text,
        at: now + i * 3600000,
        until: now + i * 3600000 + 1800000,
        refs: ["source:s" + i],
      }),
    );
    const result = show(events, "Locations for ceramics class, weaving lesson and choir?");
    expect(result.proposals.map((p) => p.documentId).sort()).toEqual(["s0", "s1", "s2"]);
  });
  it("does not spend the last read on an incidental word in another report", () => {
    const events = [
      "Ceramics class",
      "Weaving lesson",
      "The choir installed felt panels to absorb noise outside the equipment shed",
    ].map((text, i) =>
      event({
        text,
        at: now + i * 3600000,
        until: now + i * 3600000 + 1800000,
        refs: ["source:s" + i],
      }),
    );
    const result = show(events, "Ceramics class or weaving lesson near the noise?");
    expect(result.proposals.map((p) => p.documentId).sort()).toEqual(["s0", "s1"]);
  });
  it("never spends a current slot on a stronger but older connection", () => {
    const extra = Array.from({ length: 5 }, (_, i) =>
      dated("Separate weaving session " + i, "s" + i, false, "p" + i),
    );
    for (let i = 2; i < 5; i++) extra[i]!.at -= 2 * 86_400_000;
    const { text, briefs } = show([fresh, ...extra, old]);
    expect(briefs.today).toHaveLength(3);
    expect(briefs.week).toHaveLength(3);
    expect(text).not.toContain(old.text);
  });
  it("leaves an isolated partial match as a lead while retaining tied or competing records", () => {
    const one = dated("Marine volunteers can book both the kiln and the press.", "first");
    const two = dated("The press and kiln are closed to marine volunteers.", "second");
    const other = dated("Press interview with the crew.", "other", false, "publicity");
    const { text, proposals } = show([one, two, other], "Marine volunteers kiln press");
    expect(text).toContain(other.text);
    expect(proposals.map((p) => p.documentId).sort()).toEqual(["first", "second"]);
    const near = event({ text: "Marine volunteers kiln", refs: ["source:near"] });
    const overlap = event({ text: "Kiln reservation", refs: ["source:overlap"] });
    expect(
      show([near, overlap])
        .proposals.map((p) => p.documentId)
        .sort(),
    ).toEqual(["near", "overlap"]);
  });
});

it.each(["update", "earlier", "invitation", "tentative"] as const)(
  "does not open one competing appointment via another row (%s)",
  (kind) => {
    const a = event({ text: "Crystal workshop", status: "scheduled", refs: ["source:alpha"] });
    const b = event({
      ...a,
      refs: ["source:beta"],
      status: kind === "invitation" || kind === "tentative" ? kind : "scheduled",
    });
    const extra =
      kind === "update" || kind === "earlier"
        ? [
            event({
              ...a,
              kind: kind === "update" ? "update" : "fact",
              status: "verified",
              text: "Crystal workshop: fountain gate.",
              refs: ["wiki:book", "source:alpha"],
            }),
            event({
              text: "Dinner",
              at: now + 3500000,
              until: now + 5500000,
              refs: ["source:meal"],
            }),
          ]
        : [];
    const { briefs, proposals, ambiguousBooking } = renderOrientationBriefs([a, b, ...extra], {
      ...view("Which entrance for Crystal workshop?"),
      proposeExcerpts: true,
    });
    expect(ambiguousBooking).toBe(true);
    expect(
      proposals.filter((p) => ["alpha", "beta"].includes(p.documentId) && !p.alternativeId),
    ).toEqual([]);
    if (!extra.length)
      expect(briefs.today.map((e) => e.status).sort()).toEqual([kind, "scheduled"].sort());
  },
);

it("checks ambiguity per occurrence when one source also supplies a later slot", () => {
  const first = event({ text: "Crystal workshop", refs: ["source:alpha"] });
  const other = event({ ...first, refs: ["source:beta"] });
  const repeat = event({ ...first, at: now + 3900000, until: now + 4800000 });
  const result = renderOrientationBriefs([first, other, repeat], {
    ...view("Which entrance for Crystal workshop?"),
    proposeExcerpts: true,
  });
  expect(result.briefs.today.some((row) => row.at === repeat.at)).toBe(true);
  expect(result.proposals.every((row) => row.alternativeId)).toBe(true);
});

it("retains a warning when there is room for the title but no space for the other links", () => {
  const text = "Crystal workshop " + "room ".repeat(24).trim();
  const slots = ["a", "b", "c"].map((t) => event({ text, refs: ["source:" + t.repeat(36)] }));
  const result = renderOrientationBriefs(slots, {
    ...view("Which entrance for Crystal workshop?"),
    proposeExcerpts: true,
  });
  expect(result.text).toContain("check matching records");
  expect(result.text).toContain(text);
  expect(result.proposals).toEqual([]);
  expect(result.briefs.today[0]?.refs).toHaveLength(1);
});

describe("joint update witnesses", () => {
  const joined = (text: string) =>
    event({
      kind: "update",
      status: "recorded",
      text,
      joint: true,
      subject: "ribbon",
      refs: ["wiki:weaving", "source:guide", "source:invite"],
    });
  it.each([
    ["Avec qui dans la cour ?", "Avec le club dans la salle de répétition."],
    ["Is the October meeting confirmed?", "The October meeting moved to the northern studio."],
    ["Where is ribbon class ER88?", "The ribbon class ER89 starts at nine."],
  ])("does not count a date or weak wording as a second identifying clue in %s", (query, text) => {
    const v = renderOrientationBriefs([joined(text)], { ...view(query), proposeExcerpts: true });
    expect(v.briefs.today).toHaveLength(1);
    expect(v.proposals).toHaveLength(0);
  });
  it("keeps the related qualification and drops an unrelated update from the directory's list of visible rows", () => {
    const unrelated = event({
      kind: "update",
      text: "A new grille is available.",
      refs: ["wiki:frames", "source:stock"],
    });
    const qualifier = event({
      kind: "update",
      text: "Only for weekdays.",
      refs: ["wiki:weaving", "source:hours"],
    });
    const v = renderOrientationBriefs(
      [joined("The ribbon class starts at nine."), unrelated, qualifier],
      { ...view("When is the ribbon class?"), proposeExcerpts: true },
    );
    expect(v.proposals.map((p) => p.documentId)).toEqual(["guide", "invite"]);
    expect(v.text).toContain(qualifier.text);
    expect(v.text).not.toContain(unrelated.text);
    expect(v.briefs.today.map((item) => item.text)).toHaveLength(2);
  });
});
