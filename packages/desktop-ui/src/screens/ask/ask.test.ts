// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentLibrary, testModel } from "../../testing/agent-library.js";
import { openTestApp, type ShownNode, type TestApplication } from "../../testing/harness.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import { askQuestion, showConversation } from "../links.js";
import type { App } from "../../app/app.js";

let library: AgentLibrary;
let app: App;
let ui: TestApplication;

const open = async (): Promise<void> => {
  ({ app, ui } = await openTestApp(readyState));
};
const kinds = (kind: string): ShownNode[] => ui.all().filter((node) => node.kind === kind);
const questions = (): unknown[] => kinds("userMessage").map((node) => node.props.text);
const answers = (): ShownNode[] => kinds("answer");
const dots = (): boolean => answers().some((node) => node.props.thinking === true);
const eventually = (check: () => void, timeout = 4_000): Promise<void> =>
  vi.waitFor(
    async () => {
      await ui.settle();
      check();
    },
    { timeout, interval: 20 },
  );
const until = eventually;

const ask = async (text: string): Promise<void> => {
  await ui.act("chat-input", "change", text);
  await ui.act("chat-input", "submit", text);
};
const begin = async (text = "When is the spring concert?"): Promise<void> => {
  await open();
  await ask(text);
  library.emit("agent.user.message", { userMessageId: "u1", text });
  library.emit("agent.message.start", { messageId: "m1" });
  await ui.settle();
};
const say = async (delta: string): Promise<void> => {
  library.emit("agent.text.delta", { messageId: "m1", delta });
  await ui.settle();
};
const finish = async (payload: Record<string, unknown> = { stopReason: "end_turn" }) => {
  library.emit("agent.message.end", { messageId: "m1", ...payload });
  await ui.settle();
};

const document = (id: string, extra: object = {}) => ({
  documentId: id,
  sourceId: "maildir:one",
  title: `Letter ${id}`,
  ts: Date.UTC(2025, 8, 1, 9, 30),
  ...extra,
});
const stored = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    parts: [{ kind: "text", text: `Message ${index}` }],
  }));

beforeEach(() => {
  library = new AgentLibrary();
  library.on("GET", "/admin/sources", {
    items: [{ id: "s", type: "maildir", accountId: "one", enabled: true, deviceId: "d" }],
  });
});
afterEach(async () => {
  await app.close();
  library.restore();
});

describe("a new conversation", () => {
  it("starts on the landing page with the model that answers", async () => {
    await open();
    const landing = ui.get("chat-empty-title");
    expect(landing.kind).toBe("landing");
    expect(ui.all().filter(({ props }) => props.glow === true)).toHaveLength(1);
    expect(landing.props.message).toBeUndefined();
    expect(ui.get("chat-input").props.focus).toBe(1);
    await eventually(() => expect(ui.text()).toContain("Example · example-1"));
  });

  it("marks a model that reads questions only inside verified hardware", async () => {
    library.on("GET", "/agent/model", { ...testModel, confidential: true });
    await open();
    await eventually(() =>
      expect(ui.all().some(({ props }) => String(props.description).includes("encrypted"))).toBe(
        true,
      ),
    );
  });

  it("offers a first source when there is none", async () => {
    library.on("GET", "/admin/sources", { items: [] });
    await open();
    expect(ui.get("chat-empty-title").props.message).toContain("Add your first source");
    await ui.act("library-source-setup");
    expect(app.nav.place).toBe("sources");
  });

  it("offers to collect on a computer that only uses the library", async () => {
    library.on("GET", "/admin/sources", { items: [] });
    ({ app, ui } = await openTestApp({ ...readyState, mode: "joined", collecting: false }));
    await ui.act("library-source-setup");
    expect(ui.get("collecting-off")).toBeDefined();
  });

  it("shows the question before the library has answered anything", async () => {
    let created = (_: unknown): void => undefined;
    library.on("POST", "/agent/sessions", () => new Promise((resolve) => (created = resolve)));
    await open();
    await ask("When is the spring concert?");
    expect(questions()).toEqual(["When is the spring concert?"]);
    expect(dots()).toBe(true);
    expect(ui.get("chat-input").props).toMatchObject({ value: "", sending: true });
    const shown = kinds("userMessage")[0]!.id;
    const waiting = answers()[0]!.id;

    created(library.answerSession("c1"));
    await ui.settle();
    library.emit("agent.user.message", {
      userMessageId: "u1",
      text: "When is the spring concert?",
    });
    library.emit("agent.message.start", { messageId: "m1" });
    await say("In May.");
    expect(questions()).toHaveLength(1);
    // Neither is drawn again, so nothing on the page moves.
    expect(kinds("userMessage")[0]!.id).toBe(shown);
    expect(answers().map((node) => node.id)).toEqual([waiting]);
    expect(library.to("POST", "/agent/sessions/c1/messages")[0]!.body).toEqual({
      text: "When is the spring concert?",
    });
  });

  it("puts a question back when the library refuses it", async () => {
    library.on("POST", "/agent/sessions/c1/messages", () => {
      throw refusal(500);
    });
    await open();
    await ask("When is the spring concert?");
    expect(questions()).toEqual([]);
    expect(ui.get("chat-input").props.value).toBe("When is the spring concert?");
    expect(ui.get("chat-notice").props.title).toContain("couldn’t send your message");
    await ui.act("chat-notice", "close");
    expect(ui.find("chat-notice")).toBeUndefined();
  });

  it("takes the question along when the library no longer has the conversation", async () => {
    await begin("When is the spring concert?");
    await say("In May.");
    await finish();
    const gone = (): never => {
      throw refusal(404);
    };
    library.on("POST", "/agent/sessions/c1/messages", gone);
    library.on("POST", "/agent/sessions", gone);
    await ask("And who plays?");
    expect(ui.text()).toContain("no longer in your library");
    expect(ui.get("chat-input").props).toMatchObject({ value: "And who plays?", disabled: true });
    library.on("POST", "/agent/sessions", library.answerSession("c2"));
    library.on("POST", "/agent/sessions/c2/messages", () => ({ userMessageId: "u2" }));
    await ui.act("chat-start-new");
    expect(ui.get("chat-input").props.value).toBe("And who plays?");
    await ui.act("chat-input", "submit", "And who plays?");
    expect(library.to("POST", "/agent/sessions/c2/messages")).toHaveLength(1);
  });

  it("keeps the question and what was typed after it when the conversation cannot start", async () => {
    let refuse = (_: Error): void => {};
    library.on("POST", "/agent/sessions", () => new Promise((_, reject) => (refuse = reject)));
    await open();
    await ask("When is the spring concert?");
    expect(questions()).toHaveLength(1);
    await ui.act("chat-input", "change", "And who plays?");
    refuse(refusal(500));
    await ui.settle();
    expect(questions()).toEqual([]);
    expect(ui.get("chat-input").props.value).toBe("When is the spring concert?\nAnd who plays?");
    expect(ui.get("chat-notice").props.title).toContain("couldn’t start the conversation");
    library.on("POST", "/agent/sessions", library.answerSession("c1"));
    await ui.act("chat-input", "submit", "When is the spring concert?\nAnd who plays?");
    expect(library.to("POST", "/agent/sessions/c1/messages")).toHaveLength(1);
  });

  it("says that the library is out of reach when that keeps a conversation from starting", async () => {
    library.on("POST", "/agent/sessions", () => Promise.reject(new TypeError("fetch failed")));
    await open();
    await ask("When is the spring concert?");
    expect(ui.get("chat-input").props.value).toBe("When is the spring concert?");
    expect(ui.get("chat-notice").props.title).toContain("can’t reach your library");
  });

  it("starts again from the toolbar and keeps what was typed", async () => {
    await begin();
    await ui.act("chat-input", "change", "And the");
    await ui.act("chat-new");
    expect(ui.get("chat-empty-title").kind).toBe("landing");
    expect(ui.get("chat-input").props.value).toBe("");
    library.session = { messages: stored(2) };
    showConversation(app, "c1");
    await ui.settle();
    expect(ui.get("chat-input").props.value).toBe("And the");
  });
});

describe("a question from outside the page", () => {
  it("is sent at once, exactly once", async () => {
    await open();
    askQuestion(app, "Where is the tent?");
    await ui.settle();
    expect(questions()).toEqual(["Where is the tent?"]);
    await ui.settle();
    expect(library.to("POST", "/agent/sessions/c1/messages")).toHaveLength(1);
    await ui.act("chat-new");
    await ui.settle();
    expect(library.to("POST", "/agent/sessions/c1/messages")).toHaveLength(1);
    expect(ui.get("chat-input").props.value).toBe("");
  });

  it("names the chosen model when it does not respond", async () => {
    library.on("GET", "/agent/model", { ...testModel, available: false });
    await open();
    const { title, message } = ui.get("chat-empty-title").props;
    expect(title).toBe("Omnesis can’t answer right now");
    expect(message).toContain("isn’t responding");
    expect(ui.all().some(({ props }) => props.glow === true)).toBe(false);
  });

  it("waits for a model, wherever the owner goes to choose one", async () => {
    library.on("GET", "/agent/model", { ...testModel, configured: false });
    await open();
    askQuestion(app, "Where is the tent?");
    await ui.settle();
    expect(ui.find("chat-held-question")).toBeDefined();
    expect(ui.get("chat-input").props.value).toBe("Where is the tent?");
    expect(questions()).toEqual([]);
    expect(ui.get("chat-empty-title").props.title).toContain("Choose an AI model");
    await ui.act("chat-setup-model");
    expect(app.nav.place).toBe("settings");
    expect(library.to("POST", "/agent/sessions/c1/messages")).toHaveLength(0);

    library.on("GET", "/agent/model", testModel);
    app.show("ask");
    await eventually(() =>
      expect(library.to("POST", "/agent/sessions/c1/messages")).toHaveLength(1),
    );
    app.show("ask");
    await ui.settle();
    expect(library.to("POST", "/agent/sessions/c1/messages")).toHaveLength(1);
  });

  it("does not ask for the agent’s events while no model can answer", async () => {
    library.on("GET", "/agent/model", { ...testModel, configured: false });
    await open();
    const before = library.to("GET", "/agent/events").length;
    app.show("ask");
    await ui.settle();
    expect(library.to("GET", "/agent/events")).toHaveLength(before);
  });

  it("can be taken back while it waits", async () => {
    library.on("GET", "/agent/model", { ...testModel, available: false });
    await open();
    await ask("Where is the tent?");
    expect(ui.get("chat-input").props.value).toBe("Where is the tent?");
    expect(ui.find("chat-held-question")).toBeDefined();
    await ui.act("chat-input", "change", "Where is the tent, and");
    expect(ui.find("chat-held-question")).toBeUndefined();

    library.on("GET", "/agent/model", testModel);
    app.show("ask");
    await eventually(() => expect(ui.get("chat-empty-title").kind).toBe("landing"));
    expect(library.to("POST", "/agent/sessions/c1/messages")).toHaveLength(0);
    expect(ui.get("chat-input").props.value).toBe("Where is the tent, and");
  });

  it("does not send what was already being written along with it", async () => {
    library.on("GET", "/agent/model", { ...testModel, configured: false });
    await open();
    await ui.act("chat-input", "change", "And who plays?");
    askQuestion(app, "Where is the tent?");
    await ui.settle();
    expect(ui.get("chat-input").props.value).toBe("Where is the tent?\nAnd who plays?");
    expect(ui.find("chat-held-question")).toBeUndefined();
  });
});

describe("an answer being written", () => {
  it("changes only the paragraph that grows", async () => {
    await begin();
    await say(`${"A long first paragraph. ".repeat(40)}\n\n${"A second one. ".repeat(40)}\n\nAnd`);
    ui.operations.length = 0;
    await say(" then");
    const sent = JSON.stringify(ui.operations);
    expect(ui.operations).toHaveLength(1);
    expect(sent).toContain("And then");
    expect(sent).not.toContain("second one");
    expect(sent.length).toBeLessThan(200);
  });

  it("shows dots only while neither text nor a tool shows", async () => {
    await begin();
    expect(dots()).toBe(true);
    library.emit("agent.tool.start", {
      toolCallId: "t1",
      tool: "search_documents",
      args: { query: "concert" },
    });
    await ui.settle();
    expect(dots()).toBe(false);
    const card = ui.get("ask-tool-activity-t1-0");
    expect(card.props).toMatchObject({ title: "Search", detail: "concert", state: "running" });

    library.emit("agent.tool.result", {
      toolCallId: "t1",
      tool: "search_documents",
      result: { kind: "search.results", results: [document("a"), document("b")] },
    });
    await ui.settle();
    expect(ui.get("ask-tool-activity-t1-0").props).toMatchObject({
      current: "Letter a",
      state: "done",
    });
    // The text waits until the card was seen, and then it leaves.
    await say("In May.");
    expect(ui.text()).not.toContain("In May.");
    expect(dots()).toBe(false);
    await until(() => expect(ui.text()).toContain("In May."));
    expect(ui.find("ask-tool-activity-t1-0")).toBeUndefined();
    expect(dots()).toBe(false);
    await until(() => expect(dots()).toBe(true));
    await finish();
    expect(dots()).toBe(false);
  });

  it("rolls original passages through one recall card before the answer takes its place", async () => {
    await begin();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const name = "ask-tool-activity-r-0";
      const call = { toolCallId: "r", tool: "knowledge_recall" };
      library.emit("agent.tool.start", { ...call, args: { question: "Concert schedule" } });
      await ui.settle();
      const card = ui.get(name);
      expect(card.props).toMatchObject({
        kind: "look",
        title: "Recall context",
        detail: "Concert schedule",
        state: "running",
      });
      const { asset, darkAsset } = card.props.icon as { asset: string; darkAsset: string };
      const svg = (id: string) => Buffer.from(ui.assets.get(id)!.data, "base64").toString();
      expect(svg(asset)).toContain('fill="none" stroke="#000000"');
      expect(svg(darkAsset)).toBe(svg(asset).replace("#000000", "#ffffff"));
      library.emit("agent.tool.result", {
        ...call,
        result: {
          kind: "document.batch",
          items: [
            { kind: "document", ref: document("a"), document: { content: "Doors at six.\nNotes" } },
            { kind: "document", ref: document("b"), document: { content: "Music at seven." } },
          ],
        },
      });
      await ui.settle();
      expect(kinds("toolActivity")).toHaveLength(1);
      expect(ui.get(name).props).toMatchObject({ state: "done", current: "Doors at six." });
      await vi.advanceTimersByTimeAsync(350);
      await ui.settle();
      expect(ui.get(name).id).toBe(card.id);
      expect(ui.get(name).props.current).toBe("Music at seven.");
      await say("The concert starts at seven.");
      await vi.advanceTimersByTimeAsync(500);
      await ui.settle();
      expect(ui.find(name)).toBeUndefined();
      expect(ui.text()).toContain("The concert starts at seven.");
      await finish();
      expect(ui.text()).not.toMatch(/Recall context|Doors at six/);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      result: { kind: "search.results", results: [document("c")] },
      current: "Letter c",
      state: "done",
    },
    { result: { kind: "document.batch", items: [] }, current: "No results", state: "done" },
    {
      result: { kind: "error", message: "Internal detail" },
      current: "Unavailable",
      state: "failed",
    },
  ])("shows a passing recall for $result.kind", async ({ result, current, state }) => {
    await begin();
    const call = { toolCallId: "r", tool: "knowledge_recall" };
    library.emit("agent.tool.start", {
      ...call,
      args: { question: "Concert schedule", survey: result.kind === "search.results" },
    });
    library.emit("agent.tool.result", { ...call, result });
    await ui.settle();
    expect(ui.get("ask-tool-activity-r-0").props).toMatchObject({ current, state });
    expect(ui.text()).not.toContain("Internal detail");
    await finish();
    expect(ui.find("ask-tool-activity-r-0")).toBeUndefined();
  });

  it("puts the picture of a found document in the place of its icon", async () => {
    library.imageUnderstanding = true;
    library.pictures({ a: {} });
    await begin();
    library.emit("agent.tool.start", { toolCallId: "t1", tool: "search_documents", args: {} });
    library.emit("agent.tool.result", {
      toolCallId: "t1",
      tool: "search_documents",
      result: { kind: "search.results", results: [document("a"), document("b")] },
    });
    await ui.settle();
    expect(ui.get("ask-tool-activity-t1-0").props).toMatchObject({
      current: "Letter a",
      currentIcon: { asset: expect.stringContaining("/documents/a/preview") },
    });
  });

  it("shows what the model thinks until it says something", async () => {
    await begin();
    library.emit("agent.thinking.delta", { messageId: "m1", delta: "**Looking** at the calendar" });
    await ui.settle();
    const [thought] = kinds("toolActivity");
    expect(thought!.props).toMatchObject({ title: "Thinking", detail: "Looking at the calendar" });
    expect(dots()).toBe(false);
    await say("In May.");
    expect(kinds("toolActivity")).toEqual([]);
  });

  it("draws tables, and opens only safe links", async () => {
    await begin();
    await say(
      "| Week | Distance |\n|---|---|\n| 1 | 12 km |\n\nSee [the page](https://example.com/run).",
    );
    await finish();
    const blocks = kinds("richText").flatMap((node) => node.props.blocks as { kind: string }[]);
    expect(blocks.map(({ kind }) => kind)).toEqual(["table", "paragraph"]);
    expect(JSON.stringify(blocks)).toContain("https://example.com/run");
  });

  it("shows the plan and the researchers of an in-depth question", async () => {
    library.imageUnderstanding = true;
    await open();
    await ui.act("chat-input", "change", "/deep");
    await ui.act("chat-command-deep-research");
    expect(ui.get("chat-deep-research").kind).toBe("chips");
    await ask("Compare the venues");
    expect(library.to("POST", "/agent/sessions/c1/messages")[0]!.body).toEqual({
      text: "Compare the venues",
      deepResearch: true,
    });
    library.emit("agent.message.start", { messageId: "m1" });
    library.emit("agent.tool.result", {
      toolCallId: "p",
      tool: "plan",
      result: {
        kind: "plan.updated",
        items: [
          { id: "1", label: "List the venues", status: "done" },
          { id: "2", label: "Compare prices", status: "in_progress" },
        ],
      },
    });
    library.pictures({ a: {} });
    library.emit("agent.subagent.spawned", { subagentId: "r1", title: "Prices" });
    library.emit("agent.subagent.event", {
      subagentId: "r1",
      event: {
        type: "agent.tool.result",
        payload: { result: { kind: "search.results", results: [document("a")] } },
      },
    });
    await ui.settle();
    expect(ui.get("chat-plan").props.title).toBe("Plan · 1 of 2 done");
    expect(ui.find("chat-research")).toBeDefined();
    expect(ui.text()).toContain("Researching");
    expect(ui.text()).toContain("Reading 1 document");
    expect(kinds("icon").map(({ props }) => props.icon)).toContainEqual(
      expect.objectContaining({ asset: expect.stringContaining("/documents/a/preview") }),
    );
    library.emit("agent.subagent.result", { subagentId: "r1", status: "complete" });
    await say(
      "## Compare the venues\n\nThe barn is the cheaper of the two, and it holds more people.\n\n" +
        "| Venue | Price | Guests |\n| --- | --- | --- |\n" +
        "| The barn | €1,200 | 90 |\n| The orangery | €1,650 | 60 |\n\n" +
        "- **The barn** includes the tables.\n- **The orangery** has its own kitchen.",
    );
    await finish();
    expect(ui.find("chat-research")).toBeUndefined();
    expect(ui.find("chat-plan")).toBeUndefined();
    expect(kinds("toolActivity")).toEqual([]);
    expect(JSON.stringify(kinds("richText").map(({ props }) => props.blocks))).toContain(
      "The orangery",
    );
  });

  it("keeps the card of a watch it made", async () => {
    await begin();
    library.emit("agent.tool.start", { toolCallId: "w", tool: "watch_create", args: {} });
    await ui.settle();
    expect(ui.text()).toContain("Setting up a watch…");
    library.emit("agent.tool.result", {
      toolCallId: "w",
      tool: "watch_create",
      result: {
        kind: "watch.upserted",
        action: "created",
        name: "Concert tickets",
        summary: "When tickets go on sale",
      },
    });
    await finish();
    expect(ui.text()).toContain("Created watch");
    expect(ui.text()).toContain("Concert tickets");
  });
});

describe("stopping and following up", () => {
  it("stops an answer and says it is incomplete", async () => {
    await begin();
    await say("In M");
    await ui.act("chat-input", "stop");
    expect(ui.get("chat-input").props.sending).toBe(false);
    expect(library.to("POST", "/agent/sessions/c1/cancel")).toHaveLength(1);
    await finish({ stopReason: "canceled" });
    expect(ui.text()).toContain("Response stopped. This answer is incomplete.");
    expect(ui.calls.filter(({ method }) => method === "announce")).toHaveLength(1);
  });

  it("stops a question that is still on its way", async () => {
    let created = (_: unknown): void => undefined;
    library.on("POST", "/agent/sessions", () => new Promise((resolve) => (created = resolve)));
    await open();
    await ask("Hello");
    await ui.act("chat-input", "stop");
    expect(library.to("POST", "/agent/sessions/c1/cancel")).toHaveLength(0);
    created(library.answerSession("c1"));
    await eventually(() => expect(library.to("POST", "/agent/sessions/c1/cancel")).toHaveLength(1));
  });

  it("says so when an answer cannot be stopped", async () => {
    library.on("POST", "/agent/sessions/c1/cancel", () => {
      throw refusal(500);
    });
    await begin();
    await ui.act("chat-input", "stop");
    expect(ui.get("chat-notice").props.title).toContain("couldn’t be stopped");
    expect(ui.get("chat-input").props.sending).toBe(true);
  });

  it("lets a question wait behind the answer, or sends it now", async () => {
    await begin();
    library.controls = {
      ...library.controls,
      queuedMessages: [{ id: "q1", text: "And where?", status: "queued" }],
    };
    expect(ui.get("chat-input").props).toMatchObject({ sending: true, followUps: true });
    await ask("And where?");
    expect(library.to("POST", "/agent/sessions/c1/submissions")[0]!.body).toMatchObject({
      text: "And where?",
      mode: "queue",
    });
    expect(questions()).toEqual(["When is the spring concert?", "And where?"]);
    expect(ui.text()).toContain("Sends when this answer finishes");
    await ui.act("chat-send-now");
    expect(library.to("POST", "/agent/sessions/c1/queue/send-now")[0]!.body).toEqual({
      submissionIds: ["q1"],
    });
  });

  it("gives back a waiting question that could not be sent, before what was typed since", async () => {
    await begin();
    let refuse = (_: unknown): void => undefined;
    library.on(
      "POST",
      "/agent/sessions/c1/submissions",
      () => new Promise((_, reject) => (refuse = reject)),
    );
    await ask("And where?");
    await ui.act("chat-input", "change", "Who plays?");
    refuse(refusal(500));
    await eventually(() => expect(ui.get("chat-input").props.value).toBe("And where?\nWho plays?"));
  });

  it("can end the answer to ask something else", async () => {
    await begin();
    await ui.act("chat-input", "change", "Never mind");
    const typing = ui.get("chat-input").props.focus as number;
    await ui.act("chat-interrupt");
    // The button went with the message, so the keyboard is given back to the composer.
    expect(ui.get("chat-input").props.focus).toBeGreaterThan(typing);
    expect(library.to("POST", "/agent/sessions/c1/submissions")[0]!.body).toMatchObject({
      text: "Never mind",
      mode: "interrupt",
    });
  });

  it("answers what the assistant asks with one press", async () => {
    await begin();
    library.controls = {
      ...library.controls,
      pendingClarification: {
        id: "k1",
        question: "Which concert?",
        choices: [{ label: "The school one" }, { label: "The city one" }],
      },
    };
    await finish();
    await eventually(() => expect(ui.text()).toContain("Which concert?"));
    await ui.act("chat-clarification-choice-1");
    expect(library.to("POST", "/agent/sessions/c1/submissions")[0]!.body).toMatchObject({
      text: "The city one",
      clarificationId: "k1",
    });
  });
});

describe("a failed answer", () => {
  it("keeps the technical reason out of sight and asks again", async () => {
    await begin();
    await finish({
      stopReason: "error",
      failure: { code: "http_api_error", message: "upstream overloaded" },
    });
    const card = kinds("statusCard").find((node) => node.props.kind === "failed")!;
    expect(card.props).toMatchObject({ detailsTitle: "Details", expanded: false });
    expect(card.props.title).not.toContain("upstream");
    await ui.act("chat-ask-again");
    expect(questions()).toEqual(["When is the spring concert?", "When is the spring concert?"]);
  });

  it("offers another model when that is what helps", async () => {
    await begin();
    await finish({ stopReason: "error", failure: { code: "model_unavailable" } });
    expect(ui.text()).toContain("Choose a Model");
    expect(ui.find("chat-ask-again")).toBeUndefined();
  });

  it.each([
    [401, "didn’t accept its key"],
    [403, "didn’t accept its key"],
    [402, "out of credit"],
  ])("sends the owner to the service's settings after HTTP %i", async (status, words) => {
    await begin();
    await finish({
      stopReason: "error",
      failure: { code: "http_api_error", message: "refused", provider: { status } },
    });
    expect(kinds("statusCard").find((node) => node.props.kind === "failed")!.props.title).toContain(
      words,
    );
    expect(ui.get("chat-failure-remedy").props.title).toBe("Open AI Settings");
    expect(ui.find("chat-ask-again")).toBeDefined();
  });

  it.each([
    [{ code: "http_api_error", provider: { status: 429 } }, "too many requests"],
    [{ code: "http_request_error" }, "Check your internet connection"],
    [{ code: "http_request_timeout" }, "took too long"],
    [{ code: "http_stream_error" }, "was cut off"],
    [{ code: "codex_usage_limited" }, "usage limit"],
    [{ code: "claude_code_usage_limited" }, "usage limit"],
    [{ code: "anthropic_usage_limited", provider: { status: 429 } }, "usage limit"],
    [
      { code: "http_api_error", provider: { status: 429, type: "insufficient_quota" } },
      "out of credit",
    ],
    [{ code: "codex_not_authenticated" }, "didn’t accept its key or sign-in"],
  ])("says what stopped the answer: %o", async (failure, words) => {
    await begin();
    await finish({ stopReason: "error", failure });
    expect(ui.text()).toContain(words);
    expect(ui.find("chat-ask-again")).toBeDefined();
  });

  it("says that an answer was stopped before its first word", async () => {
    await begin();
    await finish({ stopReason: "canceled" });
    expect(ui.text()).toContain("Response stopped.");
    expect(ui.text()).not.toContain("incomplete");
  });

  it("ends a conversation that became too long", async () => {
    await begin();
    await finish({ stopReason: "error", failure: { code: "context_window_exceeded" } });
    expect(ui.get("chat-input").props.disabled).toBe(true);
    // The failed answer says why; nothing repeats it above the composer.
    expect(ui.text().match(/too long|no longer fits/g)).toHaveLength(1);
    await ui.act("chat-start-new");
    expect(ui.get("chat-empty-title").kind).toBe("landing");
  });
});

describe("the sources of an answer", () => {
  const cite = (id: string, extra: object, annotation: object = {}): void => {
    const args = { documentId: id };
    library.emit("agent.tool.start", { toolCallId: `cite-${id}`, tool: "annotate", args });
    library.emit("agent.tool.result", {
      toolCallId: `cite-${id}`,
      tool: "annotate",
      result: {
        kind: "annotate.recorded",
        documentId: id,
        ref: document(id, extra),
        ...annotation,
      },
    });
  };

  it("are a timeline with quotations, opened from the answer", async () => {
    await begin();
    await say("In May.");
    const written = ui.get("chat-transcript").id;
    cite("late", { ts: Date.UTC(2025, 9, 2, 8) }, { note: "The final date" });
    cite(
      "early",
      { documentType: "conversation", url: "https://example.com/early" },
      { quote: "It is in May", quoteAuthor: "Maya" },
    );
    await finish();
    // The answer stays where it is when the sources appear beside it.
    expect(ui.get("chat-transcript").id).toBe(written);
    const items = kinds("trailItem");
    expect(items.map((node) => node.name)).toEqual(["chat-document-early", "chat-document-late"]);
    expect(items[0]!.props).toMatchObject({ group: "Mon · 1 Sept 2025", subtitle: "10:30" });
    expect(kinds("quotation")[0]!.props).toMatchObject({
      text: "It is in May",
      author: "Maya",
      spoken: true,
    });
    expect(ui.find("chat-document-source-late")).toBeUndefined();
    expect(ui.get("chat-document-source-early").props.iconOnly).toBe(true);
    await ui.act("chat-document-source-early");
    expect(ui.calls.at(-1)).toMatchObject({
      method: "openUrl",
      params: { url: "https://example.com/early" },
    });

    const pill = ui.all().find((node) => node.name?.startsWith("chat-citations-"))!;
    expect(pill.props.title).toBe("2 citations");
    await ui.act(pill.name!);
    expect(kinds("split")[0]!.props.secondaryOpen).toBe(true);
    await ui.act("chat-document-late");
    expect(ui.find("chat-document-late")).toBeDefined();
    expect(kinds("page")).toHaveLength(2);
  });

  it("fill in from what an answer reports as its sources", async () => {
    await begin();
    await say("In May.");
    library.emit("agent.citations.update", { added: [document("reported")], removed: [] });
    await finish();
    expect(ui.find("chat-document-reported")).toBeDefined();
  });

  it("follow one line in the colours of their sources, with who said what", async () => {
    await begin("Who is bringing what to the garden party?");
    await say("Maya brings the lanterns, Jamie the salads, and the list has the rest.");
    const day = Date.UTC(2025, 8, 1, 9, 30);
    cite(
      "chat",
      {
        sourceId: "chat:one",
        documentType: "conversation",
        title: "Garden party",
        ts: day,
        url: "https://example.com/chat",
      },
      {
        quote: "I can bring the paper lanterns, I still have twelve of them from the summer.",
        quoteAuthor: "Maya Reeves",
      },
    );
    cite(
      "chat",
      { sourceId: "chat:one", documentType: "conversation", title: "Garden party", ts: day },
      { quote: "Perfect, thank you!", quoteAuthor: "Me", quoteIsSelf: true },
    );
    cite(
      "mail",
      { sourceId: "mail:one", documentType: "email", title: "Re: What to bring", ts: day + 7e6 },
      {
        quote: "Two big salads and the bread are on me.",
        quoteAuthor: "Jamie Lopez",
        note: "Jamie confirms the food",
      },
    );
    cite(
      "list",
      {
        sourceId: "files:one",
        documentType: "file",
        mimeType: "application/pdf",
        title: "Shopping and seating list for the garden party, final version with the changes.pdf",
        ts: day + 9e7,
        url: "https://example.com/list",
      },
      { note: "What is still missing, and who sits where" },
    );
    cite("page", {
      sourceId: "notes:one",
      documentType: "page",
      title: "Party plan",
      ts: day + 2e8,
    });
    await finish();

    const items = kinds("trailItem");
    expect(items.map(({ props }) => props.title)).toEqual([
      "Garden party",
      "Re: What to bring",
      expect.stringContaining("Shopping"),
      "Party plan",
    ]);
    const colours = items.map(({ props }) => (props.icon as { color?: string }).color);
    expect(new Set(colours).size).toBe(4);
    expect(colours).not.toContain(undefined);
    expect(items.map(({ props }) => props.kind)).toEqual([
      undefined,
      undefined,
      "document",
      undefined,
    ]);
    expect(kinds("remark").map(({ props }) => props.text)).toEqual([
      "What is still missing, and who sits where",
    ]);
    expect(kinds("quotation").map(({ props }) => [props.author, props.own, props.spoken])).toEqual([
      ["Maya Reeves", false, true],
      ["Me", true, true],
      ["Jamie Lopez", false, false],
    ]);
  });

  it("name the quoted people in colours that can be read on a light bubble", async () => {
    await begin();
    await say("In May.");
    const people = ["Maya", "Jamie", "David", "Sarah", "Noor", "Theo", "Ines", "Omar"];
    for (const quoteAuthor of people)
      cite("chat", { documentType: "conversation" }, { quote: `From ${quoteAuthor}`, quoteAuthor });
    await finish();

    const palette = JSON.parse(
      readFileSync(new URL("../../../../../desktop/palette.json", import.meta.url), "utf8"),
    ) as Record<"surface" | "accent" | "selected", { light: string }>;
    const channels = (hex: string): number[] =>
      [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
    const luminance = (color: number[]): number => {
      const [red, green, blue] = color.map((part) =>
        part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4,
      ) as [number, number, number];
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const card = channels(palette.surface.light);
    // What the owner said stands on a wash of the accent colour, as both applications draw it.
    const own = channels(palette.accent.light).map((part, at) => part * 0.18 + card[at]! * 0.82);
    const quotations = kinds("quotation").map(({ props }) => props);
    expect(new Set(quotations.map(({ authorColor }) => authorColor)).size).toBe(8);
    for (const { authorColor } of quotations) {
      for (const bubble of [own, channels(palette.selected.light)]) {
        const contrast =
          (luminance(bubble) + 0.05) / (luminance(channels(authorColor as string)) + 0.05);
        expect(contrast, authorColor as string).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(quotations[0]!.authorDarkColor).toBe("#7AAFCB");
  });

  it("show the picture of a cited document that has one", async () => {
    library.imageUnderstanding = true;
    library.pictures({ late: { caption: { text: "A stage at dusk.", model: "example-1" } } });
    await begin();
    await say("In May.");
    cite("late", { ts: Date.UTC(2025, 9, 2, 8) });
    cite("early", {});
    await finish();
    expect(kinds("image").map((node) => node.props)).toMatchObject([
      { asset: expect.stringContaining("/documents/late/preview"), aspectRatio: 1.5 },
    ]);
    expect(ui.get("document-image-description").kind).toBe("stack");
    expect(ui.text()).toContain("Image description");
    expect(ui.text()).toContain("A stage at dusk.");
    expect(ui.text()).toContain("Written by AI (example-1). It can be wrong.");
    const asked = library.to("POST", "/documents/bulk").map(({ body }) => body);
    // The description comes with a document's text, so only the one with a picture is read whole.
    expect(asked).toEqual([
      { ids: ["late"], summary: true },
      { ids: ["late"] },
      { ids: ["early"], summary: true },
    ]);
  });

  it.each([false, undefined])(
    "show no picture and look none up without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      library.pictures({ late: { caption: { text: "A stage at dusk.", model: "example-1" } } });
      await begin();
      library.emit("agent.tool.start", { toolCallId: "t1", tool: "search_documents", args: {} });
      library.emit("agent.tool.result", {
        toolCallId: "t1",
        tool: "search_documents",
        result: { kind: "search.results", results: [document("late")] },
      });
      await ui.settle();
      expect(ui.get("ask-tool-activity-t1-0").props.currentIcon).not.toHaveProperty(
        "asset",
        expect.stringContaining("/preview"),
      );
      await say("In May.");
      cite("late", { ts: Date.UTC(2025, 9, 2, 8) });
      await finish();
      expect(kinds("image")).toEqual([]);
      expect(ui.find("document-image-description")).toBeUndefined();
      expect(library.to("POST", "/documents/bulk")).toEqual([]);
    },
  );

  it("show the picture of the document a cited record belongs to", async () => {
    library.imageUnderstanding = true;
    library.pictures({ receipt: {} });
    await begin();
    await say("In May.");
    library.emit("agent.tool.result", {
      toolCallId: "r",
      tool: "cite_record",
      result: {
        kind: "cite_record.recorded",
        recordKey: "tickets:1",
        title: "Concert ticket",
        boundDocumentId: "receipt",
      },
    });
    await finish();
    expect(kinds("image").map((node) => node.props)).toMatchObject([
      { description: "Preview of Concert ticket" },
    ]);
  });

  it("open the web addresses written in a quotation and its note", async () => {
    await begin();
    await say("Here.");
    cite(
      "video",
      {},
      {
        quote: "Watch https://example.com/video.",
        note: "Saved from www.example.org",
      },
    );
    await finish();
    const quotation = kinds("quotation")[0]!;
    expect(quotation.props.spans).toEqual([
      { text: "Watch " },
      { text: "https://example.com/video", link: "https://example.com/video" },
      { text: "." },
    ]);
    expect(quotation.props.noteSpans).toEqual([
      { text: "Saved from " },
      { text: "www.example.org", link: "https://www.example.org" },
    ]);
    ui.runtime.receive({
      type: "event",
      seq: 99,
      node: quotation.id,
      name: "link",
      value: "https://example.com/video",
    });
    await ui.settle();
    expect(ui.calls.at(-1)).toMatchObject({
      method: "openUrl",
      params: { url: "https://example.com/video" },
    });
  });

  it("copies an answer and says so", async () => {
    await begin();
    await say("In **May**.");
    await finish();
    const copy = kinds("button").find((node) => node.props.symbol === "copy")!;
    ui.runtime.receive({ type: "event", seq: 99, node: copy.id, name: "activate" });
    await ui.settle();
    expect(ui.calls.at(-1)).toMatchObject({
      method: "copyText",
      params: { text: "In **May**." },
    });
    expect(ui.text()).toContain("Copied");
    await until(() => expect(ui.text()).not.toContain("Copied"));
  });
});

describe("a stored conversation", () => {
  it("replaces the one before it at once and then shows from the top", async () => {
    await begin();
    let opened = (_: unknown): void => undefined;
    library.serve("c2");
    library.on("POST", "/agent/sessions", () => new Promise((resolve) => (opened = resolve)));
    showConversation(app, "c2");
    await ui.settle();
    expect(ui.text()).not.toContain("spring concert");
    expect(ui.get("chat-history-loading").props.shape).toBe("conversation");
    library.session = { messages: stored(4), messageCount: 4 };
    opened(library.answerSession("c2"));
    await ui.settle();
    expect(questions()).toEqual(["Message 0", "Message 2"]);
    expect(ui.get("chat-transcript").props.conversation).toBe("c2");
    expect(library.to("POST", "/agent/conversations/c2/seen")).toHaveLength(1);
    expect(app.library.conversations.open).toBe("c2");
  });

  it("opens at an answer the owner has not been shown, and else at its end", async () => {
    await open();
    const show = async (id: string, session: object): Promise<unknown> => {
      library.serve(id);
      library.session = session as typeof library.session;
      showConversation(app, id);
      await ui.settle();
      return ui.get("chat-transcript").props.atAnswer;
    };
    const two = { messages: stored(2), messageCount: 2 };
    expect(await show("c1", two)).toBe(true);
    expect(await show("c2", { messages: stored(3), messageCount: 3 })).toBe(false);
    expect(await show("c1", two)).toBe(false);
    expect(await show("c2", { messages: stored(2), busy: true })).toBe(false);
    expect(await show("c1", { messages: stored(4), messageCount: 4 })).toBe(true);
  });

  it("opens at the end of an answer the owner watched, and at the start of one they did not", async () => {
    await begin();
    const id = app.library.conversations.open!;
    const again = async (): Promise<unknown> => {
      for (const [next, count] of [
        ["elsewhere", 1],
        [id, 2],
      ] as const) {
        library.serve(next);
        library.session = { messages: stored(count), messageCount: count };
        showConversation(app, next);
        await ui.settle();
      }
      return ui.get("chat-transcript").props.atAnswer;
    };
    await say("In May.");
    await finish();
    expect(await again()).toBe(false);

    await begin();
    ui.runtime.receive({ type: "app", name: "focus", value: false });
    await say("In June.");
    await finish();
    ui.runtime.receive({ type: "app", name: "focus", value: true });
    expect(await again()).toBe(true);
  });

  it("counts as read only while the owner has the window in front of them", async () => {
    await begin();
    const looks = () =>
      library
        .to("POST", `/agent/conversations/${app.library.conversations.open}/seen`)
        .map(({ body }) => (body as { viewing: boolean }).viewing);
    const tell = async (name: "focus" | "visibility", value: boolean): Promise<void> => {
      ui.runtime.receive({ type: "app", name, value });
      await ui.settle();
    };
    expect(looks()).toEqual([true]);
    await tell("focus", false);
    await tell("visibility", false);
    expect(looks()).toEqual([true, false]);
    await say("In May.");
    await finish();
    expect(looks()).toEqual([true, false]);
    await tell("visibility", true);
    await tell("focus", true);
    expect(looks()).toEqual([true, false, true]);
  });

  it("reads earlier messages when the reader reaches the start", async () => {
    library.session = {
      messages: stored(2),
      messageCount: 4,
      messagePageInfo: { nextCursor: "older" },
    };
    library.on("GET", "/agent/conversations/c1/messages", {
      messages: [
        { role: "user", parts: [{ kind: "text", text: "Earlier" }] },
        { role: "assistant", parts: [{ kind: "text", text: "Earlier answer" }] },
      ],
    });
    await open();
    showConversation(app, "c1");
    await ui.settle();
    const first = kinds("userMessage")[0]!.id;
    await ui.act("chat-transcript", "reachStart");
    expect(questions()).toEqual(["Earlier", "Message 0"]);
    expect(kinds("userMessage")[1]!.id).toBe(first);
    expect(ui.get("chat-transcript").events).not.toContain("reachStart");
  });

  it("goes on with an answer that is still being written", async () => {
    library.session = { messages: stored(2), busy: true };
    await open();
    showConversation(app, "c1");
    await ui.settle();
    expect(ui.get("chat-input").props.sending).toBe(true);
    library.emit("agent.text.delta", { delta: " goes on" });
    await ui.settle();
    expect(ui.text()).toContain("Message 1 goes on");
    expect(answers()).toHaveLength(1);
  });

  it("says when it is gone", async () => {
    library.on("POST", "/agent/sessions", () => {
      throw refusal(404);
    });
    await open();
    showConversation(app, "gone");
    await ui.settle();
    expect(ui.text()).toContain("no longer in your library");
    expect(ui.find("chat-input")).toBeUndefined();
    await ui.act("chat-start-new");
    expect(ui.get("chat-empty-title").kind).toBe("landing");
  });

  it("keeps trying to open while the library cannot be reached", async () => {
    let reachable = false;
    library.on("POST", "/agent/sessions", () => {
      if (!reachable) throw new Error("socket hang up");
      library.session = { messages: stored(2) };
      return library.answerSession("c1");
    });
    await open();
    showConversation(app, "c1");
    await ui.settle();
    expect(ui.get("chat-notice").props.text).toContain("couldn’t be opened");
    reachable = true;
    await until(() => expect(questions()).toEqual(["Message 0"]));
    expect(ui.find("chat-notice")).toBeUndefined();
  });

  it("can be read without a model, and says what to do", async () => {
    library.on("GET", "/agent/model", { ...testModel, configured: false });
    library.on("POST", "/agent/sessions", () => {
      throw refusal(503);
    });
    library.on("GET", "/agent/conversations/c1/messages", { messages: stored(2) });
    await open();
    showConversation(app, "c1");
    await ui.settle();
    expect(questions()).toEqual(["Message 0"]);
    expect(ui.text()).toContain("You can still read this conversation.");
    expect(ui.get("chat-setup-model").props.title).toBe("Choose a Model");
  });

  it("shows what it was started from", async () => {
    library.session = {
      messages: stored(2),
      origin: {
        kind: "task",
        task: { title: "Book the hall", state: "open", due: "2026-12-18", sourceCount: 2 },
      },
    };
    await open();
    showConversation(app, "c1");
    await ui.settle();
    expect(ui.get("chat-origin").kind).toBe("card");
    expect(ui.text()).toContain("Open · Due 18 Dec 2026 · 2 documents");
    expect(ui.get("chat-input").props.placeholder).toBe("Ask about this task…");
  });

  it("edits an earlier question as a new one", async () => {
    library.session = { messages: stored(2) };
    await open();
    showConversation(app, "c1");
    await ui.settle();
    const [question] = kinds("userMessage");
    ui.runtime.receive({ type: "event", seq: 9, node: question!.id, name: "menu", value: "edit" });
    await ui.settle();
    expect(ui.get("chat-input").props.value).toBe("Message 0");
    await ui.act("chat-cancel-edit");
    expect(ui.get("chat-input").props.value).toBe("");
  });

  it("gives back what was half written when the edit is cancelled", async () => {
    library.session = { messages: stored(4) };
    await open();
    showConversation(app, "c1");
    await ui.settle();
    await ui.act("chat-input", "change", "What about the");
    const edit = async (index: number): Promise<void> => {
      const { id } = kinds("userMessage")[index]!;
      ui.runtime.receive({ type: "event", seq: 9, node: id, name: "menu", value: "edit" });
      await ui.settle();
    };
    await edit(0);
    await ui.act("chat-input", "change", "Message 0, changed");
    await edit(1);
    expect(ui.get("chat-input").props.value).toBe("Message 2");
    await ui.act("chat-cancel-edit");
    expect(ui.get("chat-input").props.value).toBe("What about the");
    expect(ui.find("chat-cancel-edit")).toBeUndefined();
  });

  it("keeps a question that could not be sent apart from an edit begun meanwhile", async () => {
    library.session = { messages: stored(2) };
    await open();
    showConversation(app, "c1");
    await ui.settle();
    let refuse = (_: Error): void => undefined;
    library.on(
      "POST",
      "/agent/sessions/c1/messages",
      () => new Promise((_resolve, reject) => (refuse = reject)),
    );
    await ask("Where is the tent?");
    const { id } = kinds("userMessage")[0]!;
    ui.runtime.receive({ type: "event", seq: 9, node: id, name: "menu", value: "edit" });
    await ui.settle();
    refuse(refusal(500));
    await ui.settle();
    await ui.act("chat-cancel-edit");
    expect(ui.get("chat-input").props.value).toBe("Where is the tent?");
  });
});

describe("a connection that drops", () => {
  it("goes on from the last event it saw", async () => {
    await begin();
    await say("In ");
    library.drop();
    await ui.settle();
    expect(ui.get("chat-notice").props.text).toContain("Reconnecting");
    const connections = library.connections.length;
    await until(() => expect(library.connections.length).toBe(connections + 1));
    expect(Number(library.connections.at(-1)!.after)).toBeGreaterThan(0);
    await say("May.");
    expect(ui.text()).toContain("In May.");
    expect(ui.find("chat-notice")).toBeUndefined();
  });

  it("reads the conversation again when events are gone", async () => {
    await begin("Message 0");
    const question = kinds("userMessage")[0]!.id;
    library.session = { messages: stored(2) };
    library.emit("agent.resync");
    await ui.settle();
    expect(ui.text()).toContain("Message 1");
    expect(kinds("userMessage").map((node) => node.id)).toEqual([question]);
    expect(ui.get("chat-input").props.sending).toBeFalsy();
  });
});
