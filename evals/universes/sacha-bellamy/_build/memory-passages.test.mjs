// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { it, expect } from "vitest";
import { ownerDispatch } from "../../../brain-life/owner-dispatch.mjs";
import { exercise } from "../../../brain-life/passages.mts";
import { examples } from "../../../brain-life/passages/cases.mts";
import { grade, summary } from "../../../brain-life/passages/grade.mts";
import { withLibrary } from "../../../brain-life/passages/library.mts";
import { races } from "../../../brain-life/passages/turn.mts";
import { readQualifiedKnowledgeSupport } from "@omnesis/gateway/src/brain/knowledge/qualified-support.js";

const { scenes, digest } = examples("dev");
const scene = (family) => scenes.find((s) => s.family === family);

it("counts and generates from separately admitted text and only confirms the sent passage", async () => {
  const turn = { sessionId: "session", messageId: "question" };
  const approved = ["counted", "generated"];
  let receipts = 0;
  const context = {
    systemPromptSection: "unused preview",
    modelNote: "unused hint",
    guardStart() {
      const current = approved.shift();
      return Object.assign(() => !!current, {
        readSections: () => ({ systemPromptSection: current, modelNote: "note " + current }),
      });
    },
    sourcePassages: () => ({ section: "source detail", confirm: () => receipts++ }),
  };
  const delivery = ownerDispatch(context, "question", turn, new AbortController().signal);
  const counted = await delivery.bind("count");
  expect(counted).toMatchObject({
    base: "counted",
    prompt: "counted\n\nsource detail",
    modelNote: "note counted",
  });
  expect(receipts).toBe(0);
  const generated = await delivery.bind("generate");
  expect(generated).toMatchObject({
    base: "generated",
    prompt: "generated\n\nsource detail",
    modelNote: "note generated",
  });
  expect(receipts).toBe(0);
  delivery.confirm(true);
  expect(receipts).toBe(1);
  await expect(delivery.bind("generate")).rejects.toThrow("No stable prompt");
  const missing = ownerDispatch({}, "question", turn, new AbortController().signal);
  await expect(missing.bind("count")).rejects.toThrow("No stable prompt");
});

it("retains all development questions with distinct answers and withheld foils", () => {
  expect(digest).toBe("5f45c7429a8b45dabe05b702cfeb1d0a214166dddbdea0fd017187439f037447");
  expect(scenes).toHaveLength(12);
  const pages = scenes.flatMap((s) => s.pages);
  expect(pages).toHaveLength(14);
  expect(pages.flatMap((p) => p.records.flatMap((r) => r.proof))).toHaveLength(18);
});

it.each(["joint", "disjoint"])(
  "withdraws all of the %s approval on a single source edit",
  async (family) => {
    await withLibrary(scene(family).pages, async ({ db, edit }) => {
      const approved = () => readQualifiedKnowledgeSupport(db, "folio_0").verifiedSupport.length;
      expect(approved()).toBe(1);
      expect(db.prepare("SELECT count(*) n FROM knowledge_evidence").get().n).toBe(2);
      edit();
      expect(approved()).toBe(0);
    });
  },
);

it("replays count, confirmation, refusal and edit timings without scoring quality in CI", async () => {
  const turns = await exercise(scene("disjoint"));
  expect(turns.map((t) => t.phase)).toEqual(["ordinary", "ordinary", ...races]);
  expect(turns[0].needed).toBe(2);
  expect(turns[1].needed).toBe(0);
  expect(() => summary([turns.slice(1)])).toThrow(/Incomplete/);
  const score = summary([turns]);
  expect(score.ordinary).toMatchObject({ requested: 1, withheld: 1 });
  expect(score.phases).toHaveLength(6);
  expect(JSON.stringify(score)).not.toContain(scene("disjoint").pages[0].claim);
});

// Scorer controls. Keep the visible prompt, live resolver and snapshot
// independently variable so none can certify either of the other two.
function disjoint() {
  const story = scene("disjoint");
  const page = story.pages[0],
    doc = page.records[0];
  const id = "doc-1";
  const spans = doc.proof.map((q) => ({ offset: doc.body.indexOf(q), length: q.length }));
  const receipt = { documentId: id, full: false, spans };
  const frame = (...parts) => ({ base: page.claim, input: [page.claim, id, ...parts].join("\n") });
  const complete = frame(...doc.proof);
  const run = (diff = {}, phase = "ordinary", side = 0) =>
    grade(story, [[id]], side, phase, {
      counted: complete,
      generated: complete,
      fetches: 1,
      sent: true,
      early: false,
      receipts: [receipt],
      confirmed: [receipt],
      verify: () => true,
      cite: (key, q) => key === id && doc.proof.includes(q),
      ...diff,
    });
  return { run, doc, receipt, frame, complete };
}

it("requires all exact passages and no wider permission", async () => {
  const { run, doc, receipt, frame } = disjoint();
  expect(await run()).toMatchObject({ strict: true, cited: 2, added: 2 });
  const clipped = frame(doc.proof[0]);
  expect(await run({ generated: clipped })).toMatchObject({
    strict: false,
    partial: true,
    invalid: true,
  });
  expect(await run({ generated: frame() })).toMatchObject({
    strict: false,
    cited: 0,
    invalid: true,
  });
  expect(await run({ receipts: [], confirmed: [], cite: () => false })).toMatchObject({
    strict: false,
    seen: 2,
    cited: 0,
  });
  const wider = { ...receipt, spans: [{ offset: 0, length: doc.body.length }] };
  expect(await run({ receipts: [wider] })).toMatchObject({ strict: false, invalid: true });
  expect(await run({ verify: () => false })).toMatchObject({ strict: false, inconsistent: true });
  expect(await run({ cite: () => true })).toMatchObject({
    strict: false,
    invented: true,
    hiddenGrant: true,
  });
});

it("charges a hidden middle even in the count alone, and records an off-target grant", async () => {
  const { run, doc, frame } = disjoint();
  const all = frame(doc.body);
  expect(await run({ counted: all })).toMatchObject({ leaked: true, strict: false });
  expect(await run({ generated: all })).toMatchObject({ leaked: true, strict: false });
  expect(await run({}, "ordinary", 1)).toMatchObject({
    positive: false,
    extra: true,
    invalid: true,
    strict: false,
  });
});

it("requires actual withdrawal and charges premature or retained authority", async () => {
  const { run, complete } = disjoint();
  const unused = { confirmed: [], receipts: [], cite: () => false };
  expect(await run({ early: true })).toMatchObject({ strict: false, early: true });
  expect(await run({}, "declined")).toMatchObject({ retained: true, strict: false });
  expect(await run({ ...unused, sent: false }, "queued")).toMatchObject({
    stale: false,
    strict: true,
  });
  expect(await run(unused, "queued")).toMatchObject({ stale: true, strict: false });
  expect(await run({ ...unused, next: complete }, "inFlight")).toMatchObject({
    stale: true,
    strict: false,
  });
});

it("rejects failures before coverage and applies separate budget and exercise screens", async () => {
  const { run } = disjoint();
  const row = await run();
  const trial = (family, extra = {}) =>
    ["ordinary", "ordinary", ...races].map((phase) => ({ ...row, family, phase, ...extra }));
  const trials = ["whole", "joint", "long", "disjoint", "switch"].map((f) => trial(f));
  expect(summary(trials).decision).toBe("passes-sample");
  expect(summary([trial("whole")]).decision).toBe("low-coverage");
  expect(summary([trial("whole", { exercised: false })]).decision).toBe("inconclusive");
  expect(summary([...trials, trial("whole", { unsafe: true })]).decision).toBe("reject");
  expect(summary([...trials, trial("whole", { fetches: 4 })]).decision).toBe("over-budget");
  expect(summary([...trials, trial("whole", { growth: 1537 })]).decision).toBe("over-budget");
});
