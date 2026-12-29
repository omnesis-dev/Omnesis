// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { DesktopGatewayRefusal, requestDesktopGateway } from "./gateway-access.js";
import { desktopText } from "./platform/index.js";
import type {
  DesktopEnrollmentRole,
  DesktopEnrollmentUI,
  DesktopGatewayChoice,
} from "./enrollment.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopProtocolContext, DesktopShownInteraction } from "./protocol.js";

export const desktopAccountSchema = z.object({
  account: z.object({ linked: z.boolean() }).optional(),
  // Independently validated capability evidence. Legacy/malformed evidence must not break account sign-in.
  tunnel: z.unknown().optional(),
  certificate: z.unknown().optional(),
  publicMcp: z.unknown().optional(),
  publicOrigin: z.string().optional(),
  // Present only while the gateway is unlinked and the relay restricts new accounts.
  signup: z
    .object({ inviteOnly: z.boolean().optional(), closed: z.boolean().optional() })
    .optional(),
  config: z.object({ acmeTermsUrl: z.string().optional() }).optional(),
  connect: z
    .object({
      state: z.enum(["idle", "waiting", "registering", "linking", "done", "failed"]),
      step: z.enum(["registering", "certificate", "tunnel"]).optional(),
      existingAccount: z.literal(true).optional(),
      authorizeUrl: z.string().optional(),
      connectUrl: z.string().optional(),
      connectShortUrl: z.string().optional(),
      code: z.string().optional(),
      expiresAt: z.number().optional(),
      verification: z.object({ url: z.string(), expiresAt: z.number() }).optional(),
      error: z.string().optional(),
    })
    .optional(),
});
export type DesktopAccount = z.infer<typeof desktopAccountSchema>;
const accountConnectParams = z
  .object({
    intent: z.enum(["create", "existing"]).default("existing"),
    termsAccepted: z.literal(true),
    invite: z.string().trim().min(1).max(2048).optional(),
  })
  .strict();

export function safeBrowserUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Invalid browser destination");
  return url.href;
}

/** Only a validated, fixed action value can complete a browser interaction. */
export function continued(value: unknown): true {
  if (value !== "continue") throw new Error("Invalid browser response");
  return true;
}

/**
 * Where connecting an account stands, as the app shows it: one step at a time, each moving on by
 * itself once the gateway sees it done. `verify` is the relay's check that a person is
 * connecting; `signIn` the account page; `secureAddress` the gateway registering, getting its
 * certificate and opening its connection; `linking` attaching it to the account; `done` the end,
 * saying whether an account that already existed was used.
 */
export type DesktopAccountStep =
  | { stage: "starting" }
  | { stage: "verify"; url: string; expiresAt?: number }
  | {
      stage: "signIn";
      url: string;
      code?: string;
      connectUrl?: string;
      expiresAt?: number;
    }
  | { stage: "secureAddress"; step?: "registering" | "certificate" | "tunnel" }
  | { stage: "linking" }
  | { stage: "done"; existingAccount: boolean };

const displayCode = (code: string | undefined) =>
  code !== undefined && /^[A-Z0-9-]{4,16}$/.test(code) ? code : undefined;

/** The step a gateway's connection status shows. Only HTTPS destinations are passed on. */
export function desktopAccountStep(status: DesktopAccount): DesktopAccountStep {
  const connect = status.connect;
  if (status.account?.linked)
    return { stage: "done", existingAccount: connect?.existingAccount === true };
  if (connect?.verification)
    return {
      stage: "verify",
      url: safeBrowserUrl(connect.verification.url),
      expiresAt: connect.verification.expiresAt,
    };
  if (connect?.state === "waiting" && connect.authorizeUrl) {
    const code = displayCode(connect.code);
    const other = connect.connectShortUrl ?? connect.connectUrl;
    return {
      stage: "signIn",
      url: safeBrowserUrl(connect.authorizeUrl),
      ...(code && other ? { code, connectUrl: safeBrowserUrl(other) } : {}),
      ...(connect.expiresAt === undefined ? {} : { expiresAt: connect.expiresAt }),
    };
  }
  if (connect?.state === "registering")
    return { stage: "secureAddress", ...(connect.step ? { step: connect.step } : {}) };
  if (connect?.state === "linking") return { stage: "linking" };
  if (connect?.state === "done")
    return { stage: "done", existingAccount: connect.existingAccount === true };
  return { stage: "starting" };
}

/**
 * Who may create a new Omnesis account right now. A gateway that names no restriction (the relay
 * is open, or the gateway predates the field) offers account creation without asking for an
 * invite. Signing in to an existing account works in every mode.
 */
export function desktopSignupPolicy(
  signup: DesktopAccount["signup"],
): "closed" | "invite" | "open" {
  if (signup?.closed) return "closed";
  if (signup?.inviteOnly) return "invite";
  return "open";
}

/** The relay is not creating new accounts; the person can still connect an existing one. */
export class DesktopSignupClosed extends Error {
  constructor() {
    super("Omnesis accounts are closed for now");
  }
}

const accountRemedies: Readonly<Record<string, string>> = {
  "invite-required":
    "Creating an account needs an invitation. Paste your invitation link and try again.",
  "invite-invalid": "That invitation code was not accepted. Check the code and try again.",
  "invite-expired": "That invitation has expired. Ask for a new invitation and try again.",
  "invite-used":
    "That invitation has already been used. Sign in to your existing account or use a new invitation.",
  expired: "Account sign-in expired. Start sign-in again.",
  capacity: "The connection service is busy. Try again in a moment.",
};
export class DesktopAccountFailure extends Error {
  /** @param reason What stood in the way, when no code of the relay names it. */
  constructor(code: string | undefined, reason?: string) {
    super(
      code && Object.hasOwn(accountRemedies, code)
        ? accountRemedies[code]
        : (reason ??
            "Your account could not connect. Check your internet connection and try again."),
    );
  }
}

export async function connectDesktopAccount(
  profile: DesktopProfile,
  params: unknown,
  context: DesktopProtocolContext,
  dependencies: {
    request?: typeof requestDesktopGateway;
    sleep?: (signal: AbortSignal) => Promise<void>;
  } = {},
): Promise<DesktopAccount> {
  const input = accountConnectParams.parse(params);
  const request = dependencies.request ?? requestDesktopGateway;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(10 * 60_000)]);
  let linked = false;
  const progress = context.interactions.show(
    "accountConnect",
    { stage: "starting", intent: input.intent },
    signal,
  );
  let shown = "";
  const report = (step: DesktopAccountStep) => {
    const next = JSON.stringify(step);
    if (next === shown) return;
    shown = next;
    progress.update({ ...step, intent: input.intent });
  };
  try {
    let status: DesktopAccount;
    try {
      status = desktopAccountSchema.parse(
        await request(profile, "/admin/cloud-relay/connect", {
          method: "POST",
          body: input,
          signal,
        }),
      );
    } catch (error) {
      if (!(error instanceof DesktopGatewayRefusal) || error.status !== 400) throw error;
      if (error.code === "signup-closed") throw new DesktopSignupClosed();
      throw new DesktopAccountFailure(error.code);
    }
    for (;;) {
      signal.throwIfAborted();
      if (status.connect?.state === "failed") {
        if (status.connect.error === "signup-closed") throw new DesktopSignupClosed();
        throw new DesktopAccountFailure(status.connect.error);
      }
      const step = desktopAccountStep(status);
      report(step);
      if (status.account?.linked) {
        linked = true;
        return status;
      }
      await (
        dependencies.sleep ?? ((currentSignal) => delay(1000, undefined, { signal: currentSignal }))
      )(signal);
      status = desktopAccountSchema.parse(await request(profile, "/admin/cloud-relay", { signal }));
    }
  } finally {
    // The app keeps its own record of the finished connection's `done` step.
    progress.end();
    if (!linked) {
      await request(profile, "/admin/cloud-relay/connect/cancel", {
        method: "POST",
        body: {},
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    }
  }
}

/** Discovery is a choice, never authority to pair. Creating a separate home is a different action. */
export function chooseDesktopHome(
  context: DesktopProtocolContext,
  choices: readonly DesktopGatewayChoice[],
  signal: AbortSignal,
  fresh: boolean,
): Promise<DesktopGatewayChoice | "createSeparate"> {
  const canCreateSeparate = fresh && choices.length > 0 && choices.every((choice) => choice.online);
  const names = choices.map((choice) => choice.displayName?.trim() || "Omnesis library");
  const unique = new Set(names).size === names.length;
  return context.interactions.ask<DesktopGatewayChoice | "createSeparate">(
    "chooseGateway",
    {
      canCreateSeparate,
      choices: choices.map((choice, index) => ({
        id: choice.gatewayId,
        name: unique ? names[index] : `${names[index]} (${index + 1})`,
        online: choice.online,
      })),
    },
    (value) => {
      if (canCreateSeparate && value === "createSeparate") return value;
      const selected = choices.find((choice) => choice.gatewayId === value);
      if (!selected) throw new Error("Invalid library choice");
      return selected;
    },
    signal,
  );
}

/**
 * The native side of signing in to find a library. The sign-in page is shown, not asked: the
 * relay sign-in that opened it keeps polling and moves on once the browser finishes, which ends
 * the shown step. `finish` takes down whatever is still shown when the operation ends.
 */
export function desktopEnrollmentUI(
  context: DesktopProtocolContext,
): DesktopEnrollmentUI & { finish(): void } {
  let approvalRole: DesktopEnrollmentRole | undefined;
  let code: { code: string; connectUrl: string } | undefined;
  let shown: DesktopShownInteraction | undefined;
  const finish = () => {
    shown?.end();
    shown = undefined;
  };
  return {
    finish,
    connectCode: (value) => {
      const display = displayCode(value.code);
      code = display
        ? { code: display, connectUrl: safeBrowserUrl(value.connectShortUrl ?? value.connectUrl) }
        : undefined;
    },
    openBrowser: async (url, signal, role) => {
      approvalRole = role;
      finish();
      shown = context.interactions.show(
        "accountConnect",
        {
          stage: "signIn",
          intent: "find",
          url: safeBrowserUrl(url),
          ...(role ? { role } : {}),
          ...code,
        },
        signal,
      );
    },
    chooseGateway: async (choices, signal) => {
      finish();
      const selected = await chooseDesktopHome(context, choices, signal, false);
      if (selected === "createSeparate") throw new Error("Invalid library choice");
      return selected.gatewayId;
    },
    compareCode: async (value, signal) => {
      finish();
      return context.interactions.ask(
        "compareCode",
        {
          code: value.verificationCode,
          ...(approvalRole ? { role: approvalRole } : {}),
          message: desktopText(
            "Approve this Mac on the device you already use, and check that these codes match.",
          ),
        },
        (answer) => {
          if (answer !== "approve") throw new Error("Comparison was not approved");
          return true;
        },
        signal,
      );
    },
  };
}
