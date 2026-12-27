// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { MCP, relay } from "../../testing/access.js";
import { guideFor } from "./connect-guide.js";
import { readinessOf } from "./relay.js";
import type { AgentKind } from "./agents.js";

describe("the steps to connect an assistant", () => {
  const address = { mcp: MCP, library: "https://library.example.com", code: "AB-12" };

  it("gives each kind the library's address where it needs it", () => {
    const every: AgentKind[] = [
      "claudeCode",
      "codex",
      "chatgpt",
      "claude",
      "grok",
      "muse",
      "antigravity",
      "openclaw",
      "hermes",
      "other",
    ];
    for (const kind of every) {
      const { steps } = guideFor(kind, address);
      const told = steps.filter(
        ({ commands, needsAddress }) =>
          needsAddress || commands?.some(({ text }) => text.includes("library.example.com")),
      );
      expect(told, kind).toHaveLength(1);
    }
  });

  it("quotes an address for the shell, so that nothing in it can run", () => {
    const [install] = guideFor("hermes", {
      ...address,
      library: "https://library.example.com/$(x)'",
    }).steps[0]!.commands!;
    expect(install?.text).toContain(String.raw`'https://library.example.com/$(x)'\'''`);
  });

  it("tells an address that is still being set up from one that failed", () => {
    const read = (over: object) => readinessOf(relay(over) as never);
    expect(read({})).toBe("ready");
    expect(read({ certificate: { state: "issuing" }, publicMcp: {} })).toBe("settingUp");
    expect(read({ certificate: { state: "failed" } })).toBe("certificateFailed");
    expect(read({ certificate: { state: "expiring", lastError: "late" } })).toBe("ready");
    expect(read({ tunnel: { state: "connecting" } })).toBe("reconnecting");
    expect(read({ account: { linked: false } })).toBe("notConnected");
  });
});
