// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { afterEach, expect, test, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("../api.js", () => ({ apiFetch: request }));
import {
  relayManagement,
  relayError,
  relayHttpsUrl,
  dnsVerificationUrl,
  gatewayVersion,
  googleAuthorizationUrl,
  accountAuthorizationUrl,
  relayInvite,
  relayInviteOnly,
  relaySignupClosed,
  relayCreateRefused,
  stopTrustingSignIn,
  acknowledgeExistingAccount,
  // @ts-expect-error portal JS
} from "./cloud-relay-api.js";
afterEach(() => vi.clearAllMocks());
test("uses authenticated same-origin status and mutation calls with cancellation", async () => {
  const status = { enabled: false };
  request.mockResolvedValue({ ok: true, json: async () => status });
  const signal = new AbortController().signal;
  expect(await relayManagement("", undefined, signal)).toEqual(status);
  expect(request).toHaveBeenLastCalledWith("/admin/cloud-relay", { cache: "no-store", signal });
  // Only a page that shows how to sign up lets the gateway ask the relay about it.
  await relayManagement("", undefined, signal, "POST", { signup: true });
  expect(request).toHaveBeenLastCalledWith("/admin/cloud-relay?signup=1", { cache: "no-store", signal });
  await relayManagement("enable", { invitation: "fictional-invitation" }, signal);
  expect(request).toHaveBeenLastCalledWith("/admin/cloud-relay/enable", {
    cache: "no-store",
    signal,
    method: "POST",
    body: '{"invitation":"fictional-invitation"}',
  });
  // A choice that already said the passkey comes next tells the request so.
  await relayManagement("enrollment", { policy: "automatic" }, signal, "PUT", { stepUpAnnounced: true });
  expect(request).toHaveBeenLastCalledWith("/admin/cloud-relay/enrollment", {
    cache: "no-store",
    signal,
    method: "PUT",
    body: '{"policy":"automatic"}',
    stepUpAnnounced: true,
  });
});
test("never displays server bodies, unknown codes, paths or credentials", async () => {
  request.mockResolvedValue({ ok: false, text: () => "private-key-secret" });
  await expect(relayManagement("disable", {})).rejects.toThrow("Couldn't update your Omnesis account settings");
  expect(relayError()).toBe("");
  expect(relayError("unknown-secret-path")).toBe("An operation failed. Check settings and retry.");
  expect(relayError("__proto__")).toBe("An operation failed. Check settings and retry.");
  for (const code of [
    "relay-service-mismatch",
    "relay-service-unavailable",
    "configuration-invalid",
    "relay-unreachable",
    "dns-capacity",
    "dns-allocation-rate",
    "dns-verification-required",
    "invitation-required",
    "enrollment-refused",
    "tunnel-disconnected",
    "certificate-setup-failed",
    "certificate-renewal-failed",
    "public-endpoint-unreachable",
    "not-allowed",
    "invite-invalid",
    "invite-expired",
    "invite-used",
    "signup-closed",
  ])
    expect(relayError(code)).not.toContain("An operation failed");
});
test("the relay is invite-only only when the gateway says exactly that", () => {
  expect(relayInviteOnly({ signup: { inviteOnly: true } })).toBe(true);
  for (const status of [null, {}, { signup: null }, { signup: { inviteOnly: "true" } }])
    expect(relayInviteOnly(status)).toBe(false);
  expect(relayInviteOnly({ signup: { closed: true } })).toBe(false);
});
test("the relay is closed to new accounts only when the gateway says exactly that", () => {
  expect(relaySignupClosed({ signup: { closed: true } })).toBe(true);
  for (const status of [null, {}, { signup: null }, { signup: { closed: "true" } }, { signup: { inviteOnly: true } }])
    expect(relaySignupClosed(status)).toBe(false);
});
test("a refused invite or closed sign-up refuses creating the account, and nothing else does", () => {
  for (const code of ["invite-invalid", "invite-expired", "invite-used", "signup-closed"])
    expect(relayCreateRefused(code)).toBe(true);
  for (const code of [undefined, "", "not-allowed", "relay-unreachable", "invitation-required"])
    expect(relayCreateRefused(code)).toBe(false);
});
test("a pasted invite link, its fragment or the bare code all give the invite's token", () => {
  const token = `${"a".repeat(36)}.${"b".repeat(120)}.${"c".repeat(86)}`;
  for (const value of [
    token,
    ` ${token}\n`,
    `#${token}`,
    `https://relay.example.test/invite#${token}`,
  ])
    expect(relayInvite(value)).toBe(token);
  for (const value of [
    undefined,
    7,
    "",
    "https://relay.example.test/invite",
    `${token}x`.replace(/c+x$/, "c"),
    `${token}.extra`,
    `${"a".repeat(36)}.${"b".repeat(1000)}.${"c".repeat(86)}`,
    token.replace("a", "+"),
  ])
    expect(relayInvite(value)).toBeNull();
});
test("the gateway version is read from health and is never an error or an odd string", async () => {
  request.mockResolvedValue({ ok: true, json: async () => ({ version: "9.8.7-rc.1" }) });
  expect(await gatewayVersion()).toBe("9.8.7-rc.1");
  expect(request).toHaveBeenLastCalledWith("/health", { cache: "no-store" });
  for (const reply of [
    { ok: false, json: async () => ({ version: "9.8.7" }) },
    { ok: true, json: async () => ({ version: "9.8.7\nInjected: line" }) },
    { ok: true, json: async () => ({ version: 7 }) },
    { ok: true, json: async () => ({}) },
  ]) {
    request.mockResolvedValue(reply);
    expect(await gatewayVersion()).toBe("");
  }
  request.mockRejectedValue(new Error("offline"));
  expect(await gatewayVersion()).toBe("");
});
test("only known typed refusal codes cross the API error boundary", async () => {
  for (const code of ["dns-capacity", "dns-allocation-rate", "dns-verification-required"]) {
    request.mockResolvedValueOnce({ ok: false, json: async () => ({ code, error: "private diagnostic" }) });
    await expect(relayManagement("connect", {})).rejects.toMatchObject({ code });
  }
  request.mockResolvedValueOnce({
    ok: false,
    json: async () => ({ code: "ca-terms-required", error: "secret" }),
  });
  await expect(relayManagement("enable", {})).rejects.toMatchObject({ code: "ca-terms-required" });
  for (const body of [null, { code: "secret" }]) {
    request.mockResolvedValueOnce({ ok: false, json: async () => body });
    await expect(relayManagement("enable", {})).rejects.not.toHaveProperty("code");
  }
});
test("public terms links allow HTTPS without credentials and refuse invalid or executable URLs", () => {
  expect(relayHttpsUrl("https://ca.example.test/terms")).toBe("https://ca.example.test/terms");
  for (const value of [
    undefined,
    42,
    "https://" + "x".repeat(2050),
    "invalid",
    "http://ca.example.test/terms",
    "javascript:alert(1)",
    "https://user@ca.example.test/terms",
    "https://:password@ca.example.test/terms",
  ])
    expect(relayHttpsUrl(value)).toBeNull();
});

test("Google account linking can navigate only the fixed Google authorization endpoint", () => {
  expect(
    googleAuthorizationUrl("https://accounts.google.com/o/oauth2/v2/auth?state=fictional"),
  ).toBe("https://accounts.google.com/o/oauth2/v2/auth?state=fictional");
  for (const value of [
    undefined,
    "https://attacker.example.test/o/oauth2/v2/auth",
    "https://accounts.google.com/other",
    "http://accounts.google.com/o/oauth2/v2/auth",
  ])
    expect(() => googleAuthorizationUrl(value)).toThrow("Google authorization is unavailable");
});

test("a conflicting SNI hostname gets clear guidance without exposing certificate paths", () => {
  expect(relayError("hostname-conflict")).toBe(
    "Choose a different public gateway hostname. This name is already covered by the direct/default certificate.",
  );
});

test("certificate log check failures read as one of two plain sentences", () => {
  const sentences = new Set<string>();
  for (const code of [
    "ct-configuration-invalid",
    "ct-provider-unavailable",
    "ct-provider-refused",
    "ct-provider-invalid",
    "ct-scan-incomplete",
    "ct-journal-invalid",
    "ct-journal-write-failed",
  ]) {
    expect(relayError(code)).toContain("The check for unexpected certificates");
    sentences.add(relayError(code));
  }
  expect(sentences.size).toBe(2);
});

test("managed owner linking permits only the enrolled installation origin and exact launch contract", () => {
  const origin = "https://relay.example.test";
  const query = "operationId=00000000-0000-4000-8000-000000000000&ticket=" + "a".repeat(43);
  const url = origin + "/_relay/v2/google/browser/begin?" + query;
  expect(googleAuthorizationUrl(url, origin)).toBe(url);
  for (const invalid of [undefined, "http://relay.example.test", "https://other.example.test"])
    expect(() => googleAuthorizationUrl(url, invalid)).toThrow(
      "Google authorization is unavailable",
    );
  for (const invalid of [
    url + "#fragment",
    url + "&extra=1",
    url + "&ticket=" + "b".repeat(43),
    url.replace("operationId=00000000-0000-4000-8000-000000000000", "operationId=invalid"),
    url.replace("ticket=" + "a".repeat(43), "ticket=short"),
    origin +
      "/_relay/v2/google/browser/begin?operationId=00000000-0000-4000-8000-000000000000&operationId=00000000-0000-4000-8000-000000000000",
    origin +
      "/_relay/v2/google/browser/begin?ticket=" +
      "a".repeat(43) +
      "&ticket=" +
      "b".repeat(43),
    url.replace("/begin?", "/callback?"),
    url.replace("relay.example.test", "attacker.example.test"),
  ])
    expect(() => googleAuthorizationUrl(invalid, origin)).toThrow(
      "Google authorization is unavailable",
    );
});

test("account handoffs never accept Google URLs or another authority's launch capability", async () => {
  const origin = "https://relay.example.test",
    query = "operationId=00000000-0000-4000-8000-000000000000&ticket=" + "a".repeat(43),
    url = origin + "/_relay/v3/account-browser/begin?" + query;
  expect(accountAuthorizationUrl(url, origin)).toBe(url);
  for (const invalid of [undefined, "http://relay.example.test", "https://other.example.test"])
    expect(() => accountAuthorizationUrl(url, invalid)).toThrow();
  for (const invalid of [
    undefined,
    "javascript:alert(1)",
    "https://accounts.google.com/o/oauth2/v2/auth",
    url + "#fragment",
    url + "&extra=1",
    url.replace("ticket=" + "a".repeat(43), "ticket=short"),
    url.replace("relay.example.test", "foreign.example.test"),
    url.replace("/begin?", "/redeem?"),
    origin +
      "/_relay/v3/account-browser/begin?ticket=" +
      "a".repeat(43) +
      "&ticket=" +
      "b".repeat(43),
  ])
    expect(() => accountAuthorizationUrl(invalid, origin)).toThrow();
  // The sign-in this page chose rides along, from a fixed set only.
  expect(accountAuthorizationUrl(url, origin, "google")).toBe(`${url}&method=google`);
  expect(accountAuthorizationUrl(url, origin, "passkey")).toBe(`${url}&method=passkey`);
  for (const method of ["", "Google", "password", "google&extra=1"])
    expect(() => accountAuthorizationUrl(url, origin, method), method).toThrow();
  // A capability that already names a method is not one the relay made.
  expect(() => accountAuthorizationUrl(`${url}&method=google`, origin)).toThrow();
});

test("account launch refuses a capability with either required query field absent", () => {
  const origin = "https://relay.example.test",
    base = origin + "/_relay/v3/account-browser/begin?";
  for (const query of [
    "ticket=" + "a".repeat(43) + "&extra=1",
    "operationId=00000000-0000-4000-8000-000000000001&extra=1",
  ])
    expect(() => accountAuthorizationUrl(base + query, origin)).toThrow();
});

// @ts-expect-error portal JS
import { relayDate, relayClock } from "./cloud-relay-api.js";
test("enrollment policy uses PUT with a body", async () => {
  request.mockResolvedValue({ ok: true, json: async () => ({}) });
  await relayManagement("enrollment", { policy: "ask" }, undefined, "PUT");
  expect(request).toHaveBeenLastCalledWith("/admin/cloud-relay/enrollment", {
    cache: "no-store",
    signal: undefined,
    method: "PUT",
    body: '{"policy":"ask"}',
  });
});
test("dates and clock times accept ISO strings, milliseconds and Unix seconds, and refuse garbage", () => {
  const ms = Date.UTC(2027, 0, 10, 12);
  const date = new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  expect(relayDate(ms)).toBe(date);
  expect(relayDate(ms / 1000)).toBe(date);
  expect(relayDate(new Date(ms).toISOString())).toBe(date);
  for (const value of [undefined, null, "", "not a date"]) expect(relayDate(value)).toBe("");
  const time = new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  expect(relayClock(ms)).toBe(time);
  expect(relayClock(ms / 1000)).toBe(time);
  for (const value of [undefined, "12:00", Number.NaN]) expect(relayClock(value)).toBe("");
});

test("stopping trust in a sign-in deletes it by its encoded id and nothing else", async () => {
  const status = { revision: 2 };
  request.mockResolvedValue({ ok: true, json: async () => status });
  expect(await stopTrustingSignIn("passkey/id?x")).toEqual(status);
  expect(request).toHaveBeenLastCalledWith("/admin/cloud-relay/trusted-sign-ins/passkey%2Fid%3Fx", {
    cache: "no-store",
    signal: undefined,
    method: "DELETE",
    body: undefined,
  });
});


test("DNS verification links accept long broker tickets and reject ambiguous browser destinations", () => {
  const base = "https://dns.example.test/_dns/v2/enroll";
  const valid = `${base}?ticket=${"a".repeat(3000)}`;
  expect(dnsVerificationUrl(valid)).toBe(valid);
  for (const value of [undefined, null, 1, "not a URL", "a".repeat(16_385),
    `${base}?ticket=`, base, `${base}?ticket=one&ticket=two`, `${base}?ticket=one&next=elsewhere`,
    `${base}?ticket=one#fragment`, "http://dns.example.test/_dns/v2/enroll?ticket=one",
    "https://user@dns.example.test/_dns/v2/enroll?ticket=one",
    "https://:password@dns.example.test/_dns/v2/enroll?ticket=one",
    "https://dns.example.test/elsewhere?ticket=one",
  ]) expect(dnsVerificationUrl(value), String(value)).toBeNull();
});

test("acknowledging the existing-account notice posts once and never throws", async () => {
  request.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
  await expect(acknowledgeExistingAccount()).resolves.toBeUndefined();
  expect(request).toHaveBeenLastCalledWith("/admin/cloud-relay/connect/acknowledge", {
    cache: "no-store",
    signal: undefined,
    method: "POST",
    body: "{}",
  });
  request.mockRejectedValueOnce(new Error("offline"));
  await expect(acknowledgeExistingAccount()).resolves.toBeUndefined();
});
