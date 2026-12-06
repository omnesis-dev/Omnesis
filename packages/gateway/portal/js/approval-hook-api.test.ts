// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
const stepUp = vi.hoisted(() => vi.fn());
const confirmStepUp = vi.hoisted(() => vi.fn());
vi.mock("./lib/gateway-passkey.js", async (original) => ({ ...(await original<Record<string, unknown>>()), stepUp }));
vi.mock("./lib/step-up-sheet.js", () => ({ confirmStepUp }));
// @ts-expect-error — portal API modules are plain JavaScript.
import { checkSession, isAuthenticated, configureApprovalHook, getApprovalHook, revokeApprovalHook, rotateApprovalHook } from "./api.js";

const settings = { enabled: true, url: "https://approvals.example.org/events", publicKey: null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const csrfToken = "c".repeat(64);
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  stepUp.mockReset(); confirmStepUp.mockReset();
  stepUp.mockResolvedValue("fictional-step-up-id"); confirmStepUp.mockResolvedValue(true);
  fetchMock = vi.fn().mockResolvedValueOnce(json({ authenticated: true, scope: "admin", csrfToken }));
  vi.stubGlobal("fetch", fetchMock);
  await checkSession();
  fetchMock.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("approval hook portal API", () => {
  test("reads without caching and sends owner mutations through the shared session and CSRF boundary", async () => {
    fetchMock.mockResolvedValueOnce(json(settings)).mockResolvedValueOnce(json({ ...settings, bearerToken: "fictional-credential" })).mockResolvedValueOnce(json({ ...settings, bearerToken: "another-fictional-credential" })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await getApprovalHook()).toEqual(settings);
    await configureApprovalHook({ url: settings.url });
    await rotateApprovalHook();
    await revokeApprovalHook();
    expect(fetchMock.mock.calls.map(([path, init]) => [path, init.method])).toEqual([
      ["/admin/privacy/approval-hook", "GET"], ["/admin/privacy/approval-hook", "PUT"],
      ["/admin/privacy/approval-hook/rotate", "POST"], ["/admin/privacy/approval-hook", "DELETE"],
    ]);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ cache: "no-store", credentials: "same-origin" });
    expect(fetchMock.mock.calls[0]![1].headers).not.toHaveProperty("X-Omnesis-CSRF");
    for (const [, init] of fetchMock.mock.calls.slice(1)) {
      expect(init).toMatchObject({ credentials: "same-origin", headers: { "X-Omnesis-CSRF": csrfToken } });
      expect(init.headers).not.toHaveProperty("Authorization");
    }
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({ url: settings.url });
  });

  test.each(["configure", "rotate"])("reuses the central passkey step-up retry for %s", async (operation) => {
    const path = operation === "configure" ? "/admin/privacy/approval-hook" : "/admin/privacy/approval-hook/rotate";
    const method = operation === "configure" ? "PUT" : "POST";
    const detail = { method, path, bodySha256: "a".repeat(64), options: "/admin/step-up/options", header: "X-Omnesis-Step-Up" };
    fetchMock.mockResolvedValueOnce(json({ code: "STEP_UP_REQUIRED", detail }, 428)).mockResolvedValueOnce(json({ ...settings, bearerToken: "fictional-credential" }));
    await (operation === "configure" ? configureApprovalHook({ url: settings.url }) : rotateApprovalHook());
    expect(confirmStepUp).toHaveBeenCalledTimes(1);
    expect(stepUp).toHaveBeenCalledWith(detail, expect.objectContaining({ post: expect.any(Function) }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]).toEqual([path, expect.objectContaining({ method, credentials: "same-origin", headers: expect.objectContaining({ "X-Omnesis-CSRF": csrfToken, "X-Omnesis-Step-Up": "fictional-step-up-id" }) })]);
    expect(fetchMock.mock.calls[1]![1].body).toBe(fetchMock.mock.calls[0]![1].body);
  });

  test("preserves actionable server validation errors", async () => {
    fetchMock.mockResolvedValueOnce(json({ error: "The signing key is invalid.", code: "BAD_REQUEST" }, 400));
    await expect(configureApprovalHook({ url: settings.url, publicKey: "fictional-invalid-key" })).rejects.toMatchObject({ serverMessage: "The signing key is invalid." });
  });
  test("uses the shared session expiry path when settings requests return401", async () => {
    expect(isAuthenticated()).toBe(true);
    fetchMock.mockResolvedValueOnce(json({ error: "Session expired.", code: "UNAUTHORIZED" }, 401));
    await expect(getApprovalHook()).rejects.toThrow();
    expect(isAuthenticated()).toBe(false);
    expect(stepUp).not.toHaveBeenCalled();
  });

});
