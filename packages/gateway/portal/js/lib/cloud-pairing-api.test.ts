// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
const apiFetch = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("../api.js", () => ({ apiFetch }));
import {
  askBeforeEveryNewDevice,
  cloudPairingConfig,
  cloudPairingRequests,
  decideCloudPairing,
  // @ts-expect-error — portal JavaScript has no sibling declarations.
} from "./cloud-pairing-api.js";
afterEach(() => {
  vi.unstubAllGlobals();
  apiFetch.mockReset();
});
test("optional configuration handles absence and refuses non-success responses", async () => {
  const transport = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", transport);
  transport.mockResolvedValueOnce(new Response("missing", { status: 404 }));
  expect(await cloudPairingConfig()).toBeNull();
  transport.mockResolvedValueOnce(new Response("private backend detail", { status: 500 }));
  await expect(cloudPairingConfig()).rejects.toThrow("Sign-in is unavailable");
  transport.mockResolvedValueOnce(
    new Response(JSON.stringify({ clientId: "fictional-client", webSignIn: true })),
  );
  expect(await cloudPairingConfig()).toEqual({ clientId: "fictional-client", webSignIn: true });
  expect(transport).toHaveBeenLastCalledWith("/devices/google/config", {
    credentials: "same-origin",
    cache: "no-store",
  });
});
test("approval reads and decisions use the shared cookie and CSRF-aware API boundary", async () => {
  apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ items: [] })));
  expect(await cloudPairingRequests()).toEqual({ items: [] });
  expect(apiFetch).toHaveBeenLastCalledWith("/admin/cloud-pairing/requests", { cache: "no-store" });
  apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
  expect(await decideCloudPairing("fictional-request", false)).toEqual({ ok: true });
  expect(apiFetch).toHaveBeenLastCalledWith("/admin/cloud-pairing/decision", {
    method: "POST",
    body: JSON.stringify({ requestId: "fictional-request", approve: false }),
  });
  apiFetch.mockResolvedValueOnce(new Response("private backend detail", { status: 503 }));
  await expect(cloudPairingRequests()).rejects.toThrow("Couldn't load device pairing requests");
  apiFetch.mockResolvedValueOnce(new Response("private backend detail", { status: 409 }));
  await expect(decideCloudPairing("fictional-request", true)).rejects.toThrow(
    "It may have expired",
  );
});
test("a decision can trust the sign-in, and a refusal never shows the gateway's own message", async () => {
  apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
  await decideCloudPairing("fictional-request", true, true);
  expect(apiFetch).toHaveBeenLastCalledWith("/admin/cloud-pairing/decision", {
    method: "POST",
    body: JSON.stringify({ requestId: "fictional-request", approve: true, trustSignIn: true }),
  });
  apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
  await decideCloudPairing("fictional-request", true, undefined, { companion: true });
  expect(apiFetch).toHaveBeenLastCalledWith("/admin/cloud-pairing/decision", {
    method: "POST",
    body: JSON.stringify({ requestId: "fictional-request", approve: true, companion: true }),
  });
  for (const body of [
    JSON.stringify({ code: "FORBIDDEN", error: "private backend detail" }),
    "not json",
  ]) {
    apiFetch.mockResolvedValueOnce(new Response(body, { status: 403 }));
    await expect(decideCloudPairing("fictional-request", true)).rejects.toThrow(
      "It may have expired",
    );
  }
});
test("an approval whose button already named the passkey says so, so no extra note comes before it", async () => {
  apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
  await decideCloudPairing("fictional-request", true, undefined, { stepUpAnnounced: true });
  expect(apiFetch).toHaveBeenLastCalledWith("/admin/cloud-pairing/decision", {
    method: "POST",
    body: JSON.stringify({ requestId: "fictional-request", approve: true }),
    stepUpAnnounced: true,
  });
});
test("making every new device ask writes ask-first, and a refusal is said plainly", async () => {
  apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ revision: 2 })));
  expect(await askBeforeEveryNewDevice()).toEqual({ revision: 2 });
  expect(apiFetch).toHaveBeenLastCalledWith("/admin/cloud-relay/enrollment", {
    method: "PUT",
    body: JSON.stringify({ policy: "ask" }),
  });
  apiFetch.mockResolvedValueOnce(new Response("private backend detail", { status: 503 }));
  await expect(askBeforeEveryNewDevice()).rejects.toThrow(
    "Couldn't change this. Try again in Settings → Connectivity.",
  );
});
