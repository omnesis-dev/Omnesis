// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVAL_APP_HTML } from "./approval-app.js";

const KEY = "dev.omnesis/approval";
const HELD_ANSWER = "Fictional held answer: the review is on Thursday.";

interface Message {
  id?: number;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

function cardMeta(status = "pending") {
  return {
    [KEY]: {
      ticket: "ticket-fictional",
      decisionNonce: "nonce-fictional",
      heldAnswer: status === "pending" ? HELD_ANSWER : null,
      view: {
        kind: "answer",
        status,
        revision: "revision-1",
        title: "Share an answer from Omnesis?",
        requester: "Research agent",
        summary: "Omnesis held this answer for your approval.",
        details: [{ label: "Question", value: "When is the review?" }],
        reasons: [],
        approveLabel: "Share answer",
        denyLabel: "Don't share",
        expiresAt: null,
        passkeyRequired: false,
        answerHeldInOmnesis: true,
      },
      linkUrl: null,
      omnesisUrl: null,
    },
  };
}

/** Runs the card's own script in a DOM, with the test as its host. */
function openCard() {
  const { document } = parseHTML(APPROVAL_APP_HTML);
  const listeners = new Map<string, (event: unknown) => void>();
  const sent: Message[] = [];
  const parent = { postMessage: (message: Message) => sent.push(message) };
  const window = {
    parent,
    openai: undefined as unknown,
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
  };
  class ResizeObserver {
    observe() {}
  }
  Object.assign(document.documentElement, { getBoundingClientRect: () => ({ height: 10 }) });

  new Function(
    "window",
    "document",
    "ResizeObserver",
    document.querySelector("script")!.textContent,
  )(window, document, ResizeObserver);
  const deliver = (data: object) =>
    listeners.get("message")!({ source: parent, data: { jsonrpc: "2.0", ...data } });
  const calls = (name: string) =>
    sent.filter((message) => message.method === "tools/call" && message.params?.name === name);
  return {
    calls,
    text: () => document.getElementById("root")!.textContent,
    buttons: () => [...document.querySelectorAll("button")].map((button) => button.textContent),
    press: (label: string) =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === label)!
        .click(),
    show: (status?: string) =>
      deliver({ method: "ui/notifications/tool-result", params: { _meta: cardMeta(status) } }),
    reply: async (message: Message, result: object) => {
      deliver({ id: message.id, result });
      await vi.advanceTimersByTimeAsync(0);
    },
    replayFromOpenAi: () => {
      window.openai = { toolResponseMetadata: cardMeta() };
      listeners.get("openai:set_globals")!({});
    },
  };
}

describe("approval card", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows the held answer with both choices while the approval waits", () => {
    const card = openCard();
    card.show();
    expect(card.text()).toContain(HELD_ANSWER);
    expect(card.buttons()).toEqual(["Share answer", "Don't share"]);
  });

  it("takes the buttons away at the press, then folds into the outcome", async () => {
    const card = openCard();
    card.show();
    card.press("Share answer");
    expect(card.buttons()).toEqual([]);
    expect(card.text()).toContain("Sending your decision");
    const [call] = card.calls("decide_approval");
    expect(call!.params!.arguments).toMatchObject({ decision: "approve", revision: "revision-1" });
    await card.reply(call!, {
      structuredContent: { outcome: "resolved", status: "approved" },
      _meta: cardMeta("approved"),
    });
    expect(card.text()).toBe("Answer shared with Research agentWhen is the review?");
    expect(card.buttons()).toEqual([]);
  });

  it("folds when the host drops the result's _meta", async () => {
    const card = openCard();
    card.show();
    card.press("Don't share");
    await card.reply(card.calls("decide_approval")[0]!, {
      structuredContent: { outcome: "resolved", status: "denied" },
    });
    expect(card.text()).toBe("Answer not sharedWhen is the review?");
  });

  it("stays folded when the host hands it the first result again", async () => {
    const card = openCard();
    card.show();
    card.press("Share answer");
    await card.reply(card.calls("decide_approval")[0]!, {
      structuredContent: { outcome: "resolved", status: "approved" },
    });
    card.replayFromOpenAi();
    card.show();
    expect(card.text()).toContain("Answer shared with");
    expect(card.buttons()).toEqual([]);
  });

  it("folds from the approval's state when the decision's own reply never comes", async () => {
    const card = openCard();
    card.show();
    await card.reply(card.calls("approval_state")[0]!, { _meta: cardMeta() });
    card.press("Share answer");
    await vi.advanceTimersByTimeAsync(4000);
    await card.reply(card.calls("approval_state")[1]!, {
      structuredContent: { status: "approved" },
    });
    expect(card.text()).toContain("Answer shared with");
  });

  it("reads the state at once when opened, so a reopened card shows an earlier decision", async () => {
    const card = openCard();
    card.show();
    const [read] = card.calls("approval_state");
    await card.reply(read!, { _meta: cardMeta("denied") });
    expect(card.text()).toContain("Answer not shared");
    expect(card.buttons()).toEqual([]);
  });

  it("gives the buttons back when the decision could not be sent", async () => {
    const card = openCard();
    card.show();
    card.press("Share answer");
    await card.reply(card.calls("decide_approval")[0]!, {
      isError: true,
      content: [{ type: "text", text: "That approval is not available to this connection." }],
    });
    expect(card.text()).toContain("not available to this connection");
    expect(card.buttons()).toEqual(["Share answer", "Don't share"]);
  });
});
