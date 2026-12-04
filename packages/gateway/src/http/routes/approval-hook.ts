// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { bodyLimit } from "hono/body-limit";
import {
  ApprovalHookError,
  approvalHookConfigureSchema,
  approvalHookDecisionSchema,
  type ApprovalHookService,
} from "../../privacy/approval-hook.js";
import { BadRequestError, HttpError, ServiceUnavailableError } from "../errors.js";
import { scope } from "../scope.js";
import { requireStepUp } from "../step-up.js";
import { validateJson } from "../validate.js";
import type { MiddlewareHandler } from "hono";
import type { AppEnv, RouteApp } from "./types.js";

/** Translate before Hono's error handler consumes a rejected service call. */
async function callHook<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ApprovalHookError) {
      throw new HttpError(error.status, "APPROVAL_HOOK_ERROR", error.message);
    }
    throw error;
  }
}

/** Owner settings and a separate decision-only credential boundary. */
export function mountApprovalHookRoutes(
  app: RouteApp,
  deps: {
    service?: ApprovalHookService;
    ready?: Promise<void>;
    onDecided?: () => void;
  },
): void {
  const boundary: MiddlewareHandler<AppEnv> = async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (new URL(c.req.url).protocol !== "https:") {
      throw new HttpError(400, "HTTPS_REQUIRED", "Approval hooks require HTTPS.");
    }
    await callHook(() => deps.ready);
    await next();
  };
  const service = () => {
    if (!deps.service) throw new ServiceUnavailableError("Approval hooks are unavailable.");
    return deps.service;
  };
  const bounded = bodyLimit({ maxSize: 16_384 });
  app.get("/admin/privacy/approval-hook", scope.admin(), boundary, async (c) => {
    return c.json(await callHook(() => service().settings()));
  });
  app.put(
    "/admin/privacy/approval-hook",
    scope.admin(),
    boundary,
    bounded,
    requireStepUp(),
    validateJson(approvalHookConfigureSchema),
    async (c) => c.json(await callHook(() => service().configure(c.req.valid("json")))),
  );
  app.post(
    "/admin/privacy/approval-hook/rotate",
    scope.admin(),
    boundary,
    bounded,
    requireStepUp(),
    async (c) => c.json(await callHook(() => service().rotate())),
  );
  app.delete("/admin/privacy/approval-hook", scope.admin(), boundary, async (c) => {
    await callHook(() => service().revoke());
    return c.body(null, 204);
  });
  app.post(
    "/privacy/approval-hook/decisions",
    // This credential is intentionally separate from gateway tokens: neither
    // gateway admin nor a portal cookie substitutes for the hook bearer.
    scope.public(),
    boundary,
    bounded,
    // Reject lossy UTF-8 decoding before caching text. The digest must cover
    // the bytes received, including for malformed or BOM-prefixed content.
    async (c, next) => {
      const bytes = await c.req.arrayBuffer();
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        throw new BadRequestError("Approval decisions must be valid UTF-8 JSON.");
      }
      if (text.startsWith("\uFEFF")) {
        throw new BadRequestError("Approval decisions must not contain a UTF-8 byte order mark.");
      }
      await c.req.text();
      await next();
    },
    validateJson(approvalHookDecisionSchema),
    async (c) => {
      const authorization = c.req.header("Authorization") ?? "";
      const result = await callHook(async () =>
        service().decide(
          authorization.startsWith("Bearer ") ? authorization.slice(7) : "",
          c.req.valid("json"),
          {
            method: c.req.method,
            url: c.req.url,
            body: await c.req.text(),
            headers: c.req.raw.headers,
          },
        ),
      );
      deps.onDecided?.();
      return c.json(result);
    },
  );
}
