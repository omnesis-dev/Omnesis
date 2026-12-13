// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { buildBuiltinTools } from "./registry.js";

it("exposes a read-only source browse tool and preserves paginated source-owned membership", async () => {
  const page = {
    sourceId: "filing:atlas",
    containers: [{ id: "launch", label: "Launch event" }],
    nextAfter: "next-page",
  };
  const browse = vi.fn(async () => page);
  const tools = buildBuiltinTools({
    ports: {
      search: { search: async () => ({ query: "", durationMs: 0, results: [] }) },
      document: { fetch: async () => null },
      sourceBrowse: { browse },
    },
  });
  const tool = tools.find((entry) => entry.name === "browse_source");
  expect(tool).toBeDefined();
  expect(tool?.mutates).toBe(false);
  expect(
    await tool!.invoke(
      { sourceId: "filing:atlas", query: "Launch" },
      { sessionId: "session", messageId: "message" },
    ),
  ).toEqual({ kind: "structured", resultType: "source.browse", data: page });
  expect(browse).toHaveBeenCalledWith(
    { sourceId: "filing:atlas", query: "Launch", limit: 50, includeDescendants: true },
    undefined,
  );
  expect(
    await tool!.invoke({ limit: 101 }, { sessionId: "session", messageId: "message" }),
  ).toMatchObject({ kind: "error", code: "invalid_args" });
  expect(browse).toHaveBeenCalledTimes(1);
});
