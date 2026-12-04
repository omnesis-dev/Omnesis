// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ticketFromResult,
  watchIdFromCreateResult,
} from "../../../plugins/omnesis-claude/hooks/watch-delivery.ts";

// Captured by the real 2.1.335 host against invented local MCP responses.
// The fixture records both sides: hooks see a JSON string in result/text,
// while $.mcp.call receives that same JSON in a text content block.
const recording = JSON.parse(
  readFileSync(new URL("./claude-code-2.1.335-hook-results.json", import.meta.url), "utf8"),
);

describe("recorded Claude Code MCP normalization", () => {
  it.each([0, 1])("reads the actual tool.call create result %i", (index) => {
    const event = recording.hookResults[index];
    expect(event.tool).toBe("mcp__fixture__create_watch");
    expect(watchIdFromCreateResult(event.result.result)).toBe("fictional-watch");
    expect(watchIdFromCreateResult(event.result)).toBe("fictional-watch");
  });

  it("reads the actual $.mcp.call ticket response", () => {
    expect(ticketFromResult(recording.mcpCallResults[2], "fictional-watch")).toEqual({
      watchId: "fictional-watch",
      ticket: `omtk_${"A".repeat(43)}`,
      cursor: "c1_synthetic",
      resource: "https://gateway.example.com/mcp",
    });
  });
});
