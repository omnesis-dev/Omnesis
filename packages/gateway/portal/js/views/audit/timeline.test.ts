// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../api.js", () => ({
  approvePrivacyApproval: vi.fn(), denyPrivacyApproval: vi.fn(), getPrivacyApproval: vi.fn(),
  listPrivacyApprovals: vi.fn(async () => ({ approvals: [], nextCursor: null, totalCount: 0 })),
  listPrivacyExchangeFeed: vi.fn(), listDirectAuditSessions: vi.fn(),
  listSubscriptionApprovals: vi.fn(), listWatchAgentActivity: vi.fn(), getWatchV2Watch: vi.fn(),
}));
vi.mock("../../lib/router.js", () => ({ navigate: vi.fn() }));
vi.mock("../../lib/portal-signals.js", () => ({ usePortalSignal: vi.fn() }));
vi.mock("../../components/agent/assistant-markdown.js", () => ({
  AssistantMarkdown: ({ text }: { text: string }) => h("div", {}, text),
}));

// @ts-expect-error — portal modules are plain JS.
import { AuditTimeline, auditEntryAboutWatch, auditTimelineAgents, auditTimelineEntry, auditTimelineWindow } from "./timeline.js";
// @ts-expect-error — portal modules are plain JS.
import { getWatchV2Watch, listPrivacyExchangeFeed, listDirectAuditSessions, listSubscriptionApprovals, listWatchAgentActivity } from "../../api.js";

const at = (n: number) => 1_800_000_000_000 + n * 1000;
const answer = (id: string, time: number, extra = {}) => ({
  taskId: id, conversationId: "conversation-fictional", question: `Fictional request ${id}`,
  createdAt: at(time), outcome: "shared", externalAgent: { displayName: "Atlas" },
  review: null, ...extra,
});
const direct = (id: string, time: number) => ({
  id, lastEventAt: at(time), createdAt: at(time), principalName: "Notebook", eventCount: 2,
});
const review = (id: string, time: number, status = "approved") => ({
  id, createdAt: at(time), status, revision: 1, summary: `Watch request ${id}`,
  integration: { displayName: "Atlas" }, workflow: { name: "Fictional watch" },
});
const activity = (id: string, time: number) => ({
  id, kind: "call", at: at(time), method: "list_watches", outcome: "ok",
  connection: { externalAgent: { displayName: "Atlas" } },
});

const stream = (source: string, values: unknown[], partial = false, hasMore = partial) => ({
  source, partial, hasMore, entries: values.map((value) => auditTimelineEntry(source, value)),
});

describe("Audit chronology", () => {
  test("withholds older loaded tails until every participating ledger has passed them", () => {
    const result = auditTimelineWindow([
      stream("answer", [answer("a1", 10), answer("a2", 2)], true),
      stream("direct", [direct("d1", 9), direct("d2", 5)], true, false),
      stream("reviews", [review("w1", 8), review("w2", 6)], true),
    ]);
    expect(result.boundary).toBe(at(6));
    expect(result.entries.map((entry: { id: string }) => entry.id)).toEqual(["answer:a1", "direct:d1", "review:w1"]);
    expect(result.next.map((entry: { source: string }) => entry.source)).toEqual(["reviews"]);
  });

  test("an empty page with a continuation reveals no chronology before its tail is known", () => {
    const result = auditTimelineWindow([
      stream("answer", [answer("a", 10)]), stream("reviews", [], true),
    ]);
    expect(result.entries).toEqual([]);
    expect(result.next.map((item: { source: string }) => item.source)).toEqual(["reviews"]);
  });

  test("does not reorder by an answer's later approval after paging by request time", () => {
    const entry = auditTimelineEntry("answer", answer("a", 2, { sharedAt: at(12) }));
    expect(entry.at).toBe(at(2));
    const result = auditTimelineWindow([stream("answer", [answer("a", 2, { sharedAt: at(12) })]), stream("direct", [direct("d", 8)])]);
    expect(result.entries.map((item: { id: string }) => item.id)).toEqual(["direct:d", "answer:a"]);
  });

  test("a truncated Direct tail bounds the combined chronology rather than inventing missing history", () => {
    const result = auditTimelineWindow([
      stream("answer", [answer("new", 20), answer("older", 2)]),
      stream("direct", [direct("first", 15), direct("last", 10)], true, false),
    ]);
    expect(result.entries.map((entry: { id: string }) => entry.id)).toEqual(["answer:new", "direct:first"]);
    expect(result.next).toEqual([]);
    expect(result.boundary).toBe(at(10));
  });
});

let host: HTMLElement;
let oldDocument: typeof globalThis.document;
let oldWindow: typeof globalThis.window;
beforeEach(() => {
  vi.clearAllMocks();
  oldDocument = globalThis.document; oldWindow = globalThis.window;
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  Object.assign(globalThis, { document: parsed.document, window: parsed.window });
  Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
  let focused: Element | null = null;
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => focused });
  parsed.window.HTMLElement.prototype.focus = function (this: Element) { focused = this; };
  parsed.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 44, left: 0, right: 240, width: 240, height: 44, x: 0, y: 0, toJSON: () => ({}) });
  host = document.querySelector("#root")!;
  vi.mocked(listPrivacyExchangeFeed).mockResolvedValue({ exchanges: [answer("a", 10)], nextCursor: null });
  vi.mocked(listDirectAuditSessions).mockResolvedValue({ sessions: [direct("d", 9)] });
  vi.mocked(listSubscriptionApprovals).mockResolvedValue({ approvals: [review("r", 8)], nextCursor: null });
  vi.mocked(listWatchAgentActivity).mockResolvedValue({ items: [activity("c", 7)], nextCursor: null });
});
afterEach(async () => {
  await act(() => render(null, host));
  Object.assign(globalThis, { document: oldDocument, window: oldWindow });
});
async function mount(props = {}) {
  await act(async () => { render(h(AuditTimeline, { watchesAvailable: true, ...props }), host); });
  await act(async () => {});
}
function kind(label: string) {
  const button = [...host.querySelectorAll(".segmented button")].find((node) => node.textContent === label);
  if (!button) throw new Error(`No kind filter ${label}`);
  return button as HTMLButtonElement;
}

test("combines ledgers in one chronology, labels Direct as unreviewed and filters by kind", async () => {
  await mount();
  const rows = [...host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")];
  expect(rows).toHaveLength(4);
  expect(rows[0]?.textContent).toContain("Fictional request a");
  expect(rows[1]?.textContent).toContain("Direct · unreviewed");
  expect(rows[2]?.textContent).toContain("asked for a watch");
  await act(async () => kind("Direct").click());
  expect(host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")).toHaveLength(1);
  expect(host.querySelector(".audit-timeline-feed")?.textContent).toContain("Direct · unreviewed");
});

test("pending decisions stay pinned across filters and do not reappear as timeline rows", async () => {
  const pending = answer("pending", 10, {
    outcome: "needs_review", pendingCandidate: "A fictional answer.",
    approval: { id: "approval-a", status: "pending" },
  });
  vi.mocked(listPrivacyExchangeFeed).mockResolvedValue({ exchanges: [pending], nextCursor: null });
  vi.mocked(listSubscriptionApprovals).mockResolvedValue({ approvals: [review("waiting", 8, "pending")], nextCursor: null });
  await mount();
  expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(1);
  expect(host.querySelector(".audit-timeline-feed")?.textContent).not.toContain("Fictional request pending");
  expect(host.querySelector(".audit-timeline-feed")?.textContent).not.toContain("asked for a watch");
  expect(host.querySelectorAll('[aria-label="Watches waiting for your decision"] .privacy-feed-row')).toHaveLength(1);
  await act(async () => kind("Direct").click());
  expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(1);
  expect(host.querySelectorAll('[aria-label="Watches waiting for your decision"] .privacy-feed-row')).toHaveLength(1);
});

test("the feed and filter show registered app logos despite earlier unrecognized callers", async () => {
  const agent = (clientName: string) => ({ externalAgent: { displayName: "Editor", clientName } });
  vi.mocked(listPrivacyExchangeFeed).mockResolvedValue({
    exchanges: [answer("a", 10, agent("Unknown")), answer("b", 9, agent("claude-code-37"))], nextCursor: null,
  });
  vi.mocked(listDirectAuditSessions).mockResolvedValue({
    sessions: [{ ...direct("d", 8), principalName: "Notebook", clientName: "Muse 26" }],
  });
  await mount({ watchesAvailable: false });
  await act(async () => host.querySelector<HTMLButtonElement>(".audit-filter-trigger")!.click());
  for (const selector of [".audit-timeline-feed", ".audit-filter-popover"]) {
    const logos = host.querySelectorAll(selector + " .privacy-caller-logo");
    expect(logos).toHaveLength(2);
    expect(logos[0].innerHTML).toContain("/model-logos/anthropic.svg");
    expect(logos[1].innerHTML).toContain("/model-logos/meta.svg");
  }
});

test("agent name filtering applies to the shared chronology", async () => {
  await mount();
  const trigger = host.querySelector('button[aria-label^="Filter audit by agent"]') as HTMLButtonElement;
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  await act(async () => trigger.click());
  const choices = [...host.querySelectorAll('[role="menuitemradio"]')];
  expect(choices.find((choice) => choice.getAttribute("aria-checked") === "true")?.textContent).toBe("All agents");
  const notebook = choices.find((choice) => choice.textContent === "Notebook") as HTMLButtonElement;
  await act(async () => notebook.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.textContent).toContain("Notebook");
  expect(host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")).toHaveLength(1);
  expect(host.querySelector(".audit-timeline-feed")?.textContent).toContain("Notebook");
});

test("Lab disabled does not fetch or offer watch activity", async () => {
  await mount({ watchesAvailable: false });
  expect(listSubscriptionApprovals).not.toHaveBeenCalled();
  expect(listWatchAgentActivity).not.toHaveBeenCalled();
  expect([...host.querySelectorAll(".segmented button")].map((node) => node.textContent)).not.toContain("Watches");
});

test("a failed source names the missing ledger and retries without a misleading partial timeline", async () => {
  vi.mocked(listDirectAuditSessions).mockRejectedValueOnce(new Error("Unavailable"));
  await mount();
  expect(host.textContent).toContain("Could not load Direct reads: Unavailable");
  expect(host.querySelector(".audit-timeline-feed")).toBeNull();
  vi.mocked(listDirectAuditSessions).mockResolvedValue({ sessions: [direct("d", 9)] });
  const retry = [...host.querySelectorAll("button")].find((button) => button.textContent === "Retry")!;
  await act(async () => retry.click());
  expect(host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")).toHaveLength(4);
});

test("older activity loads the limiting ledger before exposing another ledger's older tail", async () => {
  vi.mocked(listPrivacyExchangeFeed).mockImplementation(async ({ cursor }: { cursor?: string }) => cursor
    ? { exchanges: [answer("oldest", 0)], nextCursor: null }
    : { exchanges: [answer("newest", 10), answer("old", 1)], nextCursor: "answers-older" });
  vi.mocked(listDirectAuditSessions).mockResolvedValue({ sessions: [] });
  vi.mocked(listSubscriptionApprovals).mockResolvedValue({ approvals: [], nextCursor: null });
  vi.mocked(listWatchAgentActivity).mockImplementation(async ({ cursor }: { cursor?: string }) => cursor
    ? { items: [activity("older", 2)], nextCursor: null }
    : { items: [activity("new", 8), activity("tail", 3)], nextCursor: "watch-older" });
  await mount();
  expect(host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")).toHaveLength(2);
  const load = () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Load older activity")!;
  await act(async () => load().click());
  await act(async () => {});
  expect(listWatchAgentActivity).toHaveBeenLastCalledWith({ limit: 50, cursor: "watch-older" });
  expect(listPrivacyExchangeFeed).toHaveBeenCalledTimes(1);
  expect(host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")).toHaveLength(4);
  await act(async () => load().click());
  await act(async () => {});
  expect(listPrivacyExchangeFeed).toHaveBeenLastCalledWith({ limit: 50, cursor: "answers-older" });
  const rows = [...host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")];
  expect(rows).toHaveLength(6);
  expect(rows.at(-2)?.textContent).toContain("Fictional request old");
  expect(rows.at(-1)?.textContent).toContain("Fictional request oldest");
});


test("the themed agent filter exposes radio choices and supports arrow keys and Escape", async () => {
  await mount();
  const trigger = host.querySelector('button[aria-label^="Filter audit by agent"]') as HTMLButtonElement;
  const key = (target: Element, value: string) => {
    const event = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(event, { key: value });
    target.dispatchEvent(event);
  };
  await act(async () => key(trigger, "ArrowDown"));
  const menu = host.querySelector('[role="menu"]')!;
  const options = [...menu.querySelectorAll('[role="menuitemradio"]')];
  expect(options.map((option) => option.textContent)).toEqual(["All agents", "Atlas", "Notebook"]);
  expect(document.activeElement).toBe(options[0]);
  await act(async () => key(menu, "ArrowDown"));
  expect(document.activeElement).toBe(options[1]);
  await act(async () => key(menu, "End"));
  expect(document.activeElement).toBe(options[2]);
  await act(async () => key(menu, "Escape"));
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

describe("Audit narrowed to one watch", () => {
  test("an entry is about a watch by its id, or by the record that authorised it", () => {
    const about = (source: string, value: unknown) => auditEntryAboutWatch({ source, value }, "w1", "sub-1");
    expect(about("watches", { watch: { watchId: "w1" } })).toBe(true);
    expect(about("watches", { subject: { watchId: "w2" } })).toBe(false);
    expect(about("watches", { subscriptionId: "sub-1" })).toBe(true);
    expect(about("reviews", { subscriptionId: "sub-1" })).toBe(true);
    expect(about("answer", { watchFiring: { watchId: "w1" } })).toBe(true);
    expect(about("answer", {})).toBe(false);
    // Direct reads are never about a watch.
    expect(about("direct", { watchId: "w1" })).toBe(false);
    expect(auditEntryAboutWatch({ source: "direct", value: {} }, null)).toBe(true);
  });

  test("shows only that watch's rows, names it in a removable filter, and asks the gateway for it", async () => {
    vi.mocked(getWatchV2Watch).mockResolvedValue({
      watch: { id: "w1", name: "parcel", status: "active", request: "Tell me when a fictional parcel ships", disclosure: { subscriptionId: "sub-1" } },
    });
    vi.mocked(listWatchAgentActivity).mockResolvedValue({
      items: [
        { ...activity("mine", 7), method: "create_watch", subject: { watchId: "w1" }, watch: { watchId: "w1", label: "Parcel" } },
        { ...activity("other", 6), method: "create_watch", subject: { watchId: "w2" }, watch: { watchId: "w2", label: "Other" } },
      ],
      nextCursor: null,
    });
    await mount({ watchId: "w1" });
    await act(async () => {});
    expect(listWatchAgentActivity).toHaveBeenCalledWith(expect.objectContaining({ watchId: "w1" }));
    const rows = [...host.querySelectorAll(".audit-timeline-feed .privacy-feed-row")];
    expect(rows).toHaveLength(1);
    // A row about a watch is one link to it, with the chevron answer rows carry.
    expect(rows[0].tagName).toBe("A");
    expect(rows[0].getAttribute("href")).toBe("/portal/watches/w1");
    expect(rows[0].querySelector(".privacy-row-chevron")).not.toBeNull();
    const filter = host.querySelector(".audit-watch-filter");
    expect(filter?.textContent).toContain("Tell me when a fictional parcel ships");
    expect(filter?.querySelector("a")?.getAttribute("href")).toBe("/portal/audit/watches");
  });
});

describe("the Agent filter's agents", () => {
  test("each agent once, sorted, with the caller of a row that has a logo", () => {
    const plain = auditTimelineEntry("answer", answer("a1", 1));
    const branded = auditTimelineEntry("answer", answer("a2", 2, { externalAgent: { displayName: "Atlas", clientName: "claude" } }));
    const direct = auditTimelineEntry("direct", { id: "d1", principalName: "Beacon", createdAt: at(3) });
    const agents = auditTimelineAgents([plain, direct, branded]);
    expect(agents.map((agent: { name: string }) => agent.name)).toEqual(["Atlas", "Beacon"]);
    expect(agents[0].caller.externalAgent.clientName).toBe("claude");
    // An agent with no logo on any row keeps its row's caller; the filter draws the generic glyph.
    expect(agents[1].caller).toEqual({ id: "d1", principalName: "Beacon", createdAt: at(3) });
  });
});
