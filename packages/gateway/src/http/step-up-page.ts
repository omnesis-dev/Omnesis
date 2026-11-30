// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Step-up for an app (docs/device-enrollment.md, "Step-up from an app"). An app's passkey prompt
 * has to run on the gateway's own origin, which a native app can't claim for every gateway, so the
 * app runs the ceremony on a gateway page in the system's sign-in browser instead:
 *
 * 1. Refused with 428 `STEP_UP_REQUIRED`, the app (with its own credential) opens a ceremony for
 *    exactly that request: `POST /admin/step-up/page` with the refusal's method, path and body
 *    hash. The gateway keeps the step-up binding for the app's device and answers with a
 *    non-secret ceremony id and the page to open, `/portal/step-up#<ceremony>` on its own origin.
 * 2. The page needs no login. It shows which device asks for what (the gateway's wording, never
 *    the app's), runs the passkey prompt (`POST /devices/step-up/options`) and sends the assertion
 *    (`POST /devices/step-up`), which the gateway checks with the same `verifyStepUp` as
 *    `POST /admin/step-up`: an assertion made on a relay page or a sibling gateway's is refused.
 *    Confirmed, the page returns to the app at `omnesis-step-up://done?ceremony=<ceremony>`.
 * 3. The app collects the step-up id with its own credential (`POST /admin/step-up/page/result`),
 *    once, and sends the request again with `X-Omnesis-Step-Up`.
 *
 * The step-up id never appears in a URL, and only the credential that opened the ceremony can
 * collect it, so the browser that ran the prompt (or anyone who saw the page's address) gets
 * nothing. A ceremony lasts five minutes; its id, once collected, the usual minute.
 */

import { randomBytes } from "node:crypto";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { gatewayPasskeySignInProofSchema } from "@omnesis/cloud-relay";
import { RateLimiter } from "../rate-limit.js";
import { HttpError } from "./errors.js";
import { scope } from "./scope.js";
import { validateJson } from "./validate.js";
import { clientIp } from "./routes/admin/internals.js";
import type { Context } from "hono";
import type { AppEnv, RouteApp } from "./routes/types.js";

/** How long the owner has to confirm on the page. */
export const STEP_UP_PAGE_TTL_MS = 5 * 60_000;
/** Where a confirmed page returns to; an app's sign-in browser session stops on this scheme. */
export const STEP_UP_CALLBACK_SCHEME = "omnesis-step-up";
const MAX_PENDING = 32;
const CEREMONY_ID = /^[A-Za-z0-9_-]{43}$/;

/** The request a ceremony is for, as `requireStepUp` named it in its 428. */
export interface StepUpTarget {
  method: string;
  path: string;
  bodySha256: string;
}

interface Pending {
  /** `gatewayPasskeyStepUpBinding` for the request and the device that opened the ceremony. */
  binding: string;
  /** Who may collect the id: the device or credential that opened the ceremony. */
  requester: string;
  device: string | undefined;
  action: string;
  confirmed: boolean;
  expiresAt: number;
}

/** What the page tells the owner they are confirming. Never wording an app sent. */
export function stepUpAction(method: string, path: string): string {
  const route = `${method.toUpperCase()} ${path.split("?")[0]}`;
  switch (route) {
    case "POST /admin/tokens":
      return "Create an access token";
    case "POST /admin/devices/pair":
      return "Create a pairing code";
    case "POST /admin/devices":
      return "Add a device";
    case "POST /admin/cloud-pairing/decision":
      return "Approve a new device";
    default:
      return "Give new access to your gateway";
  }
}

/** The page's return address for `ceremony`. */
export function stepUpCallback(ceremony: string): string {
  return `${STEP_UP_CALLBACK_SCHEME}://done?ceremony=${ceremony}`;
}

/** Ceremonies apps opened, each until it is collected or five minutes pass. */
export class StepUpPages {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly now: () => number) {}

  open(entry: Omit<Pending, "confirmed" | "expiresAt">): { ceremony: string; expiresAt: number } {
    const now = this.now();
    for (const [id, value] of this.pending) if (value.expiresAt <= now) this.pending.delete(id);
    while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
    const ceremony = randomBytes(32).toString("base64url");
    const expiresAt = now + STEP_UP_PAGE_TTL_MS;
    this.pending.set(ceremony, { ...entry, confirmed: false, expiresAt });
    return { ceremony, expiresAt };
  }

  /** A ceremony still waiting for the owner, if `ceremony` names one. */
  waiting(ceremony: string): Pending | undefined {
    const value = this.pending.get(ceremony);
    if (!value) return undefined;
    if (value.expiresAt > this.now()) return value;
    this.pending.delete(ceremony);
    return undefined;
  }

  confirm(ceremony: string): void {
    const value = this.waiting(ceremony);
    if (value) value.confirmed = true;
  }

  /**
   * The binding to issue an id for, once the owner confirmed: spends the ceremony. `pending` while
   * the owner hasn't; undefined for a ceremony that is gone or was opened by someone else.
   */
  collect(ceremony: string, requester: string): string | "pending" | undefined {
    const value = this.waiting(ceremony);
    if (!value || value.requester !== requester) return undefined;
    if (!value.confirmed) return "pending";
    this.pending.delete(ceremony);
    return value.binding;
  }
}

export interface StepUpPageDeps {
  now: () => number;
  /** The gateway's own origin a passkey works on, or undefined while no step-up can start. */
  origin(): string | undefined;
  /** `gatewayPasskeyStepUpBinding` for `target` and this request's device. */
  binding(c: Context<AppEnv>, target: StepUpTarget): string;
  /** Who this request speaks for: its device, else its credential. */
  requester(c: Context<AppEnv>): string;
  /** The requesting device, when the request has one. */
  deviceId(c: Context<AppEnv>): string | null;
  deviceName(deviceId: string): string | undefined;
  /** The error for a step-up that can't start now (no origin, or a security lock). */
  unavailable(): HttpError;
  ceremony(binding: string): object | undefined;
  verify(proof: unknown, binding: string): Promise<boolean>;
  issue(binding: string): { stepUpId: string; expiresAt: number };
}

const target = z
  .object({
    method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
    path: z.string().startsWith("/").max(2048),
    bodySha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const ceremonyId = z.object({ ceremony: z.string().regex(CEREMONY_ID) }).strict();
const assertion = z
  .object({ ceremony: z.string().regex(CEREMONY_ID), proof: gatewayPasskeySignInProofSchema })
  .strict();

const expired = () =>
  new HttpError(
    404,
    "STEP_UP_EXPIRED",
    "This confirmation expired or was already used. Start again from the app.",
  );

/** Installs the app step-up routes and the store behind them. */
export function mountStepUpPage(app: RouteApp, deps: StepUpPageDeps): void {
  const pages = new StepUpPages(deps.now);
  const bounded = bodyLimit({ maxSize: 16_384 });
  // The page is public: the owner's confirmed passkey is the credential. Ten tries a minute.
  const limiter = new RateLimiter({
    surface: "/devices/step-up",
    burst: { capacity: 10, windowMs: 60_000 },
    hourly: { capacity: 120, windowMs: 3_600_000 },
  });
  const limited = (c: Context<AppEnv>) => {
    if (limiter.consume(clientIp(c)))
      throw new HttpError(429, "RATE_LIMITED", "Too many attempts. Wait a minute and try again.");
  };

  app.post("/admin/step-up/page", scope.admin(), bounded, validateJson(target), (c) => {
    c.header("Cache-Control", "no-store");
    const origin = deps.origin();
    if (!origin) throw deps.unavailable();
    const request = c.req.valid("json");
    const device = deps.deviceId(c);
    const opened = pages.open({
      binding: deps.binding(c, request),
      requester: deps.requester(c),
      device: device === null ? undefined : deps.deviceName(device),
      action: stepUpAction(request.method, request.path),
    });
    return c.json({ ...opened, page: `${origin}/portal/step-up#${opened.ceremony}` });
  });

  app.post("/admin/step-up/page/result", scope.admin(), bounded, validateJson(ceremonyId), (c) => {
    c.header("Cache-Control", "no-store");
    const collected = pages.collect(c.req.valid("json").ceremony, deps.requester(c));
    if (collected === undefined) throw expired();
    if (collected === "pending")
      throw new HttpError(409, "STEP_UP_PENDING", "Your passkey hasn't confirmed this yet.");
    return c.json(deps.issue(collected));
  });

  app.get("/devices/step-up/:ceremony", scope.public(), (c) => {
    c.header("Cache-Control", "no-store");
    limited(c);
    const id = c.req.param("ceremony");
    const value = CEREMONY_ID.test(id) ? pages.waiting(id) : undefined;
    if (!value) throw expired();
    return c.json({
      action: value.action,
      ...(value.device ? { device: value.device } : {}),
      confirmed: value.confirmed,
      expiresAt: value.expiresAt,
      callback: stepUpCallback(id),
    });
  });

  app.post("/devices/step-up/options", scope.public(), bounded, validateJson(ceremonyId), (c) => {
    c.header("Cache-Control", "no-store");
    limited(c);
    const value = pages.waiting(c.req.valid("json").ceremony);
    if (!value || value.confirmed) throw expired();
    const ceremony = deps.ceremony(value.binding);
    if (!ceremony) throw deps.unavailable();
    return c.json(ceremony);
  });

  app.post("/devices/step-up", scope.public(), bounded, validateJson(assertion), async (c) => {
    c.header("Cache-Control", "no-store");
    limited(c);
    const { ceremony, proof } = c.req.valid("json");
    const value = pages.waiting(ceremony);
    if (!value || value.confirmed) throw expired();
    if (!(await deps.verify(proof, value.binding)))
      throw new HttpError(
        403,
        "STEP_UP_REFUSED",
        "That passkey can't approve changes here. Use the passkey you set up for this gateway.",
      );
    pages.confirm(ceremony);
    return c.json({ confirmed: true, callback: stepUpCallback(ceremony) });
  });
}
