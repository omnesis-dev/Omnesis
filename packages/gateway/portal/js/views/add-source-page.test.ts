// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Adding a source as a routed page: the address names the picked type,
// the way back returns to the catalogue and then to the Sources list, leaving
// cancels a running sign-in, and an address the catalogue cannot serve says so.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));

const api = vi.hoisted(() => ({
  addSource: vi.fn(),
  cancelAuthFlow: vi.fn(),
  discoverSourceAccounts: vi.fn(),
  enableSourceMultiDeviceMode: vi.fn(),
  finalizeReauth: vi.fn(),
  getAdminConfig: vi.fn(),
  getAdminSources: vi.fn(),
  getCredentialsStatus: vi.fn(),
  getSourceDescriptorsUnion: vi.fn(),
  getSourcesSnapshot: vi.fn(),
  joinSourceMember: vi.fn(),
  listDevices: vi.fn(),
  moveSourceToDevice: vi.fn(),
  resolveSourceAccount: vi.fn(),
  resumeSource: vi.fn(),
  setProviderCredentials: vi.fn(),
  startAuthFlow: vi.fn(),
  submitAuthFlowCode: vi.fn(),
  submitAuthFlowWidgetResult: vi.fn(),
  updateSourceMemberConfig: vi.fn(),
  validateSourceParam: vi.fn(),
}));
vi.mock("../api.js", () => api);

const router = vi.hoisted(() => ({
  navigate: vi.fn(() => true),
  replaceRoute: vi.fn(() => true),
}));
vi.mock("../lib/router.js", () => router);

const format = vi.hoisted(() => ({
  refreshSourceMeta: vi.fn(async () => {}),
  sourceIcon: () => "",
}));
vi.mock("../lib/format.js", () => format);

// @ts-expect-error — portal is plain JS without sibling declarations.
import { ADD_SOURCE_PATH, AddSourceFlow, AddSourcePage } from "./add-source.js";

const notes = {
  id: "notes-synth",
  name: "Synthetic notes",
  description: "Fictional local notes",
  provider: { id: "synthetic", name: "Synthetic" },
  authType: "local",
  hasDiscover: true,
  devices: [{ id: "studio", name: "Studio-Mini" }],
};
const mail = {
  id: "mail-synth",
  name: "Synthetic mail",
  description: "Fictional mailbox",
  provider: { id: "synthetic", name: "Synthetic" },
  authType: "oauth",
  hasAuthFlow: true,
  devices: [{ id: "studio", name: "Studio-Mini" }],
};
const journal = {
  id: "journal-synth",
  name: "Synthetic journal",
  description: "Fictional single-account journal",
  provider: { id: "synthetic", name: "Synthetic" },
  authType: "local",
  singleInstance: true,
  devices: [{ id: "studio", name: "Studio-Mini" }],
};
const journalSource = {
  id: "journal-synth:local",
  type: "journal-synth",
  accountId: "local",
  deviceId: "studio",
  enabled: true,
  members: ["studio"],
  joinCandidates: [],
  multiDeviceMode: "exclusive",
};
const devices = [{ id: "studio", name: "Studio-Mini", kind: "collector", online: true, revokedAt: null }];

/** A stand-in EventSource: the auth flow opens one per running sign-in. */
class FakeEventSource {
  static CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = 1;
  closed = false;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.opened.push(this);
  }
  private listener: ((event: { data: string }) => void) | null = null;
  addEventListener(name: string, listener: (event: { data: string }) => void) {
    if (name === "auth") this.listener = listener;
  }
  /** Deliver one sign-in event, as the gateway streams it. */
  deliver(payload: unknown) {
    this.listener?.({ data: JSON.stringify(payload) });
  }
  close() {
    this.closed = true;
  }
}

let host: HTMLElement;
let originalDocument: typeof globalThis.document | undefined;
let originalWindow: typeof globalThis.window | undefined;

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function button(label: string) {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  expect(found, `button "${label}"`).toBeTruthy();
  return found as HTMLButtonElement;
}

async function click(label: string) {
  await act(async () => button(label).click());
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  FakeEventSource.opened = [];
  originalDocument = globalThis.document;
  originalWindow = globalThis.window;
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  Object.assign(globalThis, { document: parsed.document, window: parsed.window });
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("history", { back: vi.fn() });
  host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  api.getSourceDescriptorsUnion.mockResolvedValue({ items: [notes, mail, journal] });
  api.getAdminSources.mockResolvedValue({ items: [journalSource] });
  api.listDevices.mockResolvedValue({ items: devices });
  api.getSourcesSnapshot.mockResolvedValue({ configured: {} });
  api.discoverSourceAccounts.mockResolvedValue({ accounts: ["maya@example.com"] });
  api.addSource.mockResolvedValue({ sourceIds: ["notes-synth:maya@example.com"] });
  api.getCredentialsStatus.mockResolvedValue({ items: [] });
  api.startAuthFlow.mockResolvedValue({ flowId: "flow-1" });
  api.cancelAuthFlow.mockResolvedValue({});
});

afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
  if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else globalThis.document = originalDocument;
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else globalThis.window = originalWindow;
});

describe("the routed page binds the flow to history", () => {
  async function page(sourceType: string | null) {
    await act(async () => render(h(AddSourcePage, { sourceType }), host));
    await settle();
  }

  test("a tile pushes its type's address, and the way back pops it", async () => {
    await page(null);
    await click("Synthetic notes");
    expect(router.navigate).toHaveBeenCalledWith(`${ADD_SOURCE_PATH}/notes-synth`);
    // The type's flow starts only once the address names it.
    expect(api.getSourcesSnapshot).not.toHaveBeenCalled();

    await page("notes-synth");
    expect(api.getSourcesSnapshot).toHaveBeenCalledWith("studio");
    await click("Choose another source");
    expect(history.back).toHaveBeenCalledTimes(1);
    expect(router.replaceRoute).not.toHaveBeenCalled();
  });

  test("a type opened from its address goes back by replacing it with the catalogue", async () => {
    await page("notes-synth");
    await click("Choose another source");
    expect(history.back).not.toHaveBeenCalled();
    expect(router.replaceRoute).toHaveBeenCalledWith(ADD_SOURCE_PATH);
  });

  test("the catalogue's way back is the Sources list", async () => {
    await page(null);
    await click("Back to sources");
    expect(router.navigate).toHaveBeenCalledWith("/portal/sources");
  });

  test("the filter narrows the catalogue and survives a visit to a type", async () => {
    await page(null);
    const filter = () => host.querySelector(".add-source-filter") as HTMLInputElement;
    await act(async () => {
      filter().value = "mail";
      filter().dispatchEvent(new window.Event("input"));
    });
    const names = () => [...host.querySelectorAll(".add-source-tile-name")].map((n) => n.textContent);
    expect(names()).toEqual(["Synthetic mail"]);
    await page("notes-synth");
    await page(null);
    expect(filter().value).toBe("mail");
    expect(names()).toEqual(["Synthetic mail"]);
  });

  test("finishing replaces the type's address with the Sources list and refreshes source icons", async () => {
    await page("notes-synth");
    await click("Continue");
    expect(api.addSource).toHaveBeenCalledWith({
      deviceId: "studio",
      descriptorId: "notes-synth",
      accountIds: ["maya@example.com"],
      params: undefined,
    });
    expect(format.refreshSourceMeta).toHaveBeenCalled();
    expect(host.textContent).toContain("Synthetic notes added.");
    await click("Done");
    expect(router.replaceRoute).toHaveBeenCalledWith("/portal/sources");
  });
});

describe("signing in to an account that is already set up", () => {
  const mailSource = {
    ...journalSource,
    id: "mail-synth:maya@example.com",
    type: "mail-synth",
    accountId: "maya@example.com",
  };

  async function signIn(source: Record<string, unknown>) {
    api.getAdminSources.mockResolvedValue({ items: [source] });
    await act(async () => render(h(AddSourcePage, { sourceType: "mail-synth" }), host));
    await settle();
    // What is configured loads before the type's flow starts.
    await settle();
    expect(FakeEventSource.opened).toHaveLength(1);
    await act(async () =>
      FakeEventSource.opened[0].deliver({
        type: "complete",
        ok: true,
        accountId: "maya@example.com",
      }),
    );
    await settle();
    await settle();
  }

  test("reads as a renewed connection, and the running source picks it up", async () => {
    api.finalizeReauth.mockResolvedValue({});
    await signIn(mailSource);
    expect(api.finalizeReauth).toHaveBeenCalledWith({
      deviceId: "studio",
      providerType: "synthetic",
      accountId: "maya@example.com",
    });
    expect(host.textContent).toContain("Signed in again to mail-synth:maya@example.com");
    expect(host.querySelector(".sources-banner-v2.error")).toBeNull();
    expect(api.addSource).not.toHaveBeenCalled();
  });

  test("a source that could not pick the sign-in up, or is paused, still says so", async () => {
    api.finalizeReauth.mockRejectedValue(new Error("The collector is offline"));
    await signIn(mailSource);
    expect(host.querySelector(".sources-banner-v2.error")?.textContent).toContain(
      "The collector is offline",
    );

    await act(() => render(null, host));
    FakeEventSource.opened = [];
    api.finalizeReauth.mockClear();
    await signIn({ ...mailSource, enabled: false });
    expect(api.finalizeReauth).not.toHaveBeenCalled();
    expect(host.textContent).toContain("resume it from the Sources page");
  });
});

describe("each address gets its own flow", () => {
  const nav = {
    onSelectType: vi.fn(),
    onBackToCatalogue: vi.fn(),
    onLeave: vi.fn(),
    onFinish: vi.fn(),
    onAdded: vi.fn(),
  };

  /** Render the flow for an address, keyed by it as the routed page keys it. */
  async function flow(sourceType: string | null) {
    await act(async () =>
      render(h(AddSourceFlow, { key: sourceType ?? "", sourceType, ...nav }), host),
    );
    await settle();
  }

  test("the catalogue spans every type, a configured single-account one inert", async () => {
    await flow(null);
    expect(host.querySelector("h1")?.textContent).toBe("Add a source");
    const tiles = [...host.querySelectorAll(".add-source-tile")];
    expect(tiles.map((t) => t.querySelector(".add-source-tile-name")?.textContent)).toEqual([
      "Synthetic journal",
      "Synthetic mail",
      "Synthetic notes",
    ]);
    await act(async () => button("Synthetic journal").click());
    expect(nav.onSelectType).not.toHaveBeenCalled();
  });

  test("the catalogue sorts descriptors by name regardless of discovery order", async () => {
    api.getSourceDescriptorsUnion.mockResolvedValue({ items: [notes, mail, journal] });
    await flow(null);
    const tiles = [...host.querySelectorAll(".add-source-tile")];
    expect(tiles.map((tile) => tile.querySelector(".add-source-tile-name")?.textContent)).toEqual([
      "Synthetic journal",
      "Synthetic mail",
      "Synthetic notes",
    ]);
  });

  test("a type's address names it in the heading and runs its flow", async () => {
    await flow("notes-synth");
    expect(host.querySelector("h1")?.textContent).toContain("Synthetic notes");
    expect(host.querySelector(".add-source-page-meta")?.textContent).toContain("Synthetic");
    expect(host.textContent).toContain("Found 1 account.");
    expect(host.querySelector(".add-source-page")?.classList.contains("is-catalogue")).toBe(false);
  });

  test("an address for a type no collector offers says so, and the catalogue still opens", async () => {
    await flow("does-not-exist");
    expect(host.textContent).toContain("No connected collector offers a source called “does-not-exist”.");
    await click("Back");
    expect(nav.onBackToCatalogue).toHaveBeenCalled();
    await flow(null);
    expect(host.querySelectorAll(".add-source-tile")).toHaveLength(3);
  });

  test("an address for a configured single-account type explains rather than starting a flow", async () => {
    await flow("journal-synth");
    expect(host.textContent).toContain("Synthetic journal is already set up on Studio-Mini");
    expect(api.getSourcesSnapshot).not.toHaveBeenCalled();
  });

  test("a type no collector hosts reports it, and leaves the catalogue usable afterwards", async () => {
    api.getSourceDescriptorsUnion.mockResolvedValue({ items: [{ ...notes, devices: [] }, mail] });
    await flow("notes-synth");
    expect(host.textContent).toContain('No online collector hosts "notes-synth".');
    await flow(null);
    expect(host.querySelectorAll(".add-source-tile")).toHaveLength(2);
  });

  test("returning to the catalogue mid sign-in cancels the flow on the gateway", async () => {
    await flow("mail-synth");
    expect(api.startAuthFlow).toHaveBeenCalledWith(
      expect.objectContaining({ sourceType: "mail-synth", deviceId: "studio" }),
    );
    expect(FakeEventSource.opened).toHaveLength(1);

    await flow(null);
    expect(api.cancelAuthFlow).toHaveBeenCalledWith("flow-1");
    expect(FakeEventSource.opened[0].closed).toBe(true);
    expect(host.querySelectorAll(".add-source-tile")).toHaveLength(3);
    expect(host.querySelector(".add-source-page")?.classList.contains("is-catalogue")).toBe(true);
  });

  test("leaving the page mid sign-in cancels the flow on the gateway", async () => {
    await flow("mail-synth");
    await act(async () => render(null, host));
    await settle();
    expect(api.cancelAuthFlow).toHaveBeenCalledWith("flow-1");
  });

  test("leaving while a sign-in is still starting cancels the flow the gateway then creates", async () => {
    let finishStart!: (value: { flowId: string }) => void;
    api.startAuthFlow.mockReturnValue(new Promise((resolve) => { finishStart = resolve; }));
    await flow("mail-synth");
    expect(api.startAuthFlow).toHaveBeenCalled();
    await act(async () => render(null, host));
    finishStart({ flowId: "flow-late" });
    await settle();
    expect(api.cancelAuthFlow).toHaveBeenCalledWith("flow-late");
    expect(FakeEventSource.opened).toHaveLength(0);
  });

  test("picking the same type again after going back starts its flow afresh", async () => {
    await flow("notes-synth");
    await flow(null);
    await flow("notes-synth");
    expect(api.discoverSourceAccounts).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Found 1 account.");
  });

  test("the report offers another source or the way out", async () => {
    await flow("notes-synth");
    await click("Continue");
    expect(nav.onAdded).toHaveBeenCalledWith(["notes-synth:maya@example.com"]);
    await click("Add another source");
    expect(nav.onBackToCatalogue).toHaveBeenCalledTimes(1);
    await click("Done");
    expect(nav.onFinish).toHaveBeenCalledTimes(1);
  });

  test("an add that finishes after the operator left its type does not take over the catalogue", async () => {
    let finishAdd!: (value: { sourceIds: string[] }) => void;
    api.addSource.mockReturnValue(new Promise((resolve) => { finishAdd = resolve; }));
    await flow("notes-synth");
    await click("Continue");
    expect(host.textContent).toContain("Registering source…");

    await flow(null);
    finishAdd({ sourceIds: ["notes-synth:maya@example.com"] });
    await settle();
    expect(host.querySelector("h1")?.textContent).toBe("Add a source");
    expect(host.querySelectorAll(".add-source-tile")).toHaveLength(3);
    expect(host.textContent).not.toContain("added.");
  });

  test("the catalogue reloads what is configured when the operator returns to it", async () => {
    await flow(null);
    expect(api.getAdminSources).toHaveBeenCalledTimes(1);
    await flow("notes-synth");
    await flow(null);
    expect(api.getAdminSources).toHaveBeenCalledTimes(3);
  });
});
