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
    }));
    library.on("GET", "/sources/notes:local/recent", { documents });
    await open();
    expect(ui.get("source-recent-d0").props.title).toBe("Untitled");
    expect(ui.text()).not.toContain("# Trail");
    expect(ui.find("source-recent-d5")).toBeUndefined();
    await ui.act("source-recent-more");
    expect(ui.find("source-recent-d5")).toBeDefined();
  });

  it("shows the picture of an item that has one", async () => {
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

  it("leads with Resume while it is paused", async () => {
    library.sources[0]!.enabled = false;
    library.on("PATCH", PATH, ({ body }: { body: unknown }) => {
      Object.assign(library.sources[0]!, body);
    });
    await open();
    expect(ui.get("source-settings-paused").props.title).toBe("Notes is paused");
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
    expect(ui.page.props.title).toMatch(/^Move /);
    await ui.act("source-move-confirm");
    expect(library.to("PATCH", PATH)[0]!.body).toEqual({
      deviceId: THERE,
      expectedRevision: "r3",
    });
    expect(ui.page.props.title).toBe("Notes moved");
  });

  it("adds another account of its kind", async () => {
    await open();
    expect(ui.get("source-settings-another-account").props.title).toBe("Add another account");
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
    expect(ui.get("source-settings-another-device").props.title).toBe("Set up on another device");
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
      kind: "info",
      title: "On Pocket: Waiting for a connection",
      message: "The device couldn’t connect. Sync will retry automatically.",
    });
    expect(ui.text()).not.toContain("NSURLErrorDomain");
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
    expect(ui.get("source-settings-outdated").props.title).toContain("Update Omnesis");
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
    expect(ui.find("source-settings-omnesis-error")).toBeDefined();
    answers = true;
    await pass(ui, 5_000);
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
