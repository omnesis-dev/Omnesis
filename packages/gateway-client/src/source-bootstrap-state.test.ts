// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import { SourceId } from "@omnesis/types";
import { HttpGatewayClient } from "./http-gateway-client.js";

afterEach(() => vi.unstubAllGlobals());

const source = SourceId("fixture-files:local");
const client = () => new HttpGatewayClient("http://gateway.example", "fixture-key");
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

test("retained bootstrap state is read separately from the active resume checkpoint", async () => {
  const cursor = { version: 1, identities: { "/fictional/plan.txt": "file:fictional" } };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(json({ cursor }))
    .mockResolvedValueOnce(json({ cursor: null }));
  vi.stubGlobal("fetch", fetch);
  await expect(client().getSourceBootstrapState(source)).resolves.toEqual(cursor);
  await expect(client().getSyncState(source)).resolves.toBeNull();
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining(`/sync-state/${encodeURIComponent(source)}/bootstrap-state`),
    expect.anything(),
  );
});

test("an older gateway can still lend its current committed state", async () => {
  const cursor = { version: 1, position: "fixture" };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockResolvedValueOnce(json({ cursor }));
  vi.stubGlobal("fetch", fetch);
  await expect(client().getSourceBootstrapState(source)).resolves.toEqual(cursor);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("an older gateway without a checkpoint refuses an ambiguous identity bootstrap", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockResolvedValueOnce(json({ cursor: null }));
  vi.stubGlobal("fetch", fetch);
  await expect(client().getSourceBootstrapState(source)).rejects.toThrow("Update the gateway");
});

test("an older gateway's empty checkpoint also requires an update", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(json({ cursor: {} })),
  );
  await expect(client().getSourceBootstrapState(source)).rejects.toThrow("Update the gateway");
});

test("a source with no retained or current state reads as null", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ cursor: null })));
  await expect(client().getSourceBootstrapState(source)).resolves.toBeNull();
});

test.each([null, [], {}, { cursor: [] }, { cursor: "invalid" }].map((body) => ({ body })))(
  "malformed bootstrap state fails closed: %j",
  async ({ body }) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(body)));
    await expect(client().getSourceBootstrapState(source)).rejects.toThrow(
      "invalid source bootstrap state",
    );
  },
);

test("a refused bootstrap read does not fall back to another endpoint", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("refused", { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  await expect(client().getSourceBootstrapState(source)).rejects.toThrow("403");
  expect(fetch).toHaveBeenCalledTimes(1);
});
