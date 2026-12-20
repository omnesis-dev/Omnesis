// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Omnesis approval page an MCP elicitation in link mode, or the approval
 * card, sends the owner to: `/portal/approval-link#<link>` on the gateway's
 * own origin. The link id is a secret the agent's client was handed for one
 * approval (`privacy/chat-approvals.ts`); on its own it shows that approval's
 * in-chat view, never the held answer, because the agent's client holds the
 * link too. The owner reads the held answer on the page itself: it comes with
 * the page to their portal session, and otherwise after their passkey
 * (`POST /devices/approval-link/:link/answer/options`, then
 * `POST /devices/approval-link/:link/answer` with the assertion).
 *
 * Deciding on the page takes one of two credentials, so the decision comes
 * from the owner rather than from whoever holds the link:
 *
 * - the owner's passkey, confirmed on this page for exactly this decision
 *   (`POST /devices/approval-link/:link/options`, then
 *   `POST /devices/approval-link/:link` with the assertion), checked by the
 *   same `verifyStepUp` as every other step-up, bound to the link and the
 *   decision; or
 * - the owner's portal session (`POST /admin/approval-link/:link`, with the
 *   portal's CSRF token), as the portal's own approval buttons take it.
 *
 * Approving a watch, a change of its instructions or its agent's task needs
 * the passkey whenever the gateway asks for one on loosening actions; a
 * session alone is then refused with `passkey_required`. Denying never needs
 * more than the session or the passkey.
 */

import { createHash } from "node:crypto";
import { assertNever } from "@omnesis/core";
import { scopeSatisfies, SCOPE_ADMIN } from "@omnesis/types";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  gatewayPasskeySignInProofSchema,
  gatewayPasskeyStepUpBinding,
  type GatewayEnrollment,
} from "@omnesis/cloud-relay";
import { RateLimiter } from "../rate-limit.js";
import { HttpError } from "./errors.js";
import { scope } from "./scope.js";
import { validateJson } from "./validate.js";
import { clientIp } from "./routes/admin/internals.js";
import type { Context } from "hono";
import type {
  ChatApproval,
  ChatApprovalOutcome,
  ChatApprovalService,
} from "../privacy/chat-approvals.js";
import type { AppEnv, RouteApp } from "./routes/types.js";

const LINK_ID = /^[A-Za-z0-9_-]{22,64}$/;

/** The approval page for `linkId` on `origin`. */
export function approvalLinkUrl(origin: string, linkId: string): string {
  return new URL(`/portal/approval-link#${linkId}`, origin).href;
}

export interface ApprovalLinkDeps {
  service: ChatApprovalService;
  /** The linked account's enrollment, whose passkey confirms a decision; undefined without one. */
  enrollment(): GatewayEnrollment | undefined;
}

/** A decision on the page: what it decides, and the revision of the request it showed. */
const decisionBody = z
  .object({ decision: z.enum(["approve", "deny"]), revision: z.string().min(1).max(128) })
  .strict();
const assertionBody = decisionBody.extend({ proof: gatewayPasskeySignInProofSchema }).strict();
type Decision = z.infer<typeof decisionBody>;

/** Reading the held answer with the passkey: the revision of the request the page showed. */
const answerBody = z.object({ revision: z.string().min(1).max(128) }).strict();
const answerAssertionBody = answerBody.extend({ proof: gatewayPasskeySignInProofSchema }).strict();

/**
 * What a passkey assertion for a decision on the page is bound to: the
 * page's own request, its decision on exactly the revision it showed, and no
 * device (the page has none).
 */
export function approvalLinkBinding(linkId: string, { decision, revision }: Decision): string {
  return gatewayPasskeyStepUpBinding({
    method: "POST",
    path: `/devices/approval-link/${linkId}`,
    bodySha256: createHash("sha256").update(JSON.stringify({ decision, revision })).digest("hex"),
    deviceId: "approval-link",
  });
}

/**
 * What a passkey assertion for reading the held answer is bound to. Its own
 * path keeps it from deciding anything, and a decision's from reading.
 */
export function approvalAnswerBinding(linkId: string, revision: string): string {
  return gatewayPasskeyStepUpBinding({
    method: "POST",
    path: `/devices/approval-link/${linkId}/answer`,
    bodySha256: createHash("sha256").update(JSON.stringify({ revision })).digest("hex"),
    deviceId: "approval-link",
  });
}

function changed(): HttpError {
  return new HttpError(
    409,
    "APPROVAL_CHANGED",
    "The request changed. Reload this page to review it again.",
  );
}

function settled(): HttpError {
  return new HttpError(
    409,
    "APPROVAL_SETTLED",
    "This was already decided or withdrawn in Omnesis.",
  );
}

function gone(): HttpError {
  return new HttpError(
    404,
    "APPROVAL_LINK_UNAVAILABLE",
    "This approval link is no longer valid. Open the approval in Omnesis.",
  );
}

/** A decision's outcome as the page reads it; refusals keep their reason. */
function outcomeResponse(c: Context<AppEnv>, outcome: ChatApprovalOutcome) {
  switch (outcome.kind) {
    case "resolved":
    case "already_resolved":
      return c.json({ outcome: outcome.kind, status: outcome.status });
    case "passkey_required":
      // Not 428: the portal reads a 428 as the administrative step-up, a different ceremony.
      throw new HttpError(
        409,
        "PASSKEY_REQUIRED",
        "Approving this needs your passkey. Confirm with your passkey on this page.",
      );
    case "changed":
      throw changed();
    case "expired":
      throw new HttpError(410, "APPROVAL_EXPIRED", "This approval expired.");
    case "gone":
      throw settled();
    case "unavailable":
      throw gone();
    default:
      return assertNever(outcome);
  }
}

/** Installs the approval page's routes. */
export function mountApprovalLinkRoutes(app: RouteApp, deps: ApprovalLinkDeps): void {
  const bounded = bodyLimit({ maxSize: 16_384 });
  // Public routes: the link is a secret and the passkey the credential. Ten tries a minute.
  const limiter = new RateLimiter({
    surface: "/devices/approval-link",
    burst: { capacity: 10, windowMs: 60_000 },
    hourly: { capacity: 120, windowMs: 3_600_000 },
  });
  const limited = (c: Context<AppEnv>) => {
    if (limiter.consume(clientIp(c)))
      throw new HttpError(429, "RATE_LIMITED", "Too many attempts. Wait a minute and try again.");
  };
  const linkOf = (c: Context<AppEnv>) => {
    const id = c.req.param("link") ?? "";
    if (!LINK_ID.test(id)) throw gone();
    return id;
  };
  /** What approving shares, for the owner only. */
  const held = ({ heldAnswer, heldSources }: ChatApproval) => ({
    heldAnswer,
    heldSources,
    sourceIcons: deps.service.sourceIcons(heldSources),
  });
  const passkeyAvailable = () => deps.enrollment()?.gatewayPasskey?.() !== undefined;
  /** A passkey prompt for `binding`, only for something still waiting on the owner. */
  const passkeyOptions = async (link: string, binding: string) => {
    const approval = await deps.service.stateByLink(link);
    if (!approval) throw gone();
    if (approval.view.status !== "pending") throw settled();
    const ceremony = deps.enrollment()?.stepUpCeremony?.(binding);
    if (!ceremony)
      throw new HttpError(
        403,
        "PASSKEY_UNAVAILABLE",
        "Your passkey can't be used here right now. Decide in the Omnesis app or the portal.",
      );
    return ceremony;
  };
  const requirePasskey = async (
    proof: z.infer<typeof gatewayPasskeySignInProofSchema>,
    binding: string,
  ) => {
    if (!(await deps.enrollment()?.verifyStepUp?.(proof, binding)))
      throw new HttpError(
        403,
        "PASSKEY_REFUSED",
        "That passkey can't approve changes here. Use the passkey you set up for this gateway.",
      );
  };

  app.get("/devices/approval-link/:link", scope.public(), async (c) => {
    c.header("Cache-Control", "no-store");
    limited(c);
    const approval = await deps.service.stateByLink(linkOf(c));
    if (!approval) throw gone();
    const auth = c.get("auth");
    const signedIn =
      auth?.authMethod === "portal-session" && scopeSatisfies(auth.scopes, SCOPE_ADMIN);
    return c.json({
      view: approval.view,
      passkey: passkeyAvailable(),
      signedIn,
      ...(signedIn ? held(approval) : { heldAnswer: null, heldSources: [], sourceIcons: {} }),
    });
  });

  app.post(
    "/devices/approval-link/:link/options",
    scope.public(),
    bounded,
    validateJson(decisionBody),
    async (c) => {
      c.header("Cache-Control", "no-store");
      limited(c);
      const link = linkOf(c);
      return c.json(await passkeyOptions(link, approvalLinkBinding(link, c.req.valid("json"))));
    },
  );

  app.post(
    "/devices/approval-link/:link/answer/options",
    scope.public(),
    bounded,
    validateJson(answerBody),
    async (c) => {
      c.header("Cache-Control", "no-store");
      limited(c);
      const link = linkOf(c);
      const { revision } = c.req.valid("json");
      return c.json(await passkeyOptions(link, approvalAnswerBinding(link, revision)));
    },
  );

  app.post(
    "/devices/approval-link/:link/answer",
    scope.public(),
    bounded,
    validateJson(answerAssertionBody),
    async (c) => {
      c.header("Cache-Control", "no-store");
      limited(c);
      const link = linkOf(c);
      const { revision, proof } = c.req.valid("json");
      await requirePasskey(proof, approvalAnswerBinding(link, revision));
      const approval = await deps.service.stateByLink(link);
      if (!approval) throw gone();
      if (approval.heldAnswer === null) throw settled();
      if (approval.view.revision !== revision) throw changed();
      return c.json(held(approval));
    },
  );

  app.post(
    "/devices/approval-link/:link",
    scope.public(),
    bounded,
    validateJson(assertionBody),
    async (c) => {
      c.header("Cache-Control", "no-store");
      limited(c);
      const link = linkOf(c);
      const { decision, revision, proof } = c.req.valid("json");
      await requirePasskey(proof, approvalLinkBinding(link, { decision, revision }));
      return outcomeResponse(c, await deps.service.decideByLink(link, revision, decision, true));
    },
  );

  app.post(
    "/admin/approval-link/:link",
    scope.admin(),
    bounded,
    validateJson(decisionBody),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const link = linkOf(c);
      const { decision, revision } = c.req.valid("json");
      return outcomeResponse(c, await deps.service.decideByLink(link, revision, decision, false));
    },
  );
}
