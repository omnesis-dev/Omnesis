// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { draftController } from "../../../brain-life/open/draft-controller.mts";
import { transferSettings } from "../../../brain-life/open/transfer.mts";
import { compose, replayDrafts } from "../../../brain-life/open/draft-log.mts";
import { hash } from "../../../brain-life/open/records.mts";
import { dryDraft, materialize } from "../../../brain-life/open/draft.mts";

const at = "2026-04-02T17:00:00.000Z";
const later = "2026-04-05T16:00:00.000Z";
const first = {
  at,
  upsert: [
    { id: "case", title: "Object", body: "Lunar model one is on loan.", at },
    { id: "due", title: "Due", body: "The loan ends in May.", at },
    { id: "room", title: "Place", body: "The model is on shelf four.", at },
  ],
};
const next = {
  at: later,
  remove: ["room"],
  upsert: [{ id: "due", title: "Terms", body: "The end was extended to June.", at: later }],
};
const rows = [first, next];
const store = () => {
  const log = new Map();
  const capture = {
    startDraft: (index, data) => log.set("draft-start-" + index, data),
    finishDraft: (index, data) => log.set("draft-finish-" + index, data),
  };
  return { log, capture };
};
const signal = new AbortController().signal;

it.each(["full", "delta", "commitments"])(
  "keeps %s behind capture, fresh paths and an explicit guard",
  (policy) => {
    const args = ["--" + policy + "-draft", "capture", "live", join(tmpdir(), "scratch"), "2"];
    expect(() => transferSettings(args, {})).toThrow();
    const valid = [...args, join(tmpdir(), "guard")];
    expect(transferSettings(valid, {}).policy).toBe(policy);
    for (const env of [{ CI: "1" }, { VITEST: "1" }, { NODE_ENV: "test" }])
      expect(() => transferSettings(valid, env)).toThrow();
    expect(() =>
      transferSettings(
        valid.map((v) => (v === "capture" ? "review" : v)),
        {},
      ),
    ).toThrow();
    expect(() => transferSettings([...valid, "extra"], {})).toThrow();
  },
);

it.each(["full", "delta"])(
  "replays %s in dated order and checks what actually landed",
  async (policy) => {
    const { capture, log } = store();
    const run = vi.fn();
    const steps = [];
    let previous;
    const originals = new Map();
    for (let i = 0; i < rows.length; i++) {
      const prefix = rows.slice(0, i + 1);
      previous = await compose(capture, policy, prefix, previous, run, undefined, signal);
      for (const item of rows[i].upsert)
        originals.set(item.id, {
          id: "doc-" + item.id,
          key: item.id,
          removed: false,
          version: item.at,
        });
      for (const id of rows[i].remove ?? [])
        originals.set(id, { ...originals.get(id), removed: true });
      const page = materialize(previous, originals);
      const dependencies = previous.claims.flatMap((c) =>
        c.refs.map((key) => {
          const { id, version } = originals.get(key);
          return {
            nodeId: page.id,
            claimId: c.id,
            ref: "source:" + id,
            targetId: id,
            targetKind: "source",
            relation: "supports",
            inputVersion: version,
          };
        }),
      );
      steps.push({
        documents: [...originals.values()],
        pages: [
          {
            ...page,
            validity: "current",
            canonicalFields: {},
            claims: previous.claims.map((c) => ({
              ...c,
              nodeId: page.id,
              verification: "unverified",
            })),
            dependencies,
          },
        ],
      });
    }
    const read = (live = false) => replayDrafts(policy, live, rows, (name) => log.get(name), steps);
    expect(run).not.toHaveBeenCalled();
    expect(read().map((d) => d.installed)).toEqual([true, true]);
    expect(read().map((d) => d.lineage)).toEqual([
      { initial: 3 },
      { revised: 1, retained: 1, added: 0, removed: 1, restored: 0 },
    ]);
    expect(steps[1].pages[0].markdown).not.toContain("source:doc-room");
    const page = steps[1].pages[0];
    page.validity = "stale";
    expect(read().map((d) => d.installed)).toEqual([true, false]);
    expect(read()[1].lineage).toBeNull();
    page.validity = "current";
    page.canonicalFields.withdrawn = true;
    expect(read()[1].installed).toBe(false);
    delete page.canonicalFields.withdrawn;
    const c = page.claims.pop();
    expect(read()[1].installed).toBe(false);
    page.claims.push(c);
    c.verification = "stale";
    expect(read()[1].installed).toBe(false);
    c.verification = "unverified";
    page.dependencies[0].nodeId = "elsewhere";
    expect(read()[1].installed).toBe(false);
    page.dependencies[0].nodeId = page.id;
    const dep = page.dependencies.find((d) => d.targetId === "doc-due");
    dep.inputVersion = first.at;
    expect(read().map((d) => d.installed)).toEqual([true, false]);
    dep.inputVersion = later;
    dep.relation = "context";
    expect(read().map((d) => d.installed)).toEqual([true, false]);
    dep.relation = "supports";
    expect(read().map((d) => d.installed)).toEqual([true, true]);
    steps[1].pages[0].markdown = steps[0].pages[0].markdown;
    expect(read().map((d) => d.installed)).toEqual([true, false]);
    expect(() => read(true)).toThrow();
    const start = log.get("draft-start-1");
    start.inputHash = "0".repeat(64);
    log.get("draft-finish-1").reservationHash = hash(start);
    expect(() => read()).toThrow("reservation");
  },
);

it("checks admission before reservation, meters a rejected reply and stops after one attempt", async () => {
  const { capture, log } = store();
  const run = vi.fn(async () => {
    expect([...log.keys()]).toEqual(["draft-start-0"]);
    return { text: "{}", inputTokens: 50, cachedTokens: 0, outputTokens: 1 };
  });
  await expect(
    compose(capture, "full", [first], undefined, run, async () => 1, signal),
  ).rejects.toThrow();
  expect(log.size).toBe(0);
  expect(run).not.toHaveBeenCalled();
  await expect(
    compose(capture, "full", [first], undefined, run, async () => 0, signal),
  ).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
  expect(log.get("draft-finish-0").usage).toEqual({
    inputTokens: 50,
    cachedTokens: 0,
    outputTokens: 1,
  });
});

it("refuses to substitute a withheld document or interpolate a reference into markup", () => {
  const page = dryDraft([first], undefined);
  const originals = new Map(first.upsert.map((item) => [item.id, { id: item.id, removed: false }]));
  for (const entry of [
    { id: "case", removed: true },
    { id: 'id" extra="x', removed: false },
  ]) {
    const modified = new Map(originals);
    modified.set("case", entry);
    expect(() => materialize(page, modified)).toThrow("original");
  }
});

it.each([true, false])(
  "requires every current reference across batches (compact frontier %s)",
  (compact) => {
    const controller = draftController();
    const claims = Array.from({ length: 13 }, (_, i) => ({
      id: "id" + i,
      refs: ["key" + i],
      text: "Detail " + i + ".",
    }));
    const originals = new Map(
      claims.map(({ refs: [key] }, i) => [key, { id: "d" + i, removed: false }]),
    );
    controller.arm(
      { title: "The exhibition", scope: "Artwork on loan", claims, removals: [] },
      originals,
    );
    const step = (name, data) => ({
      name,
      args: {},
      result: { kind: "structured", resultType: name, data },
    });
    const history = [
      step("knowledge_next_frontier", {
        batchId: "batch",
        done: false,
        items: [
          {
            id: "source:d0",
            depth: 0,
            inputFingerprint: "v",
            inputVersions: {},
            ...(compact ? { fetchRequired: { id: "source:d0", kind: "source" } } : {}),
            source: { id: "d0", title: "First item", content: "Detail 0.", contentHash: "h" },
          },
        ],
      }),
    ];
    const script = (...steps) =>
      controller.script({ flavour: "synthesis.knowledge" }, [...history, ...steps]);
    if (compact) {
      const { name, args } = script();
      expect([name, args.ref]).toEqual(["knowledge_reference", "source:d0"]);
      history.push({ ...step(name, { text: "Detail 0.", revision: "h" }), args });
    }
    expect(script()).toMatchObject({ name: "knowledge_list", args: { mode: "inventory" } });
    history.push(
      step("knowledge_list", {
        pages: [],
        nextPage: null,
        candidates: { items: [], nextCursor: null },
      }),
    );
    const firstBatch = script();
    expect(firstBatch.args.ref).toHaveLength(12);
    const reply = (refs) =>
      step("knowledge_reference", {
        items: refs.map((ref) => ({
          ok: true,
          value: { ref, revision: "v-" + ref, stale: false },
        })),
        deferredRefs: [],
      });
    history.push(reply(firstBatch.args.ref));
    expect(script()).toMatchObject({ name: "knowledge_reference", args: { ref: ["source:d12"] } });
    expect(() => script(reply([]))).toThrow("Missing original");
    expect(() => script(reply(["source:d11"]))).toThrow("Wrong original");
    const last = reply(["source:d12"]);
    expect(script(last)).toMatchObject({
      name: "knowledge_propose_page",
      args: { evidenceVersions: { d0: "v-source:d0", d12: "v-source:d12" } },
    });
    const saved = script(last, step("knowledge_propose_page", { id: "offer", status: "proposed" }));
    expect(saved).toMatchObject({
      name: "knowledge_save",
      args: { candidateId: "offer", node: { inputVersions: { "source:d12": "v-source:d12" } } },
    });
  },
);
