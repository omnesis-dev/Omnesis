// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  declaredEventsDialect,
  requestEventsDialect,
  requestReceivesDeliveryTickets,
} from "./protocol.js";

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

describe("the claude-code client", () => {
  it("is known to receive Events by push stream, and is the client given delivery tickets", () => {
    const userAgent = "claude-code/2.1.334 (external, cli)";
    expect(requestEventsDialect({}, userAgent)).toBe("mcp");
    expect(requestReceivesDeliveryTickets(userAgent)).toBe(true);
    expect(requestReceivesDeliveryTickets("openai-mcp/1.0.0")).toBe(false);
    expect(requestReceivesDeliveryTickets("example-agent/2.0 claude-code/2.1")).toBe(false);
    expect(requestReceivesDeliveryTickets(undefined)).toBe(false);
  });
});
