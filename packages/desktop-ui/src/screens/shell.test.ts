// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestApp, type TestApplication } from "../testing/harness.js";
import { readyState, refusal } from "../testing/library-stub.js";
import { StubApprovals } from "../testing/approvals-stub.js";
import { pass, stopClock } from "../testing/timers.js";
import { auditScreen } from "./assistants/index.js";
import type { App, AppOptions } from "../app/app.js";
import type { LifecycleState } from "../app/lifecycle.js";

const THIS_COMPUTER = "collector-1";
const source = (id: string, more: object = {}) => ({
  id,
  type: id,
  accountId: "local",
  enabled: true,
  deviceId: THIS_COMPUTER,
  members: [THIS_COMPUTER],
  ...more,
});

let library: StubApprovals;
let app: App;
let ui: TestApplication;

beforeEach(() => {
  library = new StubApprovals();
  library.on("GET", "/status", { documents: { total: 1200 } });
  library.on("GET", "/admin/sources", { items: [source("notes"), source("mail")] });
  library.on("GET", "/admin/devices", {
    items: [{ id: THIS_COMPUTER, name: "Study", kind: "collector", online: true }],
  });
  library.on("GET", "/admin/sync/status", {
    items: [
      { sourceId: "notes", state: "synced" },
      { sourceId: "mail", state: "synced" },
    ],
  });
  library.on("POST", "/admin/sync-now", {});
});

afterEach(async () => {
  await app.close();
  library.restore();
});

async function open(hello = {}, options: AppOptions = {}): Promise<void> {
  ({ app, ui } = await openTestApp(
    {
      ...readyState,
      installationId: "home-1",
      connection: { ...readyState.connection!, collectorDeviceId: THIS_COMPUTER },
    },
    hello,
    options,
  ));
}

const items = () => ui.get("tray").props.items as { id: string; title: string; disabled?: true }[];
const item = (id: string) => items().find((entry) => entry.id === id);

describe("the tray", () => {
  it("is there only on a desktop that shows it", async () => {
    await open();
    expect(ui.find("tray")).toBeUndefined();
  });

  it("follows a desktop that starts and stops showing it", async () => {
    await open();
    const shows = async (value: boolean): Promise<void> => {
      ui.runtime.receive({ type: "app", name: "tray", value });
      await ui.settle();
    };
    await shows(true);
    expect(item("status")).toBeDefined();
    await shows(false);
    expect(ui.find("tray")).toBeUndefined();
    await shows(true);
    expect(item("status")).toBeDefined();
  });

  it("tells a library that can’t start from one that is still starting", async () => {
    await open({ hasTray: true });
    const waiting: LifecycleState = { phase: "waiting", mode: "home" };
    app.session.accept(waiting);
    await ui.settle();
    expect(item("status")?.title).toBe("Connecting…");
    app.session.accept({ ...waiting, startFailure: "damaged" });
    await ui.settle();
    expect(item("status")?.title).toBe("Can’t start");
    expect(ui.get("tray").props.status).toEqual({ kind: "failed" });
  });

  it("says how collecting goes and asks every source for what is new", async () => {
    await open({ hasTray: true });
    expect(item("status")?.title).toBe("Last sync complete · 1,200 items");
    expect(item("sources")?.title).toBe("2 sources · 2 enabled");
    await ui.act("tray", "choose", "sync");
    expect(library.to("POST", "/admin/sync-now").map(({ body }) => body)).toEqual([
      { sourceIds: ["notes", "mail"] },
    ]);
  });

  it("says when the library refused what was chosen, until it works", async () => {
    await open({ hasTray: true });
    library.on("POST", "/admin/sync-now", () => {
      throw refusal(503);
    });
    await ui.act("tray", "choose", "sync");
    expect(item("status")?.title).toBe("Your sources couldn’t sync");
    library.on("POST", "/admin/sync-now", {});
    await ui.act("tray", "choose", "sync");
    expect(item("status")?.title).toBe("Last sync complete · 1,200 items");
    library.on("PATCH", "/admin/sources/mail", () => {
      throw refusal(409);
    });
    library.on("PATCH", "/admin/sources/notes", {});
    await ui.act("tray", "choose", "pause");
    expect(item("status")?.title).toBe("Some sources couldn’t be paused");
  });

  it("names the source that needs the owner and leads to it", async () => {
    library.on("GET", "/admin/sync/status", {
      items: [
        { sourceId: "notes", state: "synced" },
        { sourceId: "mail", state: "needs-auth" },
      ],
    });
    await open({ hasTray: true });
    expect(ui.get("tray").props.status).toEqual({ kind: "attention" });
    expect(item("status")?.title).toBe("Needs you: Mail");
    await ui.act("tray", "choose", "status");
    expect(app.nav.place).toBe("sources");
    expect(ui.calls.at(-1)?.method).toBe("presentWindow");
    app.show("ask");
    await ui.act("tray", "choose", "sources");
    expect(app.nav.place).toBe("sources");
  });

  it("pauses and resumes what this computer collects", async () => {
    const rows = [source("notes"), source("mail", { members: [THIS_COMPUTER, "other"] })];
    library.on("GET", "/admin/sources", () => ({ items: rows }));
    library.on("PATCH", "/admin/sources/notes", ({ body }: { body: unknown }) => {
      Object.assign(rows[0]!, body);
    });
    const notes: string[] = [];
    await open({ hasTray: true }, { onNote: (line) => void notes.push(line) });
    await ui.act("tray", "choose", "pause");
    expect(rows.map(({ enabled }) => enabled)).toEqual([false, true]);
    expect(item("pause")?.title).toMatch(/^Resume/);
    await ui.act("tray", "choose", "pause");
    expect(rows[0]!.enabled).toBe(true);
    expect(notes).toEqual([
      "tray: chose pause",
      "tray: pause toggle pauses",
      "pause: 1 of 1 sources paused",
      "tray: chose pause",
      "tray: pause toggle resumes",
      "resume: 1 of 1 sources resumed",
    ]);
  });

  it("notes a pause chosen before a library is open, without acting", async () => {
    const notes: string[] = [];
    ({ app, ui } = await openTestApp(
      { phase: "welcome" },
      { hasTray: true },
      { onNote: (line) => void notes.push(line) },
    ));
    // The menu offers no pause here; the choice stands for one made from a menu shown earlier.
    await ui.act("tray", "choose", "pause");
    expect(notes).toEqual(["tray: chose pause", "tray: pause toggle ignored, no library"]);
    expect(library.to("PATCH", "/admin/sources/notes")).toHaveLength(0);
  });

  it("offers only what works while no library is open", async () => {
    ({ app, ui } = await openTestApp({ phase: "welcome" }, { hasTray: true }));
    expect(
      items()
        .filter(({ disabled }) => !disabled)
        .map(({ id }) => id),
    ).toEqual(["open", "settings", "quit"]);
    await ui.act("tray", "choose", "quit");
    expect(ui.calls.at(-1)?.method).toBe("quit");
  });

  it.each([
    ["Stopped", { stopped: true }],
    ["Not set up", { stopped: true, retired: true }],
    ["Connecting…", {}],
  ])("says %s when that is why no library is open", async (label, state) => {
    ({ app, ui } = await openTestApp(
      { phase: "waiting", mode: "home", ...state },
      { hasTray: true },
    ));
    expect(items().find(({ id }) => id === "status")?.title).toBe(label);
  });
});

describe("closing the window", () => {
  const shown = async (value: boolean): Promise<void> => {
    ui.runtime.receive({ type: "app", name: "visibility", value });
    await ui.settle();
  };
  const told = () => ui.calls.filter(({ method }) => method === "notify");

  it("says once that Omnesis goes on, and opens it again from there", async () => {
    await open({ hasTray: true });
    await shown(false);
    expect(told()).toMatchObject([
      { params: { notification: { title: "Omnesis is still running" } } },
    ]);
    ui.runtime.receive({ type: "app", name: "notification", value: "omnesis.closed" });
    await ui.settle();
    expect(ui.calls.at(-1)?.method).toBe("presentWindow");
    await shown(true);
    expect(ui.calls.at(-1)).toMatchObject({
      method: "withdrawNotification",
      params: { id: "omnesis.closed" },
    });
    await shown(false);
    expect(told()).toHaveLength(1);
  });

  it("leaves a sign-in running until the browser is done with it", async () => {
    let finish!: (state: LifecycleState) => void;
    const signedOut: LifecycleState = { phase: "accountRequired", mode: "home", encrypted: true };
    const opened = ({ app, ui } = await openTestApp(signedOut));
    const root = () => ui.root!.props;
    expect(root().keepsWorking).toBeFalsy();
    opened.lifecycle.answers.set("connect", () => new Promise((resolve) => (finish = resolve)));
    const signingIn = app.session.command("connect", { intent: "existing" });
    await ui.settle();
    expect(root().keepsWorking).toBe(true);
    finish(readyState);
    await signingIn;
    await ui.settle();
    expect(root()).toMatchObject({ layout: "library", keepsWorking: false });
  });

  it("names the tray icon only where the desktop shows one", async () => {
    await open();
    await shown(false);
    expect(JSON.stringify(told())).not.toContain("tray");
  });
});

describe("a connection that ends and comes back", () => {
  const away = async (installationId = "home-1"): Promise<void> => {
    const { connection: _, ...rest } = readyState;
    app.session.accept({ ...rest, installationId: "home-1", phase: "waiting" });
    await ui.settle();
    app.session.accept({ ...readyState, installationId });
    await ui.settle();
  };

  it("returns to the place, with the question that was being written", async () => {
    await open();
    await ui.act("chat-input", "change", "When is the race?");
    app.show("sources");
    await ui.settle();
    await away();
    expect(app.nav.place).toBe("sources");
    app.show("ask");
    await ui.settle();
    expect(ui.get("chat-input").props.value).toBe("When is the race?");
  });

  describe("while its computer answers late", () => {
    const { connection: _, ...rest } = readyState;
    const late: LifecycleState = { ...rest, phase: "waiting" };
    const begin = async () => {
      stopClock();
      const opened = await openTestApp({ ...readyState, installationId: "home-1" });
      ({ app, ui } = opened);
      app.show("settings");
      await ui.settle();
      return { library: app.library, lifecycle: opened.lifecycle };
    };

    it("keeps the library and its pages through a short outage", async () => {
      const { library: before, lifecycle } = await begin();
      const page = app.nav.top;
      lifecycle.state = late;
      await pass(ui, 40_000);
      expect(app.library).toBe(before);
      lifecycle.state = { ...readyState, installationId: "home-1" };
      await pass(ui, 10_000);
      expect(app.library).toBe(before);
      expect(app.nav.top).toBe(page);
      // Each outage is given its own time.
      lifecycle.state = late;
      await pass(ui, 40_000);
      expect(app.library).toBe(before);
    });

    it("says how the nearby connection stands, and only then", async () => {
      const { lifecycle } = await begin();
      lifecycle.state = { ...readyState, mode: "joined", nearby: "ready" };
      await pass(ui, 10_000);
      app.show("settings");
      await ui.settle();
      expect(ui.find("settings-nearby")).toBeUndefined();
      lifecycle.state = { ...late, mode: "joined", nearby: "finding" };
      await pass(ui, 10_000);
      expect(ui.get("settings-library-status").props.title).not.toBe("Looking for your library");
      expect(ui.get("settings-nearby").props).toMatchObject({ status: { label: "Not in use" } });
    });

    it("says that the library can't be checked, though its requests never end", async () => {
      const { library: before, lifecycle } = await begin();
      const status = () => ui.get("settings-library-status").props.title;
      expect(status()).toBe("Your library is connected");
      const answers = { items: [source("notes")] };
      library.on("GET", "/admin/sources", () => new Promise(() => undefined));
      lifecycle.state = late;
      await pass(ui, 25_000);
      expect(status()).toBe("Omnesis couldn’t check your library");
      expect(app.library).toBe(before);

      library.on("GET", "/admin/sources", answers);
      lifecycle.state = { ...readyState, installationId: "home-1" };
      await pass(ui, 6_000);
      expect(status()).toBe("Your library is connected");
      expect(app.library).toBe(before);
    });

    it("says nothing when only the status check was late", async () => {
      const { lifecycle } = await begin();
      lifecycle.state = late;
      await pass(ui, 40_000);
      expect(ui.get("settings-library-status").props.title).toBe("Your library is connected");
    });

    it("still knows whether this computer collects for a library that is away", async () => {
      const { lifecycle } = await begin();
      lifecycle.state = { ...readyState, mode: "joined", collecting: false };
      await pass(ui, 6_000);
      lifecycle.state = { phase: "waiting", mode: "joined" };
      await pass(ui, 6_000);
      expect(app.session.state).toMatchObject({ phase: "waiting", collecting: false });
    });

    it("gives a computer that slept through an outage the same time to find its library", async () => {
      const { library: before, lifecycle } = await begin();
      lifecycle.state = late;
      await pass(ui, 10_000);
      // The network goes first when a lid closes.
      vi.setSystemTime(Date.now() + 8 * 3_600_000);
      await pass(ui, 25_000);
      expect(app.library).toBe(before);
      await pass(ui, 30_000);
      expect(app.session.library).toBeUndefined();
    });

    it("keeps the pages while a network answers in the place of a library elsewhere", async () => {
      const { lifecycle } = await begin();
      lifecycle.state = { ...readyState, installationId: "home-1", mode: "joined" };
      await pass(ui, 6_000);
      const open = app.library;
      const message = "Something on this network answered in place of Omnesis.";
      lifecycle.state = { phase: "error", mode: "joined", installationId: "home-1", message };
      await pass(ui, 40_000);
      expect(app.library).toBe(open);
      await pass(ui, 25_000);
      expect(app.session.library).toBeUndefined();
    });

    it("closes the library once the outage lasts", async () => {
      const { lifecycle } = await begin();
      lifecycle.state = late;
      await pass(ui, 60_000);
      expect(app.session.library).toBeUndefined();
    });

    it.each([{ stopped: true }, { retired: true }, { pending: "restore" as const }])(
      "closes the library at once when it is %o",
      async (why) => {
        const { lifecycle } = await begin();
        lifecycle.state = { ...late, ...why };
        await pass(ui, 6_000);
        expect(app.session.library).toBeUndefined();
      },
    );
  });

  it("starts afresh when another library opens", async () => {
    await open();
    await ui.act("chat-input", "change", "When is the race?");
    app.show("sources");
    await away("home-2");
    expect(app.nav.place).toBe("ask");
    expect(ui.get("chat-input").props.value).not.toBe("When is the race?");
  });

  it("answers a question that was open with its cancellation", async () => {
    await open();
    const agreed = app.nav.confirm({ title: "Delete it?", action: "Delete" });
    await away();
    await expect(agreed).resolves.toBe(false);
  });

  it("reads again when the owner asks", async () => {
    await open();
    const reads = library.to("GET", "/admin/sources").length;
    ui.runtime.receive({ type: "app", name: "command", value: "refresh" });
    await ui.settle();
    expect(library.to("GET", "/admin/sources").length).toBeGreaterThan(reads);
  });
});

describe("an application that opens itself again", () => {
  let directory: string;
  let handoverPath: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "omnesis-handover-"));
    handoverPath = join(directory, "restart.json");
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const write = async (): Promise<void> => {
    await open({}, { handoverPath });
    await ui.act("chat-input", "change", "When is the race?");
    app.show("notes");
    await ui.settle();
    await ui.act("notes-composer", "change", "Buy new laces");
    await ui.settle();
  };

  /** Asks to be opened again and is closed instead of answered. */
  const leave = async (): Promise<void> => {
    const leaving = app.updates.relaunch();
    await ui.settle();
    await app.close();
    await leaving;
  };

  it("goes on in the same place with everything that was being written", async () => {
    await write();
    await leave();
    expect(ui.calls.at(-1)?.method).toBe("relaunch");
    if (process.platform !== "win32") expect(statSync(handoverPath).mode & 0o777).toBe(0o600);
    await open({}, { handoverPath });
    expect(existsSync(handoverPath)).toBe(false);
    expect(app.nav.place).toBe("notes");
    expect(ui.get("notes-composer").props.value).toBe("Buy new laces");
    app.show("ask");
    await ui.settle();
    expect(ui.get("chat-input").props.value).toBe("When is the race?");
  });

  it("keeps nothing for another library", async () => {
    await write();
    await leave();
    ({ app, ui } = await openTestApp(
      { ...readyState, installationId: "home-2" },
      {},
      { handoverPath },
    ));
    expect(app.nav.place).toBe("ask");
    expect(ui.get("chat-input").props.value).not.toBe("When is the race?");
  });

  it("keeps nothing on disk when it could not be opened again", async () => {
    await write();
    ui.results.set("relaunch", new Error("The new version is missing."));
    await app.updates.relaunch();
    expect(existsSync(handoverPath)).toBe(false);
    expect(ui.get("notes-composer").props.value).toBe("Buy new laces");
  });

  it("starts normally from a damaged file", async () => {
    writeFileSync(handoverPath, "{");
    await open({}, { handoverPath });
    expect(app.nav.place).toBe("ask");
    expect(existsSync(handoverPath)).toBe(false);
  });
});

describe("a computer that runs out of space", () => {
  it("says so above every page but Setup, which it opens", async () => {
    ({ app, ui } = await openTestApp({
      ...readyState,
      storageAdmission: { state: "blocked", validUntil: Number.MAX_SAFE_INTEGER },
    }));
    app.show("search");
    await ui.settle();
    expect(ui.get("required-setup").props.title).toBe("Collection is paused to protect storage");
    expect(ui.find("required-setup-dismiss")).toBeUndefined();
    await ui.act("required-setup-action");
    expect(app.nav.place).toBe("setup");
    expect(ui.find("required-setup")).toBeUndefined();
    // Settings shows it in its own words.
    app.show("settings");
    await ui.settle();
    expect(ui.find("required-setup")).toBeUndefined();
  });
});

describe("a source that needs its owner", () => {
  beforeEach(() => {
    library.on("GET", "/admin/sync/status", {
      items: [
        { sourceId: "notes", state: "synced" },
        { sourceId: "mail", state: "needs-auth" },
      ],
    });
  });

  it("is counted when it is not the only one", async () => {
    library.on("GET", "/admin/sync/status", {
      items: ["notes", "mail"].map((sourceId) => ({ sourceId, state: "needs-auth" })),
    });
    await open();
    expect(ui.get("required-setup").props.title).toBe("2 sources need you");
  });

  it("is reported above every page but Sources, which shows it itself", async () => {
    await open();
    expect(ui.get("required-setup").props.title).toBe("A source needs you");
    app.show("sources");
    await ui.settle();
    expect(ui.find("required-setup")).toBeUndefined();
    app.show("search");
    await ui.settle();
    expect(ui.find("required-setup")).toBeDefined();
  });

  it("holds nothing else back on Sources", async () => {
    ({ app, ui } = await openTestApp({
      ...readyState,
      storageAdmission: { state: "blocked", validUntil: Number.MAX_SAFE_INTEGER },
    }));
    app.show("sources");
    await ui.settle();
    expect(ui.get("required-setup").props.title).toBe("Collection is paused to protect storage");
  });
});

describe("what waits for the owner", () => {
  beforeEach(() => {
    library.on("GET", "/portal/api/access/pending", {
      pendingRequests: [
        { id: "r1", clientName: "Example Assistant", expiresAt: Date.now() + 600_000 },
      ],
    });
  });

  it("has one sidebar row with the number, which opens the only request itself", async () => {
    await open();
    expect(ui.get("sidebar-approvals").props).toMatchObject({
      title: "Approvals waiting",
      count: 1,
      selected: false,
    });
    expect(ui.get("sidebar-place-assistants").props.count).toBeUndefined();
    await ui.act("sidebar-approvals");
    expect(ui.page.name).toBe("connection-request");
    expect(ui.get("sidebar-approvals").props.selected).toBe(true);
    expect(ui.get("sidebar-place-ask").props.selected).toBe(false);
    // From a page opened there, the row still says where the owner is, and leads back.
    app.nav.push(auditScreen(app));
    await ui.settle();
    expect(ui.get("sidebar-approvals").props.selected).toBe(true);
    expect(ui.get("sidebar-place-ask").props.selected).toBe(false);
    await ui.act("sidebar-approvals");
    expect(ui.page.name).toBe("connection-request");
    expect(app.nav.stack).toHaveLength(2);
  });

  it("opens the page that lists them when several wait, and is gone once none does", async () => {
    library.on("GET", "/admin/cloud-pairing/requests", {
      items: [
        {
          requestId: "d1",
          kind: "ios",
          name: "Maya’s phone",
          status: "pending",
          verificationCode: "0417 92",
          expiresAt: Date.now() + 600_000,
        },
      ],
    });
    await open();
    expect(ui.get("sidebar-approvals").props.count).toBe(2);
    await ui.act("sidebar-approvals");
    expect(ui.page.name).toBe("approvals");
    expect(ui.get("sidebar-approvals").props.selected).toBe(true);
    expect(ui.get("sidebar-place-ask").props.selected).toBe(false);
    // From a request opened there, the row leads back to the list.
    await ui.act("approval-device-d1");
    await ui.act("sidebar-approvals");
    expect(ui.page.name).toBe("approvals");
    expect(app.nav.stack).toHaveLength(2);
    library.on("GET", "/portal/api/access/pending", { pendingRequests: [] });
    library.on("GET", "/admin/cloud-pairing/requests", { items: [] });
    await app.library.approvals.refresh();
    await ui.settle();
    expect(ui.find("sidebar-approvals")).toBeUndefined();
    expect(ui.get("sidebar-place-ask").props.selected).toBe(true);
    expect(ui.find("approvals-none")).toBeDefined();
  });
});

describe("a question asked outside the window", () => {
  it("waits for the library and is then asked once", async () => {
    const opened = await openTestApp({ phase: "waiting" });
    ({ app, ui } = opened);
    ui.runtime.receive({ type: "app", name: "ask", value: "When is the workshop?" });
    await ui.settle();
    opened.lifecycle.state = readyState;
    await app.session.command("status");
    await ui.settle();
    expect(app.nav.place).toBe("ask");
    expect(ui.text()).toContain("When is the workshop?");
  });

  it("is only written, not sent, once its answer can no longer be expected", async () => {
    stopClock();
    const opened = await openTestApp({ phase: "welcome" });
    ({ app, ui } = opened);
    expect(ui.find("held-question-notice")).toBeUndefined();
    ui.runtime.receive({ type: "app", name: "ask", value: "When is the workshop?" });
    await ui.settle();
    expect(ui.find("held-question-notice")).toBeDefined();
    await pass(ui, 120_000);
    expect(ui.find("held-question-notice")).toBeUndefined();
    opened.lifecycle.state = readyState;
    await app.session.command("status");
    await ui.settle();
    expect(ui.get("chat-input").props.value).toBe("When is the workshop?");
    expect(library.to("POST", "/agent/sessions")).toHaveLength(0);
  });
});

describe("a library that is already open", () => {
  const start: LifecycleState = {
    ...readyState,
    installationId: "home-1",
    connection: { url: "https://library.example.com", token: "first-start" },
  };
  const given = { ...start.connection!, token: "own", collectorDeviceId: THIS_COMPUTER };

  beforeEach(() => {
    library.on("GET", "/admin/sources", { items: [] });
    library.on("GET", "/admin/source-descriptors", { items: [] });
  });

  it("keeps the page when the application is given its own credential", async () => {
    const { lifecycle } = ({ app, ui } = await openTestApp(start));
    app.show("sources");
    await ui.settle();
    await ui.act("add-source-empty");
    const asked = library.to("GET", "/admin/source-descriptors").length;
    const opened = app.library;
    const { id } = ui.page;
    lifecycle.state = { ...start, connection: given };
    await app.session.command("status");
    await ui.settle();
    expect(app.library).toBe(opened);
    expect(app.library.api.connection).toEqual(given);
    expect(ui.page.id).toBe(id);
    // The kinds of source are read again, because this computer may only now offer its own.
    expect(library.to("GET", "/admin/source-descriptors").length).toBeGreaterThan(asked);
  });

  it("keeps the page when a joined computer reaches it on another port", async () => {
    const joined: LifecycleState = {
      ...start,
      mode: "joined",
      connection: { url: "http://127.0.0.1:41000", token: "own", deviceId: "d1" },
    };
    const { lifecycle } = ({ app, ui } = await openTestApp(joined));
    app.show("sources");
    await ui.settle();
    await ui.act("add-source-empty");
    const opened = app.library;
    const { id } = ui.page;
    const moved = { ...joined.connection!, url: "http://127.0.0.1:42000" };
    lifecycle.state = { ...joined, connection: moved };
    await app.session.command("status");
    await ui.settle();
    expect(app.library).toBe(opened);
    expect(app.library.api.connection).toEqual(moved);
    expect(ui.page.id).toBe(id);
    // The same port may lead to another library after this computer joined that one.
    lifecycle.state = {
      ...joined,
      connection: { ...moved, url: "http://127.0.0.1:43000", deviceId: "d2" },
    };
    await app.session.command("status");
    await ui.settle();
    expect(app.library).not.toBe(opened);
  });

  it("reads again what is shown when the owner comes back to the window", async () => {
    ({ app, ui } = await openTestApp(start));
    const focus = async (value: boolean) => {
      ui.runtime.receive({ type: "app", name: "focus", value });
      await ui.settle();
    };
    await focus(true);
    const asked = library.to("GET", "/admin/sources").length;
    await focus(false);
    await focus(true);
    // It was read a moment ago.
    expect(library.to("GET", "/admin/sources")).toHaveLength(asked);
  });

  it("is replaced by one at another address", async () => {
    const { lifecycle } = ({ app, ui } = await openTestApp(start));
    const opened = app.library;
    lifecycle.state = { ...start, connection: { ...given, url: "https://other.example.com" } };
    await app.session.command("status");
    await ui.settle();
    expect(app.library).not.toBe(opened);
    expect(opened.api.signal.aborted).toBe(true);
  });
});
