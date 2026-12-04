// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../api.js", () => ({
  getWebCapturePolicy: vi.fn(),
  setWebCaptureScreenshots: vi.fn(),
  getAdminConfig: vi.fn(),
  patchAdminConfig: vi.fn(),
}));

import {
  SourceSettingsModal,
  effectiveDocumentPreviews,
  sourceSettingsSections,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./source-settings.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { BrowserCaptureSettings, isWebCaptureSource } from "./browser-capture-settings.js";
import {
  getAdminConfig,
  getWebCapturePolicy,
  patchAdminConfig,
  setWebCaptureScreenshots,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "../api.js";

const PHOTOS = { id: "acme-photos:maya@example.com", type: "acme-photos" };
const mocked = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

describe("which settings a source has", () => {
  test("the web capture source has the browser capture settings", () => {
    expect(isWebCaptureSource({ id: "web", type: "web" })).toBe(true);
    expect(isWebCaptureSource({ id: "omnesis-notes" })).toBe(false);
    expect(sourceSettingsSections({ id: "web", type: "web" }, new Set())).toEqual([
      "browser-capture",
    ]);
  });

  test("a source whose type declares previews has the previews switch, and others have none", () => {
    expect(sourceSettingsSections(PHOTOS, new Set(["acme-photos"]))).toEqual(["document-previews"]);
    expect(sourceSettingsSections(PHOTOS, new Set(["acme-mail"]))).toEqual([]);
    expect(sourceSettingsSections(PHOTOS, undefined)).toEqual([]);
  });
});

describe("effectiveDocumentPreviews", () => {
  test("is on when nothing is set", () => {
    expect(effectiveDocumentPreviews({}, PHOTOS.id, PHOTOS.type)).toBe(true);
    expect(effectiveDocumentPreviews(undefined, PHOTOS.id, PHOTOS.type)).toBe(true);
  });

  test("follows the most specific setting: the source, then its type, then the default", () => {
    const sources = (s: Record<string, unknown>) => ({ sources: s });
    expect(
      effectiveDocumentPreviews(
        sources({ default: { documentPreviews: false } }),
        PHOTOS.id,
        PHOTOS.type,
      ),
    ).toBe(false);
    expect(
      effectiveDocumentPreviews(
        sources({ default: { documentPreviews: false }, "acme-photos": { documentPreviews: true } }),
        PHOTOS.id,
        PHOTOS.type,
      ),
    ).toBe(true);
    expect(
      effectiveDocumentPreviews(
        sources({
          "acme-photos": { documentPreviews: true },
          [PHOTOS.id]: { documentPreviews: false },
        }),
        PHOTOS.id,
        PHOTOS.type,
      ),
    ).toBe(false);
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

  test("the previews switch reads the effective setting and writes the source's own", async () => {
    mocked(getAdminConfig).mockResolvedValue({ config: { sources: {} }, version: 1 });
    mocked(patchAdminConfig).mockResolvedValue({
      ok: true,
      status: 200,
      body: { config: { sources: { [PHOTOS.id]: { documentPreviews: false } } }, version: 2 },
    });
    await act(async () => {
      render(
        h(SourceSettingsModal, {
          source: PHOTOS,
          label: "Photos",
          sections: ["document-previews"],
          onClose: () => {},
        }),
        host,
      );
    });
    await ready();
    expect(host.textContent).toContain("Photos settings");
    expect(host.textContent).toContain("Save previews");
    expect(host.textContent).not.toContain("Save a screenshot of each page");
    // linkedom keeps Preact's `checked` as an attribute, not a property.
    expect(checkbox().hasAttribute("checked")).toBe(true);

    await change(checkbox(), false);
    expect(patchAdminConfig).toHaveBeenCalledWith({
      sources: { [PHOTOS.id]: { documentPreviews: false } },
    });
    expect(Boolean(checkbox().disabled)).toBe(false);
    expect(host.querySelector("[role=alert]")).toBeNull();
  });

  test("a refused previews edit is shown", async () => {
    mocked(getAdminConfig).mockResolvedValue({ config: {}, version: 1 });
    mocked(patchAdminConfig).mockResolvedValue({
      ok: false,
      status: 400,
      body: { error: "Validation failed" },
    });
    await act(async () => {
      render(
        h(SourceSettingsModal, {
          source: PHOTOS,
          label: "Photos",
          sections: ["document-previews"],
          onClose: () => {},
        }),
        host,
      );
    });
    await ready();
    await change(checkbox(), false);
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Validation failed");
  });
});
