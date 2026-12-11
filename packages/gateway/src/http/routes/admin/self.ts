// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { scope } from "../../scope.js";
import { validateJson } from "../../validate.js";
import { selfChoiceBody } from "../../schemas/index.js";
import type { AdminRoutesDeps } from "./internals.js";
import type { RouteApp } from "../types.js";

/**
 * Mount the operator-identity ("self") admin endpoints.
 *
 *   GET /admin/self/candidate
 *
 * Proposes who the operator is from their already-authenticated accounts when
 * no canonical self exists yet (the account email IS the source id), so a
 * Gmail-only install isn't left without one. It's a suggestion the operator
 * confirms, never an automatic election. See `computeSelfCandidate` for the
 * conservative rules.
 *
 *   PUT /admin/self   { personId } | { email } | { phone }
 *
 * The owner's answer, applied at once: the chosen person, or the person known
 * by the chosen address or number, becomes self (a new self when nobody is
 * known by it yet), and `config.self` records that self's identity so the next
 * start agrees, keeping any address or number already there that no other
 * person holds. No restart is needed. A config change that would be
 * refused (409 `MANAGED_SETTING`, or 400) leaves the database unchanged.
 */
export function mountSelfRoutes(app: RouteApp, deps: AdminRoutesDeps): void {
  app.get("/admin/self/candidate", scope.admin(), (c) => {
    return c.json({ candidate: deps.selfIdentity.candidate() });
  });

  app.put("/admin/self", scope.admin(), validateJson(selfChoiceBody), async (c) => {
    const { id, ...identity } = await deps.selfIdentity.elect(c.req.valid("json"));
    return c.json({ ok: true, personId: id, self: identity });
  });
}
