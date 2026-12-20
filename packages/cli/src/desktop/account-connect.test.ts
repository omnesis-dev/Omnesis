// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import {
  connectDesktopAccount,
  DesktopAccountFailure,
  desktopAccountStep,
  desktopEnrollmentUI,
  DesktopSignupClosed,
  desktopSignupPolicy,
} from "./account-connect.js";
import { DesktopGatewayRefusal } from "./gateway-access.js";
import { DesktopInteractionBroker } from "./protocol.js";
import { desktopProfile } from "./environment.js";
import type { requestDesktopGateway } from "./gateway-access.js";

function fixture() {
  const profile = desktopProfile("/tmp/fictional-account-flow");
  const controller = new AbortController();
  const prompts: Record<string, unknown>[] = [];
  const broker = new DesktopInteractionBroker(async ({ interaction }) => {
    prompts.push(interaction);
  });
  const context = { signal: controller.signal, interactions: broker };
  const request = vi
    .fn<typeof requestDesktopGateway>()
    .mockResolvedValue({ account: { linked: true } });
  return { profile, controller, context, prompts, request };
}

test("account connection shows each step in turn, moving on as the gateway reports it", async () => {
  const f = fixture();
  const steps = [
    {
      account: { linked: false },
      connect: {
        state: "waiting",
        verification: { url: "https://dns.example.test/check", expiresAt: 1_900_000_000_000 },
      },
    },
    {
      account: { linked: false },
      connect: {
        state: "waiting",
        authorizeUrl: "https://relay.example.test/sign-in",
        connectUrl: "https://relay.example.test/_relay/connect",
        connectShortUrl: "https://relay.example.test/c",
        code: "ABCD-EFGH",
        expiresAt: 1_900_000_000,
      },
    },
    // Polled twice: an unchanged step is not shown again.
    {
      account: { linked: false },
      connect: {
        state: "waiting",
        authorizeUrl: "https://relay.example.test/sign-in",
        connectUrl: "https://relay.example.test/_relay/connect",
        connectShortUrl: "https://relay.example.test/c",
        code: "ABCD-EFGH",
        expiresAt: 1_900_000_000,
      },
    },
    { account: { linked: false }, connect: { state: "registering", step: "certificate" } },
    { account: { linked: false }, connect: { state: "linking" } },
    { account: { linked: true }, connect: { state: "done", existingAccount: true } },
  ];
  for (const step of steps) f.request.mockResolvedValueOnce(step);
  const result = await connectDesktopAccount(
    f.profile,
    { intent: "create", termsAccepted: true, invite: "fictional-invite" },
    f.context,
    { request: f.request, sleep: async () => {} },
  );
  expect(result.account?.linked).toBe(true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const id = f.prompts[0]!.id;
  expect(f.prompts.every((prompt) => prompt.id === id)).toBe(true);
  expect(f.prompts).toEqual([
    { id, kind: "accountConnect", stage: "starting", intent: "create" },
    {
      id,
      kind: "accountConnect",
      stage: "verify",
      intent: "create",
      url: "https://dns.example.test/check",
      expiresAt: 1_900_000_000_000,
    },
    {
      id,
      kind: "accountConnect",
      stage: "signIn",
      intent: "create",
      url: "https://relay.example.test/sign-in",
      code: "ABCD-EFGH",
      connectUrl: "https://relay.example.test/c",
      expiresAt: 1_900_000_000,
    },
    { id, kind: "accountConnect", stage: "secureAddress", intent: "create", step: "certificate" },
    { id, kind: "accountConnect", stage: "linking", intent: "create" },
    { id, kind: "accountConnect", stage: "done", intent: "create", existingAccount: true },
    { id, kind: "ended" },
  ]);
  // Nothing waits on an answer from the app.
  expect(() => f.context.interactions.respond(String(id), "continue")).toThrow();
  expect(f.request.mock.calls.map(([, path]) => path)).not.toContain(
    "/admin/cloud-relay/connect/cancel",
  );
});

test("the browser code is offered only in its display form", () => {
  const status = (code: string) => ({
    connect: {
      state: "waiting" as const,
      authorizeUrl: "https://relay.example.test/sign-in",
      connectUrl: "https://relay.example.test/_relay/connect",
      code,
    },
  });
  expect(desktopAccountStep(status("ABCD-EFGH"))).toMatchObject({ code: "ABCD-EFGH" });
  expect(desktopAccountStep(status("<b>x</b>"))).not.toHaveProperty("code");
  expect(() =>
    desktopAccountStep({
      connect: { state: "waiting", authorizeUrl: "http://relay.example.test" },
    }),
  ).toThrow();
});

test("signing in to find a library shows the page without waiting on the app", async () => {
  const f = fixture();
  const ui = desktopEnrollmentUI(f.context);
  ui.connectCode({ connectUrl: "https://relay.example.test/_relay/connect", code: "WXYZ-1234" });
  await ui.openBrowser("https://relay.example.test/desktop/begin", f.controller.signal);
  ui.finish();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const id = f.prompts[0]!.id;
  expect(f.prompts).toEqual([
    {
      id,
      kind: "accountConnect",
      stage: "signIn",
      intent: "find",
      url: "https://relay.example.test/desktop/begin",
      code: "WXYZ-1234",
      connectUrl: "https://relay.example.test/_relay/connect",
    },
    { id, kind: "ended" },
  ]);
});

test("cancelled account connection cancels gateway operation with a fresh bounded signal", async () => {
  const f = fixture();
  f.request.mockResolvedValue({ account: { linked: false }, connect: { state: "registering" } });
  await expect(
    connectDesktopAccount(
      f.profile,
      { intent: "create", termsAccepted: true, invite: "fictional-invite" },
      f.context,
      {
        request: f.request,
        sleep: async () => {
          f.controller.abort();
        },
      },
    ),
  ).rejects.toThrow();
  const cancel = f.request.mock.calls.at(-1)!;
  expect(cancel[1]).toBe("/admin/cloud-relay/connect/cancel");
  expect(cancel[2]?.signal?.aborted).toBe(false);
});

test("missing consent or invalid browser destination never succeeds", async () => {
  const f = fixture();
  await expect(
    connectDesktopAccount(f.profile, { intent: "create", termsAccepted: false }, f.context, {
      request: f.request,
    }),
  ).rejects.toThrow();
  expect(f.request).not.toHaveBeenCalled();
  f.request.mockResolvedValueOnce({
    account: { linked: false },
    connect: { state: "waiting", authorizeUrl: "http://untrusted.example.test" },
  });
  await expect(
    connectDesktopAccount(f.profile, { termsAccepted: true }, f.context, { request: f.request }),
  ).rejects.toThrow();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(f.prompts.some((prompt) => "url" in prompt)).toBe(false);
  expect(f.prompts.at(-1)).toMatchObject({ kind: "ended" });
  expect(f.request.mock.calls.at(-1)![1]).toBe("/admin/cloud-relay/connect/cancel");
});

test("native library choices and code comparisons reject unrecognized responses", async () => {
  const f = fixture();
  const ui = desktopEnrollmentUI(f.context);
  const choosing = ui.chooseGateway(
    [
      {
        gatewayId: "00000000-0000-4000-8000-000000000001",
        publicOrigin: "https://library.example.test",
        online: true,
      },
    ],
    f.controller.signal,
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const prompt = f.prompts[0]!;
  expect(() => f.context.interactions.respond(String(prompt.id), "unknown-library")).toThrow(
    "invalid",
  );
  f.context.interactions.respond(String(prompt.id), "00000000-0000-4000-8000-000000000001");
  expect(await choosing).toBe("00000000-0000-4000-8000-000000000001");
});

test("invite errors have fixed actionable messages without exposing provider error text", async () => {
  const f = fixture();
  f.request.mockResolvedValueOnce({
    account: { linked: false },
    connect: { state: "failed", error: "invite-expired" },
  });
  await expect(
    connectDesktopAccount(f.profile, { termsAccepted: true }, f.context, { request: f.request }),
  ).rejects.toThrow("invitation has expired");
  f.request.mockResolvedValueOnce({
    account: { linked: false },
    connect: { state: "failed", error: "fictional-private-provider-error" },
  });
  await expect(
    connectDesktopAccount(f.profile, { termsAccepted: true }, f.context, { request: f.request }),
  ).rejects.not.toThrow("fictional-private-provider-error");
});

test("malformed optional route evidence cannot break a linked account status", async () => {
  const f = fixture();
  f.request.mockResolvedValue({
    account: { linked: true },
    tunnel: 42,
    certificate: null,
    publicMcp: { ready: "invalid" },
  });
  const result = await connectDesktopAccount(
    f.profile,
    { intent: "existing", termsAccepted: true },
    f.context,
    { request: f.request, sleep: async () => {} },
  );
  expect(result.account?.linked).toBe(true);
});

test("the gateway's signup restriction becomes the step's policy; none means anyone may create one", () => {
  expect(desktopSignupPolicy({ closed: true })).toBe("closed");
  expect(desktopSignupPolicy({ inviteOnly: true })).toBe("invite");
  expect(desktopSignupPolicy({ inviteOnly: true, closed: true })).toBe("closed");
  expect(desktopSignupPolicy({ inviteOnly: false })).toBe("open");
  expect(desktopSignupPolicy(undefined)).toBe("open");
});

test("a create refused as closed, at the start or while connecting, is told apart from other refusals", async () => {
  const closedAtStart = fixture();
  closedAtStart.request.mockRejectedValueOnce(
    new DesktopGatewayRefusal("POST", "/admin/cloud-relay/connect", 400, "signup-closed"),
  );
  await expect(
    connectDesktopAccount(
      closedAtStart.profile,
      { intent: "create", termsAccepted: true },
      closedAtStart.context,
      { request: closedAtStart.request, sleep: async () => {} },
    ),
  ).rejects.toBeInstanceOf(DesktopSignupClosed);
  const closedLater = fixture();
  closedLater.request.mockResolvedValueOnce({
    account: { linked: false },
    connect: { state: "failed", error: "signup-closed" },
  });
  await expect(
    connectDesktopAccount(
      closedLater.profile,
      { intent: "create", termsAccepted: true },
      closedLater.context,
      { request: closedLater.request, sleep: async () => {} },
    ),
  ).rejects.toBeInstanceOf(DesktopSignupClosed);
  const invite = fixture();
  invite.request.mockRejectedValueOnce(
    new DesktopGatewayRefusal("POST", "/admin/cloud-relay/connect", 400, "invite-used"),
  );
  const refused = connectDesktopAccount(
    invite.profile,
    { intent: "create", termsAccepted: true, invite: "fictional-invite" },
    invite.context,
    { request: invite.request, sleep: async () => {} },
  );
  await expect(refused).rejects.toBeInstanceOf(DesktopAccountFailure);
  await expect(refused).rejects.toThrow(/already been used/);
});

test("the code comparison identifies each permission even after returning from the browser", async () => {
  const f = fixture();
  const ui = desktopEnrollmentUI(f.context);
  for (const role of ["interactive", "collector"] as const) {
    await ui.openBrowser("https://relay.example.test/desktop/begin", f.controller.signal, role);
    const comparison = ui.compareCode(
      { gatewayUrl: "https://library.example.test", verificationCode: "123 456" },
      f.controller.signal,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const prompt = f.prompts.at(-1)!;
    expect(prompt).toMatchObject({ kind: "compareCode", role });
    f.context.interactions.respond(String(prompt.id), "approve");
    expect(await comparison).toBe(true);
  }
});
