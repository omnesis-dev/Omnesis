// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryApi, LibraryRefusal } from "../../library/api.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import {
  collectingState,
  CollectingLibrary,
  computer,
  HERE,
  kind,
  source,
  THERE,
} from "../../testing/collecting-library.js";
import { refusal } from "../../testing/library-stub.js";
import { pass, stopClock } from "../../testing/timers.js";
import { showSource } from "../links.js";
import type { App } from "../../app/app.js";

const PATH = "/admin/sources/notes:local";
const SETTINGS = `${PATH}/settings`;

let library: CollectingLibrary;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  stopClock();
  library = new CollectingLibrary();
  library.kinds = [kind("notes", "Notes")];
  library.sources = [source("notes")];
  library.on("GET", "/sources/notes:local/recent", { documents: [] });
});

afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
});

async function open(): Promise<void> {
  ({ app, ui } = await openTestApp(collectingState));
  showSource(app, "notes:local");
  await ui.settle();
}

describe("the page of a source", () => {
  it("shows what is new and opens an item, or more of them", async () => {
    const documents = Array.from({ length: 6 }, (_, index) => ({
      id: `d${index}`,
      title: index === 0 ? " " : `Trail notes ${index}`,
      contentPreview: "# Trail",
      ...(index === 1
        ? {
            sourceCreatedAt: "2020-01-01T00:00:00Z",
            sourceUpdatedAt: new Date(Date.now() - 3_600_000).toISOString(),
            preview: { url: "/documents/d1/preview", width: 40, height: 20 },
          }
        : {}),
    }));
    library.on("GET", "/documents/d1/preview", "picture");
    library.on("GET", "/sources/notes:local/recent", { documents });
    await open();
    expect(ui.get("source-recent-d0").props.title).toBe("Untitled");
    expect(ui.text()).not.toContain("# Trail");
    // The last change counts, and nothing says that a picture could not be drawn.
    expect(ui.get("source-recent-d1").props.subtitle).toBe("1 hour ago");
    expect(ui.find("source-recent-d5")).toBeUndefined();
    await ui.act("source-recent-more");
    expect(ui.find("source-recent-d5")).toBeDefined();
  });

  it("shows the picture of an item that has one", async () => {
    library.imageUnderstanding = true;
    const preview = { url: "/documents/d0/preview", width: 300, height: 200 };
    library.on("GET", "/sources/notes:local/recent", {
      documents: [
        { id: "d0", title: "Harbour", preview },
        { id: "d1", title: "Packing list" },
      ],
    });
    library.on("GET", "/documents/d0/preview", null);
    await open();
    const pictures = ui.all().filter(({ kind }) => kind === "image");
    expect(pictures.map(({ props }) => props)).toMatchObject([
      { asset: expect.any(String), description: "Preview of Harbour" },
    ]);
  });

  it("shows a picture in its own shape, and like the others in Image Understanding", async () => {
    const preview = { url: "/documents/d0/preview", width: 300, height: 200 };
    library.on("GET", "/sources/notes:local/recent", {
      documents: [{ id: "d0", title: "Harbour", preview }],
    });
    library.on("GET", "/documents/d0/preview", null);
    const picture = () => ui.all().find(({ kind }) => kind === "image")?.props;
    await open();
    expect(picture()).toMatchObject({ aspectRatio: 1.5, description: "" });
    await library.switchImageUnderstanding(app, true);
    await ui.settle();
    expect(picture()).toMatchObject({ aspectRatio: 4 / 3, description: "Preview of Harbour" });
    await library.switchImageUnderstanding(app, false);
    await ui.settle();
    expect(picture()).toMatchObject({ aspectRatio: 1.5, description: "" });
  });

  it("lists the files of an item inside its row, and opens them", async () => {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const file = (index: number) => ({
      id: `f${index}`,
      title: index === 1 ? "" : `Harbour ${index}.jpg`,
      mimeType: index === 1 ? "application/pdf" : "image/jpeg",
      preview: index === 0 ? { url: "/documents/f0/preview", width: 300, height: 200 } : null,
    });
    library.on("GET", "/documents/f0/preview", null);
    library.on("GET", "/sources/notes:local/recent", {
      documents: [
        {
          id: "d0",
          title: "Rowing club",
          sourceCreatedAt: "2020-01-01T00:00:00Z",
          latestAt: hourAgo,
          attachments: Array.from({ length: 8 }, (_, index) => file(index)),
          attachmentCount: 9,
        },
        { id: "d1", title: "Packing list", attachments: [], attachmentCount: 0 },
      ],
    });
    await open();
    expect(ui.get("source-recent-d0").props.subtitle).toBe("1 hour ago");
    expect(ui.find("source-recent-files-d1")).toBeUndefined();
    const items = ui.get("source-recent-files-d0").props.items as Record<string, unknown>[];
    expect(items).toHaveLength(6);
    expect(items[0]).toMatchObject({ title: "Harbour 0.jpg", asset: expect.any(String) });
    expect(items[1]).toMatchObject({ title: "Untitled attachment", symbol: "document" });
    expect(items[1]!.asset).toBeUndefined();
    expect(items[5]).toMatchObject({ title: "4 more attachments", more: "+4" });

    await ui.act("source-recent-files-d0", "select", "f2");
    expect(ui.page.props.title).toBe("Harbour 2.jpg");
    app.nav.back();
    await ui.settle();
    await ui.act("source-recent-files-d0", "select", items[5]!.id as string);
    expect(ui.page.props.title).toBe("Rowing club");
  });

  it("shows a reading of only its PDFs, and stops it", async () => {
    const cancel = `${PATH}/content-passes/pdfs/cancel`;
    const reading = (more: object) =>
      Object.assign(library.sources[0]!, {
        contentPasses: [
          { content: "pictures", state: "offered" },
          { content: "pdfs", state: "running", seen: 12, added: 1, ...more },
        ],
      });
    reading({});
    library.on("POST", cancel, () => {
      reading({ state: "done" });
    });
    await open();
    expect(ui.get("source-settings-reading-pdfs").props).toMatchObject({
      kind: "working",
      title: "Only PDFs",
      message: "12 checked, 1 added",
    });
    expect(ui.find("source-settings-reading-pictures")).toBeUndefined();
    await ui.act("source-settings-reading-pdfs-stop");
    expect(library.to("POST", cancel)).toHaveLength(1);
    expect(ui.find("source-settings-reading-pdfs")).toBeUndefined();
  });

  it("uses the current choices when Image Understanding changes on another computer", async () => {
    const withPictures = source("notes", {
      resyncContents: [
        { content: "pictures", narrow: true },
        { content: "pdfs", narrow: true },
      ],
    });
    library.imageUnderstanding = true;
    library.sources = [withPictures];
    await open();
    // Neither the regular sources poll nor the Lab poll has run again.
    library.imageUnderstanding = false;
    library.sources = [source("notes")];
    await ui.act("source-settings-read-again");
    expect(ui.find("source-read-again-choice")).toBeUndefined();
    await ui.act("source-read-again", "choose", "cancel");
    library.imageUnderstanding = true;
    library.sources = [withPictures];
    await ui.act("source-settings-read-again");
    expect(ui.get("source-read-again-choice").props.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: "pictures" }),
        expect.objectContaining({ value: "pdfs" }),
      ]),
    );
    await ui.act("source-read-again-cancel");
    expect(library.to("POST", `${PATH}/resync`)).toHaveLength(0);
  });

  it("does not offer an old choice when the library cannot be reached", async () => {
    library.sources = [
      source("notes", { resyncContents: [{ content: "pictures", narrow: true }] }),
    ];
    await open();
    library.on("GET", "/admin/sources", () => {
      throw refusal(503);
    });
    await ui.act("source-settings-read-again");
    expect(ui.find("source-read-again")).toBeUndefined();
    expect(ui.text()).toContain("could not be checked");
    expect(library.to("POST", `${PATH}/resync`)).toHaveLength(0);
  });

  it("does not ask about a source after the owner has left it", async () => {
    await open();
    const { promise, resolve } = Promise.withResolvers<{ items: typeof library.sources }>();
    library.on("GET", "/admin/sources", () => promise);
    await ui.act("source-settings-read-again");
    expect(ui.get("source-settings-read-again").props.busy).toBe(true);
    app.show("sources");
    resolve({ items: library.sources });
    await ui.settle();
    expect(ui.find("source-read-again")).toBeUndefined();
    expect(library.to("POST", `${PATH}/resync`)).toHaveLength(0);
  });

  it.each(["removed", "no longer supported"])(
    "does not ask when reading again is %s",
    async (change) => {
      await open();
      library.sources = change === "removed" ? [] : [source("notes", { resyncModes: [] })];
      await ui.act("source-settings-read-again");
      expect(ui.find("source-read-again")).toBeUndefined();
      expect(library.to("POST", `${PATH}/resync`)).toHaveLength(0);
    },
  );

  it("offers no Stop for a whole reading, and tries one that stopped early again", async () => {
    Object.assign(library.sources[0]!, {
      contentPasses: [
        { content: "pictures", state: "running", whole: true },
        { content: "pdfs", state: "failed", failed: 2, reason: "The folder is locked." },
      ],
    });
    library.on("POST", `${PATH}/resync`, {});
    await open();
    expect(ui.get("source-settings-reading-pictures").props).toMatchObject({
      title: "Reading everything again for pictures",
      message: "0 checked, 0 added\nThis source is read in one go and can’t be stopped.",
    });
    expect(ui.find("source-settings-reading-pictures-stop")).toBeUndefined();
    expect(ui.get("source-settings-reading-pdfs").props.message).toBe(
      "It stopped before the end: The folder is locked.\nThe PDFs already fetched are kept.\n2 PDFs could not be fetched.",
    );
    await ui.act("source-settings-reading-pdfs-retry");
    expect(library.to("POST", `${PATH}/resync`)[0]!.body).toEqual({
      mode: "in-place",
      content: "pdfs",
    });
  });

  it("tells what a reading can no longer fetch from what it could not", async () => {
    const reading = (more: object) =>
      Object.assign(library.sources[0]!, {
        contentPasses: [{ content: "pdfs", state: "failed", ...more }],
      });
    reading({ failed: 3, gone: 1 });
    await open();
    const lines = () =>
      String(ui.get("source-settings-reading-pdfs").props.message).split("\n").slice(1);
    expect(lines()).toEqual(["2 PDFs could not be fetched.", "1 PDF is no longer available."]);
    reading({ failed: 2, gone: 2 });
    await app.library.refresh();
    await ui.settle();
    expect(lines()).toEqual(["2 PDFs are no longer available."]);
    expect(ui.find("source-settings-reading-pdfs-retry")).toBeDefined();
  });

  it("claims no state and no number until its computer reported", async () => {
    library.health = [];
    await open();
    expect(ui.find("source-settings-status")).toBeUndefined();
    expect(ui.text()).not.toContain("Waiting for news");
    expect(ui.text()).toContain("—");
    library.health = [{ sourceId: "notes:local", state: "synced" }];
    await pass(ui, 30_000);
    expect(ui.get("source-settings-status").props.text).toBe("Up to date");
  });

  it("explains what an unreachable computer means for its source", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.sources = [source("notes", { deviceId: THERE })];
    library.health = [{ sourceId: "notes:local", state: "unavailable" }];
    await open();
    expect(ui.get("source-settings-offline").props.title).toBe("Omnesis can’t reach Studio");
  });

  it("shows how far its collection is", async () => {
    library.health = [
      {
        sourceId: "notes:local",
        state: "syncing",
        progress: { total: 40, processed: 10, phase: "Reading notes" },
      },
    ];
    await open();
    expect(ui.get("source-settings-progress").props).toMatchObject({
      label: "Reading notes · 10 of 40",
      value: 0.25,
    });
    expect(ui.get("source-settings-status").props.text).toBe("Collecting");
  });

  it("shows a source at work: its numbers, what is new, then its settings", async () => {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    library.kinds = [kind("notes", "Notes", { unitName: "notes" })];
    library.health = [
      {
        sourceId: "notes:local",
        state: "syncing",
        unitName: "notes",
        lastSyncAt: ago(60),
        progress: { total: 100, processed: 42, phase: "Reading notes" },
      },
    ];
    library.on("GET", "/status", { documents: { total: 412, bySource: { "notes:local": 412 } } });
    library.on("GET", "/sources/notes:local/recent", {
      documents: ["Q4 budget review", "Marathon entry form", "Garden plan"].map((title, index) => ({
        id: `d${index}`,
        title,
        sourceCreatedAt: ago(39 + index * 90),
      })),
    });
    library.on("GET", SETTINGS, {
      sourceId: "notes:local",
      revision: "r1",
      providerSettings: "declared",
      fields: [
        { name: "depth", kind: "number", label: "Depth", default: 2 },
        { name: "every", kind: "string", label: "Sync every", owner: "omnesis" },
      ],
      shared: { every: { value: "12h", origin: "default" } },
      members: [],
    });
    await open();
    expect(ui.get("source-recent-d0").props.subtitle).toBe("39 minutes ago");
    const names = ui.all().flatMap(({ name }) => name ?? []);
    const order = ["source-settings-stats", "source-settings-progress", "source-recent-d0"];
    const at = [...order, "source-settings-omnesis"].map((name) => names.indexOf(name));
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    expect(at).not.toContain(-1);
    expect(ui.text()).toContain('"412"');
  });

  it("shows how far each computer is when several collect it", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.sources = [source("notes", { multiDeviceMode: "partitioned", members: [HERE, THERE] })];
    const member = (deviceId: string, progress: object) => ({
      sourceId: "notes:local",
      deviceId,
      state: "syncing",
      progress,
    });
    library.health = [
      {
        sourceId: "notes:local",
        state: "syncing",
        members: [
          member(HERE, { total: 10, processed: 3, phase: "Checking files" }),
          member(THERE, { processed: 25, phase: "Reading folders" }),
        ],
      },
    ];
    await open();
    expect(ui.find("source-settings-progress")).toBeUndefined();
    expect(ui.get(`source-settings-computer-${HERE}`).props).toMatchObject({
      subtitle: "Checking files · 3 of 10",
      progress: 0.3,
      status: { kind: "working", label: "Collecting" },
    });
    expect(ui.get(`source-settings-computer-${THERE}`).props).toMatchObject({
      subtitle: "Reading folders · 25 so far",
      status: { kind: "working", label: "Collecting" },
    });
  });

  it("says which permission is missing, and how to give it", async () => {
    library.health = [
      {
        sourceId: "notes:local",
        state: "permission-degraded",
        deviceId: HERE,
        remediation: {
          summary: "Omnesis can’t open the notes folder.",
          steps: ["Open the folder’s properties.", "Allow your account to read it."],
        },
      },
    ];
    library.on("POST", `${PATH}/sync`, {});
    await open();
    expect(ui.get("source-settings-problem").props).toMatchObject({
      kind: "attention",
      title: "Omnesis needs permission to read Notes",
    });
    expect(ui.text()).toContain("1. Open the folder’s properties.");
    await ui.act("source-settings-fix");
    expect(library.to("POST", `${PATH}/sync`)).toHaveLength(1);
  });

  it("leads with Resume while it is paused", async () => {
    library.sources[0]!.enabled = false;
    library.on("PATCH", PATH, ({ body }: { body: unknown }) => {
      Object.assign(library.sources[0]!, body);
    });
    await open();
    expect(ui.get("source-settings-paused").props.title).toBe("Notes is paused");
    expect(ui.get("source-settings-status").props).toMatchObject({
      text: "Paused",
      status: "paused",
    });
    await ui.act("source-settings-resume");
    expect(library.to("PATCH", PATH)[0]!.body).toEqual({ enabled: true });
    expect(ui.find("source-settings-paused")).toBeUndefined();
  });

  it("offers no Resume while its computer has left the library", async () => {
    library.devices = [computer(HERE, "Desk"), computer(THERE, "Studio", { needsPairing: true })];
    library.sources = [source("notes", { enabled: false, deviceId: THERE })];
    await open();
    expect(ui.get("source-settings-paused").props.message).toMatch(/Reconnect .* to resume it/);
    expect(ui.find("source-settings-resume")).toBeUndefined();
    await ui.act("source-settings-fix");
    expect(ui.page.props.title).toMatch(/^Reconnect .*Studio$/);
  });

  it("offers no Reconnect while its computer is only away", async () => {
    library.devices = [computer(HERE, "Desk")];
    library.sources = [source("notes", { enabled: false, deviceId: THERE })];
    await open();
    expect(ui.get("source-settings-paused").props.message).toBe(
      "What it collected stays searchable. Reconnect the computer that collects it to resume it.",
    );
    expect(ui.find("source-settings-resume")).toBeUndefined();
    expect(ui.find("source-settings-fix")).toBeUndefined();
  });

  it("keeps the history of a source nothing collects any more", async () => {
    library.sources = [source("notes", { archived: true })];
    await open();
    expect(ui.get("source-settings-history-only").props.message).toContain("stays searchable");
    expect(ui.find("source-settings-collect")).toBeUndefined();
    expect(ui.find("source-settings-another-account")).toBeUndefined();
    expect(ui.find("source-settings-remove")).toBeDefined();
  });

  it("moves to another computer that can collect it", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.kinds = [
      kind("notes", "Notes", {
        devices: [
          { id: HERE, name: "Desk" },
          { id: THERE, name: "Studio" },
        ],
      }),
    ];
    library.on("GET", PATH, () => ({ source: library.sources[0], revision: "r3" }));
    library.on("PATCH", PATH, {});
    await open();
    await ui.act(`source-settings-move-${THERE}`);
    expect(ui.page.props.title).toBe("Move Notes to Studio?");
    await ui.act("source-move-confirm");
    expect(library.to("PATCH", PATH)[0]!.body).toEqual({
      deviceId: THERE,
      expectedRevision: "r3",
    });
    expect(ui.page.props.title).toBe("Notes moved");
  });

  it("says why a folder at another path is not the source that moves", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.kinds = [
      kind("notes", "Notes", {
        params: [
          { name: "folder", label: "Folder", type: "path", required: true, scope: "member" },
        ],
        hasResolveAccountId: true,
        devices: [
          { id: HERE, name: "Desk" },
          { id: THERE, name: "Studio" },
        ],
      }),
    ];
    library.on("POST", "/admin/sources/validate-param", { valid: true });
    library.on("POST", "/admin/sources/resolve-account", { accountId: "elsewhere" });
    await open();
    await ui.act(`source-settings-move-${THERE}`);
    await ui.act("source-param-folder", "change", "/srv/notes");
    await ui.act("source-move-confirm");
    expect(ui.get("source-auth-attention").props.message).toContain("the same path as before");
    expect(library.to("PATCH", PATH)).toEqual([]);
    await ui.act("source-setup-form");
    expect(ui.get("source-param-folder").props.value).toBe("/srv/notes");
  });

  it("says that a paused source stays paused before it moves", async () => {
    library.devices.push(computer(THERE, "Studio"));
    const devices = [
      { id: HERE, name: "Desk" },
      { id: THERE, name: "Studio" },
    ];
    library.kinds = [kind("notes", "Notes", { devices })];
    library.sources[0]!.enabled = false;
    library.on("PATCH", PATH, {});
    await open();
    await ui.act(`source-settings-move-${THERE}`);
    expect(ui.page.props.title).toBe("Move Notes to Studio?");
    expect(ui.get("source-move-consequence").props.text).toContain("When you resume it, Studio");
    expect(ui.get("source-move-paused").props).toMatchObject({
      kind: "paused",
      title: "It stays paused",
    });
    await ui.act("source-move-keep");
    expect(ui.page.name).toBe("source-settings");
    expect(library.to("PATCH", PATH)).toEqual([]);
  });

  it("adds another account of its kind", async () => {
    await open();
    expect(ui.get("source-settings-another-account").props.title).toBe("Add Another Account");
    expect(ui.find("source-settings-another-device")).toBeUndefined();
    await ui.act("source-settings-another-account");
    expect(ui.page.props.title).toBe("Connect Notes");
  });

  it("offers a computer that has none of its own, unless it can join by name", async () => {
    library.devices.push(computer(THERE, "Studio"));
    const devices = [
      { id: HERE, name: "Desk" },
      { id: THERE, name: "Studio" },
    ];
    library.kinds = [kind("notes", "Notes", { singleInstance: true, devices })];
    library.sources = [source("notes", { multiDeviceMode: "replicated", joinCandidates: [THERE] })];
    await open();
    expect(ui.find(`source-settings-join-${THERE}`)).toBeDefined();
    expect(ui.find("source-settings-another-device")).toBeUndefined();
    library.sources[0]!.joinCandidates = [];
    await pass(ui, 30_000);
    expect(ui.find("source-settings-another-account")).toBeUndefined();
    await ui.act("source-settings-another-device");
    expect(ui.page.props.title).toBe("Connect Notes");
  });

  it("sets up another browser from the page of what browsers send", async () => {
    library.kinds = [
      kind("notes", "Web pages", { pushBased: true, singleInstance: true, setupGuide: "browser" }),
    ];
    await open();
    expect(ui.get("source-settings-another-device").props.title).toBe("Set Up on Another Device");
  });

  it("shows each computer that collects it, to read again or stop there alone", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.sources = [source("notes", { multiDeviceMode: "partitioned", members: [HERE, THERE] })];
    library.health = [
      {
        sourceId: "notes:local",
        state: "error",
        members: [
          { sourceId: "notes:local", deviceId: HERE, state: "synced" },
          { sourceId: "notes:local", deviceId: THERE, state: "error", errorMessage: "Disk error." },
        ],
      },
    ];
    library.on("POST", `${PATH}/resync`, {});
    library.on("DELETE", `${PATH}/members/${THERE}`, {});
    await open();
    expect(ui.get("source-settings-problem").props.title).toContain("on Studio");
    const row = `source-settings-computer-${THERE}`;
    expect(ui.get(row).props.status).toMatchObject({ label: "Needs attention" });
    const says = (name: string): unknown =>
      (ui.get(name).props.menu as { title: string }[]).map(({ title }) => title.split(" ").at(-1));
    expect(says(row)).toEqual(["There…", "There…"]);
    expect(says(`source-settings-computer-${HERE}`)).toEqual(["Here…", "Here…"]);
    await ui.act(row, "menu", "again");
    await ui.act("source-read-again", "choose", "in-place");
    expect(library.to("POST", `${PATH}/resync`)[0]!.body).toEqual({
      mode: "in-place",
      deviceId: THERE,
    });
    await pass(ui, 5_000);
    await ui.act(row, "menu", "detach");
    expect(ui.get("source-detach").props.message).toContain("is deleted");
    await ui.act("source-detach", "choose", "confirm");
    expect(library.to("DELETE", `${PATH}/members/${THERE}`)).toHaveLength(1);
  });

  it("reads a shared source again on one computer without deleting anything", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.sources = [
      source("notes", {
        multiDeviceMode: "replicated",
        members: [HERE, THERE],
        resyncModes: ["in-place", "from-scratch"],
      }),
    ];
    library.on("POST", `${PATH}/resync`, {});
    await open();
    await ui.act(`source-settings-computer-${THERE}`, "menu", "again");
    expect(ui.get("source-read-again").props.message).toContain("Nothing is deleted");
    await ui.act("source-read-again", "choose", "in-place");
    expect(library.to("POST", `${PATH}/resync`)[0]!.body).toEqual({
      mode: "in-place",
      deviceId: THERE,
    });
  });

  it("offers to read again on one computer only where that means something", async () => {
    library.devices.push(computer(THERE, "Studio"), {
      ...computer("phone", "Pocket"),
      kind: "ios",
    });
    const offered = (id: string): string[] =>
      ((ui.find(`source-settings-computer-${id}`)?.props.menu ?? []) as { id: string }[]).map(
        (item) => item.id,
      );
    // Its computers take turns, so what one reads is what they all have.
    library.sources = [source("notes", { multiDeviceMode: "handoff", members: [HERE, THERE] })];
    await open();
    expect(offered(THERE)).toEqual(["detach"]);
    await app.close();
    library.sources = [
      source("notes", { multiDeviceMode: "partitioned", members: [HERE, "phone"] }),
    ];
    await open();
    expect(offered(HERE)).toEqual(["again", "detach"]);
    expect(offered("phone")).toEqual(["detach"]);
  });

  it("tries again what failed", async () => {
    library.on("PATCH", PATH, () => {
      throw refusal(502);
    });
    await open();
    await ui.act("source-settings-pause");
    expect(ui.get("source-settings-action-error").props.title).toBe("Couldn’t pause Notes");
    library.on("PATCH", PATH, ({ body }: { body: unknown }) => {
      Object.assign(library.sources[0]!, body);
    });
    await ui.act("source-settings-action-retry");
    expect(ui.find("source-settings-action-error")).toBeUndefined();
    expect(ui.get("source-settings-paused").props.title).toBe("Notes is paused");
  });

  it("shows a remedy at once, with what the computer reported behind it", async () => {
    library.health = [
      {
        sourceId: "notes:local",
        state: "error",
        deviceId: HERE,
        errorMessage: "notes.db: database is locked",
        remediation: { summary: "Another app holds the notes.", steps: ["Close that app."] },
        notices: [
          {
            kind: "error",
            severity: "error",
            title: "Another app holds the notes.",
            detail: "notes.db: database is locked",
          },
        ],
      },
    ];
    await open();
    expect(ui.get("source-settings-problem").props).toMatchObject({
      detailsTitle: "Technical details",
      expanded: false,
    });
    expect(ui.text()).toContain("1. Close that app.");
    await ui.act("source-settings-problem", "toggle", true);
    expect(ui.get("source-settings-technical").props).toMatchObject({
      text: "notes.db: database is locked",
      selectable: true,
    });
  });

  it("offers no technical details that only repeat the remedy", async () => {
    library.health = [
      {
        sourceId: "notes:local",
        state: "error",
        deviceId: HERE,
        errorMessage: "Another app holds the notes.",
        remediation: { summary: "Another app holds the notes.", steps: ["Close that app."] },
      },
    ];
    await open();
    expect(ui.get("source-settings-problem").props.detailsTitle).toBe("What to do");
  });

  it.each(["Run `omnesis tls provision`", "run omnesis cloud connect", "Run 'omnesis doctor'"])(
    "keeps terminal commands out of notices (%s)",
    async (hint) => {
      library.sources = [source("notes")];
      library.health = [
        {
          sourceId: "notes:local",
          state: "synced",
          notices: [
            {
              kind: "sync-issue",
              severity: "warning",
              title: "Check the account",
              detail: "Check `omnesis broker status`.",
              steps: ["Run `omnesis keyring storage-init`.", hint],
            },
          ],
        },
      ];
      await open();
      expect(ui.get(`source-settings-notice-${HERE}-0`).props.message).toBe(
        "Check the account linked to this source in your broker. Unlock the keyring on the computer collecting this source." +
          " Check this source on the computer collecting it.",
      );
      expect(ui.text()).not.toContain("Sign In Again");
    },
  );

  it("says what each device reports, unless a card already speaks for that device", async () => {
    library.devices.push(computer(THERE, "Studio"), computer("p1", "Pocket", { kind: "ios" }));
    const member = (deviceId: string, more: object) => ({
      sourceId: "notes:local",
      deviceId,
      ...more,
    });
    library.sources = [
      source("notes", { multiDeviceMode: "partitioned", members: [HERE, THERE, "p1"] }),
    ];
    const offline = "NSURLErrorDomain Code=-1009 offline";
    library.health = [
      {
        sourceId: "notes:local",
        state: "error",
        members: [
          member(HERE, {
            state: "needs-auth",
            notices: [{ kind: "needs-auth", severity: "error", title: "Needs sign-in" }],
          }),
          member(THERE, {
            state: "synced",
            notices: [
              {
                kind: "sync-issue",
                severity: "warning",
                title: "One notebook was skipped",
                detail: "It is locked.",
                steps: ["Unlock it."],
              },
            ],
          }),
          member("p1", {
            state: "error",
            errorMessage: offline,
            erroredAt: new Date().toISOString(),
            notices: [
              { kind: "error", severity: "error", title: "The last sync failed", detail: offline },
            ],
          }),
        ],
      },
    ];
    await open();
    expect(ui.find(`source-settings-notice-${HERE}-0`)).toBeUndefined();
    expect(ui.get(`source-settings-notice-${THERE}-0`).props).toMatchObject({
      kind: "attention",
      title: "On Studio: One notebook was skipped",
      message: "It is locked. Unlock it.",
    });
    expect(ui.get("source-settings-notice-p1-0").props).toMatchObject({
      kind: "off",
      title: "On Pocket: Waiting for a connection",
      message: "The device couldn’t connect. Sync will retry automatically.",
    });
    expect(ui.text()).not.toContain("NSURLErrorDomain");
  });

  it("says how current each device's part is, and takes the answer about a quiet one", async () => {
    library.devices.push(computer("p1", "Pocket", { kind: "ios" }));
    library.sources = [source("notes", { multiDeviceMode: "partitioned", members: [HERE, "p1"] })];
    const at = "2030-03-01T09:00:00.000Z";
    library.health = [
      {
        sourceId: "notes:local",
        state: "synced",
        currency: { standard: "vouched", stopped: true },
        members: [
          {
            sourceId: "notes:local",
            deviceId: HERE,
            state: "synced",
            currency: { standard: "vouched", checkedThrough: at, vouchedThrough: at },
          },
          {
            sourceId: "notes:local",
            deviceId: "p1",
            state: "synced",
            currency: { standard: "read", checkedThrough: at, stopped: true, quiet: true },
            notices: [
              {
                kind: "quiet-device",
                severity: "warning",
                title: "Is this device still in use?",
                actions: ["keep-waiting", "stop-waiting", "later-answer"],
              },
            ],
          },
        ],
      },
    ];
    const waiting = `${PATH}/devices/p1/waiting`;
    library.on("POST", waiting, { ok: true });
    await open();
    const time = app.formats.dateTime(at);
    expect(ui.get("source-settings-status").props.text).toBe("May be behind");
    expect(ui.find("source-settings-currency-whole")).toBeUndefined();
    expect(ui.get(`source-settings-currency-${HERE}`).props.subtitle).toBe(
      `Everything through ${time}`,
    );
    expect(ui.get("source-settings-currency-p1").props).toMatchObject({
      title: "Pocket",
      subtitle: `Last looked ${time}\nOmnesis can look at this source, but it can’t prove that nothing is missing.`,
    });
    expect(ui.get("source-settings-keep-waiting-p1").props.title).toBe("Keep Waiting");
    expect(ui.find("source-settings-later-answer-p1")).toBeUndefined();
    await ui.act("source-settings-stop-waiting-p1");
    expect(library.to("POST", waiting)[0]!.body).toEqual({ decision: "stop-waiting" });
  });

  it.each([
    [{ standard: "clock" }, "The version of Omnesis on this device doesn’t report this yet."],
    [{ standard: "vouched" }, "No read has finished yet."],
  ])("says so when a source has no date (%o)", async (currency, title) => {
    library.health = [{ sourceId: "notes:local", state: "synced", currency }];
    await open();
    expect(ui.get("source-settings-currency-whole").props.title).toBe(title);
    expect(ui.get("source-settings-status").props.text).toBe("Up to date");
  });

  it("says nothing about how current a source is when the library doesn't", async () => {
    library.health = [{ sourceId: "notes:local", state: "synced" }];
    await open();
    expect(ui.find("source-settings-currency")).toBeUndefined();
  });

  it("stays through the removal and says when it is over", async () => {
    library.on("GET", PATH, { revision: "r1" });
    library.on("DELETE", PATH, () => {
      library.removing = library.sources.splice(0);
    });
    await open();
    await ui.act("source-settings-remove");
    await ui.act("source-remove", "choose", "confirm");
    expect(ui.get("source-settings-removing").props.title).toBe("Removing Notes…");
    library.removing = [];
    await pass(ui, 30_000);
    expect(ui.get("source-settings-removed").props.title).toBe("Notes is removed");
    await ui.act("source-settings-done");
    expect(ui.page.name).toBe("sources");
  });
});

describe("the settings of a source", () => {
  const settings = (more: object = {}) => ({
    sourceId: "notes:local",
    revision: "r1",
    providerSettings: "declared",
    fields: [
      { name: "depth", kind: "number", label: "Depth", default: 2, max: 9 },
      { name: "folder", kind: "path", label: "Folder", scope: "member", required: true },
      { name: "maxAge", kind: "string", label: "Keep for", owner: "omnesis", change: "resync" },
      { name: "token", kind: "secret", label: "Token", advanced: true },
      { name: "account", kind: "string", label: "Account", readOnly: "fixed" },
    ],
    shared: {
      depth: { value: 4, origin: "source" },
      maxAge: { value: "1y", origin: "all-sources" },
      account: { value: "Personal", origin: "source" },
      token: { origin: "source", secretSet: true },
    },
    members: [
      {
        deviceId: HERE,
        name: "Desk",
        online: true,
        values: { folder: { value: "/home/maya/Notes", origin: "device" } },
      },
      {
        deviceId: THERE,
        name: "Studio",
        online: false,
        values: { folder: { value: "/srv/notes", origin: "device" } },
      },
    ],
    ...more,
  });

  beforeEach(() => {
    library.on("GET", SETTINGS, settings());
  });

  const patches = () => library.to("PATCH", SETTINGS).map(({ body }) => body);

  it("saves shared values and each computer’s own against the version it showed", async () => {
    let revision = 1;
    library.on("PATCH", SETTINGS, () => ({ settings: settings({ revision: `r${++revision}` }) }));
    await open();
    expect(ui.text()).toContain("On this computer");
    expect(ui.text()).toContain("On Studio (offline)");
    expect(ui.find("source-settings-omnesis-save")).toBeUndefined();
    ui.results.set("pickFolder", ["/home/maya/Journal"]);
    await ui.act(`source-setting-folder-${HERE}-browse`);
    expect(ui.find(`source-setting-folder-${THERE}-browse`)).toBeUndefined();
    await ui.act("source-setting-depth", "change", "5");
    await ui.act("source-settings-omnesis-save");
    expect(patches()).toEqual([
      { revision: "r1", set: { depth: "5" } },
      { revision: "r2", deviceId: HERE, set: { folder: "/home/maya/Journal" } },
    ]);
    expect(ui.get("source-settings-omnesis-notice").props.title).toBe("Saved");
    expect(ui.find("source-settings-omnesis-save")).toBeUndefined();
  });

  it("follow a computer that connects while they show, and keep an edit made meanwhile", async () => {
    await open();
    expect(ui.text()).toContain("On Studio (offline)");
    const connected = settings({
      members: settings().members.map((member) => ({ ...member, online: true })),
    });
    library.on("GET", SETTINGS, connected);
    await ui.act("source-setting-depth", "change", "5");
    await pass(ui, 6_000);
    expect(ui.text()).toContain("On Studio (offline)");
    expect(ui.get("source-setting-depth").props.value).toBe("5");
    await ui.act("source-settings-omnesis-discard");
    await pass(ui, 6_000);
    expect(ui.text()).not.toContain("(offline)");
    const reads = library.to("GET", SETTINGS).length;
    await pass(ui, 20_000);
    expect(library.to("GET", SETTINGS)).toHaveLength(reads);
  });

  it("can change while the source is paused, beside what was collected before", async () => {
    library.sources[0]!.enabled = false;
    library.health = [
      {
        sourceId: "notes:local",
        state: "paused",
        lastSyncAt: new Date(Date.now() - 7_200_000).toISOString(),
      },
    ];
    await open();
    expect(ui.get("source-settings-paused").props.message).toBe(
      "What it collected stays searchable.",
    );
    expect(ui.text()).toContain("2 hours ago");
    expect(ui.get("source-setting-depth").props.disabled).toBeFalsy();
  });

  it("are locked while they are saved", async () => {
    let answer = (_: object): void => {};
    library.on("PATCH", SETTINGS, () => new Promise((resolve) => (answer = resolve)));
    await open();
    await ui.act("source-setting-depth", "change", "5");
    await ui.act("source-settings-omnesis-save");
    expect(ui.get("source-settings-omnesis-save").props).toMatchObject({
      busy: true,
      disabled: true,
    });
    expect(ui.get("source-setting-depth").props.disabled).toBe(true);
    answer({ settings: settings({ revision: "r2" }) });
    await ui.settle();
    expect(ui.get("source-setting-depth").props.disabled).toBeFalsy();
    expect(ui.get("source-settings-omnesis-notice").props.title).toBe("Saved");
  });

  it("leave only the history and its removal where there is nothing to set", async () => {
    library.sources = [source("notes", { archived: true })];
    library.on("GET", SETTINGS, settings({ fields: [], shared: {}, members: [] }));
    await open();
    expect(ui.get("source-settings-history-only").props.title).toBe("History only");
    expect(ui.find("source-settings-no-computers")).toBeDefined();
    expect(ui.get("source-settings-status").props).toMatchObject({
      text: "History only",
      status: "off",
    });
    expect(ui.text()).not.toContain("What to collect");
    expect(ui.find("source-settings-outdated")).toBeUndefined();
    expect(ui.find("source-settings-remove")).toBeDefined();
  });

  it("returns a value to the usual one, or an edit to what is saved", async () => {
    library.on("PATCH", SETTINGS, { settings: settings() });
    await open();
    await ui.act("source-setting-depth", "change", "5");
    await ui.act("source-setting-undo-depth");
    expect(ui.find("source-settings-omnesis-save")).toBeUndefined();
    await ui.act("source-setting-reset-depth");
    await ui.act("source-settings-omnesis-save");
    expect(patches()).toEqual([{ revision: "r1", unset: ["depth"] }]);
  });

  it("says under each setting where its value comes from and when a change applies", async () => {
    const base = settings();
    library.on(
      "GET",
      SETTINGS,
      settings({
        fields: base.fields.map((field) =>
          field.name === "depth" ? { ...field, change: "next-sync" } : field,
        ),
        shared: { ...base.shared, depth: { value: 2, origin: "default" } },
      }),
    );
    await open();
    const help = (name: string) => ui.get(`source-setting-${name}`).props.help;
    expect(help("depth")).toBe("Default · Applies the next time Omnesis collects.");
    expect(help("maxAge")).toBe("Inherited from all sources · Applies to new items.");
    expect(ui.find("source-setting-reset-depth")).toBeUndefined();
    await ui.act("source-setting-depth", "change", "5");
    expect(help("depth")).toBe("Changed, not saved yet · Applies the next time Omnesis collects.");
  });

  it("does not save a value the declaration forbids", async () => {
    await open();
    await ui.act("source-setting-depth", "change", "12");
    expect(ui.get("source-setting-depth").props.error).toBe("Depth must be at most 9.");
    expect(ui.get("source-settings-omnesis-save").props.disabled).toBe(true);
    await ui.act("source-settings-omnesis-discard");
    expect(ui.find("source-settings-omnesis-save")).toBeUndefined();
  });

  it("offers to read the source again for a setting that reaches older items", async () => {
    library.on("PATCH", SETTINGS, { settings: settings(), resyncStarted: true });
    await open();
    await ui.act("source-setting-maxAge", "change", "2y");
    await ui.act("source-settings-omnesis-save-resync");
    expect(patches()).toEqual([{ revision: "r1", set: { maxAge: "2y" }, resync: true }]);
    expect(ui.get("source-settings-omnesis-notice").props.title).toContain("reading the source");
  });

  it("keeps the edits when somebody else changed the settings meanwhile", async () => {
    library.on("PATCH", SETTINGS, () => {
      library.on("GET", SETTINGS, settings({ revision: "r9" }));
      library.on("PATCH", SETTINGS, { settings: settings({ revision: "r10" }) });
      throw refusal(409, "SETTINGS_CHANGED");
    });
    await open();
    await ui.act("source-setting-depth", "change", "5");
    await ui.act("source-settings-omnesis-save");
    expect(ui.get("source-settings-omnesis-notice").props.title).toContain("changed since");
    await ui.act("source-settings-omnesis-save");
    expect(patches().at(-1)).toEqual({ revision: "r9", set: { depth: "5" } });
  });

  it("marks the folder that the computer could not find", async () => {
    library.on("PATCH", SETTINGS, () => {
      const detail = [{ path: "folder", message: "That folder doesn’t exist." }];
      throw new LibraryRefusal(400, "INVALID_SETTINGS", "Refused.", { detail });
    });
    await open();
    await ui.act(`source-setting-folder-${THERE}`, "change", "/nowhere");
    await ui.act("source-settings-omnesis-save");
    expect(ui.get(`source-setting-folder-${THERE}`).props.error).toBe("That folder doesn’t exist.");
    expect(ui.get(`source-setting-folder-${HERE}`).props.error).toBeUndefined();
  });

  it("keeps advanced and fixed settings apart, and never shows a secret", async () => {
    await open();
    expect(ui.find("source-setting-token")).toBeUndefined();
    await ui.act("source-settings-advanced");
    expect(ui.get("source-setting-token").props).toMatchObject({
      input: "secret",
      value: "",
      placeholder: "Stored. Type to replace it.",
    });
    expect(ui.get("source-setting-account").props.value).toBe("Personal");
  });

  it("asks for an update when the library is too old for these settings, and stops asking", async () => {
    library.on("GET", SETTINGS, () => {
      throw refusal(404);
    });
    await open();
    expect(ui.get("source-settings-outdated").props.message).toContain("Update Omnesis");
    expect(ui.find("source-settings-omnesis-error")).toBeUndefined();
    const asked = library.to("GET", SETTINGS).length;
    await pass(ui, 30_000);
    expect(library.to("GET", SETTINGS)).toHaveLength(asked);
  });

  it("says why a source shows few settings, and reads them later when it cannot now", async () => {
    let answers = false;
    library.on("GET", SETTINGS, () => {
      if (!answers) throw refusal(503);
      return settings({ providerSettings: "legacy" });
    });
    await open();
    expect(ui.get("source-settings-omnesis-error").props).toMatchObject({
      kind: "failed",
      title: "Omnesis couldn’t open these settings",
    });
    answers = true;
    await ui.act("source-settings-omnesis-retry");
    expect(ui.get("source-settings-omnesis-note").props.text).toContain("older Omnesis");
  });
});

describe("importing older history", () => {
  const events = LibraryApi.prototype.events;
  afterEach(() => {
    LibraryApi.prototype.events = events;
  });

  beforeEach(() => {
    library.kinds = [
      kind("notes", "Notes", {
        historyImport: {
          label: "Import a backup",
          description: "Older notes from a backup file.",
          fields: [
            { key: "file", label: "Backup", type: "file", required: true },
            { key: "password", label: "Password", type: "secret" },
          ],
        },
      }),
    ];
    library.on("POST", `${PATH}/import-history`, { flowId: "h1" });
  });

  async function start(...reports: object[]): Promise<void> {
    LibraryApi.prototype.events = async function* () {
      for (const data of reports) {
        await Promise.resolve();
        yield { event: "message", data: JSON.stringify(data) };
      }
    };
    await open();
    await ui.act("source-settings-history");
    expect(ui.get("history-import-start").props.disabled).toBe(true);
    ui.results.set("pickFiles", ["/home/maya/backup.zip"]);
    await ui.act("history-file-browse");
    await ui.act("history-import-start");
  }

  it("follows the import to its result", async () => {
    await start(
      { type: "progress", processed: 10, total: 40 },
      { type: "complete", ok: true, imported: 38, skipped: 2 },
    );
    expect(library.to("POST", `${PATH}/import-history`)[0]!.body).toEqual({
      values: { file: "/home/maya/backup.zip" },
    });
    expect(ui.get("history-import-finished").props.message).toBe("38 imported · 2 skipped");
  });

  it("says that it lost track when the reports end early", async () => {
    await start({ type: "progress", processed: 10, total: 40 });
    expect(ui.get("history-import-failed").props.message).toContain("lost track");
    await ui.act("history-import-again");
    expect(ui.find("history-import-start")).toBeDefined();
  });

  it("keeps the form when the import does not start", async () => {
    library.on("POST", `${PATH}/import-history`, () => {
      throw refusal(502);
    });
    await start();
    expect(ui.get("history-import-error").props.title).toBe("The import didn’t start");
  });
});
