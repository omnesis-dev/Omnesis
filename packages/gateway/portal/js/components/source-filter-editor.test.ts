// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
const api = vi.hoisted(() => ({
  getSourceFilterEditor: vi.fn(),
  getSourceFilterOptions: vi.fn(),
  previewSourceFilter: vi.fn(),
  checkFilterIdentifier: vi.fn(),
  resyncSource: vi.fn(),
  getUncheckedFilterRecords: vi.fn(),
}));
vi.mock("../api.js", () => api);
// @ts-expect-error — portal modules are plain JavaScript.
import { SourceFilterEditor } from "./source-filter-editor.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { SourceFilterPicker, ExactIdentifierInput, personCardPlacement } from "./source-filter-picker.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { LevelDecisionSummary } from "../views/access/level-review.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { CapabilityPicker } from "./grant-builder.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { clearScopeLabels } from "./source-filter-labels.js";

const source = {
  id: "fictional:one",
  displayName: "Fictional account",
  sourceType: "fictional-chat",
  available: true,
  filterable: true,
};
const noun = (one: string, many: string) => ({ one, many });
const zero = { status: "ready", tooOld: 0, unmatched: 0, tooOldText: null, unmatchedText: null };
const ready = { status: "ready" };
const roomField = {
  field: "extra.roomId",
  capability: "membership",
  noun: noun("room", "rooms"),
  picker: "search",
  scope: "global",
  state: ready,
  counts: zero,
};
const peopleField = {
  field: "$people",
  capability: "person",
  noun: noun("person", "people"),
  picker: "search",
  scope: "global",
  identifiers: ["email", "phone"],
  state: ready,
  counts: zero,
};
const folderField = {
  field: "extra.folder",
  capability: "tree",
  noun: noun("folder", "folders"),
  picker: "tree",
  scope: "global",
  levels: [noun("folder", "folders")],
  inside: noun("folder", "folders"),
  insideText: "Includes the folders inside.",
  state: ready,
  counts: zero,
};
const editorWith = (fields: unknown[], extra: Record<string, unknown> = {}) => ({
  sourceId: source.id,
  sourceType: source.sourceType,
  devices: [{ id: "dev-one", name: "Studio Mac" }],
  showDeviceLevel: false,
  profile: "declared",
  profileText: null,
  connected: true,
  fields,
  ...extra,
});
const GONE_TEXT =
  "This account is no longer connected. Its saved filter entries are kept until you remove them.";
/** The editor of an account that is gone while a saved filter still names it. */
const goneEditor = () =>
  editorWith(
    [
      {
        ...roomField,
        state: { status: "disconnected", text: "This account is no longer connected." },
        counts: zero,
      },
    ],
    { devices: [], connected: false, profileText: GONE_TEXT },
  );
const room = (id: string) => ({ capability: "membership", field: "extra.roomId", id });
const policy = {
  sourceId: source.id,
  audience: { accessLevel: "saved-level", capability: "answer" },
  rules: [{ action: "share", match: [room("stable-room")] }],
  otherwise: "hide",
};
const readyPreview = (id: string, p: typeof policy, extra: Record<string, unknown> = {}) => ({
  status: "ready",
  sourceId: id,
  total: 20,
  visible: 12,
  hidden: 8,
  tooOld: 0,
  unmatched: 3,
  tooOldText: null,
  unmatchedText: "3 records can’t be matched to a room and stay hidden.",
  connected: true,
  items: p.rules.flatMap((rule) =>
    rule.match.map((ref) => ({
      ref,
      label: (ref as { id?: string }).id === "missing-room" ? "Retired room" : "Fictional room",
      ...((ref as { id?: string }).id === "missing-room"
        ? { missing: true, reason: "not-in-list" }
        : {}),
      count: (ref as { id?: string }).id === "missing-room" ? 0 : 4,
    })),
  ),
  ...extra,
});
/** The review's summary of an Answer that shares the account under `saved`. */
const answerSummary = (saved: unknown) =>
  h(LevelDecisionSummary, {
    decision: "answer-data",
    rules: {
      answer: {
        capability: "answer",
        sources: { mode: "allowlist", sourceIds: [source.id] },
        release: { mode: "unreviewed" },
        scopePolicies: [saved],
      },
    },
    sources: [source],
    policies: [],
  });
let host: HTMLElement;
beforeEach(() => {
  const parsed = parseHTML("<html><body><div id='root'></div></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  clearScopeLabels();
  api.getSourceFilterEditor
    .mockReset()
    .mockResolvedValue(editorWith([roomField, peopleField, folderField]));
  api.getSourceFilterOptions
    .mockReset()
    .mockImplementation(async (id: string, query: { field: string }) => ({
      sourceId: id,
      field: query.field,
      items: [
        {
          ref: room("stable-room"),
          label: "Fictional room",
          shortLabel: "Fictional room",
          count: 4,
        },
      ],
    }));
  api.previewSourceFilter
    .mockReset()
    .mockImplementation(async (id: string, p: typeof policy) => readyPreview(id, p));
  api.checkFilterIdentifier.mockReset();
  api.resyncSource.mockReset().mockResolvedValue({ ok: true, mode: "in-place" });
});
afterEach(() => {
  act(() => render(null, host));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function button(text: string): HTMLButtonElement {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
async function flushUI() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
/** Effects of renders that settled outside act run after the next paint; option loads wait 150 ms. */
async function waitOptions() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 175));
  });
}
async function mount(props: Record<string, unknown> = {}) {
  await act(async () => {
    render(
      h(SourceFilterEditor, {
        source,
        capability: "answer",
        accessLevel: "saved-level",
        savedPolicy: policy,
        enabled: true,
        onApply: vi.fn(),
        onRemove: vi.fn(),
        onClose: vi.fn(),
        ...props,
      }),
      host,
    );
  });
  if (
    props.enabled !== false &&
    props.savedPolicy !== null &&
    host.textContent?.includes("What should be shared?")
  ) {
    await act(async () => button(host.textContent?.includes("View saved filter") ? "View saved filter" : "Continue").click());
  }
  await flushUI();
  await waitOptions();
}
/** Any control that asks the owner to refresh something by hand. */
function refreshControls() {
  return [...host.querySelectorAll("button")]
    .map((item) => item.textContent?.trim() ?? "")
    .filter((label) => /refresh/iu.test(label));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
const searchOf = (many: string) =>
  host.querySelector<HTMLInputElement>(
    `.source-filter-picker[aria-label="Choose ${many}"] input[type=search]`,
  )!;

test("the selected table, counts and one explanation for hidden records, with no separate review page", async () => {
  const saved = { ...policy, rules: [{ action: "share", match: [room("missing-room")] }] };
  await mount({ savedPolicy: saved });
  expect(host.textContent).toContain("Retired room");
  expect(host.textContent).toContain("No longer in this account");
  expect(host.querySelector(".source-filter-counts")?.textContent).toContain("12 shared8 hidden");
  expect(
    [...host.querySelectorAll(".source-filter-unchecked p")].map((line) => line.textContent),
  ).toEqual(["Omnesis can’t tell whether 3 records match this filter, so they stay hidden."]);
  expect(host.textContent).not.toContain("Review this filter");
  expect(host.textContent).not.toMatch(/finish syncing|couldn.t be checked|Preparing/u);
  expect(host.querySelectorAll("details")).toHaveLength(0);
});

test("both hidden-record sentences show when both counts are not zero, and neither when both are", async () => {
  api.previewSourceFilter.mockImplementation(async (id: string, p: typeof policy) =>
    readyPreview(id, p, {
      tooOld: 312,
      tooOldText: "312 older items could not be resynced and stay hidden from agents using this filter.",
    }),
  );
  await mount();
  expect(
    [...host.querySelectorAll(".source-filter-unchecked p")].map((line) => line.textContent),
  ).toEqual([
    "315 items cannot be checked and will be hidden.",
    "312 records are missing up-to-date details for this filter, so agents can’t see them.",
    "Omnesis can’t tell whether 3 records match this filter, so they stay hidden.",
  ]);
  act(() => render(null, host));
  api.previewSourceFilter.mockImplementation(async (id: string, p: typeof policy) =>
    readyPreview(id, p, { unmatched: 0, unmatchedText: null }),
  );
  clearScopeLabels();
  await mount();
  expect(host.querySelector(".source-filter-unchecked")).toBeNull();
});

test("counts the gateway is still working out show Counting… and are asked for again; Apply never waits", async () => {
  const onApply = vi.fn();
  api.previewSourceFilter
    .mockReset()
    .mockResolvedValueOnce({ status: "pending", retryAfterMs: 300 })
    .mockResolvedValueOnce({ status: "pending", retryAfterMs: 300 })
    .mockResolvedValueOnce({ status: "pending", retryAfterMs: 300 })
    .mockImplementation(async (id: string, p: typeof policy) => readyPreview(id, p));
  await mount({ onApply });
  expect(host.querySelector(".source-filter-pending")?.textContent).toBe("Counting…");
  expect(host.querySelector(".source-filter-pending .source-filter-spinner")).not.toBeNull();
  expect(refreshControls()).toEqual([]);
  expect(button("Apply filter").disabled).toBe(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  await flushUI();
  for (let poll = 0; poll < 2; poll++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    await flushUI();
  }
  expect(api.previewSourceFilter).toHaveBeenCalledTimes(4);
  expect(api.previewSourceFilter.mock.calls[1]![1]).toEqual(api.previewSourceFilter.mock.calls[0]![1]);
  expect(host.querySelector(".source-filter-counts")?.textContent).toContain("12 shared");
  await act(async () => button("Apply filter").click());
  expect(onApply).toHaveBeenCalledWith(policy);
});

test("counts that cannot be loaded say so in one sentence with one way to try again", async () => {
  api.previewSourceFilter.mockReset().mockRejectedValueOnce(new Error("offline"));
  await mount();
  expect(host.querySelector(".source-filter-count-error")?.textContent).toBe(
    "Counts could not be loaded.Try again",
  );
  expect(button("Apply filter").disabled).toBe(false);
  api.previewSourceFilter.mockImplementation(async (id: string, p: typeof policy) => readyPreview(id, p));
  await act(async () => button("Try again").click());
  await flushUI();
  expect(host.querySelector(".source-filter-counts")?.textContent).toContain("12 shared");
});

test("saved filters remain inspectable and immutable when the authoring gate is off", async () => {
  const onApply = vi.fn(),
    onRemove = vi.fn();
  await mount({ enabled: false, onApply, onRemove });
  expect(host.textContent).toContain(
    "Source filter editing is turned off in Omnesis Lab. This saved filter stays in force and is shown here.",
  );
  expect(host.textContent).not.toContain("Apply filter");
  expect(host.querySelector("input[type=search]")).toBeNull();
  expect(onApply).not.toHaveBeenCalled();
  expect(onRemove).not.toHaveBeenCalled();
});

test("an unsupported saved field is retained and never converted to an editable one-bucket policy", async () => {
  const saved = { ...policy, maxAge: { days: 3 } },
    onApply = vi.fn();
  await mount({ savedPolicy: saved, onApply });
  expect(host.textContent).toContain(
    "This filter uses settings this editor cannot change. It stays in force as saved.",
  );
  expect(host.textContent).not.toContain("Apply filter");
  expect(onApply).not.toHaveBeenCalled();
  expect(saved.maxAge).toEqual({ days: 3 });
});

test("late preview responses cannot replace the decision the owner is reviewing", async () => {
  const old = deferred<unknown>(),
    fresh = deferred<unknown>();
  api.previewSourceFilter
    .mockReset()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise);
  const onApply = vi.fn();
  await mount({ onApply });
  await act(async () => button("Back").click());
  const except = [...host.querySelectorAll<HTMLInputElement>(".source-filter-mode input")][2]!;
  await act(async () => {
    except.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await act(async () => button("Continue").click());
  await act(async () => fresh.resolve(readyPreview(source.id, policy, { visible: 7, hidden: 13 })));
  await act(async () => old.resolve(readyPreview(source.id, policy, { visible: 99, hidden: 1 })));
  await flushUI();
  expect(host.querySelector(".source-filter-counts")?.textContent).toContain("7 shared");
  expect(host.querySelector(".source-filter-counts")?.textContent).not.toContain("99");
  await act(async () => button("Apply filter").click());
  expect(onApply).toHaveBeenCalledWith(
    expect.objectContaining({
      otherwise: "share",
      rules: [{ action: "hide", match: policy.rules[0]!.match }],
    }),
  );
});

test("the header names the filter mode with what it means and the capability as its pill", async () => {
  await mount();
  const context = host.querySelector(".filter-task-context")!;
  const mode = context.querySelector(".access-pill")!;
  expect(mode.textContent).toBe("Share matching content");
  expect(mode.getAttribute("title")).toBe(
    "Only content that matches the criteria in the table below will be shared.",
  );
  expect(context.querySelector(".capability-pill")?.textContent).toBe("Answer");
});

test("each ready field gets its own search, named in the field's words, and people get the typed-address row", async () => {
  await mount();
  expect(
    [...host.querySelectorAll(".filter-builder-searches .source-filter-search")].map(
      (label) => label.textContent,
    ),
  ).toEqual(["Search rooms", "Search people", "Search folders"]);
  expect(host.querySelector(".source-filter-typed > legend")?.textContent).toBe(
    "Add an email or phone number",
  );
  expect(api.getSourceFilterOptions).not.toHaveBeenCalled();
});

test.each([
  [
    { status: "needs-resync", cost: "This reads about 900 messages a day.", text: "Room filters need Fictional to be resynced. Your rooms stay searchable meanwhile. This reads about 900 messages a day." },
    "Room filters need Fictional to be resynced. Your rooms stay searchable meanwhile. This reads about 900 messages a day.",
    true,
  ],
  [
    { status: "collector-behind", devices: [{ id: "dev-one", name: "Studio Mac" }], text: "Update Omnesis on Studio Mac to use these filters." },
    "Update Omnesis on Studio Mac to use these filters.",
    false,
  ],
  [{ status: "gateway-behind", text: "Update this Omnesis gateway to use these filters." }, "Update this Omnesis gateway to use these filters.", false],
  [{ status: "list-pending", text: "Waiting for Fictional to send its list of rooms." }, "Waiting for Fictional to send its list of rooms.", false],
])("a field in state %o shows the gateway's sentence in place of its search", async (state, text, resync) => {
  api.getSourceFilterEditor.mockResolvedValue(editorWith([{ ...roomField, state }, peopleField]));
  await mount();
  const block = host.querySelector<HTMLElement>('.source-filter-field-state[aria-label="Rooms"]')!;
  expect(block.getAttribute("aria-label")).toBe("Rooms");
  expect(block.querySelector(".source-filter-state p")?.textContent).toBe(text);
  expect(block.querySelector("button")?.textContent).toBe(resync ? "Resync Fictional account" : undefined);
  expect(searchOf("rooms")).toBeNull();
  // Preparation hides every new-entry control; the saved restriction remains inspectable.
  expect(searchOf("people")).toBeNull();
  expect(host.querySelector(".compact-filter-table")?.textContent).toContain("Fictional room");
  expect(button("Apply filter").disabled).toBe(true);
  expect(refreshControls()).toEqual([]);
});

test("Resync starts an in-place resync, shows it starting, then the gateway's progress, read again by itself", async () => {
  const needs = {
    status: "needs-resync",
    cost: null,
    text: "Room filters need Fictional to be resynced. Your rooms stay searchable meanwhile.",
  };
  const resyncing = { status: "resyncing", processed: 212, total: 900, text: "Resyncing Fictional: 212 of about 900." };
  const started = deferred<unknown>();
  api.resyncSource.mockReturnValue(started.promise);
  api.getSourceFilterEditor
    .mockReset()
    .mockResolvedValueOnce(editorWith([{ ...roomField, state: needs }]))
    .mockResolvedValueOnce(editorWith([{ ...roomField, state: needs }]))
    .mockResolvedValue(editorWith([{ ...roomField, state: resyncing }], { retryAfterMs: 200 }));
  await mount();
  await act(async () => button("Resync Fictional account").click());
  expect(api.resyncSource).not.toHaveBeenCalled();
  await act(async () => button("Start resync").click());
  expect(api.resyncSource).toHaveBeenCalledWith(source.id, { mode: "in-place" });
  expect(host.querySelector(".source-filter-state p")?.textContent).toBe("Resyncing Fictional account…");
  expect(host.querySelector(".source-filter-state button")).toBeNull();
  await act(async () => started.resolve({ ok: true, mode: "in-place" }));
  await flushUI();
  // The gateway may still say it needs a resync for a moment; the owner's request stays shown.
  expect(host.querySelector(".source-filter-state p")?.textContent).toBe("Resyncing Fictional account…");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5100));
  });
  await flushUI();
  expect(host.querySelector(".source-filter-state p")?.textContent).toBe("Resyncing Fictional: 212 of about 900.");
  const bar = host.querySelector("progress.source-filter-progress")!;
  expect([bar.getAttribute("value"), bar.getAttribute("max")]).toEqual(["212", "900"]);
  const reads = api.getSourceFilterEditor.mock.calls.length;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await flushUI();
  expect(api.getSourceFilterEditor.mock.calls.length).toBeGreaterThan(reads);
}, 10_000);

test("an account's first read shows the gateway's count with indeterminate progress and nothing to press", async () => {
  const reading = {
    status: "resyncing",
    processed: 602,
    total: null,
    text: "Reading the room archive for the first time: 602 rooms so far.",
  };
  api.getSourceFilterEditor
    .mockReset()
    .mockResolvedValue(editorWith([{ ...roomField, state: reading }], { retryAfterMs: 200 }));
  await mount();
  expect(host.querySelector(".source-filter-state p")?.textContent).toBe(
    "Reading the room archive for the first time: 602 rooms so far.",
  );
  expect(host.querySelector("progress.source-filter-progress:not([value])")).not.toBeNull();
  expect(host.querySelector(".source-filter-state button")).toBeNull();
});

test("a resync that cannot start says so and offers the button again", async () => {
  const needs = { status: "needs-resync", cost: null, text: "Room filters need Fictional to be resynced." };
  api.getSourceFilterEditor.mockResolvedValue(editorWith([{ ...roomField, state: needs }]));
  api.resyncSource.mockRejectedValue(Object.assign(new Error("x"), { serverMessage: "Fictional is not connected." }));
  await mount();
  await act(async () => button("Resync Fictional account").click());
  expect(api.resyncSource).not.toHaveBeenCalled();
  await act(async () => button("Start resync").click());
  await flushUI();
  expect(host.querySelector(".source-filter-state [role='alert']")?.textContent).toBe(
    "Fictional is not connected.",
  );
  expect(button("Resync Fictional account")).not.toBeNull();
});

test("the account's resync is one block with the gateway's sentence and one button, and no search for the fields it covers", async () => {
  const needs = (text: string) => ({ status: "needs-resync", cost: null, text });
  api.getSourceFilterEditor.mockResolvedValue(
    editorWith(
      [
        { ...peopleField, state: needs("People filters need Fictional to be resynced.") },
        { ...roomField, state: needs("Room filters need Fictional to be resynced.") },
        folderField,
      ],
      {
        resync: {
          state: "needs-resync",
          fields: ["extra.roomId", "$people"],
          text: "Room and people filters need Fictional to be resynced. Your rooms stay searchable meanwhile.",
        },
      },
    ),
  );
  await mount();
  const blocks = [...host.querySelectorAll<HTMLElement>(".source-filter-field-state")];
  expect(blocks.map((block) => block.getAttribute("aria-label"))).toEqual(["Rooms and people"]);
  expect(blocks[0]!.querySelector(".source-filter-state p")?.textContent).toBe(
    "Room and people filters need Fictional to be resynced. Your rooms stay searchable meanwhile.",
  );
  expect([...blocks[0]!.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "Resync Fictional account",
  ]);
  expect(searchOf("people")).toBeNull();
  expect(searchOf("rooms")).toBeNull();
  expect(host.querySelector(".source-filter-typed")).toBeNull();
  expect(searchOf("folders")).toBeNull();
});

test("a running resync is one progress block; a field it does not cover keeps its own block", async () => {
  const pending = { status: "list-pending", text: "Waiting for Fictional to send its list of folders." };
  api.getSourceFilterEditor.mockResolvedValue(
    editorWith(
      [roomField, peopleField, { ...folderField, state: pending }],
      {
        resync: {
          state: "resyncing",
          fields: ["extra.roomId", "$people"],
          processed: 212,
          total: 900,
          text: "Resyncing Fictional: 212 of about 900.",
        },
      },
    ),
  );
  await mount();
  const blocks = [...host.querySelectorAll<HTMLElement>(".source-filter-field-state")];
  expect(blocks.map((block) => block.getAttribute("aria-label"))).toEqual(["Rooms and people", "Folders"]);
  expect(blocks[0]!.querySelector("p")?.textContent).toBe("Resyncing Fictional: 212 of about 900.");
  const bar = blocks[0]!.querySelector("progress")!;
  expect([bar.getAttribute("value"), bar.getAttribute("max")]).toEqual(["212", "900"]);
  expect(blocks[1]!.textContent).toContain("Waiting for Fictional to send its list of folders.");
  expect(host.querySelectorAll(".filter-builder-searches input[type=search]")).toHaveLength(0);
});

test("a gateway that sends no account resync gives each waiting field its own block", async () => {
  const needs = (text: string) => ({ status: "needs-resync", cost: null, text });
  api.getSourceFilterEditor.mockResolvedValue(
    editorWith([
      { ...peopleField, state: needs("People filters need Fictional to be resynced.") },
      { ...roomField, state: needs("Room filters need Fictional to be resynced.") },
    ]),
  );
  await mount();
  const blocks = [...host.querySelectorAll<HTMLElement>(".source-filter-field-state")];
  expect(blocks.map((block) => block.querySelector(".source-filter-state p")?.textContent)).toEqual([
    "People filters need Fictional to be resynced.",
    "Room filters need Fictional to be resynced.",
  ]);
});

test("an editor that cannot be loaded says so, keeps the saved entries and can be asked again", async () => {
  api.getSourceFilterEditor.mockReset().mockRejectedValueOnce(new Error("offline"));
  await mount();
  expect(host.textContent).toContain("This account’s filters could not be loaded.");
  expect(host.querySelector(".compact-filter-table")?.textContent).toContain("Fictional room");
  api.getSourceFilterEditor.mockResolvedValue(editorWith([roomField]));
  await act(async () => button("Try again").click());
  await flushUI();
  expect(searchOf("rooms")).not.toBeNull();
});

test("a late picker response from another account is aborted and never displayed", async () => {
  const old = deferred<unknown>(),
    fresh = deferred<unknown>();
  api.getSourceFilterOptions
    .mockReset()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(fresh.promise);
  const editor = editorWith([roomField]);
  await act(async () =>
    render(h(SourceFilterPicker, { source, editor, field: roomField, selected: [], onToggle: vi.fn() }), host),
  );
  await waitOptions();
  const other = { ...source, id: "fictional:two" };
  await act(async () =>
    render(h(SourceFilterPicker, { source: other, editor, field: roomField, selected: [], onToggle: vi.fn() }), host),
  );
  await waitOptions();
  const row = (label: string, count: number) => ({ ref: room("shared-native-id"), label, shortLabel: label, count });
  await act(async () => fresh.resolve({ sourceId: other.id, items: [row("Second account room", 2)] }));
  await act(async () => old.resolve({ sourceId: source.id, items: [row("First account room", 99)] }));
  await flushUI();
  expect(host.textContent).toContain("Second account room");
  expect(host.textContent).not.toContain("First account room");
});

test("a typed address is read by the gateway and added in its spelling; a refusal shows the gateway's sentence", async () => {
  const onToggle = vi.fn();
  await act(async () =>
    render(
      h(SourceFilterEditor, {
        source,
        capability: "answer",
        accessLevel: "saved-level",
        savedPolicy: policy,
        enabled: true,
        onApply: vi.fn(),
        onRemove: vi.fn(),
        onClose: vi.fn(),
      }),
      host,
    ),
  );
  await flushUI();
  await act(async () => button("Continue").click());
  await flushUI();
  const input = host.querySelector<HTMLInputElement>("input[aria-label='Value']")!;
  const select = host.querySelector<HTMLSelectElement>("select[aria-label='Type']")!;
  expect([...select.querySelectorAll("option")].map((option) => option.getAttribute("value"))).toEqual([
    "email",
    "phone",
  ]);
  await act(async () => {
    for (const option of select.querySelectorAll("option"))
      option.toggleAttribute("selected", option.getAttribute("value") === "phone");
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  api.checkFilterIdentifier.mockResolvedValueOnce({
    error: "Enter a valid phone number. Include the international country code.",
  });
  await type(input, "+44 (0)7700 900123");
  await act(async () => button("Add").click());
  await flushUI();
  expect(api.checkFilterIdentifier).toHaveBeenLastCalledWith("phone", "+44 (0)7700 900123");
  expect(host.querySelector(".source-filter-exact [role='alert']")?.textContent).toBe(
    "Enter a valid phone number. Include the international country code.",
  );
  api.checkFilterIdentifier.mockResolvedValueOnce({ identifier: { type: "phone", value: "+15550100142" } });
  await type(input, "00 1 (555) 010-0142");
  await act(async () => button("Add").click());
  await flushUI();
  expect(host.querySelector(".source-filter-exact [role='alert']")).toBeNull();
  expect(input.value).toBe("");
  const rows = [...host.querySelectorAll(".compact-filter-table tbody tr")].map((row) => row.textContent);
  expect(rows.some((text) => text?.startsWith("Phone+15550100142"))).toBe(true);
  expect(onToggle).not.toHaveBeenCalled();
});

test("the picker of a tree browses level by level, short names inside, full names in search, empty folders included", async () => {
  const folder = (id: string) => ({ capability: "tree", field: "extra.folder", id });
  api.getSourceFilterOptions.mockImplementation(
    async (id: string, query: { field: string; q?: string; parentId?: string }) => ({
      sourceId: id,
      field: query.field,
      items: query.q
        ? [{ ref: folder("~/work/atlas-api"), label: "~/work/atlas-api", shortLabel: "atlas-api", count: 4 }]
        : query.parentId
          ? [
              { ref: folder("~/work/atlas-api"), label: "~/work/atlas-api", shortLabel: "atlas-api", count: 4, parentId: "~/work", depth: 1 },
              { ref: folder("~/work/empty-drafts"), label: "~/work/empty-drafts", shortLabel: "empty-drafts", count: 0, parentId: "~/work", depth: 1 },
            ]
          : [{ ref: folder("~/work"), label: "~/work", shortLabel: "work", count: 4, hasChildren: true, depth: 0 }],
    }),
  );
  await mount();
  const search = searchOf("folders");
  await act(async () => {
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await waitOptions();
  const picker = search.closest(".source-filter-picker")!;
  expect(picker.querySelector(".source-filter-breadcrumbs")?.textContent).toContain("All folders");
  expect(picker.querySelector(".filter-option-hint")?.textContent).toBe("Includes the folders inside.");
  await act(async () => picker.querySelector<HTMLButtonElement>('button[aria-label="Open work"]')!.click());
  await waitOptions();
  expect(api.getSourceFilterOptions).toHaveBeenLastCalledWith(
    source.id,
    { field: "extra.folder", parentId: "~/work" },
    expect.any(AbortSignal),
  );
  expect([...picker.querySelectorAll(".source-filter-options li label")].map((row) => row.textContent)).toEqual([
    "atlas-api4 matching documents",
    "empty-drafts0 matching documents",
  ]);
  expect(picker.querySelector(".source-filter-select-location span")?.textContent).toBe("Select this folder");
  expect(picker.querySelector(".source-filter-select-location small")?.textContent).toBe("4 matching documents");
  // The hint about what selecting includes sits under the location, above the row it explains.
  expect(
    [...picker.querySelectorAll(".source-filter-results > *")].map((element) => element.className),
  ).toEqual(expect.arrayContaining(["source-filter-breadcrumbs", "filter-option-hint", "source-filter-select-location"]));
  await type(search, "atlas");
  await waitOptions();
  expect(picker.querySelector(".source-filter-options li label")?.textContent).toBe("~/work/atlas-api4 matching documents");
  expect(picker.querySelector(".source-filter-breadcrumbs")).toBeNull();
});

test("a field whose items belong to a device starts at the devices when the account has several", async () => {
  const project = { ...folderField, field: "extra.project", noun: noun("project folder", "project folders"), scope: "device", levels: [noun("project folder", "project folders")], insideText: "Includes the project folders inside." };
  const device = (id: string) => ({ capability: "tree", field: "extra.project", id: "", device: id });
  api.getSourceFilterEditor.mockResolvedValue(
    editorWith([project], { showDeviceLevel: true, devices: [{ id: "dev-one", name: "Studio Mac" }, { id: "dev-two", name: "Travel laptop" }] }),
  );
  api.getSourceFilterOptions.mockImplementation(
    async (id: string, query: { field: string; device?: string; parentId?: string }) => ({
      sourceId: id,
      field: query.field,
      items: query.device
        ? [{ ref: { capability: "tree", field: "extra.project", id: "~", device: query.device }, label: "~", shortLabel: "~", count: 3, depth: 0 }]
        : [
            { ref: device("dev-one"), label: "Studio Mac", shortLabel: "Studio Mac", count: 3, hasChildren: true },
            { ref: device("dev-two"), label: "Travel laptop", shortLabel: "Travel laptop", count: 1, hasChildren: true },
          ],
    }),
  );
  const onApply = vi.fn();
  await mount({ savedPolicy: null, onApply });
  const only = [...host.querySelectorAll<HTMLInputElement>(".source-filter-mode input")][1]!;
  await act(async () => {
    only.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await act(async () => button("Continue").click());
  await flushUI();
  await waitOptions();
  const search = searchOf("project folders");
  await act(async () => {
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await waitOptions();
  const picker = search.closest(".source-filter-picker")!;
  expect(api.getSourceFilterOptions).toHaveBeenLastCalledWith(source.id, { field: "extra.project" }, expect.any(AbortSignal));
  expect(picker.querySelector(".source-filter-breadcrumbs")?.textContent).toContain("All devices");
  const travel = [...picker.querySelectorAll<HTMLInputElement>(".source-filter-options input")][1]!;
  await act(async () => {
    travel.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await act(async () => picker.querySelector<HTMLButtonElement>('button[aria-label="Open Studio Mac"]')!.click());
  await waitOptions();
  expect(api.getSourceFilterOptions).toHaveBeenLastCalledWith(
    source.id,
    { field: "extra.project", device: "dev-one" },
    expect.any(AbortSignal),
  );
  expect(picker.querySelector(".source-filter-select-location span")?.textContent).toBe("Select this device");
  await flushUI();
  await act(async () => button("Apply filter").click());
  expect(onApply.mock.calls[0]![0].rules[0].match).toEqual([device("dev-two")]);
  expect([...host.querySelectorAll(".compact-filter-kind")].map((cell) => cell.textContent)).toEqual(["Device"]);
});

test("a tree whose levels have their own names says which level a saved entry and the location are at", async () => {
  const repoField = {
    ...folderField,
    field: "extra.repository",
    noun: noun("repository", "repositories"),
    levels: [noun("owner", "owners"), noun("repository", "repositories")],
    insideText: "Includes the repositories inside.",
  };
  const repo = (id: string) => ({ capability: "tree", field: "extra.repository", id });
  api.getSourceFilterEditor.mockResolvedValue(editorWith([repoField]));
  api.getSourceFilterOptions.mockImplementation(
    async (id: string, query: { field: string; parentId?: string }) => ({
      sourceId: id,
      field: query.field,
      items: query.parentId
        ? [{ ref: repo("repo:1"), label: "northstar-labs/atlas-api", shortLabel: "atlas-api", count: 2, parentId: "owner:1", depth: 1 }]
        : [{ ref: repo("owner:1"), label: "northstar-labs", shortLabel: "northstar-labs", count: 5, hasChildren: true, depth: 0 }],
    }),
  );
  api.previewSourceFilter.mockImplementation(async (id: string, p: typeof policy) => ({
    ...readyPreview(id, p),
    items: [{ ref: repo("owner:1"), label: "northstar-labs", count: 5, depth: 0 }],
  }));
  await mount({ savedPolicy: { ...policy, rules: [{ action: "share", match: [repo("owner:1")] }] } });
  await waitOptions();
  // The saved owner is named by the level the preview gives it.
  expect([...host.querySelectorAll(".compact-filter-kind")].map((cell) => cell.textContent)).toEqual(["Owner"]);
  const search = searchOf("repositories");
  // A search reaches every level, so it names each, from the deepest up.
  expect(search.closest("label")?.textContent).toBe("Search repositories and owners");
  await act(async () => {
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await waitOptions();
  const picker = search.closest(".source-filter-picker")!;
  expect(picker.querySelector(".source-filter-breadcrumbs")?.textContent).toContain("All owners");
  expect(picker.querySelector(".source-filter-options small")?.textContent).toBe("5 matching documents");
  await act(async () => picker.querySelector<HTMLButtonElement>('button[aria-label="Open northstar-labs"]')!.click());
  await waitOptions();
  expect(picker.querySelector(".source-filter-select-location span")?.textContent).toBe("Select this owner");
  expect(picker.querySelector(".source-filter-options small")?.textContent).toBe("2 matching documents");
  expect(picker.querySelector(".source-filter-options li label span")?.textContent).toBe("atlas-api");
});

test("search results overlay the selected table and Escape dismisses search before the modal", async () => {
  const onClose = vi.fn();
  await mount({ onClose });
  const [first, second] = [
    ...host.querySelectorAll<HTMLInputElement>(".filter-builder-searches input[type=search]"),
  ];
  await type(first!, "room");
  await waitOptions();
  expect(first!.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelectorAll(".source-filter-results:not([hidden])")).toHaveLength(1);
  const escape = new window.Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperty(escape, "key", { value: "Escape" });
  await act(async () => {
    first!.closest(".source-filter-picker")!.dispatchEvent(escape);
  });
  expect(first!.getAttribute("aria-expanded")).toBe("false");
  expect(onClose).not.toHaveBeenCalled();
  await type(second!, "person");
  expect(second!.getAttribute("aria-expanded")).toBe("true");
  await act(async () => {
    document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  });
  expect(second!.getAttribute("aria-expanded")).toBe("false");
  expect(onClose).not.toHaveBeenCalled();
});

test("changing the source closes the child draft without previewing the old policy for the new account", async () => {
  const onClose = vi.fn(),
    onApply = vi.fn();
  await mount({ onClose, onApply });
  api.previewSourceFilter.mockClear();
  await act(async () =>
    render(
      h(SourceFilterEditor, {
        source: { ...source, id: "fictional:other" },
        capability: "answer",
        accessLevel: "saved-level",
        savedPolicy: policy,
        enabled: true,
        onApply,
        onRemove: vi.fn(),
        onClose,
      }),
      host,
    ),
  );
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(api.previewSourceFilter).not.toHaveBeenCalled();
  expect(onApply).not.toHaveBeenCalled();
});

test("a saved name not yet resolved reads as loading until the preview names it", async () => {
  const response = deferred<unknown>();
  const ref = { capability: "membership", field: "extra.labelIds", id: "unresolved-label-47" };
  api.getSourceFilterEditor.mockResolvedValue(
    editorWith([{ ...roomField, field: "extra.labelIds", noun: noun("label", "labels") }]),
  );
  api.previewSourceFilter.mockReturnValue(response.promise);
  await mount({ savedPolicy: { ...policy, rules: [{ action: "share", match: [ref] }] } });
  expect(host.textContent).toContain("Counting…");
  expect(host.textContent).toContain("Saved label selection");
  expect(host.textContent).toContain("Loading name");
  await act(async () =>
    response.resolve({ ...readyPreview(source.id, policy), items: [{ ref, label: "Resolved label", count: 4 }] }),
  );
  await flushUI();
  expect(host.textContent).toContain("Resolved label");
});

test("saved rule summaries keep missing entries without showing their opaque ids", async () => {
  const ref = room("opaque-summary-room-88");
  const saved = { ...policy, rules: [{ action: "share", match: [ref] }] };
  api.previewSourceFilter.mockResolvedValue({
    ...readyPreview(source.id, saved),
    items: [{ ref, label: ref.id, missing: true, count: 0 }],
  });
  await act(async () => render(answerSummary(saved), host));
  await flushUI();
  await waitOptions();
  expect(host.textContent).toContain("Saved selection");
  // With no reason from the gateway, the entry only says its name is not known.
  expect(host.textContent).toContain("Name unavailable");
  expect(host.textContent).not.toContain("No longer in this account");
  expect(host.textContent).not.toContain(ref.id);
});

test("an unfiltered account opens as All content and continuing cannot imply a new restriction", async () => {
  const onApply = vi.fn(),
    onRemove = vi.fn(),
    onClose = vi.fn();
  await mount({ savedPolicy: null, onApply, onRemove, onClose });
  const all = [...host.querySelectorAll<HTMLLabelElement>(".source-filter-mode label")].find((row) =>
    row.textContent?.includes("All content"),
  )!;
  expect(all.querySelector<HTMLInputElement>("input")!.hasAttribute("checked")).toBe(true);
  expect(api.previewSourceFilter).not.toHaveBeenCalled();
  await act(async () => button("Done").click());
  expect(onClose).toHaveBeenCalled();
  expect(onApply).not.toHaveBeenCalled();
  expect(onRemove).not.toHaveBeenCalled();
});

test("an account that is no longer connected lists its saved entries by name, counts nothing, and applies a removal", async () => {
  const kept = room("kept-room");
  const saved = { ...policy, rules: [{ action: "share", match: [...policy.rules[0]!.match, kept] }] };
  const onApply = vi.fn();
  api.getSourceFilterEditor.mockResolvedValue(goneEditor());
  await mount({ source: { id: source.id, displayName: "Fictional", available: false }, savedPolicy: saved, onApply });
  expect(host.querySelector(".source-filter-notice")?.textContent).toBe(GONE_TEXT);
  // The gateway's notice stands for every field; no field explains itself again.
  expect(host.querySelector(".source-filter-field-state")).toBeNull();
  expect(host.querySelector("input[type=search]")).toBeNull();
  const removals = () => [...host.querySelectorAll<HTMLButtonElement>(".compact-filter-remove")];
  expect(removals()).toHaveLength(2);
  expect(host.textContent).not.toContain("Counts could not be loaded");
  expect(button("Apply filter").disabled).toBe(true);
  await act(async () => removals()[0]!.click());
  expect(button("Apply filter").disabled).toBe(false);
  await act(async () => button("Apply filter").click());
  expect(onApply).toHaveBeenCalledWith({ ...saved, rules: [{ action: "share", match: [kept] }] });
  // Its saved entries keep the names the gateway last knew; no count is shown.
  expect(host.querySelector(".source-filter-counts")).toBeNull();
  expect([...host.querySelectorAll("tbody .compact-filter-count")].map((cell) => cell.textContent)).toEqual(["—"]);
});

test("an account the gateway reports gone is edited like one the overview reports gone", async () => {
  api.getSourceFilterEditor.mockResolvedValue(goneEditor());
  await mount();
  expect(host.querySelector(".source-filter-notice")?.textContent).toBe(GONE_TEXT);
  expect(host.querySelector("input[type=search]")).toBeNull();
  expect(host.querySelector(".source-filter-counts")).toBeNull();
});

test("an account whose fields cannot be offered shows the gateway's reason instead of pickers", async () => {
  const reason = "Update Omnesis on Studio Mac to use filters on this account.";
  api.getSourceFilterEditor.mockResolvedValue(
    editorWith([], { profile: "collector-behind", profileText: reason }),
  );
  await mount();
  expect(host.querySelector(".source-filter-notice")?.textContent).toBe(reason);
  expect(host.querySelector("input[type=search]")).toBeNull();
});

test("removing every saved filter of an account that is no longer connected leaves nothing to apply", async () => {
  await mount({ source: { id: source.id, displayName: "Fictional", available: false } });
  await act(async () => host.querySelector<HTMLButtonElement>(".compact-filter-remove")!.click());
  expect(button("Apply filter").disabled).toBe(true);
});

test("a new Direct capability starts with Answer filters rebound to its own draft audience and zero revision", async () => {
  const answer = {
    capability: "answer",
    sources: { mode: "allowlist", sourceIds: [source.id] },
    filterRevision: 0,
    scopePolicies: [{ ...policy, audience: { accessLevel: "new", capability: "answer" } }],
  };
  const onChange = vi.fn();
  await act(async () =>
    render(
      h(CapabilityPicker, {
        value: { answer },
        onChange,
        linkDirect: true,
        sourceFiltersEnabled: true,
      }),
      host,
    ),
  );
  const direct = [...host.querySelectorAll("label")]
    .find((label) => label.querySelector("strong")?.textContent === "Direct")!
    .querySelector("input") as HTMLInputElement;
  direct.checked = true;
  await act(async () => {
    direct.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  const next = onChange.mock.lastCall![0];
  expect(next.answer).toBe(answer);
  expect(next.direct).toMatchObject({
    filterRevision: 0,
    scopePolicies: [{ audience: { accessLevel: "new", capability: "direct" } }],
  });
  expect(next.direct.scopePolicies[0]).not.toBe(answer.scopePolicies[0]);
});

test("unlinking a new Direct draft before enabling it keeps Answer filters independent", async () => {
  const answer = {
    capability: "answer",
    sources: { mode: "all", sourceIds: [] },
    scopePolicies: [policy],
  };
  const onChange = vi.fn();
  await act(async () =>
    render(
      h(CapabilityPicker, {
        value: { answer },
        onChange,
        linkDirect: false,
      }),
      host,
    ),
  );
  const direct = [...host.querySelectorAll("label")]
    .find((label) => label.querySelector("strong")?.textContent === "Direct")!
    .querySelector("input") as HTMLInputElement;
  direct.checked = true;
  await act(async () => {
    direct.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  expect(onChange.mock.lastCall![0].direct.scopePolicies).toBeUndefined();
  expect(onChange.mock.lastCall![0].answer.scopePolicies).toEqual([policy]);
});

test.each([false, null, undefined])(
  "new Direct never copies filtered Answer while authoring is %s",
  async (sourceFiltersEnabled) => {
    const answer = {
      capability: "answer",
      sources: { mode: "all", sourceIds: [] },
      scopePolicies: [policy],
    };
    const onChange = vi.fn();
    await act(async () =>
      render(
        h(CapabilityPicker, { value: { answer }, onChange, linkDirect: true, sourceFiltersEnabled }),
        host,
      ),
    );
    const input = [...host.querySelectorAll("label")]
      .find((label) => label.querySelector("strong")?.textContent === "Direct")!
      .querySelector("input") as HTMLInputElement;
    await act(async () => {
      input.checked = true;
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(onChange.mock.lastCall![0].answer).toBe(answer);
    expect(onChange.mock.lastCall![0].direct.scopePolicies ?? []).toEqual([]);
  },
);

test("removing and restoring a capability preserves its own filtered draft without copying its sibling", async () => {
  const answer = {
    capability: "answer",
    sources: { mode: "all", sourceIds: [] },
    scopePolicies: [],
  };
  const direct = {
    capability: "direct",
    sources: { mode: "all", sourceIds: [] },
    filterRevision: 4,
    scopePolicies: [{ ...policy, audience: { accessLevel: "new", capability: "direct" } }],
  };
  const onChange = vi.fn();
  let value = { answer, direct };
  const mountPicker = () =>
    render(h(CapabilityPicker, { value, onChange, linkDirect: true, sourceFiltersEnabled: true }), host);
  await act(async () => mountPicker());
  const input = () =>
    [...host.querySelectorAll("label")]
      .find((label) => label.querySelector("strong")?.textContent === "Direct")!
      .querySelector("input") as HTMLInputElement;
  await act(async () => {
    input().checked = false;
    input().dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  expect(onChange.mock.lastCall![0].direct).toBeUndefined();
  value = onChange.mock.lastCall![0];
  await act(async () => mountPicker());
  await act(async () => {
    input().checked = true;
    input().dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  expect(onChange.mock.lastCall![0].direct).toBe(direct);
});


test("rows still being counted are counted again without losing the pages already loaded", async () => {
  const item = (id: string, count: number | null) => ({
    ref: room(id),
    label: id,
    shortLabel: id,
    count,
  });
  let counted = false;
  api.getSourceFilterOptions.mockImplementation(
    async (id: string, query: { field: string; cursor?: string }) =>
      query.cursor === "page-2"
        ? {
            sourceId: id,
            field: query.field,
            items: [item("second-page-room", counted ? 7 : null)],
            ...(counted ? {} : { retryAfterMs: 60 }),
          }
        : { sourceId: id, field: query.field, items: [item("first-page-room", 3)], nextCursor: "page-2" },
  );
  await mount();
  const search = searchOf("rooms");
  await act(async () => {
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await waitOptions();
  const picker = search.closest(".source-filter-picker")!;
  await act(async () => button("Load more").click());
  await flushUI();
  const rows = () =>
    [...picker.querySelectorAll(".source-filter-options li")].map((row) => row.textContent?.trim());
  expect(rows()).toEqual(["first-page-room3 matching documents", "second-page-room"]);
  counted = true;
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  await flushUI();
  expect(rows()).toEqual(["first-page-room3 matching documents", "second-page-room7 matching documents"]);
  expect(picker.querySelector(".source-filter-spinner")).toBeNull();
});

test("a known person's row shows the addresses they are matched by while pointed at or focused; other rows show none", async () => {
  const person = {
    capability: "person",
    label: "Maya Reeves",
    identifiers: [
      { type: "email", value: "maya@example.com" },
      { type: "email", value: "m.reeves@example.org" },
    ],
  };
  const typed = {
    capability: "person",
    label: "jamie@example.io",
    identifiers: [{ type: "email", value: "jamie@example.io" }],
  };
  api.getSourceFilterOptions.mockReset().mockResolvedValue({
    sourceId: source.id,
    items: [
      { ref: person, label: "Maya Reeves", shortLabel: "Maya Reeves", count: 0, personId: "p1" },
      { ref: typed, label: "jamie@example.io", shortLabel: "jamie@example.io", count: 0 },
    ],
  });
  await act(async () =>
    render(
      h(SourceFilterPicker, { source, editor: editorWith([peopleField]), field: peopleField, selected: [], onToggle: vi.fn() }),
      host,
    ),
  );
  await waitOptions();
  await flushUI();
  const [known, address] = [...host.querySelectorAll(".source-filter-options li")] as HTMLElement[];
  for (const row of [known, address])
    row.getBoundingClientRect = () => ({ top: 10, bottom: 42, left: 24, right: 424 }) as DOMRect;
  const card = () => host.querySelector(".source-filter-person-card");
  expect(card()).toBeNull();

  await act(async () => void known.dispatchEvent(new window.Event("mouseenter")));
  expect(card()?.getAttribute("role")).toBe("tooltip");
  expect(card()?.querySelector("strong")?.textContent).toBe("Maya Reeves");
  expect(card()?.textContent).toContain("Matched by any of these 2 addresses");
  expect([...card()!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
    "maya@example.com",
    "m.reeves@example.org",
  ]);
  expect(known.querySelector("input")?.getAttribute("aria-describedby")).toBe(card()?.id);
  await act(async () => void known.dispatchEvent(new window.Event("mouseleave")));
  expect(card()).toBeNull();

  await act(async () => void known.dispatchEvent(new window.Event("focusin", { bubbles: true })));
  expect(card()?.textContent).toContain("maya@example.com");
  await act(async () => void known.dispatchEvent(new window.Event("focusout", { bubbles: true })));
  expect(card()).toBeNull();

  // Beside the list where the window has room, so no other row is covered; else under or above the row.
  const row = { top: 10, bottom: 42, left: 24, right: 424 };
  expect(personCardPlacement(row, { width: 1280, height: 720 })).toEqual({ left: 432, top: 10 });
  expect(personCardPlacement({ ...row, top: 600, bottom: 632 }, { width: 1280, height: 720 })).toEqual({ left: 432, bottom: 88 });
  expect(personCardPlacement(row, { width: 440, height: 720 })).toEqual({ left: 24, top: 46 });
  expect(personCardPlacement({ ...row, top: 600, bottom: 632 }, { width: 440, height: 720 })).toEqual({ left: 24, bottom: 124 });

  // An address typed by hand is its own row label, so it has nothing more to show.
  await act(async () => void address.dispatchEvent(new window.Event("mouseenter")));
  expect(card()).toBeNull();
});


test("manual identifiers follow the source’s declared default kind", async () => {
  await act(async () => render(h(ExactIdentifierInput, { types: ["phone", "email"], onToggle: vi.fn() }), host));
  expect(host.querySelector("input")?.getAttribute("placeholder")).toBe("+15550100123");
  expect(host.textContent).toContain("Only this exact value is matched.");
});

test("picker results keep explicit checkbox labels and standalone folder paths", async () => {
  api.getSourceFilterOptions.mockResolvedValue({ sourceId: source.id, items: [{
    ref: { capability: "tree", field: folderField.field, id: "archive" },
    label: "Archive", shortLabel: "Archive", path: ["My files", "Project Orion", "Archive"], count: 3,
  }] });
  await act(async () => render(h(SourceFilterPicker, { source, editor: editorWith([folderField]), field: folderField, selected: [], onToggle: vi.fn() }), host));
  const search = host.querySelector("input[type=search]") as HTMLInputElement;
  await act(async () => { search.value = "Archive"; search.dispatchEvent(new window.Event("input", { bubbles: true })); });
  await waitOptions();
  expect(host.querySelector("input[type=checkbox]")?.getAttribute("aria-label")).toBe("My files / Project Orion / Archive");
  expect(host.querySelector(".filter-option-path")?.textContent).toBe("My files / Project Orion");
});

test("the owner can inspect unchecked items with their reasons and load the next page", async () => {
  api.getUncheckedFilterRecords.mockReset()
    .mockResolvedValueOnce({ sourceId: source.id, items: [{ id: "old-note", title: "Quarterly notes", reason: "older" }], nextCursor: "next-page" })
    .mockResolvedValueOnce({ sourceId: source.id, items: [{ id: "missing-note", title: "Garden checklist", reason: "unknown" }] });
  await mount();
  await act(async () => button("Inspect hidden items").click());
  await flushUI();
  expect(host.textContent).toContain("Quarterly notes");
  expect(host.textContent).toContain("Outdated filter details");
  expect(host.querySelector('a[href="/portal/doc/old-note"]')).not.toBeNull();
  await act(async () => button("Show more items").click());
  await flushUI();
  expect(host.textContent).toContain("Garden checklist");
  expect(host.textContent).toContain("Missing filter details");
  expect(api.getUncheckedFilterRecords.mock.calls[1]![2]).toEqual({ after: "next-page" });
  await act(async () => button("Close hidden items").click());
  expect(host.querySelector(".source-filter-unchecked-records")).toBeNull();
});


test("picking an equivalent group expands explicitly; an old single-id selection stays partial until picked", async () => {
  const root = room("phone-chat");
  const alias = room("opaque-chat");
  const toggle = vi.fn();
  api.getSourceFilterOptions.mockResolvedValue({ sourceId: source.id, items: [{
    ref: root, relatedRefs: [alias], label: "Maya Reeves", shortLabel: "Maya Reeves", count: 2,
  }] });
  await act(async () => render(h(SourceFilterPicker, { source, editor: editorWith([roomField]), field: roomField, selected: [root], onToggle: toggle }), host));
  await waitOptions();
  const checkbox = host.querySelector("input[type=checkbox]") as HTMLInputElement;
  expect(checkbox.getAttribute("aria-checked")).toBe("mixed");
  expect(toggle).not.toHaveBeenCalled();
  await act(async () => { checkbox.dispatchEvent(new window.Event("change", { bubbles: true })); });
  expect(toggle.mock.calls.map(([ref]) => ref)).toEqual([alias]);
});


test("unchecked inspection reports a failed load and retries without changing the filter", async () => {
  api.getUncheckedFilterRecords.mockReset()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ sourceId: source.id, items: [{ id: "recovered-note", title: "Garden checklist", reason: "unknown" }] });
  const onApply = vi.fn();
  await mount({ onApply });
  await act(async () => button("Inspect hidden items").click());
  await flushUI();
  expect(host.querySelector(".source-filter-unchecked-records [role=alert]")).not.toBeNull();
  await act(async () => button("Try again").click());
  await flushUI();
  expect(host.textContent).toContain("Garden checklist");
  expect(onApply).not.toHaveBeenCalled();
});


test("picker counts continue polling through several pending replies before displaying real counts", async () => {
  let attempts = 0;
  api.getSourceFilterOptions.mockImplementation(async () => {
    attempts++;
    return { sourceId: source.id, items: [{ ref: room("waiting"), label: "Workshop", shortLabel: "Workshop", count: attempts < 4 ? null : 7 }], ...(attempts < 4 ? { retryAfterMs: 25 } : {}) };
  });
  await act(async () => render(h(SourceFilterPicker, { source, editor: editorWith([roomField]), field: roomField, selected: [], onToggle: vi.fn() }), host));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
  await flushUI();
  // Each async render arms the next timer; allow all four cycles to settle.
  for (let i = 0; i < 4 && attempts < 4; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  }
  expect(attempts).toBeGreaterThanOrEqual(4);
  expect(host.textContent).toContain("7 matching documents");
  expect(host.querySelector(".source-filter-spinner")).toBeNull();
});


test("a retained invalid identifier remains removable and shows a repair warning", async () => {
  const legacyRef = { capability: "person", label: "Legacy contact", identifiers: [{ type: "email", value: "%20legacy@example.org" }] };
  const validRef = { capability: "person", label: "hidden@example.org", identifiers: [{ type: "email", value: "hidden@example.org" }] };
  const saved = { ...policy, rules: [{ action: "hide", match: [legacyRef, validRef] }], otherwise: "share" };
  api.previewSourceFilter.mockImplementation(async (id: string, draft: typeof saved) => ({
    ...readyPreview(id, policy), needsRepair: draft.rules[0].match.some((ref) => ref.identifiers[0]?.value === "%20legacy@example.org"),
    visible: 0, hidden: 20, unmatched: 20,
    items: draft.rules[0].match.map((ref) => ({ ref, label: ref.label, count: 0, ...(ref.identifiers[0]?.value === "%20legacy@example.org" ? { unreadableIdentifiers: ["%20legacy@example.org"] } : {}) })),
  }));
  const onApply = vi.fn();
  await mount({ savedPolicy: saved, onApply });
  expect(host.textContent).toContain("Legacy contact");
  expect(host.textContent).toContain("Cannot check saved identifier: %20legacy@example.org");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Remove or replace its invalid identifiers.");
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove Legacy contact"]');
  expect(remove).not.toBeNull();
  await act(async () => remove!.click());
  await flushUI();
  expect(host.textContent).not.toContain("Legacy contact");
  expect(host.textContent).not.toContain("Remove or replace its invalid identifiers.");
  await act(async () => button("Apply filter").click());
  expect(onApply.mock.calls[0]?.[0].rules[0].match).toEqual([validRef]);
});

test("a new restriction waits at the mode choice until every field is ready", async () => {
  const needs = { status: "needs-resync", text: "Resync rooms to use filters." };
  api.getSourceFilterEditor.mockResolvedValueOnce(editorWith([{ ...roomField, state: needs }, peopleField]))
    .mockResolvedValue(editorWith([roomField, peopleField]));
  await mount({ savedPolicy: null });
  expect(host.querySelectorAll(".source-filter-mode input")).toHaveLength(1);
  expect(host.textContent).toContain("hours or days");
  expect(host.querySelector(".filter-builder-stage")).toBeNull();
  await act(async () => button("Resync Fictional account").click());
  expect(api.resyncSource).not.toHaveBeenCalled();
  const start = button("Start resync");
  await act(async () => { start.click(); start.click(); });
  await flushUI();
  expect(api.resyncSource.mock.calls).toEqual([[source.id, {mode:"in-place"}]]);
  expect(host.querySelectorAll(".source-filter-mode input")).toHaveLength(3);
  expect(host.querySelector(".filter-preparation")).toBeNull();
  expect(api.getSourceFilterOptions).not.toHaveBeenCalled();
});

test("reopening during a resync hides cached actions and restores progress without restarting", async () => {
  const pending = deferred<unknown>();
  api.getSourceFilterEditor.mockResolvedValueOnce(editorWith([roomField])).mockReturnValueOnce(pending.promise);
  await mount({ savedPolicy: null });
  expect(host.querySelectorAll(".source-filter-mode input")).toHaveLength(3);
  act(() => render(null, host));
  await mount({ savedPolicy: null });
  expect(host.querySelectorAll(".source-filter-mode input")).toHaveLength(1);
  await act(async () => pending.resolve(editorWith([{ ...roomField, state: {
    status: "resyncing", processed: 75, total: 300, text: "Reading rooms."
  } }])));
  await flushUI();
  expect(host.querySelector("progress")?.getAttribute("value")).toBe("75");
  expect(host.querySelector(".source-filter-state button")).toBeNull();
  expect(host.querySelectorAll(".source-filter-mode input")).toHaveLength(1);
  expect(api.resyncSource).not.toHaveBeenCalled();
});
