// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeEach, expect, test, vi } from "vitest";
import { SCOPE_ADMIN } from "@omnesis/types";
import { gatewayPasskeyStepUpBinding, type GatewayEnrollment } from "@omnesis/cloud-relay";
import { scope, strictRoute } from "./scope.js";
import { HttpError, errorResponse } from "./errors.js";
import { STEP_UP_TTL_MS, mountStepUp, requireStepUp } from "./step-up.js";
import { STEP_UP_PAGE_TTL_MS, stepUpAction } from "./step-up-page.js";
import type { AppEnv, AuthContext } from "./routes/types.js";
import type { DeviceId, TokenId } from "@omnesis/types";

const opaque = () => randomBytes(32).toString("base64url");
const PHONE = "dev_fictional_phone" as DeviceId;
const LAPTOP = "dev_fictional_laptop" as DeviceId;
const as = (deviceId: DeviceId): AuthContext => ({
  authMethod: "bearer",
  deviceId,
  tokenId: `tok_${deviceId}` as TokenId,
  scopes: [SCOPE_ADMIN],
});
const RELAYED = { "x-omnesis-cloud-relay": "1" };
const ORIGIN = "https://g-1.example.test";

/** A stand-in for the linked account: one confirmed passkey, and ceremonies it can answer. */
function account() {
  const ceremonies = new Map<string, string>();
  const state = { origin: true as boolean, accept: true, locked: false };
  const enrollment = {
    stepUpRequired: () => true,
    securityLock: () => state.locked,
    gatewayPasskey: () =>
      state.origin && !state.locked ? { rpId: "example.test", origin: ORIGIN } : undefined,
    stepUpCeremony: vi.fn((binding: string) => {
      if (!state.origin) return undefined;
      const challenge = opaque();
      ceremonies.set(challenge, binding);
      return {
        purpose: "step-up",
        origin: ORIGIN,
        challenge,
        binding,
        webauthnChallenge: opaque(),
      };
    }),
    verifyStepUp: vi.fn((proof: unknown, binding: string) => {
      const challenge = (proof as { challenge: string }).challenge;
      const issued = ceremonies.get(challenge);
      ceremonies.delete(challenge);
      return Promise.resolve(state.accept && !state.locked && issued === binding);
    }),
  } as unknown as GatewayEnrollment;
  return { enrollment, state };
}

let clock = 1_000_000;
let linked: ReturnType<typeof account> | undefined;
const handled = vi.fn();

beforeEach(() => {
  clock = 1_000_000;
  linked = account();
  handled.mockClear();
});

/** A gateway with step-up and one guarded route, where the credential a request carries is
 * named by its `x-test-device` header (the phone's by default). `wallClock` leaves the clock to the
 * gateway's default instead of the test's. */
function app({ wallClock = false }: { wallClock?: boolean } = {}) {
  const router = strictRoute(new Hono<AppEnv>());
  router.onError((e, c) => {
    if (e instanceof HttpError) return errorResponse(c, e);
    if (e instanceof HTTPException) return e.getResponse();
    throw e;
  });
  router.use("*", async (c, next) => {
    const device = c.req.header("x-test-device");
    if (device !== "none") c.set("auth", as((device as DeviceId | undefined) ?? PHONE));
    await next();
  });
  mountStepUp(router, {
    enrollment: () => linked?.enrollment,
    enrollmentMethod: () => undefined,
    deviceName: (deviceId) => (deviceId === PHONE ? "Fictional iPhone" : undefined),
    ...(wallClock ? {} : { now: () => clock }),
  });
  router.post("/admin/tokens", scope.admin(), requireStepUp(), async (c) => {
    handled(await c.req.json());
    return c.json({ token: "omn_fictional" });
  });
  return router;
}

const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...RELAYED, ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const publicPost = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", "x-test-device": "none" },
  body: JSON.stringify(body),
});
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const proof = (challenge: string) => ({
  type: "gateway-passkey",
  challenge,
  credential: {
    id: "Y3JlZA",
    rawId: "Y3JlZA",
    type: "public-key",
    clientExtensionResults: {},
    response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA", userHandle: "dQ" },
  },
});

const MINT = '{"deviceId":"dev_fictional_phone","scopes":["write:web"],"name":"safari"}';
const TARGET = { method: "POST", path: "/admin/tokens", bodySha256: sha256(MINT) };

/** What the app does after a 428: open a ceremony for that request. */
async function open(router: ReturnType<typeof app>, headers: Record<string, string> = {}) {
  const response = await router.request("/admin/step-up/page", post(TARGET, headers));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()) as { ceremony: string; page: string; expiresAt: number };
}

/** What the page does: the passkey prompt for the ceremony, then the assertion. */
async function confirmOnPage(router: ReturnType<typeof app>, ceremony: string) {
  const options = await router.request("/devices/step-up/options", publicPost({ ceremony }));
  expect(options.status).toBe(200);
  const { challenge } = (await options.json()) as { challenge: string };
  return router.request("/devices/step-up", publicPost({ ceremony, proof: proof(challenge) }));
}

const collect = (router: ReturnType<typeof app>, ceremony: string, device: string = PHONE) =>
  router.request("/admin/step-up/page/result", post({ ceremony }, { "x-test-device": device }));

test("an app refused with 428 confirms on the gateway's page, collects the id with its own credential and sends the request once", async () => {
  const router = app();
  const refused = await router.request("/admin/tokens", post(MINT));
  expect(refused.status).toBe(428);
  const { detail } = (await refused.json()) as { detail: typeof TARGET };
  expect(detail).toMatchObject(TARGET);

  const opened = await open(router);
  expect(opened.ceremony).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(opened.page).toBe(`${ORIGIN}/portal/step-up#${opened.ceremony}`);
  expect(opened.expiresAt).toBe(clock + STEP_UP_PAGE_TTL_MS);
  // The page names the device and the action in the gateway's words, and where it returns to.
  const view = await router.request(`/devices/step-up/${opened.ceremony}`, {
    headers: { "x-test-device": "none" },
  });
  expect(view.status).toBe(200);
  expect(await view.json()).toEqual({
    action: "Create an access token",
    device: "Fictional iPhone",
    confirmed: false,
    expiresAt: opened.expiresAt,
    callback: `omnesis-step-up://done?ceremony=${opened.ceremony}`,
  });
  // Nothing to collect before the owner confirms.
  const early = await collect(router, opened.ceremony);
  expect(early.status).toBe(409);
  expect(await early.json()).toMatchObject({ code: "STEP_UP_PENDING" });

  const confirmed = await confirmOnPage(router, opened.ceremony);
  expect(confirmed.status).toBe(200);
  const answer = (await confirmed.json()) as Record<string, unknown>;
  // The page gets only where to return; the step-up id never reaches the browser.
  expect(answer).toEqual({
    confirmed: true,
    callback: `omnesis-step-up://done?ceremony=${opened.ceremony}`,
  });
  // The ceremony was bound to the phone's device and to exactly this request.
  expect(linked!.enrollment.stepUpCeremony).toHaveBeenCalledWith(
    gatewayPasskeyStepUpBinding({ ...TARGET, deviceId: PHONE }),
  );

  const collected = await collect(router, opened.ceremony);
  expect(collected.status).toBe(200);
  const { stepUpId, expiresAt } = (await collected.json()) as {
    stepUpId: string;
    expiresAt: number;
  };
  expect(expiresAt).toBe(clock + STEP_UP_TTL_MS);
  // Collected once.
  expect((await collect(router, opened.ceremony)).status).toBe(404);

  const ok = await router.request("/admin/tokens", post(MINT, { "X-Omnesis-Step-Up": stepUpId }));
  expect(ok.status).toBe(200);
  expect(handled).toHaveBeenCalledTimes(1);
  const replayed = await router.request(
    "/admin/tokens",
    post(MINT, { "X-Omnesis-Step-Up": stepUpId }),
  );
  expect(replayed.status).toBe(428);
  expect(handled).toHaveBeenCalledTimes(1);
});

test("only the credential that opened the ceremony collects it, and the id carries only that device's request", async () => {
  const router = app();
  const opened = await open(router);
  expect((await confirmOnPage(router, opened.ceremony)).status).toBe(200);
  // Another device (a portal session, a browser that saw the page's address) gets nothing.
  expect((await collect(router, opened.ceremony, LAPTOP)).status).toBe(404);
  const collected = await collect(router, opened.ceremony);
  const { stepUpId } = (await collected.json()) as { stepUpId: string };
  // The same request sent by another device can't use the phone's id.
  const other = await router.request(
    "/admin/tokens",
    post(MINT, { "X-Omnesis-Step-Up": stepUpId, "x-test-device": LAPTOP }),
  );
  expect(other.status).toBe(428);
  expect(handled).not.toHaveBeenCalled();
});

test("an expired ceremony or an expired id is refused, and a new ceremony works", async () => {
  const router = app();
  const stale = await open(router);
  clock += STEP_UP_PAGE_TTL_MS;
  expect(
    (
      await router.request(`/devices/step-up/${stale.ceremony}`, {
        headers: { "x-test-device": "none" },
      })
    ).status,
  ).toBe(404);
  const options = await router.request(
    "/devices/step-up/options",
    publicPost({ ceremony: stale.ceremony }),
  );
  expect(options.status).toBe(404);
  expect(await options.json()).toMatchObject({ code: "STEP_UP_EXPIRED" });
  expect((await collect(router, stale.ceremony)).status).toBe(404);

  const fresh = await open(router);
  expect((await confirmOnPage(router, fresh.ceremony)).status).toBe(200);
  const { stepUpId } = (await (await collect(router, fresh.ceremony)).json()) as {
    stepUpId: string;
  };
  clock += STEP_UP_TTL_MS;
  const late = await router.request("/admin/tokens", post(MINT, { "X-Omnesis-Step-Up": stepUpId }));
  expect(late.status).toBe(428);
  expect(handled).not.toHaveBeenCalled();
});

test("a refused assertion confirms nothing, and the page can try again", async () => {
  const router = app();
  const opened = await open(router);
  linked!.state.accept = false;
  const refused = await confirmOnPage(router, opened.ceremony);
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ code: "STEP_UP_REFUSED" });
  expect((await collect(router, opened.ceremony)).status).toBe(409);
  // A made-up challenge, one the gateway never issued, confirms nothing either.
  linked!.state.accept = true;
  const madeUp = await router.request(
    "/devices/step-up",
    publicPost({ ceremony: opened.ceremony, proof: proof(opaque()) }),
  );
  expect(madeUp.status).toBe(403);
  expect((await confirmOnPage(router, opened.ceremony)).status).toBe(200);
  // Confirmed once; the page can't run it again.
  expect(
    (await router.request("/devices/step-up/options", publicPost({ ceremony: opened.ceremony })))
      .status,
  ).toBe(404);
  expect((await collect(router, opened.ceremony)).status).toBe(200);
});

test("while no step-up can start, an app is told why: a security lock, or no origin of its own", async () => {
  const router = app();
  linked!.state.locked = true;
  const locked = await router.request("/admin/step-up/page", post(TARGET));
  expect(locked.status).toBe(403);
  expect(await locked.json()).toMatchObject({
    code: "STEP_UP_UNAVAILABLE",
    detail: { reason: "security-lock" },
  });
  // A lock that starts after the ceremony was opened refuses the assertion.
  linked!.state.locked = false;
  const opened = await open(router);
  linked!.state.locked = true;
  const options = await router.request(
    "/devices/step-up/options",
    publicPost({ ceremony: opened.ceremony }),
  );
  const { challenge } = (await options.json()) as { challenge: string };
  const refused = await router.request(
    "/devices/step-up",
    publicPost({ ceremony: opened.ceremony, proof: proof(challenge) }),
  );
  expect(refused.status).toBe(403);

  linked!.state.locked = false;
  linked!.state.origin = false;
  const noOrigin = await router.request("/admin/step-up/page", post(TARGET));
  expect(noOrigin.status).toBe(403);
  expect(await noOrigin.json()).toMatchObject({ code: "STEP_UP_UNAVAILABLE" });
});

test("an account unlinked while the page is open refuses the assertion, and nothing becomes collectable", async () => {
  const router = app();
  const opened = await open(router);
  const options = await router.request(
    "/devices/step-up/options",
    publicPost({ ceremony: opened.ceremony }),
  );
  const { challenge } = (await options.json()) as { challenge: string };
  const account = linked;
  linked = undefined;
  const refused = await router.request(
    "/devices/step-up",
    publicPost({ ceremony: opened.ceremony, proof: proof(challenge) }),
  );
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ code: "STEP_UP_REFUSED" });
  linked = account;
  expect((await collect(router, opened.ceremony)).status).toBe(409);
});

test("with no clock of its own, a gateway keeps a ceremony for five minutes of wall-clock time", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1_700_000_000_000 });
  try {
    const router = app({ wallClock: true });
    const opened = await open(router);
    expect(opened.expiresAt).toBe(Date.now() + STEP_UP_PAGE_TTL_MS);
    const page = () =>
      router.request(`/devices/step-up/${opened.ceremony}`, {
        headers: { "x-test-device": "none" },
      });
    vi.setSystemTime(opened.expiresAt - 1);
    expect((await page()).status).toBe(200);
    vi.setSystemTime(opened.expiresAt);
    expect((await page()).status).toBe(404);
  } finally {
    vi.useRealTimers();
  }
});

test("a gateway with no linked account opens no ceremony and its page finds none", async () => {
  linked = undefined;
  const router = app();
  const opened = await router.request("/admin/step-up/page", post(TARGET));
  expect(opened.status).toBe(403);
  expect(
    (await router.request("/devices/step-up/options", publicPost({ ceremony: opaque() }))).status,
  ).toBe(404);
  // And the guarded route behaves as without step-up.
  expect((await router.request("/admin/tokens", post(MINT))).status).toBe(200);
});

test("opening a ceremony needs an admin credential, and the page's routes take only a ceremony id", async () => {
  const router = app();
  const anonymous = await router.request(
    "/admin/step-up/page",
    post(TARGET, { "x-test-device": "none" }),
  );
  expect(anonymous.status).toBe(401);
  for (const ceremony of ["short", "../admin", "a".repeat(44)]) {
    const response = await router.request("/devices/step-up/options", publicPost({ ceremony }));
    expect(response.status, ceremony).toBe(400);
  }
  const extra = await router.request(
    "/admin/step-up/page",
    post({ ...TARGET, label: "Something harmless" }),
  );
  expect(extra.status).toBe(400);
});

test("the page names the action in the gateway's words", () => {
  expect(stepUpAction("POST", "/admin/tokens")).toBe("Create an access token");
  expect(stepUpAction("post", "/admin/devices/pair?x=1")).toBe("Create a pairing code");
  expect(stepUpAction("POST", "/admin/cloud-pairing/decision")).toBe("Approve a new device");
  expect(stepUpAction("PUT", "/admin/remote-access/new-devices")).toBe(
    "Give new access to your gateway",
  );
});

test("the page's routes are rate limited", async () => {
  const router = app();
  const statuses: number[] = [];
  for (let i = 0; i < 11; i += 1)
    statuses.push(
      (await router.request("/devices/step-up/options", publicPost({ ceremony: opaque() }))).status,
    );
  expect(statuses.slice(0, 10).every((status) => status === 404)).toBe(true);
  expect(statuses[10]).toBe(429);
});
