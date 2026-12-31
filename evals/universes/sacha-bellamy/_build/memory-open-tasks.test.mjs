// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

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
