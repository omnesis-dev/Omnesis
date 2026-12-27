// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { checkPage, pin, readPublic, Refused, type RequestLimits } from "./public.js";

const start = new URL("https://news.example.org/entry");
const limits: RequestLimits = { signal: new AbortController().signal, limit: () => 100 };
const first = { address: "8.8.8.8", family: 4 as const };
const second = { address: "8.8.4.4", family: 4 as const };

describe("public link boundary", () => {
  it.each([
    "http://example.org",
    "file:///etc/passwd",
    "https://user:pass@example.org/",
    "https://127.0.0.1",
    "https://[::1]/",
    "https://localhost",
    "https://service.local",
    "https://a.internal",
    "https://example.org:8443/",
    "https://example.org./",
    "https://example.org/reset/password",
    "https://example.org/verify-email/example",
    "https://example.org/unsubscribe?id=5",
    "https://example.org/%256cogout",
    "https://example.org?%61ccess_token=1234",
    "https://example.org?code=abc",
    "https://example.org/?tracking=x%26code%3Dsecret",
    "https://example.org/#access_token=private",
    "https://example.org?hmac=private",
    "https://example.org?X-Amz-Signature=xy",
    "https://example.org#token=42",
    "https://example.org?id=2&return_to=https%3A%2F%2Fexample.org",
    "https://example.org/redirect?url=http%3A%2F%2Fexample.org",
    "https://app.slack.com/client/a",
    "https://x.com/messages/a",
    "https://example.org/path?sessionId=1",
  ])("refuses %s before DNS", async (value) => {
    const resolve = vi.fn();
    await expect(readPublic(new URL(value), limits, { resolve, get: vi.fn() })).rejects.toThrow(
      Refused,
    );
    expect(resolve).not.toHaveBeenCalled();
  });
  it.each([
    "https://youtu.be/abcdefghijk?t=20",
    "https://example.org/recipes?portion=2#steps",
    "https://example.org/intro.pdf",
  ])("accepts %s", (value) => expect(() => checkPage(new URL(value))).not.toThrow());
  it("pins again on a same-host redirect and never follows a mixed private answer", async () => {
    const resolve = vi
      .fn()
      .mockResolvedValueOnce([first])
      .mockResolvedValueOnce([second])
      .mockResolvedValue([second, { address: "::1", family: 6 }]);
    const get = vi
      .fn()
      .mockResolvedValueOnce(new URL("/two", start))
      .mockResolvedValueOnce(new URL("/three", start));
    await expect(readPublic(start, limits, { resolve, get })).rejects.toThrow(Refused);
    expect(get.mock.calls.map((args) => args[1])).toEqual([first, second]);
  });
  it("checks the next action URL before its DNS query", async () => {
    const resolve = vi.fn().mockResolvedValue([first]);
    const get = vi.fn().mockResolvedValue(new URL("https://other.example.org/delete?id=25"));
    await expect(readPublic(start, limits, { resolve, get })).rejects.toThrow(Refused);
    expect(resolve).toHaveBeenCalledTimes(1);
  });
  it("does not include the fragment in outbound requests", async () => {
    const get = vi
      .fn()
      .mockResolvedValue({ url: start, type: "text/plain", body: Buffer.from("test") });
    await readPublic(new URL("#chapter", start), limits, { resolve: async () => [first], get });
    expect(get.mock.calls[0]![0].href).toBe(start.href);
  });
  it("aborts during lookup", async () => {
    const controller = new AbortController();
    const result = pin(start.hostname, controller.signal, () => new Promise(() => {}));
    controller.abort();
    await expect(result).rejects.toThrow();
  });
  it.each([
    "::ffff:127.0.0.1",
    "::7f00:1",
    "::1",
    "fc00::1",
    "64:ff9b::7f00:1",
    "fe80::1",
    "2001:db8::1",
    "2002::1",
  ])("blocks special address %s", async (address) => {
    await expect(
      pin(start.hostname, limits.signal, async () => [{ address, family: 6 }]),
    ).rejects.toThrow(Refused);
  });
  it("caps redirect loops", async () => {
    const get = vi.fn().mockResolvedValue(start);
    await expect(readPublic(start, limits, { get, resolve: async () => [first] })).rejects.toThrow(
      Refused,
    );
    expect(get).toHaveBeenCalledTimes(5);
  });
});
