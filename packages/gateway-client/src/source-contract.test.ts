// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import { SOURCE_CONTRACT_WIRE_RANGE } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import { HttpGatewayClient } from "./http-gateway-client.js";
import { requireGatewaySourceContract } from "./source-contract.js";

const url = "https://gateway.example.com";
const sourceId = SourceId("fictional:account");
const supported = { status: "ok", capabilities: { sourceContract: SOURCE_CONTRACT_WIRE_RANGE } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("collector request compatibility", () => {
  test("legacy gateway sees no document/cursor request", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "ok" }));
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    await expect(
      client.upsertWithCursor({
        providerId: ProviderId("fictional"),
        sourceId,
        hasMore: false,
        cursor: { bookmark: 7 },
        presentClaims: [],
      }),
    ).rejects.toThrow("Gateway upgrade required");
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([`${url}/health`]);
  });

  test("rechecks a running collector's next cursor request after gateway replacement", async () => {
    let health: unknown = supported;
    const cursors: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, options?: RequestInit) => {
        if (path.endsWith("/health")) return Response.json(health);
        cursors.push(JSON.parse(options!.body as string));
        return Response.json({ ok: true });
      }),
    );
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    await client.setSyncState(sourceId, { bookmark: 1 });
    health = { status: "ok" };
    await expect(client.setSyncState(sourceId, { bookmark: 2 })).rejects.toThrow(
      "Gateway upgrade required",
    );
    expect(cursors).toEqual([{ cursor: { bookmark: 1 } }]);
    health = supported;
    await client.setSyncState(sourceId, { bookmark: 2 });
    expect(cursors).toEqual([{ cursor: { bookmark: 1 } }, { cursor: { bookmark: 2 } }]);
  });

  test.each([503, 500, "network"] as const)(
    "rechecks before retrying a %s cursor failure",
    async (failure) => {
      vi.useFakeTimers();
      let health: unknown = supported;
      let writes = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string) => {
          if (path.endsWith("/health")) return Response.json(health);
          writes++;
          health = { status: "ok" };
          if (failure === "network") throw new Error("fetch failed");
          return new Response("retry", { status: failure, headers: { "Retry-After": "1" } });
        }),
      );
      const client = new HttpGatewayClient(url, "fictional-token", {
        beforeRequest: () => requireGatewaySourceContract(url),
      });
      const rejection = expect(client.setSyncState(sourceId, { bookmark: 9 })).rejects.toThrow(
        "Gateway upgrade required",
      );
      await vi.runAllTimersAsync();
      await rejection;
      expect(writes).toBe(1);
    },
  );

  test("a sync waits through a restart and warming health endpoint before starting once", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(supported))
      .mockResolvedValueOnce(Response.json({ wipeEpoch: 8 }));
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    const pending = client.beginSyncAttempt(sourceId);
    await vi.advanceTimersByTimeAsync(31000);
    await expect(pending).resolves.toBe(8);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      ...Array(6).fill(url + "/health"),
      url + "/sync-state/fictional%3Aaccount/begin",
    ]);
  });

  test("aborting a sync interrupts the preflight backoff without a write", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    const pending = client.beginSyncAttempt(sourceId, { signal: controller.signal });
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test.each([
    [503, 6],
    [403, 1],
  ])("a persistent health %i never starts a sync", async (status, attempts) => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockImplementation(async () => new Response(null, { status }));
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    const failed = expect(client.beginSyncAttempt(sourceId)).rejects.toThrow(
      "health returned HTTP " + status,
    );
    await vi.advanceTimersByTimeAsync(32000);
    await failed;
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(Array(attempts).fill(url + "/health"));
  });

  test("a health deadline retries the compatibility read before sending the cursor once", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(
        new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      )
      .mockResolvedValueOnce(Response.json(supported))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    const pending = client.setSyncState(sourceId, { bookmark: 5 });
    const result = pending.catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toBeUndefined();
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      `${url}/health`,
      `${url}/health`,
      `${url}/sync-state/fictional%3Aaccount`,
    ]);
    expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toEqual({ cursor: { bookmark: 5 } });
  });

  test("health deadlines exhaust the existing retry budget without sending a cursor", async () => {
    vi.useFakeTimers();
    const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const fetcher = vi.fn().mockRejectedValue(timeout);
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    const result = client.setSyncState(sourceId, { bookmark: 5 }).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toMatchObject({
      message: "Gateway source-contract check (GET /health) failed",
      cause: timeout,
    });
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual(Array(4).fill(`${url}/health`));
  });

  test("a deadline after submitting the guarded write does not replay the mutation", async () => {
    const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(supported))
      .mockRejectedValueOnce(timeout);
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    await expect(client.setSyncState(sourceId, { bookmark: 5 })).rejects.toMatchObject({
      cause: timeout,
    });
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      `${url}/health`,
      `${url}/sync-state/fictional%3Aaccount`,
    ]);
  });

  test("an explicit abort is not retried", async () => {
    const abort = new DOMException("The operation was aborted", "AbortError");
    const fetcher = vi.fn().mockRejectedValue(abort);
    vi.stubGlobal("fetch", fetcher);
    const client = new HttpGatewayClient(url, "fictional-token", {
      beforeRequest: () => requireGatewaySourceContract(url),
    });
    await expect(client.setSyncState(sourceId, { bookmark: 5 })).rejects.toMatchObject({
      cause: abort,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("failed health probe refuses the request and sends no credential to health", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(requireGatewaySourceContract(url)).rejects.toThrow("health returned HTTP 503");
    expect(fetcher).toHaveBeenCalledWith(`${url}/health`, {
      signal: expect.any(AbortSignal),
      cache: "no-store",
    });
  });
});
