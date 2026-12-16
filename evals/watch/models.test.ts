// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startInference } from "./inference.js";
import { inferenceProfile, startModels, type ModelOptions } from "./models.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.reverse()) await dispose();
  cleanup.length = 0;
  vi.unstubAllEnvs();
});

async function setup() {
  // Only a loopback stand-in sees this invented credential.
  vi.stubEnv("WATCHBENCH_API_KEY", "fictional-key");
  const dir = mkdtempSync(join(tmpdir(), "watchbench-models-"));
  cleanup.push(() => rmSync(dir, { force: true, recursive: true }));
  const received: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push(body);
      if (body.includes("wait")) return;
      if (
        req.url !== "/v1/chat/completions" ||
        req.headers.authorization !== "Bearer fictional-key"
      ) {
        res.writeHead(403).end();
        return;
      }
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "answer " + received.length } }],
          usage: {
            prompt_tokens: 50,
            completion_tokens: 10,
            prompt_tokens_details: { cached_tokens: 15 },
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const cassette = join(dir, "calls.jsonl");
  const start = async (opts: Partial<ModelOptions> = {}, isolated = false) => {
    const launch = isolated ? startInference : startModels;
    const bridge = await launch({
      compiler: "writer",
      judge: "reader",
      mode: "live",
      budgetUsd: 1,
      cassette,
      baseUrl: "http://127.0.0.1:" + address.port + "/v1",
      prices: { input: 10, cached: 5, output: 50 },
      ...opts,
    });
    cleanup.push(bridge.close);
    return {
      ...bridge,
      post: (model: string, content: string, extra = {}) =>
        fetch(bridge.url + "/v1/chat/completions", {
          method: "POST",
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content }],
            max_tokens: 100,
            ...extra,
          }),
        }),
    };
  };
  return { start, received, cassette };
}

it("records and replays exact requests including repeated samples and role identity", async () => {
  const { start, cassette, received } = await setup();
  const live = await start();
  expect((await live.post("compiler", "ping", { max_tokens: 1 })).ok).toBe(true);
  expect((await live.post("compiler", "hi", { stream: true })).status).toBe(400);
  expect(received).toHaveLength(0);
  for (const role of ["compiler", "compiler", "judge"])
    expect((await live.post(role, "hello")).ok).toBe(true);
  expect(received.map((s) => JSON.parse(s).model)).toEqual(["writer", "writer", "reader"]);
  expect(live.calls[0]).toMatchObject({
    inputTokens: 35,
    cachedTokens: 15,
    outputTokens: 10,
    usd: 0.000925,
  });
  expect(readFileSync(cassette, "utf8")).not.toContain("fictional-key");
  expect(readFileSync(cassette, "utf8")).toContain("hello");
  const replay = await start({ mode: "replay", budgetUsd: 0, baseUrl: undefined });
  for (const [i, role] of ["judge", "compiler", "compiler"].entries()) {
    expect(await (await replay.post(role, "hello")).text()).toContain("answer " + [3, 1, 2][i]);
  }
  expect((await replay.post("compiler", "hello")).ok).toBe(false);
  expect((await replay.post("judge", "different")).ok).toBe(false);
  expect(replay.calls.every((c) => c.usd === 0 && c.replayed)).toBe(true);
  expect(replay.calls.at(-1)?.error).toBe("cassette miss");
  expect(received).toHaveLength(3);
});

it("reserves across both roles and never forwards over-budget requests", async () => {
  const { start, received } = await setup();
  const bench = await start({ budgetUsd: 0.017, timeoutMs: 300 });
  const [a, b] = await Promise.all([bench.post("judge", "wait"), bench.post("compiler", "wait")]);
  expect([a.status, b.status]).toEqual([409, 409]);
  expect(received).toHaveLength(1);
  expect(bench.calls.map((c) => c.error).sort()).toEqual([
    "budget exhausted",
    "cancelled or timed out",
  ]);
});

it("keeps controlled modes isolated even with a configured backend", async () => {
  const { start, received } = await setup();
  const compiler = await start({ mode: "compiler" });
  expect(await (await compiler.post("judge", "test")).text()).toContain("matched");
  expect(
    await (await compiler.post("judge", "Review whether a document body disproves a match")).text(),
  ).toContain("confirm");
  const judge = await start({ mode: "judge" });
  expect((await judge.post("compiler", "test")).ok).toBe(false);
  expect(received).toHaveLength(0);
});

it("refuses credential-bearing and insecure upstream URLs", async () => {
  const { start } = await setup();
  for (const baseUrl of [
    "http://example.com",
    "https://example.com?q=x",
    "https://user@example.com",
  ]) {
    await expect(start({ baseUrl })).rejects.toThrow("Model URL");
  }
});

it("uses an isolated inference worker and drains the accounting channel before shutdown", async () => {
  const { start, received } = await setup();
  const worker = await start({}, true);
  expect((await worker.post("judge", "example")).ok).toBe(true);
  await worker.close();
  expect(worker.calls).toMatchObject([{ model: "reader", role: "judge", inputTokens: 35 }]);
  expect(received).toHaveLength(1);
}, 30_000);

it("rebinds gateway row IDs without conflating labels or repeated references", async () => {
  const { start } = await setup();
  const live = await start();
  const a = "00000000-0000-4000-8000-000000000001",
    b = "00000000-0000-4000-8000-000000000002";
  const c = "00000000-0000-4000-8000-000000000003";
  const directory = (x: string, y: string) =>
    "## People directory\n- " + x + " A\n- " + y + " B\n\nLookup " + x;
  await live.post("compiler", directory(a, b));
  const playback = await start({ mode: "replay", baseUrl: undefined });
  expect(
    (await playback.post("compiler", directory(c, b).replace("Lookup " + c, "Lookup " + b))).ok,
  ).toBe(false);
  expect(
    (
      await playback.post(
        "compiler",
        "## People directory\n- " + b + " B\n- " + c + " A\n\nLookup " + c,
      )
    ).ok,
  ).toBe(true);
});

it("reuses exact prior responses once and records a complete new cassette", async () => {
  const { start, cassette, received } = await setup();
  const first = await start({});
  expect((await first.post("judge", "same")).ok).toBe(true);
  const next = cassette + ".next";
  const resume = await start({ reuse: cassette, cassette: next });
  for (const question of ["same", "same", "fresh"])
    expect((await resume.post("judge", question)).ok).toBe(true);
  expect(received).toHaveLength(3);
  expect(resume.calls.map((c) => c.replayed)).toEqual([true, false, false]);
  expect(resume.calls[0].usd).toBe(0);
  const playback = await start({ mode: "replay", cassette: next, baseUrl: undefined });
  for (const question of ["same", "same", "fresh"])
    expect((await playback.post("judge", question)).ok).toBe(true);
  expect(received).toHaveLength(3);
  await expect(start({ mode: "replay", reuse: next })).rejects.toThrow("Reuse");
});

it("separates live reuse by adapter and endpoint without saving the URL", () => {
  const endpoint = "https://example.org/v1";
  expect(inferenceProfile(endpoint)).not.toContain("example.org");
  expect(inferenceProfile(endpoint)).not.toEqual(inferenceProfile());
  expect(inferenceProfile(endpoint)).not.toEqual(inferenceProfile(endpoint + "/other"));
});

it("requires search on compiler turns and keeps tool-free controls separate", async () => {
  const { start, received } = await setup();
  const bridge = await start({ compilerTools: true });
  const tools = [{ type: "function", function: { name: "search_many" } }];
  expect((await bridge.post("compiler", "missing")).status).toBe(409);
  expect(bridge.calls[0].error).toBe("compiler tool mismatch");
  expect((await bridge.post("compiler", "available", { tools })).status).toBe(200);
  expect(bridge.calls[1].offeredTools).toEqual(["search_many"]);
  expect((await bridge.post("judge", "verdict")).status).toBe(200);
  const control = await start({ compilerTools: false });
  expect((await control.post("compiler", "unexpected", { tools })).status).toBe(409);
  expect(received).toHaveLength(2);
});

it("replays search across index clock changes but requires identical evidence", async () => {
  const { start } = await setup();
  const request = (stamp: string, title: string) => ({
    messages: [
      {
        role: "tool",
        content: JSON.stringify({
          kind: "search.batch",
          items: [
            {
              kind: "search.results",
              durationMs: stamp.length,
              coverage: { status: "scanned", corpusBoundary: stamp, publishedThrough: stamp },
              results: [{ title }],
            },
          ],
        }),
      },
    ],
  });
  const live = await start();
  await live.post("compiler", "", request("old", "Slate"));
  const replay = await start({ mode: "replay" });
  expect((await replay.post("compiler", "", request("later", "Other"))).status).toBe(409);
  expect((await replay.post("compiler", "", request("later", "Slate"))).status).toBe(200);
});

it("ignores gateway latency without changing SQL results or source dates", async () => {
  const { start } = await setup();
  const request = (time: number, value: number) => ({
    messages: [
      {
        role: "tool",
        content: JSON.stringify({
          kind: "sql.rows",
          durationMs: time,
          rows: [{ durationMs: value }],
        }),
      },
      {
        role: "tool",
        content: JSON.stringify({
          kind: "document.batch",
          items: [{ kind: "document", document: { updatedAt: time, sourceCreatedAt: value } }],
        }),
      },
    ],
  });
  const live = await start();
  await live.post("compiler", "", request(1, 10));
  const replay = await start({ mode: "replay" });
  expect((await replay.post("compiler", "", request(2, 11))).status).toBe(409);
  expect((await replay.post("compiler", "", request(2, 10))).status).toBe(200);
});
