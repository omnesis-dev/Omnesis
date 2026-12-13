// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch's own hook, from the owner's watch page: where one connection
 * watch's firings go before any other route — a signed webhook the owner
 * types, or a Claude scheduled task — and the confirmation of a Claude task
 * an agent supplied with `create_watch`.
 *
 * A signed hook's secret is in an answer exactly twice: when the hook is made
 * and when it is rotated. A task's token is never in an answer. While the
 * Watches Lab feature is off, setting, rotating, confirming and testing answer
 * 404 like the rest of the watch surface, and nothing is delivered; a hook set
 * before the feature went off can still be read and removed.
 */

import { createLogger } from "@omnesis/core";
import { z } from "zod";
import {
  askConnectionChoices,
  getWatchHook,
  isAskConnection,
  newWatchHookSecret,
} from "../../mcp/events/watch-hook.js";
import { claudeTaskTriggerId, isClaudeTaskToken } from "../../mcp/events/claude-task.js";
import { sendWebhookTest } from "../../mcp/events/delivery-service.js";
import { webhookTestTarget } from "../../mcp/events/store.js";
import { TestSpacing } from "../../subscriptions/test-spacing.js";
import { BadRequestError, HttpError, NotFoundError } from "../errors.js";
import { scope } from "../scope.js";
import { requireStepUp } from "../step-up.js";
import { validateJson } from "../validate.js";
import { noStore } from "./oauth-access-shared.js";
import type { ConnectionWatchService } from "../../subscriptions/connection-watches.js";
import type { Db } from "../../data/types.js";
import type { WebhookTransport } from "../../mcp/events/webhook-transport.js";
import type { WriteGate } from "../../write-gate.js";
import type { RouteApp } from "./types.js";

const log = createLogger("gateway:http:watch-hooks");

/** Longest hook address accepted; the same bound MCP Events puts on a webhook. */
const MAX_HOOK_URL_CHARS = 2048;
const grantId = z.string().trim().min(1).max(200);
const hookId = z.string().min(1).max(200);

const watchHookBody = z.discriminatedUnion("format", [
  z.strictObject({
    format: z.literal("signed"),
    url: z.string().trim().min(1).max(MAX_HOOK_URL_CHARS),
  }),
  z.strictObject({
    format: z.literal("claude_task"),
    url: z.string().trim().min(1).max(MAX_HOOK_URL_CHARS),
    token: z.string().trim().min(1).max(1024),
    /** The connection that may ask about the firings; the watch's own when absent. */
    askGrantId: grantId.optional(),
  }),
]);

const confirmBody = z.strictObject({ askGrantId: grantId.optional() });

export interface WatchHookRoutesDeps {
  db: Db;
  writer: Pick<WriteGate, "setWatchHook" | "confirmWatchHook" | "removeWatchHook">;
  transport: WebhookTransport;
  connectionWatches: () => ConnectionWatchService | undefined;
  isEnabled: () => boolean;
  onChanged?: () => void;
  now?: () => number;
}

export function mountWatchHookRoutes(app: RouteApp, deps: WatchHookRoutesDeps): void {
  const now = deps.now ?? Date.now;
  const stepUp = requireStepUp();
  /** Tests of each watch's hook, spaced as route tests are. */
  const hookTests = new TestSpacing();

  const service = (): ConnectionWatchService => {
    const watches = deps.connectionWatches();
    if (!watches) throw new NotFoundError("Watches are not enabled.");
    return watches;
  };

  /**
   * The connection watch a hook belongs to, or a 404 for anything else. Only
   * reading and removing a hook reach a watch while the Lab feature is off.
   */
  const subjectOf = (watchId: string, whileOff = false) => {
    if (!whileOff && !deps.isEnabled()) throw new NotFoundError("Watches are not enabled.");
    const subject = service().hookSubject(watchId);
    if (!subject) throw new NotFoundError("This watch is not kept by a connected app.");
    return subject;
  };

  /** A connection the owner names as the one allowed to ask: a live one. */
  const askGrantOf = (requested: string | undefined, fallback: string): string => {
    const chosen = requested ?? fallback;
    if (!isAskConnection(deps.db, chosen, now())) {
      throw new BadRequestError("Choose a connection that is still connected.");
    }
    return chosen;
  };

  app.get("/admin/watch/watches/:id/hook", noStore, scope.admin(), (c) => {
    const watchId = c.req.param("id");
    subjectOf(watchId, true);
    const hook = getWatchHook(deps.db, watchId, now());
    if (!deps.isEnabled()) {
      if (!hook) throw new NotFoundError("Watches are not enabled.");
      return c.json({ hook, askConnections: [] });
    }
    return c.json({ hook, askConnections: askConnectionChoices(deps.db, now()) });
  });

  // Make the hook, move it, or switch its format. A signed hook's address is
  // the owner's own, so a private or Tailscale one is accepted; a Claude task
  // is only ever Anthropic's trigger address.
  app.put(
    "/admin/watch/watches/:id/hook",
    noStore,
    scope.portalAdmin(),
    stepUp,
    validateJson(watchHookBody),
    async (c) => {
      const watchId = c.req.param("id");
      const subject = subjectOf(watchId);
      const body = c.req.valid("json");
      let secret: string;
      let askGrantId: string | null = null;
      if (body.format === "signed") {
        if (!deps.transport.acceptsUrl(body.url, { ownerEntered: true })) {
          throw new BadRequestError(
            "Use an http or https address with no user name, password or fragment, such as https://hooks.example.com/omnesis.",
          );
        }
        secret = newWatchHookSecret();
      } else {
        const origin = service().claudeTaskOrigin;
        if (claudeTaskTriggerId(body.url, origin) === null) {
          throw new BadRequestError(
            `Paste the task's API trigger address exactly as Claude shows it: ${origin}/v1/claude_code/routines/trig_…/fire.`,
          );
        }
        if (!isClaudeTaskToken(body.token)) {
          throw new BadRequestError("Paste the task's API token exactly as Claude shows it.");
        }
        secret = body.token;
        askGrantId = askGrantOf(body.askGrantId, subject.grantId);
      }
      const result = await deps.writer.setWatchHook({
        grantId: subject.grantId,
        watchId,
        format: body.format,
        url: body.url,
        secret,
        rotate: false,
        purpose: subject.purpose,
        askGrantId,
        actorTokenId: c.get("auth").tokenId ?? null,
        now: now(),
      });
      if (result.outcome === "not_found")
        throw new NotFoundError("This watch's connection is gone.");
      deps.onChanged?.();
      log.info(`Watch ${watchId} hook ${result.hook.id} saved as ${result.hook.format}`);
      return c.json(
        { hook: result.hook, ...(result.secret ? { secret: result.secret } : {}) },
        result.secret ? 201 : 200,
      );
    },
  );

  // A new signing secret for a signed hook, shown once; the old one keeps
  // signing beside it for a day.
  app.post(
    "/admin/watch/watches/:id/hook/rotate",
    noStore,
    scope.portalAdmin(),
    stepUp,
    async (c) => {
      const watchId = c.req.param("id");
      const subject = subjectOf(watchId);
      const current = getWatchHook(deps.db, watchId, now());
      if (!current || current.format !== "signed") {
        throw new NotFoundError("This watch has no signed hook.");
      }
      const result = await deps.writer.setWatchHook({
        grantId: subject.grantId,
        watchId,
        format: "signed",
        url: current.url,
        secret: newWatchHookSecret(),
        rotate: true,
        purpose: subject.purpose,
        askGrantId: null,
        actorTokenId: c.get("auth").tokenId ?? null,
        now: now(),
      });
      if (result.outcome === "not_found")
        throw new NotFoundError("This watch's connection is gone.");
      log.info(`Watch ${watchId} hook ${result.hook.id} has a new signing secret`);
      return c.json({ hook: result.hook, secret: result.secret });
    },
  );

  // The owner confirms the Claude task an agent supplied, and picks the
  // connection that may ask about its firings. The apps confirm it too, with
  // their admin token, under the same passkey step-up as the portal.
  app.post(
    "/admin/watch/watches/:id/hook/confirm",
    noStore,
    scope.admin(),
    stepUp,
    validateJson(confirmBody),
    async (c) => {
      const watchId = c.req.param("id");
      const subject = subjectOf(watchId);
      const askGrantId = askGrantOf(c.req.valid("json").askGrantId, subject.grantId);
      const hook = await deps.writer.confirmWatchHook({
        watchId,
        askGrantId,
        actorTokenId: c.get("auth").tokenId ?? null,
        now: now(),
      });
      if (!hook) throw new NotFoundError("This watch has no Claude task waiting to be confirmed.");
      deps.onChanged?.();
      log.info(`Watch ${watchId} hook ${hook.id} confirmed by the owner`);
      return c.json({ hook });
    },
  );

  // Removing only narrows what a watch delivers, so the apps may do it too:
  // it is how they decline a Claude task an agent supplied. An app names the
  // task it declines (`awaitingHookId`, the hook's id as its watch request
  // shows it), so a task confirmed meanwhile stays: 409 when that task no
  // longer waits. Without it, whatever hook the watch has is removed.
  app.delete("/admin/watch/watches/:id/hook", noStore, scope.admin(), async (c) => {
    const watchId = c.req.param("id");
    subjectOf(watchId, true);
    const awaitingHookId = c.req.query("awaitingHookId");
    if (awaitingHookId !== undefined && !hookId.safeParse(awaitingHookId).success) {
      throw new BadRequestError("Name the waiting task by the id its watch request shows.");
    }
    const removed = await deps.writer.removeWatchHook({
      watchId,
      reason: "removed by the owner",
      ...(awaitingHookId === undefined ? {} : { awaitingHookId }),
      actorTokenId: c.get("auth").tokenId ?? null,
      now: now(),
    });
    if (!removed && awaitingHookId !== undefined && getWatchHook(deps.db, watchId, now())) {
      throw new HttpError(409, "TASK_NOT_AWAITING", "This task no longer waits for you.");
    }
    if (!removed) throw new NotFoundError("This watch has no hook.");
    deps.onChanged?.();
    log.info(`Watch ${watchId} hook removed`);
    return c.json({ removed: true });
  });

  // One test through the hook itself, sent now and outside the outbox, so the
  // owner sees at once whether it is accepted. A suspended hook is tried too:
  // a test is how the owner finds out the receiver is back. A Claude task is
  // sent a message that says it is a test and names no firing.
  app.post("/admin/watch/watches/:id/hook/test", noStore, scope.portalAdmin(), async (c) => {
    const watchId = c.req.param("id");
    const subject = subjectOf(watchId);
    const at = now();
    const hook = getWatchHook(deps.db, watchId, at);
    const target = hook ? webhookTestTarget(deps.db, hook.id, subject.grantId, at) : null;
    if (!hook || !target) throw new NotFoundError("This watch has no hook.");
    if (!hookTests.take(watchId, at)) {
      throw new HttpError(
        429,
        "TOO_MANY_REQUESTS",
        "A test of this watch was just sent. Try again in a few seconds.",
      );
    }
    const result = await sendWebhookTest(deps.transport, target, {
      watchId,
      condition: "A test firing sent from Omnesis.",
      label: subject.label,
      now: at,
    });
    log.info(
      `Watch ${watchId} hook test to ${result.host}: ${result.delivered ? "delivered" : `not delivered (${result.failure ?? "unknown"})`}`,
    );
    return c.json({ result });
  });
}
