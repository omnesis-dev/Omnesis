// SPDX-License-Identifier: AGPL-3.0-or-later

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const {
  clearOmnesisStorage, getPendingAccessRequests, getStatus, getWatchPendingDecisions, listPrivacyApprovals, listSubscriptionApprovals, logout, reload, toggleTheme, routeChange,
} = vi.hoisted(() => ({
  clearOmnesisStorage: vi.fn(),
  getPendingAccessRequests: vi.fn(async (): Promise<Record<string, unknown>> => ({ pendingRequests: [] })),
  getStatus: vi.fn(async (): Promise<Record<string, unknown>> => ({ experimental: false, developer: false })),
  listPrivacyApprovals: vi.fn(async () => ({ totalCount: 3 })),
  listSubscriptionApprovals: vi.fn(async () => ({ totalCount: 0 })),
  // An older gateway without the count of watch decisions.
  getWatchPendingDecisions: vi.fn(async () => { throw Object.assign(new Error("Not found"), { status: 404 }); }),
  logout: vi.fn(async () => {}),
  reload: vi.fn(),
  routeChange: { current: null as null | (() => void) },
  toggleTheme: vi.fn(() => "light"),
}));

vi.mock("./api.js", () => ({
  apiFetch: vi.fn(async () => ({
    ok: true,
    json: async () => ({ conversations: [], nextCursor: null }),
  })),
  checkSession: vi.fn(async () => ({ authenticated: true })),
  getPendingAccessRequests,
  getStatus,
  getHostFleetUpdate: vi.fn(async () => ({ plan: null, operation: null })),
  isAuthenticated: vi.fn(() => true),
  login: vi.fn(async () => ({ ok: true })),
  logout,
  listPrivacyApprovals,
  listSubscriptionApprovals,
  getWatchPendingDecisions,
  startHostFleetUpdate: vi.fn(),
}));
vi.mock("./lib/recording-restore-review-api.js", () => ({
  mayRequestRecordingReview: () => true,
  getRecordingRestoreReview: async () => ({ reviewRequired: true, hasPendingChunks: false, keepAudioDays: 0, transcriberAssignment: null, speakers: "off", version: "a".repeat(64) }),
  resumeRecordingRestoreReview: vi.fn(),
}));
vi.mock("./lib/format.js", () => ({ loadSourceMeta: vi.fn(async () => {}) }));
const joins = vi.hoisted(() => ({ tailscaleJoinRequests: vi.fn(async () => ({ requests: [] as unknown[] })) }));
vi.mock("./lib/tailscale-api.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...joins,
}));
vi.mock("./lib/router.js", () => ({
  navigate: vi.fn(),
  onRouteChange: vi.fn((callback: () => void) => { routeChange.current = callback; return () => {}; }),
  parseRoute: vi.fn(() => ({ view: "settings", tab: "config", modelsSection: null })),
  replaceUrl: vi.fn(),
}));
vi.mock("./lib/storage.js", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  clearOmnesisStorage,
}));
vi.mock("./lib/theme.js", async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  getTheme: vi.fn(() => "dark"),
  toggleTheme,
}));
vi.mock("./lib/lazy.js", () => ({
  lazy: (load: () => unknown) => {
    return load.toString().includes("/views/settings.js")
      ? ({ theme, onThemeToggle, onLogout, onModelsRefresh }: {
        theme?: string;
        onThemeToggle?: () => void;
        onLogout?: () => void;
        onModelsRefresh?: () => void;
      }) => h("div", { class: "settings-actions" },
        h(
          "button",
          { type: "button", class: "settings-theme-btn", onClick: onThemeToggle },
          theme === "light" ? "Dark mode" : "Light mode",
        ),
        h(
          "button",
          { type: "button", class: "settings-logout-btn", onClick: onLogout },
          "Logout",
        ),
        h("button", { class: "models-refresh-stub", onClick: onModelsRefresh }, "Refresh models"),
      )
      : () => null;
  },
}));

describe("portal Settings actions", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeAll(async () => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><div id='app'></div></body></html>");
    Object.defineProperty(parsed.window, "location", {
      configurable: true,
      value: { href: "https://localhost/portal/settings/config", reload },
    });
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#app") as unknown as HTMLElement;

    // @ts-expect-error — portal modules are plain JS without sibling declarations.
    await import("./app.js");
    await vi.waitFor(() => expect(host.querySelector(".app-layout")).not.toBeNull());
  });

  afterAll(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  test("removes logout from the sidebar and wires it through Settings", async () => {
    expect(host.querySelector(".app-sidebar")?.textContent).not.toContain("Logout");

    const button = host.querySelector(".app-main .settings-logout-btn") as HTMLButtonElement;
    await act(async () => {
      button.click();
    });

    expect(logout).toHaveBeenCalledOnce();
    expect(clearOmnesisStorage).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  test("removes the theme toggle from the sidebar and wires it through Settings", async () => {
    expect(host.querySelector(".app-sidebar")?.textContent).not.toContain("Light mode");

    const button = host.querySelector(".app-main .settings-theme-btn") as HTMLButtonElement;
    expect(button.textContent).toBe("Light mode");
    await act(async () => {
      button.click();
    });

    expect(toggleTheme).toHaveBeenCalledOnce();
    expect(button.textContent).toBe("Dark mode");
  });

  test("shows Audit and the capture row when experimental mode is disabled", () => {
    expect(host.querySelector(".app-sidebar")?.textContent).toContain("Audit");
    expect(host.querySelector(".app-sidebar")?.textContent).toMatch(/tell omnesis/i);
    expect(host.querySelector(".app-sidebar")?.textContent).not.toContain("Watches");
    expect(host.querySelector(".app-sidebar")?.textContent).not.toContain("Recordings");
    expect(host.querySelector("[data-recording-restore-notice]")?.textContent).toContain("Restored recordings are paused");
    expect(host.querySelector("[data-recording-restore-notice] a")?.getAttribute("href")).toBe("/portal/settings/storage");
  });

  test("all routes have a compact menu, current destination, and a skip link", async () => {
    expect(host.querySelector(".app-layout")?.classList.contains("portal-mobile-shell")).toBe(true);
    expect(host.querySelector(".mobile-location")?.textContent).toBe("Config · Settings");
    expect(host.querySelector('.sidebar-item[aria-current="page"]')?.textContent).toContain("Settings");
    expect(document.title).toBe("Config · Settings · Omnesis");
    expect(host.querySelector(".skip-link")?.getAttribute("href")).toBe("#portal-main");
    expect(host.querySelector("#portal-main")?.getAttribute("tabindex")).toBe("-1");
    expect(host.querySelector(".sidebar-brand")?.getAttribute("aria-label")).toBe("Omnesis home");
    const menu = host.querySelector(".debug-mobile-navigation-toggle") as HTMLButtonElement;
    expect(menu.querySelector("svg")).not.toBeNull();
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    const focus = vi.spyOn(menu, "focus");
    await act(async () => { menu.click(); });
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { window.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "Escape" })); });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(focus).toHaveBeenCalledOnce();
    focus.mockRestore();
  });

  test("mobile Escape leaves handled keys and nested menus or dialogs to their owner", async () => {
    const menu = host.querySelector(".debug-mobile-navigation-toggle") as HTMLButtonElement;
    await act(async () => { menu.click(); });
    const handled = Object.assign(new window.Event("keydown", { cancelable: true }), { key: "Escape" });
    handled.preventDefault();
    await act(async () => { window.dispatchEvent(handled); });
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    const previous = Object.getOwnPropertyDescriptor(document, "activeElement");
    try {
      for (const role of ["dialog", "alertdialog", "menu"]) {
        const widget = document.createElement("div");
        widget.setAttribute("role", role);
        const control = document.createElement("button");
        widget.appendChild(control);
        document.body.appendChild(widget);
        Object.defineProperty(document, "activeElement", { configurable: true, get: () => control });
        await act(async () => { window.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "Escape" })); });
        expect(menu.getAttribute("aria-expanded")).toBe("true");
        widget.remove();
      }
    } finally {
      if (previous) Object.defineProperty(document, "activeElement", previous);
      else delete (document as unknown as { activeElement?: Element }).activeElement;
    }
    await act(async () => { window.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "Escape" })); });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
  });

  test("sidebar and brand preserve modified browser navigation", async () => {
    // @ts-expect-error — portal modules are plain JS.
    const { navigate } = await import("./lib/router.js");
    vi.mocked(navigate).mockClear();
    for (const selector of [".sidebar-brand", ".sidebar-item"]) {
      const event = Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), { metaKey: true });
      host.querySelector(selector)?.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(navigate).not.toHaveBeenCalled();
  });

  test("destination navigation focuses main while in-page filters retain action focus", async () => {
    // @ts-expect-error — portal modules are plain JS.
    const router = await import("./lib/router.js");
    const changed = routeChange.current!;
    const main = host.querySelector("#portal-main") as HTMLElement;
    const focus = vi.spyOn(main, "focus");
    vi.mocked(router.parseRoute).mockReturnValue({ view: "people", tab: "list", query: "" });
    await act(async () => { changed(); });
    expect(focus).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.title).toBe("People · Omnesis");
    vi.mocked(router.parseRoute).mockReturnValue({ view: "people", tab: "list", query: "Maya" });
    await act(async () => { changed(); });
    expect(focus).toHaveBeenCalledOnce();
    vi.mocked(router.parseRoute).mockReturnValue({ view: "settings", tab: "config", modelsSection: null });
    await act(async () => { changed(); });
    focus.mockRestore();
  });

  test("answers waiting for review get their own sidebar row, and Audit stays unmarked", () => {
    const row = host.querySelector("a.sidebar-approvals");
    expect(row?.querySelector(".sidebar-label")?.textContent).toBe("Approvals waiting");
    expect(row?.querySelector(".approvals-count")?.textContent).toBe("3");
    expect(row?.getAttribute("href")).toBe("/portal/audit");
    expect(host.querySelector(".sidebar-item")).toBe(row);
    expect(host.querySelector(".app-sidebar .attention-icon")).toBeNull();
  });
});

describe("what the sidebar shows: Approvals waiting, warnings and labels", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    // Each case sets its own answers; nothing queued by a sibling may leak in.
    getStatus.mockReset().mockResolvedValue({ experimental: false, developer: false });
    listPrivacyApprovals.mockReset().mockResolvedValue({ totalCount: 0 });
    listSubscriptionApprovals.mockReset().mockResolvedValue({ totalCount: 0 });
    getPendingAccessRequests.mockReset().mockResolvedValue({ pendingRequests: [] });
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><div id='app'></div></body></html>");
    Object.defineProperty(parsed.window, "location", {
      configurable: true,
      value: { href: "https://localhost/portal/settings/config", reload },
    });
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#app") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  function itemNamed(label: string) {
    return [...host.querySelectorAll(".sidebar-item")].find((item) => item.textContent?.includes(label));
  }

  /** The Approvals waiting row, or null while there is none. */
  function approvalsRow() {
    const row = host.querySelector("a.sidebar-approvals");
    return row && { count: row.querySelector(".approvals-count")?.textContent, href: row.getAttribute("href") };
  }

  // app.js renders itself on import, so each case is a fresh import into a
  // fresh document.
  async function mount() {
    vi.resetModules();
    // @ts-expect-error — portal modules are plain JS without sibling declarations.
    await import("./app.js");
    await vi.waitFor(() => expect(host.querySelector(".app-layout")).not.toBeNull());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  /** Reads the flag the way a view does, with the Preact the freshly imported app uses. */
  async function expectImageUnderstanding(expected: boolean) {
    const preact = await import("preact");
    // @ts-expect-error — portal modules are plain JS without sibling declarations.
    const { useImageUnderstanding } = await import("./lib/image-understanding.js");
    const probe = document.createElement("div");
    const Probe = () => String(useImageUnderstanding());
    preact.render(preact.h(Probe, null), probe);
    await vi.waitFor(() => expect(probe.textContent).toBe(String(expected)));
    preact.render(null, probe);
  }

  test("in experimental mode, Recordings stays hidden until its Lab opt-in is on", async () => {
    getStatus.mockResolvedValue({
      experimental: true, developer: false, labAvailable: true,
      lab: { brain: false, tasks: false, watches: true, recordings: false },
    } as never);
    await mount();
    // Watches, on in Lab, shows once the status has been read.
    await vi.waitFor(() => expect(itemNamed("Watches")).toBeDefined());
    expect(itemNamed("Recordings")).toBeUndefined();
  });

  test("Recordings appears once its Lab opt-in is on", async () => {
    getStatus.mockResolvedValue({
      experimental: true, developer: false, labAvailable: true,
      lab: { brain: false, tasks: false, watches: false, recordings: true },
    } as never);
    await mount();
    await vi.waitFor(() => expect(itemNamed("Recordings")?.getAttribute("href")).toBe("/portal/recordings"));
    expect(itemNamed("Watches")).toBeUndefined();
  });

  test.each([
    ["on", { lab: { imageUnderstanding: true } }, true],
    ["off", { lab: { imageUnderstanding: false } }, false],
    ["not known to the gateway", { lab: { tasks: true } }, false],
    ["not advertised at all", {}, false],
  ])("Image Understanding %s in /status is what the views read", async (_case, status, expected) => {
    getStatus.mockResolvedValue({ experimental: true, developer: false, ...status } as never);
    await mount();
    await expectImageUnderstanding(expected);
  });

  test("a status that cannot be read leaves Image Understanding off", async () => {
    getStatus.mockRejectedValue(new Error("offline"));
    await mount();
    await expectImageUnderstanding(false);
  });

  test("flags Settings and routes directly to Models until runtime health recovers", async () => {
    getStatus.mockResolvedValue({
      experimental: false, developer: false,
      modelHealth: { warnings: [{ role: "agent", message: "Provider quota exceeded." }] },
    } as never);
    await mount();
    await vi.waitFor(() => expect(itemNamed("Settings")?.querySelector(".warning-triangle")).not.toBeNull());
    const settings = itemNamed("Settings");
    expect(settings?.querySelector('[aria-label="Models need attention"]')).not.toBeNull();
    expect(settings?.getAttribute("href")).toBe("/portal/settings/models");
    expect(settings?.textContent).not.toContain("quota");
    // The visibility poll refreshes immediately when the operator returns.
    getStatus.mockResolvedValue({ experimental: false, developer: false } as never);
    await act(async () => { document.dispatchEvent(new window.Event("visibilitychange")); });
    await vi.waitFor(() => expect(itemNamed("Settings")?.querySelector(".warning-triangle")).toBeNull());
    expect(itemNamed("Settings")?.getAttribute("href")).toBe("/portal/settings");
  });

  test("prioritizes storage protection on Settings and preserves model warnings after recovery", async () => {
    getStatus.mockResolvedValue({ storagePressure: { state: "blocked" }, modelHealth: { warnings: [{ role: "agent" }] } } as never);
    await mount();
    await vi.waitFor(() => expect(itemNamed("Settings")?.getAttribute("href")).toBe("/portal/settings/storage"));
    expect(itemNamed("Settings")?.querySelector('[aria-label="Storage needs attention"]')).not.toBeNull();
    getStatus.mockResolvedValue({ storagePressure: { state: "normal" }, modelHealth: { warnings: [{ role: "agent" }] } } as never);
    await act(async () => { document.dispatchEvent(new window.Event("visibilitychange")); });
    await vi.waitFor(() => expect(itemNamed("Settings")?.getAttribute("href")).toBe("/portal/settings/models"));
  });

  test("a waiting device has the Approvals waiting row, and Settings keeps leading to its own warnings", async () => {
    joins.tailscaleJoinRequests.mockResolvedValue({ requests: [{
      id: "waiting-storage-device", name: "Example collector", kind: "collector", machine: "example-machine",
      login: "maya@example.com", requestedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }] });
    getStatus.mockResolvedValue({ tailscaleEmbed: true, storagePressure: {state: "blocked"} } as never);
    await mount();
    await vi.waitFor(() => expect(approvalsRow()).toEqual({ count: "1", href: "/portal/settings/devices" }));
    expect(itemNamed("Settings")?.getAttribute("href")).toBe("/portal/settings/storage");
    expect(itemNamed("Settings")?.querySelector('[aria-label="Storage needs attention"]')).not.toBeNull();
    // The next read finds nothing waiting: the row goes.
    joins.tailscaleJoinRequests.mockResolvedValue({ requests: [] });
    await act(async () => { document.dispatchEvent(new window.Event("visibilitychange")); });
    await vi.waitFor(() => expect(approvalsRow()).toBeNull());
  });

  test("without either way for devices to ask, nothing is read for them", async () => {
    joins.tailscaleJoinRequests.mockClear();
    getStatus.mockResolvedValue({ experimental: false, developer: false } as never);
    await mount();
    expect(joins.tailscaleJoinRequests).not.toHaveBeenCalled();
    expect(approvalsRow()).toBeNull();
  });

  test("refreshes authoritative status after Models reads instead of accepting an old overview", async () => {
    getStatus.mockResolvedValue({
      experimental: false, developer: false,
      modelHealth: { warnings: [{ role: "agent" }] },
    } as never);
    await mount();
    await vi.waitFor(() => expect(itemNamed("Settings")?.querySelector(".warning-triangle")).not.toBeNull());
    getStatus.mockResolvedValue({ experimental: false, developer: false } as never);
    await act(async () => { (host.querySelector(".models-refresh-stub") as HTMLButtonElement).click(); });
    await vi.waitFor(() => expect(itemNamed("Settings")?.querySelector(".warning-triangle")).toBeNull());
  });

  test("nothing waiting, no row", async () => {
    await mount();
    expect(approvalsRow()).toBeNull();
    expect(host.querySelector(".approvals-strip")).toBeNull();
  });

  test("apps waiting for access open Access, and leave Settings to its own problems", async () => {
    getStatus.mockResolvedValue({ experimental: false, developer: false, modelHealth: { warnings: [{ role: "agent" }] } } as never);
    getPendingAccessRequests.mockResolvedValue({
      pendingRequests: [{ id: "r1", clientName: "Fictional planner", expiresAt: Date.now() + 300_000 }],
    });
    await mount();
    await vi.waitFor(() => expect(approvalsRow()).toEqual({ count: "1", href: "/portal/settings/access" }));
    expect(itemNamed("Settings")?.getAttribute("href")).toBe("/portal/settings/models");
  });

  test("normal gateways have no test card", async () => {
    await mount();
    expect(host.querySelector(".sidebar-test-instance")).toBeNull();
  });

  test("an unlabelled test gateway still identifies itself", async () => {
    getStatus.mockResolvedValue({ testInstance: {} } as never);
    await mount();
    await vi.waitFor(() => expect(host.querySelector(".sidebar-test-instance")).not.toBeNull());
    const card = host.querySelector(".sidebar-test-instance");
    expect(card?.textContent?.trim()).toBe("Test gateway");
    expect(card?.parentElement?.id).toBe("global-navigation-panel");
    expect(host.querySelector(".sidebar-brand")).not.toBeNull();
    expect(card?.nextElementSibling?.className).toBe("sidebar-nav");
  });

  test("shows session and purpose as text, including HTML-looking labels", async () => {
    const session = '<img src=x onerror="alert(1)">';
    const purpose = "Review the new filters & keyboard navigation";
    getStatus.mockResolvedValue({ testInstance: { session, purpose } } as never);
    await mount();
    await vi.waitFor(() => expect(host.querySelector(".sidebar-test-instance")).not.toBeNull());
    const card = host.querySelector(".sidebar-test-instance");
    expect(card?.textContent).toContain(session);
    expect(card?.textContent).toContain(purpose);
    expect(card?.querySelector("img")).toBeNull();
    expect(card?.textContent).toContain("Session");
    expect(card?.textContent).toContain("Purpose");
  });

  test("partial labels omit empty fields and preserve long labels", async () => {
    const purpose = "test-feature-".repeat(40);
    getStatus.mockResolvedValue({ testInstance: { session: "  ", purpose } } as never);
    await mount();
    await vi.waitFor(() => expect(host.querySelector(".sidebar-test-instance")).not.toBeNull());
    const card = host.querySelector(".sidebar-test-instance");
    expect(card?.textContent).not.toContain("Session");
    expect(card?.textContent).toContain(purpose);
  });

  test("demo mode hides test identity and release cards while preserving navigation", async () => {
    getStatus.mockResolvedValue({
      demo: true,
      testInstance: { purpose: "Try navigation" },
      release: {
        currentVersion: "1.4.0",
        latestVersion: "1.5.0",
        installMethod: "source",
        checkedAt: "2026-09-07T12:00:00.000Z",
        updateAvailable: true,
      },
    } as never);
    await mount();
    expect(host.querySelector(".sidebar-test-instance")).toBeNull();
    expect(host.querySelector(".sidebar-release")).toBeNull();
    expect(host.querySelector(".sidebar-nav")?.textContent).toContain("Sources");
  });

  test("shows a quiet sidebar notice for a newer release", async () => {
    getStatus.mockResolvedValue({
      experimental: false,
      developer: false,
      release: {
        currentVersion: "1.4.0",
        latestVersion: "1.5.0",
        installMethod: "source",
        checkedAt: "2026-09-07T12:00:00.000Z",
        updateAvailable: true,
      },
    } as never);
    await mount();

    await vi.waitFor(() => expect(host.querySelector(".sidebar-release")).not.toBeNull());
    expect(host.querySelector(".sidebar-release")?.textContent).toContain("Omnesis 1.5.0 is available");
    expect(host.querySelector(".sidebar-release code")?.textContent).toBe("omnesis update --fleet");
  });

  test("malformed or failed status reads leave no release notice", async () => {
    getStatus.mockResolvedValue({
      experimental: false,
      developer: false,
      release: {
        currentVersion: "1.4.0",
        latestVersion: "1.5.0-beta.1",
        installMethod: "source",
        checkedAt: "2026-09-07T12:00:00.000Z",
        updateAvailable: true,
      },
    } as never);
    await mount();
    expect(host.querySelector(".sidebar-release")).toBeNull();

    render(null, host);
    getStatus.mockRejectedValue(new Error("unavailable"));
    await mount();
    expect(host.querySelector(".sidebar-release")).toBeNull();
    expect(host.querySelector(".app-sidebar")?.textContent).not.toMatch(/unavailable|error/i);
  });

  test("the row carries the true count, however many", async () => {
    listPrivacyApprovals.mockResolvedValue({ totalCount: 1400 });
    await mount();
    await vi.waitFor(() => expect(approvalsRow()).toEqual({ count: "1,400", href: "/portal/audit" }));
  });

  test("a gateway without the privacy boundary shows no row and no error", async () => {
    listPrivacyApprovals.mockRejectedValue({ status: 503 });
    await mount();
    expect(approvalsRow()).toBeNull();
    expect(host.querySelector(".app-sidebar")?.textContent).not.toMatch(/503|error/i);
  });

  test("several kinds waiting are counted together and open the Approvals waiting page", async () => {
    getStatus.mockResolvedValue({ experimental: true, developer: false, lab: { brain: false, tasks: false, watches: true } });
    listPrivacyApprovals.mockResolvedValue({ totalCount: 2 });
    listSubscriptionApprovals.mockResolvedValue({ totalCount: 5 });
    await mount();
    await vi.waitFor(() => expect(approvalsRow()).toEqual({ count: "7", href: "/portal/approvals" }));
    expect(host.querySelector(".app-sidebar .attention-icon")).toBeNull();
  });

  test("watch requests are neither read nor counted where watches are off", async () => {
    listPrivacyApprovals.mockResolvedValue({ totalCount: 2 });
    listSubscriptionApprovals.mockResolvedValue({ totalCount: 5 });
    await mount();
    await vi.waitFor(() => expect(approvalsRow()).toEqual({ count: "2", href: "/portal/audit" }));
  });

  test("one endpoint failing cannot hide the other's waiting decisions", async () => {
    getStatus.mockResolvedValue({ experimental: true, developer: false, lab: { brain: false, tasks: false, watches: true } });
    listPrivacyApprovals.mockResolvedValue({ totalCount: 3 });
    listSubscriptionApprovals.mockRejectedValue({ status: 503 });
    await mount();
    await vi.waitFor(() => expect(approvalsRow()).toEqual({ count: "3", href: "/portal/audit" }));
  });

  test("experimental mode alone does not offer Tasks or Watches", async () => {
    getStatus.mockResolvedValue({ experimental: true, tasks: { available: true }, lab: { brain: false, tasks: false, watches: false } });
    await mount();
    expect(itemNamed("Tasks")).toBeUndefined();
    expect(itemNamed("Watches")).toBeUndefined();
    expect(listSubscriptionApprovals).not.toHaveBeenCalled();
  });

});
