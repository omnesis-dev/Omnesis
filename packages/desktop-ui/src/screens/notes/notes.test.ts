// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { StubLibrary, readyState, refusal, type StubRequest } from "../../testing/library-stub.js";
import { isUnderWay, utcOffset } from "./notes-model.js";
import { noteTitle } from "./notes.js";
import {
  fetchTitle,
  hasAnnotation,
  sharedLink,
  sharedProgress,
  type SharedItem,
} from "./shared-items.js";
import type { App } from "../../app/app.js";

const note = (id: string, extra: object = {}) => ({
  id,
  day: "2026-03-01",
  capturedAt: "2026-03-01T09:00:00Z",
  receivedAt: "2026-03-01T09:00:00Z",
  text: `Note ${id}`,
  surface: "portal",
  agent: { state: "done", receipt: { text: "Added to your shopping list." } },
  ...extra,
});
const page = (entries: unknown[], next?: string) => ({
  entries,
  pageInfo: { hasMore: next !== undefined, ...(next ? { nextCursor: next } : {}) },
});

let library: StubLibrary;
let opened: App | undefined;
let folder: string;

beforeEach(() => {
  library = new StubLibrary();
  library.on("GET", "/notes/history", page([]));
  library.on("GET", "/status", { dictation: { active: true } });
  library.on("POST", "/notes", ({ body }: StubRequest) => note("saved", body as object));
  folder = mkdtempSync(join(tmpdir(), "omnesis-notes-"));
});

afterEach(async () => {
  await opened?.close();
  opened = undefined;
  vi.useRealTimers();
  library.restore();
  rmSync(folder, { recursive: true });
});

async function open(
  ids: { deviceId?: string; collectorDeviceId?: string | undefined } = {
    collectorDeviceId: "here",
  },
): Promise<{ app: App; ui: TestApplication }> {
  const harness = await openTestApp(
    { ...readyState, connection: { ...readyState.connection!, ...ids } },
    { timeZone: "Asia/Kolkata" },
  );
  opened = harness.app;
  harness.app.show("notes");
  await harness.ui.settle();
  return harness;
}

const textOf = (ui: TestApplication, id: string): string =>
  (ui.get(`notes-note-${id}`).props.subtitleSpans as { text: string }[])
    .map((span) => span.text)
    .join("");

describe("writing a note", () => {
  it("saves it with when and where it was written", async () => {
    const { ui } = await open();
    expect(ui.get("notes-none").props.title).toBe("No notes yet");
    expect(ui.get("notes-save").props.disabled).toBe(true);
    await ui.act("notes-composer", "change", "  The spare key is in the drawer ");
    library.on("GET", "/notes/history", page([note("n1", { surface: "linux-app" })]));
    await ui.act("notes-save");
    expect(library.to("POST", "/notes")[0]!.body).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      text: "The spare key is in the drawer",
      capturedTimeZoneId: "Asia/Kolkata",
      capturedUtcOffsetSeconds: 19_800,
      surface: "linux-app",
      deviceId: "here",
    });
    expect(ui.get("notes-composer").props.value).toBe("");
    expect(ui.get("notes-saved").props.text).toBe("Saved");
    expect(ui.find("notes-note-n1")).toBeDefined();
  });

  it("keeps the draft after a failure and sends the same note again", async () => {
    library.on("POST", "/notes", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    await ui.act("notes-composer", "change", "Call the plumber");
    await ui.act("notes-save");
    expect(ui.get("notes-save-failed").props.text).toBe("Your note was not saved. Try again.");
    expect(ui.all().map(({ props }) => props.icon)).toContainEqual(
      expect.objectContaining({ symbol: "error" }),
    );
    expect(ui.get("notes-save").props.title).toMatch(/^Try/);
    library.on("POST", "/notes", ({ body }: StubRequest) => note("saved", body as object));
    await ui.act("notes-save");
    const [first, second] = library.to("POST", "/notes");
    expect(second!.body).toEqual(first!.body);
    expect(ui.get("notes-composer").props.value).toBe("");
  });

  it("does not lose a note that may not have arrived when the owner writes another", async () => {
    library.on("POST", "/notes", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    await ui.act("notes-composer", "change", "Call the plumber");
    await ui.act("notes-save");
    await ui.act("notes-composer", "change", "Buy paint");
    expect(ui.get("notes-previous").props.subtitle).toBe("Call the plumber");
    expect(ui.all().filter(({ name }) => name === "notes-save-failed")).toHaveLength(1);
    expect(ui.get("notes-save").props.disabled).toBe(true);
    library.on("POST", "/notes", ({ body }: StubRequest) => note("saved", body as object));
    await ui.act("notes-retry-previous");
    expect(library.to("POST", "/notes")[1]!.body).toMatchObject({ text: "Call the plumber" });
    await ui.act("notes-save");
    expect(library.to("POST", "/notes")[2]!.body).toMatchObject({ text: "Buy paint" });
  });

  it("discards the earlier note only after a confirmation", async () => {
    library.on("POST", "/notes", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    await ui.act("notes-composer", "change", "Call the plumber");
    await ui.act("notes-save");
    await ui.act("notes-composer", "change", "Buy paint");
    await ui.act("notes-discard-previous");
    await ui.act("notes-confirm-discard", "choose", "cancel");
    expect(ui.find("notes-previous")).toBeDefined();
    await ui.act("notes-discard-previous");
    await ui.act("notes-confirm-discard", "choose", "confirm");
    expect(ui.find("notes-previous")).toBeUndefined();
    expect(ui.get("notes-save").props.disabled).toBe(false);
  });

  it("keeps the draft while the owner looks elsewhere", async () => {
    const { app, ui } = await open();
    await ui.act("notes-composer", "change", "Half a thought");
    app.show("search");
    app.show("notes");
    await ui.settle();
    expect(ui.get("notes-composer").props.value).toBe("Half a thought");
  });

  it("refuses a note that is too long before sending it", async () => {
    const { ui } = await open();
    await ui.act("notes-composer", "change", "a".repeat(8193));
    expect(ui.get("notes-composer").props.error).toContain("8,192 characters");
    expect(ui.get("notes-save").props.disabled).toBe(true);
  });
});

describe("speaking a note", () => {
  /** The recording is read from disk, which takes longer than a turn. */
  async function sent(ui: TestApplication, times = 1): Promise<void> {
    await vi.waitFor(() => expect(library.to("POST", "/notes/voice")).toHaveLength(times));
    await ui.settle();
  }

  const recorded = (ui: TestApplication): string => {
    const path = join(folder, "note.wav");
    writeFileSync(path, "sound");
    ui.results.set("stopRecording", [path]);
    return path;
  };

  it("records, shows that it hears the owner, and sends the recording", async () => {
    library.on("POST", "/notes/voice", { id: "v1", transcription: "pending" });
    const { ui } = await open();
    const path = recorded(ui);
    await ui.act("notes-dictate");
    expect(ui.get("notes-recording").props.title).toBe("Recording 0:00");
    ui.runtime.receive({ type: "app", name: "recordingLevel", value: 0.5 });
    await ui.settle();
    expect(ui.all().find((node) => node.kind === "progress")!.props.value).toBe(0.5);
    library.on("GET", "/notes/history", page([note("v1", { transcription: "pending" })]));
    await ui.act("notes-recording-save");
    await sent(ui);
    const [request] = library.to("POST", "/notes/voice");
    const body = Buffer.from(request!.body as Uint8Array).toString();
    expect(request!.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    const form = await new Response(body, { headers: request!.headers }).formData();
    expect(JSON.parse(form.get("note") as string)).toMatchObject({
      surface: "linux-app",
      language: "en-GB",
      capturedUtcOffsetSeconds: 19_800,
    });
    expect(await (form.get("audio") as File).text()).toBe("sound");
    await vi.waitFor(() => expect(existsSync(path)).toBe(false));
    expect(ui.get("notes-note-v1").props).toMatchObject({
      title: "Voice note",
      status: { kind: "working", label: "Transcribing" },
    });
  });

  it("throws a recording away when asked", async () => {
    const { ui } = await open();
    await ui.act("notes-dictate");
    await ui.act("notes-recording-discard");
    expect(ui.calls).toContainEqual({ method: "stopRecording", params: { discard: true } });
    expect(library.to("POST", "/notes/voice")).toHaveLength(0);
    expect(ui.find("notes-composer")).toBeDefined();
  });

  it("turns the microphone off when the owner leaves, and keeps what they said", async () => {
    library.on("POST", "/notes/voice", { id: "v1" });
    const { app, ui } = await open();
    recorded(ui);
    await ui.act("notes-dictate");
    app.show("search");
    await ui.settle();
    expect(ui.calls).toContainEqual({ method: "stopRecording", params: { discard: false } });
    expect(library.to("POST", "/notes/voice")).toHaveLength(0);
    app.show("notes");
    await ui.settle();
    expect(ui.get("notes-previous").props.title).toBe("Your recording is not saved yet");
    await ui.act("notes-retry-previous");
    await sent(ui);
    expect(ui.find("notes-previous")).toBeUndefined();
  });

  it("keeps a recording the library could not take, under the same identity", async () => {
    library.on("POST", "/notes/voice", () => {
      throw refusal(503, "TRANSCRIBER_UNAVAILABLE");
    });
    const { ui } = await open();
    const path = recorded(ui);
    await ui.act("notes-dictate");
    await ui.act("notes-recording-save");
    await sent(ui);
    expect(ui.get("notes-save-failed").props.text).toBe(
      "Your library can’t write down speech right now.",
    );
    expect(existsSync(path)).toBe(true);
    await ui.act("notes-retry-previous");
    await sent(ui, 2);
    const ids = library
      .to("POST", "/notes/voice")
      .map(({ body }) => /"id":"([^"]+)"/.exec(Buffer.from(body as Uint8Array).toString())![1]);
    expect(ids[0]).toBe(ids[1]);
    await ui.act("notes-discard-previous");
    expect(ui.get("notes-confirm-discard").props.title).toBe("Discard this recording?");
    await ui.act("notes-confirm-discard", "choose", "confirm");
    await vi.waitFor(() => expect(existsSync(path)).toBe(false));
  });

  it("keeps what was recorded before the microphone went away", async () => {
    const { ui } = await open();
    const path = recorded(ui);
    await ui.act("notes-dictate");
    ui.runtime.receive({ type: "app", name: "recordingFailed", value: "ENODEV 0x13" });
    await ui.settle();
    expect(ui.calls.at(-1)).toEqual({ method: "stopRecording", params: { discard: false } });
    expect(ui.get("notes-save-failed").props.text).toContain("still save what it recorded");
    expect(existsSync(path)).toBe(true);
    await ui.act("notes-retry-previous");
    await sent(ui);
    expect(library.to("POST", "/notes/voice")).toHaveLength(1);
  });

  it("says why recording stopped", async () => {
    const { ui } = await open();
    ui.results.set("stopRecording", []);
    await ui.act("notes-dictate");
    ui.runtime.receive({ type: "app", name: "recordingFailed", value: "ENODEV 0x13" });
    await ui.settle();
    expect(ui.get("notes-save-failed").props.text).toBe(
      "Omnesis could not record. Check that this computer has a microphone it may use.",
    );
    expect(ui.find("notes-composer")).toBeDefined();
  });

  it("points to the settings when nothing can transcribe", async () => {
    library.on("GET", "/status", { dictation: { active: false } });
    const { app, ui } = await open();
    await ui.act("notes-dictate");
    expect(ui.calls.some((call) => call.method === "startRecording")).toBe(false);
    await ui.act("notes-no-transcription", "choose", "settings");
    expect(app.nav.place).toBe("settings");
  });
});

describe("notes told before", () => {
  it("knows its own notes on a computer that only uses the library", async () => {
    library.on(
      "GET",
      "/notes/history",
      page([note("n1", { surface: "linux-app", deviceId: "desk" })]),
    );
    const { ui } = await open({ deviceId: "desk", collectorDeviceId: undefined });
    expect(textOf(ui, "n1")).toContain("This computer");
    await ui.act("notes-composer", "change", "Order more potting soil");
    await ui.act("notes-save");
    expect(library.to("POST", "/notes")[0]!.body).toMatchObject({ deviceId: "desk" });
  });

  it("groups them by day with what Omnesis did and where they came from", async () => {
    library.on(
      "GET",
      "/notes/history",
      page([
        note("n1", { surface: "linux-app", deviceId: "here" }),
        note("n2", { surface: "linux-app", deviceId: "other", agent: { state: "failed" } }),
        note("n3", { day: "2026-02-27", surface: "ios-siri" }),
      ]),
    );
    const { ui } = await open();
    const days = ui.page.slots.get("children")!.filter((node) => node.kind === "group");
    expect(days.map((day) => day.props.title)).toEqual(["1 Mar 2026", "27 Feb 2026"]);
    expect(textOf(ui, "n1")).toBe("Added to your shopping list.\n14:30 · This computer");
    expect(ui.get("notes-note-n1").props.status).toEqual({ kind: "ready", label: "Read" });
    expect(textOf(ui, "n2")).toBe("14:30 · Linux app");
    expect(ui.get("notes-note-n2").props.status).toEqual({ kind: "failed", label: "Not read" });
    expect(textOf(ui, "n3")).toContain("Siri");
  });

  it("follows a note until it has been read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: Date.now() });
    library.on("GET", "/notes/history", page([note("n1", { agent: { state: "running" } })]));
    const { ui } = await open();
    expect(ui.get("notes-note-n1").props.status).toMatchObject({ label: "Reading" });
    library.on("GET", "/notes/history", page([note("n1")]));
    await vi.advanceTimersByTimeAsync(5000);
    await ui.settle();
    expect(ui.get("notes-note-n1").props.status).toEqual({ kind: "ready", label: "Read" });
    const reads = library.to("GET", "/notes/history").length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(library.to("GET", "/notes/history")).toHaveLength(reads);
  });

  it("shows older notes and keeps them when newer ones arrive", async () => {
    library.on("GET", "/notes/history", ({ query }: StubRequest) =>
      query.get("cursor") ? page([note("n1")]) : page([note("n2")], "older"),
    );
    const { ui } = await open();
    await ui.act("notes-load-more");
    expect(ui.find("notes-load-more")).toBeUndefined();
    library.on("GET", "/notes/history", page([note("n3"), note("n2")], "older"));
    await ui.act("notes-composer", "change", "New");
    await ui.act("notes-save");
    for (const id of ["n1", "n2", "n3"]) expect(ui.find(`notes-note-${id}`)).toBeDefined();
  });

  it("offers older notes again after a failure", async () => {
    library.on("GET", "/notes/history", ({ query }: StubRequest) => {
      if (query.get("cursor")) throw refusal(500);
      return page([note("n2")], "older");
    });
    const { ui } = await open();
    await ui.act("notes-load-more");
    expect(ui.find("notes-more-failed")).toBeDefined();
    expect(ui.find("notes-load-more")).toBeDefined();
  });

  it("says when the notes cannot be read, and tries again", async () => {
    library.on("GET", "/notes/history", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    expect(ui.get("notes-failed").props.title).toBe("Your notes could not be loaded.");
    library.on("GET", "/notes/history", page([note("n1")]));
    await ui.act("notes-retry");
    expect(ui.find("notes-failed")).toBeUndefined();
    expect(ui.find("notes-note-n1")).toBeDefined();
  });

  it("copies the words of a note", async () => {
    library.on("GET", "/notes/history", page([note("n1")]));
    const { ui } = await open();
    await ui.act("notes-note-n1", "menu", "copy");
    expect(ui.calls.at(-1)).toMatchObject({ method: "copyText", params: { text: "Note n1" } });
  });

  it("edits a note in place", async () => {
    library.on("GET", "/notes/history", page([note("n1"), note("n2")]));
    library.on("PATCH", "/notes/n1", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    await ui.act("notes-note-n1", "menu", "edit");
    expect(ui.get("notes-edit").props.value).toBe("Note n1");
    await ui.act("notes-edit", "change", "a".repeat(8193));
    expect(ui.get("notes-edit").props.error).toContain("This one has 8,193.");
    expect(ui.get("notes-edit-save").props.disabled).toBe(true);
    await ui.act("notes-edit", "change", "Better words");
    expect(ui.get("notes-edit").props.error).toBeUndefined();
    await ui.act("notes-edit-save");
    expect(ui.get("notes-change-failed").props.text).toBe("Your change was not saved. Try again.");
    expect(ui.find("notes-edit")).toBeDefined();
    library.on("PATCH", "/notes/n1", ({ body }: StubRequest) => note("n1", body as object));
    await ui.act("notes-edit-save");
    expect(library.to("PATCH", "/notes/n1")[1]!.body).toEqual({ text: "Better words" });
    expect(ui.get("notes-note-n1").props.title).toBe("Better words");
    expect(ui.find("notes-change-failed")).toBeUndefined();
  });

  it("deletes a note after a confirmation, also one already gone", async () => {
    library.on("GET", "/notes/history", page([note("n1"), note("n2")]));
    library.on("DELETE", "/notes/n1", null);
    const { ui } = await open();
    await ui.act("notes-note-n1", "menu", "delete");
    expect(library.to("DELETE", "/notes/n1")).toHaveLength(0);
    await ui.act("notes-confirm-delete", "choose", "confirm");
    expect(ui.find("notes-note-n1")).toBeUndefined();
    await ui.act("notes-note-n2", "menu", "delete");
    await ui.act("notes-confirm-delete", "choose", "confirm");
    expect(ui.find("notes-note-n2")).toBeUndefined();
  });

  it("opens a long note to its end", async () => {
    const text = `First line\n${"More words. ".repeat(80)}The end.`;
    library.on("GET", "/notes/history", page([note("n1", { text })]));
    const { ui } = await open();
    expect(ui.get("notes-note-n1").props).toMatchObject({
      title: "First line",
      expanded: false,
    });
    // What Omnesis did, and when and where it was told, show below the part that is cut.
    expect(textOf(ui, "n1")).toMatch(
      /words\.…\nAdded to your shopping list\.\n14:30 · Web portal$/,
    );
    await ui.act("notes-note-n1");
    expect(ui.get("notes-note-n1").props.expanded).toBe(true);
    expect(textOf(ui, "n1")).toContain("The end.");
  });

  it("shows a note of a few words more than its first line whole, with nothing to open", async () => {
    library.on("GET", "/notes/history", page([note("n1", { text: "Paint\nBlue, two tins" })]));
    const { ui } = await open();
    expect(ui.get("notes-note-n1").props.expanded).toBeUndefined();
    expect(textOf(ui, "n1")).toContain("Blue, two tins\nAdded");
  });
});

describe("what came through a phone's share sheet", () => {
  const plan = {
    kind: "file",
    name: "route-plan.pdf",
    status: "ready",
    mimeType: "application/pdf",
    size: 182_000,
    documentId: "d1",
  };
  const story = {
    kind: "url",
    name: "example.com",
    title: "A walk along the canal",
    url: "https://example.com/story",
    status: "ready",
    enrich: "metadata",
    documentId: "d2",
  };
  const shared = (id: string, extra: object = {}) =>
    note(id, { text: "Shared 2 items", surface: "ios-share", ...extra });
  const receipt = (items: object[], status = "ready") => ({ status, items });

  it("shows each item below its note, opens it and says where it came from", async () => {
    library.on("GET", "/notes/history", page([shared("n1"), note("n2")]));
    library.on("GET", "/notes/share/n1", receipt([plan, story]));
    library.on("GET", "/documents/d1", refusal(404));
    const { app, ui } = await open();
    expect(textOf(ui, "n1")).toMatch(/iPhone share sheet$/);
    expect(library.to("GET", "/notes/share/n1")[0]!.query.get("summary")).toBe("1");
    expect(ui.get("notes-shared-n1-0").props).toMatchObject({
      title: "route-plan.pdf",
      subtitle: "PDF · 182 kB",
      icon: { symbol: "document" },
    });
    expect(ui.get("notes-shared-n1-0").props.status).toBeUndefined();
    expect(ui.get("notes-shared-n1-1").props).toMatchObject({
      title: "A walk along the canal",
      subtitle: "example.com",
      icon: { symbol: "link" },
    });
    const { nav } = app;
    const before = nav.top;
    await ui.act("notes-shared-n1-0");
    expect(nav.top).not.toBe(before);
  });

  it("follows the library until every item is settled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    library.on("GET", "/notes/history", page([shared("n1")]));
    library.on(
      "GET",
      "/notes/share/n1",
      receipt([{ ...plan, status: "pending", documentId: null }], "pending"),
    );
    const { ui } = await open();
    expect(ui.get("notes-shared-n1-0").props.status).toEqual({
      kind: "working",
      label: "Processing…",
    });
    // A passing failure does not take away what is already there.
    library.on("GET", "/notes/share/n1", () => {
      throw refusal(503);
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ui.get("notes-shared-n1-0").props.title).toBe("route-plan.pdf");
    library.on("GET", "/notes/share/n1", receipt([plan]));
    await vi.advanceTimersByTimeAsync(12_000);
    await ui.settle();
    expect(ui.get("notes-shared-n1-0").props.status).toBeUndefined();
    const settled = library.to("GET", "/notes/share/n1").length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(library.to("GET", "/notes/share/n1")).toHaveLength(settled);
  });

  it("offers to try again when the items could not be loaded", async () => {
    library.on("GET", "/notes/history", page([shared("n1")]));
    library.on("GET", "/notes/share/n1", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    library.on("GET", "/notes/share/n1", receipt([plan]));
    await ui.act("notes-shared-retry-n1");
    expect(ui.find("notes-shared-retry-n1")).toBeUndefined();
    expect(ui.find("notes-shared-n1-0")).toBeDefined();
  });

  it("opens a link and has the library read all of it", async () => {
    library.on("GET", "/notes/history", page([shared("n1")]));
    library.on("GET", "/notes/share/n1", receipt([plan, story]));
    library.on("POST", "/notes/share/n1/enrich", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    expect(ui.get("notes-shared-n1-0").props.menu).toBeUndefined();
    expect(ui.get("notes-shared-n1-1").props.menu).toMatchObject([
      { title: "Open Link" },
      { title: expect.stringMatching(/^Fetch\b/) as string },
    ]);
    await ui.act("notes-shared-n1-1", "menu", "open");
    expect(ui.calls).toContainEqual(
      expect.objectContaining({ method: "openUrl", params: { url: "https://example.com/story" } }),
    );
    await ui.act("notes-shared-n1-1", "menu", "fetch");
    expect(ui.get("notes-shared-n1-1").props.status).toMatchObject({
      label: "Couldn’t be fetched",
    });
    library.on("POST", "/notes/share/n1/enrich", {});
    library.on(
      "GET",
      "/notes/share/n1",
      receipt([plan, { ...story, enrich: "full", refreshState: "updated" }]),
    );
    await ui.act("notes-shared-n1-1", "menu", "fetch");
    expect(library.to("POST", "/notes/share/n1/enrich").at(-1)!.body).toEqual({
      index: 1,
      enrich: "full",
    });
    expect(ui.get("notes-shared-n1-1").props.status).toEqual({ kind: "ready", label: "Updated" });
  });

  it("asks nothing about notes from elsewhere", async () => {
    library.on("GET", "/notes/history", page([note("n1")]));
    await open();
    expect(library.requests.filter(({ path }) => path.startsWith("/notes/share"))).toEqual([]);
  });

  it("says how far the library is with each item", () => {
    const item = (extra: object): SharedItem => ({ kind: "file", name: "a.pdf", ...extra });
    const link = { kind: "url", url: "https://example.com/a" };
    const cases: [object, string | undefined][] = [
      [{ status: "pending" }, "Processing…"],
      [{ ...link, status: "pending" }, "Fetching content…"],
      [{}, undefined],
      [{ status: "no-text" }, "No text found"],
      [{ status: "partial" }, "Some text was unavailable"],
      [{ status: "unavailable" }, "Text unavailable"],
      [{ status: "failed" }, "Couldn’t be processed"],
      [{ ...link, status: "blocked" }, "Private or restricted link"],
      [{ ...link, status: "ready", refreshState: "failed" }, "Refresh failed · Saved copy kept"],
      [{ ...link, status: "ready", refreshState: "unchanged" }, "No changes"],
    ];
    for (const [extra, label] of cases) expect(sharedProgress(item(extra))?.label).toBe(label);
    expect(fetchTitle(item({ ...link, status: "ready", enrich: "off" }))).toMatch(/^Enrich/);
    expect(fetchTitle(item({ ...link, status: "ready", enrich: "full" }))).toMatch(/^Refresh/);
    expect(fetchTitle(item({ ...link, status: "failed", enrich: "full" }))).toMatch(/^Try/);
    expect(fetchTitle(item({ ...link, status: "blocked", enrich: "full" }))).toBeUndefined();
    for (const url of ["file:///private/a", "javascript:alert(1)", "https:", ""]) {
      expect(sharedLink(item({ kind: "url", url }))).toBeUndefined();
    }
  });

  it("knows the words the library puts where nobody wrote any", () => {
    const from = (text: string, surface = "ios-share") => hasAnnotation({ text, surface });
    expect([from("Shared item"), from("Shared 3 items", "android-share"), from("")]).toEqual([
      false,
      false,
      false,
    ]);
    expect([from("Shared items for the studio"), from("Shared item", "portal")]).toEqual([
      true,
      true,
    ]);
  });
});

it("splits a long line at a space without losing words", () => {
  const { title, rest } = noteTitle("word ".repeat(50));
  expect(title.endsWith("word…")).toBe(true);
  expect(`${title.slice(0, -1)} ${rest.slice(1)}`).toBe("word ".repeat(50).trim());
});

it("knows how far a time zone is from UTC on a day", () => {
  expect(utcOffset(new Date("2026-01-15T12:00:00Z"), "Europe/London")).toBe(0);
  expect(utcOffset(new Date("2026-07-15T12:00:00Z"), "Europe/London")).toBe(3600);
  expect(utcOffset(new Date("2026-01-15T12:00:00Z"), "America/St_Johns")).toBe(-12_600);
});

it("waits a minute for Omnesis to take up a new note", () => {
  const fresh = note("n1", { agent: null });
  const told = Date.parse(fresh.receivedAt);
  expect(isUnderWay(fresh, told + 30_000)).toBe(true);
  expect(isUnderWay(fresh, told + 90_000)).toBe(false);
});
