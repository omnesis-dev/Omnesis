// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));
const api = vi.hoisted(() => ({
  getAdminSources: vi.fn(),
  getSourceDescriptorsUnion: vi.fn(),
  listDevices: vi.fn(),
  resumeSource: vi.fn(),
}));
vi.mock("../api.js", async (original) => ({ ...(await original<object>()), ...api }));
const router = vi.hoisted(() => ({ navigate: vi.fn(() => true), replaceRoute: vi.fn(() => true) }));
vi.mock("../lib/router.js", () => router);

// @ts-expect-error — portal is plain JS without sibling declarations.
import { SourcePageActions } from "./source-page-actions.js";

const mail = {
  id: "mail-synth",
  name: "Synthetic mail",
  provider: { id: "synthetic", name: "Synthetic" },
  devices: [{ id: "studio", name: "Studio-Mini" }],
};
const row = {
  id: "mail-synth:maya@example.com",
  type: "mail-synth",
  deviceId: "studio",
  enabled: true,
  members: ["studio"],
  joinCandidates: [],
  multiDeviceMode: "exclusive",
};

describe("the buttons of a source's page", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;
  const onError = vi.fn();

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  async function mount() {
    await act(async () => render(h(SourcePageActions, { sourceId: row.id, onError }), host));
    await settle();
  }
  const buttons = () => [...host.querySelectorAll("button")] as HTMLButtonElement[];
  const labels = () => buttons().map((b) => b.textContent);

  beforeEach(() => {
    vi.clearAllMocks();
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
    api.getSourceDescriptorsUnion.mockResolvedValue({ items: [mail] });
    api.getAdminSources.mockResolvedValue({ items: [row] });
    api.listDevices.mockResolvedValue({
      items: [{ id: "studio", name: "Studio-Mini", kind: "collector", online: true }],
    });
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  test("another account opens the type's setup", async () => {
    await mount();
    expect(labels()).toEqual(["Add another account"]);
    await act(async () => buttons()[0].click());
    expect(router.navigate).toHaveBeenCalledWith("/portal/sources/add/mail-synth");
  });

  test("a paused source resumes in place", async () => {
    api.getAdminSources.mockResolvedValueOnce({ items: [{ ...row, enabled: false }] });
    api.resumeSource.mockResolvedValue({});
    await mount();
    expect(labels()).toEqual(["Resume sync", "Add another account"]);
    await act(async () => buttons()[0].click());
    await settle();
    expect(api.resumeSource).toHaveBeenCalledWith(row.id);
    expect(labels()).toEqual(["Add another account"]);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  test("a refused resume says why and keeps the button", async () => {
    api.getAdminSources.mockResolvedValue({ items: [{ ...row, enabled: false }] });
    api.resumeSource.mockRejectedValue(
      Object.assign(new Error("409"), { serverMessage: "The device is gone." }),
    );
    await mount();
    await act(async () => buttons()[0].click());
    await settle();
    expect(onError).toHaveBeenLastCalledWith("The device is gone.");
    expect(labels()).toContain("Resume sync");
  });

  test("a gateway that cannot describe the source shows no button and no error", async () => {
    api.getSourceDescriptorsUnion.mockRejectedValue(new Error("404"));
    await mount();
    expect(buttons()).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });
});
