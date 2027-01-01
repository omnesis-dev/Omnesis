// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SyncError } from "@omnesis/types";
import {
  GraphClient,
  DeltaExpiredError,
  AuthError,
  toConnectionAuthError,
} from "./graph-client.js";

describe("toConnectionAuthError", () => {
  it("carries the account-wide scope every Outlook source shares", () => {
    const source = new AuthError("token revoked");
    const error = toConnectionAuthError(source);
    expect(error).toBeInstanceOf(SyncError);
    expect(error.kind).toBe("auth");
    expect(error.scope).toBe("connection");
    expect(error.cause).toBe(source);
    expect(error.message).toBe("token revoked");
  });
});

describe("GraphClient.getBytes", () => {
  const getToken = vi.fn(async () => "test-token");
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    getToken.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the raw bytes and injects the bearer token", async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => payload.buffer,
    });

    const client = new GraphClient(getToken);
    const bytes = await client.getBytes("/me/drive/items/item-1/content");

    expect(bytes).toEqual(payload);
    expect(getToken).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.microsoft.com/v1.0/me/drive/items/item-1/content");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it("ends a request at its time limit, as something to try again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    fetchMock.mockImplementation(
      (_url, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason as Error)),
        ),
    );
    try {
      await expect(
        new GraphClient(getToken).getBytes("/me/events/e/attachments/a/$value", 4, {
          timeoutMs: 5,
        }),
      ).rejects.toMatchObject({ kind: "transient" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting to send a request again when aborted", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async () => {
      queueMicrotask(() => controller.abort());
      return new Response("", { status: 503, headers: { "Retry-After": "60" } });
    });
    await expect(
      new GraphClient(getToken).get("/me/events/e", undefined, undefined, {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accepts absolute Graph URLs for delta pagination", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => new Uint8Array([9]).buffer,
    });

    const client = new GraphClient(getToken);
    await client.getBytes("https://graph.microsoft.com/v1.0/me/drive/root/delta?$skiptoken=abc");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://graph.microsoft.com/v1.0/me/drive/root/delta?$skiptoken=abc");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it.each([false, true])(
    "cancels a download whose actual bytes exceed the limit despite a small advertised size (redirect=%s)",
    async (redirect) => {
      let reads = 0;
      const cancel = vi.fn();
      const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4]), new Uint8Array([5])];
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            const chunk = chunks[reads++];
            if (chunk) controller.enqueue(chunk);
            else controller.close();
          },
          cancel,
        },
        { highWaterMark: 0 },
      );
      if (redirect) {
        fetchMock.mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { Location: "https://download.example.com/content" },
          }),
        );
      }
      fetchMock.mockResolvedValueOnce(new Response(body, { headers: { "Content-Length": "1" } }));
      const client = new GraphClient(getToken);
      await expect(client.getBytes("/me/drive/items/oversized/content", 4)).resolves.toBeNull();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(reads).toBe(3);
      expect(fetchMock).toHaveBeenCalledTimes(redirect ? 2 : 1);
      if (redirect) {
        expect(fetchMock.mock.calls[1]![1]?.headers).toBeUndefined();
      }
    },
  );

  it("keeps a valid download exactly at its byte limit", async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    fetchMock.mockResolvedValueOnce(new Response(payload));
    const client = new GraphClient(getToken);
    await expect(client.getBytes("/me/drive/items/exact/content", 4)).resolves.toEqual(payload);
  });

  it("rejects arbitrary absolute URLs before fetching or resolving a token", async () => {
    const client = new GraphClient(getToken);

    await expect(client.getBytes("https://download.example.com/blob?token=abc")).rejects.toThrow(
      /Refusing to send a Graph API bearer token/,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it("follows Graph content redirects without forwarding the bearer token", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 302,
        headers: new Headers({ Location: "https://download.example.com/blob?token=abc" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        arrayBuffer: async () => new Uint8Array([7, 8]).buffer,
      });

    const client = new GraphClient(getToken);
    const bytes = await client.getBytes("/me/drive/items/item-1/content");

    expect(bytes).toEqual(new Uint8Array([7, 8]));
    const [graphUrl, graphInit] = fetchMock.mock.calls[0];
    expect(graphUrl).toBe("https://graph.microsoft.com/v1.0/me/drive/items/item-1/content");
    expect((graphInit.headers as Record<string, string>).Authorization).toBe("Bearer test-token");

    const [downloadUrl, downloadInit] = fetchMock.mock.calls[1];
    expect(downloadUrl).toBe("https://download.example.com/blob?token=abc");
    expect((downloadInit.headers as Record<string, string> | undefined)?.Authorization).toBe(
      undefined,
    );
  });

  it("maps 410 to DeltaExpiredError (shared with get)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 410, text: async () => "" });
    const client = new GraphClient(getToken);
    await expect(client.getBytes("/me/drive/items/x/content")).rejects.toBeInstanceOf(
      DeltaExpiredError,
    );
  });

  it("does not label unrelated exceptions as transport failures", async () => {
    const failure = new Error("unexpected token supplier failure");
    const client = new GraphClient(async () => {
      throw failure;
    });
    await expect(client.getBytes("/me/drive/items/x/content", 4)).rejects.toBe(failure);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps 401 to AuthError (shared with get)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, text: async () => "" });
    const client = new GraphClient(getToken);
    await expect(client.getBytes("/me/drive/items/x/content")).rejects.toBeInstanceOf(AuthError);
  });
});

describe("GraphClient.get", () => {
  const getToken = vi.fn(async () => "test-token");
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    getToken.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("still parses JSON after the request refactor", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ value: [{ id: "a" }] }) });
    const client = new GraphClient(getToken);
    const res = await client.get<{ value: { id: string }[] }>("/me/drive/root/delta");
    expect(res.value[0].id).toBe("a");
  });

  it("accepts absolute Graph nextLink URLs", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ value: [] }) });

    const client = new GraphClient(getToken);
    await client.get(
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$skiptoken=abc",
    );

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$skiptoken=abc",
    );
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it("rejects non-Graph absolute URLs before attaching a bearer token", async () => {
    const client = new GraphClient(getToken);

    await expect(client.get("https://evil.example.com/v1.0/me/messages")).rejects.toThrow(
      /Refusing to send a Graph API bearer token/,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(getToken).not.toHaveBeenCalled();
  });

  it("does not send a refused token again when nothing renewed it", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, text: async () => "" });
    const client = new GraphClient(getToken);
    await expect(client.get("/me/mailFolders")).rejects.toBeInstanceOf(AuthError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getToken).toHaveBeenLastCalledWith({ forceRefresh: true });
  });

  it("resends a refused request once with a renewed token", async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401, text: async () => "" })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ value: [] }) });
    const renewing = vi.fn(async (opts?: { forceRefresh?: boolean }) =>
      opts?.forceRefresh ? "renewed-token" : "stale-token",
    );
    const client = new GraphClient(renewing);
    await expect(client.get("/me/mailFolders")).resolves.toEqual({ value: [] });
    expect(
      fetchMock.mock.calls.map(
        ([, init]) => (init.headers as Record<string, string>).Authorization,
      ),
    ).toEqual(["Bearer stale-token", "Bearer renewed-token"]);
  });
});
