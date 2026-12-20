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

function cardMeta(status = "pending", extra: Record<string, unknown> = {}) {
  return {
    [KEY]: {
      ticket: "ticket-fictional",
      decisionNonce: "nonce-fictional",
      heldAnswer: status === "pending" ? HELD_ANSWER : null,
      view: {
        kind: "answer",
        status,
        revision: "revision-1",
        title: "Share this answer with Research agent?",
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
      ...extra,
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
    show: (status?: string, extra?: Record<string, unknown>) =>
      deliver({
        method: "ui/notifications/tool-result",
        params: { _meta: cardMeta(status, extra) },
      }),
    find: (selector: string) => [...document.querySelectorAll(selector)] as unknown as Element[],
    opened: () =>
      sent
        .filter((message) => message.method === "ui/open-link")
        .map((message) => (message.params as { url?: string }).url),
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

  it("lists every source beside the answer, opening only web links", () => {
    const card = openCard();
    const heldSources = [
      {
        title: "Q4 budget review",
        sourceType: "calendar-x",
        source: "Invented Calendar",
        timestamp: "2027-01-14T10:00:00Z",
        url: "https://calendar.example.com/e/1",
        appUrl: null,
      },
      {
        title: null,
        sourceType: "chat-x",
        source: "Field chat",
        timestamp: null,
        url: null,
        appUrl: "chat-x://thread/2",
      },
    ];
    card.show("pending", {
      heldSources,
      sourceIcons: { "calendar-x": "data:image/png;base64,AA" },
    });
    const rows = card.find(".src");
    expect(card.find("h2")[0]!.textContent).toBe("Sources also shared2");
    expect(rows.map((row) => row.tagName)).toEqual(["BUTTON", "DIV"]);
    expect(rows[0]!.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AA");
    expect(rows[0]!.textContent).toContain("Q4 budget reviewInvented Calendar · ");
    expect(rows[1]!.textContent).toBe("FUntitledField chat · app link");
    expect(rows[1]!.getAttribute("title")).toBe("chat-x://thread/2");
    (rows[0] as HTMLElement).click();
    expect(card.opened()).toEqual(["https://calendar.example.com/e/1"]);
    // A later state carries no logos; the card keeps the ones it opened with.
    card.show("pending", { heldSources });
    expect(card.find(".src img")).toHaveLength(1);
  });

  describe("the answer's Markdown", () => {
    const answer = (heldAnswer: string) => {
      const card = openCard();
      card.show("pending", { heldAnswer });
      return { card, root: card.find(".answer")[0]! };
    };

    it("draws headings, lists, emphasis, code, quotes and tables", () => {
      const { root } = answer(
        [
          "# Plan",
          "",
          "1. First *step*",
          "   - nested `code`",
          "2. **Second**",
          "",
          "| Item | Cost |",
          "|---|---|",
          "| Travel | 120 |",
          "",
          "> Quoted",
          "",
          "```",
          "a **b**",
          "```",
        ].join("\n"),
      );
      expect(root.querySelector(".heading strong")!.textContent).toBe("Plan");
      expect(root.querySelectorAll("ol > li")).toHaveLength(2);
      expect(root.querySelector("ol > li > ul > li code")!.textContent).toBe("code");
      expect(root.querySelector("em")!.textContent).toBe("step");
      expect([...root.querySelectorAll("th, td")].map((cell) => cell.textContent)).toEqual([
        "Item",
        "Cost",
        "Travel",
        "120",
      ]);
      expect(root.querySelector("blockquote")!.textContent).toBe("Quoted");
      expect(root.querySelector("pre")!.textContent).toBe("a **b**");
    });

    it("shows HTML and images as text, and loads nothing", () => {
      const { root } = answer(
        "<img src=x onerror=alert(1)> <script>x</script> ![pixel](https://tracker.example.com/p.png)",
      );
      expect(root.querySelectorAll("img, script")).toHaveLength(0);
      expect(root.textContent).toContain("<img src=x onerror=alert(1)>");
      expect(root.textContent).toContain("[Image: pixel] (tracker.example.com/p.png)");
    });

    it("shows where a link leads, and follows only a web one", () => {
      const { card, root } = answer(
        "[your bank](https://other.example.com/login), [run](javascript:alert(1)) and https://example.com/a_b_c.",
      );
      expect(root.textContent).toContain("your bank (other.example.com/login)");
      expect(root.textContent).toContain("run (javascript:alert(1))");
      const links = [...root.querySelectorAll("a")] as HTMLElement[];
      expect(links.map((link) => link.getAttribute("href"))).toEqual([
        "https://other.example.com/login",
        "https://example.com/a_b_c",
      ]);
      links[0]!.click();
      expect(card.opened()).toEqual(["https://other.example.com/login"]);
    });

    it("drops characters that would let an address read as another one", () => {
      const { root } = answer("[menu](https://example.com/\u202Egro.knab) \u2066now");
      expect(root.textContent).toBe("menu (example.com/gro.knab) now");
    });

    it("loses no words of text that only looks like Markdown", () => {
      const text = "2 * 3 * 4, snake_case_name, **unclosed and [brackets] \u0060tick";
      expect(answer(text).root.textContent).toBe(text);
    });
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
