// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { declaredEventsDialect, requestEventsDialect } from "./protocol.js";

describe("declaredEventsDialect", () => {
  it("reads the published extension key and the design-sketch spelling", () => {
    expect(declaredEventsDialect({ extensions: { "io.modelcontextprotocol/events": {} } })).toBe(
      "mcp",
    );
    expect(declaredEventsDialect({ events: {} })).toBe("chatgpt");
    expect(declaredEventsDialect({ elicitation: {} })).toBeNull();
    expect(declaredEventsDialect(undefined)).toBeNull();
  });
});

describe("requestEventsDialect", () => {
  it("prefers what the request declares over its User-Agent", () => {
    expect(
      requestEventsDialect(
        { extensions: { "io.modelcontextprotocol/events": {} } },
        "openai-mcp/1.0.0",
      ),
    ).toBe("mcp");
  });

  it("recognises ChatGPT, which delivers Events without declaring them, by its User-Agent prefix", () => {
    expect(requestEventsDialect({}, "openai-mcp/1.0.0")).toBe("chatgpt");
    expect(requestEventsDialect(undefined, "  OpenAI-MCP/1.0.0 (Codex)")).toBe("chatgpt");
  });

  it("does not recognise other clients or a prefix that appears later in the string", () => {
    expect(requestEventsDialect({}, "example-agent/2.0")).toBeNull();
    expect(requestEventsDialect({}, "example-agent/2.0 openai-mcp/1.0.0")).toBeNull();
    expect(requestEventsDialect({}, undefined)).toBeNull();
  });
});
