// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The owner's view of what connected agents did with watches: the webhooks
 * they registered, and a timeline of their watch calls and of what Omnesis
 * delivered to them. Read by the portal's Audit → Watches tab.
 *
 * Both routes answer 404 while the Watches Lab feature is off, like the rest
 * of the watch surface.
 */

import { buildPage, clampLimit } from "@omnesis/types";
import { BadRequestError, NotFoundError } from "../errors.js";
import { decodePageCursor, encodePageCursor } from "../pagination-cursor.js";
import { scope } from "../scope.js";
import { listWatchAgentActivity, listWatchAgentWebhooks } from "../../mcp/events/activity.js";
import { listAgentWatchRequests } from "../../subscriptions/agent-watch-requests.js";
import { noStore } from "./oauth-access-shared.js";
import type { ConnectionWatchService } from "../../subscriptions/connection-watches.js";
import type { Db } from "../../data/types.js";
import type { RouteApp } from "./types.js";

const ACTIVITY_CURSOR_SCOPE = "watch-agent-activity";
const WEBHOOK_LIST_LIMIT = 100;

export interface McpWatchActivityRoutesDeps {
  db: Db;
  isEnabled: () => boolean;
  /** The connection-watch service, which knows the requests still compiling. */
  connectionWatches?: () =>
    Pick<ConnectionWatchService, "compiling" | "describe" | "ownerLifecycle"> | undefined;
  now?: () => number;
}

export function mountMcpWatchActivityRoutes(app: RouteApp, deps: McpWatchActivityRoutesDeps): void {
  const requireEnabled = () => {
    if (!deps.isEnabled()) throw new NotFoundError("Watches are not enabled.");
  };

  // Agents' requests that are not a watch yet: still compiling, or ended
  // without one. Everything after that is on the approvals and watch lists.
  app.get("/admin/watch/agents/requests", noStore, scope.admin(), (c) => {
    requireEnabled();
    const compiling = deps.connectionWatches?.()?.compiling() ?? [];
    return c.json({
      requests: listAgentWatchRequests(deps.db, compiling, (deps.now ?? Date.now)()),
    });
  });

  app.get("/admin/watch/agents/requests/:id/status", noStore, scope.admin(), (c) => {
    requireEnabled();
    const lifecycle = deps.connectionWatches?.()?.ownerLifecycle(c.req.param("id"));
    if (!lifecycle) throw new NotFoundError("No such watch request.");
    return c.json(lifecycle);
  });

  app.get("/admin/watch/agents/webhooks", noStore, scope.admin(), (c) => {
    requireEnabled();
    return c.json({ webhooks: listWatchAgentWebhooks(deps.db, WEBHOOK_LIST_LIMIT) });
  });

  app.get("/admin/watch/agents/activity", noStore, scope.admin(), (c) => {
    requireEnabled();
    const limit = clampLimit(c.req.query("limit"), { default: 50, max: 200 });
    // One watch's rows only. A cursor is bound to the view it came from, so a
    // filtered page's cursor never continues the unfiltered list.
    const watchId = c.req.query("watchId")?.trim() || undefined;
    if (watchId !== undefined && watchId.length > 200) throw new BadRequestError("Invalid watchId");
    const cursorScope =
      watchId === undefined ? ACTIVITY_CURSOR_SCOPE : `${ACTIVITY_CURSOR_SCOPE}:${watchId}`;
    const after = decodePageCursor(c.req.query("cursor"), cursorScope, (payload) => {
      const candidate = payload as { at?: unknown; id?: unknown } | null;
      return typeof candidate?.at === "number" && typeof candidate.id === "string"
        ? { at: candidate.at, id: candidate.id }
        : null;
    });
    const watches = deps.connectionWatches?.();
    const page = listWatchAgentActivity(deps.db, {
      limit,
      ...(after ? { after } : {}),
      ...(watchId !== undefined ? { watchId } : {}),
      ...(watches ? { describeWatch: (watchId: string) => watches.describe(watchId) } : {}),
    });
    // `watchId` echoes the filter, which tells a client this gateway applied
    // it; one that ignores the parameter answers without it.
    return c.json({
      ...buildPage(page.items, {
        hasMore: page.next !== null,
        limit,
        ...(page.next ? { nextCursor: encodePageCursor(cursorScope, page.next) } : {}),
      }),
      ...(watchId !== undefined ? { watchId } : {}),
    });
  });
}
