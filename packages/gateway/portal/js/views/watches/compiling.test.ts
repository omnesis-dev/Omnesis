// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// A connected app's watch while it compiles: its page follows the compiler's
// transcript as it arrives and turns into the watch's ordinary page when the
// compile ends, and on a gateway without a live transcript it still opens and
// settles by re-reading. All fixture data is invented.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../api.js", () => ({
  getStatus: vi.fn(),
  getWatchV2Compile: vi.fn(),
  getWatchV2Watch: vi.fn(),
  listWatchAgentRequests: vi.fn(),
  watchV2CompileEventsUrl: (id: string) => `/admin/watch/watches/${id}/compile/events`,
}));
vi.mock("../../lib/router.js", () => ({ navigate: vi.fn(), replaceRoute: vi.fn() }));

import {
  getStatus,
  getWatchV2Compile,
  getWatchV2Watch,
  listWatchAgentRequests,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "../../api.js";
import {
  CompilingWatchRoute,
  CompilingWatchView,
  MAX_COMPILE_ENTRIES,
  compileModel,
  compileQueuedAhead,
  compilingRequestAsWatch,
  compilingWatchDocument,
  findCompilingRequest,
  supportsCompileTranscript,
  upsertCompileEntry,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./compiling.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

const AGENT = { displayName: "Assistant", clientName: "claude", connectionName: "Assistant 5" };

const COMPILING = {
  id: "watch-parcel",
  name: "A fictional parcel ships",
  status: "compiling",
  addedAt: "2026-05-04T09:00:00.000Z",
  condition: "Tell me when a fictional parcel ships",
  label: null,
  purpose: "Track the parcel",
  instructions: "Summarise the tracking email",
  prefer: "fresh_run",
  requestId: "req-1",
  externalAgent: AGENT,
  compile: { runId: "run-1", startedAt: 1_777_000_000_000 },
};

const ENTRY = (seq: number, kind: string, text: string) => ({ seq, at: 1_777_000_000_000 + seq, type: "agent.text.delta", payload: {}, kind, text });

describe("compiling watches, read", () => {
  test("a detail read that is a compiling or refused watch is recognised; an installed one is not", () => {
    expect(compilingWatchDocument({ watch: COMPILING })?.id).toBe("watch-parcel");
    expect(compilingWatchDocument({ watch: { ...COMPILING, status: "refused", refusedReason: "Too vague" } })?.status).toBe("refused");
    expect(compilingWatchDocument({ watch: { ...COMPILING, status: "refused", compile: undefined } })).toBeNull();
    expect(compilingWatchDocument({ watch: { ...COMPILING, status: "active" } })).toBeNull();
  });

  test("a growing reply replaces its entry by sequence; a new step is appended in order", () => {
    let entries = upsertCompileEntry([], ENTRY(1, "request", "Compile this"));
    entries = upsertCompileEntry(entries, ENTRY(2, "reply", "Look"));
    entries = upsertCompileEntry(entries, ENTRY(2, "reply", "Looking at the request"));
    entries = upsertCompileEntry(entries, ENTRY(4, "tool_call", "validate"));
    entries = upsertCompileEntry(entries, ENTRY(3, "thinking", "hmm"));
    expect(entries.map((entry: any) => [entry.seq, entry.text])).toEqual([
      [1, "Compile this"], [2, "Looking at the request"], [3, "hmm"], [4, "validate"],
    ]);
  });

  test("a long transcript keeps its first entry and the newest, as the gateway does", () => {
    let entries: any[] = [];
    for (let seq = 1; seq <= MAX_COMPILE_ENTRIES + 5; seq += 1) entries = upsertCompileEntry(entries, ENTRY(seq, seq === 1 ? "request" : "reply", `step ${seq}`));
    expect(entries).toHaveLength(MAX_COMPILE_ENTRIES);
    expect(entries[0].text).toBe("step 1");
    expect(entries[1].seq).toBe(7);
    expect(entries.at(-1).seq).toBe(MAX_COMPILE_ENTRIES + 5);
  });

  test("the capability gates the transcript", () => {
    expect(supportsCompileTranscript({ watchCompileTranscript: { min: 1, max: 1 } })).toBe(true);
    expect(supportsCompileTranscript({})).toBe(false);
    expect(supportsCompileTranscript(undefined)).toBe(false);
  });

  test("an older gateway's compiling request is found by its request id", async () => {
    vi.mocked(listWatchAgentRequests).mockResolvedValue({
      requests: [{ id: "req-9", status: "compiling", condition: "A parcel ships", externalAgent: AGENT, startedAt: 5 }],
    });
    expect(await findCompilingRequest("req-9")).toMatchObject({ id: "req-9", requestId: "req-9", status: "compiling" });
    expect(await findCompilingRequest("req-other")).toBeNull();
    expect(compilingRequestAsWatch({ id: "req-1", watchId: "w-1", status: "compiling", condition: "x" }).id).toBe("w-1");
  });
});

/** A stand-in for the browser's EventSource that the test drives by hand. */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  url: string;
  listeners = new Map<string, Array<(event: { data: string }) => void>>();
  onerror: (() => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
  }
  addEventListener(name: string, listener: (event: { data: string }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  emit(name: string, data: unknown) {
    for (const listener of this.listeners.get(name) ?? []) listener({ data: JSON.stringify(data) });
  }
  close() { this.closed = true; }
}

describe("a compiling watch's page, mounted", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    FakeEventSource.last = null;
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

  const text = () => (host.textContent ?? "").replace(/\s+/g, " ");
  async function settle() {
    for (let flush = 0; flush < 6; flush += 1) await act(async () => {});
  }

  test("follows the live transcript, then becomes the watch's page when the compile ends", async () => {
    vi.mocked(getStatus).mockResolvedValue({ capabilities: { watchCompileTranscript: { min: 1, max: 1 } } });
    vi.mocked(getWatchV2Compile).mockResolvedValue({
      watchId: "watch-parcel", runId: "run-1", state: "compiling", outcome: null, watchStatus: null,
      startedAt: 1, finishedAt: null, truncated: false, entries: [ENTRY(1, "request", "Compile: a parcel ships")],
    });
    const settled = vi.fn();
    await act(async () => {
      render(h(CompilingWatchRoute as any, { watch: COMPILING, onSettled: settled, onGone: vi.fn() }), host);
    });
    await settle();

    // The page says what was asked, by whom, and that it is compiling.
    expect(text()).toContain("Compiling…");
    expect(text()).toContain("Asked by Assistant 5");
    expect(text()).toContain("Tell me when a fictional parcel ships");
    expect(text()).toContain("Summarise the tracking email");
    expect(text()).toContain("Compile: a parcel ships");
    expect(host.querySelector(".watch-breadcrumbs")?.textContent).toContain("Watches");

    const source = FakeEventSource.last!;
    expect(source.url).toBe("/admin/watch/watches/watch-parcel/compile/events");
    await act(async () => {
      source.emit("entry", ENTRY(2, "reply", "Reading"));
      source.emit("entry", ENTRY(2, "reply", "Reading the request"));
      source.emit("entry", ENTRY(3, "tool_call", "validate_watch {…}"));
    });
    expect(host.querySelectorAll(".watch-compile-entry")).toHaveLength(3);
    expect(text()).toContain("Reading the request");
    expect(text().split("Reading").length - 1).toBe(1);

    const installed = { id: "watch-parcel", name: "parcel", status: "active", addedAt: COMPILING.addedAt };
    vi.mocked(getWatchV2Watch).mockResolvedValue({ watch: installed });
    await act(async () => { source.emit("done", { outcome: "compiled", watchStatus: "active", finishedAt: 9, runId: "run-1" }); });
    await settle();
    expect(source.closed).toBe(true);
    expect(settled).toHaveBeenCalledWith(installed);
  });

  test("on a gateway without a live transcript it still shows the compiling state and settles by re-reading", async () => {
    vi.useFakeTimers();
    vi.mocked(getStatus).mockResolvedValue({ capabilities: {} });
    vi.mocked(getWatchV2Watch).mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    vi.mocked(listWatchAgentRequests).mockResolvedValue({
      requests: [{ id: "req-1", status: "compiling", condition: COMPILING.condition, externalAgent: AGENT, startedAt: 5 }],
    });
    const gone = vi.fn();
    const watch = compilingRequestAsWatch({ id: "req-1", status: "compiling", condition: COMPILING.condition, externalAgent: AGENT, startedAt: 5 });
    await act(async () => {
      render(h(CompilingWatchRoute as any, { watch, onSettled: vi.fn(), onGone: gone }), host);
    });
    await settle();
    expect(text()).toContain("Compiling…");
    expect(text()).toContain("This page updates when it is done");
    expect(getWatchV2Compile).not.toHaveBeenCalled();
    expect(FakeEventSource.last).toBeNull();

    // The request leaves the list once it compiled; the page goes back to Watches.
    vi.mocked(listWatchAgentRequests).mockResolvedValue({ requests: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await settle();
    expect(gone).toHaveBeenCalled();
  });

  test("a feed the gateway refuses falls back to re-reading the transcript", async () => {
    vi.useFakeTimers();
    vi.mocked(getStatus).mockResolvedValue({ capabilities: { watchCompileTranscript: { min: 1, max: 1 } } });
    vi.mocked(getWatchV2Compile).mockResolvedValue({
      watchId: "watch-parcel", state: "compiling", truncated: false, entries: [ENTRY(1, "request", "Compile it")],
    });
    await act(async () => {
      render(h(CompilingWatchRoute as any, { watch: COMPILING, onSettled: vi.fn(), onGone: vi.fn() }), host);
    });
    await settle();
    vi.mocked(getWatchV2Compile).mockResolvedValue({
      watchId: "watch-parcel", state: "compiling", truncated: false,
      entries: [ENTRY(1, "request", "Compile it"), ENTRY(2, "reply", "Polled step")],
    });
    await act(async () => { FakeEventSource.last!.onerror?.(); });
    await settle();
    expect(FakeEventSource.last!.closed).toBe(true);
    expect(text()).toContain("Polled step");
  });

  test("a compile refused after a live transcript keeps showing that transcript", async () => {
    vi.mocked(getStatus).mockResolvedValue({ capabilities: { watchCompileTranscript: { min: 1, max: 1 } } });
    vi.mocked(getWatchV2Compile).mockResolvedValue({
      watchId: "watch-parcel", runId: "run-1", state: "compiling", outcome: null, watchStatus: null,
      startedAt: 1, finishedAt: null, truncated: false, entries: [ENTRY(1, "request", "Compile: a parcel ships")],
    });
    await act(async () => {
      render(h(CompilingWatchRoute as any, { watch: COMPILING, onSettled: vi.fn(), onGone: vi.fn() }), host);
    });
    await settle();
    const source = FakeEventSource.last!;
    await act(async () => { source.emit("entry", ENTRY(2, "error", "The request names no source")); });

    vi.mocked(getWatchV2Watch).mockResolvedValue({
      watch: { ...COMPILING, status: "refused", refusedReason: "Omnesis could not turn this into a watch." },
    });
    await act(async () => { source.emit("done", { outcome: "refused", watchStatus: "refused", finishedAt: 9, runId: "run-1" }); });
    await settle();

    expect(text()).toContain("Omnesis could not turn this into a watch.");
    expect(text()).toContain("Compile: a parcel ships");
    expect(text()).toContain("The request names no source");
    expect(text()).not.toContain("no longer kept");
    expect(host.querySelector(".watch-compile-working")).toBeNull();
  });

  test("a refused watch opened later reads the transcript the gateway still holds", async () => {
    vi.mocked(getStatus).mockResolvedValue({ capabilities: { watchCompileTranscript: { min: 1, max: 1 } } });
    vi.mocked(getWatchV2Compile).mockResolvedValue({
      watchId: "watch-parcel", runId: "run-1", state: "done", outcome: "refused", watchStatus: "refused",
      startedAt: 1, finishedAt: 9, truncated: false,
      entries: [ENTRY(1, "request", "Compile: a parcel ships"), ENTRY(2, "error", "The request names no source")],
    });
    vi.mocked(getWatchV2Watch).mockResolvedValue({ watch: { ...COMPILING, status: "refused", refusedReason: "Refused." } });
    const refused = { ...COMPILING, status: "refused", refusedReason: "Refused." };
    await act(async () => {
      render(h(CompilingWatchRoute as any, { watch: refused, onSettled: vi.fn(), onGone: vi.fn() }), host);
    });
    await settle();
    expect(text()).toContain("The request names no source");
    expect(FakeEventSource.last).toBeNull();
  });

  test("a request read from the list says when it was added, from its epoch start time", async () => {
    const startedAt = Date.now() - 5 * 60_000;
    const watch = compilingRequestAsWatch({ id: "req-1", status: "compiling", condition: COMPILING.condition, externalAgent: AGENT, startedAt });
    await act(async () => {
      render(h(CompilingWatchView as any, { watch, transcript: null, transcriptAvailable: false }), host);
    });
    expect(text()).toMatch(/Added .*5 minutes ago/);
  });

  test("names the model that compiles, and a request's place while it waits for a slot", async () => {
    const view = (transcript: object) => act(async () => {
      render(h(CompilingWatchView as any, { watch: COMPILING, transcript: { mode: "live", entries: [], truncated: false, done: null, model: null, queuedAhead: null, ...transcript } }), host);
    });
    await view({ queuedAhead: 2 });
    expect(text()).toContain("Waiting for a free compile slot · 2 ahead");
    expect(text()).not.toContain("Compiling with");
    await view({ queuedAhead: 0 });
    expect(text()).toContain("Waiting for a free compile slot · next");
    await view({ model: "example-backend/example-model" });
    expect(text()).toContain("Compiling with example-backend/example-model");
    expect(text()).toContain("Starting the compiler…");
    await view({ model: "example-backend/example-model", done: { outcome: "compiled", watchStatus: "active" } });
    expect(text()).toContain("Compiled by example-backend/example-model");
  });
});

describe("what a compile document says about its model and queue", () => {
  test("reads only well-formed values, so an older gateway shows nothing", () => {
    expect(compileModel({ model: "example-backend/example-model" })).toBe("example-backend/example-model");
    expect(compileModel({ model: null })).toBeNull();
    expect(compileModel({})).toBeNull();
    expect(compileQueuedAhead({ queuedAhead: 0 })).toBe(0);
    expect(compileQueuedAhead({ queuedAhead: null })).toBeNull();
    expect(compileQueuedAhead({ queuedAhead: -1 })).toBeNull();
    expect(compileQueuedAhead({})).toBeNull();
  });
});
