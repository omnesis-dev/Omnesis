// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createLogger } from "@omnesis/core";
import { createDatabase } from "../db.js";
import { directWriteGate } from "../write-gate.js";
import { createCognitionDrainerTasks } from "./run-drainer.js";
import { getCognitionRun } from "./storage/run-queue.js";
import type { CognitionRunDriver, CognitionRunOutcome } from "./run-driver.js";
import type { FsCognitionTranscriptStore } from "./transcripts.js";
import type { Scheduler } from "../scheduler/scheduler.js";
import type { TaskContext } from "../scheduler/types.js";
import type { ClaimedCognitionRun } from "./storage/types.js";

const log = createLogger("test:parallel-drain");
const success: CognitionRunOutcome = {
  ok: true,
  modelId: null,
  usage: null,
  finalText: "",
  citations: [],
  openedDocIds: [],
};
let db: ReturnType<typeof createDatabase>;
let gate: ReturnType<typeof directWriteGate>;
beforeEach(() => {
  db = createDatabase(":memory:");
  gate = directWriteGate(db);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

async function enqueue(id: string, mode: "parallel" | "root" | "daily" | "digest" = "parallel") {
  const maintenance = mode === "parallel" || mode === "root";
  await gate.enqueueCognitionRun(
    {
      id,
      kind: maintenance ? "synthesis" : "daily",
      payload: maintenance
        ? {
            focus: "knowledge-maintenance",
            batchId: `batch-${id}`,
            ...(mode === "root" ? { schedulingClass: "initial-root" } : {}),
          }
        : mode === "digest"
          ? { digest: true, date: "2031-04-03" }
          : {},
    },
    100,
  );
  if (maintenance) {
    db.prepare(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES(?,?,'fp','routine','pending',100,100)",
    ).run(`batch-${id}`, id);
    db.prepare("INSERT INTO knowledge_batch_regions(batch_id,node_id) VALUES(?,?)").run(
      `batch-${id}`,
      `source:${id}`,
    );
  }
}
function setup(
  execute: (run: ClaimedCognitionRun) => Promise<CognitionRunOutcome>,
  options: {
    limit?: number;
    exhausted?: () => boolean;
    enabled?: () => boolean;
    maxStalledHandoffs?: number;
  } = {},
) {
  const controller = new AbortController();
  const ctx: TaskContext = {
    signal: controller.signal,
    shouldYield: () => false,
    elapsedMs: () => 0,
    log,
  };
  const bundle = createCognitionDrainerTasks(
    {
      db,
      writeGate: gate,
      driver: { execute } as unknown as CognitionRunDriver,
      transcripts: {} as FsCognitionTranscriptStore,
      log,
      isEnabled: options.enabled ?? (() => true),
      getBudgetVerdict: () =>
        options.exhausted?.()
          ? { exhausted: true, dimension: "runs", used: 1, limit: 1, reason: "test budget" }
          : { exhausted: false },
      getWorkerConcurrency: () => options.limit ?? 2,
      ...(options.maxStalledHandoffs === undefined
        ? {}
        : { getMaxStalledHandoffs: () => options.maxStalledHandoffs! }),
      getResurrectDebounceMs: () => 0,
      clock: () => 100,
    },
    {} as Scheduler,
  );
  return { controller, ctx, run: () => bundle.tasks[0]!.run(undefined, ctx) };
}
function controlled() {
  const releases = new Map<string, () => void>();
  const starts: string[] = [];
  let live = 0;
  let peak = 0;
  const execute = async (run: ClaimedCognitionRun) => {
    starts.push(run.id);
    live++;
    peak = Math.max(peak, live);
    await new Promise<void>((resolve) => {
      releases.set(run.id, resolve);
    });
    live--;
    return success;
  };
  return { execute, releases, starts, peak: () => peak, live: () => live };
}

test("overlaps fenced work up to the cap and refills behind a slow sibling without reclaim", async () => {
  for (const id of ["a", "b", "c", "d"]) await enqueue(id);
  const work = controlled();
  const drain = setup(work.execute);
  const pending = drain.run();
  await vi.waitFor(() => expect(work.starts).toEqual(["a", "b"]));
  await drain.run();
  expect(work.starts).toEqual(["a", "b"]);
  drain.ctx.elapsedMs = () => 120_000;
  work.releases.get("b")!();
  await vi.waitFor(() => expect(work.starts).toEqual(["a", "b", "c"]));
  expect(getCognitionRun(db, "a")?.attempts).toBe(1);
  work.releases.get("c")!();
  await vi.waitFor(() => expect(work.starts).toEqual(["a", "b", "c", "d"]));
  work.releases.get("d")!();
  work.releases.get("a")!();
  await pending;
  expect(work.peak()).toBe(2);
  expect(work.live()).toBe(0);
});

test.each(["root", "daily", "digest"] as const)("%s work executes exclusively", async (mode) => {
  await enqueue("exclusive", mode);
  for (const id of ["a", "b"]) await enqueue(id);
  // Explicit ordering makes the exclusive head observable before maintenance.
  db.prepare("UPDATE cognition_runs SET next_attempt_at=0 WHERE id='exclusive'").run();
  const work = controlled();
  const drain = setup(work.execute);
  const pending = drain.run();
  await vi.waitFor(() => expect(work.starts).toEqual(["exclusive"]));
  work.releases.get("exclusive")!();
  await vi.waitFor(() => expect(work.starts).toHaveLength(3));
  work.releases.get("a")!();
  work.releases.get("b")!();
  await pending;
  expect(work.peak()).toBe(2);
});

test.each(["abort", "claim-error", "settle-error"] as const)(
  "%s waits for every admitted sibling",
  async (mode) => {
    for (const id of ["a", "b", "c"]) await enqueue(id);
    const work = controlled();
    const drain = setup(work.execute);
    let returned = false;
    const pending = drain.run().then(() => {
      returned = true;
    });
    await vi.waitFor(() => expect(work.starts).toHaveLength(2));
    if (mode === "abort") drain.controller.abort();
    else if (mode === "claim-error")
      vi.spyOn(gate, "claimDueCognitionRuns").mockRejectedValue(new Error("writer unavailable"));
    else {
      const finalize = gate.finalizeCognitionRun;
      vi.spyOn(gate, "finalizeCognitionRun").mockImplementation((input) =>
        input.runId === "b" ? Promise.reject(new Error("settle unavailable")) : finalize(input),
      );
    }
    work.releases.get("b")!();
    await vi.waitFor(() => expect(work.live()).toBe(1));
    expect(returned).toBe(false);
    work.releases.get("a")!();
    await pending;
    expect(work.starts).toEqual(["a", "b"]);
    expect(getCognitionRun(db, "c")?.attempts).toBe(0);
  },
);

test("immediate continuations are admitted only once across renewed rounds", async () => {
  for (let i = 0; i < 10; i++) await enqueue(`run-${i}`);
  const execute = vi.fn((_run: ClaimedCognitionRun) =>
    Promise.resolve({ ...success, ok: false, continuation: true, deferredUntil: 100 }),
  );
  const drain = setup(execute, { limit: 1 });
  await drain.run();
  expect(execute).toHaveBeenCalledTimes(10);
  expect(new Set(execute.mock.calls.map((args) => (args[0] as ClaimedCognitionRun).id)).size).toBe(
    10,
  );
  await drain.run();
  expect(execute).toHaveBeenCalledTimes(20);
});

test.each(["budget", "disabled", "yield"] as const)(
  "rechecks %s before refilling",
  async (stop) => {
    for (const id of ["a", "b", "c"]) await enqueue(id);
    const work = controlled();
    let exhausted = false;
    let enabled = true;
    const drain = setup(work.execute, { exhausted: () => exhausted, enabled: () => enabled });
    const pending = drain.run();
    await vi.waitFor(() => expect(work.starts).toHaveLength(2));
    if (stop === "budget") exhausted = true;
    if (stop === "disabled") enabled = false;
    if (stop === "yield") drain.ctx.shouldYield = () => true;
    work.releases.get("a")!();
    work.releases.get("b")!();
    await pending;
    expect(work.starts).toEqual(["a", "b"]);
    expect(getCognitionRun(db, "c")?.attempts).toBe(0);
  },
);

test("fills vacant capacity when the planner enqueues after the first run started", async () => {
  await enqueue("held");
  const work = controlled();
  const drain = setup(work.execute, { limit: 3 });
  const pending = drain.run();
  await vi.waitFor(() => expect(work.starts).toEqual(["held"]));
  await enqueue("later-a");
  await enqueue("later-b");
  await vi.waitFor(() => expect(work.starts).toEqual(["held", "later-a", "later-b"]));
  expect(work.live()).toBe(3);
  expect(getCognitionRun(db, "held")?.attempts).toBe(1);
  for (const release of work.releases.values()) release();
  await pending;
  expect(work.live()).toBe(0);
});

test.each(["tool_iteration_cap", "partial_progress"] as const)(
  "continues a paid segment after %s on its frontier and rechecks the run budget",
  async (reason) => {
    await enqueue("segment");
    db.exec(
      "INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status) VALUES('batch-segment','source:done','done','{}',0,'offered'),('batch-segment','source:remaining','remaining','{}',0,'offered')",
    );
    const starts: string[] = [];
    const drain = setup(
      async (run) => {
        starts.push(run.id);
        db.exec("UPDATE knowledge_frontier SET status='unchanged' WHERE node_id='source:done'");
        return {
          ...success,
          ok: false,
          modelId: "scripted",
          usage: { promptTokens: 100, completionTokens: 20 },
          ...(reason === "partial_progress"
            ? { unfinishedMaintenance: true as const, errorMessage: "Remaining inputs" }
            : {
                failure: {
                  code: reason,
                  message: "Tool cap reached",
                  retryable: false,
                  backend: "scripted",
                  model: "scripted",
                },
              }),
        };
      },
      {
        exhausted: () =>
          Number(
            (
              db.prepare("SELECT COALESCE(SUM(runs),0) AS n FROM cognition_spend").get() as {
                n: number;
              }
            ).n,
          ) >= 1,
      },
    );
    await drain.run();
    expect(starts).toEqual(["segment"]);
    expect(getCognitionRun(db, "segment")).toMatchObject({
      status: "completed",
      payload: { handoffReason: reason },
    });
    const batch = db
      .prepare("SELECT run_id FROM knowledge_batches WHERE id='batch-segment'")
      .get() as { run_id: string };
    expect(batch.run_id).not.toBe("segment");
    expect(getCognitionRun(db, batch.run_id)).toMatchObject({
      status: "pending",
      attempts: 0,
      nextAttemptAt: 100,
    });
    expect(
      db.prepare("SELECT node_id,status FROM knowledge_frontier ORDER BY node_id").all(),
    ).toEqual([
      { node_id: "source:done", status: "unchanged" },
      { node_id: "source:remaining", status: "offered" },
    ]);
    expect(
      db
        .prepare("SELECT SUM(runs) AS runs,SUM(prompt_tokens) AS tokens FROM cognition_spend")
        .get(),
    ).toEqual({ runs: 1, tokens: 100 });
  },
);

test("a tool cap without settled frontier progress remains a terminal failure", async () => {
  await enqueue("stalled");
  const drain = setup(() =>
    Promise.resolve({
      ...success,
      ok: false,
      failure: {
        code: "tool_iteration_cap",
        message: "Tool cap reached",
        retryable: false,
        backend: "scripted",
        model: "scripted",
      },
    }),
  );
  await drain.run();
  expect(getCognitionRun(db, "stalled")?.status).toBe("failed");
  expect(db.prepare("SELECT COUNT(*) AS n FROM cognition_runs").get()).toEqual({ n: 1 });
});

test("continues a segment that reached its context budget and names the reason", async () => {
  await enqueue("full");
  db.exec(
    "INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status) VALUES('batch-full','source:done','done','{}',0,'offered'),('batch-full','source:remaining','remaining','{}',0,'offered')",
  );
  const starts: string[] = [];
  const drain = setup(async (run) => {
    starts.push(run.id);
    if (run.id === "full")
      db.exec("UPDATE knowledge_frontier SET status='unchanged' WHERE node_id='source:done'");
    return run.id === "full"
      ? {
          ...success,
          ok: false,
          modelId: "scripted",
          contextHandoff: "context_budget",
          usage: {
            promptTokens: 900,
            completionTokens: 20,
            context: { peakInputTokens: 130_000, lastInputTokens: 130_000 },
          },
          failure: {
            code: "context_budget",
            message: "Background run reached its context budget",
            retryable: false,
            backend: "scripted",
            model: "scripted",
          },
        }
      : success;
  });
  await drain.run();
  const successor = (
    db.prepare("SELECT run_id FROM knowledge_batches WHERE id='batch-full'").get() as {
      run_id: string;
    }
  ).run_id;
  expect(starts).toEqual(["full", successor]);
  expect(getCognitionRun(db, "full")).toMatchObject({
    status: "completed",
    payload: { handoffReason: "context_budget", continuedByRunId: successor },
    usage: { context: { peakInputTokens: 130_000 } },
  });
  expect(getCognitionRun(db, successor)?.payload).toMatchObject({ continuedFromRunId: "full" });
});

test("gives an overflowed segment a fresh context a bounded number of times", async () => {
  await enqueue("overflow");
  db.exec(
    "INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status) VALUES('batch-overflow','source:remaining','remaining','{}',0,'offered')",
  );
  const starts: string[] = [];
  const drain = setup(
    async (run) => {
      starts.push(run.id);
      return {
        ...success,
        ok: false,
        modelId: "scripted",
        contextHandoff: "context_window_exceeded",
        usage: { promptTokens: 400, completionTokens: 0 },
        failure: {
          code: "context_window_exceeded",
          message: "The conversation exceeded the model's context window.",
          retryable: false,
          backend: "scripted",
          model: "scripted",
        },
      };
    },
    { maxStalledHandoffs: 1 },
  );
  await drain.run();
  // One fresh-context retry without progress, then the ordinary terminal failure.
  expect(starts).toHaveLength(2);
  expect(getCognitionRun(db, "overflow")).toMatchObject({
    status: "completed",
    payload: { handoffReason: "context_window_exceeded" },
  });
  expect(getCognitionRun(db, starts[1]!)).toMatchObject({
    status: "failed",
    failureCode: "context_window_exceeded",
    payload: { stalledHandoffs: 1 },
  });
});

test("renews admission rounds behind a slow sibling without exceeding capacity", async () => {
  for (let i = 0; i < 20; i++) await enqueue(`work-${String(i).padStart(2, "0")}`);
  const work = controlled();
  const drain = setup(work.execute);
  const pending = drain.run();
  try {
    await vi.waitFor(() => expect(work.starts).toHaveLength(2));
    for (let i = 1; i < 19; i++) {
      work.releases.get(`work-${String(i).padStart(2, "0")}`)!();
      await vi.waitFor(() => expect(work.starts).toHaveLength(i + 2));
    }
    expect(work.live()).toBe(2);
    expect(work.peak()).toBe(2);
    expect(getCognitionRun(db, "work-00")?.attempts).toBe(1);
  } finally {
    drain.controller.abort();
    for (const release of work.releases.values()) release();
    await pending;
  }
  expect(work.live()).toBe(0);
});

test.each(["root", "daily", "digest"] as const)(
  "a newly due %s head stops renewed parallel admissions until siblings settle",
  async (mode) => {
    for (let i = 0; i < 12; i++) await enqueue(`work-${String(i).padStart(2, "0")}`);
    const work = controlled();
    const drain = setup(work.execute);
    const pending = drain.run();
    try {
      await vi.waitFor(() => expect(work.starts).toHaveLength(2));
      for (let i = 1; i < 8; i++) {
        work.releases.get(`work-${String(i).padStart(2, "0")}`)!();
        await vi.waitFor(() => expect(work.starts).toHaveLength(i + 2));
      }
      await enqueue("exclusive", mode);
      db.prepare("UPDATE cognition_runs SET next_attempt_at=0 WHERE id='exclusive'").run();
      const claims = vi.spyOn(gate, "claimDueCognitionRuns");
      work.releases.get("work-08")!();
      await vi.waitFor(() => expect(claims).toHaveBeenCalled());
      expect(work.starts).toHaveLength(9);
      expect(getCognitionRun(db, "exclusive")?.attempts).toBe(0);
      work.releases.get("work-00")!();
      await vi.waitFor(() => expect(work.starts.at(-1)).toBe("exclusive"));
      expect(work.live()).toBe(1);
      drain.controller.abort();
      work.releases.get("exclusive")!();
    } finally {
      drain.controller.abort();
      for (const release of work.releases.values()) release();
      await pending;
    }
    expect(work.live()).toBe(0);
    expect(getCognitionRun(db, "work-09")?.attempts).toBe(0);
  },
);

test.each(["abort", "yield"] as const)(
  "honors %s at a renewal boundary before admitting more work",
  async (stop) => {
    for (let i = 0; i < 8; i++) await enqueue(`run-${i}`);
    const execute = vi.fn(() => Promise.resolve(success));
    const drain = setup(execute, { limit: 1 });
    const claim = gate.claimDueCognitionRuns;
    let admissions = 0;
    vi.spyOn(gate, "claimDueCognitionRuns").mockImplementation(async (input) => {
      const runs = await claim(input);
      admissions += runs.length;
      if (admissions === 4)
        setImmediate(() => {
          if (stop === "abort") drain.controller.abort();
          else drain.ctx.shouldYield = () => true;
        });
      return runs;
    });
    await drain.run();
    expect(admissions).toBe(4);
    expect(execute).toHaveBeenCalledTimes(4);
    expect(getCognitionRun(db, "run-4")?.attempts).toBe(0);
  },
);

test("settles a completed batch head and refills while an independent sibling is held", async () => {
  await enqueue("held");
  const work = controlled();
  const drain = setup(async (run) => (run.id === "terminal" ? success : work.execute(run)));
  const pending = drain.run();
  try {
    await vi.waitFor(() => expect(work.starts).toEqual(["held"]));
    await enqueue("terminal", "root");
    db.exec("UPDATE knowledge_batches SET status='completed' WHERE id='batch-terminal'");
    db.exec("UPDATE cognition_runs SET next_attempt_at=0 WHERE id='terminal'");
    await enqueue("later");
    await vi.waitFor(() => expect(getCognitionRun(db, "terminal")?.status).toBe("completed"));
    await vi.waitFor(() => expect(work.starts).toEqual(["held", "later"]));
    expect(work.live()).toBe(2);
    expect(getCognitionRun(db, "held")?.attempts).toBe(1);
  } finally {
    drain.controller.abort();
    for (const release of work.releases.values()) release();
    await pending;
  }
});
