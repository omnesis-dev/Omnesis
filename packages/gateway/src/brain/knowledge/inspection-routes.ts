// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { hostTimeZone, MAX_TIME_ZONE_LENGTH, normalizeTimeZone } from "@omnesis/core";
import { bodyLimit } from "hono/body-limit";
import { BadRequestError, ConflictError, ForbiddenError } from "../../http/errors.js";
import { scope } from "../../http/scope.js";
import {
  answerChecksQuery,
  questionIndexBody,
  recordInspectionBody,
} from "../../http/schemas/brain-inspection.js";
import { inspectionSession } from "../../http/inspection-session.js";
import { validateJson, validateQuery } from "../../http/validate.js";
import type { AppEnv, PortalSessionAuthContext, RouteApp } from "../../http/routes/types.js";
import type { AgentService } from "../../agent/service.js";
import type { Context } from "hono";
import type { ReviewInspectionOptions } from "./review-inspection.js";
import type { KnowledgeQueryService } from "./query-service.js";

type PreviewAgent = Pick<
  AgentService,
  "previewBrainContext" | "useBrainKnowledgeMode" | "inspectNextBrainContext"
>;

export interface BrainInspection {
  getAgent(): PreviewAgent | undefined;
  erasureGeneration(): number;
  options(): ReviewInspectionOptions;
  isOperator(auth: PortalSessionAuthContext, cookie: string | undefined): boolean;
}

/** Owner chat material is narrower than the general admin library. Revalidate
 * the session, live service and source policy after crossing the worker boundary. */
export function mountInspectionRoutes(
  app: RouteApp,
  query: Pick<
    KnowledgeQueryService,
    "answerChecks" | "questionIndex" | "reviewInspection" | "recordInspection"
  >,
  inspection: BrainInspection,
  requireVisible: () => void,
  now: () => number,
): void {
  async function inspect<T>(
    c: Context<AppEnv>,
    read: (
      agent: PreviewAgent | undefined,
      options: ReviewInspectionOptions,
      authorized: () => boolean,
    ) => Promise<T>,
  ): Promise<T> {
    c.header("Cache-Control", "no-store");
    const requireOwner = (): void => {
      requireVisible();
      const auth = c.get("auth");
      if (
        auth.authMethod !== "portal-session" ||
        !inspection.isOperator(auth, c.req.header("Cookie"))
      ) {
        throw new ForbiddenError();
      }
    };
    requireOwner();
    const agent = inspection.getAgent();
    const options = inspection.options();
    // Deletion can invalidate the worker's snapshot even when no setting changed.
    const generation = inspection.erasureGeneration();
    if (generation < 0) throw new ConflictError("Inspection unavailable");
    const validate = () => {
      requireOwner();
      if (
        inspection.erasureGeneration() !== generation ||
        inspection.getAgent() !== agent ||
        !isDeepStrictEqual(inspection.options(), options)
      ) {
        throw new ConflictError("Context changed during inspection");
      }
    };
    const result = await read(agent, options, () => {
      try {
        validate();
        return !c.req.raw.signal.aborted;
      } catch {
        return false;
      }
    });
    validate();
    return result;
  }

  app.get("/admin/brain/inspection/chat-context", scope.portalAdmin(), async (c) => {
    const result = await inspect(c, async (agent) => {
      const requested = c.req.query("timeZone");
      const zone = requested === undefined ? hostTimeZone() : normalizeTimeZone(requested);
      if (!zone || (requested && requested.length > MAX_TIME_ZONE_LENGTH)) {
        throw new BadRequestError("Invalid timeZone");
      }
      if (!agent) return { status: "unavailable" } as const;
      return agent.previewBrainContext(zone, c.req.raw.signal);
    });
    return c.json(result);
  });

  // The open request itself is the subscription. No retrospective lookup,
  // supplied conversation id or server-side history of owner prompts.
  app.post("/admin/brain/inspection/chat-context/next", scope.portalAdmin(), async (c) => {
    const result = await inspect(c, async (agent, _options, authorized) => {
      const key = inspectionSession(c.get("auth"));
      if (!key) throw new ForbiddenError();
      if (!agent) return { status: "unavailable" } as const;
      return agent.inspectNextBrainContext(key, c.req.raw.signal, authorized);
    });
    return c.json(result);
  });

  // A search can contain personal names. Keep it out of request URLs and logs.
  app.post(
    "/admin/brain/inspection/question-index",
    scope.portalAdmin(),
    bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: "Request too large" }, 413) }),
    validateJson(questionIndexBody),
    async (c) => {
      const result = await inspect(c, async (_agent, { settings }) =>
        query.questionIndex(c.req.valid("json"), settings.excludedSources),
      );
      return c.json(result);
    },
  );

  app.post(
    "/admin/brain/inspection/record-inspection",
    scope.portalAdmin(),
    bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "Request too large" }, 413) }),
    validateJson(recordInspectionBody),
    async (c) => {
      const result = await inspect(c, (_agent, options) =>
        query.recordInspection(c.req.valid("json").id, now(), options),
      );
      return c.json(result);
    },
  );
  app.get("/admin/brain/inspection/review-preview", scope.portalAdmin(), async (c) => {
    const result = await inspect(c, (_agent, options) => query.reviewInspection(now(), options));
    return c.json(result);
  });

  app.get(
    "/admin/brain/inspection/:id/answer-checks",
    scope.portalAdmin(),
    validateQuery(answerChecksQuery),
    async (c) => {
      const result = await inspect(c, async (agent, { settings }) => {
        const asOf = now();
        const snapshot = await query.answerChecks(
          c.req.param("id"),
          asOf,
          settings.excludedSources,
          c.req.valid("query").cursor,
        );
        return { ...snapshot, asOf, mode: agent?.useBrainKnowledgeMode ?? null };
      });
      return c.json(result);
    },
  );
}
