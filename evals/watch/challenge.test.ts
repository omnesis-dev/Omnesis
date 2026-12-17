// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { documentItemsProblem, type DocumentItems } from "@omnesis/types";
import { buildChallenge, challenge, stories } from "./challenge.js";
import { instant, render } from "./render.js";
import { background } from "./background.js";
import { timeline, replay } from "./replay.js";
import { score } from "./score.js";
import { robustness } from "./report.js";
import { parseTurn } from "./codex.js";
import { freezeBindings, restoreBindings } from "./bindings.js";

it("freezes all request families, dates, evidence and shared history", () => {
  const { world, ledger } = challenge(stories);
  expect(world.cases).toHaveLength(45);
  expect(world.cases.filter((c) => c.frontier)).toHaveLength(15);
  expect(ledger.flatMap((s) => s.paths)).toHaveLength(272);
  expect(new Set(world.cases.map((c) => c.id)).size).toBe(45);
  expect(world.cases.every((c) => c.paraphrases?.[0] && c.paraphrases[0] !== c.request)).toBe(true);
  expect(world.cases.filter((c) => c.expected.length).length).toBeGreaterThan(10);
  expect(world.cases.filter((c) => !c.expected.length).length).toBeGreaterThan(10);
  for (const [variant, events] of Object.entries({ base: world.events, ...world.variants })) {
    timeline(world, variant);
    const seen = new Set<string>();
    for (const e of events) {
      if (!("doc" in e)) continue;
      const key = e.at + e.doc.externalId;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      expect(e.doc.sourceUpdatedAt! <= e.at).toBe(true);
      if (e.doc.documentType === "conversation") {
        const { content, items } = e.doc as typeof e.doc & { items: DocumentItems };
        expect(documentItemsProblem(content!, items)).toBeNull();
        expect(items.items.every((m) => m.at <= e.at)).toBe(true);
      }
    }
    for (const c of world.cases) {
      for (const hit of (variant === "base" ? c.expected : c.variants?.[variant]) ?? [])
        for (const id of hit.evidence ?? [])
          expect(events.some((e) => "doc" in e && e.doc.externalId === id && e.at <= hit.at)).toBe(
            true,
          );
    }
  }
});

it("derives the eight refund outcomes from credits and agreements, with normalized cash flow", () => {
  const refund = stories.find((s) => s.id === "clay-refund")!;
  const { ledger, world } = challenge([refund]);
  expect(
    ledger[0].paths
      .filter((p) => p.hits.length)
      .map((p) => p.branch)
      .sort(),
  ).toEqual([0, 2, 4, 6, 7]);
  const amounts = world.events.flatMap((e) => ("row" in e ? [e.row.amount] : []));
  expect(amounts).toEqual(["-240.00", "240.00"]);
  expect(JSON.stringify(world.events)).not.toContain("clay-refund");
  expect(JSON.stringify(world.events)).not.toContain(ledger[0].paths[0].truth);
  expect(refund.future(5).hits).toEqual([]);
  expect(refund.future(6).hits).toEqual([{ time: "07-15 17:00" }]);
});

it("rejects future knowledge and preserves identity through a revision", () => {
  const original = {
    time: "06-10 12:00",
    kind: "file" as const,
    title: "Draft",
    body: "One",
    key: "v1",
  };
  const changed = { ...original, key: "v2", revisionOf: "v1", body: "Two", time: "07-05 11:00" };
  const { documents } = render("revision", [changed, original]);
  expect(documents.get("v1")?.externalId).toBe(documents.get("v2")?.externalId);
  expect(documents.get("v2")?.created).toBe(instant(original.time));
  expect(() => render("invalid", [changed])).toThrow();
  expect(() => render("invalid", [{ ...original, arrives: "05-01 12:00" }])).toThrow();
  expect(() => instant("02-30 09:00")).toThrow();
});

it("holds background constant across groups and paths", () => {
  const { groups, manifest, ambient } = buildChallenge(stories.slice(0, 3), "daily", 2);
  expect(manifest).toEqual([["clay-refund", "loom-renewal"], ["alcove-budget"]]);
  expect(ambient).toEqual(background("daily"));
  expect(ambient[0].at).toBe(instant("01-01 23:55"));
  expect(ambient.at(-1)?.at).toBe(instant("09-30 23:55"));
  for (const group of groups) {
    expect(group.events[0]).toBe(ambient[0]);
    expect(group.variants?.path1[0]).toBe(ambient[0]);
  }
  expect(background("focused")).toEqual([]);
});

it("fails all refused variants even when silence was expected", async () => {
  const { world } = challenge([stories[0]]);
  const start = vi.fn();
  const { rows } = await replay(
    { world, cases: world.cases, sample: 1, url: "", variant: "path2", frozen: {}, save: vi.fn() },
    start,
  );
  expect(start).not.toHaveBeenCalled();
  expect(rows[0]).toMatchObject({
    pass: false,
    compiled: false,
    missed: [],
    faults: ["missing frozen definition"],
  });
});

it("scores complete futures separately from wording consistency", () => {
  const row = {
    ...score([], []),
    id: "question",
    family: "question",
    sample: 1,
    paths: 2,
    tags: [],
    days: 4,
    frontier: false,
    installed: true,
    compiled: true,
    variant: "base",
  };
  expect(robustness([row]).attempts).toBe(0);
  const rows = [row, { ...row, variant: "path1" }];
  expect(
    robustness([
      ...rows,
      ...rows.map((r) => ({ ...r, id: "alternate", pass: r.variant === "base" })),
    ]),
  ).toMatchObject({
    attempts: 2,
    passed: 1,
    paraphraseGroups: 2,
    sameVerdict: 1,
    allPhrasingsCorrect: 1,
  });
  const at = instant("07-01 01:00");
  const expected = [{ at, evidence: ["a"] }];
  const alarm = { observedAt: at, firedAt: at, payload: {}, externalIds: ["b"] };
  expect(score(expected, [alarm])).toMatchObject({ pass: false, wrongEvidence: 1, lateOrEarly: 0 });
  expect(
    score(expected, [{ ...alarm, externalIds: ["a"], observedAt: instant("07-01 01:01") }]),
  ).toMatchObject({ pass: false, wrongEvidence: 0, lateOrEarly: 1 });
});

it("requires one completed Codex reply, valid accounting and no CLI tools", () => {
  const answer =
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", phase: "final_answer", text: "yes" },
    }) + "\n";
  const done = JSON.stringify({
    type: "turn.completed",
    usage: { input_tokens: 50, cached_input_tokens: 32, output_tokens: 1 },
  });
  expect(parseTurn(answer + done)).toEqual({
    text: "yes",
    inputTokens: 18,
    cachedTokens: 32,
    outputTokens: 1,
  });
  for (const data of [
    answer,
    done,
    answer + answer + done,
    answer + done.replace("32", "51"),
    '{"type":"turn.failed"}\n' + answer + done,
    '{"type":"item.started","item":{"type":"command_execution"}}\n' + answer + done,
  ])
    expect(() => parseTurn(data)).toThrow();
});

it("keeps a person-bound watch on the same identity across gateway databases", async () => {
  const old = "00000000-0000-4000-8000-000000000001",
    next = "00000000-0000-4000-8000-000000000002",
    other = "00000000-0000-4000-8000-000000000003";
  const dsl = { watch: { filter: { actors: [old] }, comment: "Keep the rule" } };
  const read = (path: string) =>
    Promise.resolve(
      Response.json(
        path.includes("search")
          ? { items: [{ id: other }, { id: next }] }
          : {
              aliases: [
                {
                  aliasType: "email",
                  alias: path.includes(other) ? "other@example.org" : "actor@example.org",
                },
              ],
            },
      ),
    );
  const frozen = await freezeBindings(dsl, read);
  expect(await restoreBindings(frozen, read)).toEqual({
    watch: { filter: { actors: [next] }, comment: "Keep the rule" },
  });
  expect(dsl.watch.filter.actors).toEqual([old]);
  await expect(
    restoreBindings(frozen, () => Promise.resolve(Response.json({ items: [] }))),
  ).rejects.toThrow("Missing or ambiguous");
});

it("restores document filters and investigation references from the installed history", async () => {
  const old = "00000000-0000-4000-8000-000000000041",
    current = "00000000-0000-4000-8000-000000000042";
  const rule = (id: string) => ({
    watch: { filter: { docId: id }, proposition: "Check " + id + " for the agreed terms." },
  });
  const read = async (): Promise<Response> => {
    throw new Error("Document is not a person");
  };
  const frozen = await freezeBindings(
    rule(old),
    read,
    new Map([
      ["terms", old],
      ["irrelevant", current],
    ]),
  );
  expect(await restoreBindings(frozen, read, new Map([["terms", current]]))).toEqual(rule(current));
  await expect(restoreBindings(frozen, read, new Map([["other", current]]))).rejects.toThrow(
    "Missing or ambiguous frozen document",
  );
});
