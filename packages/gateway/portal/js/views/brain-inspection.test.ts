// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getChatContext: vi.fn(),
  getDocumentSummariesBulk: vi.fn(),
  inspectNextChat: vi.fn(),
  inspectQuestionIndex: vi.fn(),
  getAnswerChecks: vi.fn(),
  inspectBrainRecord: vi.fn(),
  getReviewPreview: vi.fn(),
}));
vi.mock("../api.js", async (original) => ({ ...(await original<object>()), ...api }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("../lib/router.js", async (original) => ({ ...(await original<object>()), navigate }));
// @ts-expect-error — portal modules are plain JavaScript.
import { ChatContext, ContextSnapshot } from "./cognition-context.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { InspectTurn, CapturedTurn } from "./cognition-turn.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { QuestionIndex } from "./cognition-questions.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { RecordSnapshot, originalId } from "./cognition-record.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { AnswerChecks, CheckResults, ReviewTiming } from "./knowledge-answer-checks.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { ReviewSnapshot } from "./cognition-review.js";

const asOf = Date.parse("2027-03-15T12:30:00Z");
const context = {
  status: "ready",
  asOf,
  timeZone: "UTC",
  today: [
    {
      when: "12:30",
      status: "due",
      text: "Collect sheets",
      refs: ["loop:paper", "source:receipt"],
    },
  ],
  week: [
    { when: "Saturday", status: "scheduled", text: "Pull the first print", refs: ["wiki:edition"] },
  ],
  timing: ["One event time is approximate."],
  overview: {
    ref: "wiki:home",
    text: "<button>Untrusted</button> [Open studio](wiki:studio) [Outside](https://example.org) [Invalid](wiki:../private)",
    relatedPages: [{ ref: "wiki:studio", title: "Studio" }],
    unchecked: true,
    partial: true,
  },
  directory: [{ ref: "wiki:edition", title: "Limited edition" }],
};
const raw =
  '\n\n## Example\n{"text":"<img src=x> [Click](https://example.org)","refs":["wiki:edition#claim:quota","source:letter","wiki:../escape"]}';
const turn = {
  asOf,
  timeZone: "UTC",
  status: "ready",
  omitted: false,
  sections: [{ kind: "overview", text: raw }],
  originals: {
    mode: "replaced",
    reason: "prior_citations",
    refs: ["source:note"],
    characters: 407,
  },
};
let host: HTMLElement;
let dom: ReturnType<typeof parseHTML>;
beforeEach(() => {
  vi.resetAllMocks();
  api.getDocumentSummariesBulk.mockResolvedValue({ docs: {} });
  dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = document.querySelector("main")!;
});
afterEach(async () => {
  await act(async () => render(null, host));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const byText = (text: string) => {
  const element = [...host.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === text,
  );
  if (!element)
    throw new Error("Missing button " + text + " in " + host.textContent?.slice(0, 280));
  return element;
};
// Preact flushes effects at the end of act. Settle reads started by those effects.
async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}
async function click(text: string) {
  await act(async () => byText(text).click());
  await settle();
}
function links() {
  return [...host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
}
async function visible(hidden: boolean) {
  Object.defineProperty(dom.document, "hidden", { value: hidden, configurable: true });
  await act(async () => {
    dom.document.dispatchEvent(new dom.window.Event("visibilitychange"));
  });
}

it("separates horizons and the overview and links only typed, internal destinations", () => {
  render(h(ContextSnapshot, { data: context }), host);
  expect([...host.querySelectorAll(".bi-highlights h2")].map((el) => el.textContent)).toEqual([
    "Today",
    "This week",
  ]);
  expect(host.querySelector(".bi-highlights")?.textContent).toContain("Collect sheets");
  expect(host.querySelector(".bi-highlights + .bi-highlights")?.textContent).toContain(
    "Limited edition",
  );
  expect(host.querySelector(".bi-overview")?.textContent).toContain("<button>Untrusted</button>");
  expect(links()).toEqual(
    expect.arrayContaining([
      "/portal/debug/brain/knowledge/home",
      "/portal/debug/brain/knowledge/studio",
      "/portal/debug/brain/knowledge/paper?kind=loop",
      "/portal/doc/receipt",
    ]),
  );
  expect(links().join(" ")).not.toMatch(/private|https:|\.\./);
  expect(host.querySelector(".bi-overview :is(button,iframe,img)")).toBeNull();
  render(h(ContextSnapshot, { data: { status: "disabled" } }), host);
  expect(host.textContent).toContain("Chat is not using Brain context");
  expect(links()).toEqual([]);
});

it("frames generated text as Markdown and keeps media, HTML and external links inert", () => {
  const text = [
    "## Proof sheets",
    "**Cobalt** and *umber* are ready. [Source](source:sample#evidence:proof)",
    "- Print \u0060three\u0060 copies",
    "- [Notes](wiki:studio)",
    "",
    "<img src=x onerror='run()'>",
    "",
    "![Swatch](https://example.org/image) [Outside](https://example.org)",
    "[Invalid](wiki:../../outside)",
  ].join("\n");
  render(
    h(ContextSnapshot, {
      data: {
        ...context,
        overview: {
          text,
          observations: [{ topic: "Print desk", text: "### Paper\n\nKeep it dry." }],
        },
      },
    }),
    host,
  );
  const cards = host.querySelectorAll(".bi-overview .bi-excerpt");
  expect(cards).toHaveLength(2);
  expect(cards[0]?.querySelector("h3")?.textContent).toBe("Proof sheets");
  expect(cards[0]?.querySelector("strong")?.textContent).toBe("Cobalt");
  expect(cards[0]?.querySelector("em")?.textContent).toBe("umber");
  expect(cards[0]?.querySelector("ul > li code")?.textContent).toBe("three");
  expect(cards[0]?.querySelector("img,iframe,button,script")).toBeNull();
  expect(cards[0]?.textContent).toContain("<img src=x");
  expect([...cards[0]!.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
    "/portal/doc/sample?evidence=proof",
    "/portal/debug/brain/knowledge/studio",
  ]);
  expect(cards[1]?.querySelector("h4")?.textContent).toBe("Paper");
  expect(cards[1]?.querySelector("p")?.textContent).toBe("Keep it dry.");
});

it("retries a busy new chat once and cancels the retry while the portal is hidden", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const unavailable = { status: "unavailable" };
  api.getChatContext
    .mockResolvedValueOnce(unavailable)
    .mockResolvedValueOnce(context)
    .mockResolvedValue(unavailable);
  await act(async () => render(h(ChatContext, {}), host));
  await settle();
  expect(api.getChatContext).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("Try refreshing");
  const advance = async () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  await advance();
  expect(api.getChatContext).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Collect sheets");
  await click("Refresh");
  await visible(true);
  await advance();
  expect(api.getChatContext).toHaveBeenCalledTimes(3);
  expect(host.textContent).not.toContain("Collect sheets");
  await visible(false);
  await settle();
  await advance();
  await advance();
  expect(api.getChatContext).toHaveBeenCalledTimes(5);
  expect(host.textContent).toContain("try again automatically");
});

it("clears a previous preview as soon as a poll reports an unavailable snapshot", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  api.getChatContext
    .mockResolvedValueOnce(context)
    .mockResolvedValueOnce({ status: "unavailable" })
    .mockResolvedValueOnce({ status: "disabled" });
  await act(async () => render(h(ChatContext, {}), host));
  await settle();
  expect(host.textContent).toContain("Collect sheets");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_005);
  });
  expect(api.getChatContext).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain("Collect sheets");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(host.textContent).toContain("Chat is not using Brain context");
  expect(api.getChatContext).toHaveBeenCalledTimes(3);
});

it("hides a preview, ignores an old response and stops polling while inspecting", async () => {
  const deferred = Promise.withResolvers<unknown>();
  api.getChatContext.mockReturnValueOnce(deferred.promise).mockResolvedValue(context);
  await act(async () => render(h(ChatContext, {}), host));
  await settle();
  const signal = api.getChatContext.mock.calls[0]![1] as AbortSignal;
  await visible(true);
  expect(signal.aborted).toBe(true);
  await visible(false);
  await act(async () => deferred.resolve({ status: "disabled" }));
  expect(host.textContent).toContain("Collect sheets");
  await visible(true);
  expect(host.textContent).not.toContain("Collect sheets");
  await visible(false);
  const latest = api.getChatContext.mock.calls.at(-1)![1] as AbortSignal;
  await click("Inspect a turn");
  expect(latest.aborted).toBe(true);
  expect(host.querySelector(".bi-arm")).not.toBeNull();
  expect(api.inspectNextChat).not.toHaveBeenCalled();
  await click("New chat");
  expect(host.textContent).toContain("Pull the first print");
});

it("distinguishes empty context and authorization failure and retries a timed out read", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  api.getChatContext
    .mockReturnValueOnce(new Promise(() => {}))
    .mockRejectedValueOnce(Object.assign(new Error("private"), { status: 403 }))
    .mockResolvedValueOnce({ status: "empty" });
  await act(async () => render(h(ChatContext, {}), host));
  await settle();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_001);
  });
  expect(api.getChatContext.mock.calls[0]![1].aborted).toBe(true);
  const retry = () =>
    act(async () => host.querySelector<HTMLButtonElement>(".bi-issue button")!.click());
  await retry();
  await settle();
  expect(host.textContent).toContain("owner portal session");
  expect(host.textContent).not.toContain("private");
  await retry();
  await settle();
  expect(host.textContent).toContain("no context to show");
});

it("preserves the exact captured block, makes references usable and explains original selection", () => {
  render(h(CapturedTurn, { result: turn }), host);
  expect(host.querySelector("pre")?.textContent).toBe(raw);
  expect(links()).toEqual([
    "/portal/debug/brain/knowledge/edition?claim=quota",
    "/portal/doc/letter",
    "/portal/doc/note",
  ]);
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toContain("A previous citation");
  render(
    h(CapturedTurn, {
      result: {
        ...turn,
        originals: { ...turn.originals, mode: "appended", reason: "current_highlights" },
      },
    }),
    host,
  );
  expect(host.textContent).toContain("a current highlight");
  expect(host.textContent).not.toContain("A previous citation");
});

it("keeps a capture armed across tabs, then clears it without a second read", async () => {
  const capture = Promise.withResolvers<unknown>();
  api.inspectNextChat.mockReturnValue(capture.promise);
  await act(async () => render(h(InspectTurn, {}), host));
  await settle();
  await click("Inspect next message");
  const open = host.querySelector(".bi-live a");
  expect(open?.getAttribute("rel")).toContain("noopener");
  expect(open?.getAttribute("href")).toBe("/portal/agent");
  await visible(true);
  await act(async () => capture.resolve(turn));
  await visible(false);
  expect(host.querySelector("pre")?.textContent).toBe(raw);
  await click("Clear result");
  expect(host.textContent).not.toContain(raw);
  expect(api.inspectNextChat).toHaveBeenCalledOnce();
});

it("discards cancelled replies and tears down a page leaving for browser history", async () => {
  const first = Promise.withResolvers<unknown>();
  const next = Promise.withResolvers<unknown>();
  api.inspectNextChat.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
  await act(async () => render(h(InspectTurn, {}), host));
  await settle();
  await click("Inspect next message");
  await click("Stop waiting");
  expect(api.inspectNextChat.mock.calls[0]![0].aborted).toBe(true);
  await click("Inspect next message");
  await act(async () => first.resolve(turn));
  expect(host.textContent).not.toContain(raw);
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.Event("pagehide"));
  });
  expect(api.inspectNextChat.mock.calls[1]![0].aborted).toBe(true);
  await act(async () => next.resolve(turn));
  expect(host.textContent).not.toContain(raw);
});

it("rejects late replies and clears a ready result if a suspended tab missed both timers", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(asOf);
  const delayed = Promise.withResolvers<unknown>();
  api.inspectNextChat.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(turn);
  await act(async () => render(h(InspectTurn, {}), host));
  await settle();
  await click("Inspect next message");
  now.mockReturnValue(asOf + 120_001);
  await act(async () => delayed.resolve(turn));
  expect(host.textContent).toContain("capture expired");
  expect(host.textContent).not.toContain(raw);
  await click("Inspect next message");
  expect(host.textContent).toContain(raw);
  await visible(true);
  expect(api.getDocumentSummariesBulk).toHaveBeenCalledOnce();
  now.mockReturnValue(asOf + 240_002);
  await visible(false);
  expect(host.textContent).not.toContain(raw);
  expect(api.getDocumentSummariesBulk).toHaveBeenCalledOnce();
});

const entry = {
  id: "edition",
  kind: "wiki",
  revision: 2,
  validity: "current",
  state: "indexed",
  title: "Print workshop",
  questions: [{ claimId: "count", text: "How many sheets?", cues: ["sheets"] }],
  assertions: [
    {
      claimId: "wheel",
      text: "Delivery pending",
      followUp: true,
      verification: "verified",
      wording: "pending",
      cues: ["delivery", "pending"],
    },
  ],
  cues: ["edition", "delivery", "pending", "sheets"],
  cueCount: 4,
  matched: [],
  leads: [
    {
      sourceId: "note",
      sourceTitle: "Dispatch note",
      claimId: "wheel",
      reason: "open_question",
      disposition: "revise",
      basis: "source_cited",
      routedAt: asOf - 60000,
      reviewedAt: asOf,
      nodeRevision: 1,
      resultRevision: 2,
    },
  ],
};
const listing = { items: [entry], nextCursor: null, terms: [], commonTerms: [], truncated: false };

it("browses filtered postings, searches a word, and clears it for pending entries", async () => {
  api.inspectQuestionIndex
    .mockResolvedValueOnce(listing)
    .mockResolvedValueOnce({
      ...listing,
      items: [{ ...entry, matched: ["delivery"] }],
      terms: ["delivery"],
      commonTerms: ["artist"],
    })
    .mockResolvedValue({ ...listing, items: [] });
  await act(async () => render(h(QuestionIndex, {}), host));
  await settle();
  expect(links()).toContain("/portal/debug/brain/questions/edition");
  await click("delivery");
  expect(api.inspectQuestionIndex.mock.calls.at(-1)![0]).toMatchObject({
    q: "delivery",
    view: "all",
  });
  expect(host.querySelector(".bi-found")?.textContent).toBe("delivery");
  expect(host.querySelector(".bi-result p")?.textContent).toContain("Delivery pending");
  expect(host.textContent).toContain("Too common");
  await click("Open points");
  expect(api.inspectQuestionIndex.mock.calls.at(-1)![0]).toMatchObject({
    q: "delivery",
    view: "questions",
  });
  await click("Awaiting indexing");
  expect(api.inspectQuestionIndex.mock.calls.at(-1)![0]).toMatchObject({ q: "", view: "pending" });
  expect(host.querySelector("input")).toBeNull();
});

it("clears an indexed word when the tab hides and the session loses access", async () => {
  api.inspectQuestionIndex
    .mockResolvedValueOnce(listing)
    .mockResolvedValueOnce({ ...listing, terms: ["delivery"] })
    .mockRejectedValue(Object.assign(new Error("denied"), { status: 403 }));
  await act(async () => render(h(QuestionIndex, {}), host));
  await settle();
  await click("delivery");
  expect(host.querySelector("input")?.value).toBe("delivery");
  await visible(true);
  expect(host.querySelector("input")?.value).toBe("");
  expect(host.textContent).not.toContain("delivery");
  await visible(false);
  await settle();
  expect(host.textContent).toContain("owner portal session");
  expect(host.querySelector("input")).toBeNull();
  expect(api.inspectQuestionIndex.mock.calls.at(-1)![0].q).toBe("");
});

it("separates questions, provisional statements, and the text of a revised claim", async () => {
  api.inspectQuestionIndex
    .mockResolvedValueOnce({
      ...listing,
      items: [{ ...entry, nextLeadCursor: "more", leadsTruncated: true }],
    })
    .mockResolvedValueOnce({
      ...listing,
      items: [
        {
          ...entry,
          leads: [
            { ...entry.leads[0], claimId: null, basis: "claim_removed", disposition: "retire" },
          ],
        },
      ],
    })
    .mockResolvedValue(listing);
  await act(async () => render(h(QuestionIndex, { selectedId: "edition" }), host));
  await settle();
  expect(host.textContent).toContain("May need follow-up");
  expect(host.textContent).toContain("At last save · Verified");
  expect(host.textContent).toContain("Wording · “pending”");
  expect(host.textContent).toContain("How many sheets?");
  expect(host.querySelector(".bi-lead")?.textContent).toContain("Current wording");
  expect(host.textContent).toContain("The claim cites this record");
  expect(links()).toEqual(
    expect.arrayContaining([
      "/portal/debug/brain/knowledge/edition?tab=checks",
      "/portal/debug/brain/knowledge/edition?claim=wheel",
      "/portal/debug/brain/knowledge/edition?tab=history&revision=1",
      "/portal/debug/brain/knowledge/edition?tab=history&revision=2",
      "/portal/doc/note",
      "/portal/debug/brain/questions/source%3Anote",
    ]),
  );
  await click("Next");
  expect(api.inspectQuestionIndex.mock.calls.at(-1)![0]).toEqual({ id: "edition", cursor: "more" });
  expect(host.querySelector(".bi-lead")?.textContent).toContain("earlier statement");
  expect(host.querySelector('.bi-lead a[href*="claim"]')).toBeNull();
  await click("Previous");
  await click("sheets");
  expect(navigate).toHaveBeenCalledWith("/portal/debug/brain/questions");
});

it("keeps navigation through filtered empty windows and restarts a stale index cursor", async () => {
  api.inspectQuestionIndex
    .mockResolvedValueOnce({ ...listing, items: [], nextCursor: "more", truncated: true })
    .mockRejectedValueOnce(Object.assign(new Error("private"), { code: "STALE_PAGE_CURSOR" }))
    .mockResolvedValue(listing);
  await act(async () => render(h(QuestionIndex, {}), host));
  await settle();
  expect(host.textContent).toContain("Continue to the next group");
  await click("Next");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("index changed");
  await click("Start over");
  expect(host.textContent).toContain("Print workshop");
  expect(api.inspectQuestionIndex.mock.calls.at(-1)![0].cursor).toBeUndefined();
});

it("never displays old or stale content under a different selection", async () => {
  const old = Promise.withResolvers<unknown>();
  api.inspectQuestionIndex
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ ...listing, items: [{ ...entry, id: "other", validity: "stale" }] });
  await act(async () => render(h(QuestionIndex, { selectedId: "edition" }), host));
  await settle();
  await act(async () => render(h(QuestionIndex, { selectedId: "other" }), host));
  await settle();
  await act(async () => old.resolve(listing));
  expect(host.textContent).toContain("Entry awaiting review");
  expect(host.textContent).not.toMatch(/Print workshop|sheets|Dispatch note/);
  expect(links()).not.toContain("/portal/doc/note");
});

it("opens a receipt from the deep link and avoids guessing when a record is unavailable", async () => {
  api.inspectBrainRecord.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404 }));
  await act(async () => render(h(QuestionIndex, { selectedId: "source:letter" }), host));
  await settle();
  expect(api.inspectQuestionIndex).not.toHaveBeenCalled();
  expect(api.inspectBrainRecord).toHaveBeenCalledWith("letter", expect.any(AbortSignal));
  expect(host.textContent).toContain("No current document");
  expect(host.textContent).not.toContain("gone");
  await act(async () => render(h(QuestionIndex, { selectedId: "source:" }), host));
  await settle();
  expect(host.querySelector("input")?.getAttribute("autocomplete")).toBe("off");
  expect(api.inspectBrainRecord).toHaveBeenCalledTimes(1);
});

it("uses only the document identity from typed references and same-origin links", () => {
  const origin = "https://portal.example.org";
  for (const input of [
    "receipt",
    "source:receipt",
    "source:receipt#evidence:id",
    "/portal/doc/receipt",
    origin + "/portal/doc/receipt?x=discard",
  ]) {
    expect(originalId(input, origin)).toBe("receipt");
  }
  for (const input of [
    "",
    "wiki:receipt",
    "https://example.org/portal/doc/receipt",
    "source:../escape",
    "/portal/agent/receipt",
    "javascript:bad",
  ]) {
    expect(originalId(input, origin)).toBeNull();
  }
});

it("links the original, affected knowledge and batch without treating an absent receipt as a rejection", () => {
  const data = {
    id: "letter",
    title: "Confirmation",
    asOf,
    coverage: [
      { phase: "interpretation", status: "considered", reviewedAt: asOf, reconsiderAt: 0 },
    ],
    targets: [
      {
        id: "edition",
        kind: "wiki",
        title: "Print workshop",
        createdAt: asOf,
        routes: [
          { claimId: "count", reason: "open_question", disposition: "defer", resultRevision: 2 },
        ],
      },
    ],
    work: [{ status: "batched", updatedAt: asOf, batchId: "group-67", reason: "discovery" }],
    truncated: true,
  };
  render(h(RecordSnapshot, { data }), host);
  expect(host.textContent).toContain("No visible decision for this version");
  expect(host.textContent).toContain("Eligible for review now");
  expect(host.textContent).toContain("Deferred");
  expect(host.textContent).toContain("sample");
  expect(links()).toEqual(
    expect.arrayContaining([
      "/portal/doc/letter",
      "/portal/debug/brain/questions/edition",
      "/portal/debug/brain/maintenance/group-67",
      "/portal/debug/brain/knowledge/edition?claim=count",
      "/portal/debug/brain/knowledge/edition?tab=history&revision=2",
    ]),
  );
});

const node = {
  id: "edition",
  revision: 2,
  claims: [
    { id: "count", text: "How many sheets?" },
    { id: "stock", text: "One ream is reserved.", validUntil: asOf },
  ],
};
const checks = {
  revision: 2,
  asOf,
  checks: [
    { claimId: "stock", result: "check_updates", reason: "linked_evidence", sourceId: "order" },
  ],
  index: { state: "indexed", cues: 4 },
  hasOpenQuestions: true,
  mode: "check_stale_claims",
};

it("separates saved text from current support, jumps to the right claim, and refuses a revision mismatch", async () => {
  const onClaim = vi.fn(),
    reload = vi.fn();
  render(h(CheckResults, { node, data: checks, onClaim, reload }), host);
  expect(host.textContent).toContain("Check for updates");
  expect(host.textContent).toContain("Until");
  expect(links()).toEqual(
    expect.arrayContaining([
      "/portal/debug/brain/questions/edition",
      "/portal/doc/order",
      "/portal/debug/brain/questions/source%3Aorder",
    ]),
  );
  await click("View evidence");
  expect(onClaim).toHaveBeenCalledWith("stock");
  render(h(CheckResults, { node, data: { ...checks, revision: 3 }, onClaim, reload }), host);
  expect(host.textContent).not.toContain("ream");
  expect(links()).toHaveLength(0);
  await click("Reload page");
  expect(reload).toHaveBeenCalledOnce();
});

it("shows independent checks in cards without leads, evidence links or index details", async () => {
  const standalone = {
    ...node,
    claims: [
      {
        id: "stock",
        attribution: "Print desk",
        text: "## Materials\n\n[Stock](source:sample) verified.",
      },
      { id: "count", text: "Undisclosed context" },
    ],
  };
  await act(async () =>
    render(
      h(CheckResults, {
        node: standalone,
        data: { ...checks, standaloneOnly: true, incomplete: true },
      }),
      host,
    ),
  );
  expect(host.textContent).toContain("checked directly against their originals");
  expect(host.querySelector(".bi-claims .bi-excerpt h3")?.textContent).toBe("Materials");
  expect(host.textContent).toContain("Stock verified.");
  expect(host.textContent).toContain("Print desk");
  expect(host.textContent).not.toMatch(/Undisclosed context|View evidence/);
  expect(host.querySelector(".bi-index-note")).toBeNull();
  expect(links()).toEqual([]);
  expect(api.getDocumentSummariesBulk).not.toHaveBeenCalled();
});

it("points to saved results for unavailable checks and offers retry for a transient read failure", async () => {
  const onOverview = vi.fn();
  api.getAnswerChecks
    .mockRejectedValueOnce({ status: 404 })
    .mockRejectedValueOnce({ status: 503 })
    .mockResolvedValueOnce(checks);
  await act(async () => render(h(AnswerChecks, { node, onOverview }), host));
  await settle();
  expect(host.textContent).toContain("last saved results");
  expect(host.textContent).not.toMatch(/Retry|Try refreshing/);
  await click("Overview");
  expect(onOverview).toHaveBeenCalledOnce();
  await visible(true);
  await visible(false);
  await settle();
  await click("Retry");
  expect(host.textContent).toContain("One ream is reserved.");
});

it("pages through answer checks and prompts for a reload when a new revision invalidates the cursor", async () => {
  const reload = vi.fn();
  api.getAnswerChecks
    .mockResolvedValueOnce({ ...checks, nextCursor: "more", truncated: true })
    .mockResolvedValueOnce({ ...checks, checks: [{ claimId: "count", result: "open_question" }] })
    .mockResolvedValueOnce({ ...checks, nextCursor: "more", truncated: true })
    .mockRejectedValueOnce(Object.assign(new Error("stale"), { code: "STALE_PAGE_CURSOR" }));
  await act(async () => render(h(AnswerChecks, { node, reload }), host));
  await settle();
  expect(host.textContent).not.toContain("Some claims or sources");
  await click("Next");
  expect(api.getAnswerChecks).toHaveBeenLastCalledWith("edition", "more", expect.any(AbortSignal));
  expect(host.querySelector(".bi-claims")?.textContent).toContain("Open question");
  expect(host.textContent).not.toContain("One ream");
  await click("Previous");
  await click("Next");
  expect(host.textContent).not.toContain("One ream");
  await click("Reload page");
  expect(reload).toHaveBeenCalledOnce();
});

it("shows the quiet-review streak only on its own revision", () => {
  const metadata = {
    lastReviewedAt: asOf,
    checkpointAt: asOf,
    reviewDecision: "defer",
    quietReviews: { revision: 2, count: 3 },
  };
  render(h(ReviewTiming, { node: { revision: 2, metadata } }), host);
  expect(host.textContent).toContain("Unchanged reviews");
  expect(host.textContent).toContain("Review later");
  render(h(ReviewTiming, { node: { revision: 4, metadata } }), host);
  expect(host.textContent).toContain("Checkpoint");
  expect(host.textContent).not.toContain("Unchanged reviews");
});

it("keeps the next comparison distinct from real runs, deliveries and retrieval outcomes", async () => {
  const data = {
    asOf,
    root: { limit: 2, candidates: [{ ...entry, meaningRevision: 1, recentChange: true }] },
    noticing: {
      mode: "compact",
      lookbackMs: 86400000,
      cadenceHours: 24,
      maxPerDay: 1,
      groups: [{ mode: "compare", ids: ["letter", "invite"] }],
      candidates: { compare: 1, change: 0, revisit: 0 },
      missedOutcomes: 2,
      proofGapOutcomes: 1,
      emptyOutcomes: 1,
      retrievalOutcomes: 3,
      todayRun: { id: "today", enqueuedAt: asOf, status: "pending" },
      budget: { day: "2027-03-15", usedTokens: 20, usedRuns: 3, low: true },
    },
    routing: { reviewPending: true, replyProfilePending: true, candidateReplies: 2 },
    deliveryIntents: [{ runId: "morning", day: "2027-03-15", preparedAt: asOf }],
  };
  await act(async () => render(h(ReviewSnapshot, { data }), host));
  expect(api.getDocumentSummariesBulk).not.toHaveBeenCalled();
  const details = host.querySelector<HTMLDetailsElement>(".bi-sources")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new dom.window.Event("toggle"));
  });
  await settle();
  expect(api.getDocumentSummariesBulk).toHaveBeenCalledExactlyOnceWith(
    ["letter", "invite"],
    expect.any(AbortSignal),
  );
  expect(host.textContent).toContain("Insufficient proof");
  expect(host.textContent).toContain("2 of 3 sampled chat turns");
  expect(host.textContent).toContain("Not finished");
  expect(host.textContent).toContain("No search results");
  expect(host.textContent).toContain("48 hours");
  expect(host.textContent).toContain("awaiting confirmation");
  expect(links()).toEqual(
    expect.arrayContaining([
      "/portal/debug/brain/runs/morning",
      "/portal/debug/brain/runs/today",
      "/portal/doc/letter",
      "/portal/doc/invite",
      "/portal/debug/brain/knowledge/edition",
    ]),
  );
  render(
    h(ReviewSnapshot, {
      data: {
        ...data,
        noticing: { ...data.noticing, retrievalOutcomes: 0, missedOutcomes: 0, todayRun: null },
      },
    }),
    host,
  );
  expect(host.textContent).toContain("No sampled chat turns");
  expect(host.textContent).not.toContain("0 of 0");
});
