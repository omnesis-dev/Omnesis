// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  anchored,
  expandPage,
  expandQuote,
  independentStories,
  resolvePage,
  versions,
} from "../../../brain-life/stages/anchors.mts";
import { expect, it } from "vitest";
import { bank, stories, worlds } from "../../../brain-life/stages/cases.mts";
import { checkPage, scenes, schedule } from "../../../brain-life/stages/run.mts";

it("changes just the last record of a three-record history and keeps one question", () => {
  const data = bank();
  expect(data).toHaveLength(36);
  expect(new Set(data.map((s) => s.language)).size).toBe(8);
  const rows = worlds(data);
  expect(rows).toHaveLength(72);
  expect(() => stories([...data, data[0]])).toThrow("repeated");
  expect(() => stories([{ ...data[0], statusA: data[0].statusB }])).toThrow("contrast");
  for (const story of data) {
    const [a, b] = rows.filter((r) => r.story === story);
    expect(a.view.records.slice(0, 2)).toEqual(b.view.records.slice(0, 2));
    expect(a.view.records[2]).not.toEqual(b.view.records[2]);
    expect(a.choice).not.toBe(b.choice);
  }
});
it.each([
  ["changes", 72],
  ["subjects", 60],
])("balances the order without revealing questions or keys to the writers in %s", (name, n) => {
  const rows = scenes(name);
  expect(rows).toHaveLength(n);
  const plan = schedule(rows);
  expect(plan).toHaveLength(3 * n);
  const counts = new Map();
  for (let i = 0; i < n; i++) {
    const group = plan.slice(3 * i, 3 * i + 3);
    const order = group.map((p) => p.arm).join(",");
    counts.set(order, (counts.get(order) ?? 0) + 1);
    expect(group.map((p) => p.arm).sort()).toEqual(["contrast", "ordinary", "register"]);
    for (const packet of group) {
      const visible = JSON.parse(packet.unit.input.split("\n").at(-1));
      expect(visible).toEqual(rows[i].view);
      expect(Object.keys(visible)).toEqual(["title", "records"]);
      for (const [j, r] of visible.records.entries()) {
        expect(Object.keys(r)).toEqual(["source", "body"]);
        expect(r.source).toBe(String(j + 1));
      }
    }
  }
  expect(counts.size).toBe(6);
  expect([...counts.values()]).toEqual(Array(6).fill(n / 6));
});
it("checks each literal against its own record, counts the budget separately and discards the register", () => {
  const view = scenes("changes")[0].view;
  const one = { source: "1", quote: view.records[0].body };
  const claim = {
    modality: "reported",
    attribution: "Writer",
    text: "A possibility.",
    support: [one],
  };
  const events = [
    {
      action: "make",
      subject: "a prop",
      result: "conditional",
      basis: one.quote,
      source: one.source,
    },
  ];
  const wrong = { ...claim, support: [{ ...one, source: "2" }] };
  const page = checkPage("register", view, { events, statements: [claim, wrong] });
  expect(page).toMatchObject({ offered: 2, kept: [claim], validRegister: true, fits: true });
  expect(page).not.toHaveProperty("events");
  expect(
    checkPage("ordinary", view, { statements: [{ ...claim, text: "x".repeat(151) }] }).fits,
  ).toBe(false);
  expect(checkPage("register", view, { statements: [claim] }).kept).toEqual([]);
  expect(checkPage("ordinary", view, { statements: [{ ...claim, support: [] }] }).kept).toEqual([]);
});

it("requires every coordinate to name an actual sentence in its own original", () => {
  const text = "The sails are ready to paint.";
  const view = {
    title: "The stage boats",
    records: [
      { source: "1", body: "The sails are ready to paint. Keep the brass buckle." },
      { source: "2", body: "The sails are ready to paint. The paint will arrive soon." },
    ],
  };
  const refs = [
    { source: "1", sentence: 1 },
    { source: "1", sentence: 1 },
  ];
  function inspect(evidence) {
    return resolvePage(view, {
      statements: [{ text, evidence, modality: "observation", attribution: "" }],
    });
  }
  expect(inspect(refs).kept[0].support).toEqual([{ source: "1", quote: text }]);
  for (const bad of [
    { source: "1", sentence: 3 },
    { source: "8", sentence: 1 },
    { source: "2", sentence: 0 },
  ]) {
    expect(inspect([...refs, bad]).kept).toHaveLength(0);
  }
  expect(inspect([]).kept).toHaveLength(0);
  expect(inspect([{ source: "2", sentence: 2 }]).kept[0].support).toEqual([
    { source: "2", quote: "The paint will arrive soon." },
  ]);
  // Resolving an identifier is weaker than establishing a statement.
});
it("expands only an unambiguous quote in place and preserves it across sentence boundaries", () => {
  const passage =
    "Frames were delivered. The slots are open. The slots are open. No one has signed yet.";
  expect(expandQuote(passage, "were delivered")).toBe("Frames were delivered. ");
  expect(expandQuote(passage, "The slots are open")).toBe("The slots are open");
  expect(expandQuote(passage, "open. No one")).toBe("The slots are open. No one has signed yet.");
  expect(expandQuote(passage, "other phrase")).toBe("other phrase");
});
it("keeps outcomes and future needs out of sentence selection", () => {
  const s = scenes("changes")[0];
  const packet = anchored(s);
  const decoded = JSON.parse(packet.split("\n").at(-1));
  expect(Object.keys(decoded).sort()).toEqual(["records", "title"]);
  expect(decoded.records.map((d) => d.sentences.map((z) => z.text).join(" "))).toEqual(
    s.view.records.map((r) => r.body),
  );
  const page = resolvePage(s.view, {
    statements: [
      {
        text: "A recorded detail.",
        modality: "observation",
        attribution: "",
        evidence: [{ source: "1", sentence: 1 }],
      },
    ],
  });
  const expanded = expandPage(s.view, page);
  expect(expanded.kept[0].text).toBe(page.kept[0].text);
  expect(expanded.kept[0].support[0].quote).toContain(page.kept[0].support[0].quote);
  expect(versions("changes")).toHaveLength(72);
  expect(versions("subjects")).toHaveLength(60);
});

it("alternates independent drafts on the two endings of 30 new stories", () => {
  const pool = independentStories();
  expect(stories([...bank(), ...pool])).toHaveLength(66);
  const plan = versions("fresh");
  expect(plan).toHaveLength(120);
  for (const [i, row] of plan.entries()) {
    const other = plan[i ^ 1];
    expect(row.unit.scene).toBe(other.unit.scene);
    expect(row.arm).toBe(i % 4 === 0 || i % 4 === 3 ? "ordinary" : "bound");
    for (const story of pool) {
      expect(row.unit.input).not.toContain(story.ask);
    }
  }
  const key = pool[0];
  key.ask = "A replacement question outside the writing task";
  const alternate = worlds(pool).find((w) => w.story === key);
  expect(anchored({ id: "different", order: "time", view: alternate.view })).toBe(
    plan.find((p) => p.arm === "bound" && p.unit.scene.id === key.id + alternate.choice).unit.input,
  );
});
