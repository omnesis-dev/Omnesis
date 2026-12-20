// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The approval page an agent's client links to: it shows the approval the link names, decides
// with the session or the passkey on exactly the revision it showed, and says why a decision
// did not go through.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// DOMPurify needs a full browser DOM; what the page relies on is asked of the renderer's own output.
vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));
vi.mock("../api.js", () => ({ apiFetch: vi.fn() }));

// @ts-expect-error — portal modules are plain JS.
import { ApprovalLinkView, approvalLinkId, decideWithPasskey, readAnswerWithPasskey } from "./approval-link.js";

const LINK = "L".repeat(32);

function view(extra: Record<string, unknown> = {}) {
  return {
    kind: "watch-task",
    approvalId: "task-approval",
    revision: "rev-1",
    status: "pending",
    title: "Confirm the Claude task for this watch?",
    requester: "Planning agent",
    summary: "Confirming delivers this watch's firings to the Claude task the agent supplied.",
    details: [{ label: "Watch", value: "Invoices from the invented supplier" }],
    reasons: [],
    approveLabel: "Confirm task",
    denyLabel: "Remove task",
    expiresAt: null,
    passkeyRequired: false,
    answerHeldInOmnesis: false,
    ...extra,
  };
}

/** Lets effects, fetches and their JSON bodies finish. */
async function settle() {
  for (let i = 0; i < 5; i += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("approval link page", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(() => {
    render(null, host);
    vi.unstubAllGlobals();
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  async function mount(page: Record<string, unknown>, props: Record<string, unknown> = {}) {
    vi.stubGlobal("fetch", vi.fn(async () => json(page)));
    await act(async () => {
      render(h(ApprovalLinkView, { link: LINK, ...props }), host);
    });
    await settle();
  }

  async function click(label: string) {
    const button = [...host.querySelectorAll("button")].find((each) => each.textContent?.trim() === label)!;
    await act(async () => {
      button.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    await settle();
  }

  test("reads the link from the fragment only when it is well formed", () => {
    expect(approvalLinkId({ hash: `#${LINK}` })).toBe(LINK);
    expect(approvalLinkId({ hash: "#short" })).toBeNull();
    expect(approvalLinkId({ hash: "" })).toBeNull();
  });

  test("shows the request and approves it with the session, on the revision shown", async () => {
    const withSession = vi.fn(async () => json({ outcome: "resolved", status: "approved" }));
    await mount({ view: view(), passkey: false, signedIn: true }, { withSession });
    expect(host.textContent).toContain("Confirm the Claude task for this watch?");
    expect(host.textContent).toContain("Invoices from the invented supplier");
    await click("Confirm task");
    expect(withSession).toHaveBeenCalledWith(LINK, "approve", "rev-1");
    expect(host.querySelector(".approval-link-outcome.approved")).not.toBeNull();
  });

  test("uses the passkey for an approval that needs it, even when signed in", async () => {
    const withSession = vi.fn();
    const withPasskey = vi.fn(async () => json({ outcome: "resolved", status: "approved" }));
    await mount(
      { view: view({ passkeyRequired: true }), passkey: true, signedIn: true },
      { withSession, withPasskey },
    );
    await click("Confirm task");
    expect(withSession).not.toHaveBeenCalled();
    expect(withPasskey).toHaveBeenCalledWith(LINK, "approve", "rev-1");
  });

  test("tells a visitor without a session or passkey how to decide", async () => {
    await mount({ view: view(), passkey: false, signedIn: false });
    await click("Confirm task");
    expect(host.querySelector("[role=alert]")?.textContent).toBeTruthy();
  });

  test("reloads the request when it changed, and shows the gateway's reason", async () => {
    const withSession = vi.fn(async () =>
      json({ code: "APPROVAL_CHANGED", error: "The request changed. Reload this page to review it again." }, 409),
    );
    await mount({ view: view(), passkey: false, signedIn: true }, { withSession });
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const loads = fetchMock.mock.calls.length;
    await click("Confirm task");
    expect(host.querySelector("[role=alert]")?.textContent).toContain("The request changed");
    expect(fetchMock.mock.calls.length).toBeGreaterThan(loads);
  });

  test("says so in its own words when the gateway names a refusal, and generically otherwise", async () => {
    const withSession = vi
      .fn()
      .mockResolvedValueOnce(json({ code: "APPROVAL_SETTLED", error: "Server words." }, 409))
      .mockResolvedValueOnce(json({ code: "SOMETHING_NEW", error: "Server words." }, 500));
    await mount({ view: view(), passkey: false, signedIn: true }, { withSession });
    await click("Confirm task");
    expect(host.querySelector("[role=alert]")?.textContent).toContain("already decided or withdrawn");
    await click("Confirm task");
    const alert = host.querySelector("[role=alert]")?.textContent ?? "";
    expect(alert).toContain("couldn't be saved");
    expect(alert).not.toContain("Server words");
  });

  test("shows a decision already made elsewhere instead of buttons", async () => {
    await mount({ view: view({ status: "denied" }), passkey: true, signedIn: true });
    expect(host.querySelector(".approval-link-outcome.denied")).not.toBeNull();
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  describe("a held answer", () => {
    const ANSWER = "The fictional Q4 budget review is on 12 March.";
    const SOURCES = [
      { title: "Q4 budget review", sourceType: "calendar-x", source: "Invented Calendar", timestamp: "2027-03-12T10:00:00Z", url: "https://calendar.example.com/e/1", appUrl: null },
      { title: null, sourceType: "chat-x", source: "Invented Chat", timestamp: null, url: null, appUrl: "chat-x://thread/2" },
    ];
    const held = () => view({ kind: "answer", answerHeldInOmnesis: true, approveLabel: "Share answer", denyLabel: "Don't share" });

    test("is on the page for a signed-in owner, with no link to another page", async () => {
      await mount({ view: held(), passkey: true, signedIn: true, heldAnswer: ANSWER });
      expect(host.querySelector(".approval-link-answer")?.textContent?.trim()).toBe(ANSWER);
      expect(host.querySelectorAll("a")).toHaveLength(0);
      expect(host.querySelectorAll("button")).toHaveLength(2);
    });

    test("is shown on the same page after the passkey", async () => {
      const readAnswer = vi.fn(async () => json({ heldAnswer: ANSWER }));
      await mount({ view: held(), passkey: true, signedIn: false, heldAnswer: null }, { readAnswer });
      expect(host.textContent).not.toContain(ANSWER);
      await click("Show the answer with your passkey");
      expect(readAnswer).toHaveBeenCalledWith(LINK, "rev-1");
      expect(host.querySelector(".approval-link-answer")?.textContent?.trim()).toBe(ANSWER);
      expect(host.querySelectorAll("a")).toHaveLength(0);
    });

    test("shows every source released with it, opening only web links", async () => {
      await mount({
        view: held(), passkey: true, signedIn: true, heldAnswer: ANSWER, heldSources: SOURCES,
        sourceIcons: { "calendar-x": "data:image/png;base64,AAAA" },
      });
      const rail = host.querySelector(".approval-link-sources")!;
      expect(rail.textContent).toContain("Sources also shared");
      expect(rail.textContent).toContain("Q4 budget review");
      expect(rail.textContent).toContain("Invented Calendar · ");
      expect(rail.textContent).toContain("Invented Chat · app link");
      expect([...rail.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://calendar.example.com/e/1"]);
      expect(rail.querySelectorAll("li")[1]!.firstElementChild?.getAttribute("title")).toBe("chat-x://thread/2");
      expect(rail.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    });

    test("shows the sources the passkey reveals with the answer", async () => {
      const readAnswer = vi.fn(async () => json({ heldAnswer: ANSWER, heldSources: SOURCES, sourceIcons: {} }));
      await mount({ view: held(), passkey: true, signedIn: false, heldAnswer: null, heldSources: [] }, { readAnswer });
      expect(host.querySelector(".approval-link-sources")).toBeNull();
      await click("Show the answer with your passkey");
      expect(host.querySelectorAll(".approval-link-sources li")).toHaveLength(2);
    });

    test("draws its Markdown, with link destinations, images and HTML as text", async () => {
      const heldAnswer =
        "**Bring** the [agenda](https://docs.example.com/a?x=1&y=2).\n\n![pixel](https://tracker.example.com/p.png) <img src=x onerror=alert(1)>";
      await mount({ view: held(), passkey: true, signedIn: true, heldAnswer });
      const answer = host.querySelector(".approval-link-answer")!;
      expect(answer.querySelector("strong")?.textContent).toBe("Bring");
      expect(answer.textContent).toContain("agenda (https://docs.example.com/a?x=1&y=2)");
      expect(answer.textContent).toContain("[pixel] (https://tracker.example.com/p.png)");
      expect(answer.textContent).toContain("<img src=x onerror=alert(1)>");
      expect(answer.querySelectorAll("img")).toHaveLength(0);
    });

    test("drops characters that would let an address read as another one", async () => {
      await mount({ view: held(), passkey: true, signedIn: true, heldAnswer: "[menu](https://example.com/a) \u202Eevil\u2069" });
      expect(host.querySelector(".approval-link-answer")?.textContent?.trim()).toBe("menu (https://example.com/a) evil");
    });

    test("keeps why Omnesis asks beside the buttons", async () => {
      await mount({ view: { ...held(), reasons: ["It includes invented schedule details."] }, passkey: true, signedIn: true, heldAnswer: ANSWER });
      expect(host.querySelector(".approval-link-why")?.textContent).toBe("It includes invented schedule details.");
    });

    test("says why it could not be shown", async () => {
      const readAnswer = vi.fn(async () => json({ code: "SOMETHING_NEW", error: "Server words." }, 500));
      await mount({ view: held(), passkey: true, signedIn: false, heldAnswer: null }, { readAnswer });
      await click("Show the answer with your passkey");
      expect(host.querySelector("[role=alert]")?.textContent).toContain("The answer couldn't be shown");
    });

    test("asks a visitor with neither a session nor a passkey to sign in", async () => {
      await mount({ view: held(), passkey: false, signedIn: false, heldAnswer: null });
      expect(host.textContent).toContain("To read the answer here, sign in");
    });

    test("confirms the passkey for reading exactly this revision", async () => {
      const posted: Array<{ url: string; body: unknown }> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init: RequestInit) => {
          posted.push({ url, body: JSON.parse(String(init.body)) });
          return url.endsWith("/options") ? json({ challenge: "fictional" }) : json({ heldAnswer: ANSWER });
        }),
      );
      await readAnswerWithPasskey(LINK, "rev-1", { prove: async () => ({ type: "gateway-passkey" }) });
      expect(posted).toEqual([
        { url: `/devices/approval-link/${LINK}/answer/options`, body: { revision: "rev-1" } },
        { url: `/devices/approval-link/${LINK}/answer`, body: { revision: "rev-1", proof: { type: "gateway-passkey" } } },
      ]);
    });
  });

  test("confirms the passkey for exactly this decision and revision", async () => {
    const posted: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        posted.push({ url, body: JSON.parse(String(init.body)) });
        return url.endsWith("/options") ? json({ challenge: "fictional" }) : json({ outcome: "resolved", status: "denied" });
      }),
    );
    const prove = vi.fn(async () => ({ type: "gateway-passkey" }));
    const response = await decideWithPasskey(LINK, "deny", "rev-1", { prove });
    expect(response.ok).toBe(true);
    expect(posted).toEqual([
      { url: `/devices/approval-link/${LINK}/options`, body: { decision: "deny", revision: "rev-1" } },
      {
        url: `/devices/approval-link/${LINK}`,
        body: { decision: "deny", revision: "rev-1", proof: { type: "gateway-passkey" } },
      },
    ]);
  });
});
