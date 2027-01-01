// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Hono } from "hono";
import { describe, expect, test, vi } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { NotFoundError, HttpError, errorResponse } from "../../http/errors.js";
import { strictRoute } from "../../http/scope.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { resolveBrainSettings } from "../config.js";
import { mountKnowledgeAdminRoutes } from "./admin-routes.js";
import { mountInspectionRoutes, type BrainInspection } from "./inspection-routes.js";
import { KnowledgeQueryService } from "./query-service.js";
import { saveKnowledgeNode } from "./storage.js";
import type { AppEnv, AuthContext } from "../../http/routes/types.js";

const context = "chat-context";
const checks = "ceramics/answer-checks";
const csrf = "synthetic-csrf";

function fixture() {
  const app = strictRoute(new Hono<AppEnv>());
  const previewBrainContext = vi.fn((_zone: string, _signal: AbortSignal) =>
    Promise.resolve({
      status: "empty" as const,
    }),
  );
  const answerChecks = vi.fn(() =>
    Promise.resolve({
      revision: 3,
      applyingReview: false,
      checks: [{ claimId: "booking", result: "qualified" as const }],
      index: { state: "indexed" as const, cues: 2 },
      truncated: false,
      hasOpenQuestions: false,
    }),
  );
  const inspectNextBrainContext = vi.fn(
    (_key: string, _signal: AbortSignal, authorized: () => boolean) =>
      Promise.resolve({
        status: authorized() ? ("timeout" as const) : ("unavailable" as const),
      }),
  );
  const questionIndex = vi.fn(() =>
    Promise.resolve({
      items: [],
      nextCursor: null,
      terms: [],
      commonTerms: [],
      truncated: false,
    }),
  );
  const recordInspection = vi.fn(() =>
    Promise.resolve({
      id: "schedule",
      asOf: 1234,
      title: "Glazing",
      coverage: [],
      work: [],
      targets: [],
      truncated: false,
    }),
  );
  const state: {
    auth: AuthContext;
    operator: boolean;
    generation: number;
    visible: boolean;
    agent: ReturnType<BrainInspection["getAgent"]>;
    excluded: string[];
  } = {
    auth: {
      authMethod: "portal-session",
      scopes: [SCOPE_ADMIN],
      tokenId: null,
      deviceId: null,
      credentialDeviceId: null,
      csrfToken: csrf,
    },
    operator: true,
    generation: 1,
    visible: true,
    agent: {
      previewBrainContext,
      inspectNextBrainContext,
      useBrainKnowledgeMode: "check_all_sources",
    },
    excluded: ["archive"],
  };
  app.onError((err, c) => {
    if (err instanceof HttpError) return errorResponse(c, err);
    throw err;
  });
  app.use("*", async (c, next) => {
    c.set("auth", state.auth);
    await next();
  });
  mountInspectionRoutes(
    app,
    {
      answerChecks,
      questionIndex,
      recordInspection,
      reviewInspection: vi.fn<KnowledgeQueryService["reviewInspection"]>(),
    },
    {
      getAgent: () => state.agent,
      erasureGeneration: () => state.generation,
      options: () => ({
        settings: resolveBrainSettings({ excludedSources: state.excluded }),
        tasksEnabled: true,
      }),
      isOperator: () => state.operator,
    },
    () => {
      if (!state.visible) throw new NotFoundError("Not found");
    },
    () => 1234,
  );
  const get = (path: string, token = csrf) =>
    app.request("/admin/brain/inspection/" + path, { headers: { "X-Omnesis-CSRF": token } });
  const post = (path: string, body: unknown, token = csrf) =>
    app.request("/admin/brain/inspection/" + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", "X-Omnesis-CSRF": token },
    });
  return {
    app,
    state,
    get,
    post,
    previewBrainContext,
    answerChecks,
    inspectNextBrainContext,
    questionIndex,
    recordInspection,
  };
}

describe("Brain inspection", () => {
  test("leaves wiki pages named after inspection routes readable through the library", async () => {
    const { app, previewBrainContext } = fixture();
    const db = createFreshTestMemoryDatabase();
    try {
      mountKnowledgeAdminRoutes(app, new KnowledgeQueryService(db), () => {});
      for (const id of [context, "review-preview"]) {
        const markdown = `<claim id="intro" refs="">Draft for ${id}.</claim>`;
        saveKnowledgeNode(
          db,
          { id, kind: "wiki", title: id, markdown, inputVersions: {}, expectedRevision: 0 },
          1,
        );
        const response = await app.request(`/admin/brain/knowledge/${id}?editing=1`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ id, kind: "wiki", markdown });
      }
      expect(previewBrainContext).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  test("accepts only one original identity for the owner and checks the visible policy", async () => {
    const { state, post, recordInspection } = fixture();
    const path = "record-inspection";
    expect((await post(path, { id: "source:schedule" })).status).toBe(400);
    expect((await post(path, { id: "schedule", query: "x" })).status).toBe(400);
    expect((await post(path, { id: "schedule" }, "")).status).toBe(403);
    state.operator = false;
    expect((await post(path, { id: "schedule" })).status).toBe(403);
    expect(recordInspection).not.toHaveBeenCalled();
    state.operator = true;
    const res = await post(path, { id: "schedule" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ title: "Glazing" });
    expect(recordInspection).toHaveBeenCalledWith(
      "schedule",
      1234,
      expect.objectContaining({
        tasksEnabled: true,
        settings: expect.objectContaining({ excludedSources: ["archive"] }),
      }),
    );
  });
  test("binds the waiting request only to the logged-in browser and rechecks on delivery", async () => {
    const { post, state, inspectNextBrainContext } = fixture();
    const next = "chat-context/next";
    expect((await post(next, {}, "")).status).toBe(403);
    expect(inspectNextBrainContext).not.toHaveBeenCalled();
    const response = await post(next, { key: "caller supplied" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "timeout" });
    const [key, signal, allowed] = inspectNextBrainContext.mock.calls[0]!;
    expect(key).not.toEqual("caller supplied");
    expect(key).not.toContain(csrf);
    expect(signal.aborted).toBe(false);
    state.operator = false;
    expect(allowed()).toBe(false);
    expect((await post(next, {})).status).toBe(403);
  });

  test("sends private index terms and live source restrictions only after validation", async () => {
    const { post, state, questionIndex } = fixture();
    const path = "question-index";
    expect((await post(path, {}, "")).status).toBe(403);
    expect((await post(path, { view: "none" })).status).toBe(400);
    expect((await post(path, { q: "q".repeat(241) })).status).toBe(400);
    expect((await post(path, { excludedSources: [] })).status).toBe(400);
    expect(questionIndex).not.toHaveBeenCalled();
    const response = await post(path, { q: "  studio ", view: "questions" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(questionIndex).toHaveBeenCalledWith({ q: "studio", view: "questions", limit: 8 }, [
      "archive",
    ]);
    state.visible = false;
    expect((await post(path, {})).status).toBe(404);
    expect(questionIndex).toHaveBeenCalledTimes(1);
  });
  test.each([context, checks, "review-preview"])(
    "protects %s before starting any reads",
    async (path) => {
      const { get, state, previewBrainContext, answerChecks } = fixture();
      expect((await get(path, "")).status).toBe(403);
      state.visible = false;
      expect((await get(path)).status).toBe(404);
      state.visible = true;
      state.operator = false;
      expect((await get(path)).status).toBe(403);
      state.operator = true;
      state.auth.scopes = [SCOPE_READ];
      expect((await get(path)).status).toBe(403);
      state.auth = { authMethod: "bearer", scopes: [SCOPE_ADMIN], deviceId: null, tokenId: null };
      expect((await get(path)).status).toBe(403);
      expect(previewBrainContext).not.toHaveBeenCalled();
      expect(answerChecks).not.toHaveBeenCalled();
    },
  );

  test("forwards the caller's time zone and signal without accepting an arbitrary query", async () => {
    const { get, state, previewBrainContext } = fixture();
    expect((await get(context + "?timeZone=Unknown")).status).toBe(400);
    expect((await get(context + "?timeZone=")).status).toBe(400);
    expect(previewBrainContext).not.toHaveBeenCalled();
    const response = await get(context + "?timeZone=UTC&query=irrelevant");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "empty" });
    expect(previewBrainContext).toHaveBeenCalledWith("UTC", expect.any(AbortSignal));
    state.agent = undefined;
    expect(await (await get(context)).json()).toEqual({ status: "unavailable" });
  });

  test("pairs evidence with the service's actual mode and an instant", async () => {
    const { get, answerChecks } = fixture();
    const response = await get(checks);
    expect(answerChecks).toHaveBeenCalledWith("ceramics", 1234, ["archive"], undefined);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      mode: "check_all_sources",
      asOf: 1234,
      revision: 3,
    });
  });

  test("only forwards a bounded answer-check cursor under the live owner scope", async () => {
    const { get, answerChecks } = fixture();
    for (const query of ["cursor=", "cursor=bad!", "cursor=" + "x".repeat(513), "limit=999"]) {
      expect((await get(checks + "?" + query)).status).toBe(400);
    }
    expect(answerChecks).not.toHaveBeenCalled();
    expect((await get(checks + "?cursor=next_batch-1")).status).toBe(200);
    expect(answerChecks).toHaveBeenCalledWith("ceramics", 1234, ["archive"], "next_batch-1");
  });

  test("refuses to start if the erasure marker is missing", async () => {
    const { get, state, answerChecks } = fixture();
    state.generation = -1;
    expect((await get(checks)).status).toBe(409);
    expect(answerChecks).not.toHaveBeenCalled();
  });

  test.each(["owner", "gate", "exclusions", "service", "erasure"])(
    "withholds an in-flight snapshot after a change to %s",
    async (change) => {
      const { get, state, answerChecks } = fixture();
      const read = answerChecks.getMockImplementation()!;
      answerChecks.mockImplementationOnce(async () => {
        if (change === "owner") state.operator = false;
        if (change === "erasure") state.generation++;
        if (change === "gate") state.visible = false;
        if (change === "exclusions") state.excluded.push("calendar");
        if (change === "service") state.agent = undefined;
        return read();
      });
      const response = await get(checks);
      expect(response.status).toBe(change === "owner" ? 403 : change === "gate" ? 404 : 409);
      expect(await response.text()).not.toContain("booking");
    },
  );
});
