// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The passkey step-up on watch approvals, behind a gateway that requires one:
 * approving a watch an agent asked for, or a change of its instructions, is
 * guarded; declining or keeping is not; an app that did not say it can run
 * the ceremony — every app released before the guard — keeps approving as it
 * did. Fixture data is invented.
 */

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { describe, expect, test } from "vitest";
import { SCOPE_ADMIN } from "@omnesis/types";
import { errorResponse, HttpError } from "../errors.js";
import { strictRoute } from "../scope.js";
import { APP_STEP_UP_HEADER, mountStepUp } from "../step-up.js";
import { mountSubscriptionRoutes } from "./subscriptions.js";
import { mountWatchInstructionsRoutes } from "./watch-instructions.js";
import type { GatewayEnrollment } from "@omnesis/cloud-relay";
import type { DeviceId, TokenId } from "@omnesis/types";
import type { ConnectionWatchService } from "../../subscriptions/connection-watches.js";
import type { SubscriptionService } from "../../subscriptions/service.js";
import type { WriteGate } from "../../write-gate.js";
import type { AppEnv } from "./types.js";

const RELAYED = { "x-omnesis-cloud-relay": "1" };
const CSRF = "csrf-fictional";

type Caller = "portal" | "app" | "new-app";

function gateway(options: { stepUpRequired?: boolean } = {}) {
  const decisions: string[] = [];
  const service = {
    resolveApproval: (_auth: unknown, id: string, decision: string) => {
      decisions.push(`${id}:${decision}`);
      return Promise.resolve({ id, status: decision === "approve" ? "approved" : "denied" });
    },
    listApprovalPage: () => ({ approvals: [], nextCursor: null }),
  } as unknown as SubscriptionService;
  const router = strictRoute(new Hono<AppEnv>());
  router.onError((e, c) => {
    if (e instanceof HttpError) return errorResponse(c, e);
    if (e instanceof HTTPException) return e.getResponse();
    throw e;
  });
  router.use("*", async (c, next) => {
    c.set(
      "auth",
      c.req.header("x-test-caller") === "portal"
        ? {
            authMethod: "portal-session",
            deviceId: null,
            credentialDeviceId: null,
            tokenId: "tok_fictional_portal" as TokenId,
            scopes: [SCOPE_ADMIN],
            csrfToken: CSRF,
          }
        : {
            authMethod: "bearer",
            deviceId: "dev_fictional_phone" as DeviceId,
            tokenId: "tok_fictional_phone" as TokenId,
            scopes: [SCOPE_ADMIN],
          },
    );
    await next();
  });
  mountStepUp(router, {
    enrollment: () =>
      ({
        stepUpRequired: () => options.stepUpRequired ?? true,
        gatewayPasskey: () => ({ rpId: "relay.example.test", origin: "https://g.example.test" }),
      }) as unknown as GatewayEnrollment,
    enrollmentMethod: () => undefined,
  });
  mountSubscriptionRoutes(router, { isEnabled: () => true, service });
  mountWatchInstructionsRoutes(router, {
    writer: {
      decideWatchInstructionsChange: (input: { decision: string }) => {
        decisions.push(`instructions:${input.decision}`);
        return Promise.resolve({
          outcome: input.decision === "approve" ? "approved" : "kept",
          state: { current: { instructions: null, prefer: null }, change: null },
        });
      },
    } as unknown as Pick<WriteGate, "decideWatchInstructionsChange">,
    connectionWatches: () =>
      ({
        ownerInstructions: () => ({ current: { instructions: null, prefer: null }, change: null }),
      }) as unknown as ConnectionWatchService,
    isEnabled: () => true,
  });
  const send = (caller: Caller, path: string, body?: unknown) =>
    router.request(`https://g.example.test${path}`, {
      method: body === null ? "GET" : "POST",
      headers: {
        ...RELAYED,
        "x-test-caller": caller === "portal" ? "portal" : "app",
        ...(caller === "portal" ? { "X-Omnesis-CSRF": CSRF } : {}),
        ...(caller === "new-app" ? { [APP_STEP_UP_HEADER]: "1" } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  return { send, decisions };
}

describe("step-up on watch approvals", () => {
  test("approving a new watch from the portal or an app that can step up needs the passkey", async () => {
    const { send, decisions } = gateway();
    for (const caller of ["portal", "new-app"] as const) {
      for (const [path, body] of [
        ["/admin/privacy/subscription-approvals/sa_1/resolve", { decision: "approve" }],
        ["/admin/privacy/subscription-approvals/sa_1/approve", undefined],
      ] as const) {
        const res = await send(caller, path, body);
        expect(res.status, `${caller} ${path}`).toBe(428);
        expect(await res.json()).toMatchObject({ code: "STEP_UP_REQUIRED" });
      }
    }
    expect(decisions).toEqual([]);
  });

  test("declining a new watch never does", async () => {
    const { send, decisions } = gateway();
    for (const caller of ["portal", "new-app", "app"] as const) {
      expect(
        (
          await send(caller, "/admin/privacy/subscription-approvals/sa_1/resolve", {
            decision: "deny",
          })
        ).status,
      ).toBe(200);
      expect((await send(caller, "/admin/privacy/subscription-approvals/sa_1/deny")).status).toBe(
        200,
      );
    }
    expect(decisions).toEqual(Array(6).fill("sa_1:deny"));
  });

  test("an app released before the guard approves as it always did", async () => {
    const { send, decisions } = gateway();
    // The exact request a 0.8 app sends: a bearer token, no step-up header.
    const res = await send("app", "/admin/privacy/subscription-approvals/sa_1/resolve", {
      decision: "approve",
    });
    expect(res.status).toBe(200);
    expect(decisions).toEqual(["sa_1:approve"]);
  });

  test("the approval list says whether approving will ask, for the caller asking", async () => {
    const { send } = gateway();
    const ask = async (caller: Caller) =>
      (
        (await (await send(caller, "/admin/privacy/subscription-approvals", null)).json()) as {
          stepUpRequired: boolean;
        }
      ).stepUpRequired;
    expect(await ask("portal")).toBe(true);
    expect(await ask("new-app")).toBe(true);
    expect(await ask("app")).toBe(false);
    const relaxed = gateway({ stepUpRequired: false });
    const body = (await (
      await relaxed.send("portal", "/admin/privacy/subscription-approvals", null)
    ).json()) as { stepUpRequired: boolean };
    expect(body.stepUpRequired).toBe(false);
  });

  test("approving a change of a watch's instructions needs the passkey; keeping them does not", async () => {
    const { send, decisions } = gateway();
    const path = "/admin/watch/watches/watch-1/instructions/decide";
    expect((await send("portal", path, { changeId: "wic_1", decision: "approve" })).status).toBe(
      428,
    );
    expect((await send("portal", path, { changeId: "wic_1", decision: "keep" })).status).toBe(200);
    expect(decisions).toEqual(["instructions:keep"]);
  });
});
