// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { createLogger, type AgentEvent, type ToolResult } from "@omnesis/core";
import {
  CognitionRunDriver,
  cognitionRequestHeaders,
  contextHandoffThreshold,
  defaultCognitionPrompt,
  type CognitionRunDriverDeps,
} from "./run-driver.js";
import { knowledgeFrontierPreflight } from "./knowledge/engine-frontier.js";
import {
  KNOWLEDGE_REFERENCE_BATCH_BYTES,
  readKnowledgeReferenceBatch,
} from "./knowledge/reference-batch.js";
import { KnowledgeStorageError } from "./knowledge/types.js";
import { FsCognitionTranscriptStore } from "./transcripts.js";
import type { ChatBackend, TurnInput } from "@omnesis/agent";
import type { ClaimedCognitionRun } from "./storage/types.js";

const log = createLogger("test").child("run-driver");

/**
 * A zero-token scripted backend: emits a fixed event script per turn,
 * echoing the session/message ids the session allocated. Also records
 * the prompts it was sent so tests can assert on the run envelope.
 */
function scriptedBackend(
  script: (input: TurnInput) => AgentEvent[],
  prompts: string[] = [],
): ChatBackend {
  return {
    name: "scripted",
    model: "scripted-model",
    // eslint-disable-next-line @typescript-eslint/require-await
    async *runTurn(input: TurnInput): AsyncIterable<AgentEvent> {
      prompts.push(input.userMessage);
      for (const event of script(input)) yield event;
    },
  };
}

function happyScript(text: string, usage?: { inputTokens: number; outputTokens: number }) {
  return (input: TurnInput): AgentEvent[] => [
    {
      type: "agent.message.start",
      payload: { sessionId: input.sessionId, messageId: input.messageId, role: "assistant" },
    },
    {
      type: "agent.text.delta",
      payload: { sessionId: input.sessionId, messageId: input.messageId, delta: text },
    },
    {
      type: "agent.message.end",
      payload: {
        sessionId: input.sessionId,
        messageId: input.messageId,
        stopReason: "end_turn",
        ...(usage ? { usage } : {}),
      },
    },
  ];
}

function claimed(overrides: Partial<ClaimedCognitionRun> = {}): ClaimedCognitionRun {
  return { id: "run_1", kind: "data", payload: { docId: "doc_a" }, attempts: 1, ...overrides };
}

describe("CognitionRunDriver", () => {
  let dir: string;
  let transcripts: FsCognitionTranscriptStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-run-driver-"));
    transcripts = new FsCognitionTranscriptStore(join(dir, "t"));
  });
  afterEach(async () => {
    await transcripts.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function makeDriver(overrides: Partial<CognitionRunDriverDeps>): CognitionRunDriver {
    return new CognitionRunDriver({
      resolveBackend: () => scriptedBackend(happyScript("ok")),
      transcripts,
      log,
      clock: () => 5000,
      ...overrides,
    });
  }

  test.each([true, false])(
    "a time-overlap verdict counts only after the final tool (after=%s)",
    async (after) => {
      const ack = "time-overlap ta_a ta_b unrelated";
      const backend = scriptedBackend((input) => {
        const ids = { sessionId: input.sessionId, messageId: input.messageId };
        const [start, prelude, end] = happyScript(after ? "Checking the calendars." : ack)(input);
        return [
          start!,
          prelude!,
          {
            type: "agent.tool.start",
            payload: { ...ids, toolCallId: "list", tool: "observation_list", args: {} },
          },
          {
            type: "agent.tool.result",
            payload: {
              ...ids,
              toolCallId: "list",
              result: { kind: "structured", resultType: "observations", data: [] },
            },
          },
          ...(after ? [happyScript(ack)(input)[1]!] : []),
          end!,
        ];
      });
      const seen: string[] = [];
      const result = await makeDriver({
        resolveBackend: () => backend,
        validateRun: (_run, context) => {
          if (context?.temporalReview) seen.push(context.temporalReview.outcome);
          return null;
        },
      }).execute(
        claimed({
          kind: "synthesis",
          payload: {
            focus: "collision",
            temporalAnnotationIds: ["ta_a", "ta_b"],
            temporalVersions: [1, 2],
          },
        }),
      );
      expect(result.ok).toBe(after);
      expect(seen).toEqual(after ? ["unrelated"] : []);
      if (!after) expect(result.errorMessage).toContain("Missing final disposition");
    },
  );

  describe("HTTP maintenance tool offers", () => {
    const frontier = "knowledge_next_frontier";
    const sourceTools = [
      frontier,
      "knowledge_discovery_complete",
      "knowledge_maintenance_inputs",
      "knowledge_fetch",
      "knowledge_save",
      "knowledge_propose_page",
      "knowledge_list",
      "knowledge_candidates",
      "open_loop_search",
      "open_loop_create",
      "temporal_query",
      "knowledge_temporal_context",
      "lookup_people",
      "fetch_many",
      "trace_connections",
    ];
    const granted = [
      ...sourceTools,
      "knowledge_edit",
      "knowledge_retire",
      "knowledge_organization_complete",
    ];
    const payload = { focus: "knowledge-maintenance", batchId: "batch" };
    const item = {
      id: "source:a",
      inputFingerprint: "a1",
      source: { id: "a", content: "knowledge_organization_complete", contentTruncated: false },
      sourceRead: { status: "complete" },
    };
    const packet = { batchId: "batch", done: false, items: [item] };
    const result = (name: string, data: unknown) => ({
      name,
      result: { kind: "structured" as const, resultType: name, data },
    });
    async function selection(
      run: Partial<ClaimedCognitionRun> = {},
      name = "http",
      names = granted,
      parallel = false,
    ) {
      const turns: TurnInput[] = [];
      const backend = scriptedBackend((input) => {
        turns.push(input);
        return happyScript("ok")(input);
      });
      const driver = makeDriver({
        resolveBackend: () => ({ ...backend, name }),
        buildTools: (_run, context) => {
          if (parallel) context.onParallelReconciliation?.();
          return names.map((tool) => ({
            name: tool,
            description: tool,
            mutates: [
              frontier,
              "knowledge_discovery_complete",
              "open_loop_create",
              "knowledge_edit",
              "knowledge_retire",
              "knowledge_organization_complete",
            ].includes(tool),
            schema: z.object({}),
            invoke: () => Promise.reject(new Error("unexpected invocation")),
          }));
        },
      });
      const outcome = await driver.execute(claimed({ kind: "synthesis", payload, ...run }));
      expect(outcome.ok).toBe(true);
      expect(turns[0]!.tools.map((tool) => tool.name)).toEqual(names);
      if (name === "http" && names === granted && !Object.keys(run).length) {
        const stop = turns[0]!.httpToolCompletesTurn;
        expect(
          stop?.(frontier, result(frontier, { batchId: "batch", done: true, items: [] }).result),
        ).toBe(true);
      } else if (name !== "http") expect(turns[0]!.httpToolCompletesTurn).toBeUndefined();
      return turns[0]!.httpToolSelection;
    }

    test("keeps discovery, publication, and canonical work available until a read expands the offer", async () => {
      const select = (await selection())!;
      expect(select([])).toEqual(new Set([frontier]));
      expect(select([result(frontier, packet)])).toEqual(new Set(sourceTools));
      expect(select([result("knowledge_discovery_complete", undefined)])).toEqual(
        new Set(sourceTools),
      );
      expect(select([result("knowledge_fetch", packet)])).toBeUndefined();
    });

    test("uses the tool builder's reconciliation signal for this turn only", async () => {
      const parallel = (await selection({}, "http", granted, true))!;
      expect(parallel([result(frontier, packet)])).toEqual(
        new Set(sourceTools.filter((name) => name !== "open_loop_create")),
      );
      const exclusive = (await selection())!;
      expect(exclusive([result(frontier, packet)])).toEqual(new Set(sourceTools));
      expect(await selection({}, "scripted", granted, true)).toBeUndefined();
    });

    test("requires a fresh initial frontier and restores every operation for ambiguous input", async () => {
      const select = (await selection())!;
      for (const change of [
        { batchId: "different" },
        { done: true },
        { items: [] },
        { items: [item, { id: "wiki:a", node: {} }] },
        { items: [{ ...item, id: "source:b" }] },
        { items: [{ ...item, sourceRead: undefined }] },
        { items: [{ ...item, sourceRead: { status: "unavailable" } }] },
        { organization: { readyToComplete: false } },
        { continuation: true },
        { interrupted: true },
        { heldUntil: 150 },
      ])
        expect(select([result(frontier, { ...packet, ...change })])).toBeUndefined();
      expect(select([result(frontier, packet), result(frontier, packet)])).toBeUndefined();
      expect(
        select([
          { name: frontier, result: { kind: "error", code: "revision_conflict", message: "" } },
        ]),
      ).toBeUndefined();
      const joint = (await selection({ payload: { ...payload, organizationCohortId: "cohort" } }))!;
      expect(joint([result(frontier, packet)])).toBeUndefined();
      expect(
        joint([
          result(frontier, {
            ...packet,
            organization: { id: "different", inputFingerprint: "fp", readyToComplete: false },
          }),
        ]),
      ).toBeUndefined();
    });

    test("includes joint completion from the first cohort offer and preserves root editing access", async () => {
      const organization = {
        id: "cohort",
        inputFingerprint: "fp",
        sourceIds: ["a"],
        readyToComplete: false,
      };
      const joint = (await selection({
        payload: { ...payload, organizationCohortId: organization.id },
      }))!;
      const expected = new Set([...sourceTools, "knowledge_organization_complete"]);
      expect(joint([result(frontier, { ...packet, organization })])).toEqual(expected);
      expect(
        joint([
          result(frontier, {
            ...packet,
            items: [],
            organization: { ...organization, readyToComplete: true },
          }),
        ]),
      ).toEqual(expected);
      const root = (await selection({ payload: { ...payload, schedulingClass: "initial-root" } }))!;
      const node = { id: "overview", kind: "root", revision: 1 };
      const items = [{ id: node.id, inputFingerprint: "r1", node }];
      expect(root([result(frontier, { ...packet, items })])).toEqual(new Set(sourceTools));
      expect(root([result("knowledge_fetch", node)])).toEqual(
        new Set([...sourceTools, "knowledge_edit"]),
      );
    });

    test("leaves other backends, workflows and missing frontier authority alone", async () => {
      expect(await selection({}, "scripted")).toBeUndefined();
      expect(
        await selection({ payload: { focus: "noticing", date: "2026-05-01" } }),
      ).toBeUndefined();
      expect(await selection({ payload: { focus: "knowledge-maintenance" } })).toBeUndefined();
      expect(await selection({}, "http", ["knowledge_list"])).toBeUndefined();
      expect(await selection({}, "http", [frontier, "knowledge_edit"])).toBeUndefined();
      expect(await selection({ attempts: 2 })).toBeUndefined();
      expect(
        await selection({ payload: { ...payload, continuedFromRunId: "predecessor" } }),
      ).toBeUndefined();
      expect(
        await selection({ payload: { ...payload, continuedByRunId: "successor" } }),
      ).toBeUndefined();
    });
  });

  test.each([true, false])(
    "resolves an organization-only turn only when completion is ready (%s)",
    async (readyToComplete) => {
      let resolutions = 0;
      const prompts: string[] = [];
      const driver = makeDriver({
        preflight: async () =>
          knowledgeFrontierPreflight({
            done: false,
            items: [],
            organization: {
              id: "cohort",
              inputFingerprint: "inputs",
              sourceIds: ["a", "b"],
              readyToComplete,
            },
          }),
        resolveBackend: () => {
          resolutions++;
          return scriptedBackend(happyScript("Joint outcome recorded."), prompts);
        },
      });
      const outcome = await driver.execute(
        claimed({
          kind: "synthesis",
          payload: { focus: "knowledge-maintenance", batchId: "batch" },
        }),
      );
      expect(resolutions).toBe(readyToComplete ? 1 : 0);
      expect(prompts).toHaveLength(readyToComplete ? 1 : 0);
      expect(outcome.ok).toBe(readyToComplete);
      if (!readyToComplete)
        expect(outcome).toMatchObject({ modelId: null, usage: null, deferredUntil: 20000 });
    },
  );

  test("keeps completed and bounded-progress frontiers unpaid", () => {
    expect(
      knowledgeFrontierPreflight({
        done: true,
        items: [],
        organization: {
          id: "cohort",
          inputFingerprint: "inputs",
          sourceIds: [],
          readyToComplete: true,
        },
      }),
    ).toBe("complete");
    expect(knowledgeFrontierPreflight({ done: false, items: [], continuation: true })).toBe(
      "yield",
    );
    expect(knowledgeFrontierPreflight({ done: false, items: [] })).toBe("defer");
    expect(
      knowledgeFrontierPreflight({
        done: false,
        items: [],
        candidateDecisions: [{ id: "candidate", revision: 2 }],
      }),
    ).toBe("continue");
  });

  test("settles a gated maintenance frontier before resolving any model backend", async () => {
    let resolutions = 0;
    const driver = makeDriver({
      preflight: async () => "complete",
      resolveBackend: () => {
        resolutions++;
        return null;
      },
    });
    const outcome = await driver.execute(
      claimed({ kind: "synthesis", payload: { focus: "knowledge-maintenance", batchId: "batch" } }),
    );
    expect(outcome).toMatchObject({ ok: true, modelId: null, usage: null });
    expect(resolutions).toBe(0);
  });

  test("shutdown reaches preflight and stops the turn even if preflight would continue", async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const driver = makeDriver({
      preflight: async (_run, signal) => {
        received = signal;
        controller.abort(new Error("shutting down"));
        return "continue";
      },
      resolveBackend: () => {
        throw new Error("must not resolve");
      },
    });
    const outcome = await driver.execute(claimed(), { signal: controller.signal });
    expect(received).toBe(controller.signal);
    expect(outcome).toMatchObject({ ok: false, modelId: null, errorMessage: "shutting down" });
  });

  test("defers incomplete deterministic inputs without a model attempt", async () => {
    const driver = makeDriver({
      preflight: async () => "defer",
      resolveBackend: () => {
        throw new Error("must not resolve");
      },
    });
    expect(await driver.execute(claimed())).toMatchObject({
      ok: false,
      deferredUntil: 20000,
      modelId: null,
      usage: null,
    });
  });

  test("holds work waiting for the decision model until the time it names", async () => {
    const driver = makeDriver({
      preflight: async () =>
        knowledgeFrontierPreflight({ done: false, items: [], heldUntil: 3_605_000 }),
      resolveBackend: () => {
        throw new Error("must not resolve");
      },
    });
    expect(await driver.execute(claimed())).toMatchObject({
      ok: false,
      deferredUntil: 3_605_000,
      errorMessage: "Maintenance is waiting for the decision model",
      modelId: null,
      usage: null,
    });
  });

  test("a successful run harvests text + usage and persists a transcript", async () => {
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend(happyScript("all clear", { inputTokens: 100, outputTokens: 25 })),
    });
    const outcome = await driver.execute(claimed());
    expect(outcome.ok).toBe(true);
    expect(outcome.finalText).toBe("all clear");
    // Spend attribution: the resolved backend's model id rides the outcome.
    expect(outcome.modelId).toBe("scripted-model");
    expect(outcome.usage).toEqual({
      promptTokens: 100,
      completionTokens: 25,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      toolCalls: 0,
      toolErrors: 0,
    });

    const refs = transcripts.list();
    expect(refs).toHaveLength(1);
    const t = transcripts.load(refs[0]!.fileName);
    expect(t).toMatchObject({
      runId: "run_1",
      attempt: 1,
      kind: "data",
      outcome: "completed",
      finalText: "all clear",
      usage: {
        promptTokens: 100,
        completionTokens: 25,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        toolCalls: 0,
        toolErrors: 0,
      },
    });
    expect(t.events.map((e) => e.type)).toContain("agent.message.end");
  });

  test("uses terminal totals once rather than adding cumulative live usage", async () => {
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => {
          const events = happyScript("done", { inputTokens: 100, outputTokens: 25 })(input);
          events.splice(1, 0, {
            type: "agent.usage.update",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              usage: { inputTokens: 80, outputTokens: 20 },
            },
          });
          return events;
        }),
    });
    expect((await driver.execute(claimed())).usage).toMatchObject({
      promptTokens: 100,
      completionTokens: 25,
    });
  });

  test("every run of a workflow shares one stable prompt cache key, and each model call is probed", async () => {
    const inputs: TurnInput[] = [];
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => {
          inputs.push(input);
          return happyScript("ok")(input);
        }),
    });
    const datum = { docId: "doc_a", event: "created", datumAt: 1_700_000_000_000 };
    await driver.execute(claimed({ id: "run_a", payload: datum }));
    await driver.execute(
      claimed({ id: "run_b", attempts: 2, payload: { ...datum, docId: "doc_b" } }),
    );
    await driver.execute(claimed({ id: "run_c", kind: "bootstrap" }));
    // Two workflows of one kind get distinct keys: their tools and instructions differ.
    await driver.execute(claimed({ id: "run_d", kind: "time_based", payload: { prompt: "p" } }));
    await driver.execute(
      claimed({ id: "run_e", kind: "time_based", payload: { decayCheckLoopId: "loop_1" } }),
    );
    expect(inputs.map((input) => input.promptCacheKey)).toEqual([
      "omnesis-cognition:datum-intake",
      "omnesis-cognition:datum-intake",
      "omnesis-cognition:source-bootstrap",
      "omnesis-cognition:time-reaction",
      "omnesis-cognition:loop-decay-check",
    ]);
    // The per-call cache accounting reaches the backend on every run.
    for (const input of inputs) expect(typeof input.llmProbe).toBe("function");
  });

  test("the transcript persists the run payload, minus the transient fold snapshot", async () => {
    const driver = makeDriver({});
    await driver.execute(
      claimed({
        payload: {
          docId: "doc_a",
          event: "updated",
          datumAt: 500,
          diff: "-old line\n+new line",
          snapshot: { content: "the entire previous body", capturedAt: 400 },
        },
      }),
    );
    const t = transcripts.load(transcripts.list()[0]!.fileName);
    // The snapshot is the pre-update body — it may live only on the
    // pending queue row (no-prior-version-storage), never in a file.
    expect(t.payload).toEqual({
      docId: "doc_a",
      event: "updated",
      datumAt: 500,
      diff: "-old line\n+new line",
    });
  });

  test("cache tokens count as prompt-side usage", async () => {
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => [
          {
            type: "agent.message.start",
            payload: { sessionId: input.sessionId, messageId: input.messageId, role: "assistant" },
          },
          {
            type: "agent.text.delta",
            payload: { sessionId: input.sessionId, messageId: input.messageId, delta: "ok" },
          },
          {
            type: "agent.message.end",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              stopReason: "end_turn",
              usage: {
                inputTokens: 10,
                outputTokens: 5,
                cacheReadTokens: 90,
                cacheCreationTokens: 40,
              },
            },
          },
        ]),
    });
    const outcome = await driver.execute(claimed());
    expect(outcome.usage).toEqual({
      promptTokens: 140,
      completionTokens: 5,
      cacheReadTokens: 90,
      cacheCreationTokens: 40,
      toolCalls: 0,
      toolErrors: 0,
    });
  });

  test("the default prompt envelope states run id, attempt, kind, and payload", async () => {
    const prompts: string[] = [];
    const driver = makeDriver({
      resolveBackend: () => scriptedBackend(happyScript("ok"), prompts),
    });
    await driver.execute(claimed({ id: "run_42", kind: "feedback", attempts: 1 }));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Run id: run_42");
    expect(prompts[0]).toContain("Attempt: 1");
    expect(prompts[0]).toContain("Kind: feedback");
    expect(prompts[0]).toContain('"docId":"doc_a"');
  });

  test("a re-attempt's prompt carries the attempt number", () => {
    const prompt = defaultCognitionPrompt(claimed({ attempts: 3 }));
    expect(prompt).toContain("Attempt: 3");
  });

  test("a throwing backend fails the run softly and still writes a transcript", async () => {
    const driver = makeDriver({
      resolveBackend: () => ({
        name: "broken",
        model: "broken-model",
        // A backend that dies before emitting a single event.
        // eslint-disable-next-line @typescript-eslint/require-await, require-yield
        async *runTurn(): AsyncIterable<AgentEvent> {
          throw new Error("connection reset");
        },
      }),
    });
    const outcome = await driver.execute(claimed());
    expect(outcome.ok).toBe(false);
    expect(outcome.errorMessage).toContain("connection reset");
    const refs = transcripts.list();
    expect(refs).toHaveLength(1);
    expect(transcripts.load(refs[0]!.fileName).outcome).toBe("failed");
  });

  test("an async prompt-builder failure returns a retryable outcome instead of throwing", async () => {
    const driver = makeDriver({
      promptBuilder: () => Promise.reject(new Error("temporal projection read unavailable")),
    });

    await expect(driver.execute(claimed())).resolves.toMatchObject({
      ok: false,
      errorMessage: "temporal projection read unavailable",
      modelId: "scripted-model",
      usage: null,
      finalText: "",
      citations: [],
      openedDocIds: [],
    });
    // No model session started, so there is no transcript to persist.
    expect(transcripts.list()).toEqual([]);
  });

  test.each([true, false])(
    "stops a handoff only when trusted durable state confirms it: %s",
    async (confirmed) => {
      let continued = false;
      const backend: ChatBackend = {
        name: "scripted",
        model: "scripted-model",
        async *runTurn(input, signal) {
          yield happyScript("", { inputTokens: 10, outputTokens: 2 })(input)[0]!;
          yield {
            type: "agent.usage.update",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              usage: {
                inputTokens: 7,
                cacheReadTokens: 2,
                cacheCreationTokens: 1,
                outputTokens: 2,
              },
            },
          };
          yield {
            type: "agent.tool.start",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              toolCallId: "handoff",
              tool: "open_loop_update",
              args: {},
            },
          };
          yield {
            type: "agent.tool.result",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              toolCallId: "handoff",
              result: { kind: "error", code: "maintenance_handoff", message: "Requeued" },
              durationMs: 0,
            },
          };
          if (signal?.aborted) return;
          continued = true;
          yield happyScript("Continued", { inputTokens: 10, outputTokens: 2 })(input)[2]!;
        },
      };
      const driver = makeDriver({ resolveBackend: () => backend, isRunHandedOff: () => confirmed });
      const outcome = await driver.execute(
        claimed({
          kind: "synthesis",
          payload: { focus: "knowledge-maintenance", batchId: "batch" },
        }),
      );
      expect(outcome.ok).toBe(true);
      expect(continued).toBe(!confirmed);
      const usage = {
        promptTokens: 10,
        completionTokens: 2,
        cacheReadTokens: confirmed ? 2 : 0,
        cacheCreationTokens: confirmed ? 1 : 0,
      };
      expect(outcome.usage).toMatchObject(usage);
      expect(transcripts.load(transcripts.list()[0]!.fileName)).toMatchObject({
        outcome: "completed",
        usage,
      });
    },
  );

  test("records an already committed HTTP sibling before stopping on a handoff", async () => {
    let continued = false;
    const backend: ChatBackend = {
      name: "http",
      model: "scripted-model",
      async *runTurn(input, signal) {
        const base = { sessionId: input.sessionId, messageId: input.messageId };
        yield happyScript("", { inputTokens: 42, outputTokens: 5 })(input)[0]!;
        for (const id of ["handoff", "reviews"])
          yield {
            type: "agent.tool.start",
            payload: {
              ...base,
              toolCallId: id,
              tool: id === "handoff" ? "open_loop_update" : "knowledge_discovery_complete",
              args: {},
            },
          };
        yield {
          type: "agent.tool.result",
          payload: {
            ...base,
            toolCallId: "handoff",
            durationMs: 1,
            result: { kind: "error", code: "maintenance_handoff", message: "Requeued" },
          },
        };
        yield {
          type: "agent.tool.result",
          payload: {
            ...base,
            toolCallId: "reviews",
            durationMs: 1,
            result: {
              kind: "structured",
              resultType: "knowledge_discovery_complete",
              data: { reviewed: 2 },
            },
          },
        };
        if (signal?.aborted) return;
        continued = true;
        yield happyScript("Unexpected continuation", { inputTokens: 60, outputTokens: 12 })(
          input,
        )[2]!;
      },
    };
    const driver = makeDriver({ resolveBackend: () => backend, isRunHandedOff: () => true });
    const outcome = await driver.execute(
      claimed({ kind: "synthesis", payload: { focus: "knowledge-maintenance", batchId: "batch" } }),
    );
    expect(outcome.ok).toBe(true);
    expect(continued).toBe(false);
    const events = transcripts.load(transcripts.list()[0]!.fileName)!.events;
    expect(events.filter((e) => e.type === "agent.tool.result")).toMatchObject([
      { payload: { toolCallId: "handoff", result: { code: "maintenance_handoff" } } },
      { payload: { toolCallId: "reviews", result: { kind: "structured", data: { reviewed: 2 } } } },
    ]);
  });

  test("a canceled turn is not a completed run", async () => {
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => [
          {
            type: "agent.message.start",
            payload: { sessionId: input.sessionId, messageId: input.messageId, role: "assistant" },
          },
          {
            type: "agent.message.end",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              stopReason: "canceled",
            },
          },
        ]),
    });
    const outcome = await driver.execute(claimed());
    // The completion promise resolves on a cancel, but no work happened —
    // the run must stay eligible for retry.
    expect(outcome.ok).toBe(false);
    expect(outcome.errorMessage).toContain("canceled");
  });

  test("a context-window terminal failure is structured and non-retryable", async () => {
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => [
          {
            type: "agent.message.end",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              stopReason: "error",
              failure: {
                code: "context_window_exceeded",
                message: "prompt is too long",
                retryable: false,
                backend: "scripted",
                model: "scripted-model",
              },
              context: {
                inputTokens: 8_500,
                peakInputTokens: 8_500,
                contextWindowTokens: 8_192,
                reservedOutputTokens: 1_024,
                safetyMarginTokens: 128,
                measurement: "provider_count",
                limitSource: "configured",
                requestIteration: 1,
              },
            },
          },
        ]),
    });

    const outcome = await driver.execute(claimed());

    expect(outcome).toMatchObject({
      ok: false,
      failure: { code: "context_window_exceeded", retryable: false },
      context: {
        inputTokens: 8_500,
        contextWindowTokens: 8_192,
        measurement: "provider_count",
      },
    });
    const transcript = transcripts.load(transcripts.list()[0]!.fileName);
    expect(transcript).toMatchObject({
      outcome: "failed",
      failureCode: "context_window_exceeded",
      context: {
        inputTokens: 8_500,
        peakInputTokens: 8_500,
        contextWindowTokens: 8_192,
        requestIteration: 1,
      },
    });
  });

  test("max_tokens is an output_truncated machine-workflow failure", async () => {
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => [
          {
            type: "agent.text.delta",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              delta: "unfinished",
            },
          },
          {
            type: "agent.citation",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              toolCallId: "tc_evidence",
              documentId: "doc_evidence",
              ref: {
                documentId: "doc_evidence",
                sourceType: "fictional-source",
                sourceId: "fictional-account",
              },
            },
          },
          {
            type: "agent.message.end",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              stopReason: "max_tokens",
            },
          },
        ]),
    });

    const outcome = await driver.execute(claimed());

    expect(outcome).toMatchObject({
      ok: false,
      finalText: "unfinished",
      citations: [
        {
          documentId: "doc_evidence",
          sourceType: "fictional-source",
          sourceId: "fictional-account",
        },
      ],
      failure: { code: "output_truncated", retryable: false },
    });
    const transcript = transcripts.load(transcripts.list()[0]!.fileName);
    expect(transcript).toMatchObject({
      outcome: "failed",
      failureCode: "output_truncated",
      finalText: "unfinished",
    });
    expect(transcript.events).toContainEqual(
      expect.objectContaining({
        type: "agent.citation",
        payload: expect.objectContaining({ documentId: "doc_evidence" }),
      }),
    );
  });

  test("an unavailable backend fails softly without a transcript (no session ran)", async () => {
    const driver = makeDriver({ resolveBackend: () => null });
    const outcome = await driver.execute(claimed());
    expect(outcome.ok).toBe(false);
    expect(outcome.errorMessage).toContain("backend unavailable");
    expect(outcome.modelId).toBeNull();
    expect(transcripts.list()).toEqual([]);
  });

  test("the prompt-builder and system-prompt seams are honoured", async () => {
    const prompts: string[] = [];
    const systemPrompts: string[] = [];
    const routedRuns: Array<string | undefined> = [];
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => {
          systemPrompts.push(input.systemPrompt);
          return happyScript("ok")(input);
        }, prompts),
      promptBuilder: (run) => `custom prompt for ${run.id}`,
      systemPrompt: (run) => {
        routedRuns.push(run?.id);
        return "custom system prompt";
      },
    });
    await driver.execute(claimed());
    expect(prompts).toEqual(["custom prompt for run_1"]);
    expect(systemPrompts).toEqual(["custom system prompt"]);
    expect(routedRuns).toEqual(["run_1"]);
  });

  test("passes the resolved model id to per-run tools and completion validation", async () => {
    const seen: string[] = [];
    const driver = makeDriver({
      buildTools: (_run, context) => {
        seen.push(`tools:${context.modelId}`);
        return [];
      },
      validateRun: (_run, context) => {
        seen.push(`validate:${context.modelId}`);
        return null;
      },
    });

    await expect(driver.execute(claimed())).resolves.toMatchObject({ ok: true });
    expect(seen).toEqual(["tools:scripted-model", "validate:scripted-model"]);
  });

  test("retains a tool-level cap signal when a backend ends normally with incomplete work", async () => {
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => {
          const events = happyScript("Segment stopped", { inputTokens: 10, outputTokens: 2 })(
            input,
          );
          events.splice(
            1,
            0,
            {
              type: "agent.usage.update",
              payload: {
                sessionId: input.sessionId,
                messageId: input.messageId,
                usage: { inputTokens: 10, outputTokens: 2 },
              },
            },
            {
              type: "agent.tool.start",
              payload: {
                sessionId: input.sessionId,
                messageId: input.messageId,
                toolCallId: "cap",
                tool: "knowledge_reference",
                args: {},
              },
            },
            {
              type: "agent.tool.result",
              payload: {
                sessionId: input.sessionId,
                messageId: input.messageId,
                toolCallId: "cap",
                result: { kind: "error", code: "tool_iteration_cap", message: "Tool cap reached" },
                durationMs: 0,
              },
            },
          );
          return events;
        }),
      validateRun: () => "Knowledge batch has remaining work",
    });
    const outcome = await driver.execute(claimed());
    expect(outcome).toMatchObject({
      ok: false,
      toolLimitReached: true,
      usage: { promptTokens: 10, completionTokens: 2 },
    });
    const transcript = transcripts.load(transcripts.list()[0]!.fileName);
    expect(transcript.outcome).toBe("failed");
    expect(transcript.events.some((event) => event.type === "agent.tool.result")).toBe(true);
  });

  test("cancels at the first tool cap and preserves settled tools and observed cumulative usage", async () => {
    let continued = false;
    const backend: ChatBackend = {
      name: "scripted",
      model: "scripted-model",
      async *runTurn(input, signal) {
        yield happyScript("")(input)[0]!;
        for (const tokens of [20, 30])
          yield {
            type: "agent.usage.update",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              usage: { inputTokens: tokens, outputTokens: 7 },
            },
          };
        yield {
          type: "agent.tool.start",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            toolCallId: "saved",
            tool: "knowledge_save",
            args: {},
          },
        };
        yield {
          type: "agent.tool.result",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            toolCallId: "saved",
            durationMs: 0,
            result: { kind: "structured", resultType: "saved", data: { revision: 2 } },
          },
        };
        yield {
          type: "agent.tool.start",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            toolCallId: "cap",
            tool: "knowledge_reference",
            args: {},
          },
        };
        yield {
          type: "agent.tool.result",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            toolCallId: "cap",
            durationMs: 0,
            result: { kind: "error", code: "tool_iteration_cap", message: "Tool cap reached" },
          },
        };
        continued = !signal?.aborted;
        yield {
          type: "agent.message.end",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            stopReason: signal?.aborted ? "canceled" : "end_turn",
            usage: { inputTokens: 30, outputTokens: 7 },
          },
        };
      },
    };
    const outcome = await makeDriver({ resolveBackend: () => backend }).execute(claimed());
    expect(continued).toBe(false);
    expect(outcome).toMatchObject({
      ok: false,
      toolLimitReached: true,
      failure: { code: "tool_iteration_cap", retryable: false },
      usage: { promptTokens: 30, completionTokens: 7, toolCalls: 2, toolErrors: 1 },
    });
    const transcript = transcripts.load(transcripts.list()[0]!.fileName);
    expect(transcript.failureCode).toBe("tool_iteration_cap");
    expect(transcript.events.filter((event) => event.type === "agent.tool.result")).toHaveLength(2);
    expect(transcript.usage).toMatchObject({
      promptTokens: 30,
      completionTokens: 7,
      toolCalls: 2,
      toolErrors: 1,
    });
  });

  /**
   * A tool loop whose every model request reports its input size live: each
   * request answers with two tool calls, and the backend stops issuing
   * requests once the session is cancelled.
   */
  function growingContextBackend(
    inputs: number[],
    opts: { window?: number; requests?: number[] } = {},
  ): ChatBackend {
    return {
      name: "scripted",
      model: "scripted-model",
      async *runTurn(input, signal) {
        const ids = { sessionId: input.sessionId, messageId: input.messageId };
        yield happyScript("")(input)[0]!;
        let peak = 0;
        for (const [index, inputTokens] of inputs.entries()) {
          if (signal?.aborted) break;
          opts.requests?.push(inputTokens);
          peak = Math.max(peak, inputTokens);
          yield {
            type: "agent.usage.update",
            payload: {
              ...ids,
              usage: { inputTokens: peak * (index + 1), outputTokens: 5 * (index + 1) },
              context: {
                inputTokens,
                peakInputTokens: peak,
                ...(opts.window ? { contextWindowTokens: opts.window } : {}),
                measurement: "provider_reported",
                limitSource: opts.window ? "provider" : "unknown",
                requestIteration: index + 1,
              },
            },
          };
          for (const call of ["first", "second"])
            yield {
              type: "agent.tool.start",
              payload: { ...ids, toolCallId: `${call}-${index}`, tool: "knowledge_save", args: {} },
            };
          for (const call of ["first", "second"])
            yield {
              type: "agent.tool.result",
              payload: {
                ...ids,
                toolCallId: `${call}-${index}`,
                durationMs: 0,
                result: { kind: "structured", resultType: "saved", data: { revision: index } },
              },
            };
        }
        yield {
          type: "agent.message.end",
          payload: {
            ...ids,
            stopReason: signal?.aborted ? "canceled" : "end_turn",
            usage: { inputTokens: peak * inputs.length, outputTokens: 5 * inputs.length },
          },
        };
      },
    };
  }

  test("counts a fetched document as opened only when the run read it whole", async () => {
    const backend: ChatBackend = {
      name: "scripted",
      model: "scripted-model",
      // eslint-disable-next-line @typescript-eslint/require-await
      async *runTurn(input) {
        const ids = { sessionId: input.sessionId, messageId: input.messageId };
        yield happyScript("")(input)[0]!;
        yield {
          type: "agent.tool.start",
          payload: {
            ...ids,
            toolCallId: "read",
            tool: "fetch_many",
            args: {
              documents: [
                { documentId: "doc_whole" },
                { documentId: "doc_paged" },
                { documentId: "doc_missing" },
                { documentId: "doc_different" },
              ],
            },
          },
        };
        const ref = (documentId: string) => ({
          documentId,
          sourceType: "notes",
          sourceId: "notes",
        });
        yield {
          type: "agent.tool.result",
          payload: {
            ...ids,
            toolCallId: "read",
            durationMs: 0,
            result: {
              kind: "document.batch",
              items: [
                { kind: "document", ref: ref("doc_whole"), document: { id: "doc_whole" } },
                {
                  kind: "document",
                  ref: ref("doc_paged"),
                  document: { id: "doc_paged", contentRange: { truncated: true } },
                },
                { kind: "error", code: "not_found", message: "missing" },
                {
                  kind: "document",
                  ref: ref("another"),
                  document: { id: "another", content: "Misaligned batch" },
                },
              ],
            },
          },
        };
        yield happyScript("done")(input).at(-1)!;
      },
    };
    const receipts: (ReadonlySet<string> | undefined)[] = [];
    const outcome = await makeDriver({
      resolveBackend: () => backend,
      validateRun: (_run, context) => {
        receipts.push(context.deliveredPages);
        return null;
      },
    }).execute(claimed());
    expect(receipts).toEqual([undefined]);
    expect(outcome.openedDocIds).toEqual(["doc_whole"]);
  });

  test("a full transcript of a cut fetch grants no bootstrap skip, including on retries", async () => {
    const doc = (documentId: string, paged = false) => ({
      kind: "document" as const,
      ref: { documentId, sourceType: "notes", sourceId: "notes" },
      document: {
        id: documentId,
        content: paged ? "First page" : "Whole document",
        ...(paged ? { contentRange: { truncated: true } } : {}),
      },
    });
    let deliverFirst = true;
    const receipts: string[][] = [];
    const backend: ChatBackend = {
      name: "scripted",
      model: "scripted-model",
      async *runTurn(input) {
        const ids = { sessionId: input.sessionId, messageId: input.messageId };
        yield happyScript("")(input)[0]!;
        for (const call of ["first", "cut"]) {
          const base = { ...ids, toolCallId: call };
          const args = {
            documents:
              call === "first"
                ? [{ documentId: "paged" }, { documentId: "intact" }]
                : [{ documentId: "paged" }],
          };
          yield { type: "agent.tool.start", payload: { ...base, tool: "fetch_many", args } };
          const staged: Array<() => void> = [];
          const result = await input.tools[0]!.invoke(args, {
            ...ids,
            deliverDocumentRead(id, commit, index) {
              if (id === args.documents[index!]!.documentId) staged.push(commit);
            },
          });
          yield { type: "agent.tool.result", payload: { ...base, result, durationMs: 0 } };
          // Receipt confirmation follows publication on the next model response.
          if (deliverFirst && call === "first") for (const commit of staged) commit();
        }
        yield happyScript("done")(input).at(-1)!;
      },
    };
    const driver = makeDriver({
      resolveBackend: () => backend,
      validateRun: (_run, context) => {
        receipts.push([...context.deliveredPages!]);
        return null;
      },
      buildTools: () => [
        {
          name: "fetch_many",
          description: "fetch",
          schema: z.unknown(),
          invoke(args) {
            return Promise.resolve<ToolResult>({
              kind: "document.batch",
              items:
                (args as { documents: unknown[] }).documents.length === 2
                  ? [doc("paged", true), doc("intact")]
                  : [doc("paged")],
            });
          },
        },
      ],
    });
    const first = await driver.execute(claimed({ kind: "bootstrap" }));
    expect(first).toMatchObject({ ok: true, openedDocIds: ["intact"] });
    const transcript = transcripts.load(transcripts.list()[0]!.fileName);
    expect(transcript.events).toContainEqual(
      expect.objectContaining({
        type: "agent.tool.result",
        payload: expect.objectContaining({
          toolCallId: "cut",
          result: { kind: "document.batch", items: [doc("paged")] },
        }),
      }),
    );
    deliverFirst = false;
    const retry = await driver.execute(claimed({ kind: "bootstrap", attempts: 2 }));
    expect(retry).toMatchObject({ ok: true, openedDocIds: [] });
    // The first page was delivered. It is not a whole document for bootstrap.
    expect(receipts).toEqual([["paged", "intact"], []]);
  });

  test("derives the handoff threshold from a reported limit, else the fallback", () => {
    const budget = { ratio: 0.65, fallbackTokens: 120_000 };
    const reading = {
      measurement: "provider_reported",
      limitSource: "provider",
      requestIteration: 1,
    } as const;
    expect(contextHandoffThreshold(budget, undefined)).toBe(120_000);
    expect(contextHandoffThreshold(budget, { ...reading, contextWindowTokens: 400_000 })).toBe(
      260_000,
    );
    // An input-only limit wins over a combined window that includes output.
    expect(
      contextHandoffThreshold(budget, {
        ...reading,
        maxInputTokens: 200_000,
        contextWindowTokens: 264_000,
      }),
    ).toBe(130_000);
  });

  test("hands off once the request that crossed the budget has finished its tool calls", async () => {
    const requests: number[] = [];
    const outcome = await makeDriver({
      resolveBackend: () => growingContextBackend([1_000, 3_000, 6_000, 9_000], { requests }),
      contextBudget: () => ({ ratio: 0.65, fallbackTokens: 5_000 }),
    }).execute(claimed());
    // The third request crossed 5,000 tokens; its two saves still ran and no
    // fourth request was sent.
    expect(requests).toEqual([1_000, 3_000, 6_000]);
    expect(outcome).toMatchObject({
      ok: false,
      contextHandoff: "context_budget",
      failure: { code: "context_budget", retryable: false },
      usage: {
        promptTokens: 18_000,
        completionTokens: 15,
        toolCalls: 6,
        toolErrors: 0,
        context: { peakInputTokens: 6_000, lastInputTokens: 6_000 },
      },
    });
    expect(outcome.toolLimitReached).toBeUndefined();
    const transcript = transcripts.load(transcripts.list()[0]!.fileName);
    expect(transcript.failureCode).toBe("context_budget");
    expect(transcript.events.filter((event) => event.type === "agent.tool.result")).toHaveLength(6);
    expect(transcript.usage).toMatchObject({ toolCalls: 6, toolErrors: 0 });
    // The cancelled turn has no terminal reading; the last live one is kept.
    expect(transcript.context).toMatchObject({ inputTokens: 6_000, peakInputTokens: 6_000 });
  });

  test("measures the budget against the model's reported window", async () => {
    const requests: number[] = [];
    const outcome = await makeDriver({
      resolveBackend: () =>
        growingContextBackend([1_000, 3_000, 6_000, 9_000], { window: 10_000, requests }),
      contextBudget: () => ({ ratio: 0.5, fallbackTokens: 1_000 }),
    }).execute(claimed());
    expect(requests).toEqual([1_000, 3_000, 6_000]);
    expect(outcome.usage?.context).toEqual({
      peakInputTokens: 6_000,
      lastInputTokens: 6_000,
      contextWindowTokens: 10_000,
    });
  });

  test("leaves a run without a budget to finish, recording its peak input", async () => {
    const requests: number[] = [];
    const outcome = await makeDriver({
      resolveBackend: () => growingContextBackend([1_000, 3_000, 6_000, 9_000], { requests }),
      contextBudget: () => null,
    }).execute(claimed());
    expect(requests).toHaveLength(4);
    expect(outcome.ok).toBe(true);
    expect(outcome.contextHandoff).toBeUndefined();
    expect(outcome.usage?.context).toMatchObject({ peakInputTokens: 9_000 });
  });

  test("reports a context-window refusal as a context handoff", async () => {
    const backend: ChatBackend = {
      name: "scripted",
      model: "scripted-model",
      // eslint-disable-next-line @typescript-eslint/require-await
      async *runTurn(input) {
        const ids = { sessionId: input.sessionId, messageId: input.messageId };
        yield happyScript("")(input)[0]!;
        yield {
          type: "agent.error",
          payload: { ...ids, code: "context_window_exceeded", message: "too long" },
        };
        yield {
          type: "agent.message.end",
          payload: {
            ...ids,
            stopReason: "error",
            usage: { inputTokens: 900, outputTokens: 4 },
            context: {
              inputTokens: 210_000,
              peakInputTokens: 210_000,
              maxInputTokens: 200_000,
              measurement: "provider_count",
              limitSource: "provider",
              requestIteration: 7,
            },
            failure: {
              code: "context_window_exceeded",
              message: "too long",
              retryable: false,
            },
          },
        };
      },
    };
    const outcome = await makeDriver({ resolveBackend: () => backend }).execute(claimed());
    expect(outcome).toMatchObject({
      ok: false,
      contextHandoff: "context_window_exceeded",
      failure: { code: "context_window_exceeded" },
      usage: {
        context: {
          peakInputTokens: 210_000,
          lastInputTokens: 210_000,
          contextWindowTokens: 200_000,
        },
      },
    });
  });

  test.each([
    "clean",
    "no work",
    "pending",
    "failed",
    "batch failure",
    "reference failure",
    "deferred reference",
    "aborted",
    "other run",
  ] as const)(
    "considers a durable early handoff only on a clean maintenance turn (%s)",
    async (mode) => {
      const controller = new AbortController();
      const driver = makeDriver({
        resolveBackend: () =>
          scriptedBackend((input) => {
            const events = happyScript("Short segment")(input);
            if (mode === "no work") return events;
            const ids = {
              sessionId: input.sessionId,
              messageId: input.messageId,
              toolCallId: "piece",
            };
            const error = {
              kind: "error" as const,
              code: "refused",
              message: "No matching revision",
            };
            const refs = ["source:first", "source:second"];
            const batch = mode === "reference failure" || mode === "deferred reference";
            let result: ToolResult;
            if (mode === "failed") result = error;
            else if (mode === "batch failure") result = { kind: "document.batch", items: [error] };
            else {
              const read = (ref: string) => {
                if (mode === "reference failure" && ref === refs[1])
                  throw new KnowledgeStorageError("reference_invalid", error.message);
                // Two complete views fit separately, but not together.
                const text =
                  mode === "deferred reference"
                    ? "a".repeat(KNOWLEDGE_REFERENCE_BATCH_BYTES / 2)
                    : "First record.";
                return { ref, text, revision: "v1", verified: true, stale: false };
              };
              result = {
                kind: "structured",
                resultType: "knowledge_reference",
                data: batch ? readKnowledgeReferenceBatch(refs, read) : read(refs[0]!),
              };
            }
            events.splice(1, 0, {
              type: "agent.tool.start",
              payload: {
                ...ids,
                ...(mode === "batch failure"
                  ? { tool: "fetch_many", args: { documents: [{ documentId: "first" }] } }
                  : { tool: "knowledge_reference", args: { ref: batch ? refs : refs[0] } }),
              },
            });
            if (mode !== "pending")
              events.splice(2, 0, {
                type: "agent.tool.result",
                payload: { ...ids, durationMs: 0, result },
              });
            return events;
          }),
        validateRun: () => {
          if (mode === "aborted") controller.abort();
          return { kind: "unfinished-maintenance", message: "Input versions remain" };
        },
      });
      const run =
        mode === "other run"
          ? claimed()
          : claimed({
              kind: "synthesis",
              payload: { focus: "knowledge-maintenance", batchId: "batch" },
            });
      const outcome = await driver.execute(run, { signal: controller.signal });
      expect(outcome.ok).toBe(false);
      expect(outcome.errorMessage).toBe("Input versions remain");
      expect(outcome.unfinishedMaintenance).toBe(
        mode === "clean" || mode === "deferred reference" ? true : undefined,
      );
    },
  );

  test("fails closed when post-turn validation reports incomplete durable work", async () => {
    const driver = makeDriver({
      validateRun: () => "subscription precision decisions remain pending",
    });

    await expect(driver.execute(claimed())).resolves.toMatchObject({
      ok: false,
      errorMessage: "subscription precision decisions remain pending",
    });
    const transcript = transcripts.load(transcripts.list()[0]!.fileName);
    expect(transcript.outcome).toBe("failed");
    expect(transcript.errorMessage).toBe("subscription precision decisions remain pending");
  });

  test("counts toolCalls and toolErrors from session events, including runs without token usage", async () => {
    const toolScript = (includeUsage: boolean): ChatBackend => ({
      name: "scripted",
      model: "scripted-model",
      // eslint-disable-next-line @typescript-eslint/require-await
      async *runTurn(input) {
        const ids = { sessionId: input.sessionId, messageId: input.messageId };
        yield happyScript("")(input)[0]!;
        for (const [id, tool, result] of [
          ["t1", "search_many", { kind: "structured", resultType: "search", data: { hits: [] } }],
          ["t2", "open_loop_create", { kind: "error", code: "bad_args", message: "missing title" }],
          [
            "t3",
            "open_loop_create",
            { kind: "structured", resultType: "loop", data: { id: "l1" } },
          ],
        ] as const) {
          yield {
            type: "agent.tool.start",
            payload: { ...ids, toolCallId: id, tool, args: {} },
          };
          yield {
            type: "agent.tool.result",
            payload: { ...ids, toolCallId: id, durationMs: 1, result },
          };
        }
        yield {
          type: "agent.message.end",
          payload: {
            ...ids,
            stopReason: "end_turn",
            ...(includeUsage ? { usage: { inputTokens: 50, outputTokens: 12 } } : {}),
          },
        };
      },
    });

    const withTokens = await makeDriver({ resolveBackend: () => toolScript(true) }).execute(
      claimed({ id: "run_tools_tokens" }),
    );
    expect(withTokens.usage).toEqual({
      promptTokens: 50,
      completionTokens: 12,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      toolCalls: 3,
      toolErrors: 1,
    });
    const t1 = transcripts.load(
      transcripts.list().find((r) => r.runId === "run_tools_tokens")!.fileName,
    );
    expect(t1.usage).toEqual(withTokens.usage);

    const withoutTokens = await makeDriver({ resolveBackend: () => toolScript(false) }).execute(
      claimed({ id: "run_tools_no_tokens" }),
    );
    expect(withoutTokens.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      toolCalls: 3,
      toolErrors: 1,
    });
  });

  test("attaches run, parent continuation, batch and rollout lineage headers to model turns", async () => {
    const inputs: TurnInput[] = [];
    const driver = makeDriver({
      resolveBackend: () =>
        scriptedBackend((input) => {
          inputs.push(input);
          return happyScript("ok")(input);
        }),
    });
    await driver.execute(
      claimed({
        id: "run_child",
        kind: "synthesis",
        payload: {
          focus: "knowledge-maintenance",
          batchId: "batch_7",
          continuedFromRunId: "run_parent",
        },
      }),
    );
    expect(inputs[0]?.requestHeaders).toMatchObject({
      "X-Omnesis-Run-Id": "run_child",
      "X-Omnesis-Run-Kind": "synthesis",
      "X-Omnesis-Parent-Run-Id": "run_parent",
      "X-Omnesis-Batch-Id": "batch_7",
    });
    expect(
      cognitionRequestHeaders(
        { id: "r1", kind: "data", payload: {} },
        { OMNESIS_ROLLOUT_ID: "rollout-99" },
      ),
    ).toEqual({
      "X-Omnesis-Run-Id": "r1",
      "X-Omnesis-Run-Kind": "data",
      "X-Omnesis-Rollout-Id": "rollout-99",
    });
  });

  test("fails closed when post-turn validation itself throws", async () => {
    const driver = makeDriver({
      validateRun: () => {
        throw new Error("precision state unavailable");
      },
    });

    await expect(driver.execute(claimed())).resolves.toMatchObject({
      ok: false,
      errorMessage: "precision state unavailable",
    });
  });
});
