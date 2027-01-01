// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CitationReads } from "@omnesis/agent";
import { expect, it, vi } from "vitest";
import { coldGradeInputs, coldScore, orderByRecord } from "../../../brain-life/cold-score.mts";
import {
  counts,
  retrieve,
  surveyRoster,
  pickSurvey,
  followKey,
} from "../../../brain-life/recall.mts";
import { database, populate } from "../../../brain-life/replay.mts";

const at = "2026-01-21T15:40:00.000Z";
const snippet = "The puppet show moved to the west courtyard.";
const longBody =
  "Previous programmes.\n".repeat(160) + snippet + "\nUpcoming performances.".repeat(160);
const probe = {
  id: "venue",
  kind: "paraphrase",
  question: "Where is the puppet show?",
  answer: "Do not include this answer key in the reader request.",
  evidence: [{ key: "programme", part: "native", anchor: "west courtyard" }],
};

// Substitute search candidates only. Both arms still use the agent's real
// batch reader, excerpt selection and per-message citation receipts.
async function readProgramme(strategy, survey, text = longBody) {
  const db = database();
  try {
    const replay = populate(db, [], false);
    db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)").run(
      "programme",
      "events",
      "first",
      text,
      "Theatre",
      at,
      at,
    );
    const port = {
      async search({ query }) {
        return {
          query,
          durationMs: 0,
          results: [
            {
              documentId: "programme",
              title: "Theatre",
              sourceType: "synthetic",
              sourceId: "synthetic",
              snippet,
            },
          ],
        };
      },
    };
    const [result] = await retrieve(
      db,
      replay,
      [probe],
      strategy,
      {},
      1,
      port,
      {},
      undefined,
      survey,
    );
    return result;
  } finally {
    db.close();
  }
}

it("distinguishes a search hit from a receipted span containing the evidence", async () => {
  const direct = await readProgramme("direct");
  const recall = await readProgramme("recall");
  const { id, question } = probe;
  for (const p of [direct, recall]) {
    const body = p.input.packet[0][3];
    expect(p.input).toEqual({ id, question, packet: [["A", at, "Theatre", body]] });
    expect(longBody).toContain(body);
    expect(body.length).toBeLessThanOrEqual(2048);
    expect(JSON.stringify(p.input)).not.toContain(probe.answer);
  }
  expect(direct.ranks).toEqual([0]);
  expect(recall.ranks).toEqual([1]);
  expect(counts([direct, recall])).toMatchObject({
    questions: 2,
    required: 2,
    found: 1,
    complete: 1,
    candidateRecall: 2,
    allCandidates: 2,
    reads: 2,
    extraReads: 0,
  });
});

it.each(["missing", "changed version", "wrong offset", "wrong length", "false full read"])(
  "rejects evidence when the receipt is invalid (%s)",
  async (defect) => {
    const snapshot = CitationReads.prototype.snapshot;
    const wrapper = vi
      .spyOn(CitationReads.prototype, "snapshot")
      .mockImplementation(function (ctx) {
        const rows = snapshot.call(this, ctx);
        const [r] = rows;
        if (defect === "missing") return [];
        if (defect === "changed version") r.version = "revised";
        if (defect === "wrong offset") r.spans[0].offset++;
        if (defect === "wrong length") r.spans[0].length--;
        if (defect === "false full read") r.full = true;
        return rows;
      });
    try {
      await expect(readProgramme("recall")).rejects.toThrow(/Unreceipted evidence/);
    } finally {
      wrapper.mockRestore();
    }
  },
);

it("limits follow-ups to three fresh reads and never exceeds eight per question", async () => {
  const db = database();
  try {
    const replay = populate(db, [], false);
    const insert = db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)");
    const refs = Array.from({ length: 12 }, (_, i) => {
      const documentId = "poster-" + i;
      const title = "Schedule " + i;
      insert.run(documentId, "posters", "v1", "Programme in hall " + i, title, at, at);
      return { documentId, title, sourceId: "synthetic", sourceType: "synthetic" };
    });
    const port = {
      async search({ query, limit }) {
        return { query, results: refs.slice(0, limit), durationMs: 0 };
      },
    };
    const follow = { venue: ["later programme", "revised performance"] };
    const selection = async (choices, stage, question = probe) =>
      retrieve(db, replay, [question], "recall", {}, 6, port, stage, undefined, choices);
    const [list] = await selection({}, {});
    const choices = { venue: [surveyRoster(list.previews).key, "D", "A"] };
    const [picked] = await selection(choices, {});
    const bound = { venue: [followKey(picked.input), ...follow.venue] };
    const refine = async (answers, follow = bound) =>
      retrieve(db, replay, [probe], "recall", {}, 6, port, follow, undefined, choices, answers);
    const [menu] = await refine({});
    expect(menu.ids).toEqual(picked.ids);
    const { hits, scope, limit } = menu.refinement;
    expect(hits.map((r) => r.documentId)).not.toContain(picked.ids[0]);
    expect(hits.map((r) => r.documentId)).not.toContain(picked.ids[1]);
    expect(limit).toBe(3);
    const key = surveyRoster(hits, scope).key;
    const response = { venue: [key, "C", "B"] };
    const [narrow] = await refine(response);
    expect(narrow.ids).toEqual([...picked.ids, hits[2].documentId, hits[1].documentId]);
    expect(counts([narrow])).toMatchObject({
      extraReads: 2,
      refinementCases: 1,
      refinementHits: hits.length,
    });
    const [none] = await refine({ venue: [key] });
    expect(none.ids).toEqual(picked.ids);
    await expect(refine({ venue: [key, "A", "B", "C", "D"] })).rejects.toThrow(/survey/);
    await expect(refine({ venue: [surveyRoster(hits).key, "B"] })).rejects.toThrow(/survey/);
    await expect(refine({ elsewhere: [key] })).rejects.toThrow(/refinement/);
    await expect(refine(response, { venue: [bound.venue[0], "revised venue"] })).rejects.toThrow(
      /survey/,
    );
    const [complete] = await refine({}, { venue: [bound.venue[0]] });
    expect(complete.refinement).toBeUndefined();
    expect(complete.lookups).toEqual(picked.lookups);
    expect(complete.ids).toEqual(picked.ids);
    await expect(refine(response, { venue: [bound.venue[0]] })).rejects.toThrow(/refinement/);
    const [more] = await selection(choices, bound);
    expect(more.initialReads).toBe(2);
    expect(more.ids).toHaveLength(5);
    expect(new Set(more.ids)).toHaveLength(5);
    await expect(
      selection(choices, bound, { ...probe, asOf: "2027-02-02T00:00:00Z" }),
    ).rejects.toThrow(/Changed follow-up evidence/);
    await expect(selection({ venue: [choices.venue[0], "D", "B"] }, bound)).rejects.toThrow(
      /Changed follow-up evidence/,
    );
    const dated = (limit, follow = {}, asOf = at) =>
      retrieve(db, replay, [{ ...probe, asOf }], "recall", {}, limit, port, follow);
    const [initial] = await dated(3);
    const datedFollow = { venue: [followKey(initial.input), ...follow.venue] };
    expect((await dated(3, datedFollow))[0].ids.length).toBe(6);
    await expect(dated(3, follow)).rejects.toThrow(/Changed follow-up/);
    await expect(dated(8, datedFollow)).rejects.toThrow(/Changed follow-up/);
    await expect(dated(3, datedFollow, "2027-02-02T00:00:00Z")).rejects.toThrow(
      /Changed follow-up/,
    );
    await expect(dated(3, { venue: [datedFollow.venue[0], null] })).rejects.toThrow(
      /Changed follow-up/,
    );
    for (const [strategy, limit, extra] of [
      ["direct", 4, 0],
      ["recall", 1, 3],
      ["recall", 6, 2],
      ["recall", 8, 0],
    ]) {
      const [p] = await retrieve(db, replay, [probe], strategy, {}, limit, port, follow);
      expect(p.initialReads).toBe(limit);
      expect(p.ids.length).toBe(limit + extra);
      expect(new Set(p.ids).size).toBe(p.ids.length);
      expect(p.lookups).toEqual([probe.question, ...(extra ? follow.venue : [])]);
      expect(p.reachable).toEqual([false]);
      expect(counts([p])).toMatchObject({
        extraReads: extra,
        reads: limit + extra,
        found: 0,
        allCandidates: 0,
      });
    }
  } finally {
    db.close();
  }
});

function scoreCase(id, kind = "joint") {
  const absent = kind === "absent";
  const packet = {
    probe: { id, kind },
    ids: ["first", "second"],
    lookups: ["where"],
    gold: absent
      ? []
      : [
          { id: "first", anchor: "north gate" },
          { id: "second", anchor: "step-free ramp" },
        ],
    ranks: absent ? [] : [1, 2],
    input: {
      packet: [
        ["A", at, "Route", "Enter at the north gate."],
        ["B", at, "Map", "Use the step-free ramp."],
      ],
    },
  };
  const reading = {
    id,
    answer: absent ? "The price is unknown." : "The north gate and step-free ramp.",
    decision: absent ? "insufficient" : kind === "ambiguous" ? "clarify" : "answer",
    quotes: absent ? [] : ["A:enter at the NORTH   GATE", "B:Use the step-free ramp."],
  };
  return { packet, reading, grade: { id, verdict: "correct", reason: "Scripted verdict." } };
}

it("matches grades and answers by id, separates ambiguity from missing evidence and counts abstentions", () => {
  const rows = [scoreCase("route"), scoreCase("which", "ambiguous"), scoreCase("cost", "absent")];
  const packets = rows.map((r) => r.packet);
  const readings = rows.map((r) => r.reading).reverse();
  const grades = rows.map((r) => r.grade);
  expect(coldScore(packets, readings, grades).summary).toMatchObject({
    questions: 3,
    responses: 3,
    strict: 3,
    fullProof: 3,
    acceptedProof: 1,
    citedPartial: 0,
    complete: 2,
    allSources: 2,
    anchored: 4,
    clarify: 1,
    abstain: 1,
  });
  const wrong = readings.map((r) => ({
    ...r,
    decision: r.decision === "answer" ? "insufficient" : "answer",
  }));
  expect(coldScore(packets, wrong, grades).summary).toMatchObject({
    strict: 0,
    clarify: 0,
    abstain: 0,
  });
});

it("uses the production receipt check for structured quotations even if the judge approved them", () => {
  const { packet, reading, grade } = scoreCase("case");
  const aligned = (text) =>
    coldScore(
      [packet],
      [
        {
          ...reading,
          quotes: [
            { label: "A", quote: text },
            { label: "B", quote: "Use the step-free ramp." },
          ],
        },
      ],
      [grade],
    ).summary;
  expect(aligned("Enter at the north    gate.")).toMatchObject({ strict: 1, acceptedProof: 1 });
  expect(aligned("Enter at the North gate.")).toMatchObject({ strict: 1, acceptedProof: 0 });
  expect(aligned("Enter")).toMatchObject({ strict: 1, acceptedProof: 0, citedPartial: 1 });
  expect(aligned("A:Enter at the north gate.")).toMatchObject({ strict: 0, acceptedProof: 0 });
});

it("gives the judge only verified quotes with the title and time the reader actually saw", () => {
  const { packet, reading } = scoreCase("shift");
  packet.probe = {
    ...packet.probe,
    asOf: "2026-01-24T10:00:00.000Z",
    question: "Who has the first shift?",
    answer: "The first shift is covered by Miro.",
    evidence: [{ key: "private-id", anchor: "unquoted reference words" }],
  };
  packet.input.packet = [
    ["A", at, "Miro", "I'll take the first shift. Leave the ladders in storage."],
    ["B", "2026-01-23T14:30:00.000Z", "Later reminder", "Bring a key."],
  ];
  const submission = {
    ...reading,
    answer: "Miro.",
    quotes: [
      { label: "A", quote: "I'll take the first shift.", title: "Forged", sourceAt: "tomorrow" },
      { label: "B", quote: "bring a key." },
      "B:I'll take the first shift.",
      "C:Something else.",
    ],
  };
  expect(coldGradeInputs([packet], [submission])).toEqual([
    {
      id: "shift",
      question: packet.probe.question,
      asOf: packet.probe.asOf,
      reference: packet.probe.answer,
      submission: {
        decision: "answer",
        answer: "Miro.",
        quotes: [{ label: "A", sourceAt: at, title: "Miro", quote: "I'll take the first shift." }],
        rejectedQuotes: 3,
      },
    },
  ]);
});

it("isolates repeated labels across questions and omits duplicate or missing submissions", () => {
  const first = scoreCase("route");
  const later = scoreCase("later");
  const missing = scoreCase("missing");
  const duplicate = scoreCase("duplicate");
  later.packet.input.packet[0][2] = "New map";
  const inputs = coldGradeInputs(
    [first.packet, later.packet, missing.packet, duplicate.packet],
    [
      { ...later.reading, quotes: ["A:Enter at the north   gate."] },
      duplicate.reading,
      duplicate.reading,
      { ...first.reading, quotes: ["A:Enter at the north gate."] },
    ],
  );
  expect(inputs.map((item) => [item.id, item.submission.quotes[0].title])).toEqual([
    ["route", "Route"],
    ["later", "New map"],
  ]);
  expect(inputs[0]).not.toHaveProperty("asOf");
  first.packet.input.packet[0][0] = "B";
  expect(
    coldGradeInputs([first.packet], [{ ...first.reading, quotes: ["A:Enter"] }])[0].submission,
  ).toMatchObject({ quotes: [], rejectedQuotes: 1 });
});

it("never chooses among duplicates or fills in a missing answer or grade", () => {
  const { packet, reading, grade } = scoreCase("ask");
  for (const answers of [
    [],
    [reading, reading],
    [{ ...reading, id: "other" }],
    [{ ...reading, answer: "   " }],
  ]) {
    expect(coldScore([packet], answers, [grade]).summary).toMatchObject({
      responses: 0,
      strict: 0,
      correct: 0,
    });
  }
  for (const grades of [[], [grade, grade], [{ ...grade, id: "other" }]]) {
    expect(coldScore([packet], [reading], grades).summary).toMatchObject({
      ungraded: 1,
      strict: 0,
      correct: 0,
    });
  }
  for (const verdict of ["unsupported", "partial", "contradicted", "unnecessary_abstention"]) {
    expect(coldScore([packet], [reading], [{ ...grade, verdict }]).summary.strict).toBe(0);
  }
});

it("does not let a correct verdict excuse a forged or mislabelled quote, missing source or incomplete packet", () => {
  const { packet, reading, grade } = scoreCase("ask");
  const score = (quotes) => coldScore([packet], [{ ...reading, quotes }], [grade]).rows[0];
  for (const bad of ["A:South instead", "B:north gate", "Z:step-free ramp", "no label", "A:   "]) {
    expect(score([...reading.quotes, bad])).toMatchObject({ ungrounded: 1, strict: false });
  }
  expect(score([reading.quotes[0], reading.quotes[0]])).toMatchObject({
    sources: false,
    anchored: 1,
    strict: false,
  });
  // Source coverage and coverage of the authored clauses are distinct.
  expect(score(["A:Enter", "B:Use"])).toMatchObject({
    sources: true,
    anchored: 0,
    ungrounded: 0,
    strict: true,
    fullProof: false,
  });
  packet.ranks[1] = 0;
  expect(score(reading.quotes)).toMatchObject({ complete: false, strict: false });
});

it("binds every selection to the exact search hits offered and never invents missing reads", () => {
  const a = { documentId: "n", title: "Deck", snippet: "Work starts next month." };
  const b = { documentId: "d", title: "Weekends", snippet: "Access suspended." };
  const { key, rows } = surveyRoster([a, b]);
  expect(rows[1]).toEqual(["B", null, b.title, b.snippet]);
  expect(pickSurvey([a, b], 2, [key, "B"])).toEqual([b]);
  expect(pickSurvey([a, b], 2, [key])).toEqual([]);
  for (const invalid of [
    [key, "A", "B"],
    [key, "B", "B"],
    [key, "C"],
    [key, "a"],
    ["other", "B"],
  ])
    expect(() => pickSurvey([a, b], 1, invalid)).toThrow();
  for (const changed of [
    [b, a],
    [a, { ...b, documentId: "other" }],
    [a, { ...b, snippet: "Changed" }],
  ])
    expect(() => pickSurvey(changed, 2, [key, "B"])).toThrow();
});

it("rebuilds each survey from the visible original and withholds stale or oversized excerpts", async () => {
  const [short, stale, large] = await Promise.all([
    readProgramme("recall", {}),
    readProgramme("recall", {}, "Courtyard closed."),
    readProgramme("recall", {}, "🕯".repeat(5_000) + snippet),
  ]);
  expect(short.previews[0]).toMatchObject({
    title: "Theatre",
    ts: Date.parse(at),
    sourceId: "events",
    snippet: expect.stringContaining(snippet),
  });
  expect(stale.previews[0].snippet).toBe("Courtyard closed.");
  expect(large.previews[0].snippet).toBeUndefined();
});

it("distinguishes a visible title from its literal anchor on first and later surveys", async () => {
  const p = await readProgramme("recall");
  p.previews = [
    {
      documentId: "programme",
      sourceId: "events",
      sourceType: "events",
      title: "Theatre",
      snippet: "Previous programmes.",
    },
  ];
  expect(counts([p])).toMatchObject({ offered: 1, previewAnchors: 0, allPreviewAnchors: 0 });
  p.refinement = {
    hits: [{ ...p.previews[0], documentId: "wrong", snippet }],
    scope: "trial",
    requests: [],
    limit: 1,
  };
  expect(counts([p])).toMatchObject({ offered: 1, previewAnchors: 0, allPreviewAnchors: 0 });
  p.refinement.hits[0].documentId = "programme";
  expect(counts([p])).toMatchObject({ offered: 1, previewAnchors: 1, allPreviewAnchors: 1 });
});

it("orders the same originals by source instant with stable labels and preserves a mixed-date batch", () => {
  const a = ["A", "2026-01-05T15:00:00Z", "Late account", "Yesterday I saw a kite."];
  const b = ["B", "2026-01-06T00:30:00+10:00", "Early", "New kite."];
  const c = ["C", "2026-01-05T14:30:00Z", "Same instant", "Green."];
  const input = { id: "kite", question: "Which kite?", asOf: at, packet: [a, b, c] };
  expect(orderByRecord(input)).toEqual({ ...input, packet: [b, c, a] });
  expect(input.packet).toEqual([a, b, c]);
  const unknown = { ...input, packet: [a, b, ["C", "", "Unknown", "Green."]] };
  expect(orderByRecord(unknown)).toEqual(unknown);
});
