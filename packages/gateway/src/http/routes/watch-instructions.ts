// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A connection's watch's instructions, from the owner's watch page: what the
 * agent said to do when the watch fires, and a change it asked for since,
 * which the owner approves or declines. Until the owner decides, the
 * approved version keeps serving firings; declining keeps it.
 *
 * A decision names the change it is about, so a newer change the agent asked
 * for while the owner read an older one is never decided unseen. While the
 * Watches Lab feature is off, every route answers 404 like the rest of the
 * watch surface.
 */

import { createLogger } from "@omnesis/core";
import { z } from "zod";
import { NotFoundError } from "../errors.js";
import { scope } from "../scope.js";
import { appWithoutStepUp, requireStepUp, stepUpRequired } from "../step-up.js";
import { validateJson } from "../validate.js";
import { noStore } from "./oauth-access-shared.js";
import type { ConnectionWatchService } from "../../subscriptions/connection-watches.js";
import type { WatchInstructionsState } from "../../subscriptions/watch-instructions.js";
import type { WriteGate } from "../../write-gate.js";
import type { RouteApp } from "./types.js";

const log = createLogger("gateway:http:watch-instructions");

const decideBody = z.strictObject({
  changeId: z.string().trim().min(1).max(200),
  decision: z.enum(["approve", "keep"]),
});

export interface WatchInstructionsRoutesDeps {
  writer: Pick<WriteGate, "decideWatchInstructionsChange">;
  connectionWatches: () => ConnectionWatchService | undefined;
  isEnabled: () => boolean;
  /** The owner decided a change: tell the owner's surfaces and the agent that keeps the watch. */
  onDecided?: (watchId: string) => void;
  now?: () => number;
}

/**
 * The state as the portal and apps read it: times as ISO strings. A waiting
 * change says whether approving it will ask this caller for a passkey.
 */
function document(state: WatchInstructionsState, approveNeedsStepUp = false) {
  return {
    instructions: state.current.instructions,
    prefer: state.current.prefer,
    change:
      state.change === null
        ? null
        : {
            id: state.change.id,
            instructions: state.change.instructions,
            prefer: state.change.prefer,
            requestedAt: new Date(state.change.requestedAt).toISOString(),
            stepUpRequired: approveNeedsStepUp,
          },
  };
}

export function mountWatchInstructionsRoutes(
  app: RouteApp,
  deps: WatchInstructionsRoutesDeps,
): void {
  const now = deps.now ?? Date.now;
  // Approving the agent's change loosens what a firing tells it to do;
  // keeping the current instructions does not. Decided with the same
  // authority as a watch approval: the portal, or a paired app with the admin
  // scope, and an app that did not say it can confirm with a passkey is
  // exempt from the step-up as it is for watch approvals (see
  // `APP_STEP_UP_HEADER`).
  const guard = requireStepUp(
    (body) => (body as { decision?: unknown } | null)?.decision === "keep",
  );
  const stepUp: typeof guard = (c, next) => (appWithoutStepUp(c) ? next() : guard(c, next));

  const stateOf = (watchId: string): WatchInstructionsState => {
    const service = deps.isEnabled() ? deps.connectionWatches() : undefined;
    if (!service) throw new NotFoundError("Watches are not enabled.");
    const state = service.ownerInstructions(watchId);
    if (!state) throw new NotFoundError("This watch is not kept by a connected app.");
    return state;
  };

  app.get("/admin/watch/watches/:id/instructions", noStore, scope.admin(), (c) =>
    c.json(document(stateOf(c.req.param("id")), stepUpRequired(c) && !appWithoutStepUp(c))),
  );

  app.post(
    "/admin/watch/watches/:id/instructions/decide",
    noStore,
    scope.admin(),
    stepUp,
    validateJson(decideBody),
    async (c) => {
      const watchId = c.req.param("id");
      stateOf(watchId);
      const body = c.req.valid("json");
      const result = await deps.writer.decideWatchInstructionsChange({
        watchId,
        changeId: body.changeId,
        decision: body.decision,
        actorTokenId: c.get("auth").tokenId ?? null,
        now: now(),
      });
      if (result.outcome === "none") {
        throw new NotFoundError(
          "That change no longer waits: the agent may have asked for another. Reload the watch.",
        );
      }
      log.info(
        `Watch ${watchId} instructions change ${result.outcome === "approved" ? "approved" : "declined"} by the owner`,
      );
      deps.onDecided?.(watchId);
      return c.json(document(result.state));
    },
  );
}
