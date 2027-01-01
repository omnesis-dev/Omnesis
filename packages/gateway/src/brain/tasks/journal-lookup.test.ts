// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { serializeToolResultForModel, type ToolContext } from "@omnesis/agent";
import { labFeatureEnabled, setLabFlag } from "../../lab/store.js";
import { withLabTools, type LabEnabled } from "../../agent/lab-tools.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { createGatewayLoopReadPort } from "../interactive-loop-port.js";
import { recordKnowledgeSourceDeletion } from "../knowledge/storage-invalidation.js";
import { queryPlan, recordStatements } from "../knowledge/test-utils.js";
import { createOpenLoop, deleteOpenLoop, updateOpenLoop } from "../storage/open-loops.js";
import { applyTaskCommand } from "../storage/tasks.js";
import { RESOLVED_TASK_READS, type ResolvedTaskReads } from "./resolved-lookup.js";
import { TaskService } from "./service.js";
import { TaskQueryService } from "./views.js";
import { buildTaskTools } from "./tools.js";
import type Database from "better-sqlite3";

const day = Date.parse("2026-06-17T11:00:00");
const old = day - 90 * 86_400_000;
const context = { sessionId: "test", messageId: "message" };
let db: Database.Database;
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "tasks", true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
});

function journal(
  enabled: LabEnabled = () => true,
  resolvedTaskReads?: ResolvedTaskReads,
  clock = () => day,
) {
  const gate = directWriteGate(db);
  return withLabTools(
    buildTaskTools({
      db,
      tasks: new TaskService(db, gate, () => day),
      writeGate: gate,
      resolvedTaskReads,
      origin: { surface: "conversation", runId: "user:conversation:test", conversationId: "test" },
      clock,
    }),
    enabled,
  ).find((tool) => tool.name === "task_list");
}

function seed(
  id: string,
  title: string,
  description = "",
  at = old,
  origin: "user" | "brain" = "user",
) {
  return createOpenLoop(
    db,
    { id, title, description, createdByRun: "journal", origin, confidence: 1, importance: 0.5 },
    at,
  );
}

const cases = [
  [
    "apron",
    "Replace the indigo apron",
    "Repair counter at the pottery studio",
    "Picked up a green one instead.",
    "INDIGO",
    "done",
  ],
  [
    "locker",
    "Renew the kiln locker",
    "Last key returned to the night attendant",
    null,
    "night attendant",
    "dismissed",
  ],
  [
    "mural",
    "Approve the exhibition sketch",
    "The entry wall has three sections.",
    "Fired tiles only, no glazes.",
    "fired tiles",
    "done",
  ],
  [
    "relay",
    "Pay the pool entry",
    "Use the 50%_B ticket discount",
    "Receipt filed beside the waiver.",
    "50%_b",
    "done",
  ],
  [
    "recipe",
    "Send the recipe cards",
    "Workshop version for the ÉPICERIE",
    null,
    "épicerie",
    "dismissed",
  ],
  [
    "gate",
    "Collect the orchard pass",
    "Gate office closed early",
    "Stored in the blue dispatch pouch.",
    "dispatch pouch",
    "done",
  ],
] as const;

function crowded() {
  db.transaction(() => {
    for (const [id, title, description, completionNote, , state] of cases) {
      seed(id, title, description);
      updateOpenLoop(db, id, { state, completionNote }, old + 1);
    }
    for (let i = 0; i < 72; ++i) {
      seed("delivery-" + i, "Deliver clay batch " + i);
      updateOpenLoop(db, "delivery-" + i, { state: i % 2 ? "dismissed" : "done" }, old + 100 + i);
      seed("open-" + i, "Check the kiln locker " + i, "", day);
    }
  })();
}

test("six older outcomes surface in a single targeted read each, including cancellation and completion notes", async () => {
  crowded();
  const handle = journal()!;
  const port = createGatewayLoopReadPort(db, () => day);
  const done = await handle.invoke({ view: "done" }, context);
  expect(done).toMatchObject({ kind: "structured", data: { truncated: true } });
  let bytes = 0;
  let reads = 0;
  for (const [id, title, , completionNote, query, state] of cases) {
    expect(serializeToolResultForModel(done)).not.toContain(title);
    expect((await port.search({ query })).loops.map((row) => row.loopId)).not.toContain(id);
    const trace = recordStatements(db, () => ++reads);
    try {
      const current = await handle.invoke({ query }, context);
      expect(current).toMatchObject({ kind: "structured", data: { tasks: [] } });
      const history = await handle.invoke({ resolvedQuery: query }, context);
      expect(history).toMatchObject({
        kind: "structured",
        data: {
          truncated: false,
          tasks: [
            {
              id,
              title,
              state,
              yours: true,
              resolvedAt: new Date(old + 1).toISOString(),
              ...(completionNote ? { completionNote } : {}),
            },
          ],
        },
      });
      bytes += Buffer.byteLength(serializeToolResultForModel(history));
    } finally {
      trace.stop();
    }
  }
  expect(bytes).toBeLessThan(Buffer.byteLength(serializeToolResultForModel(done)));
  // A miss should not hydrate all 72 unrelated tasks, nor count every view.
  expect(reads).toBeLessThan(40 * cases.length);
});

test("a strike supersedes the previous completion note for history matches and publication", async () => {
  seed("pass", "Return the workshop pass");
  const task = { id: "pass", runId: "user:tasks", surface: "tasks" } as const;
  const note = "Dropped at reception.";
  expect(applyTaskCommand(db, { ...task, kind: "complete", note }, old + 1).ok).toBe(true);
  const handle = journal()!;
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const query = { resolvedQuery: "reception" };
  const result = await handle.invoke(query, { ...context, citationPublication: publication });
  expect(result).toMatchObject({ data: { tasks: [{ state: "done", completionNote: note }] } });
  expect(
    applyTaskCommand(db, { ...task, kind: "strike", reason: "Pass expired" }, old + 2).ok,
  ).toBe(true);
  expect(publication.check?.()).toMatchObject({ kind: "error", code: "task_list_changed" });
  expect(await handle.invoke(query, context)).toMatchObject({ data: { tasks: [] } });
  const byTitle = await handle.invoke({ resolvedQuery: "workshop" }, context);
  expect(byTitle).toMatchObject({ data: { tasks: [{ id: "pass", state: "dismissed" }] } });
  expect(JSON.stringify(byTitle)).not.toContain(note);
});

test("only retained, owned resolutions survive the same visibility checks as the journal", async () => {
  const handle = journal()!;
  const find = () => handle.invoke({ resolvedQuery: "receipt" }, context);
  for (const id of ["open", "pending", "accepted", "ignored", "deleted", "erased", "proposed"]) {
    const suggestion = ["pending", "ignored", "accepted"].includes(id);
    seed(id, "Check the receipt", "", old, suggestion ? "brain" : "user");
    if (id === "open") continue;
    if (id === "proposed") {
      updateOpenLoop(
        db,
        id,
        {
          proposedChange: {
            kind: "complete",
            reason: "Receipt filed",
            evidence: [],
            runId: "proposed",
            proposedAt: old,
          },
        },
        old,
      );
      continue;
    }
    updateOpenLoop(
      db,
      id,
      { state: "done", accepted: id === "accepted" || !suggestion, ignored: id === "ignored" },
      old,
    );
  }
  deleteOpenLoop(db, "deleted", { retire: true, now: day });
  db.exec("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES ('erased',123)");
  expect(await find()).toMatchObject({
    kind: "structured",
    data: { tasks: [{ id: "accepted", state: "done" }], truncated: false },
  });
  updateOpenLoop(db, "accepted", { state: "open" }, day);
  expect(await find()).toMatchObject({ kind: "structured", data: { tasks: [], truncated: false } });
});

function seedLinkedTask() {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES ('dispatch','p','s','dispatch','Tile order','order','h',?,?,?,?)`,
  ).run(...Array(4).fill(new Date(old).toISOString()));
  seed("order", "Collect the tiles");
  updateOpenLoop(db, "order", { docs: ["dispatch"], state: "done" }, day);
}

test("hides erased references and respects current task consent independently of the Brain", async () => {
  setLabFlag(db, "tasks", true);
  setLabFlag(db, "brain", false);
  const list = () => journal((id) => labFeatureEnabled(db, id));
  const handle = list()!;
  const query = { resolvedQuery: "tiles" };
  seedLinkedTask();
  expect(await handle.invoke(query, context)).toMatchObject({
    kind: "structured",
    data: { tasks: [{ documents: [{ id: "dispatch" }] }] },
  });
  recordKnowledgeSourceDeletion(db, "dispatch", day);
  expect(await handle.invoke(query, context)).toMatchObject({
    kind: "structured",
    data: { tasks: [{ documents: [] }] },
  });
  setLabFlag(db, "brain", true);
  setLabFlag(db, "tasks", false);
  expect(list()).toBeUndefined();
  expect(await handle.invoke(query, context)).toMatchObject({
    kind: "error",
    code: "feature_disabled",
  });
});

test("matches before suggestion limits and preserves the journal's placement order for a mixed query", async () => {
  const dayKey = "2026-06-17";
  for (const [id, scheduledFor] of [
    ["carried", "2026-06-16"],
    ["month", "2026-06-20"],
    ["future", "someday"],
    ["anytime", null],
  ] as const) {
    seed(id, "Badge printing");
    updateOpenLoop(db, id, { scheduledFor }, old);
  }
  seed("resolved", "Badge return");
  updateOpenLoop(db, "resolved", { state: "dismissed" }, day);
  seed("suggestion", "Badge renewal", "", old, "brain");
  for (let i = 0; i < 101; i++) seed("other-" + i, "Raffle ticket " + i, "", day, "brain");
  const service = new TaskQueryService(db);
  const expected = (["today", "month", "future", "anytime", "suggested"] as const).flatMap((view) =>
    service
      .view(view, dayKey, { limit: 150 })
      .tasks.filter((item) => item.row.title.startsWith("Badge"))
      .map((item) => ({ id: item.row.id, state: item.row.state })),
  );
  expect(expected).toHaveLength(6);
  const handle = journal()!;
  const read = await handle.invoke({ query: "badge" }, context);
  expect(read).toMatchObject({ kind: "structured", data: { tasks: expected, truncated: false } });
  expect(read).toMatchObject({
    kind: "structured",
    data: {
      tasks: expect.arrayContaining([expect.objectContaining({ id: "carried", carried: true })]),
    },
  });
  expect(await handle.invoke({ query: "raffle" }, context)).toMatchObject({
    kind: "structured",
    data: { truncated: true },
  });
  expect(await handle.invoke({ view: "suggested" }, context)).toMatchObject({
    kind: "structured",
    data: { truncated: true },
  });
});

test("limits historical matches separately from the indexed scan and flags both omissions", async () => {
  const handle = journal()!;
  const insert =
    db.prepare(`INSERT INTO open_loops(id,created_by_run,title,state,created_at,last_update,resolved_at,origin,accepted,confidence,importance)
    VALUES(?, 'journal', ?, 'done', ?,?,?, 'user',1,1,1)`);
  db.transaction(() => {
    for (let i = 0; i <= 8192; ++i)
      insert.run("delivery-" + i, i ? "Clay delivery" : "Forgotten voucher", old, day + i, old);
  })();
  const trace = recordStatements(db);
  try {
    const matching = await handle.invoke({ resolvedQuery: "delivery" }, context);
    expect(matching).toMatchObject({
      kind: "structured",
      data: { tasks: expect.any(Array), truncated: true },
    });
    if (matching.kind === "structured")
      expect((matching.data as { tasks: unknown[] }).tasks).toHaveLength(60);
    expect(await handle.invoke({ resolvedQuery: "voucher" }, context)).toMatchObject({
      kind: "structured",
      data: { tasks: [], truncated: true },
    });
  } finally {
    trace.stop();
  }
  const plans = [...trace.statements]
    .filter(([sql]) => sql.includes("idx_open_loops_resolved_update_page"))
    .map(([sql, params]) => queryPlan(db, sql, params).join(" "));
  expect(plans).toHaveLength(2);
  expect(plans[0]).toContain("idx_open_loops_resolved_update_page");
  expect(plans[1]).toContain("SEARCH k USING INDEX idx_open_loops_resolved_update_page");
  for (const plan of plans) expect(plan).not.toContain("TEMP B-TREE FOR ORDER BY");
});

test("keeps complete outcomes within a soft byte budget even on a broad history query", async () => {
  const handle = journal()!;
  const description = "x".repeat(2000);
  const completionNote = "y".repeat(2000);
  for (let i = 0; i < 6; i++) {
    seed("bench-" + i, "Batch schedule", description);
    updateOpenLoop(db, "bench-" + i, { state: "done", completionNote }, old + i);
  }
  const result = await handle.invoke({ resolvedQuery: "batch" }, context);
  expect(result).toMatchObject({
    kind: "structured",
    data: {
      truncated: true,
      tasks: [
        { id: "bench-5", description, completionNote },
        { id: "bench-4", description, completionNote },
      ],
    },
  });
  expect(Buffer.byteLength(serializeToolResultForModel(result))).toBeLessThan(12_000);
  const large = "🍉".repeat(1800);
  seed("largest", "Batch schedule", large);
  updateOpenLoop(db, "largest", { state: "done", completionNote: large }, old + 10);
  expect(await handle.invoke({ resolvedQuery: "batch" }, context)).toMatchObject({
    kind: "structured",
    data: {
      truncated: true,
      tasks: [{ id: "largest", description: large, completionNote: large }],
    },
  });
});

test("rejects ambiguous requests, blanks and oversized terms", async () => {
  const handle = journal()!;
  for (const args of [
    { resolvedQuery: " " },
    { resolvedQuery: "a".repeat(101) },
    { resolvedQuery: "clay", query: "kiln" },
    { resolvedQuery: "clay", view: "done" },
  ])
    expect(await handle.invoke(args, context)).toMatchObject({
      kind: "error",
      code: "invalid_args",
    });
});

test.each(["opt-out", "abort", "reopen", "erase", "rename", "unaccept"])(
  "rechecks a %s between historical selection and delivery",
  async (change) => {
    seed("known", "Read the triplicates", "", old, "brain");
    updateOpenLoop(
      db,
      "known",
      { accepted: true, state: "done", completionNote: "Filed at counter seven." },
      old + 1,
    );
    const abort = new AbortController();
    const handle = journal(undefined, {
      async resolvedTaskMatches(...args) {
        const result = RESOLVED_TASK_READS.resolvedTaskMatches(db, ...args);
        expect(result?.hits).toEqual(["known"]);
        if (change === "opt-out") setLabFlag(db, "tasks", false);
        if (change === "abort") abort.abort();
        if (change === "reopen") updateOpenLoop(db, "known", { state: "open" }, day);
        if (change === "erase")
          db.exec("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('known',123)");
        if (change === "rename") updateOpenLoop(db, "known", { title: "Collect the forms" }, day);
        if (change === "unaccept") updateOpenLoop(db, "known", { accepted: false }, day);
        return result;
      },
    })!;
    const receipt = await handle.invoke(
      { resolvedQuery: "triplicates" },
      { ...context, abortSignal: abort.signal },
    );
    expect(receipt).toMatchObject({
      kind: "error",
      code:
        change === "opt-out"
          ? "feature_disabled"
          : change === "abort"
            ? "canceled"
            : "task_list_changed",
    });
    expect(JSON.stringify(receipt)).not.toMatch(/counter seven|triplicates|known/);
  },
);

test.each([{ query: "tiles" }, { view: "today" }, { view: "done" }, { resolvedQuery: "tiles" }])(
  "rechecks delayed links and task visibility for %j without reloading an unchanged journal",
  async (args) => {
    seedLinkedTask();
    const publication: NonNullable<ToolContext["citationPublication"]> = {};
    let reads = 0;
    const trace = recordStatements(db, () => ++reads);
    try {
      const initial = await journal()!.invoke(args, {
        ...context,
        citationPublication: publication,
      });
      const publish = () => publication.check?.() ?? initial;
      expect(initial).toMatchObject({
        data: { tasks: [{ id: "order", documents: [{ title: "Tile order" }] }] },
      });
      reads = 0;
      expect(publish()).toEqual(initial);
      expect(reads).toBeLessThanOrEqual(2);
      recordKnowledgeSourceDeletion(db, "dispatch", day);
      expect(publish()).toMatchObject({ data: { tasks: [{ id: "order", documents: [] }] } });
      db.exec("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('order',123)");
      expect(publish()).toMatchObject(
        "resolvedQuery" in args
          ? { kind: "error", code: "task_list_changed" }
          : { data: { tasks: [] } },
      );
      setLabFlag(db, "tasks", false);
      expect(publish()).toMatchObject({ kind: "error", code: "feature_disabled" });
    } finally {
      trace.stop();
    }
  },
);

test("holds the journal behind the final provider check when sibling tools delay publication", async () => {
  const handle = journal()!;
  seed("slips", "Check order slips");
  updateOpenLoop(db, "slips", { state: "done", completionNote: "Sent from the studio." }, old);
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const delayed = { ...context, citationPublication: publication };
  const query = { resolvedQuery: "slips" };
  expect(await handle.invoke(query, delayed)).toMatchObject({ kind: "structured" });
  expect(publication.check?.()).toMatchObject({
    kind: "structured",
    data: { tasks: [{ id: "slips" }] },
  });
  updateOpenLoop(db, "slips", { state: "open" }, day);
  expect(publication.check?.()).toMatchObject({ kind: "error", code: "task_list_changed" });
  setLabFlag(db, "tasks", false);
  expect(publication.check?.()).toMatchObject({ kind: "error", code: "feature_disabled" });
  expect(await handle.invoke({ query: "slips" }, context)).toMatchObject({
    kind: "error",
    code: "feature_disabled",
  });
});

test("physical pages of inaccessible and unaccepted tasks do not consume visible history slots", async () => {
  const insert =
    db.prepare(`INSERT INTO open_loops(id, created_by_run, title, state, created_at, last_update, resolved_at, origin, accepted, confidence, importance)
    VALUES(?, 'journal','Order stamps','done',1,?,1,'brain',?,1,1)`);
  const hide = db.prepare("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES(?,1)");
  insert.run("retained", 1, 1);
  db.transaction(() => {
    for (let i = 0; i < 8300; ++i) {
      const id = "other-" + i;
      insert.run(id, i + 2, i % 2);
      if (i % 2) hide.run(id);
    }
  })();
  let slices = 0;
  const handle = journal(undefined, {
    async resolvedTaskMatches(...args) {
      const result = RESOLVED_TASK_READS.resolvedTaskMatches(db, ...args);
      expect(result?.hits).not.toContainEqual(expect.stringContaining("other-"));
      ++slices;
      return result;
    },
  })!;
  const receipt = await handle.invoke({ resolvedQuery: "stamps" }, context);
  expect(receipt).toMatchObject({
    kind: "structured",
    data: { tasks: [{ id: "retained" }], truncated: false },
  });
  expect(slices).toBeGreaterThan(8);
  expect(JSON.stringify(receipt)).not.toContain("other-");
  setLabFlag(db, "tasks", false);
  expect(RESOLVED_TASK_READS.resolvedTaskMatches(db, "stamps", null, 1, 1)).toBeNull();
});

test("rolls today's resolutions forward during a delayed publication without any writes", async () => {
  let now = Date.parse("2026-06-17T23:59:59");
  const handle = journal(undefined, undefined, () => now)!;
  seed("tokens", "Check clay tokens");
  updateOpenLoop(db, "tokens", { state: "done" }, now);
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const delayed = { ...context, citationPublication: publication };
  const query = { query: "clay" };
  expect(await handle.invoke(query, delayed)).toMatchObject({
    data: { today: "2026-06-17", tasks: [{ id: "tokens" }] },
  });
  now += 2000;
  const fresh = await handle.invoke(query, context);
  expect(fresh).toMatchObject({ data: { today: "2026-06-18", tasks: [] } });
  expect(publication.check?.()).toEqual(fresh);
});
