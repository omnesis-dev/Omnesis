// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../api.js", () => ({
  getPrivacyLiveAnswer: vi.fn(),
  privacyLiveAnswerEventsUrl: (taskId: string) => `/admin/privacy/answers/${taskId}/live/events`,
}));

// @ts-expect-error — portal is plain JS without sibling declarations.
import { getPrivacyLiveAnswer } from "../../api.js";
import {
  applyLiveAnswerMessages,
  liveAnswerFromDocument,
  useLiveAnswerTranscript,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./live-transcript.js";

const QUESTION = { role: "user", parts: [{ kind: "text", text: "When is the fictional review?" }] };
const SEARCH = {
  role: "assistant",
  parts: [{ kind: "tool_use", toolCallId: "call-1", tool: "search", args: { query: "review" } }],
};
const DOCUMENT = {
  taskId: "task-a",
  state: "running",
  startedAt: 1,
  finishedAt: null,
  provider: null,
  model: null,
  messages: [QUESTION],
  omittedParts: 0,
};

describe("a live transcript's changes", () => {
  test("replaces everything from an index on", () => {
    const transcript = liveAnswerFromDocument(DOCUMENT)!;
    const grown = applyLiveAnswerMessages(transcript, { from: 1, messages: [SEARCH], omittedParts: 0 });
    expect(grown.messages).toEqual([QUESTION, SEARCH]);
    const rewritten = applyLiveAnswerMessages(grown, { from: 1, messages: [], omittedParts: 3 });
    expect(rewritten).toMatchObject({ messages: [QUESTION], omittedParts: 3 });
    // A change this page cannot read changes nothing.
    expect(applyLiveAnswerMessages(grown, { from: 0 })).toBe(grown);
    expect(applyLiveAnswerMessages(null, { from: 0, messages: [] })).toBeNull();
  });

  test("a finished document is no live transcript", () => {
    expect(liveAnswerFromDocument({ ...DOCUMENT, state: "done" })).toBeNull();
    expect(liveAnswerFromDocument(null)).toBeNull();
  });
});

/** A stand-in for the browser's EventSource that the test drives by hand. */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  static opened = 0;
  url: string;
  listeners = new Map<string, Array<(event: { data: string }) => void>>();
  onerror: (() => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
    FakeEventSource.opened += 1;
  }
  addEventListener(name: string, listener: (event: { data: string }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  emit(name: string, data: unknown) {
    for (const listener of this.listeners.get(name) ?? []) listener({ data: JSON.stringify(data) });
  }
  close() { this.closed = true; }
}

describe("following an answer's live transcript", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;
  let seen: unknown;
  const ended = vi.fn();

  function Probe({ taskId, enabled }: { taskId: string | null; enabled: boolean }) {
    seen = useLiveAnswerTranscript(taskId, enabled, ended);
    return null;
  }
  async function mount(props: { taskId: string | null; enabled: boolean }) {
    await act(async () => { render(h(Probe, props), host); });
    for (let flush = 0; flush < 6; flush += 1) await act(async () => {});
  }

  beforeEach(() => {
    vi.clearAllMocks();
    seen = undefined;
    FakeEventSource.last = null;
    FakeEventSource.opened = 0;
    vi.stubGlobal("EventSource", FakeEventSource);
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    vi.unstubAllGlobals();
    vi.useRealTimers();
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  test("reads what there is, follows the feed, and says when the turn ended", async () => {
    vi.mocked(getPrivacyLiveAnswer).mockResolvedValue(DOCUMENT);
    await mount({ taskId: "task-a", enabled: true });
    expect(seen).toMatchObject({ provider: null, messages: [QUESTION] });
    const source = FakeEventSource.last!;
    expect(source.url).toBe("/admin/privacy/answers/task-a/live/events");

    await act(async () => {
      source.emit("snapshot", DOCUMENT);
      source.emit("begin", { provider: "fictional", model: "model-one" });
      source.emit("messages", { from: 1, messages: [SEARCH], omittedParts: 0 });
    });
    expect(seen).toEqual({
      provider: "fictional",
      model: "model-one",
      messages: [QUESTION, SEARCH],
      omittedParts: 0,
    });

    await act(async () => { source.emit("done", { finishedAt: 9 }); });
    expect(source.closed).toBe(true);
    expect(seen).toBeNull();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  test("a gateway that holds no transcript is asked once and never for a feed", async () => {
    vi.mocked(getPrivacyLiveAnswer).mockRejectedValue(Object.assign(new Error("gone"), { status: 404 }));
    await mount({ taskId: "task-a", enabled: true });
    expect(seen).toBeNull();
    expect(FakeEventSource.opened).toBe(0);
    expect(ended).not.toHaveBeenCalled();
    // The exchange re-rendering every two seconds does not ask again.
    await mount({ taskId: "task-a", enabled: true });
    expect(getPrivacyLiveAnswer).toHaveBeenCalledTimes(1);
  });

  test("asks for nothing while the exchange is not running", async () => {
    await mount({ taskId: "task-a", enabled: false });
    expect(getPrivacyLiveAnswer).not.toHaveBeenCalled();
    expect(seen).toBeNull();
  });

  test("a dropped feed is replaced by re-reading until the transcript is gone", async () => {
    vi.useFakeTimers();
    vi.mocked(getPrivacyLiveAnswer).mockResolvedValue(DOCUMENT);
    await mount({ taskId: "task-a", enabled: true });
    const source = FakeEventSource.last!;
    vi.mocked(getPrivacyLiveAnswer).mockResolvedValue({ ...DOCUMENT, messages: [QUESTION, SEARCH] });
    await act(async () => { source.onerror?.(); });
    for (let flush = 0; flush < 6; flush += 1) await act(async () => {});
    expect(source.closed).toBe(true);
    expect(seen).toMatchObject({ messages: [QUESTION, SEARCH] });
    expect(ended).not.toHaveBeenCalled();

    vi.mocked(getPrivacyLiveAnswer).mockRejectedValue(Object.assign(new Error("gone"), { status: 404 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(seen).toBeNull();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.opened).toBe(1);
  });

  test("leaving the page closes the feed", async () => {
    vi.mocked(getPrivacyLiveAnswer).mockResolvedValue(DOCUMENT);
    await mount({ taskId: "task-a", enabled: true });
    const source = FakeEventSource.last!;
    await act(() => render(null, host));
    expect(source.closed).toBe(true);
    expect(ended).not.toHaveBeenCalled();
  });
});
