// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { normalizeEmail, normalizePhone } from "@omnesis/core";
import { scope } from "../../scope.js";
import { computeSelfCandidate, type SelfChoice } from "../../../domain/SelfIdentity.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../errors.js";
import type { AdminRoutesDeps } from "./internals.js";
import type { RouteApp } from "../types.js";

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const choiceSchema = z.union([
  z.object({ personId: z.string().min(1) }).strict(),
  z.object({ email: z.string().min(1) }).strict(),
  z.object({ phone: z.string().min(1) }).strict(),
]);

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
 * known by it yet), and `config.self` is replaced with that self's identity so
 * the next start agrees. No restart is needed.
 */
export function mountSelfRoutes(app: RouteApp, deps: AdminRoutesDeps): void {
  app.get("/admin/self/candidate", scope.admin(), (c) => {
    return c.json({ candidate: computeSelfCandidate(deps.db, deps.getConfig?.().self) });
  });

  app.put("/admin/self", scope.admin(), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new BadRequestError("Invalid JSON body");
    }
    const parsed = choiceSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestError("Send exactly one of personId, email or phone");
    }
    const choice: SelfChoice = parsed.data;
    if ("personId" in choice) {
      const exists = deps.db.prepare("SELECT 1 FROM people WHERE id = ?").get(choice.personId);
      if (!exists) throw new NotFoundError("No such person");
    } else if ("email" in choice) {
      if (!EMAIL_SHAPE.test(normalizeEmail(choice.email.trim()))) {
        throw new BadRequestError("Not an email address");
      }
    } else if (!normalizePhone(choice.phone.trim())) {
      throw new BadRequestError("Not a phone number");
    }

    const { id, ...identity } = await deps.writeGate.electSelf(choice);
    if (deps.updateConfig) {
      const res = await deps.updateConfig((current) => ({ ...current, self: identity }));
      if (!res.ok) throw new ValidationError("Validation failed", res.errors);
    }
    return c.json({ ok: true, personId: id, self: identity });
  });
}
