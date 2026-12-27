// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import {
  askProtection,
  readDesktopRemoteProtection,
  untilProtectionLost,
} from "./remote-protection.js";
import type { DesktopPairing } from "./enrollment.js";
const pairing: DesktopPairing = {
  kind: "collector",
  token: "fixture-token",
  gatewayUrl: "https://library.example.test",
  gatewayFingerprint: "a".repeat(64),
  gatewayCertificate: "invented-certificate",
  scopes: ["read", "write:*"],
  deviceId: "00000000-0000-4000-8000-000000000003",
};
const transport = { url: "http://127.0.0.1:18607", close: async () => {} };
const signal = () => new AbortController().signal;
test("only current encrypted evidence from the authenticated pinned local proxy passes", async () => {
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({
          tokenId: "fixture",
          storageProtection: { version: 1, atRest: "encrypted" },
        }),
      ),
  );
  expect(await readDesktopRemoteProtection(transport, pairing, signal(), fetcher)).toBe(
    "encrypted",
  );
  expect(String(fetcher.mock.calls[0]![0])).toBe("http://127.0.0.1:18607/whoami");
  expect(fetcher.mock.calls[0]![1]).toMatchObject({
    redirect: "error",
    headers: { authorization: "Bearer fixture-token" },
  });
});
test("plaintext, absent, old, unknown and oversized evidence never become protected", async () => {
  for (const [value, expected] of [
    [{ storageProtection: { version: 1, atRest: "unprotected" } }, "unprotected"],
    [{ storageProtection: { version: 1, atRest: "unavailable" } }, "unavailable"],
    [{ storageProtection: { version: 0, atRest: "encrypted" } }, "unavailable"],
    [{ status: "ok" }, "unavailable"],
    [{ storageProtection: { version: 1, atRest: true } }, "unavailable"],
  ] as const) {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(value)));
    expect(await readDesktopRemoteProtection(transport, pairing, signal(), fetcher)).toBe(expected);
  }
  const oversized = vi.fn<typeof fetch>(async () => new Response("x".repeat(65_537)));
  expect(await readDesktopRemoteProtection(transport, pairing, signal(), oversized)).toBe(
    "unavailable",
  );
});
test("offline or refused requests fail closed and cancellation cannot yield stale positive proof", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => {
    throw new Error("invented-offline");
  });
  expect(await readDesktopRemoteProtection(transport, pairing, signal(), fetcher)).toBe(
    "unavailable",
  );
  const aborted = new AbortController();
  aborted.abort();
  await expect(
    readDesktopRemoteProtection(transport, pairing, aborted.signal, fetcher),
  ).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledOnce();
  await expect(
    readDesktopRemoteProtection(
      { ...transport, url: "https://unrelated.example.test" },
      pairing,
      signal(),
      fetcher,
    ),
  ).rejects.toThrow("paired transport");
  expect(fetcher).toHaveBeenCalledOnce();
});

/** Answers in turn, and says how long the watch paused before each question. */
async function watch(...answers: Awaited<ReturnType<Parameters<typeof untilProtectionLost>[0]>>[]) {
  const pauses: number[] = [];
  const left = [...answers];
  await untilProtectionLost(
    async () => left.shift()!,
    async (ms) => pauses.push(ms),
  );
  return { pauses, left };
}

test("a request lost on the way is asked again and does not end the proof", async () => {
  const { pauses, left } = await watch("encrypted", "silent", "silent", "encrypted", "unprotected");
  expect(left).toEqual([]);
  expect(pauses).toEqual([5_000, 5_000, 1_000, 1_000, 5_000]);
});

test("an answer that is not encrypted ends the proof at once, and so does lasting silence", async () => {
  expect((await watch("unprotected", "encrypted")).left).toEqual(["encrypted"]);
  expect((await watch("unavailable", "encrypted")).left).toEqual(["encrypted"]);
  expect((await watch("silent", "silent", "silent", "encrypted")).left).toEqual(["encrypted"]);
});

test("only a library that could not be asked is silent; a refusal is an answer", async () => {
  const cut = new ReadableStream({ pull: (stream) => stream.error(new Error("invented-cut")) });
  for (const [answer, expected] of [
    [() => Promise.reject(new Error("invented-offline")), "silent"],
    [() => Promise.resolve(new Response("", { status: 502 })), "silent"],
    [() => Promise.resolve(new Response(cut)), "silent"],
    [() => Promise.resolve(new Response("", { status: 401 })), "unavailable"],
    [() => Promise.resolve(new Response("not json")), "unavailable"],
  ] as const) {
    expect(await askProtection(transport, pairing, signal(), answer)).toBe(expected);
  }
});
