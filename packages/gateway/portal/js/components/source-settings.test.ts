// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../api.js", () => ({
  getWebCapturePolicy: vi.fn(),
  setWebCaptureScreenshots: vi.fn(),
  getSourceSettings: vi.fn(),
  patchSourceSettings: vi.fn(),
}));

import {
  SourceSettingsModal,
  resyncSettingLabels,
  savedMessage,
  settingChanges,
  settingDraftProblems,
  settingGroups,
  settingSaveRequests,
  sourceCanResync,
  sourceHasSettingsDialog,
  sourceSettingsSections,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./source-settings.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { settingSizeText, settingValueProblem } from "./setting-field.js";
import {
  BrowserCaptureSettings,
  isBrowserCaptureDescriptor,
  isWebCaptureSource,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./browser-capture-settings.js";
import {
  getSourceSettings,
  getWebCapturePolicy,
  patchSourceSettings,
  setWebCaptureScreenshots,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "../api.js";

const PHOTOS = { id: "acme-photos:maya@example.com", type: "acme-photos" };
const mocked = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

const VIEW = {
  sourceId: PHOTOS.id,
  type: PHOTOS.type,
  accountId: "maya@example.com",
  revision: "r1",
  providerSettings: "declared",
  fields: [
    { name: "album", label: "Album", kind: "string", change: "resync", owner: "source" },
    { name: "account", label: "Account", kind: "string", change: "fixed", owner: "source", readOnly: "fixed" },
    { name: "cacheDir", label: "Cache folder", kind: "path", scope: "member", change: "next-sync", owner: "source" },
    { name: "syncInterval", label: "Sync every", kind: "string", change: "next-sync", owner: "omnesis", pattern: "^\\d+[smhd]$", patternHint: 'Use a duration such as "15m"', maxLength: 12 },
    { name: "documentPreviews", label: "Keep small image copies", kind: "boolean", default: true, change: "resync", owner: "omnesis" },
    { name: "attachmentMaxSizeBytes", label: "Largest attachment", kind: "number", advanced: true, change: "resync", owner: "omnesis" },
  ],
  shared: {
    album: { value: "Holidays", origin: "source" },
    account: { value: "maya", origin: "source" },
    syncInterval: { value: "30m", origin: "type" },
    documentPreviews: { value: true, origin: "default" },
  },
  members: [
    { deviceId: "dev-1", name: "desk-2", online: true, values: { cacheDir: { value: "/cache", origin: "device" } } },
  ],
};

describe("which settings a source has", () => {
  test("a source has its settings; the one browsers write to also has the browser's", () => {
    // The descriptor, not the source's name, says which source browsers write to.
    expect(isBrowserCaptureDescriptor({ id: "pages", setupGuide: "browser-extension" })).toBe(true);
    expect(isBrowserCaptureDescriptor({ id: "pages" })).toBe(false);
    const pages = { id: "pages", type: "pages", browserCapture: true };
    expect(isWebCaptureSource(pages)).toBe(true);
    expect(isWebCaptureSource({ id: "web", type: "web" })).toBe(false);
    expect(sourceSettingsSections(pages)).toEqual(["browser-capture", "settings"]);
    expect(sourceSettingsSections(PHOTOS)).toEqual(["settings"]);
  });

  test("a source the gateway says has no setting offers no Settings, unless browsers share theirs on it", () => {
    expect(sourceHasSettingsDialog(PHOTOS)).toBe(true);
    expect(sourceHasSettingsDialog({ ...PHOTOS, hasSettings: true })).toBe(true);
    expect(sourceHasSettingsDialog({ ...PHOTOS, hasSettings: false })).toBe(false);
    expect(sourceHasSettingsDialog({ ...PHOTOS, internal: true })).toBe(false);
    expect(sourceHasSettingsDialog({ ...PHOTOS, archived: true })).toBe(false);
    const pages = { id: "pages", type: "pages", browserCapture: true, hasSettings: false };
    expect(sourceHasSettingsDialog(pages)).toBe(true);
    expect(sourceSettingsSections(pages)).toEqual(["browser-capture"]);
  });

  test("a resync rides on a lone change, and follows several on its own for the whole source", () => {
    const shared = { set: { album: "Trips" } };
    const device = { deviceId: "dev-1", set: { cacheDir: "/elsewhere" } };
    expect(settingSaveRequests([shared, device], false)).toEqual([shared, device]);
    expect(settingSaveRequests([device], true)).toEqual([{ ...device, resync: true }]);
    expect(settingSaveRequests([shared, device], true)).toEqual([shared, device, { resync: true }]);
    expect(sourceCanResync(PHOTOS)).toBe(true);
    expect(sourceCanResync({ ...PHOTOS, resyncModes: ["in-place"] })).toBe(true);
    expect(sourceCanResync({ ...PHOTOS, resyncModes: [] })).toBe(false);
  });

  test("a saved change says what became of its resync, never that it failed", () => {
    const label = (name: string) => (name === "album" ? "Album" : name);
    const base = { suggested: [], resyncStarted: false, resyncPending: false, resyncRefused: null };
    expect(savedMessage(base, label, true)).toBe("Saved.");
    expect(savedMessage({ ...base, resyncPending: true }, label, true)).toContain(
      "once a device that hosts it connects",
    );
    expect(
      savedMessage({ ...base, resyncRefused: { code: "X", message: "It only receives pushes." } }, label, true),
    ).toBe("Saved. The source was not read again: It only receives pushes.");
    expect(savedMessage({ ...base, suggested: ["album"] }, label, true)).toContain("resync the source");
    expect(savedMessage({ ...base, suggested: ["album"] }, label, false)).toBe(
      "Saved. The change to Album applies to items collected from now on.",
    );
  });

  test("a byte count shows as a size beside its input", () => {
    const field = { name: "largest", label: "Largest", kind: "number", unit: "bytes" };
    expect(settingSizeText(field, "26214400")).toBe("25 MB");
    expect(settingSizeText({ ...field, default: 1048576 }, "")).toBe("1 MB");
    expect(settingSizeText(field, "")).toBeNull();
    expect(settingSizeText(field, "lots")).toBeNull();
    // From a gateway that sends no unit, the name says it.
    expect(settingSizeText({ name: "attachmentMaxSizeBytes", kind: "number" }, 1536)).toBe("1.5 kB");
    expect(settingSizeText({ name: "attachmentMaxSizeBytes", kind: "number", unit: "count" }, 1536)).toBeNull();
    expect(settingSizeText({ name: "maxItems", kind: "number" }, 1536)).toBeNull();
  });

  test("groups the source's own, Omnesis's and each device's, advanced ones on request", () => {
    const { groups, hidden } = settingGroups(VIEW, false);
    expect(groups.map((g: { key: string; fields: { name: string }[] }) => [g.key, g.fields.map((f) => f.name)])).toEqual([
      ["shared:source", ["album", "account"]],
      ["shared:omnesis", ["syncInterval", "documentPreviews"]],
      ["device:dev-1", ["cacheDir"]],
    ]);
    expect(hidden).toBe(1);
    expect(settingGroups(VIEW, true).groups[1].fields.map((f: { name: string }) => f.name)).toContain(
      "attachmentMaxSizeBytes",
    );
  });

  test("turns edits into one change per scope, shared first, and names what needs a resync", () => {
    const drafts = {
      "dev-1": { cacheDir: { value: "/other" } },
      shared: { album: { value: "Trips" }, syncInterval: { unset: true } },
    };
    expect(settingChanges(drafts)).toEqual([
      { set: { album: "Trips" }, unset: ["syncInterval"] },
      { deviceId: "dev-1", set: { cacheDir: "/other" } },
    ]);
    expect(settingChanges({ shared: {} })).toEqual([]);
    expect(resyncSettingLabels(VIEW, drafts)).toEqual(["Album"]);
  });
});

describe("drafts checked before saving", () => {
  test("names what is wrong with each drafted value, and nothing for a cleared one", () => {
    const problems = settingDraftProblems(VIEW, {
      shared: { syncInterval: { value: "often" }, album: { value: "Trips" } },
      "dev-1": { cacheDir: { unset: true } },
    });
    expect(problems).toEqual({ shared: { syncInterval: 'Use a duration such as "15m"' } });
    expect(settingDraftProblems(VIEW, { shared: { syncInterval: { value: "45m" } } })).toEqual({});
    expect(
      settingDraftProblems(VIEW, { shared: { syncInterval: { value: "1234567890123m" } } }).shared
        ?.syncInterval,
    ).toBeTruthy();
  });
});

describe("rendered", () => {
  let host: HTMLElement;
  let originalDocument: Document | undefined;
  let originalWindow: (Window & typeof globalThis) | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
    vi.clearAllMocks();
  });

  const checkbox = () => host.querySelector("input[type=checkbox]") as HTMLInputElement;
  const change = async (box: HTMLInputElement, checked: boolean) => {
    box.checked = checked;
    await act(async () => {
      box.dispatchEvent(new (globalThis.window as unknown as typeof globalThis).Event("change"));
    });
  };
  const ready = () =>
    vi.waitFor(() => expect(Boolean(checkbox().disabled)).toBe(false));

  test("the browser capture card shows the shared switch and flips it", async () => {
    mocked(getWebCapturePolicy).mockResolvedValue({ screenshots: { enabled: false } });
    mocked(setWebCaptureScreenshots).mockResolvedValue({ screenshots: { enabled: true } });
    await act(async () => {
      render(h(BrowserCaptureSettings, {}), host);
    });
    await ready();
    // linkedom reports an unset boolean property as undefined; a browser says false.
    expect(Boolean(checkbox().checked)).toBe(false);
    expect(host.textContent).toContain("Screenshots are not redacted");
    await change(checkbox(), true);
    expect(setWebCaptureScreenshots).toHaveBeenCalledWith(true);
    expect(Boolean(checkbox().checked)).toBe(true);
  });

  test("a gateway without its preview store shows screenshots as unavailable", async () => {
    mocked(getWebCapturePolicy).mockResolvedValue({
      screenshots: { enabled: false, available: false },
    });
    await act(async () => {
      render(h(BrowserCaptureSettings, {}), host);
    });
    await vi.waitFor(() =>
      expect(host.querySelector("[role=status]")?.textContent).toContain(
        "The preview store could not be opened",
      ),
    );
    expect(Boolean(checkbox().disabled)).toBe(true);
  });

  test("a refused screenshot edit is shown", async () => {
    mocked(getWebCapturePolicy).mockResolvedValue({ screenshots: { enabled: false } });
    mocked(setWebCaptureScreenshots).mockRejectedValue(
      new Error("Pair a browser before changing its capture settings"),
    );
    await act(async () => {
      render(h(BrowserCaptureSettings, {}), host);
    });
    await ready();
    await change(checkbox(), true);
    expect(host.querySelector("[role=alert]")?.textContent).toBe(
      "Pair a browser before changing its capture settings",
    );
  });

  test("shows each setting with where its value comes from, and a fixed one read-only", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    await act(async () => {
      render(h(SourceSettingsModal, { source: PHOTOS, label: "Photos", sections: ["settings"], onClose: () => {} }), host);
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Source settings"));
    expect(host.textContent).toContain("Photos settings");
    expect(host.textContent).toContain("Inherited from all sources of this type");
    expect(host.textContent).toContain("Defines this source.");
    expect(host.textContent).toContain("On desk-2");
    expect(host.querySelector(".setting-row-readonly")?.textContent).toBe("maya");
    expect(host.textContent).toContain("Show 1 advanced settings");
    // Nothing is offered to save before anything changes.
    expect(host.textContent).not.toContain("Save and resync");
  });

  const typeInto = async (input: HTMLInputElement, value: string) => {
    input.value = value;
    await act(async () => {
      input.dispatchEvent(new (globalThis.window as unknown as typeof globalThis).Event("input"));
    });
  };
  const click = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    if (!button) throw new Error(`no button ${label}`);
    await act(async () => {
      button.dispatchEvent(new (globalThis.window as unknown as typeof globalThis).Event("click"));
    });
  };

  test("a change that needs a resync offers to save with one, and sends the revision it read", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    mocked(patchSourceSettings).mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        settings: { ...VIEW, revision: "r2", shared: { ...VIEW.shared, album: { value: "Trips", origin: "source" } } },
        resyncSuggested: [],
        resyncStarted: true,
      },
    });
    await act(async () => {
      render(h(SourceSettingsModal, { source: PHOTOS, label: "Photos", sections: ["settings"], onClose: () => {} }), host);
    });
    await vi.waitFor(() => expect(host.querySelector("input[type=text]")).not.toBeNull());
    await typeInto(host.querySelector("input[type=text]") as HTMLInputElement, "Trips");
    expect(host.textContent).toContain("Not saved yet");
    await click("Save and resync");
    expect(patchSourceSettings).toHaveBeenCalledWith(PHOTOS.id, {
      revision: "r1",
      set: { album: "Trips" },
      resync: true,
    });
    await vi.waitFor(() =>
      expect(host.querySelector("[role=status]")?.textContent).toContain("read again in place"),
    );
  });

  test("emptying the source's own value saves it as cleared, not as an empty value", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    mocked(patchSourceSettings).mockResolvedValue({
      ok: true,
      status: 200,
      body: { settings: { ...VIEW, revision: "r2" }, resyncSuggested: ["album"], resyncStarted: false },
    });
    await act(async () => {
      render(h(SourceSettingsModal, { source: PHOTOS, label: "Photos", sections: ["settings"], onClose: () => {} }), host);
    });
    await vi.waitFor(() => expect(host.querySelector("input[type=text]")).not.toBeNull());
    await typeInto(host.querySelector("input[type=text]") as HTMLInputElement, "");
    expect(host.textContent).toContain("inherited");
    await click("Save");
    expect(patchSourceSettings).toHaveBeenCalledWith(PHOTOS.id, { revision: "r1", unset: ["album"] });
  });

  test("a save across the source and a device keeps every resync suggestion", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    mocked(patchSourceSettings)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { settings: { ...VIEW, revision: "r2" }, resyncSuggested: ["album"], resyncStarted: false },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { settings: { ...VIEW, revision: "r3" }, resyncSuggested: [], resyncStarted: false },
      });
    await act(async () => {
      render(h(SourceSettingsModal, { source: PHOTOS, label: "Photos", sections: ["settings"], onClose: () => {} }), host);
    });
    await vi.waitFor(() => expect(host.querySelectorAll("input[type=text]").length).toBeGreaterThan(2));
    const inputs = [...host.querySelectorAll("input[type=text]")] as HTMLInputElement[];
    await typeInto(inputs[0]!, "Trips");
    await typeInto(inputs.at(-1)!, "/elsewhere");
    await click("Save");
    expect(patchSourceSettings).toHaveBeenNthCalledWith(1, PHOTOS.id, { revision: "r1", set: { album: "Trips" } });
    expect(patchSourceSettings).toHaveBeenNthCalledWith(2, PHOTOS.id, {
      revision: "r2",
      deviceId: "dev-1",
      set: { cacheDir: "/elsewhere" },
    });
    await vi.waitFor(() => expect(host.querySelector("[role=status]")?.textContent).toContain("Album"));
  });

  test("a value its declaration refuses is marked under the field and cannot be saved", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    await act(async () => {
      render(h(SourceSettingsModal, { source: PHOTOS, label: "Photos", sections: ["settings"], onClose: () => {} }), host);
    });
    await vi.waitFor(() => expect(host.querySelectorAll("input[type=text]").length).toBeGreaterThan(1));
    const interval = [...host.querySelectorAll(".setting-row")]
      .find((row) => row.textContent?.includes("Sync every"))
      ?.querySelector("input") as HTMLInputElement;
    await typeInto(interval, "often");
    expect(host.querySelector(".setting-row.has-error .setting-row-error")?.textContent).toBe(
      'Use a duration such as "15m"',
    );
    const save = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save");
    expect(save?.disabled).toBe(true);
    await typeInto(interval, "45m");
    expect(host.querySelector(".setting-row.has-error")).toBeNull();
    expect(save?.disabled).toBe(false);
    expect(patchSourceSettings).not.toHaveBeenCalled();
  });

  test("a refused change is shown and kept to try again", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    mocked(patchSourceSettings).mockResolvedValue({
      ok: false,
      status: 400,
      body: { error: "album: Album must be shorter", code: "VALIDATION_ERROR" },
    });
    await act(async () => {
      render(h(SourceSettingsModal, { source: PHOTOS, label: "Photos", sections: ["settings"], onClose: () => {} }), host);
    });
    await vi.waitFor(() => expect(host.querySelector("input[type=text]")).not.toBeNull());
    await typeInto(host.querySelector("input[type=text]") as HTMLInputElement, "Trips");
    await click("Save");
    await vi.waitFor(() =>
      expect(host.querySelector("[role=alert]")?.textContent).toContain("Album must be shorter"),
    );
    expect(host.textContent).toContain("Not saved yet");
  });

  const openDialog = async (source: object = PHOTOS, onClose: () => void = () => {}) => {
    await act(async () => {
      render(h(SourceSettingsModal, { source, label: "Photos", sections: ["settings"], onClose }), host);
    });
  };
  const rowInput = (label: string) =>
    [...host.querySelectorAll(".setting-row")]
      .find((row) => row.querySelector(".setting-row-label")?.textContent === label)
      ?.querySelector("input, textarea") as HTMLInputElement;

  test("a save and resync across the source and a device resyncs the whole source last, alone", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    const ok = (revision: string, extra: object = {}) => ({
      ok: true,
      status: 200,
      body: { settings: { ...VIEW, revision }, resyncSuggested: [], resyncStarted: false, ...extra },
    });
    mocked(patchSourceSettings)
      .mockResolvedValueOnce(ok("r2"))
      .mockResolvedValueOnce(ok("r3"))
      .mockResolvedValueOnce(ok("r3", { resyncStarted: true }));
    await openDialog();
    await vi.waitFor(() => expect(rowInput("Album")).toBeDefined());
    await typeInto(rowInput("Album"), "Trips");
    await typeInto(rowInput("Cache folder"), "/elsewhere");
    await click("Save and resync");
    expect(patchSourceSettings).toHaveBeenNthCalledWith(1, PHOTOS.id, { revision: "r1", set: { album: "Trips" } });
    expect(patchSourceSettings).toHaveBeenNthCalledWith(2, PHOTOS.id, {
      revision: "r2",
      deviceId: "dev-1",
      set: { cacheDir: "/elsewhere" },
    });
    expect(patchSourceSettings).toHaveBeenNthCalledWith(3, PHOTOS.id, { resync: true });
    await vi.waitFor(() =>
      expect(host.querySelector("[role=status]")?.textContent).toContain("read again in place"),
    );
  });

  test("a refused resync still reports the values as saved", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    mocked(patchSourceSettings).mockResolvedValue({
      ok: true,
      status: 200,
      body: {
        settings: { ...VIEW, revision: "r2" },
        resyncSuggested: ["album"],
        resyncStarted: false,
        resyncRefused: { code: "RESYNC_UNSUPPORTED", message: "Its data is only pushed to the gateway." },
      },
    });
    await openDialog();
    await vi.waitFor(() => expect(rowInput("Album")).toBeDefined());
    await typeInto(rowInput("Album"), "Trips");
    await click("Save and resync");
    await vi.waitFor(() =>
      expect(host.querySelector("[role=status]")?.textContent?.trim()).toBe(
        "Saved. The source was not read again: Its data is only pushed to the gateway.",
      ),
    );
    expect(host.querySelector("[role=alert]")).toBeNull();
    expect(host.textContent).not.toContain("Not saved yet");
  });

  test("a source that cannot be read again offers no Save and resync", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    await openDialog({ ...PHOTOS, resyncModes: [] });
    await vi.waitFor(() => expect(rowInput("Album")).toBeDefined());
    await typeInto(rowInput("Album"), "Trips");
    const labels = [...host.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).toContain("Save");
    expect(labels).not.toContain("Save and resync");
    expect(host.textContent).not.toContain("Save and resync reads it again");
  });

  test("emptying an inherited value keeps the field empty and saves nothing", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    await openDialog();
    await vi.waitFor(() => expect(rowInput("Sync every")).toBeDefined());
    expect(rowInput("Sync every").value).toBe("30m");
    await typeInto(rowInput("Sync every"), "");
    // The input stays empty, showing the value that goes on applying.
    expect(rowInput("Sync every").value).toBe("");
    expect(rowInput("Sync every").getAttribute("placeholder")).toBe("30m");
    expect(host.textContent).toContain("Will use the inherited value");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Save")).toBe(false);
    await click("Undo");
    expect(rowInput("Sync every").value).toBe("30m");
  });

  test("with no host connected, says which settings wait for one", async () => {
    mocked(getSourceSettings).mockResolvedValue({ ...VIEW, providerSettings: "unavailable" });
    await openDialog();
    await vi.waitFor(() => expect(host.textContent).toContain("No device that hosts this source is connected"));
    expect(host.textContent).toContain("Omnesis settings can be changed now");
  });

  test("when nothing has described the source, says no setting can be changed", async () => {
    mocked(getSourceSettings).mockResolvedValue({
      ...VIEW,
      providerSettings: "unavailable",
      fields: VIEW.fields.map((field) =>
        field.owner === "omnesis" ? { ...field, readOnly: "unavailable" } : field,
      ),
    });
    await openDialog();
    await vi.waitFor(() => expect(host.textContent).toContain("No device has described this source yet"));
    expect(host.textContent).not.toContain("Omnesis settings can be changed now");
  });

  test("with only advanced settings, offers them without saying there are none", async () => {
    mocked(getSourceSettings).mockResolvedValue({
      ...VIEW,
      fields: VIEW.fields.filter((field) => field.advanced),
      members: [],
    });
    await openDialog();
    await vi.waitFor(() => expect(host.textContent).toContain("Show 1 advanced settings"));
    expect(host.textContent).not.toContain("no settings to change");
    await click("Show 1 advanced settings");
    expect(host.querySelector(".setting-row-size")).toBeNull();
    await typeInto(rowInput("Largest attachment"), "26214400");
    expect(host.querySelector(".setting-row-size")?.textContent).toBe("25 MB");
  });

  test("closing with unsaved edits asks first", async () => {
    mocked(getSourceSettings).mockResolvedValue(VIEW);
    const onClose = vi.fn();
    const confirm = vi.fn(() => false);
    (globalThis.window as unknown as { confirm: typeof confirm }).confirm = confirm;
    await openDialog(PHOTOS, onClose);
    await vi.waitFor(() => expect(rowInput("Album")).toBeDefined());
    const closeButton = () => host.querySelector(".modal-close") as HTMLButtonElement;
    const pressClose = async () =>
      act(async () => {
        closeButton().dispatchEvent(new (globalThis.window as unknown as typeof globalThis).Event("click"));
      });
    // Nothing edited: it closes without asking.
    await pressClose();
    expect(confirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    await typeInto(rowInput("Album"), "Trips");
    await pressClose();
    expect(confirm).toHaveBeenCalledWith("Discard the changes you have not saved?");
    expect(onClose).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    await pressClose();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("checking a value before it is sent", () => {
  test("a number's range, a choice's options and a pattern, with the declared hint", () => {
    const pages = { name: "pages", label: "Pages", kind: "number", integer: true, min: 1, max: 50 };
    expect(settingValueProblem(pages, "20")).toBeNull();
    expect(settingValueProblem(pages, "many")).toContain("number");
    expect(settingValueProblem(pages, "2.5")).toContain("whole");
    expect(settingValueProblem(pages, "0")).toContain("at least 1");
    const mode = { name: "mode", label: "Mode", kind: "select", options: [{ value: "a", label: "A" }] };
    expect(settingValueProblem(mode, "b")).toContain("Mode");
    const every = { name: "every", label: "Sync every", kind: "string", pattern: "^\\d+[mhd]$", patternHint: "Use a duration" };
    expect(settingValueProblem(every, "2h")).toBeNull();
    expect(settingValueProblem(every, "soon")).toBe("Use a duration");
    expect(settingValueProblem(every, "")).toBeNull();
  });
});
