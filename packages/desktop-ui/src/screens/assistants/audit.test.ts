// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryApi, type LibraryEvent } from "../../library/api.js";
import { StubApprovals } from "../../testing/approvals-stub.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import { auditWindow } from "./audit-feed.js";
import { activityText } from "./audit-watch-activity.js";
import { decisionText, passesOutcome, storyOf } from "./audit-wording.js";
import { auditScreen } from "./index.js";
import type { App } from "../../app/app.js";
import type { AuditEvent, Exchange, WatchActivity } from "./audit.js";

const NOON = new Date("2026-03-14T12:00:00Z").getTime();
const agent = {
  displayName: "Desk helper (desk-helper)",
  narrativeName: "Desk helper",
  clientName: "claude-code",
};
const citations = [
  {
    documentId: "d1",
    sourceType: "notes",
    title: "Trip plan",
    sourceUrl: "https://n.example.com/1",
  },
  { documentId: "d2", sourceType: "notes", title: "Packing list" },
];
const exchange = {
  taskId: "t1",
  conversationId: "c1",
  externalAgent: agent,
  workflow: { name: "Trip", purpose: "Plan the trip" },
  question: "When does the ferry leave?",
  status: "released_with_reductions",
  outcome: "shared_with_reductions",
  createdAt: NOON,
  sharedAt: NOON + 9_000,
  draftAnswer: "At noon, from pier 4.",
  draftCitations: citations,
  sharedAnswer: "At noon.",
  sharedCitations: [{ ...citations[0], sourceUrl: null }],
  reductions: ["The pier"],
  review: {
    rationale: "The pier is not needed.",
    findings: [{ category: "location", detailLevel: "exact" }],
    policyFamilyId: "p1",
    policyFamilyName: "Balanced",
  },
  agentTraces: [
    {
      attempt: 1,
      provider: "example",
      model: "model-one",
      messages: [
        { role: "user", parts: [{ kind: "text", text: "When does the ferry leave?" }] },
        {
          role: "assistant",
          parts: [
            { kind: "tool_use", toolCallId: "u1", tool: "search_many", args: { q: "ferry" } },
            { kind: "tool_use", toolCallId: "u2", tool: "annotate", args: {} },
          ],
        },
        { role: "user", parts: [{ kind: "tool_result", toolCallId: "u1", result: "timetable" }] },
      ],
    },
  ],
};
const event = (kind: string, seconds: number, display: object = {}, more: object = {}) => ({
  id: `e-${kind}`,
  taskId: "t1",
  kind,
  createdAt: NOON + seconds * 1000,
  display: { title: kind, ...display },
  ...more,
});
const events = [
  event("external_request", 0),
  event("candidate_generated", 2, { provider: "example", model: "model-one" }),
  event("privacy_review", 4, { provider: "example", model: "checker" }),
  event(
    "released",
    6,
    {},
    {
      answerComparison: {
        kind: "diff",
        lines: [
          { op: "removed", text: "At noon, from pier 4." },
          {
            op: "added",
            text: "At noon.",
            spans: [
              { op: "equal", text: "At noon" },
              { op: "added", text: "." },
            ],
          },
        ],
      },
    },
  ),
  event("egress", 9),
];
const session = {
  id: "s1",
  principalName: "Shell helper",
  clientName: "codex",
  explicitKey: null,
  createdAt: NOON - 60_000,
  lastEventAt: NOON - 30_000,
  eventCount: 2,
};
const review = {
  id: "w1",
  integration: { displayName: "Desk helper", clientName: "claude-code" },
  interpretedCondition: { summary: "A ferry is cancelled" },
  revisionId: "r1",
  revision: 1,
  status: "denied",
  resolvedBy: "policy",
  createdAt: NOON - 90_000,
  expiresAt: NOON,
};
const activity = {
  id: "9",
  at: NOON - 120_000,
  kind: "call",
  connection: { externalAgent: agent },
  method: "delete_watch",
  outcome: "ok",
};

let library: StubApprovals;
let app: App;
let ui: TestApplication;

const exchanges = (...list: object[]): void =>
  void library.on("GET", "/admin/privacy/exchanges", { exchanges: list, nextCursor: null });
const record = (value: object, list: object[] = events): void => {
  library.on("GET", "/admin/privacy/conversations/c1/exchanges", { exchanges: [value] });
  library.on("GET", "/admin/privacy/conversations/c1/events", { events: list });
};

beforeEach(() => {
  library = new StubApprovals();
  exchanges(exchange);
  record(exchange);
  library.on("GET", "/admin/privacy/direct/sessions", { sessions: [session] });
  library.on("GET", "/admin/privacy/reviewer-health", { status: "ok" });
  library.on("GET", "/status", { lab: { watches: true } });
  library.on("GET", "/admin/privacy/subscription-approvals", (request) => ({
    approvals: request.query.get("status") === "pending" ? [] : [review],
    nextCursor: null,
  }));
  library.on("GET", "/admin/watch/agents/activity", { items: [activity], pageInfo: {} });
});
afterEach(async () => {
  await app.close();
  library.restore();
});

async function open(): Promise<void> {
  ({ app, ui } = await openTestApp(readyState));
  app.nav.push(auditScreen(app));
  await ui.settle();
  await ui.settle();
}
const rows = (): string[] =>
  ui.all().flatMap(({ name }) => (name?.startsWith("audit-") ? name : []));
const activityRows = (): string[] =>
  rows().filter((name) => /^audit-(exchange|direct|review|activity)-/.test(name));

describe("the list", () => {
  it("says that there is no activity, or none of one kind", async () => {
    exchanges();
    library.on("GET", "/admin/privacy/direct/sessions", { sessions: [] });
    library.on("GET", "/admin/privacy/subscription-approvals", { approvals: [] });
    library.on("GET", "/admin/watch/agents/activity", { items: [], pageInfo: {} });
    await open();
    expect(ui.get("audit-none").props).toMatchObject({
      title: "No activity recorded",
      message: "Questions, direct reads and watch activity appear here as assistants use Omnesis.",
    });
    await ui.act("audit-kind", "select", "answer");
    expect(ui.get("audit-none").props.title).toBe("Nothing has left your library");
    await ui.act("audit-kind", "select", "direct");
    expect(ui.get("audit-none").props.title).toBe("No direct reads recorded");
  });

  it("shows answers, direct reads and watches together, the newest first", async () => {
    await open();
    expect(activityRows()).toEqual([
      "audit-exchange-t1",
      "audit-direct-s1",
      "audit-review-w1",
      "audit-activity-call:9",
    ]);
    expect(ui.get("audit-exchange-t1").props).toMatchObject({
      title: "When does the ferry leave?",
      subtitle: `Answer · Desk helper · ${app.formats.time(NOON)}`,
      status: { kind: "ready", label: "Shared, details removed" },
    });
    expect(ui.get("audit-direct-s1").props.subtitle).toBe(
      `Direct · Grouped by time · 2 calls · ${app.formats.time(NOON - 30_000)}`,
    );
    expect(ui.get("audit-review-w1").props.status).toMatchObject({
      label: "Refused by your privacy policy",
    });
    expect(ui.get("audit-activity-call:9").props.title).toBe("Desk helper deleted a watch");
  });

  it("tells two connections of one assistant apart", async () => {
    const through = (connectionName: string, more: object) => ({
      ...exchange,
      externalAgent: { ...agent, connectionName },
      ...more,
    });
    exchanges(
      through("Laptop", { taskId: "t1" }),
      through("Studio", { taskId: "t2", watchFiring: { watchId: "w" } }),
      through("Desk helper", { taskId: "t3" }),
    );
    await open();
    const subtitle = (id: string) => ui.get(`audit-exchange-${id}`).props.subtitle;
    const time = app.formats.time(NOON);
    expect(subtitle("t1")).toBe(`Answer · Desk helper · Laptop · ${time}`);
    expect(subtitle("t2")).toBe(
      `Answer · Desk helper · Studio · About a watch that fired · ${time}`,
    );
    expect(subtitle("t3")).toBe(`Answer · Desk helper · ${time}`);
  });

  it("narrows by kind, outcome and assistant at once, without asking the library", async () => {
    exchanges(exchange, { ...exchange, taskId: "t2", outcome: "failed", createdAt: NOON - 1 });
    await open();
    const asked = library.requests.length;
    await ui.act("audit-kind", "select", "answer");
    expect(activityRows()).toEqual(["audit-exchange-t1", "audit-exchange-t2"]);
    expect(ui.get("audit-exchange-t1").props.subtitle).toMatch(/^Desk helper · /);
    await ui.act("audit-outcome", "select", "failed");
    expect(activityRows()).toEqual(["audit-exchange-t2"]);
    await ui.act("audit-outcome", "select", "waiting");
    expect(ui.get("audit-none").props.title).toBe("No matching activity loaded");
    await ui.act("audit-kind", "select", "all");
    expect(ui.get("audit-agent").props.title).toBe("All assistants");
    await ui.act("audit-agent", "choose", "Shell helper");
    expect(ui.get("audit-agent").props.title).toBe("Shell helper");
    expect(activityRows()).toEqual(["audit-direct-s1"]);
    await ui.act("audit-agent", "choose", "");
    expect(activityRows()).toHaveLength(5);
    expect(library.requests).toHaveLength(asked);
  });

  it("leaves watches out while the library keeps none", async () => {
    library.on("GET", "/status", { lab: { watches: false } });
    await open();
    expect(activityRows()).toEqual(["audit-exchange-t1", "audit-direct-s1"]);
    expect(library.to("GET", "/admin/watch/agents/activity")).toHaveLength(0);
  });

  it("lists an answer that waits at the top only, and in the list once it is decided", async () => {
    const waiting = {
      id: "a1",
      externalAgent: agent,
      createdAt: NOON,
      expiresAt: Date.now() + 600_000,
    };
    library.on("GET", "/admin/privacy/approvals", { approvals: [waiting] });
    exchanges({ ...exchange, outcome: "needs_review", approval: { id: "a1", status: "pending" } });
    await open();
    expect(ui.find("approval-answer-a1")).toBeDefined();
    expect(ui.find("audit-exchange-t1")).toBeUndefined();
    library.on("GET", "/admin/privacy/approvals", { approvals: [] });
    exchanges({ ...exchange, outcome: "not_shared", userDecision: "denied" });
    library.signal("answers");
    await ui.settle();
    await ui.settle();
    expect(ui.find("approval-answer-a1")).toBeUndefined();
    expect(ui.get("audit-exchange-t1").props.status).toMatchObject({ label: "Not shared" });
  });

  it("adds older pages, keeps them still, and returns to the newest", async () => {
    library.on("GET", "/admin/privacy/exchanges", (request) =>
      request.query.get("cursor") === "older"
        ? { exchanges: [{ ...exchange, taskId: "old", createdAt: NOON - 900_000 }] }
        : {
            exchanges: [exchange, { ...exchange, taskId: "t2", createdAt: NOON - 10_000 }],
            nextCursor: "older",
          },
    );
    await open();
    // What is older than the last answer known waits for the answers around it.
    expect(activityRows()).toEqual(["audit-exchange-t1"]);
    await ui.act("audit-older");
    expect(activityRows()).toHaveLength(6);
    expect(ui.find("audit-older")).toBeUndefined();
    await ui.act("audit-show-newest");
    expect(activityRows()).toEqual(["audit-exchange-t1"]);
  });

  it("says at once that older activity could not be loaded, and tries that again", async () => {
    const older = { ...exchange, taskId: "t0", createdAt: exchange.createdAt - 1000 };
    let failing = true;
    library.on("GET", "/admin/privacy/exchanges", ({ query }) => {
      if (!query.get("cursor")) return { exchanges: [exchange], nextCursor: "next" };
      if (failing) throw refusal(500);
      return { exchanges: [older], nextCursor: null };
    });
    await open();
    await ui.act("audit-older");
    expect(ui.get("audit-failure").props.title).toBe("Some activity could not be loaded.");
    failing = false;
    await ui.act("try-again");
    expect(ui.find("audit-failure")).toBeUndefined();
    expect(activityRows()).toContain("audit-exchange-t0");
  });

  it("keeps what it could read and says that the rest is missing", async () => {
    library.on("GET", "/admin/privacy/exchanges", () => {
      throw refusal(500);
    });
    await open();
    expect(activityRows()).toContain("audit-direct-s1");
    expect(ui.get("audit-failure").props.title).toBe("Some activity could not be loaded.");
    exchanges(exchange);
    await ui.act("try-again");
    expect(ui.find("audit-failure")).toBeUndefined();
    expect(activityRows()).toContain("audit-exchange-t1");
  });

  it("says that recent privacy checks could not finish", async () => {
    library.on("GET", "/admin/privacy/reviewer-health", { status: "attention" });
    await open();
    expect(ui.find("audit-reviewer-trouble")).toBeDefined();
  });

  it("shows nothing older than what every list is known to reach", () => {
    const entry = (id: string, at: number) => ({ source: "answer", id, at }) as never;
    interface Stream {
      entries: never[];
      next: string | undefined;
    }
    const streams = (answer: Stream, direct: Stream) =>
      new Map<"answer" | "direct", Stream>([
        ["answer", answer],
        ["direct", direct],
      ]);
    const answers = { entries: [entry("a", 9), entry("b", 5)], next: "more" };
    const direct = { entries: [entry("c", 7), entry("d", 2)], next: undefined };
    const window = auditWindow(streams(answers, direct));
    expect(window.entries.map(({ id }) => id)).toEqual(["a", "c"]);
    expect(window.next).toEqual(["answer"]);
    const empty = auditWindow(streams({ entries: [], next: "more" }, direct));
    expect(empty).toEqual({ entries: [], next: ["answer"] });
  });
});

describe("one question", () => {
  it("shows the picture of what was shared, and none for what was withheld", async () => {
    library.imageUnderstanding = true;
    library.pictures({ d1: {}, d2: {} });
    await open();
    await ui.act("audit-exchange-t1");
    const icon = (name: string): unknown => ui.get(name).props.icon;
    expect(icon("audit-citation-shared-0")).toMatchObject({
      asset: expect.stringContaining("/documents/d1/preview"),
    });
    expect(icon("audit-citation-shared-1")).not.toHaveProperty(
      "asset",
      expect.stringContaining("preview"),
    );

    record({ ...exchange, sharedCitations: [{ ...citations[0], title: null }] });
    app.nav.back();
    await ui.settle();
    await ui.act("audit-exchange-t1");
    expect(ui.get("audit-citation-shared-0").props.title).toContain("(withheld)");
    expect(icon("audit-citation-shared-0")).not.toHaveProperty(
      "asset",
      expect.stringContaining("preview"),
    );
  });

  it.each([false, undefined])(
    "looks no picture up without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      library.pictures({ d1: {} });
      await open();
      await ui.act("audit-exchange-t1");
      expect(ui.get("audit-citation-shared-0").props.icon).toMatchObject({ symbol: "source" });
      expect(library.to("POST", "/documents/bulk")).toEqual([]);
    },
  );

  const steps = () =>
    ui
      .all()
      .filter(({ kind }) => kind === "timelineItem")
      .map(({ props }) => props);

  it("shows an answer that the owner kept, with nothing beyond their own machine", async () => {
    const kept = {
      ...exchange,
      outcome: "not_shared",
      userDecision: "denied",
      sharedAt: null,
      sharedAnswer: null,
      sharedCitations: [],
      reductions: [],
    };
    exchanges(kept);
    record(kept, events.slice(0, 3));
    await open();
    await ui.act("audit-exchange-t1");
    expect(ui.page.props.title).toBe("Not shared");
    expect(ui.get("audit-decision").props.text).toBe("You chose not to share. Nothing was shared.");
    expect(steps().map(({ group }) => group)).toEqual([undefined, "Your machine", "Your machine"]);
    expect(steps()[2]!.status).toEqual({ kind: "off", label: "Not shared" });
    expect(ui.text()).toContain("This draft has not left your library.");
    expect(ui.find("audit-shared-answer")).toBeUndefined();
  });

  it("does not call an answer received while it waits to be collected", async () => {
    const ready = { ...exchange, outcome: "ready", sharedAt: null, reductions: [] };
    exchanges(ready);
    record(ready, events.slice(0, 4));
    await open();
    await ui.act("audit-exchange-t1");
    expect(steps().at(-1)).toMatchObject({
      title: "The answer was released",
      group: "Released, waiting to be collected",
    });
  });

  it("gives the privacy check no outcome when there was no answer to check", async () => {
    const failed = {
      ...exchange,
      outcome: "failed",
      failure: { stage: "answer_generation", message: "The model stopped." },
      draftAnswer: null,
      sharedAnswer: null,
      sharedAt: null,
      review: null,
      reductions: [],
    };
    exchanges(failed);
    record(failed, events.slice(0, 2));
    await open();
    await ui.act("audit-exchange-t1");
    expect(steps()[1]).toMatchObject({ status: { kind: "failed" } });
    expect(steps()[2]!.status).toBeUndefined();
  });

  it("tells what stayed, what the check removed and what left", async () => {
    await open();
    await ui.act("audit-exchange-t1");
    const { page } = ui;
    expect(page.props.title).toBe("Shared with Desk helper, details removed");
    expect(ui.get("audit-question").props.text).toBe("When does the ferry leave?");
    const items = steps();
    expect(items.map(({ group, inside }) => [group, inside])).toEqual([
      [undefined, undefined],
      ["Your machine", true],
      ["Your machine", true],
      ["Left your machine", undefined],
      ["Left your machine", undefined],
    ]);
    expect(items[2]).toMatchObject({
      title: "Privacy check",
      status: { kind: "ready", label: "Shared, details removed" },
    });
    expect(ui.get("audit-comparison").props.lines).toMatchObject([
      { kind: "removed" },
      { kind: "added", spans: [{ text: "At noon" }, { text: ".", highlight: true }] },
    ]);
    expect(ui.get("audit-citation-shared-0").props).toMatchObject({
      subtitle: expect.stringContaining("https://n.example.com/1 (withheld)"),
      status: { label: "Partly withheld" },
    });
    expect(ui.get("audit-citation-shared-1").props.status).toMatchObject({ label: "Withheld" });
    expect(ui.get("reviewed-under").props.value).toBe("Balanced");
    expect(ui.text()).toContain("Exact location");
  });

  it("shows the transcript, and a tool's record once it is opened", async () => {
    await open();
    await ui.act("audit-exchange-t1");
    expect(ui.get("audit-attempt-1").props.expanded).toBe(true);
    expect(ui.find("audit-attempt-1-call-u2")).toBeUndefined();
    expect(ui.text()).not.toContain("timetable");
    await ui.act("audit-attempt-1-call-u1", "toggle", true);
    expect(ui.text()).toContain("timetable");
  });

  it("finds a question further back in its conversation, and the events of that one only", async () => {
    library.on("GET", "/admin/privacy/conversations/c1/exchanges", (request) =>
      request.query.get("cursor") === "back"
        ? { exchanges: [exchange] }
        : { exchanges: [{ ...exchange, taskId: "later" }], previousCursor: "back" },
    );
    library.on("GET", "/admin/privacy/conversations/c1/events", {
      events: [...events, { ...event("denied", 20), taskId: "later" }],
    });
    await open();
    await ui.act("audit-exchange-t1");
    await ui.settle();
    expect(ui.find("audit-attempt-1")).toBeDefined();
    expect(ui.text()).not.toContain('"denied"');
  });

  it("says so when the question is no longer recorded", async () => {
    library.on("GET", "/admin/privacy/conversations/c1/exchanges", { exchanges: [] });
    await open();
    await ui.act("audit-exchange-t1");
    expect(ui.get("audit-record-failure").props.title).toBe(
      "This question is no longer in the record.",
    );
    // A step that was never read is not said to be missing.
    expect(ui.find("audit-decision")).toBeUndefined();
  });

  it("deletes the conversation only once the owner agreed", async () => {
    library.on("DELETE", "/admin/privacy/conversations/c1", {});
    await open();
    await ui.act("audit-exchange-t1");
    await ui.act("audit-actions", "choose", "delete");
    await ui.act("audit-delete-confirm", "choose", "cancel");
    expect(library.to("DELETE", "/admin/privacy/conversations/c1")).toHaveLength(0);
    await ui.act("audit-actions", "choose", "delete");
    await ui.act("audit-delete-confirm", "choose", "confirm");
    expect(library.to("DELETE", "/admin/privacy/conversations/c1")).toHaveLength(1);
    expect(ui.page.name).toBe("audit");
  });

  it("follows an answer while it is written, and reads the record once it is done", async () => {
    const running = {
      ...exchange,
      status: "running",
      outcome: "checking",
      draftAnswer: null,
      sharedAnswer: null,
      sharedAt: null,
      agentTraces: [],
      review: null,
      reductions: [],
      draftCitations: [],
      sharedCitations: [],
    };
    exchanges(running);
    record(running, [events[0]!]);
    library.on("GET", "/admin/privacy/answers/t1/live", { state: "running", messages: [] });
    const { events: signals } = LibraryApi.prototype;
    let push: (value: LibraryEvent) => void = () => undefined;
    LibraryApi.prototype.events = function (method, path, options) {
      if (!path.endsWith("/live/events")) return signals.call(this, method, path, options);
      return (async function* () {
        const queue: LibraryEvent[] = [];
        let wake = (): void => {};
        push = (value) => {
          queue.push(value);
          wake();
        };
        for (;;) {
          const next = queue.shift();
          if (next) yield next;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      })();
    };
    await open();
    await ui.act("audit-exchange-t1");
    expect(ui.text()).toContain("There is no draft yet.");
    expect(ui.text()).toContain("Waiting for the first step.");
    push({ event: "begin", data: JSON.stringify({ provider: "example", model: "model-one" }) });
    push({
      event: "messages",
      data: JSON.stringify({
        from: 0,
        messages: exchange.agentTraces[0]!.messages.slice(0, 2),
        omittedParts: 0,
      }),
    });
    await ui.settle();
    expect(ui.get("audit-attempt-1").props.subtitle).toBe("example · model-one");
    expect(ui.get("audit-attempt-1-call-u1").props.state).toBe("running");
    record(exchange);
    push({ event: "done", data: "{}" });
    await ui.settle();
    expect(ui.page.props.title).toBe("Shared with Desk helper, details removed");
  });
});

describe("a direct session", () => {
  const call = (id: string, sequence: number, outcome: string) => ({
    id,
    sequence,
    tool: "search_documents",
    outcome,
    display: { title: "Search", text: "ferry" },
    createdAt: NOON + sequence,
  });

  beforeEach(async () => {
    library.on("GET", "/admin/privacy/direct/sessions/s1/events", {
      events: [call("k2", 2, "refused"), call("k1", 1, "ok")],
    });
    await open();
    await ui.act("audit-direct-s1");
  });

  it("lists its calls in order and shows a record when it is opened", async () => {
    const calls = ui.all().flatMap(({ name }) => (name?.startsWith("direct-call-") ? name : []));
    expect(calls).toEqual(["direct-call-k1", "direct-call-k2"]);
    expect(ui.get("direct-call-k2").props).toMatchObject({
      title: "Search",
      status: { label: "Refused" },
    });
    library.on("GET", "/admin/privacy/direct/events/k1", {
      event: { payload: { args: { q: "ferry" }, result: "timetable" } },
    });
    expect(ui.text()).not.toContain("timetable");
    await ui.act("direct-raw-k1");
    expect(ui.text()).toContain("timetable");
    const asked = library.to("GET", "/admin/privacy/direct/events/k1").length;
    await ui.act("direct-raw-k1");
    await ui.act("direct-raw-k1");
    expect(library.to("GET", "/admin/privacy/direct/events/k1")).toHaveLength(asked);
  });

  it("reads the records of the first calls only, until another is opened", async () => {
    app.nav.back();
    const read = () =>
      library.requests.filter(({ path }) => path.startsWith("/admin/privacy/direct/events/long"));
    const calls = Array.from({ length: 30 }, (_, at) => call(`long${at}`, at, "ok"));
    library.on("GET", "/admin/privacy/direct/sessions/s1/events", { events: calls });
    for (const { id } of calls) {
      library.on("GET", `/admin/privacy/direct/events/${id}`, {
        event: { payload: { args: { query: "ferry" } } },
      });
    }
    await ui.settle();
    await ui.act("audit-direct-s1");
    await vi.waitFor(() => expect(read()).toHaveLength(20));
    await ui.act("direct-raw-long25");
    await vi.waitFor(() => expect(read()).toHaveLength(21));
  });

  it("says what each call looked for and found, and claims nothing for a refused one", async () => {
    app.nav.back();
    const found = [{ documentId: "d1", title: "Budget notes" }, { documentId: "d2" }];
    library.on("GET", "/admin/privacy/direct/events/k1", {
      event: {
        payload: { args: { query: "ferry" }, result: { kind: "search.results", results: found } },
      },
    });
    library.on("GET", "/admin/privacy/direct/events/k2", {
      event: { payload: { args: { query: "tides" }, outcome: "refused" } },
    });
    await ui.settle();
    await ui.act("audit-direct-s1");
    expect(ui.get("direct-call-k1").props).toMatchObject({
      title: "Searched for “ferry”",
      subtitle: "2 results",
    });
    expect(ui.get("direct-call-k2").props).toMatchObject({
      title: "Search",
      subtitle: "tides",
      status: { kind: "off", label: "Refused" },
    });
    expect(ui.get("direct-delete").props.style).toBe("removal");
  });

  it("says when a record was too large to keep", async () => {
    library.on("GET", "/admin/privacy/direct/events/k1", {
      event: { payload: { truncated: true, originalBytes: 2_000_000 } },
    });
    await ui.act("direct-raw-k1");
    expect(ui.text()).toContain("too large to keep (2 MB)");
  });

  it("keeps the page and says why when the transcript could not be deleted", async () => {
    library.on("DELETE", "/admin/privacy/direct/sessions/s1", () => {
      throw refusal(500);
    });
    await ui.act("direct-delete");
    await ui.act("direct-delete-confirm", "choose", "confirm");
    expect(ui.page.name).toBe("audit-direct-session");
    expect(ui.find("direct-delete-failure")).toBeDefined();
  });
});

describe("wording", () => {
  const ended = (value: object): string =>
    decisionText({ ...exchange, review: null, ...value } as unknown as Exchange);

  it("never says something was shared when it was blocked, denied or unknown", () => {
    const kept = [
      { userDecision: "approved_but_blocked" },
      { outcome: "not_shared", review: { fallbackCause: "hard_stop" } },
      { userDecision: "denied", outcome: "not_shared" },
      { outcome: "failed", review: { fallbackCause: "request_failed" } },
      { outcome: "canceled" },
      { outcome: "not_shared", denialReason: "approval_not_available" },
    ];
    for (const value of kept) expect(ended(value)).toContain("Nothing was shared.");
    const unwritten = { draftAnswer: null, pendingCandidate: null, sharedAnswer: null };
    expect(ended({ ...unwritten, outcome: "checking" })).toBe(
      "The privacy check starts once the answer is written. Nothing has been shared.",
    );
    expect(ended({ outcome: "checking", draftAnswer: "An invented draft." })).toBe(
      "Omnesis is still checking this answer. Nothing has been shared.",
    );
    expect(ended({ outcome: "sent_by_pigeon" })).toContain("can’t say whether");
    expect(passesOutcome("shared", "sent_by_pigeon")).toBe(true);
  });

  it("puts a step that left without a release outside, and holds a place for missing steps", () => {
    const list = [events[0], events[4]] as unknown as AuditEvent[];
    const story = storyOf(exchange as unknown as Exchange, list);
    expect(story.inside.map(({ kind }) => kind)).toEqual(["draft", "check"]);
    expect(story.released).toBeUndefined();
    expect(story.afterRelease).toHaveLength(1);
  });

  it("says what an assistant tried when a watch call failed, and that its watch is gone", () => {
    const text = (value: object) =>
      activityText({ ...activity, ...value } as unknown as WatchActivity);
    expect(text({ outcome: "refused" })).toMatchObject({
      title: "Desk helper tried to delete a watch",
      status: { label: "Refused" },
    });
    expect(text({ method: "get_watch", subject: { watchId: "gone" } }).detail).toBe(
      "That watch no longer exists.",
    );
    expect(
      text({ kind: "delivery", status: "abandoned", webhookHost: "h.example.com" }),
    ).toMatchObject({ detail: "To h.example.com", status: { label: "Not delivered" } });
    expect(text({ kind: "something_new" }).title).toBe("Desk helper did something with a watch");
  });
});
