// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});
async function configured(paired = true) {
  vi.stubEnv("OMNESIS_TOKEN", "cli-test-token");
  vi.stubEnv("OMNESIS_GATEWAY_URL", "https://gateway.example.test");
  if (paired) vi.stubEnv("OMNESIS_GATEWAY_REQUEST_URL", "http://127.0.0.1:32100/");
  else vi.stubEnv("OMNESIS_GATEWAY_REQUEST_URL", undefined);
  vi.resetModules();
  return import("./utils.js");
}
test("paired relative and canonical absolute requests stay on verified adapter and forbid redirects", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  const { gatewayFetch } = await configured();
  for (const path of ["/status?check=1", "https://gateway.example.test/status?check=1"]) {
    await gatewayFetch(path, { redirect: "follow" });
    expect(fetcher).toHaveBeenLastCalledWith(
      "http://127.0.0.1:32100/status?check=1",
      expect.objectContaining({
        redirect: "error",
        headers: expect.any(Headers),
      }),
    );
    expect(new Headers(fetcher.mock.calls.at(-1)?.[1].headers).get("authorization")).toBe(
      "Bearer cli-test-token",
    );
  }
});
test("paired requests never attach a credential to external origins or URL credentials", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const { gatewayFetch } = await configured();
  for (const path of [
    "https://other.example.test/status",
    "//other.example.test/status",
    "http://gateway.example.test/status",
    "https://user:password@gateway.example.test/status",
    "data:text/plain,hello",
  ]) {
    await expect(gatewayFetch(path)).rejects.toThrow("paired gateway origin");
  }
  expect(fetcher).not.toHaveBeenCalled();
});
test("legacy direct absolute URLs and redirect options preserve their existing behavior", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  const { gatewayFetch } = await configured(false);
  await gatewayFetch("https://direct.example.test/status", { redirect: "manual" });
  expect(fetcher).toHaveBeenCalledWith(
    "https://direct.example.test/status",
    expect.objectContaining({ redirect: "manual" }),
  );
});
test("without a paired transport, requests go to the gateway URL itself", async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  const { gatewayFetch, GATEWAY_REQUEST_URL } = await configured(false);
  expect(GATEWAY_REQUEST_URL).toBe("https://gateway.example.test");
  await gatewayFetch("/status?check=1", { redirect: "manual" });
  expect(fetcher).toHaveBeenLastCalledWith(
    "https://gateway.example.test/status?check=1",
    expect.objectContaining({ redirect: "manual" }),
  );
  // Absolute URLs keep their plain handling too.
  await gatewayFetch("https://direct.example.test/status");
  expect(fetcher).toHaveBeenLastCalledWith("https://direct.example.test/status", expect.anything());
});

for (const headers of [
  { "content-type": "application/json", authorization: "Bearer override" },
  new Headers({ "content-type": "application/json", authorization: "Bearer override" }),
  [
    ["content-type", "application/json"],
    ["authorization", "Bearer override"],
  ] as [string, string][],
]) {
  test("gatewayFetch overrides default headers case-insensitively for every HeadersInit form", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetcher);
    const { gatewayFetch } = await configured();
    await gatewayFetch("/status", { headers });
    const sent = new Headers(fetcher.mock.calls[0]?.[1].headers);
    expect(sent.get("content-type")).toBe("application/json");
    expect(sent.get("authorization")).toBe("Bearer override");
    expect(sent.get("user-agent")).toMatch(/omnesis/i);
  });
}
