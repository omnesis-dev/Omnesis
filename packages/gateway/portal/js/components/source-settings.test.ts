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
  settingChanges,
  settingDraftProblems,
  settingGroups,
  sourceSettingsSections,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./source-settings.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { settingValueProblem } from "./setting-field.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { BrowserCaptureSettings, isWebCaptureSource } from "./browser-capture-settings.js";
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
    { name: "documentPreviews", label: "Save previews", kind: "boolean", default: true, change: "resync", owner: "omnesis" },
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
  test("every source has its settings; the web capture source also has the browser's", () => {
    expect(isWebCaptureSource({ id: "web", type: "web" })).toBe(true);
    expect(isWebCaptureSource({ id: "omnesis-notes" })).toBe(false);
    expect(sourceSettingsSections({ id: "web", type: "web" })).toEqual([
      "browser-capture",
      "settings",
    ]);
    expect(sourceSettingsSections(PHOTOS)).toEqual(["settings"]);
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
