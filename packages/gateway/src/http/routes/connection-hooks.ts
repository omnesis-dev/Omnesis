// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The hook the owner sets on a connection: the address where the connection's
 * host receives the watch firings no webhook of the watch's keeper takes.
 * Read and set from the portal's Settings → Access.
 *
 * The signing secret is in an answer exactly twice: when the hook is made and
 * when it is rotated. While the Watches Lab feature is off, setting, rotating
 * and testing answer 404 like the rest of the watch surface, and nothing is
 * delivered to the hook; a hook set before the feature went off can still be
 * read and removed, so the owner is never left with one they cannot see.
 */

import { createLogger } from "@omnesis/core";
import { z } from "zod";
import { getConnectionGrant } from "../../access/store-levels.js";
import { getConnectionHook, newConnectionHookSecret } from "../../mcp/events/connection-hook.js";
import { sendWebhookTest } from "../../mcp/events/delivery-service.js";
import { webhookTestTarget } from "../../mcp/events/store.js";
import { TestSpacing } from "../../subscriptions/test-spacing.js";
import { BadRequestError, HttpError, NotFoundError } from "../errors.js";
import { oauthApprovalId } from "../schemas/oauth-access.js";
import { scope } from "../scope.js";
import { requireStepUp } from "../step-up.js";
import { validateJson } from "../validate.js";
import { noStore } from "./oauth-access-shared.js";
import type { Db } from "../../data/types.js";
import type { WebhookTransport } from "../../mcp/events/webhook-transport.js";
import type { WriteGate } from "../../write-gate.js";
import type { RouteApp } from "./types.js";

const log = createLogger("gateway:http:connection-hooks");

/** Longest hook address accepted; the same bound MCP Events puts on a webhook. */
const MAX_HOOK_URL_CHARS = 2048;

const connectionHookBody = z.strictObject({
  url: z.string().trim().min(1).max(MAX_HOOK_URL_CHARS),
});

export interface ConnectionHookRoutesDeps {
  db: Db;
  writer: Pick<WriteGate, "setConnectionHook" | "removeConnectionHook">;
  transport: WebhookTransport;
  isEnabled: () => boolean;
  now?: () => number;
}

export function mountConnectionHookRoutes(app: RouteApp, deps: ConnectionHookRoutesDeps): void {
  const now = deps.now ?? Date.now;
  const stepUp = requireStepUp();
  /** Tests of each connection's hook, spaced as route tests are. */
  const hookTests = new TestSpacing();

  /**
   * The connection's live grant id, or a 404 for anything else. Only reading
   * and removing a hook reach a connection while the Lab feature is off.
   */
  const grantOf = (id: string, whileOff = false): string => {
    if (!whileOff && !deps.isEnabled()) throw new NotFoundError("Watches are not enabled.");
    const connectionId = oauthApprovalId.safeParse(id);
    const grant = connectionId.success
      ? getConnectionGrant(deps.db, connectionId.data, now())
      : null;
    if (!grant) throw new NotFoundError("No such connection.");
    return grant.id;
  };

  app.get("/admin/access/connections/:id/hook", noStore, scope.admin(), (c) => {
    const grantId = grantOf(c.req.param("id"), true);
    const hook = getConnectionHook(deps.db, grantId, now());
    if (!hook && !deps.isEnabled()) throw new NotFoundError("Watches are not enabled.");
    return c.json({ hook });
  });

  // Make the hook, or move it to another address. The owner typed the
  // address, so a private or Tailscale one is accepted: the hook reaches what
  // the owner's own network reaches, which an app's webhook never does.
  app.put(
    "/admin/access/connections/:id/hook",
    noStore,
    scope.portalAdmin(),
    stepUp,
    validateJson(connectionHookBody),
    async (c) => {
      const grantId = grantOf(c.req.param("id"));
      const { url } = c.req.valid("json");
      if (!deps.transport.acceptsUrl(url, { ownerEntered: true })) {
        throw new BadRequestError(
          "Use an http or https address with no user name, password or fragment, such as https://agents.example.com/omnesis.",
        );
      }
      const result = await deps.writer.setConnectionHook({
        grantId,
        url,
        secret: newConnectionHookSecret(),
        rotate: false,
        actorTokenId: c.get("auth").tokenId ?? null,
        now: now(),
      });
      if (result.outcome === "not_found") throw new NotFoundError("No such connection.");
      log.info(`Connection hook ${result.hook.id} saved at ${result.hook.host}`);
      return c.json(
        { hook: result.hook, ...(result.secret ? { secret: result.secret } : {}) },
        result.secret ? 201 : 200,
      );
    },
  );

  // A new signing secret, shown once; the old one keeps signing beside it for
  // a day so the host can switch over without missing a firing.
  app.post(
    "/admin/access/connections/:id/hook/rotate",
    noStore,
    scope.portalAdmin(),
    stepUp,
    async (c) => {
      const grantId = grantOf(c.req.param("id"));
      const current = getConnectionHook(deps.db, grantId, now());
      if (!current) throw new NotFoundError("This connection has no hook.");
      const result = await deps.writer.setConnectionHook({
        grantId,
        url: current.url,
        secret: newConnectionHookSecret(),
        rotate: true,
        actorTokenId: c.get("auth").tokenId ?? null,
        now: now(),
      });
      if (result.outcome === "not_found") throw new NotFoundError("No such connection.");
      log.info(`Connection hook ${result.hook.id} has a new signing secret`);
      return c.json({ hook: result.hook, secret: result.secret });
    },
  );

  app.delete("/admin/access/connections/:id/hook", noStore, scope.portalAdmin(), async (c) => {
    const grantId = grantOf(c.req.param("id"), true);
    const removed = await deps.writer.removeConnectionHook({
      grantId,
      actorTokenId: c.get("auth").tokenId ?? null,
      now: now(),
    });
    if (!removed) throw new NotFoundError("This connection has no hook.");
    log.info(`Connection hook removed from grant ${grantId}`);
    return c.json({ removed: true });
  });

  // One signed test firing, sent now and outside the outbox, so the owner
  // sees at once whether the host accepts it. A suspended hook is tried too:
  // a test is how the owner finds out the host is back.
  app.post("/admin/access/connections/:id/hook/test", noStore, scope.portalAdmin(), async (c) => {
    const grantId = grantOf(c.req.param("id"));
    const at = now();
    const hook = getConnectionHook(deps.db, grantId, at);
    const target = hook ? webhookTestTarget(deps.db, hook.id, grantId, at) : null;
    if (!target) throw new NotFoundError("This connection has no hook.");
    if (!hookTests.take(grantId, at)) {
      throw new HttpError(
        429,
        "TOO_MANY_REQUESTS",
        "A test of this connection's hook was just sent. Try again in a few seconds.",
      );
    }
    const result = await sendWebhookTest(deps.transport, target, {
      watchId: "test",
      condition: "A test firing sent from Omnesis.",
      label: null,
      now: at,
    });
    log.info(
      `Connection hook test to ${result.host}: ${result.delivered ? "delivered" : `not delivered (${result.failure ?? "unknown"})`}`,
    );
    return c.json({ result });
  });
}
