// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { episodeOwner } from "../../../brain-life/open/intake.mts";
import { draftRequest, dryReply } from "../../../brain-life/open/draft.mts";
import { taskPlans, taskController, taskReceipts } from "../../../brain-life/open/draft-tasks.mts";

const date = "2026-03-01T12:00:00.000Z";
const next = "2026-03-05T12:00:00.000Z";
const initial = {
  at: date,
  upsert: [
    { id: "promise", title: "Exhibit", body: "I will deliver the maquette on 9 March.", at: date },
    { id: "location", title: "Location", body: "The darkroom will be open.", at: date },
  ],
};
const revision = {
  at: next,
  upsert: [
    { id: "promise", title: "Exhibit", body: "I will deliver the maquette on 11 March.", at: next },
  ],
  remove: ["location"],
};
const episodes = [initial, revision];
const draft = {
  title: "Gallery display",
  scope: "Arrangement for the display.",
  claims: [
    { id: "delivery", refs: ["promise"], text: initial.upsert[0].body },
    { id: "venue", refs: ["location"], text: initial.upsert[1].body },
  ],
  removals: [],
};
const start = { title: "Deliver the maquette", claimId: "delivery" };
const read = (value) => draftRequest("commitments", [initial]).read(JSON.stringify(value));
const assigned = (titles) => ({
  ...draft,
  claims: draft.claims.map((c) => ({ ...c, work: titles[c.id] ? { start: titles[c.id] } : null })),
});
const first = read(assigned({ delivery: start.title }));
const update = {
  decisions: {
    p1: { text: revision.upsert[0].body, refs: ["promise"], work: { key: "t1_1", state: "open" } },
    p2: { remove: "The venue note was withdrawn." },
  },
  additions: [],
};
const request = draftRequest("commitments", episodes, first);
const changed = request.read(JSON.stringify(update));
const docs = new Map([
  ["promise", { id: "d1", removed: false, documentHash: "v1" }],
  ["location", { id: "d2", removed: false, documentHash: "v2" }],
]);
const step = (name, data) => ({
  name,
  args: {},
  result: { kind: "structured", resultType: name, data },
});
const ctx = { runId: "run" };
const frontier = step("knowledge_next_frontier", { items: [{ source: { id: "d1" } }] });
const proof = step("knowledge_reference", {
  items: [{ ok: true, value: { ref: "source:d1", revision: "r1", stale: false } }],
  deferredRefs: [],
});
const owner = {
  title: start.title,
  description: initial.upsert[0].body,
  id: "owner",
  state: "open",
  docs: ["d1"],
  userTask: false,
};
const search = step("open_loop_search", { loops: [], retired: [] });
const create = step("open_loop_create", { loop: owner });

it("requires one explicit disposition per pending commitment and an individual current claim", () => {
  expect(JSON.parse(request.input).openTasks).toEqual(first.tasks);
  expect(JSON.parse(request.input).owner).toEqual(episodeOwner);
  expect(changed.tasks).toEqual(first.tasks);
  expect(taskPlans(changed, docs)).toEqual([
    {
      key: "t1_1",
      state: "open",
      title: start.title,
      description: revision.upsert[0].body,
      docs: ["d1"],
    },
  ]);
  const edit = (work, additions = []) =>
    request.read(
      JSON.stringify({
        ...update,
        decisions: { ...update.decisions, p1: { ...update.decisions.p1, work } },
        additions,
      }),
    );
  for (const work of [
    null,
    {},
    { key: "t2_1", state: "done" },
    { start: "Move a model" },
    { key: "t1_1", state: "open", claimId: "venue" },
  ]) {
    expect(() => edit(work)).toThrow();
  }
  expect(() =>
    edit(update.decisions.p1.work, [
      { id: "redo", text: "Other.", refs: ["promise"], work: update.decisions.p1.work },
    ]),
  ).toThrow();
  expect(() =>
    read(assigned({ delivery: start.title, venue: "DELIVER   THE MAQUETTE" })),
  ).toThrow();
  expect(() => read({ ...assigned({ delivery: start.title }), start: [start] })).toThrow();
  const closed = edit({ key: "t1_1", state: "done" });
  expect(
    JSON.parse(
      draftRequest(
        "commitments",
        [...episodes, { at: "2026-03-06T12:00:00.000Z", upsert: [] }],
        closed,
      ).input,
    ).openTasks,
  ).toEqual([]);
  expect(() => taskPlans(first, new Map([["promise", { id: "d1", removed: true }]]))).toThrow();
  expect(
    draftRequest("commitments", [initial]).read(dryReply([initial], undefined, "commitments"))
      .tasks,
  ).toHaveLength(2);
});

it("refuses duplicate JSON decisions even when a key uses escaped characters", () => {
  const raw = JSON.stringify(update);
  expect(() => request.read(raw.replace('"p1":', '"p\\u0031":"keep","p1":'))).toThrow(
    "Duplicate draft field",
  );
  const quoted = raw.replace("11 March", '11 March { \\"nested\\":1 }');
  expect(request.read(quoted).claims[0].text).toContain('"nested"');
});

function resolved(state = "done") {
  const text = state === "done" ? "The maquette arrived." : "The gallery cancelled delivery.";
  const receipt = { ...initial.upsert[0], body: text, at: next };
  const prefix = [initial, { at: next, upsert: [receipt] }];
  const prior = draftRequest("commitments", prefix, first).read(
    JSON.stringify({
      decisions: { p1: { text, refs: ["promise"], work: { key: "t1_1", state } }, p2: "keep" },
      additions: [],
    }),
  );
  return { prefix, receipt, prior, closed: { ...owner, description: text, state } };
}

const when = "2026-03-07T12:00:00.000Z";
const corrected = { state: "done", text: "The maquette arrived on 5 March.", refs: ["promise"] };
const answer = (outcome) => ({
  decisions: { p1: { remove: "The delivery is complete." }, p2: "keep" },
  additions: [],
  closedReviews: { t1_1: outcome },
});

it("places only the surviving current editions beside challenged results, without duplication", () => {
  const { prefix, receipt, prior } = resolved();
  const extra = { ...receipt, id: "door", body: "The front door is closed." };
  const changed = { ...receipt, at: when, body: corrected.text };
  const cited = {
    ...prior,
    claims: [{ ...prior.claims[0], refs: ["promise", "location"] }, prior.claims[1]],
  };
  const next = { at: when, upsert: [changed, extra] };
  const req = draftRequest("commitments", [...prefix, next], cited);
  const { records, reviewRecords } = JSON.parse(req.input);
  expect(records.map((r) => r.id)).toEqual(["door"]);
  expect(reviewRecords).toEqual([
    { ...changed, channel: "mail", revised: true },
    { ...initial.upsert[1], channel: "mail", revised: false },
  ]);
  expect(req.schema.required[0]).toBe("closedReviews");
  const removed = draftRequest(
    "commitments",
    [...prefix, { ...next, remove: ["location"] }],
    cited,
  );
  expect(JSON.parse(removed.input).reviewRecords).toEqual(reviewRecords.slice(0, 1));
  const both = draftRequest("commitments", [...prefix, next], {
    ...cited,
    closedTasks: [
      { key: "other", title: "Another delivery", text: "Done", refs: ["promise"], state: "done" },
    ],
  });
  expect(JSON.parse(both.input).reviewRecords).toEqual(reviewRecords);
  expect(Object.keys(JSON.parse(both.input).closedReviews)).toEqual(["other", "t1_1"]);
});

it("requires a fresh judgment for the original closed key, independently of the page", () => {
  const { prefix, receipt, prior, closed } = resolved();
  const incoming = { at: when, upsert: [{ ...receipt, at: when, body: corrected.text }] };
  const req = draftRequest("commitments", [...prefix, incoming], prior);
  const expected = {
    state: "done",
    title: closed.title,
    text: closed.description,
    refs: ["promise"],
  };
  expect(JSON.parse(req.input)).toMatchObject({ openTasks: [], closedReviews: { t1_1: expected } });
  expect(req.schema.required).toContain("closedReviews");
  expect(req.schema.properties.closedReviews.required).toEqual(["t1_1"]);
  const render = (patch) => req.read(JSON.stringify({ ...answer(corrected), ...patch }));
  const reconciled = render({});
  expect(reconciled.claims).toEqual([draft.claims[1]]);
  expect(reconciled.tasks).toEqual([]);
  expect(reconciled.closedTasks).toEqual([
    { key: "t1_1", title: closed.title, ...corrected, reviewed: true },
  ]);
  expect(taskPlans(reconciled, docs)).toEqual([
    {
      key: "t1_1",
      state: "done",
      title: closed.title,
      description: corrected.text,
      docs: ["d1"],
      reviewed: true,
    },
  ]);
  for (const closedReviews of [
    undefined,
    {},
    { t2_1: corrected },
    { t1_1: corrected, t1_2: corrected },
  ])
    expect(() => render({ closedReviews })).toThrow();
  for (const change of [
    { state: "open" },
    { state: "dismissed" },
    { title: "Other action" },
    { key: "t1_1" },
    { refs: [] },
    { refs: ["promise", "promise"] },
    { refs: ["unknown"] },
    { unsupported: "Unknown." },
    { text: "</claim>" },
  ])
    expect(() => render(answer({ ...corrected, ...change }))).toThrow();
  expect(() => render(answer({ unsupported: "The new record contradicts the outcome." }))).toThrow(
    "outcome unsupported",
  );
  expect(() =>
    render({ additions: [{ ...draft.claims[0], id: "another", work: { start: closed.title } }] }),
  ).toThrow("Duplicate task title");
  const unchanged = draftRequest(
    "commitments",
    [...prefix, incoming, { at: "2026-03-08T12:00:00.000Z", upsert: [] }],
    reconciled,
  );
  expect(JSON.parse(unchanged.input)).not.toHaveProperty("closedReviews");
  expect(unchanged.schema.properties).not.toHaveProperty("closedReviews");
  const later = unchanged.read(JSON.stringify({ decisions: { p1: "keep" }, additions: [] }));
  expect(later.closedTasks).toEqual([{ key: "t1_1", title: closed.title, ...corrected }]);
  expect(taskReceipts(later, { documents: [] }, new Map())).toEqual({ planned: 0, installed: 0 });
});

it("keeps the decision after its slot retires and follows only the replacement citations", () => {
  const { prefix, prior, receipt } = resolved("dismissed");
  const interim = { at: when, upsert: [] };
  const before = draftRequest("commitments", [...prefix, interim], prior);
  const archived = before.read(
    JSON.stringify({
      decisions: { p1: { remove: "Cancelled." }, p2: "keep" },
      additions: [],
    }),
  );
  const followup = { ...receipt, id: "desk", at: "2026-03-08T12:00:00.000Z" };
  const removal = { at: followup.at, upsert: [followup], remove: ["promise"] };
  const dates = [...prefix, interim, removal];
  const req = draftRequest("commitments", dates, archived);
  expect(JSON.parse(req.input).closedReviews.t1_1.state).toBe("dismissed");
  const reaffirm = (state, refs) =>
    req.read(
      JSON.stringify({
        decisions: { p1: "keep" },
        additions: [],
        closedReviews: { t1_1: { text: receipt.body, refs, state } },
      }),
    );
  expect(() => reaffirm("dismissed", ["promise"])).toThrow();
  expect(() => reaffirm("done", ["desk"])).toThrow();
  const confirmed = reaffirm("dismissed", ["desk"]);
  const prompted = draftRequest(
    "commitments",
    [
      ...dates,
      {
        at: "2026-03-09T12:00:00.000Z",
        upsert: [],
        remove: ["desk"],
      },
    ],
    confirmed,
  );
  expect(JSON.parse(prompted.input).closedReviews.t1_1.refs).toEqual(["desk"]);
});

it("ignores duplicate delivery of a record but rechecks changes to its title, time or text", () => {
  const { prefix, prior, receipt } = resolved();
  const asked = (patch) => {
    const next = { at: when, upsert: [{ ...receipt, ...patch }] };
    return JSON.parse(draftRequest("commitments", [...prefix, next], prior).input).closedReviews;
  };
  expect(asked({})).toBeUndefined();
  for (const change of [{ at: when }, { title: "Corrected receipt" }, { body: corrected.text }])
    expect(asked(change)).toHaveProperty("t1_1");
});

it("requires a complete receipt, rejects duplicates, and never adopts an existing owner", () => {
  const controller = taskController();
  controller.arm(first, docs);
  const act = (...steps) => controller.next(ctx, [frontier, ...steps]);
  expect(act()).toMatchObject({ name: "knowledge_reference", args: { ref: ["source:d1"] } });
  expect(() => act(step("knowledge_reference", { items: [], deferredRefs: [] }))).toThrow();
  expect(act(proof).name).toBe("open_loop_search");
  for (const prior of [
    { loops: [owner], retired: [] },
    { loops: [], retired: [owner] },
  ])
    expect(() => act(proof, step("open_loop_search", prior))).toThrow();
  expect(act(proof, search)).toMatchObject({
    name: "open_loop_create",
    args: { title: owner.title, description: owner.description, docs: owner.docs },
  });
  expect(() =>
    act(proof, search, step("open_loop_create", { loop: { ...owner, docs: [] } })),
  ).toThrow();
  expect(act(proof, search, create).name).toBe("knowledge_next_frontier");
  const item = {
    inputVersions: { "source:d1": "r1" },
    inputFingerprint: "key",
    node: {
      kind: "loop",
      id: "loop",
      ownerId: owner.id,
      revision: 2,
      validity: "current",
      title: owner.title,
      markdown: owner.description,
      canonicalFields: { state: "open" },
      readOnly: {
        claims: [
          {
            id: "legacy",
            text: owner.description,
            refs: ["source:d1"],
            verification: "unverified",
          },
        ],
      },
    },
  };
  expect(controller.proof(item, [frontier, proof]).calls[1].args.node.claims).toEqual([
    { id: "legacy", relations: { "source:d1": "supports" } },
  ]);
  expect(controller.proof({ ...item, inputVersions: { "source:d1": "r2" } }, [])).toBeUndefined();
  for (const patch of [
    { ownerId: "unknown" },
    { validity: "stale" },
    { title: "other" },
    { canonicalFields: { state: "done" } },
  ]) {
    expect(controller.proof({ ...item, node: { ...item.node, ...patch } }, [])).toBeUndefined();
  }
  const mismatch = structuredClone(proof);
  mismatch.result.data.items[0].value.revision = "r2";
  expect(() => controller.proof(item, [frontier, mismatch])).toThrow("Task proof changed");
  const earlier = [frontier, mismatch, step("knowledge_save", { node: { id: "other" } })];
  // A sibling in this offer used a different evidence revision.
  expect(controller.proof(item, [...earlier, proof])).toEqual(
    controller.proof(item, [frontier, proof]),
  );
  expect(() => controller.proof(item, [...earlier, mismatch])).toThrow("Task proof changed");
  controller.arm(first, docs);
  expect(act()).toBeUndefined();
  controller.arm(changed, docs);
  expect(act().name).toBe("knowledge_reference");
  expect(act(proof)).toMatchObject({ name: "open_loop_fetch", args: { id: "owner" } });
  for (const flags of [
    { userTask: true },
    { ignoredByUser: true },
    { withheldByGate: true },
    { state: "done" },
    { id: "other" },
  ])
    expect(() => act(proof, step("open_loop_fetch", { ...owner, ...flags }))).toThrow();
  expect(act(proof, step("open_loop_fetch", owner))).toMatchObject({
    name: "open_loop_update",
    args: { id: owner.id, state: "open", description: revision.upsert[0].body },
  });
});

it("refreshes the frontier between two owner changes sharing a run", () => {
  const controller = taskController();
  const second = { title: "Confirm the venue", claimId: "venue" };
  const pair = read(assigned({ delivery: start.title, venue: second.title }));
  const other = {
    ...owner,
    id: "location",
    title: second.title,
    docs: ["d2"],
    description: initial.upsert[1].body,
  };
  const secondRead = step("knowledge_reference", {
    items: [{ ok: true, value: { ref: "source:d2", revision: "r2", stale: false } }],
    deferredRefs: [],
  });
  controller.arm(pair, docs);
  const before = [frontier, proof, search, create];
  controller.next(ctx, [frontier]);
  expect(controller.next(ctx, before).name).toBe("knowledge_reference");
  const created = step("open_loop_create", { loop: other });
  controller.next(ctx, [...before, secondRead, search, created]);
  controller.arm({ ...pair, tasks: pair.tasks.map((t) => ({ ...t, state: "done" })) }, docs);
  controller.next(ctx, [frontier]);
  const done = (row) => step("open_loop_update", { loop: { ...row, state: "done" } });
  const firstChange = [frontier, proof, step("open_loop_fetch", owner), done(owner)];
  expect(controller.next(ctx, firstChange).name).toBe("knowledge_next_frontier");
  const fresh = [...firstChange, frontier];
  expect(controller.next(ctx, fresh)).toMatchObject({
    name: "knowledge_reference",
    args: { ref: ["source:d2"] },
  });
  expect(
    controller.next(ctx, [...fresh, secondRead, step("open_loop_fetch", other), done(other)]).name,
  ).toBe("knowledge_next_frontier");
});

it("waits for source work even when a stale owner was offered first", () => {
  const controller = taskController();
  controller.arm(first, docs);
  const review = step("knowledge_next_frontier", {
    items: [{ node: { kind: "loop", id: "other" } }],
  });
  expect(controller.next(ctx, [review])).toBeUndefined();
  const before = [review, step("knowledge_save", { node: { id: "other" } }), frontier];
  expect(controller.next(ctx, before)).toMatchObject({ name: "knowledge_reference" });
  expect(controller.next(ctx, [...before, proof])).toMatchObject({ name: "open_loop_search" });
  expect(controller.next(ctx, [...before, proof, search, create]).name).toBe(
    "knowledge_next_frontier",
  );
});

function closedController(prior, closed) {
  const controller = taskController();
  controller.arm(first, docs);
  controller.next(ctx, [frontier]);
  controller.next(ctx, [frontier, proof, search]);
  controller.next(ctx, [frontier, proof, search, create]);
  controller.arm(prior, docs);
  controller.next(ctx, [frontier]);
  const current = [frontier, proof, step("open_loop_fetch", owner)];
  expect(controller.next(ctx, current).args.state).toBe(closed.state);
  controller.next(ctx, [...current, step("open_loop_update", { loop: closed })]);
  return controller;
}

it.each([false, true])(
  "refreshes only a prior done owner after proof changed (withdrawn %s)",
  (removed) => {
    const { prefix, prior, receipt, closed } = resolved();
    const controller = closedController(prior, closed);
    const key = removed ? "desk" : "promise";
    const id = removed ? "d3" : "d1";
    const outcome = { ...corrected, refs: [key] };
    const arrival = {
      at: when,
      upsert: [{ ...receipt, id: key, at: when, body: outcome.text }],
      remove: removed ? ["promise"] : [],
    };
    const req = draftRequest("commitments", [...prefix, arrival], prior);
    const proposed = req.read(JSON.stringify(answer(outcome)));
    const originals = new Map(docs);
    if (removed) originals.set("promise", { ...docs.get("promise"), removed });
    originals.set(key, { id, removed: false, documentHash: "v3" });
    const stale = {
      inputFingerprint: "offer",
      inputVersions: removed ? {} : { "source:d1": "r3" },
      node: {
        kind: "loop",
        id: owner.id,
        ownerId: owner.id,
        revision: 3,
        validity: "stale",
        title: owner.title,
        markdown: closed.description,
        canonicalFields: { state: "done" },
        readOnly: {
          claims: removed
            ? []
            : [
                {
                  id: "legacy",
                  text: closed.description,
                  refs: ["source:d1"],
                  verification: "stale",
                },
              ],
        },
      },
    };
    const offer = step("knowledge_next_frontier", { items: [stale] });
    const ref = "source:" + id;
    const read = step("knowledge_reference", {
      items: [{ ok: true, value: { ref, revision: "r3", stale: false } }],
      deferredRefs: [],
    });
    const act = (...steps) => controller.next(ctx, [offer, ...steps]);
    expect(() => taskController().arm(proposed, originals)).toThrow();
    expect(() => controller.arm(first, originals)).toThrow();
    controller.arm(proposed, originals);
    expect(controller.proof(stale, [offer])).toBeUndefined();
    expect(act()).toMatchObject({ name: "knowledge_reference", args: { ref: [ref] } });
    expect(act(read)).toMatchObject({ name: "open_loop_fetch", args: { id: owner.id } });
    const before = { ...closed, docs: removed ? [] : ["d1"] };
    for (const patch of [
      { state: "open" },
      { state: "dismissed" },
      { id: "new" },
      { title: "Other" },
      { userTask: true },
      { description: "Different outcome." },
      { docs: ["other"] },
    ])
      expect(() => act(read, step("open_loop_fetch", { ...before, ...patch }))).toThrow();
    const fetched = step("open_loop_fetch", before);
    expect(act(read, fetched)).toEqual({
      kind: "tool",
      name: "open_loop_update",
      args: { id: owner.id, description: outcome.text, docs: [id], annotationDependencies: [] },
    });
    const accepted = { ...closed, description: outcome.text, docs: [id] };
    const confirm = (patch) =>
      act(read, fetched, step("open_loop_update", { loop: { ...accepted, ...patch } }));
    for (const patch of [{ state: "open" }, { id: "other" }, { docs: [] }])
      expect(() => confirm(patch)).toThrow();
    expect(confirm({}).name).toBe("knowledge_next_frontier");
    expect(() => controller.proof(stale, [offer, proof])).toThrow("Task proof changed");
    for (const patch of [
      { title: "Other" },
      { canonicalFields: { state: "dismissed" } },
      { canonicalFields: { state: "done", withdrawn: true } },
    ])
      expect(() =>
        controller.proof({ ...stale, node: { ...stale.node, ...patch } }, [offer, read]),
      ).toThrow("Unexpected closed task");
    expect(() =>
      controller.proof({ ...stale, inputVersions: { [ref]: "old" } }, [offer, read]),
    ).toThrow("Task proof changed");
    expect(controller.proof(stale, [offer, read]).calls[1].args).toMatchObject({
      inputFingerprint: stale.inputFingerprint,
      node: {
        ownerId: owner.id,
        id: owner.id,
        expectedRevision: 3,
        title: owner.title,
        inputVersions: { [ref]: "r3" },
        markdown: `<claim id="legacy" refs="${ref}">${outcome.text}</claim>`,
        claims: [{ id: "legacy", relations: { [ref]: "supports" } }],
      },
    });
    controller.arm({ ...draft, tasks: [] }, originals);
    expect(controller.proof(stale, [offer, read])).toBeUndefined();
  },
);

it("reads back a task update that ended the previous run without duplicating it", () => {
  const controller = taskController();
  controller.arm(first, docs);
  controller.next(ctx, [frontier]);
  controller.next(ctx, [frontier, proof, search]);
  controller.next(ctx, [frontier, proof, search, create]);
  controller.arm(changed, docs);
  const previous = step("open_loop_fetch", owner);
  controller.next(ctx, [frontier]);
  expect(controller.next(ctx, [frontier, proof, previous]).name).toBe("open_loop_update");
  const successor = (...steps) => controller.next({ runId: "successor" }, [frontier, ...steps]);
  expect(successor().name).toBe("knowledge_reference");
  expect(successor(proof)).toMatchObject({ name: "open_loop_fetch", args: { id: owner.id } });
  expect(() => successor(proof, previous)).toThrow("Task write did not land");
  const confirmed = step("open_loop_fetch", { ...owner, description: revision.upsert[0].body });
  expect(successor(proof, confirmed).name).toBe("knowledge_next_frontier");
  controller.arm(changed, docs);
  expect(successor()).toBeUndefined();
});

it("only retries a refused handoff on an identical owner and input versions", async () => {
  const prior = step("open_loop_fetch", owner);
  const refusal = {
    tool: "open_loop_update",
    args: { id: owner.id },
    result: { kind: "error", code: "maintenance_handoff" },
  };
  for (const [last, allowed] of [
    [refusal, true],
    [{ ...refusal, tool: "knowledge_save" }, false],
    [{ ...refusal, args: { id: "stranger" } }, false],
    [{ ...refusal, result: { kind: "structured" } }, false],
    [{ ...refusal, result: { kind: "error", code: "revision_conflict" } }, false],
    [null, false],
  ]) {
    const controller = taskController();
    controller.arm(first, docs);
    controller.next(ctx, [frontier]);
    controller.next(ctx, [frontier, proof, search]);
    controller.next(ctx, [frontier, proof, search, create]);
    controller.arm(changed, docs);
    controller.next(ctx, [frontier]);
    expect(controller.next(ctx, [frontier, proof, prior]).name).toBe("open_loop_update");
    const successor = { runId: "second" };
    const recover = (id) => {
      expect(id).toBe(ctx.runId);
      return Promise.resolve(last);
    };
    await controller.recover(successor.runId, recover);
    const next = (...steps) => controller.next(successor, [frontier, ...steps]);
    expect(next().name).toBe("knowledge_reference");
    expect(next(proof).name).toBe("open_loop_fetch");
    if (!allowed) {
      expect(() => next(proof, prior)).toThrow("Task write did not land");
      continue;
    }
    const newer = step("knowledge_reference", {
      items: [{ ok: true, value: { ref: "source:d1", revision: "r2", stale: false } }],
      deferredRefs: [],
    });
    expect(() => next(newer)).toThrow("Unconfirmed task mutation");
    expect(() =>
      next(proof, step("open_loop_fetch", { ...owner, lastUpdate: revision.at })),
    ).toThrow("Task owner changed");
    expect(next(proof, prior)).toMatchObject({ name: "open_loop_update", args: { id: owner.id } });
    expect(
      next(
        proof,
        prior,
        step("open_loop_update", { loop: { ...owner, description: revision.upsert[0].body } }),
      ).name,
    ).toBe("knowledge_next_frontier");
  }
});

it("compares the actual owner and provenance on each date independently of a tool acknowledgement", () => {
  const ids = new Map();
  const dep = {
    nodeId: "loop:owner",
    targetKind: "source",
    ref: "source:d1",
    targetId: "d1",
    relation: "supports",
    inputVersion: "v1",
  };
  const node = {
    id: "loop:owner",
    ownerId: owner.id,
    kind: "loop",
    validity: "current",
    canonicalFields: {},
    dependencies: [dep],
  };
  const snapshot = {
    documents: [{ id: "d1", key: "promise", removed: false, version: "v1" }],
    loops: [owner],
    otherNodes: [node],
    loopEvidence: [{ loop_id: owner.id, doc_id: "d1" }],
  };
  expect(taskReceipts(first, snapshot, ids)).toEqual({ planned: 1, installed: 1 });
  for (const patch of [
    { loops: [{ ...owner, ignored: true }] },
    { loops: [owner, owner] },
    { loopEvidence: [] },
    { otherNodes: [{ ...node, validity: "stale" }] },
    { otherNodes: [{ ...node, dependencies: [{ ...dep, inputVersion: "old" }] }] },
  ])
    expect(taskReceipts(first, { ...snapshot, ...patch }, ids).installed).toBe(0);
  expect(taskReceipts(first, snapshot, new Map([["t1_1", "other"]])).installed).toBe(0);
});

it("counts each recheck once and requires the exact stored claim, attachments and current proof", () => {
  const { prefix, prior, receipt, closed } = resolved();
  const incoming = { at: when, upsert: [{ ...receipt, at: when, body: corrected.text }] };
  const proposal = draftRequest("commitments", [...prefix, incoming], prior).read(
    JSON.stringify(answer(corrected)),
  );
  const row = { ...closed, description: corrected.text };
  const claim = {
    id: "legacy",
    nodeId: row.id,
    text: corrected.text,
    refs: ["source:d1"],
    verification: "unverified",
  };
  const dependency = {
    claimId: claim.id,
    nodeId: row.id,
    targetKind: "source",
    ref: "source:d1",
    targetId: "d1",
    relation: "supports",
    inputVersion: "r3",
  };
  const node = {
    id: row.id,
    ownerId: row.id,
    title: row.title,
    kind: "loop",
    validity: "current",
    canonicalFields: { state: row.state },
    claims: [claim],
    dependencies: [dependency],
  };
  const snapshot = {
    documents: [{ key: "promise", id: "d1", removed: false, version: "r3" }],
    loops: [row],
    loopEvidence: [{ loop_id: row.id, doc_id: "d1" }],
    otherNodes: [node],
  };
  const ids = new Map([["t1_1", row.id]]);
  const count = (snapshot, binding = ids) => taskReceipts(proposal, snapshot, binding);
  expect(count(snapshot)).toEqual({ planned: 1, installed: 1 });
  expect(count(snapshot, new Map()).installed).toBe(0);
  expect(count(snapshot, new Map([["t1_1", "other"]])).installed).toBe(0);
  for (const patch of [
    { loops: [closed] },
    { loopEvidence: [...snapshot.loopEvidence, { loop_id: row.id, doc_id: "other" }] },
    ...[
      { canonicalFields: { state: "open" } },
      { claims: [{ ...claim, verification: "stale" }] },
      { claims: [{ ...claim, text: closed.description }] },
      { dependencies: [{ ...dependency, inputVersion: "r1" }] },
      { dependencies: [{ ...dependency, claimId: "other" }] },
      { dependencies: [{ ...dependency, relation: "context" }] },
    ].map((fields) => ({ otherNodes: [{ ...node, ...fields }] })),
  ])
    expect(count({ ...snapshot, ...patch })).toEqual({ planned: 1, installed: 0 });
  expect(count({ ...snapshot, loops: [] })).toEqual({ planned: 1, installed: 0 });
});

it("rehearses a resolved task with a revised citation through the same strict six-date protocol", () => {
  const dates = JSON.parse(
    readFileSync(new URL("../../../brain-life/open/episodes.json", import.meta.url), "utf8"),
  );
  const pages = [];
  for (let i = 1; i <= dates.length; i++) {
    const prefix = dates.slice(0, i);
    const previous = pages.at(-1);
    const req = draftRequest("commitments", prefix, previous);
    pages.push(req.read(dryReply(prefix, previous, "commitments")));
  }
  const closed = pages[1].tasks.find((t) => t.state === "done");
  const prior = pages[1].claims.find((c) => c.id === closed.claimId);
  const reviewed = pages[2].closedTasks.find((t) => t.reviewed);
  expect(reviewed).toMatchObject({ state: "done", key: closed.key, title: closed.title });
  expect(reviewed.text).not.toBe(prior.text);
  expect(
    dates[2].upsert.some((r) => prior.refs.includes(r.id) && reviewed.refs.includes(r.id)),
  ).toBe(true);
  expect(
    pages.map((d) => d.tasks.length + (d.closedTasks ?? []).filter((t) => t.reviewed).length),
  ).toEqual([3, 3, 3, 0, 0, 0]);
});

it("advertises remaining capacity and makes an exchange explicit on a full page", () => {
  const claims = Array.from({ length: 18 }, (_, n) => ({
    id: "exhibit-" + n,
    refs: ["promise"],
    text: "Gallery note " + n,
  }));
  const nextClaim = {
    id: "entrance",
    refs: ["promise"],
    text: "Meet at the entrance.",
    work: null,
  };
  const revisionOnly = { ...initial, at: next, upsert: [] };
  for (const n of [15, 17, 18]) {
    const prior = { ...draft, claims: claims.slice(0, n) };
    const req = draftRequest("commitments", [initial, revisionOnly], prior);
    const free = 18 - n;
    expect(JSON.parse(req.input).freeSlots).toBe(free);
    expect(req.schema.properties.additions.maxItems).toBe(free);
    const decisions = Object.fromEntries(prior.claims.map((_, k) => ["p" + (k + 1), "keep"]));
    const render = (action, additions = []) =>
      req.read(JSON.stringify({ decisions: { ...decisions, p1: action }, additions }));
    const action = { remove: "Earlier note is no longer useful.", successor: nextClaim };
    const nextPage = render(action);
    expect(nextPage.removals).toEqual([{ id: "exhibit-0", reason: action.remove }]);
    expect(nextPage.claims).toHaveLength(n);
    expect(nextPage.claims.at(-1)).toEqual({
      id: nextClaim.id,
      text: nextClaim.text,
      refs: nextClaim.refs,
    });
    expect(() => render({ ...action, successor: { ...prior.claims[0], work: null } })).toThrow();
    expect(() => render({ ...action, remove: "" })).toThrow();
    expect(() => render({ ...action, successor: { ...nextClaim, refs: ["unknown"] } })).toThrow();
    if (!free) expect(() => render({ remove: action.remove }, [nextClaim])).toThrow();
    else expect(render("keep", [nextClaim]).claims).toHaveLength(n + 1);
  }
});

it("binds unchanged evidence explicitly and cannot assign the same task to another claim too", () => {
  const req = draftRequest("commitments", [initial, { at: next, upsert: [] }], first);
  const hold = { keep: true, work: { key: "t1_1", state: "open" } };
  const run = (p1, p2) => req.read(JSON.stringify({ decisions: { p1, p2 }, additions: [] }));
  expect(run(hold, "keep")).toEqual(first);
  expect(() => run("keep", "keep")).toThrow();
  expect(() => run(hold, hold)).toThrow();
  expect(() => run(hold, { keep: true, work: { start: start.title } })).toThrow();
  expect(() => run("keep", hold)).toThrow();
  expect(JSON.parse(req.input).previous.claims.p1.taskKey).toBe("t1_1");
  expect(() => run({ remove: "Merge the exhibit details." }, hold)).toThrow();
});

it("declines a repeated start on overlapping evidence without assigning it to an existing task", () => {
  const req = draftRequest("commitments", [initial, { at: next, upsert: [] }], first);
  const echo = {
    id: "reminder",
    refs: ["promise", "location"],
    text: "Another mention of the same task.",
    work: { start: start.title },
  };
  const packet = {
    decisions: { p1: { keep: true, work: { key: "t1_1", state: "open" } }, p2: "keep" },
    additions: [echo],
  };
  const nextPage = req.read(JSON.stringify(packet));
  expect(nextPage.claims).toHaveLength(3);
  expect(nextPage.tasks).toEqual(first.tasks);
  expect(nextPage.declinedStarts).toEqual(["reminder"]);
  expect(
    taskReceipts(
      nextPage,
      { loops: [], documents: [...docs].map(([key, d]) => ({ key, ...d })) },
      new Map(),
    ),
  ).toEqual({ planned: 2, installed: 0, declined: 1 });
  packet.decisions.p1.work.state = "done";
  expect(() => req.read(JSON.stringify(packet))).toThrow();
});
