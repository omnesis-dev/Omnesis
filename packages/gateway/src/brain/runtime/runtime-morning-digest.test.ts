// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The morning run's runtime seams, zero-token: `preflight` settles a day
 * already sent and an empty packet without inference, runs the morning
 * recheck (decision model stubbed at the DecisionCapability seam) before
 * deciding whether there is anything to say, and defers when the horizon is
 * unreadable; `validateRun` fails a digest run that had inputs but never
 * sent; and only the digest run is handed `morning_brief_send`.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import {
  createLogger,
  type DecisionCapability,
  type TemporalItem,
  type ToolResult,
} from "@omnesis/core";
import { TemporalQueryService } from "../../enrichment/temporal/temporal-query-service.js";
import { readDailyBriefDetail } from "../observations/brief-detail.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { setLabFlag } from "../../lab/store.js";
import { directWriteGate } from "../../write-gate.js";
import { resolveBrainSettings } from "../config.js";
import {
  createObservation,
  getObservation,
  transitionObservation,
} from "../storage/observations.js";
import {
  listMorningBriefItems,
  morningBriefSent,
  replaceMorningBriefItems,
} from "../storage/morning-brief-items.js";
import { createOpenLoop } from "../storage/open-loops.js";
import { applyTaskCommand, autoApplyTaskChange, readTaskAuthorship } from "../storage/tasks.js";
import { cognitionSpendDay } from "../storage/spend.js";
import { DEFAULT_SALIENCE_THRESHOLDS } from "../observations/salience.js";
import { createCognitionRuntime, type CognitionRuntimeDeps } from "./runtime.js";
import type { MorningBriefConversationPort } from "../observations/morning-brief.js";
import type { ClaimedCognitionRun } from "../storage/types.js";
import type Database from "better-sqlite3";

type CreateScorer = NonNullable<CognitionRuntimeDeps["observations"]>["createScorer"];

const log = createLogger("test").child("runtime-morning-digest");
const NOW = Date.parse("2026-07-02T10:00:00.000Z");
const DAY = 86_400_000;
const TODAY = "2026-07-02";

let path: string;
let db: Database.Database;
let query: ReturnType<typeof vi.spyOn>;

let decide: Mock<(...args: any[]) => Promise<any>>;
let appended: Array<{ day: string; text: string; notify: boolean }>;

function temporalResult(items: TemporalItem[]) {
  return {
    type: "temporal.results" as const,
    window: {
      start: new Date(NOW).toISOString(),
      endExclusive: new Date(NOW + 3 * DAY).toISOString(),
      timeZone: "UTC",
    },
    items,
    summary: { anchored: items.length, spanning: 0 },
    coverage: { projectionSources: [], specialistSources: [], annotations: { selective: true } },
    truncated: false,
  };
}

const calendarItem: TemporalItem = {
  id: "proj_meeting",
  origin: "projection",
  start: new Date(NOW + DAY).toISOString(),
  endExclusive: new Date(NOW + DAY + 3_600_000).toISOString(),
  precision: "instant",
  allDay: false,
  label: "Quarterly planning review",
  kind: "appointment",
  modality: "scheduled",
  status: "active",
  projection: {
    sourceId: "calendar:test",
    slot: "calendar",
    projectedAt: new Date(NOW).toISOString(),
    revision: "r1",
  },
};

function scores(consequence: number, timing: number, alreadyKnown = 0) {
  return {
    model: "scripted-decision",
    answers: {
      consequence: { type: "score", score: consequence },
      timing: { type: "score", score: timing },
      already_known: { type: "score", score: alreadyKnown },
    },
    inputTokens: 0,
  };
}

function claimed(overrides: Partial<ClaimedCognitionRun>): ClaimedCognitionRun {
  const payload = overrides.payload ?? { digest: true, date: TODAY };
  return {
    id: "run_morning",
    kind: "daily",
    payload,
    payloadJson: JSON.stringify(payload),
    attempts: 1,
    ...overrides,
  };
}

const digestRun = () => claimed({});
const sourceDailyRun = () =>
  claimed({ id: "run_source", payload: { sourceId: "gmail-test", fromMs: 1, toMs: 2 } });

function runtime(
  opts: {
    observations?: boolean;
    createScorer?: CreateScorer;
    port?: MorningBriefConversationPort | null;
    excludedSources?: string[];
  } = {},
) {
  const writeGate = directWriteGate(db);
  const decision: DecisionCapability = {
    modelId: "scripted-decision",
    decide: (...args) => decide(...args),
    dispose() {},
  };
  const port: MorningBriefConversationPort | null =
    opts.port === undefined
      ? {
          publishedMorningBriefs: async () => new Map(),
          appendMorningBrief: async (input) => {
            await input.prepare?.({
              conversationId: "conv_morning",
              messageId: `msg_${appended.length + 1}`,
            });
            await input.checkCalendar?.();
            appended.push({ day: input.day, text: input.text, notify: input.notify });
            return { conversationId: "conv_morning", messageId: `msg_${appended.length}` };
          },
        }
      : opts.port;
  const observations: CognitionRuntimeDeps["observations"] = {
    recheck: {
      writes: writeGate,
      getDecision: () => decision,
      recordSpend: async () => {},
      thresholds: () => DEFAULT_SALIENCE_THRESHOLDS,
    },
    createScorer: opts.createScorer ?? (() => async () => ({ scores: null, wouldPushAt: null })),
    sender: {
      getPort: () => port,
      prepare: (input, now) => writeGate.prepareMorningDelivery(input, now),
      markSent: (input, now) => writeGate.markMorningBriefSent(input, now),
      getPushEnabled: () => true,
    },
  };
  return createCognitionRuntime({
    db,
    writeGate,
    searchPipeline: {} as unknown as CognitionRuntimeDeps["searchPipeline"],
    syncStatus: { get: () => undefined } as unknown as CognitionRuntimeDeps["syncStatus"],
    analyticsDb: {} as unknown as CognitionRuntimeDeps["analyticsDb"],
    getSettings: () => resolveBrainSettings({ excludedSources: opts.excludedSources ?? [] }),
    ...(opts.observations === false ? {} : { observations }),
    clock: () => NOW,
    log,
  });
}

function sendTool(rt: Awaited<ReturnType<typeof runtime>>, run: ClaimedCognitionRun) {
  return rt.buildTools(run).find((t) => t.name === "morning_brief_send");
}

async function send(rt: Awaited<ReturnType<typeof runtime>>, args: unknown): Promise<ToolResult> {
  const tool = sendTool(rt, digestRun());
  if (!tool) throw new Error("morning_brief_send missing");
  return tool.invoke(args, { sessionId: "S", messageId: "M" });
}

beforeEach(() => {
  path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  appended = [];
  decide = vi.fn(async () => scores(3, 2));
  query = vi
    .spyOn(TemporalQueryService.prototype, "query")
    .mockResolvedValue(temporalResult([]) as never);
});
afterEach(() => {
  vi.unstubAllEnvs();
  query.mockRestore();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});

test("only background observation scoring receives live Brain exclusions", async () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "tasks", true);
  const excludedSources = ["open-loops"];
  const createScorer = vi.fn<CreateScorer>(() => async () => ({ scores: null, wouldPushAt: null }));
  const rt = await runtime({ excludedSources, createScorer });
  rt.buildTools(sourceDailyRun());
  rt.buildOwnTools("interactive");
  const background = createScorer.mock.calls[0]![1];
  expect(background?.excludesSource("open-loops")).toBe(true);
  expect(createScorer).toHaveBeenCalledWith("interactive", undefined);
  excludedSources.length = 0;
  expect(background?.excludesSource("open-loops")).toBe(false);
});

describe("digest preflight", () => {
  test("a non-digest run continues without reading the horizon", async () => {
    const rt = await runtime();
    expect(await rt.preflight!(sourceDailyRun())).toBe("continue");
    expect(await rt.preflight!(claimed({ kind: "feedback", payload: {} }))).toBe("continue");
    expect(query).not.toHaveBeenCalled();
  });

  test("a day already sent completes without reading anything or asking the model", async () => {
    createObservation(db, { id: "obs_1", createdByRun: "r", summary: "Pending." }, NOW - DAY);
    const rt = await runtime();
    expect((await send(rt, { text: "Good morning." })).kind).toBe("structured");
    query.mockClear();
    decide.mockClear();
    expect(await rt.preflight!(digestRun())).toBe("complete");
    expect(query).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });

  test("nothing to say completes with no message", async () => {
    const rt = await runtime();
    expect(await rt.preflight!(digestRun())).toBe("complete");
    expect(appended).toEqual([]);
    expect(morningBriefSent(db, TODAY)).toBe(false);
  });

  test.each(["failure", "cancellation", "revision"])(
    "reuses the preflight horizon but blocks a stale send after %s",
    async (mode) => {
      query.mockResolvedValue(temporalResult([calendarItem]) as never);
      const rt = await runtime();
      const run = digestRun();
      expect(await rt.preflight!(run)).toBe("continue");
      if (mode === "failure") query.mockRejectedValue(new Error("offline"));
      else
        query.mockResolvedValue(
          temporalResult(
            mode === "cancellation"
              ? []
              : [{ ...calendarItem, projection: { ...calendarItem.projection!, revision: "r2" } }],
          ) as never,
        );
      expect(await rt.promptBuilder(run)).toContain(calendarItem.label);
      expect(query).toHaveBeenCalledTimes(1);
      expect(
        await sendTool(rt, run)!.invoke(
          { text: "Meeting tomorrow." },
          { sessionId: "S", messageId: "M" },
        ),
      ).toMatchObject({ kind: "error", code: "stale_horizon" });
      expect(appended).toHaveLength(0);
      expect(morningBriefSent(db, TODAY)).toBe(false);
    },
  );

  test.each(["cancellation", "revision", "failure"])(
    "rechecks a projection without a document after a %s while waiting for the conversation",
    async (change) => {
      query.mockResolvedValue(temporalResult([calendarItem]) as never);
      const revised = {
        ...calendarItem,
        label: "Rescheduled review",
        projection: { ...calendarItem.projection!, revision: "r2" },
      };
      let attempts = 0;
      const rt = await runtime({
        port: {
          publishedMorningBriefs: async () => new Map(),
          async appendMorningBrief(input) {
            const ids = { conversationId: "morning", messageId: `msg_${++attempts}` };
            if (attempts === 1) {
              if (change === "failure") query.mockRejectedValue(new Error("offline"));
              else
                query.mockResolvedValue(
                  temporalResult(change === "cancellation" ? [] : [revised]) as never,
                );
            }
            await input.prepare?.(ids);
            await input.checkCalendar?.();
            input.assertCurrent?.();
            appended.push(input);
            return ids;
          },
        },
      });
      const run = digestRun();
      const ctx = { sessionId: "S", messageId: "M" };
      expect(await rt.preflight!(run)).toBe("continue");
      expect(await rt.promptBuilder(run)).toContain(calendarItem.label);
      expect(await sendTool(rt, run)!.invoke({ text: "Meeting tomorrow." }, ctx)).toMatchObject({
        kind: "error",
        code: "stale_horizon",
      });
      expect(attempts).toBe(1);
      expect(appended).toEqual([]);
      expect(morningBriefSent(db, TODAY)).toBe(false);

      const retry = digestRun();
      if (change === "cancellation") {
        expect(await rt.preflight!(retry)).toBe("complete");
        expect(morningBriefSent(db, TODAY)).toBe(false);
        expect(appended).toEqual([]);
        return;
      }
      query.mockResolvedValue(temporalResult([revised]) as never);
      expect(await rt.preflight!(retry)).toBe("continue");
      expect(await rt.promptBuilder(retry)).toContain(revised.label);
      expect(await sendTool(rt, retry)!.invoke({ text: revised.label }, ctx)).toMatchObject({
        kind: "structured",
      });
      expect(appended.map((item) => item.text)).toEqual([revised.label]);
      expect(morningBriefSent(db, TODAY)).toBe(true);
    },
  );

  test("an unreadable horizon defers without inference", async () => {
    createObservation(db, { id: "obs_1", createdByRun: "r", summary: "Pending." }, NOW - DAY);
    query.mockRejectedValue(new Error("temporal store unavailable"));
    const rt = await runtime();
    expect(await rt.preflight!(digestRun())).toBe("defer");
    expect(decide).not.toHaveBeenCalled();
  });

  test("with no conversation to write into, the run waits without reading or asking", async () => {
    createObservation(db, { id: "obs_1", createdByRun: "r", summary: "Pending." }, NOW - DAY);
    const rt = await runtime({ port: null });
    expect(await rt.preflight!(digestRun())).toBe("defer");
    expect(query).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });

  test("a calendar horizon alone is enough to continue", async () => {
    query.mockResolvedValue(temporalResult([calendarItem]) as never);
    const rt = await runtime();
    expect(await rt.preflight!(digestRun())).toBe("continue");
  });

  test("an undo during composition blocks an automatic completion even with no active tasks", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "tasks", true);
    query.mockResolvedValue(temporalResult([calendarItem]) as never);
    const origin = { surface: "tasks", runId: "user:tasks" } as const;
    const task = { id: "parcel", title: "Collect the parcel", origin: "user" } as const;
    expect(applyTaskCommand(db, { ...origin, kind: "create", ...task }, NOW).ok).toBe(true);
    const completion = autoApplyTaskChange(
      db,
      task.id,
      {
        kind: "complete",
        reason: "The locker confirmed collection.",
        evidence: [],
        runId: "run_complete",
        basedOnSeq: readTaskAuthorship(db, task.id).latestEventSeq,
      },
      NOW,
    );
    if (!completion.applied) throw new Error(completion.reason);
    const rt = await runtime();
    const run = digestRun();
    expect(await rt.preflight!(run)).toBe("continue");
    const prompt = await rt.promptBuilder(run);
    expect(prompt).toContain("Marked done: Collect the parcel");
    expect(prompt).not.toContain("[parcel]");
    const tool = sendTool(rt, run)!;
    expect(applyTaskCommand(db, { ...origin, kind: "undo", seq: completion.seq }, NOW).ok).toBe(
      true,
    );
    expect(
      await tool.invoke({ text: "The parcel was collected." }, { sessionId: "S", messageId: "M" }),
    ).toMatchObject({ kind: "error", code: "stale_brief" });
    expect(appended).toEqual([]);
    expect(morningBriefSent(db, TODAY)).toBe(false);
    const retry = digestRun();
    expect(await rt.preflight!(retry)).toBe("continue");
    expect(await rt.promptBuilder(retry)).not.toContain("Marked done");
    expect(
      await sendTool(rt, retry)!.invoke(
        { text: "Planning review tomorrow." },
        { sessionId: "S", messageId: "M" },
      ),
    ).toMatchObject({ kind: "structured" });
  });

  test("suggestion visibility controls preflight and acceptance changes its status", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "tasks", true);
    createOpenLoop(
      db,
      {
        id: "loop_due",
        createdByRun: "r",
        title: "Renew the parking permit",
        confidence: 0.8,
        importance: 0.5,
        deadline: cognitionSpendDay(NOW),
      },
      NOW - 20 * DAY,
    );
    const rt = await runtime();
    const run = digestRun();
    expect(await rt.preflight!(run)).toBe("continue");
    expect(await rt.promptBuilder(run)).toContain('parking permit" (open, suggestion');
    const origin = { surface: "tasks", runId: "user:tasks", id: "loop_due" } as const;
    expect(applyTaskCommand(db, { ...origin, kind: "ignore" }, NOW).ok).toBe(true);
    // The owner ignored the only deadline after composition started.
    expect(
      await sendTool(rt, run)!.invoke(
        { text: "Check the parking permit." },
        { sessionId: "S", messageId: "M" },
      ),
    ).toMatchObject({ kind: "error", code: "stale_brief" });
    expect(appended).toEqual([]);
    expect(await rt.preflight!(digestRun())).toBe("complete");
    expect(await rt.validateRun!(digestRun())).toBeNull();
    expect(await rt.promptBuilder(digestRun())).toContain("Finish without sending anything");
    expect(applyTaskCommand(db, { ...origin, kind: "accept" }, NOW).ok).toBe(true);
    expect(await rt.preflight!(digestRun())).toBe("continue");
    expect(await rt.promptBuilder(digestRun())).toContain('parking permit" (open, owned task');
    const excluded = await runtime({ excludedSources: ["open-loops"] });
    expect(await excluded.preflight!(digestRun())).toBe("complete");
    setLabFlag(db, "tasks", false);
    expect(await rt.preflight!(digestRun())).toBe("complete");
  });

  test("the recheck ranks shippable observations into today's list and continues", async () => {
    createObservation(db, { id: "obs_low", createdByRun: "r", summary: "Lower." }, NOW - 2 * DAY);
    createObservation(db, { id: "obs_high", createdByRun: "r", summary: "Higher." }, NOW - DAY);
    decide.mockImplementation(async (request: { state: { observation: string } }) =>
      request.state.observation === "Higher." ? scores(4, 3) : scores(2, 1),
    );
    const rt = await runtime();
    expect(await rt.preflight!(digestRun())).toBe("continue");
    expect(decide).toHaveBeenCalledTimes(2);
    expect(listMorningBriefItems(db, TODAY).map((i) => i.observationId)).toEqual([
      "obs_high",
      "obs_low",
    ]);
  });

  test("shutdown during a salience decision stops the recheck before the next item", async () => {
    for (const id of ["first", "second"])
      createObservation(db, { id, createdByRun: "r", summary: id }, NOW - DAY);
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    decide.mockImplementationOnce(async (_request, { signal }: { signal: AbortSignal }) => {
      received = signal;
      controller.abort(new Error("shutting down"));
      return scores(4, 3);
    });
    const rt = await runtime();
    await expect(rt.preflight!(digestRun(), controller.signal)).rejects.toThrow("shutting down");
    expect(received?.aborted).toBe(true);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(listMorningBriefItems(db, TODAY)).toEqual([]);
  });

  test.each(["Tasks", "source"])(
    "a change to %s access invalidates a pending observation ranking",
    async (change) => {
      vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
      setLabFlag(db, "tasks", true);
      createOpenLoop(
        db,
        {
          id: "coating",
          createdByRun: "seed",
          title: "Choose a finish",
          confidence: 1,
          importance: 1,
        },
        NOW - DAY,
      );
      createObservation(
        db,
        {
          id: "pending",
          createdByRun: "seed",
          summary: "Choose the matte finish",
          relatedLoopIds: ["coating"],
        },
        NOW - DAY,
      );
      query.mockResolvedValue(temporalResult([calendarItem]) as never);
      const excludedSources: string[] = [];
      const rt = await runtime({ excludedSources });
      const run = digestRun();
      expect(await rt.preflight!(run)).toBe("continue");
      expect(listMorningBriefItems(db, TODAY).map((r) => r.observationId)).toEqual(["pending"]);
      if (change === "Tasks") setLabFlag(db, "tasks", false);
      else excludedSources.push("open-loops");
      await expect(rt.promptBuilder(run)).rejects.toThrow("scope changed");
      expect(getObservation(db, "pending")?.state).toBe("live");
      expect(morningBriefSent(db, TODAY)).toBe(false);
      const retry = digestRun();
      expect(await rt.preflight!(retry)).toBe("continue");
      expect(await rt.promptBuilder(retry)).not.toContain("Choose the matte finish");
      expect(
        await sendTool(rt, retry)!.invoke(
          { text: "Review tomorrow." },
          { sessionId: "S", messageId: "M" },
        ),
      ).toMatchObject({ kind: "structured" });
      expect(getObservation(db, "pending")?.state).toBe("live");
    },
  );

  test("an excluded task source keeps linked observations out of scoring and composition", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "tasks", true);
    createOpenLoop(
      db,
      { id: "loop", createdByRun: "seed", title: "Paint the door", confidence: 1, importance: 1 },
      NOW - DAY,
    );
    createObservation(
      db,
      { id: "linked", createdByRun: "seed", summary: "The door is dry", relatedLoopIds: ["loop"] },
      NOW - DAY,
    );
    const rt = await runtime({ excludedSources: ["open-loops"] });
    const run = digestRun();
    expect(await rt.preflight!(run)).toBe("complete");
    expect(decide).not.toHaveBeenCalled();
    expect(listMorningBriefItems(db, TODAY)).toEqual([]);
    expect(await rt.promptBuilder(run)).not.toContain("The door is dry");
    expect(getObservation(db, "linked")?.state).toBe("live");
  });

  test("observations the recheck holds back are not a reason to send", async () => {
    createObservation(db, { id: "obs_meh", createdByRun: "r", summary: "Trivia." }, NOW - DAY);
    decide.mockResolvedValue(scores(0, 0));
    const rt = await runtime();
    expect(await rt.preflight!(digestRun())).toBe("complete");
    expect(getObservation(db, "obs_meh")?.state).toBe("held");
    expect(listMorningBriefItems(db, TODAY)).toEqual([]);
  });

  test("without the observation pipeline an open observation is not ranked", async () => {
    createObservation(db, { id: "obs_1", createdByRun: "r", summary: "Pending." }, NOW - DAY);
    const rt = await runtime({ observations: false });
    expect(await rt.preflight!(digestRun())).toBe("complete");
    expect(decide).not.toHaveBeenCalled();
  });
});

describe("digest validateRun", () => {
  test("a run with inputs that did not send fails with an instruction to send", async () => {
    query.mockResolvedValue(temporalResult([calendarItem]) as never);
    const rt = await runtime();
    expect(await rt.validateRun!(digestRun())).toContain("morning_brief_send");
  });

  test("passes once the brief is sent", async () => {
    query.mockResolvedValue(temporalResult([calendarItem]) as never);
    const rt = await runtime();
    await send(rt, { text: "Planning review tomorrow." });
    expect(await rt.validateRun!(digestRun())).toBeNull();
  });

  test("passes a run that had nothing to say", async () => {
    const rt = await runtime();
    expect(await rt.validateRun!(digestRun())).toBeNull();
  });

  test("never judges non-digest runs or runtimes without the observation pipeline", async () => {
    query.mockResolvedValue(temporalResult([calendarItem]) as never);
    expect(await (await runtime()).validateRun!(sourceDailyRun())).toBeNull();
    expect(await (await runtime({ observations: false })).validateRun!(digestRun())).toBeNull();
  });
});

describe("morning_brief_send in the toolset", () => {
  test("only the digest run with the observation pipeline gets the tool", async () => {
    const rt = await runtime();
    expect(sendTool(rt, digestRun())).toBeDefined();
    expect(sendTool(rt, sourceDailyRun())).toBeUndefined();
    expect(sendTool(await runtime({ observations: false }), digestRun())).toBeUndefined();
  });

  test("sends once, ships the ranked items, and refuses a second send", async () => {
    createObservation(db, { id: "obs_a", createdByRun: "r", summary: "Ship me." }, NOW - DAY);
    decide.mockResolvedValue(scores(3, 2));
    const rt = await runtime();
    expect(await rt.preflight!(digestRun())).toBe("continue");
    const first = await send(rt, { text: "One thing today." });
    expect(first).toMatchObject({
      kind: "structured",
      resultType: "morning_brief.sent",
      data: { conversationId: "conv_morning", shippedObservations: 1 },
    });
    expect(appended).toEqual([{ day: TODAY, text: "One thing today.", notify: true }]);
    expect(getObservation(db, "obs_a")).toMatchObject({
      state: "shipped",
      shippedMessageId: "msg_1",
    });
    const second = await send(rt, { text: "Again." });
    expect(second).toMatchObject({ kind: "error", code: "already_sent" });
    expect(appended).toHaveLength(1);
  });

  test("an unavailable conversation is an error and records nothing", async () => {
    const rt = await runtime({ port: null });
    const result = await send(rt, { text: "Hello." });
    expect(result).toMatchObject({ kind: "error", code: "conversation_unavailable" });
    expect(morningBriefSent(db, TODAY)).toBe(false);
  });
});

describe("morning brief reference authority", () => {
  function insertReference(id: string, sourceId = "files:fiction") {
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
      source_created_at, source_updated_at, ingested_at, updated_at)
      VALUES (?, 'p', ?, ?, 'Project schedule', 'The workshop starts tomorrow.', 'h', '2026-07-01', '2026-07-01', '2026-07-01', '2026-07-01')`,
    ).run(id, sourceId, id);
  }

  test("an edit between ranking and prompt construction stops composition", async () => {
    insertReference("schedule");
    createObservation(
      db,
      { id: "obs_1", createdByRun: "r", summary: "Workshop.", citations: ["schedule"] },
      NOW,
    );
    const rt = await runtime();
    const run = digestRun();
    expect(await rt.preflight!(run)).toBe("continue");
    db.prepare("UPDATE documents SET title='Cancelled' WHERE id='schedule'").run();
    await expect(rt.promptBuilder(run)).rejects.toThrow("Observations changed");
  });

  test.each(["correction", "removal", "withdrawal", "replacement"])(
    "a ranked observation's %s during composition holds back the whole draft",
    async (change) => {
      insertReference("schedule");
      const summary = "The workshop starts tomorrow.";
      createObservation(
        db,
        {
          id: "obs_workshop",
          createdByRun: "r",
          summary,
          citations: ["schedule"],
          claims: [{ docId: "schedule", quote: summary, verification: "unverified" }],
        },
        NOW - DAY,
      );
      createObservation(db, { id: "obs_other", createdByRun: "r", summary: "Other." }, NOW);
      const rt = await runtime();
      const run = digestRun();
      expect(await rt.preflight!(run)).toBe("continue");
      expect(await rt.promptBuilder(run)).toContain(summary);
      if (change === "correction")
        db.prepare(
          "UPDATE documents SET content=content||' Correction: cancelled.', content_hash='new' WHERE id='schedule'",
        ).run();
      if (change === "removal")
        db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES('files:fiction',?)").run(NOW);
      if (change === "withdrawal")
        transitionObservation(db, "obs_workshop", { state: "dropped", reason: "withdrawn" }, NOW);
      if (change === "replacement") replaceMorningBriefItems(db, TODAY, run.id, ["obs_other"]);
      expect(
        await sendTool(rt, run)!.invoke(
          { text: summary, omittedObservationIds: ["obs_other"] },
          { sessionId: "S", messageId: "M" },
        ),
      ).toMatchObject({
        kind: "error",
        code: change === "removal" ? "stale_horizon" : "stale_brief",
      });
      expect(appended).toEqual([]);
      expect(morningBriefSent(db, TODAY)).toBe(false);
      expect(getObservation(db, "obs_other")?.state).toBe("live");
      if (change !== "correction") return;
      const retry = digestRun();
      expect(await rt.preflight!(retry)).toBe("continue");
      expect(await rt.promptBuilder(retry)).not.toContain(summary);
      expect(
        await sendTool(rt, retry)!.invoke({ text: "Other." }, { sessionId: "S", messageId: "M" }),
      ).toMatchObject({ kind: "structured" });
      expect(appended.map((item) => item.text)).toEqual(["Other."]);
    },
  );

  test.each(["document", "source"])(
    "discards the preflight snapshot when its %s is removed",
    async (kind) => {
      insertReference("calendar_doc", "calendar:fiction");
      query.mockResolvedValueOnce(
        temporalResult([
          {
            ...calendarItem,
            projection: {
              ...calendarItem.projection!,
              sourceId: "calendar:fiction",
              documentId: "calendar_doc",
            },
          },
        ]) as never,
      );
      const rt = await runtime();
      const run = digestRun();
      expect(await rt.preflight!(run)).toBe("continue");
      if (kind === "document") db.prepare("DELETE FROM documents WHERE id=?").run("calendar_doc");
      else
        db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES(?,?)").run(
          "calendar:fiction",
          NOW,
        );
      query.mockResolvedValue(temporalResult([]) as never);
      const prompt = await rt.promptBuilder(run);
      expect(prompt).not.toContain(calendarItem.label);
      expect(prompt).not.toContain("calendar_doc");
      expect(query).toHaveBeenCalledTimes(2);
    },
  );

  test("a deletion during the calendar read defers before any prompt is built", async () => {
    insertReference("calendar_doc", "calendar:fiction");
    query.mockImplementationOnce(async () => {
      db.prepare("DELETE FROM documents WHERE id=?").run("calendar_doc");
      return temporalResult([
        {
          ...calendarItem,
          projection: {
            ...calendarItem.projection!,
            sourceId: "calendar:fiction",
            documentId: "calendar_doc",
          },
        },
      ]) as never;
    });
    const rt = await runtime();
    expect(await rt.preflight!(digestRun())).toBe("defer");
    expect(decide).not.toHaveBeenCalled();
  });

  test("source-owned horizon documents can be attached even with no observations", async () => {
    insertReference("calendar_doc", "calendar:fiction");
    query.mockResolvedValue(
      temporalResult([
        {
          ...calendarItem,
          projection: {
            ...calendarItem.projection!,
            sourceId: "calendar:fiction",
            documentId: "calendar_doc",
          },
        },
      ]) as never,
    );
    const rt = await runtime();
    const run = digestRun();
    const tool = sendTool(rt, run)!;
    expect(await rt.promptBuilder(run)).toContain("referenceDocumentIds");
    expect(
      await tool.invoke(
        { text: "A workshop tomorrow.", referenceDocumentIds: ["calendar_doc"] },
        { sessionId: "S", messageId: "M" },
      ),
    ).toMatchObject({ kind: "structured" });
    expect(
      readDailyBriefDetail(db, { day: TODAY, messageId: "msg_1" }).references?.map((r) => r.id),
    ).toEqual(["calendar_doc"]);
  });

  test.each(["correct", "remove", "exclude", "uncited", "fetch"])(
    "stops a changed %s original at the conversation write, even without ranked items",
    async (change) => {
      const id = "program";
      insertReference(id);
      if (change !== "fetch")
        query.mockResolvedValue(
          temporalResult([
            {
              ...calendarItem,
              projection: {
                ...calendarItem.projection!,
                sourceId: "files:fiction",
                documentId: id,
              },
            },
          ]) as never,
        );
      const excludedSources: string[] = [];
      let waited = false;
      const rt = await runtime({
        excludedSources,
        port: {
          publishedMorningBriefs: async () => new Map(),
          async appendMorningBrief(input) {
            waited = true;
            if (change === "exclude") excludedSources.push("files");
            else if (change === "remove") db.prepare("DELETE FROM documents WHERE id=?").run(id);
            else db.prepare("UPDATE documents SET title='Moved' WHERE id=?").run(id);
            input.assertCurrent?.();
            appended.push(input);
            return { conversationId: "morning", messageId: "wrong" };
          },
        },
      });
      const run = digestRun();
      await rt.promptBuilder(run);
      const tools = rt.buildTools(run);
      const ctx = { sessionId: "S", messageId: "M" };
      if (change === "fetch")
        await tools
          .find((tool) => tool.name === "fetch_many")!
          .invoke({ documents: [{ documentId: id }] }, ctx);
      const result = await tools
        .find((tool) => tool.name === "morning_brief_send")!
        .invoke(
          {
            text: "Workshop tomorrow.",
            ...(change === "uncited" ? {} : { referenceDocumentIds: [id] }),
          },
          ctx,
        );
      expect(waited).toBe(true);
      expect(result).toMatchObject({ kind: "error", code: "stale_brief" });
      expect(appended).toEqual([]);
      expect(morningBriefSent(db, TODAY)).toBe(false);
    },
  );

  test("a page beyond the end cannot supply a morning reference, but a real excerpt can", async () => {
    const id = "programme";
    insertReference(id);
    const tools = (await runtime()).buildTools(digestRun());
    const ctx = { sessionId: "S", messageId: "M" };
    const read = (contentOffset: number) =>
      tools
        .find((tool) => tool.name === "fetch_many")!
        .invoke({ documents: [{ documentId: id, contentOffset, maxContentChars: 8 }] }, ctx);
    const send = () =>
      tools
        .find((tool) => tool.name === "morning_brief_send")!
        .invoke({ text: "Workshop.", referenceDocumentIds: [id] }, ctx);
    expect(await read(900)).toMatchObject({
      items: [{ document: { content: "", contentRange: { endOfDocument: true } } }],
    });
    expect(await send()).toMatchObject({ kind: "error", code: "invalid_references" });
    expect(appended).toEqual([]);
    expect(await read(4)).toMatchObject({ items: [{ document: { content: "workshop" } }] });
    expect(await send()).toMatchObject({ kind: "structured" });
  });

  test("a delivery callback cannot bless a revision it never fetched", async () => {
    const id = "reschedule";
    insertReference(id);
    const tools = (await runtime()).buildTools(digestRun());
    const staged: Array<() => void> = [];
    const ctx = { sessionId: "S", messageId: "M" };
    const fetch = tools.find((t) => t.name === "fetch_many")!;
    await fetch.invoke(
      { documents: [{ documentId: id }] },
      {
        ...ctx,
        deliverDocumentRead(_id, commit) {
          staged.push(commit);
        },
      },
    );
    expect(staged.length).toBeGreaterThan(0);
    db.prepare("UPDATE documents SET title='Moved' WHERE id=?").run(id);
    for (const commit of staged) commit();
    const send = () =>
      tools
        .find((t) => t.name === "morning_brief_send")!
        .invoke({ text: "Schedule.", referenceDocumentIds: [id] }, ctx);
    expect(await send()).toMatchObject({ kind: "error", code: "invalid_references" });
    expect(appended).toEqual([]);
    await fetch.invoke({ documents: [{ documentId: id }] }, ctx);
    expect(await send()).toMatchObject({ kind: "structured" });
  });

  test("a successful fetch permits an email reference but an unread record does not", async () => {
    insertReference("email_doc", "gmail:fiction");
    const rt = await runtime();
    const run = digestRun();
    const tools = rt.buildTools(run);
    const sender = tools.find((t) => t.name === "morning_brief_send")!;
    const args = { text: "The workshop starts tomorrow.", referenceDocumentIds: ["email_doc"] };
    const context = { sessionId: "S", messageId: "M" };
    expect(await sender.invoke(args, context)).toMatchObject({
      kind: "error",
      code: "invalid_references",
    });
    expect(
      await tools
        .find((t) => t.name === "fetch_many")!
        .invoke({ documents: [{ documentId: "email_doc" }] }, context),
    ).toMatchObject({ kind: "document.batch", items: [{ kind: "document" }] });
    expect(await sender.invoke(args, context)).toMatchObject({ kind: "structured" });
    expect(
      readDailyBriefDetail(db, { day: TODAY, messageId: "msg_1" }).references?.[0]?.sourceType,
    ).toBe("gmail");
  });

  test("a dropped fetch position does not authorize a morning brief reference", async () => {
    insertReference("shown");
    insertReference("omitted");
    const tools = (await runtime()).buildTools(digestRun());
    const sender = tools.find((t) => t.name === "morning_brief_send")!;
    const fetchMany = tools.find((t) => t.name === "fetch_many")!;
    const context = { sessionId: "S", messageId: "M" };
    const staged: Array<() => void> = [];
    const result = await fetchMany.invoke(
      { documents: [{ documentId: "shown", maxContentChars: 10 }, { documentId: "omitted" }] },
      {
        ...context,
        deliverDocumentRead(id, commit, index) {
          if (id === "shown" && index === 0) staged.push(commit);
        },
      },
    );
    expect(result).toMatchObject({
      kind: "document.batch",
      items: [{ document: { contentRange: { truncated: true } } }, { kind: "document" }],
    });
    const send = (id: string) =>
      sender.invoke({ text: "Workshop.", referenceDocumentIds: [id] }, context);
    expect(await send("shown")).toMatchObject({ kind: "error", code: "invalid_references" });
    for (const commit of staged) commit();
    expect(await send("omitted")).toMatchObject({ kind: "error", code: "invalid_references" });
    expect(appended).toEqual([]);
    expect(await send("shown")).toMatchObject({ kind: "structured" });
  });

  test("excluded horizon evidence cannot be attached", async () => {
    insertReference("excluded_doc", "files:fiction");
    query.mockResolvedValue(
      temporalResult([
        {
          ...calendarItem,
          projection: {
            ...calendarItem.projection!,
            sourceId: "files:fiction",
            documentId: "excluded_doc",
          },
        },
      ]) as never,
    );
    const rt = await runtime({ excludedSources: ["files"] });
    const run = digestRun();
    const tool = sendTool(rt, run)!;
    await rt.promptBuilder(run);
    expect(
      await tool.invoke(
        { text: "Brief.", referenceDocumentIds: ["excluded_doc"] },
        { sessionId: "S", messageId: "M" },
      ),
    ).toMatchObject({ kind: "error", code: "excluded_source" });
    expect(appended).toEqual([]);
  });
});
