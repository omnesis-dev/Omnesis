// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { AGENT_ICONS } from "../access/agent-brand.js";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { CallerMark, externalAgentAppIcon } from "./shared.js";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { ActivityRow } from "./watches.js";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { WatchReviewRow } from "./watch-review.js";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { StatusMark } from "../shared/privacy-vocabulary.js";

function renderCaller(caller: { externalAgent: { clientName: string } }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  try {
    act(() => {
      render(h(CallerMark, { caller, size: 14 }), container);
    });
    return container.innerHTML;
  } finally {
    act(() => render(null, container));
    container.remove();
  }
}

describe("audit caller logos", () => {
  beforeEach(() => {
    const { document, window } = parseHTML("<!DOCTYPE html><html><body></body></html>");
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", window);
  });

  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ["Muse", "muse"],
    ["ChatGPT", "chatgpt"],
    ["Muse 4", "muse"],
    ["Claude", "claude-apps"],
  ])("draws the %s logo from the app that signed in", (clientName, id) => {
    expect(externalAgentAppIcon({ externalAgent: { clientName } })).toBe(AGENT_ICONS[id]);
  });

  test.each(["Claude Code", "Claude Code 4", "claude_cli_7"])("uses Anthropic for the coding client %s", (clientName) => {
    expect(renderCaller({ externalAgent: { clientName } })).toContain("/model-logos/anthropic.svg");
  });

  test("never treats owner labels or loosely similar client names as app identities", () => {
    expect(externalAgentAppIcon({ externalAgent: { displayName: "Claude Code 4", narrativeName: "Muse 2" } })).toBeNull();
    expect(externalAgentAppIcon({ principalName: "Muse 2", connectionName: "Claude Code" })).toBeNull();
    expect(externalAgentAppIcon({ clientName: "Muse helper 2" })).toBeNull();
  });

  test("draws the Muse logo for a Direct session carrying the app name", () => {
    expect(externalAgentAppIcon({ clientName: "Muse" })).toBe(AGENT_ICONS.muse);
  });

  test.each([null, undefined, "", "Guv", "Fictional reader"])(
    "leaves unrecognized callers without a logo: %s",
    (clientName) => {
      expect(externalAgentAppIcon({ externalAgent: { clientName } })).toBeNull();
    },
  );

  test("renders the Muse mark beside a feed row caller", () => {
    const markup = renderCaller({ externalAgent: { clientName: "Muse" } });
    expect(markup).toContain("privacy-caller-logo");
    expect(markup).toContain("/model-logos/meta.svg");
  });

  test("renders the ChatGPT mark beside a feed row caller", () => {
    const markup = renderCaller({ externalAgent: { clientName: "ChatGPT" } });
    expect(markup).toContain("privacy-caller-logo");
    expect(markup).toContain("/model-logos/openai.svg");
  });

  test("renders the Claude mark beside a feed row caller", () => {
    const markup = renderCaller({ externalAgent: { clientName: "Claude" } });
    expect(markup).toContain("privacy-caller-logo");
    expect(markup).toContain("/portal/img/agents/claude.svg");
  });

  test("renders no logo for a caller with no recognized app", () => {
    const markup = renderCaller({ externalAgent: { clientName: "Guv" } });
    expect(markup).not.toContain("privacy-caller-logo");
  });
});

describe("audit row status marks", () => {
  beforeEach(() => {
    const { document, window } = parseHTML("<!DOCTYPE html><html><body></body></html>");
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", window);
  });

  afterEach(() => vi.unstubAllGlobals());

  function renderRow(node: unknown) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    act(() => render(node as never, container));
    return container;
  }

  const claude = { grantId: "grant-1", externalAgent: { clientName: "Claude Code", displayName: "Claude Code 5", narrativeName: "Claude Code 5" } };

  test("a watch activity row shows its status as a dot and muted label, with the agent's logo", () => {
    const row = renderRow(
      h(ActivityRow, {
        item: { kind: "call", id: "c1", at: Date.parse("2026-12-01T10:00:00Z"), connection: claude, method: "events/subscribe", outcome: "refused", subject: {} },
      }),
    );
    expect(row.querySelector(".privacy-chip")).toBeNull();
    const mark = row.querySelector(".privacy-status");
    expect(mark?.textContent?.trim()).toBe("Refused");
    expect(mark?.querySelector(".privacy-status-dot")).not.toBeNull();
    expect(row.innerHTML).toContain("privacy-caller-logo");
  });

  test("a declined watch request row carries the agent's logo and a quiet outcome", () => {
    const row = renderRow(
      h(WatchReviewRow, {
        approval: {
          id: "appr-1", status: "denied", resolvedBy: "owner", revision: 1,
          createdAt: Date.parse("2026-12-01T10:00:00Z"), integration: claude.externalAgent,
          interpretedCondition: { summary: "A note mentions the marathon entry form" },
        },
      }),
    );
    expect(row.querySelector(".privacy-chip")).toBeNull();
    expect(row.querySelector(".privacy-status .privacy-status-dot")).not.toBeNull();
    expect(row.innerHTML).toContain("privacy-caller-logo");
  });

  test("a Direct session is marked unreviewed without a badge", () => {
    const markup = renderRow(h(StatusMark, { tone: "unknown", label: "Direct · unreviewed" })).innerHTML;
    expect(markup).toContain("privacy-status--unknown");
    expect(markup).not.toContain("privacy-chip");
  });
});
