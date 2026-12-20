// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { ChatApprovalService } from "../privacy/chat-approvals.js";
import {
  approvalAnswerBinding,
  approvalLinkBinding,
  approvalLinkUrl,
  mountApprovalLinkRoutes,
} from "./approval-link.js";
import { errorResponse, HttpError } from "./errors.js";
import { PORTAL_CSRF_HEADER } from "./cookies.js";
import { strictRoute } from "./scope.js";
import type { ApprovalHookAdapter, ApprovalHookPending } from "../privacy/approval-hook.js";
import type { ApprovalDecisionAuthority } from "../privacy/approval-authority.js";
import type { AppEnv } from "./routes/types.js";
import type { Scope, TokenId } from "@omnesis/types";

const CSRF = "c".repeat(64);
/** A well-formed passkey assertion; the fake enrollment accepts this one only. */
function proof(id = "fictional-credential") {
  return {
    type: "gateway-passkey" as const,
    challenge: "C".repeat(43),
    credential: {
      id,
      rawId: id,
      type: "public-key" as const,
      clientExtensionResults: {},
      response: {
        clientDataJSON: "Y2xpZW50",
        authenticatorData: "YXV0aA",
        signature: "c2ln",
        userHandle: "dXNlcg",
      },
    },
  };
}
const PROOF = proof();

function watchTask(): ApprovalHookPending {
  return {
    kind: "watch-task",
    id: "task-approval",
    status: "pending",
    expiresAt: null,
    disclosure: {
      watch: "Invoices from the invented supplier",
      requester: "Planning agent",
      askConnection: { name: "Claude" },
    },
  };
}

const HELD_ANSWER = "The fictional Q4 budget review is on 12 March.";

const HELD_SOURCES = [
  {
    title: "Invented outing",
    sourceType: "invented-calendar",
    source: "invented-calendar",
    timestamp: null,
    url: "https://calendar.example.com/e/1",
    appUrl: null,
  },
];

function heldAnswerRequest(candidateAnswer = HELD_ANSWER): ApprovalHookPending {
  return {
    kind: "answer",
    id: "answer-approval",
    status: "pending",
    expiresAt: null,
    disclosure: {
      externalAgent: { displayName: "Planning agent" },
      question: "When is the Q4 budget review?",
      workflowPurpose: "Prepare the weekly planning note",
      workflowName: "Weekly planning",
      candidateAnswer,
      candidateCitations: [
        {
          documentId: "invented-calendar:1",
          sourceType: "invented-calendar",
          title: "Invented outing",
          sourceUrl: "https://calendar.example.com/e/1",
        },
      ],
      review: { findings: [{ category: "calendar", description: "Mentions a date." }] },
    },
  } as ApprovalHookPending;
}

async function setup(
  options: { passkeyRequired?: boolean; enrolled?: boolean; answer?: boolean } = {},
) {
  let record = options.answer ? heldAnswerRequest() : watchTask();
  const decisions: Array<{ decision: string; authority: ApprovalDecisionAuthority }> = [];
  const adapter: ApprovalHookAdapter = {
    kind: options.answer ? "answer" : "watch-task",
    list: () => [record],
    get: () => record,
    forWatch: () => record,
    resolve: async (_id, decision, _pending, authority) => {
      decisions.push({ decision, authority });
      record = { ...record, status: decision === "approve" ? "approved" : "denied" };
    },
  };
  const service = new ChatApprovalService({
    adapters: [adapter],
    watchApprovalNeedsPasskey: () => options.passkeyRequired ?? true,
  });
  const approval = options.answer
    ? await service.forAnswer("grant-fictional", "answer-approval")
    : (await service.forWatch("grant-fictional", { watchId: "watch-1" }))[0];
  const bindings: string[] = [];
  const enrollment =
    options.enrolled === false
      ? undefined
      : {
          gatewayPasskey: () => ({
            rpId: "gateway.example.com",
            origin: "https://gateway.example.com",
          }),
          stepUpCeremony: vi.fn((binding: string) => {
            bindings.push(binding);
            return { challenge: "fictional-challenge" };
          }),
          verifyStepUp: vi.fn(
            async (proof: unknown, binding: string) =>
              JSON.stringify(proof) === JSON.stringify(PROOF) && bindings.includes(binding),
          ),
        };
  const app = strictRoute(new Hono<AppEnv>());
  app.onError((error, c) => {
    if (error instanceof HttpError) return errorResponse(c, error);
    throw error;
  });
  app.use("*", async (c, next) => {
    c.set("requestId", "approval-link-test");
    if (c.req.header("Cookie") === "portal=valid")
      c.set("auth", {
        authMethod: "portal-session",
        deviceId: null,
        tokenId: "portal-id" as TokenId,
        credentialDeviceId: null,
        scopes: ["admin"] as Scope[],
        csrfToken: CSRF,
      });
    return next();
  });
  mountApprovalLinkRoutes(app, { service, enrollment: () => enrollment as never });
  const link = approval!.linkId;
  const revision = approval!.view.revision;
  const call = (path: string, body?: unknown, signedIn = false) =>
    app.request(`https://gateway.example.com${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.7",
        ...(signedIn ? { Cookie: "portal=valid", [PORTAL_CSRF_HEADER]: CSRF } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    app,
    call,
    link,
    revision,
    decisions,
    enrollment,
    setRecord: (r: ApprovalHookPending) => (record = r),
    record: () => record,
  };
}

describe("the approval page's routes", () => {
  it("builds the page address on the gateway's own origin with the link in the fragment", () => {
    expect(approvalLinkUrl("https://gateway.example.com:7600", "L".repeat(32))).toBe(
      `https://gateway.example.com:7600/portal/approval-link#${"L".repeat(32)}`,
    );
  });

  it("shows the approval a link names, and nothing for an unknown link", async () => {
    const { call, link } = await setup();
    const shown = await call(`/devices/approval-link/${link}`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("Cache-Control")).toBe("no-store");
    expect(await shown.json()).toMatchObject({
      view: { kind: "watch-task", passkeyRequired: true },
      passkey: true,
      signedIn: false,
    });
    expect((await call(`/devices/approval-link/${"Z".repeat(32)}`)).status).toBe(404);
    expect((await call("/devices/approval-link/short")).status).toBe(404);
  });

  it("approves with the owner's passkey, bound to the decision and the revision shown", async () => {
    const { call, link, revision, decisions, enrollment } = await setup();
    const options = await call(`/devices/approval-link/${link}/options`, {
      decision: "approve",
      revision,
    });
    expect(options.status).toBe(200);
    expect(enrollment!.stepUpCeremony).toHaveBeenCalledWith(
      approvalLinkBinding(link, { decision: "approve", revision }),
    );
    // An assertion made for denying cannot approve.
    const swapped = await call(`/devices/approval-link/${link}`, {
      decision: "deny",
      revision,
      proof: PROOF,
    });
    expect(swapped.status).toBe(403);
    expect(decisions).toEqual([]);
    const approved = await call(`/devices/approval-link/${link}`, {
      decision: "approve",
      revision,
      proof: PROOF,
    });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({ outcome: "resolved", status: "approved" });
    expect(decisions).toEqual([{ decision: "approve", authority: "approval-link" }]);
  });

  it("refuses a portal session alone for an approval that needs the passkey, but lets it deny", async () => {
    const { call, link, revision, decisions } = await setup();
    const approve = await call(
      `/admin/approval-link/${link}`,
      { decision: "approve", revision },
      true,
    );
    expect(approve.status).toBe(409);
    expect(await approve.json()).toMatchObject({ code: "PASSKEY_REQUIRED" });
    const deny = await call(`/admin/approval-link/${link}`, { decision: "deny", revision }, true);
    expect(deny.status).toBe(200);
    expect(decisions).toEqual([{ decision: "deny", authority: "approval-link" }]);
  });

  it("lets a portal session approve when no passkey is asked for", async () => {
    const { call, link, revision, decisions } = await setup({ passkeyRequired: false });
    const shown = await call(`/devices/approval-link/${link}`, undefined, true);
    expect(await shown.json()).toMatchObject({ signedIn: true, view: { passkeyRequired: false } });
    const approve = await call(
      `/admin/approval-link/${link}`,
      { decision: "approve", revision },
      true,
    );
    expect(approve.status).toBe(200);
    expect(decisions).toEqual([{ decision: "approve", authority: "approval-link" }]);
  });

  it("decides nothing for someone who holds only the link", async () => {
    const { call, link, revision, decisions } = await setup({ passkeyRequired: false });
    expect(
      (await call(`/admin/approval-link/${link}`, { decision: "approve", revision })).status,
    ).toBe(401);
    expect(
      (
        await call(`/devices/approval-link/${link}`, {
          decision: "approve",
          revision,
          proof: proof("other-credential"),
        })
      ).status,
    ).toBe(403);
    expect(decisions).toEqual([]);
  });

  it("refuses a decision on words that changed since the page loaded", async () => {
    const built = await setup({ passkeyRequired: false });
    built.setRecord({
      ...built.record(),
      disclosure: { ...(built.record().disclosure as object), watch: "A different watch" },
    });
    const response = await built.call(
      `/admin/approval-link/${built.link}`,
      { decision: "approve", revision: built.revision },
      true,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "APPROVAL_CHANGED" });
    expect(built.decisions).toEqual([]);
  });

  it("reports a decision already made in Omnesis", async () => {
    const built = await setup({ passkeyRequired: false });
    built.setRecord({ ...built.record(), status: "denied" });
    const response = await built.call(
      `/admin/approval-link/${built.link}`,
      { decision: "approve", revision: built.revision },
      true,
    );
    expect(await response.json()).toEqual({ outcome: "already_resolved", status: "denied" });
  });

  it("starts no passkey prompt for an approval that is no longer waiting", async () => {
    const built = await setup();
    built.setRecord({ ...built.record(), status: "approved" });
    const options = await built.call(`/devices/approval-link/${built.link}/options`, {
      decision: "deny",
      revision: built.revision,
    });
    expect(options.status).toBe(409);
    expect(await options.json()).toMatchObject({ code: "APPROVAL_SETTLED" });
    expect(built.enrollment!.stepUpCeremony).not.toHaveBeenCalled();
  });

  it("says a request withdrawn in Omnesis was already settled", async () => {
    const built = await setup({ passkeyRequired: false });
    // The page loaded, then the request disappeared before the owner decided.
    built.setRecord(null as unknown as ApprovalHookPending);
    const response = await built.call(
      `/admin/approval-link/${built.link}`,
      { decision: "approve", revision: built.revision },
      true,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "APPROVAL_SETTLED" });
    expect(built.decisions).toEqual([]);
  });

  it("says the passkey cannot be used on a gateway without a linked account", async () => {
    const { call, link, revision } = await setup({ enrolled: false });
    expect(await (await call(`/devices/approval-link/${link}`)).json()).toMatchObject({
      passkey: false,
    });
    const options = await call(`/devices/approval-link/${link}/options`, {
      decision: "approve",
      revision,
    });
    expect(options.status).toBe(403);
    expect(await options.json()).toMatchObject({ code: "PASSKEY_UNAVAILABLE" });
  });

  describe("the held answer", () => {
    it("is never given to someone who holds only the link, who may be the agent", async () => {
      const { call, link, revision } = await setup({ answer: true });
      const page = await call(`/devices/approval-link/${link}`);
      const body = await page.text();
      expect(JSON.parse(body)).toMatchObject({
        signedIn: false,
        heldAnswer: null,
        heldSources: [],
      });
      expect(body).not.toContain("Invented outing");
      const options = await call(`/devices/approval-link/${link}/answer/options`, { revision });
      const refused = await call(`/devices/approval-link/${link}/answer`, {
        revision,
        proof: proof("other-credential"),
      });
      expect(refused.status).toBe(403);
      for (const text of [body, await options.text(), await refused.text()])
        expect(text).not.toContain(HELD_ANSWER);
    });

    it("comes with the page to the owner's portal session, until it is decided", async () => {
      const built = await setup({ answer: true });
      const page = () => built.call(`/devices/approval-link/${built.link}`, undefined, true);
      expect(await (await page()).json()).toMatchObject({
        signedIn: true,
        heldAnswer: HELD_ANSWER,
        heldSources: HELD_SOURCES,
      });
      built.setRecord({ ...built.record(), status: "denied" });
      expect(await (await page()).json()).toMatchObject({ heldAnswer: null });
    });

    it("is shown after the owner's passkey, confirmed for reading this answer", async () => {
      const { call, link, revision, decisions, enrollment } = await setup({ answer: true });
      await call(`/devices/approval-link/${link}/answer/options`, { revision });
      expect(enrollment!.stepUpCeremony).toHaveBeenCalledWith(
        approvalAnswerBinding(link, revision),
      );
      const shown = await call(`/devices/approval-link/${link}/answer`, { revision, proof: PROOF });
      expect(shown.headers.get("Cache-Control")).toBe("no-store");
      expect(await shown.json()).toEqual({
        heldAnswer: HELD_ANSWER,
        heldSources: HELD_SOURCES,
        sourceIcons: {},
      });
      // The passkey that read the answer shares nothing.
      const approve = await call(`/devices/approval-link/${link}`, {
        decision: "approve",
        revision,
        proof: PROOF,
      });
      expect(approve.status).toBe(403);
      expect(decisions).toEqual([]);
    });

    it("is not read with a passkey confirmed for a decision", async () => {
      const { call, link, revision } = await setup({ answer: true });
      await call(`/devices/approval-link/${link}/options`, { decision: "deny", revision });
      const read = await call(`/devices/approval-link/${link}/answer`, { revision, proof: PROOF });
      expect(read.status).toBe(403);
      expect(await read.text()).not.toContain(HELD_ANSWER);
    });

    it("is not shown once the request changed or was decided", async () => {
      const built = await setup({ answer: true });
      const { call, link, revision } = built;
      await call(`/devices/approval-link/${link}/answer/options`, { revision });
      const read = () => call(`/devices/approval-link/${link}/answer`, { revision, proof: PROOF });
      built.setRecord(heldAnswerRequest("Another fictional answer."));
      expect(await (await read()).json()).toMatchObject({ code: "APPROVAL_CHANGED" });
      built.setRecord({ ...heldAnswerRequest(), status: "approved" });
      expect(await (await read()).json()).toMatchObject({ code: "APPROVAL_SETTLED" });
    });
  });

  it("limits how often the public routes can be tried", async () => {
    const { call } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1)
      statuses.push((await call(`/devices/approval-link/${"Z".repeat(32)}`)).status);
    expect(statuses).toContain(429);
  });
});
