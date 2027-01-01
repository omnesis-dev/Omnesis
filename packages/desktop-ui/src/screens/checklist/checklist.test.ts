// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/app.js";
import { FakeLifecycle, TestApplication, testHello } from "../../testing/harness.js";
import {
  collectingState,
  CollectingLibrary,
  computer,
  HERE,
  joinedState,
  kind,
  source,
  THERE,
} from "../../testing/collecting-library.js";
import { readyState, refusal } from "../../testing/library-stub.js";
import { modelsAnswer } from "../../testing/settings.js";
import { pass, stopClock } from "../../testing/timers.js";
import type { Icon } from "../../protocol/shapes.js";
import type { LifecycleState } from "../../app/lifecycle.js";

const LONG = Number.MAX_SAFE_INTEGER;

let library: CollectingLibrary;
let app: App;
let ui: TestApplication;
let lifecycle: FakeLifecycle;

beforeEach(() => {
  stopClock();
  library = new CollectingLibrary();
});

afterEach(async () => {
  await app.close();
  library.restore();
  vi.useRealTimers();
});

/** Opens the page on a computer whose system already answers what is asked of it. */
async function open(state: LifecycleState = collectingState, system: object = {}): Promise<void> {
  lifecycle = new FakeLifecycle(state);
  ui = new TestApplication(() => app.render());
  ui.results.set("readComputer", { openAtLogin: true, portable: false, sleeps: false, ...system });
  app = new App(ui.runtime, testHello, lifecycle);
  app.start();
  await ui.settle();
  app.show("setup");
  await ui.settle();
}

/** What the page ticks off, by what it says. */
const rowNames = (): (string | undefined)[] =>
  ui
    .get("setup-readiness")
    .slots.get("children")!
    .map(({ name }) => name);
const ready = () =>
  ui
    .all()
    .filter(({ name }) => name?.startsWith("setup-ready-"))
    .map(({ props }) => props.title);

const needs = () =>
  app.readiness.requirements.filter(({ state }) => state === "attention").map(({ id }) => id);

describe("whether this computer is ready", () => {
  it("says that all is well, and what was checked", async () => {
    library.sources = [source("notes")];
    library.health = [{ sourceId: "notes:local", state: "synced" }];
    await open();
    expect(app.readiness.state).toBe("ready");
    expect(ui.get("setup-hero").props).toMatchObject({ kind: "ready", title: "You’re all set" });
    expect(ready()).toEqual([
      "Library connected and protected",
      "Opens when you sign in",
      "Stays awake when plugged in",
      "Enough free space",
      "Access away from home",
      "Permissions granted",
      "Sources connected",
    ]);
  });

  it("repeats what became of the account until this computer is ready", async () => {
    await open(collectingState, { backgroundAtLogin: false, openAtLogin: false });
    expect(ui.find("account-connected")).toBeUndefined();
    lifecycle.raise({
      id: "a",
      kind: "accountConnect",
      intent: "create",
      stage: "done",
      existingAccount: false,
    });
    await ui.settle();
    app.show("setup");
    await ui.settle();
    expect(app.readiness.state).toBe("attention");
    expect(ui.get("account-connected").props.title).toBe("Connected to your Omnesis account");
    ui.results.set("readComputer", { openAtLogin: false, backgroundAtLogin: true });
    await app.readiness.refreshComputer();
    await ui.settle();
    expect(app.readiness.state).toBe("ready");
    expect(ui.find("account-connected")).toBeUndefined();
  });

  it("ticks off nothing that was not reported", async () => {
    library.sources = [source("notes")];
    await open(collectingState, { openAtLogin: undefined, sleeps: undefined });
    expect(app.readiness.state).toBe("ready");
    expect(ready()).toEqual([
      "Library connected and protected",
      "Enough free space",
      "Access away from home",
    ]);
  });

  it("ticks off only what a computer that joined does itself", async () => {
    await open(joinedState);
    expect(ready()).toEqual([
      "Library connected and protected",
      "Opens when you sign in",
      "No permissions needed yet",
    ]);
  });

  it("does not call a library connected that stopped answering a computer that only uses it", async () => {
    await open({ ...joinedState, collecting: false });
    expect(ready()).toContain("Library connected and protected");
    library.on("GET", "/admin/sources", () => {
      throw new TypeError("fetch failed");
    });
    await pass(ui, 60_000);
    expect(app.library.failure).toBeDefined();
    expect(ready()).not.toContain("Library connected and protected");
  });

  it("checks before a library is open instead of guessing", async () => {
    await open({ phase: "waiting" });
    expect(app.readiness.state).toBe("checking");
    expect(app.readiness.title).toBeUndefined();
  });

  it("names the first thing to put right, in the order that matters", async () => {
    library.sources = [source("notes"), source("mail")];
    library.health = [
      { sourceId: "notes:local", state: "permission-degraded" },
      { sourceId: "mail:local", state: "needs-auth" },
    ];
    await open(
      {
        ...collectingState,
        storageAdmission: { state: "blocked", validUntil: LONG },
        remoteRoute: { state: "blocked", validUntil: LONG },
      },
      { sleeps: true },
    );
    expect(needs()).toEqual(["power", "storage", "route", "access", "sources"]);
    expect(app.readiness.title).toBe("Keep this computer awake");
    expect(ui.get("setup-hero").props.title).toBe("Keep this computer awake");
    const suggested = ui
      .all()
      .filter(({ kind: type, props }) => type === "button" && props.style === "suggested");
    expect(suggested.map(({ name }) => name)).toEqual([]);
    expect(ready()).toEqual(["Library connected and protected", "Opens when you sign in"]);
    // What is wrong stays at its place among what is fine.
    expect(rowNames().slice(0, 4)).toEqual([
      "setup-ready-library",
      "setup-ready-startup",
      "setup-requirement-power",
      "setup-requirement-storage",
    ]);
  });

  it("leaves opening at sign-in to the settings: the library runs without the application", async () => {
    await open(collectingState, { openAtLogin: false });
    expect(needs()).toEqual([]);
    expect(app.readiness).toMatchObject({ state: "ready", opensAtLogin: false });
  });

  it("says when the system will not start the library, and opens the page that turns it on", async () => {
    await open(collectingState, { openAtLogin: false, backgroundAtLogin: false });
    expect(needs()).toEqual(["startup"]);
    expect(app.readiness.title).toBe("Your library doesn’t start by itself");
    await ui.act("setup-startup");
    expect(ui.calls).toContainEqual({ method: "openSystemSettings", params: { page: "startup" } });
    ui.results.set("readComputer", { openAtLogin: false, backgroundAtLogin: true });
    await app.readiness.refreshComputer();
    expect(needs()).toEqual([]);
  });

  it("asks nothing about the start where the application starts the library too", async () => {
    await open(collectingState, { openAtLogin: true, backgroundAtLogin: false });
    expect(needs()).toEqual([]);
  });

  it("says that collection does not start, and nothing where none is expected", async () => {
    const off = { openAtLogin: false, backgroundAtLogin: false };
    await open(joinedState, off);
    expect(app.readiness.title).toBe("Collection doesn’t start by itself");
    await open({ ...joinedState, collecting: false }, off);
    expect(needs()).toEqual([]);
  });

  it("asks to keep a desktop computer awake, as advice the owner may refuse", async () => {
    await open(collectingState, { sleeps: true });
    expect(ui.get("setup-hero").props.title).toBe("Keep this computer awake");
    expect(app.readiness).toMatchObject({ title: "Keep this computer awake" });
    await ui.act("setup-power");
    expect(ui.page.props.title).toBe("Keep this computer awake");
    expect(ui.text()).not.toContain("lid");
    await ui.act("keep-awake-settings");
    expect(ui.calls).toContainEqual({ method: "openSystemSettings", params: { page: "power" } });
    expect(ui.find("keep-awake-ready")).toBeUndefined();
    ui.results.set("readComputer", { sleeps: false, portable: false });
    await app.readiness.refreshComputer();
    await ui.settle();
    expect(ui.get("keep-awake-ready")).toBeDefined();
    await ui.act("keep-awake-guide");
    expect(ui.calls.at(-1)?.method).toBe("openUrl");
    const badges = () => ui.all().filter(({ kind }) => kind === "icon");
    expect(badges().map(({ props }) => props.description)).toEqual([
      "Step 1, done",
      "Step 2, done",
    ]);
  });

  it("only explains the lid of a portable one", async () => {
    await open(collectingState, { sleeps: true, portable: true });
    expect(app.readiness.state).toBe("ready");
    expect(ui.find("setup-sleep")).toBeDefined();
    await ui.act("setup-keep-awake");
    expect(ui.text()).toContain("Keep the lid open.");
    const numbers = ui
      .all()
      .filter(({ kind }) => kind === "icon")
      .map(({ props }) => (props.icon as Icon).monogram);
    expect(numbers).toEqual(["1", "2", "3", "4"]);
    ui.results.set("readComputer", { sleeps: true, portable: true, onBattery: false });
    await app.readiness.refreshComputer();
    await ui.settle();
    const first = ui.all().find(({ kind }) => kind === "icon");
    expect(first?.props.description).toBe("Step 1, done");
  });

  it("leaves sleep, space and remote access to the computer that keeps the library", async () => {
    await open(
      { ...joinedState, storageAdmission: undefined, remoteRoute: undefined },
      { sleeps: true },
    );
    expect(app.readiness.state).toBe("ready");
  });

  it("asks nothing where the system does not answer", async () => {
    await open(collectingState, { openAtLogin: undefined, sleeps: undefined });
    expect(app.readiness.state).toBe("ready");
  });

  it("stops trusting old evidence about free space", async () => {
    await open({
      ...collectingState,
      storageAdmission: { state: "ready", validUntil: Date.now() + 10_000 },
    });
    expect(app.readiness.state).toBe("ready");
    await pass(ui, 40_000);
    expect(app.readiness.title).toBe("Free space couldn’t be checked");
  });

  it("gives a library that just started half a minute to open the way in", async () => {
    await open({ ...collectingState, remoteRoute: { state: "unavailable" } });
    expect(app.readiness.state).toBe("checking");
    await pass(ui, 33_000);
    expect(app.readiness.title).toBe("Check remote access");
  });

  it("leads back from a removal on another device, even before the first source", async () => {
    library.sources = [];
    library.devices = [computer(HERE, "Desk", { online: false, revokedAt: 5 })];
    await open(joinedState);
    expect(app.readiness.title).toBe("This computer needs to reconnect");
    app.show("setup");
    await ui.settle();
    await ui.act("setup-reconnect");
    expect(ui.find("collecting-reconnect")).toBeDefined();
  });

  it("gives a collector a minute to come back before it needs its owner", async () => {
    library.devices = [computer(HERE, "Desk")];
    library.sources = [source("notes")];
    library.health = [{ sourceId: "notes:local", state: "synced" }];
    await open();
    expect(app.readiness.state).toBe("ready");
    library.devices = [computer(HERE, "Desk", { online: false })];
    await pass(ui, 45_000);
    expect(app.readiness.state).toBe("ready");
    await pass(ui, 75_000);
    expect(app.readiness.title).toBe("This computer needs to reconnect");
    library.devices = [computer(HERE, "Desk")];
    await pass(ui, 30_000);
    expect(app.readiness.state).toBe("ready");
  });

  it("gives a collector that has not started yet longer than one that went away", async () => {
    library.devices = [computer(HERE, "Desk", { online: false })];
    library.sources = [source("notes")];
    await open();
    await pass(ui, 150_000);
    expect(app.readiness.state).toBe("checking");
    await pass(ui, 60_000);
    expect(app.readiness.title).toBe("This computer needs to reconnect");
  });

  it("notices within seconds that a collector came back", async () => {
    library.devices = [computer(HERE, "Desk", { online: false })];
    library.sources = [source("notes")];
    await open();
    expect(app.readiness.state).toBe("checking");
    library.devices = [computer(HERE, "Desk")];
    await pass(ui, 4_000);
    expect(app.readiness.state).toBe("ready");
  });

  it("waits for this computer to pair even before the first source is added", async () => {
    const connection = { ...readyState.connection!, collectorDeviceId: undefined };
    await open({ ...collectingState, connection });
    expect(app.readiness.requirements).toMatchObject([{ id: "devices", state: "checking" }]);
    expect(app.readiness.state).toBe("checking");
    await pass(ui, 210_000);
    expect(app.readiness.title).toBe("This computer needs to reconnect");
  });

  it("finishes checking a computer that has no collector yet, then says it is missing", async () => {
    library.sources = [source("notes")];
    library.health = [{ sourceId: "notes:local", state: "needs-auth" }];
    const connection = { ...readyState.connection!, collectorDeviceId: undefined };
    await open({ ...collectingState, connection });
    expect(app.readiness.requirements).toMatchObject([{ id: "devices", state: "checking" }]);
    await pass(ui, 210_000);
    expect(app.readiness.title).toBe("This computer needs to reconnect");
  });

  it("asks again soon before it says that the sources could not be checked", async () => {
    let down = true;
    library.sources = [source("notes")];
    library.health = [{ sourceId: "notes:local", state: "synced" }];
    library.on("GET", "/admin/sync/status", () => {
      if (down) throw refusal(503);
      return { items: library.health };
    });
    await open();
    expect(app.readiness.state).toBe("checking");
    await pass(ui, 3000);
    expect(app.readiness.title).toBe("Couldn’t check your sources");
    expect(app.readiness.requirements).toHaveLength(1);
    down = false;
    await pass(ui, 15_000);
    expect(app.readiness.state).toBe("ready");
    down = true;
    await pass(ui, 15_000);
    await ui.act("setup-source-connection");
    expect(app.nav.place).toBe("sources");
  });

  it("names the other computer when the library kept there does not answer", async () => {
    let down = false;
    library.sources = [source("notes")];
    library.health = [{ sourceId: "notes:local", state: "synced" }];
    library.on("GET", "/admin/sync/status", () => {
      if (down) throw refusal(503);
      return { items: library.health };
    });
    await open(joinedState);
    expect(ui.all().some(({ name }) => name === "setup-models")).toBe(true);
    down = true;
    await pass(ui, 30_000);
    expect(ui.get("setup-hero").props.title).toBe("Your library can’t be reached");
    expect(app.readiness.title).toContain("Studio");
    const names = ui.all().map(({ name }) => name);
    expect(names).not.toContain("setup-source-connection");
    expect(names).not.toContain("setup-models");
    down = false;
    await pass(ui, 15_000);
    expect(app.readiness.state).toBe("ready");
    expect(ui.all().some(({ name }) => name === "setup-models")).toBe(true);
  });

  it.each(["stop", "remove"])(
    "says nothing about a library its owner closes with %s",
    async (command) => {
      let down = false;
      library.sources = [source("notes")];
      library.health = [{ sourceId: "notes:local", state: "synced" }];
      library.on("GET", "/admin/sync/status", () => {
        if (down) throw refusal(503);
        return { items: library.health };
      });
      await open();
      expect(app.readiness.state).toBe("ready");
      let finish = (): void => {};
      lifecycle.answers.set(command, () => new Promise<void>((resolve) => (finish = resolve)));
      const closing = app.session.request(command);
      down = true;
      await pass(ui, 30_000);
      expect(app.readiness.state).toBe("ready");
      finish();
      await closing;
      await pass(ui, 15_000);
      expect(app.readiness.title).toBe("Couldn’t check your sources");
    },
  );

  it("stays quiet when only the first question went unanswered", async () => {
    let asked = 0;
    library.sources = [source("notes")];
    library.on("GET", "/admin/sync/status", () => {
      if (++asked === 1) throw refusal(503);
      return { items: [] };
    });
    await open();
    expect(app.readiness.state).toBe("checking");
    await pass(ui, 3000);
    expect(app.readiness.state).toBe("ready");
  });

  it("leaves the troubles of another computer to that computer", async () => {
    library.devices.push(computer(THERE, "Studio"));
    library.sources = [source("notes", { deviceId: THERE })];
    library.health = [{ sourceId: "notes:local", state: "needs-auth" }];
    await open();
    expect(app.readiness.state).toBe("ready");
  });
});

describe("the optional steps", () => {
  it("count a paired phone as done, also while it is offline", async () => {
    const phone = (online: boolean) => computer("p1", "Pocket", { kind: "android", online });
    library.devices.push(phone(false));
    await open();
    expect(ui.get("setup-iphone").props).toMatchObject({
      detail: "Paired, currently offline",
      status: { kind: "ready" },
    });
    library.devices = [computer(HERE, "Desk"), phone(true)];
    library.sources = [source("notes", { deviceId: HERE })];
    await pass(ui, 30_000);
    expect(ui.get("setup-iphone").props.detail).toBe("Connected");
    expect(ui.get("setup-sources").props.status).toEqual({ kind: "ready" });
  });

  it("say when an assistant has to sign in again, or is about to", async () => {
    const assistant = (...credentials: object[]) => ({
      principals: [{ id: "a1", name: "Assistant", grants: [{ id: "g1", credentials }] }],
    });
    const expired = { id: "c1", expiresAt: Date.now() - 1000 };
    library.on("GET", "/admin/access", assistant(expired));
    await open();
    expect(ui.get("setup-link").props).toMatchObject({
      detail: "Needs signing in again",
      status: { kind: "attention", label: "Needs you" },
    });
    library.on("GET", "/admin/access", assistant(expired, { id: "c2", status: "pending" }));
    await pass(ui, 30_000);
    expect(ui.get("setup-link").props).toMatchObject({ detail: "Finishing sign-in" });
    expect(ui.get("setup-link").props.status).toBeUndefined();
    library.on("GET", "/admin/access", assistant(expired, { id: "c3", status: "active" }));
    await pass(ui, 30_000);
    expect(ui.get("setup-link").props).toMatchObject({
      detail: "Connected",
      status: { kind: "ready" },
    });
  });

  it("show what is done and lead to what is not", async () => {
    library.on("GET", "/admin/access", { principals: [] });
    library.on("GET", "/agent/model", {
      configured: true,
      available: true,
      modelName: "Example 1",
    });
    library.kinds = [kind("notes", "Notes")];
    await open();
    expect(ui.get("setup-sources").props.status).toBeUndefined();
    expect(ui.get("setup-models").props).toMatchObject({
      detail: "Example 1",
      status: { kind: "ready" },
    });
    expect(ui.get("setup-link").props.status).toBeUndefined();
    await ui.act("setup-sources");
    expect(ui.page.name).toBe("add-source-page");
    app.show("setup");
    await ui.settle();
    await ui.act("setup-iphone");
    expect(ui.page.props.title).toBe("Connect your phone");
  });

  it("offer ChatGPT on its own while nothing answers yet", async () => {
    library.on("GET", "/admin/model-credentials", { items: [] });
    library.on(
      "GET",
      "/admin/models",
      modelsAnswer({ codex: { loggedIn: false, models: [], runtime: { supported: true } } }),
    );
    await open();
    expect(ui.get("chatgpt-invitation")).toBeDefined();
    expect(ui.find("setup-models")).toBeUndefined();
    const texts = ui.text();
    expect(texts.indexOf("Get answers with ChatGPT")).toBeGreaterThan(
      texts.indexOf("Optional steps"),
    );
    await ui.act("ai-hero-other");
    expect(ui.get("settings-tabs").props.selected).toBe("ai");
  });

  it("say when the phone or the model needs the owner", async () => {
    library.devices.push(
      computer("p1", "Pocket", { kind: "android", needsPairing: true, revokedAt: 4 }),
    );
    library.on("GET", "/agent/model", { configured: true, available: false });
    await open();
    expect(ui.get("setup-iphone").props.detail).toBe("Your phone needs to reconnect");
    expect(ui.get("setup-models").props.detail).toBe("Your model needs you");
    const status = { kind: "attention", label: "Needs you" };
    expect(ui.get("setup-iphone").props.status).toEqual(status);
    expect(ui.get("setup-models").props.status).toEqual(status);
    await ui.act("setup-iphone");
    expect(app.nav.place).toBe("devices");
  });

  it("offer no sources on a computer that only uses the library", async () => {
    await open({ ...joinedState, collecting: false });
    expect(ui.find("setup-sources")).toBeUndefined();
    await ui.act("setup-library-only");
    expect(ui.page.name).toBe("collecting");
  });

  it("ask whether an address the library found is the owner’s", async () => {
    library.on("GET", "/people/stats", { selfDetected: false });
    library.on("GET", "/admin/self/candidate", { candidate: { email: "maya@example.com" } });
    library.on("PUT", "/admin/self", {
      personId: "me",
      self: { name: "Maya", emails: ["maya@example.com"], phones: [] },
    });
    await open();
    const texts = ui.text();
    const asked = texts.indexOf("Is maya@example.com you?");
    expect(asked).toBeGreaterThan(texts.indexOf("This computer"));
    expect(asked).toBeLessThan(texts.indexOf("Optional steps"));
    await ui.act("owner-question-yes");
    expect(ui.get("owner-question-saved").props.title).toBe("Saved: you are Maya");
  });

  it("do not ask who the owner is while the library has no address to suggest", async () => {
    library.on("GET", "/people/stats", { selfDetected: false });
    library.on("GET", "/admin/self/candidate", { candidate: null });
    await open();
    expect(ui.find("owner-question")).toBeUndefined();
  });

  it("ask about installation reports until the owner has answered", async () => {
    let acknowledged = false;
    library.on("GET", "/admin/telemetry", () => ({
      enabled: true,
      acknowledged,
      forcedDisabled: false,
      runtimeAllowed: true,
    }));
    library.on("PATCH", "/admin/config", () => {
      acknowledged = true;
      return {};
    });
    await open();
    expect(ui.text()).toContain("Omnesis counts active installations");
    await ui.act("reports-allow");
    expect(ui.find("reports-question")).toBeUndefined();
  });
});
