// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { refusal } from "../../testing/library-stub.js";
import { home, joined, settingsTests, useOnly } from "../../testing/settings.js";
import { pass, stopClock } from "../../testing/timers.js";
import { settingsScreen } from "./index.js";
import type { LifecycleState } from "../../app/lifecycle.js";

const tests = settingsTests();

const relay = {
  account: { linked: true },
  config: { relayUrl: "https://relay.example.com" },
  tunnel: { state: "online" },
  certificate: { state: "valid" },
};

describe("the general section", () => {
  it("keeps the appearance the owner chose", async () => {
    const { ui, app } = await tests.open();
    await ui.act("desktop-appearance", "change", "dark");
    expect(ui.calls).toContainEqual({ method: "setTheme", params: { theme: "dark" } });
    app.nav.show("settings", settingsScreen(app));
    await ui.settle();
    expect(ui.get("desktop-appearance").props.value).toBe("dark");
  });

  it("opens Omnesis at sign-in when asked", async () => {
    const { ui } = await tests.open();
    ui.results.set("readComputer", { openAtLogin: true });
    await ui.act("settings-startup", "change", true);
    expect(ui.calls).toContainEqual({ method: "setOpenAtLogin", params: { enabled: true } });
    expect(ui.get("settings-startup").props.value).toBe(true);
    expect(ui.calls.map(({ method }) => method)).not.toContain("openSystemSettings");
  });

  it("shows the system’s own page when only the owner may turn that on", async () => {
    const { ui } = await tests.open();
    ui.results.set("readComputer", { openAtLogin: false });
    await ui.act("settings-startup", "change", true);
    expect(ui.calls).toContainEqual({ method: "openSystemSettings", params: { page: "startup" } });
    expect(ui.get("settings-startup").props.value).toBe(false);
  });

  it("says that opening Omnesis starts the library where the system would not", async () => {
    const { ui, app } = await tests.open();
    expect(ui.get("settings-startup").props.subtitle).toContain("either way");
    ui.results.set("readComputer", { openAtLogin: true, backgroundAtLogin: false });
    await app.readiness.refreshComputer();
    await ui.settle();
    expect(ui.get("settings-startup").props.subtitle).toContain("It also starts your library");
  });

  it("links to the owner’s account pages, also from a computer that joined", async () => {
    tests.library.on("GET", "/admin/cloud-relay", relay);
    const { ui } = await tests.open("general", joined);
    await ui.act("settings-manage-account");
    expect(ui.calls).toContainEqual({
      method: "openUrl",
      params: { url: "https://relay.example.com/_relay/account" },
    });
  });

  it("says so when no browser can open a page", async () => {
    tests.library.on("GET", "/admin/cloud-relay", relay);
    const { ui, app } = await tests.open("general", joined);
    ui.results.set("openUrl", new Error("No application is registered as handling this file"));
    await ui.act("settings-manage-account");
    expect(app.session.failure).toBe(
      "Omnesis couldn’t open the page. Check that this computer has a web browser.",
    );
  });

  it("offers no account link without an account, or with an address that isn’t secure", async () => {
    tests.library.on("GET", "/admin/cloud-relay", { ...relay, account: { linked: false } });
    const first = await tests.open();
    expect(first.ui.find("settings-manage-account")).toBeUndefined();
    tests.library.on("GET", "/admin/cloud-relay", {
      ...relay,
      config: { relayUrl: "http://relay.example.com" },
    });
    const second = await tests.open();
    expect(second.ui.find("settings-manage-account")).toBeUndefined();
  });

  it("opens the portal signed in, and says when it couldn’t", async () => {
    const { ui, lifecycle, commands } = await tests.open();
    await ui.act("settings-open-portal");
    expect(commands()).toContain("openPortal");
    lifecycle.answers.set("openPortal", () => {
      throw new Error("ECONNREFUSED 127.0.0.1:1");
    });
    await ui.act("settings-open-portal");
    expect(ui.get("settings-problem").props.title).toBe("The web portal didn’t open. Try again.");
    expect(ui.text()).not.toContain("ECONNREFUSED");
  });

  it("stops Omnesis only after asking", async () => {
    const { ui, commands } = await tests.open();
    await ui.act("settings-stop");
    await ui.act("settings-stop-confirm", "choose", "cancel");
    expect(commands()).not.toContain("stop");
    await ui.act("settings-stop");
    await ui.act("settings-stop-confirm", "choose", "confirm");
    expect(commands()).toContain("stop");
  });

  it.each([
    [home, "Your other devices can’t reach your library until"],
    [joined, "Nothing is collected until"],
    [useOnly, "Omnesis stops on this computer until"],
  ])("says what stops with Omnesis, for each kind of computer", async (state, text) => {
    const { ui } = await tests.open("general", state);
    expect(ui.text()).toContain(text);
  });

  it("leads from a full disk to the storage section", async () => {
    const { ui } = await tests.open("general", {
      ...home,
      storageAdmission: { state: "blocked", validUntil: Date.now() + 60_000 },
    });
    expect(ui.get("settings-room").props.status).toMatchObject({ label: "Paused" });
    await ui.act("settings-room");
    expect(ui.get("settings-tabs").props.selected).toBe("storage");
  });

  it("says what keeps the library within reach, only as far as it was found out", async () => {
    tests.library.on("GET", "/admin/cloud-relay", relay);
    const evidence = { state: "ready", validUntil: Date.now() + 60_000 };
    const { ui, app } = await tests.open("general", {
      ...home,
      storageAdmission: evidence,
      remoteRoute: evidence,
    });
    expect(ui.get("settings-library-status").props).toMatchObject({
      kind: "ready",
      title: "Your library is connected",
    });
    const label = (name: string) => (ui.get(name).props.status as { label: string }).label;
    expect(label("settings-connection")).toBe("Online");
    expect(label("settings-room")).toBe("Ready");
    ui.results.set("readComputer", { sleeps: true, portable: false });
    await app.readiness.refreshComputer();
    await ui.settle();
    expect(label("settings-awake")).toBe("Sleeps");
    ui.results.set("readComputer", { portable: true });
    await app.readiness.refreshComputer();
    await ui.settle();
    expect(label("settings-awake")).toBe("Can sleep");
    app.session.accept({ ...home, storageAdmission: undefined, remoteRoute: undefined });
    await ui.settle();
    expect(label("settings-connection")).toBe("Checking");
    expect(label("settings-room")).toBe("Checking");
  });

  const lid = "Your library pauses while the lid is closed or this computer sleeps.";
  it.each([
    [
      "stays awake while plugged in",
      { sleeps: false, onBattery: false },
      { kind: "ready", label: "Ready" },
      "Sleep is off while plugged in. Keep the lid open.",
    ],
    [
      "runs from its battery",
      { sleeps: false, onBattery: true },
      { kind: "attention", label: "On battery" },
      "Plug in this computer and keep the lid open so your phone and assistants can reach your library.",
    ],
    [
      "runs from its battery and sleeps by itself",
      { sleeps: true, onBattery: true },
      { kind: "attention", label: "On battery" },
      "Plug in this computer and keep the lid open. In Power settings, prevent automatic sleep while plugged in.",
    ],
    [
      "is plugged in and sleeps by itself",
      { sleeps: true, onBattery: false },
      { kind: "paused", label: "Can sleep" },
      lid,
    ],
    [
      "sleeps by itself and does not say what it runs from",
      { sleeps: true },
      { kind: "paused", label: "Can sleep" },
      lid,
    ],
  ])("says what a laptop that %s needs", async (_laptop, reading, status, subtitle) => {
    const { ui, app } = await tests.open("general", home);
    ui.results.set("readComputer", { portable: true, ...reading });
    await app.readiness.refreshComputer();
    await ui.settle();
    expect(ui.get("settings-awake").props).toMatchObject({ status, subtitle });
  });

  it("does not call the library reachable once the connection can’t be checked", async () => {
    stopClock();
    tests.library.on("GET", "/admin/cloud-relay", relay);
    const { ui } = await tests.open("general", {
      ...home,
      remoteRoute: { state: "ready", validUntil: Date.now() + 3_600_000 },
    });
    expect(ui.get("settings-connection").props.status).toMatchObject({ label: "Online" });
    tests.library.on("GET", "/admin/cloud-relay", () => {
      throw refusal(500);
    });
    await pass(ui, 60_000);
    expect(ui.get("settings-connection").props).toMatchObject({
      status: { label: "Unknown" },
      subtitle: "Omnesis couldn’t check the connection.",
    });
  });

  it("agrees with the connection’s own page that the library is out of reach", async () => {
    tests.library.on("GET", "/admin/cloud-relay", { ...relay, tunnel: { state: "offline" } });
    const { ui } = await tests.open("general", home);
    expect(ui.get("settings-connection").props.status).toMatchObject({ label: "Offline" });
    await ui.act("settings-connection");
    expect(ui.get("connection-status").props.kind).toBe("attention");
  });

  it("leads to the steps that keep the computer awake", async () => {
    const { ui } = await tests.open();
    await ui.act("settings-awake");
    expect(ui.get("keep-awake-steps")).toBeDefined();
  });

  it("asks a computer that joined nothing that only the library’s computer can answer", async () => {
    for (const state of [joined, useOnly]) {
      const { ui } = await tests.open("general", state);
      expect(ui.get("settings-library-status").props.message).toContain("Studio");
      expect(ui.find("settings-awake")).toBeUndefined();
      expect(ui.find("settings-room")).toBeUndefined();
      expect(ui.find("settings-recovery-key")).toBeUndefined();
      expect(ui.find("settings-connection")).toBeUndefined();
      await ui.act("settings-tabs", "select", "backups");
      expect(ui.find("backup-restore")).toBeUndefined();
    }
  });

  it.each([
    ["settings-recovery-key", "recovery"],
    ["settings-remove", "Remove"],
  ])("opens the page behind %s", async (name) => {
    const { ui } = await tests.open();
    const before = ui.page.id;
    await ui.act(name);
    expect(ui.page.id).not.toBe(before);
  });

  it("opens updates among the settings, and looks at the version there is", async () => {
    const { ui, commands } = await tests.open("updates");
    expect(ui.page.props.title).toBe("Settings");
    expect(ui.get("settings-tabs").props.selected).toBe("updates");
    expect(ui.get("update-status")).toBeDefined();
    expect(commands()).toContain("updateStatus");
  });

  it("names the library of another computer beside the title", async () => {
    const { ui } = await tests.open("general", joined);
    expect(ui.get("settings-remote-library").props.text).toBe("Remote library · Studio");
    const here = await tests.open();
    expect(here.ui.find("settings-remote-library")).toBeUndefined();
  });

  it("keeps its sections while the library starts", async () => {
    const { ui, app, commands } = await tests.open();
    app.session.accept({ phase: "waiting", mode: "home" });
    app.show("settings");
    await ui.settle();
    expect(ui.get("settings-tabs").props.selected).toBe("general");
    await ui.act("settings-tabs", "select", "storage");
    expect(ui.get("settings-library-status").props.message).toContain("opens with your library");
    expect(ui.find("settings-startup")).toBeUndefined();
    await ui.act("settings-tabs", "select", "updates");
    expect(commands()).toContain("updateStatus");
  });
});

describe("resetting this computer", () => {
  const confirmationId = "a".repeat(64);
  const plan = {
    available: true,
    mode: "erase-data",
    confirmationId,
    dataKept: false,
    keyKept: false,
  };
  const erased = {
    phase: "waiting",
    retired: true,
    retirement: { mode: "erase-data", phase: "complete" },
  } as const;

  async function openReset(state: LifecycleState = home, review: () => unknown = () => plan) {
    const harness = await tests.open("general", state);
    const { lifecycle } = harness;
    lifecycle.answers.set("removePreview", review);
    lifecycle.answers.set("remove", () => {
      lifecycle.state = erased;
      return { status: "retired", data: "erased", keyring: "cleared" };
    });
    await harness.ui.act("settings-reset");
    return harness;
  }

  it("erases this library only after its owner agreed, then offers setup again", async () => {
    const { ui, lifecycle, commands } = await openReset();
    const question = ui.get("settings-reset-confirm").props;
    expect(question.message).toContain("permanently deletes the library on this computer");
    expect(question.message).toContain("Save a backup and your recovery file");
    expect(JSON.stringify(question.actions)).toMatch(/Erase \w+ and Reset/);
    expect(lifecycle.requests).toContainEqual({
      command: "removePreview",
      params: { eraseData: true },
    });
    expect(commands()).not.toContain("remove");
    await ui.act("settings-reset-confirm", "choose", "confirm");
    expect(lifecycle.requests).toContainEqual({
      command: "remove",
      params: { eraseData: true, confirmationId },
    });
    expect(ui.calls).toContainEqual({ method: "setOpenAtLogin", params: { enabled: false } });
    expect(ui.get("reset-setup")).toBeDefined();
  });

  it("shows a failure where the owner is, without blaming the library for this computer", async () => {
    const { ui, commands } = await openReset();
    const missing = "Could not find a part of the path '/home/maya/.config/autostart'.";
    ui.results.set("setOpenAtLogin", new Error(missing));
    await ui.act("settings-reset-confirm", "choose", "confirm");
    expect(commands()).not.toContain("remove");
    expect(ui.get("maintenance-problem").props.reveal).toBe(true);
    await ui.act("maintenance-problem", "toggle", true);
    expect(ui.text()).toContain("Omnesis couldn’t finish this step.");
    expect(ui.text()).not.toContain("autostart");
  });

  it.each(["home", "joined"] as const)("works while a %s library does not open", async (mode) => {
    const { ui, commands } = await openReset({ phase: "waiting", mode, stopped: true });
    await ui.act("settings-reset-confirm", "choose", "confirm");
    expect(commands()).toContain("remove");
    expect(ui.get("reset-setup")).toBeDefined();
  });

  it("changes nothing when its owner cancels", async () => {
    const { ui, commands } = await openReset();
    await ui.act("settings-reset-confirm", "choose", "cancel");
    expect(commands()).not.toContain("remove");
    expect(ui.calls.map(({ method }) => method)).not.toContain("setOpenAtLogin");
    expect(ui.find("settings-problem")).toBeUndefined();
  });

  it.each([joined, useOnly])("keeps the library when it is on another computer", async (state) => {
    const { ui } = await openReset(state);
    const question = ui.get("settings-reset-confirm").props;
    expect(question.message).toContain("Your library on the other computer");
    expect(question.message).toContain("stays in your library’s Devices list until you remove it");
    expect(question.message).not.toContain("backup");
    expect(JSON.stringify(question.actions)).toContain("Reset This Computer");
  });

  it("changes to another library, and says what that ends here", async () => {
    const { ui, commands } = await openReset(joined, () => plan);
    await ui.act("settings-reset-confirm", "choose", "cancel");
    await ui.act("settings-switch-library-start");
    const question = ui.get("settings-reset-confirm").props;
    expect(question.title).toBe("Use a different library?");
    expect(question.message).toContain("where you sign in to the other library");
    expect(question.message).toContain("Your library on the other computer");
    await ui.act("settings-reset-confirm", "choose", "confirm");
    expect(commands()).toContain("remove");
    expect(ui.get("reset-setup")).toBeDefined();
  });

  it("asks nothing when the plan is not to erase", async () => {
    const { ui, commands } = await openReset(home, () => ({ ...plan, dataKept: true }));
    expect(ui.find("settings-reset-confirm")).toBeUndefined();
    expect(ui.get("maintenance-problem").props.title).toContain("couldn’t prepare the reset");
    expect(commands()).not.toContain("remove");
  });

  it("erases nothing when another library opened while its owner read the question", async () => {
    const { ui, app, commands } = await openReset();
    app.session.accept({ ...home, installationId: "two" });
    await ui.settle();
    expect(ui.find("settings-reset-confirm")).toBeUndefined();
    expect(commands()).not.toContain("remove");
  });

  it("shows the step that is left when erasing stopped halfway", async () => {
    const harness = await openReset();
    harness.lifecycle.answers.set("remove", () => {
      harness.lifecycle.state = {
        ...erased,
        retirement: { mode: "erase-data", phase: "keyCleanupPending" },
      };
      throw new Error("The keyring is locked");
    });
    await harness.ui.act("settings-reset-confirm", "choose", "confirm");
    expect(harness.ui.get("waiting-review-removal")).toBeDefined();
    expect(harness.ui.find("reset-setup")).toBeUndefined();
  });
});

describe("access away from home", () => {
  it("reconnects when other devices can’t reach the library", async () => {
    tests.library
      .on("GET", "/admin/cloud-relay", { ...relay, tunnel: { state: "offline" } })
      .on("POST", "/admin/cloud-relay/reconnect", {});
    const { ui } = await tests.open();
    await ui.act("settings-connection");
    expect(ui.get("connection-status").props.kind).toBe("attention");
    await ui.act("library-connection-reconnect");
    expect(tests.library.to("POST", "/admin/cloud-relay/reconnect")).toHaveLength(1);
    expect(ui.get("connection-status").props.title).toBe("Reconnecting…");
    expect(ui.text()).toContain("Connecting…");
    expect(ui.text()).not.toContain("Not online");
  });

  it("says when the library’s secure address couldn’t be set up, and offers to reconnect", async () => {
    tests.library
      .on("GET", "/admin/cloud-relay", { ...relay, certificate: { state: "failed" } })
      .on("POST", "/admin/cloud-relay/reconnect", {});
    const { ui } = await tests.open();
    await ui.act("settings-connection");
    expect(ui.get("connection-status").props).toMatchObject({
      kind: "attention",
      title: "Other devices can’t reach your library",
      message: "Its secure address couldn’t be set up. Your library still works here.",
    });
    expect(ui.get("library-connection-reconnect").props.title).toBe("Reconnect");
    await ui.act("library-connection-reconnect");
    expect(tests.library.to("POST", "/admin/cloud-relay/reconnect")).toHaveLength(1);
  });

  it("does not call a connection good before its address was checked", async () => {
    tests.library.on("GET", "/admin/cloud-relay", relay);
    const waiting = await tests.open("general", { ...home, remoteRoute: undefined });
    await waiting.ui.act("settings-connection");
    expect(waiting.ui.get("connection-status").props.kind).toBe("working");
    expect(waiting.ui.get("sidebar-status").props.title).toBe("Checking…");
    const ready = await tests.open("general", home);
    await ready.ui.act("settings-connection");
    expect(ready.ui.get("connection-status").props.kind).toBe("ready");
    expect(ready.ui.find("sidebar-status")).toBeUndefined();
  });
});

describe("collecting on a computer that joined", () => {
  const impact = {
    fingerprint: "print-1",
    sources: [{ id: "maildir:post", type: "maildir", otherDeviceCount: 0 }],
  };

  const openStop = async () => {
    const harness = await tests.open("general", joined);
    harness.lifecycle.answers.set("setCollecting", () => useOnly);
    await harness.ui.act("settings-collecting");
    await harness.ui.act("collecting-stop");
    return harness;
  };

  it("stops and keeps what was collected", async () => {
    tests.library
      .on("GET", "/admin/devices/device-1/forget-impact", impact)
      .on("DELETE", "/admin/devices/device-1", {});
    const { ui, lifecycle } = await openStop();
    await ui.act("collecting-confirm-stop");
    const [request] = tests.library.to("DELETE", "/admin/devices/device-1");
    expect(Object.fromEntries(request!.query)).toEqual({
      forget: "true",
      data: "keep",
      impactFingerprint: "print-1",
    });
    expect(lifecycle.requests).toContainEqual({
      command: "setCollecting",
      params: { collect: false },
    });
  });

  it("asks once more before deleting", async () => {
    tests.library
      .on("GET", "/admin/devices/device-1/forget-impact", impact)
      .on("DELETE", "/admin/devices/device-1", {});
    const { ui } = await openStop();
    expect(ui.get("collecting-data").props.options).toMatchObject([{}, { destructive: true }]);
    await ui.act("collecting-data", "change", "delete");
    await ui.act("collecting-confirm-stop");
    expect(tests.library.to("DELETE", "/admin/devices/device-1")).toEqual([]);
    await ui.act("collecting-delete", "choose", "confirm");
    const [request] = tests.library.to("DELETE", "/admin/devices/device-1");
    expect(request!.query.get("data")).toBe("delete");
  });

  it("has the owner look again when the sources changed meanwhile", async () => {
    tests.library
      .on("GET", "/admin/devices/device-1/forget-impact", impact)
      .on("DELETE", "/admin/devices/device-1", () => {
        throw refusal(409, "DEVICE_FORGET_IMPACT_CHANGED");
      });
    const { ui, commands } = await openStop();
    await ui.act("collecting-confirm-stop");
    expect(ui.get("collecting-failure").props.title).toContain("changed");
    expect(commands()).not.toContain("setCollecting");
  });

  it("starts collecting on a computer that only uses the library", async () => {
    const { ui, lifecycle } = await tests.open("general", useOnly);
    expect(ui.get("settings-collecting").props).toMatchObject({
      title: "Collects from this computer",
      subtitle: "This computer only uses your library.",
      status: { kind: "off", label: "Off" },
    });
    await ui.act("settings-collecting");
    expect(ui.get("collecting-off")).toBeDefined();
    lifecycle.answers.set("setCollecting", () => joined);
    await ui.act("collecting-start");
    expect(lifecycle.requests).toContainEqual({
      command: "setCollecting",
      params: { collect: true },
    });
    expect(ui.get("collecting-on")).toBeDefined();
  });
});

describe("performance", () => {
  const withMemory = () =>
    tests.library
      .on("GET", "/admin/process-vitals", { memory: { current: { rssBytes: 2_000_000_000 } } })
      .on("GET", "/admin/config", { config: { gateway: { memoryLimitMb: 4096 } } })
      .on("PATCH", "/admin/config", {});

  it("saves a limit, then restarts when the owner agrees", async () => {
    withMemory();
    const { ui, commands } = await tests.open("memory");
    expect(ui.get("memory-usage").props.title).toBe("Your library is using 1.9 GiB");
    expect(ui.text()).toContain("Omnesis sets what suits this computer");
    expect(ui.get("memory-library").props.selected).toBe("custom");
    expect(ui.get("memory-save").props.disabled).toBe(true);
    await ui.act("memory-library-size", "change", "100");
    expect(ui.get("memory-save").props.disabled).toBe(true);
    await ui.act("memory-library-size", "change", "1024");
    await ui.act("memory-save");
    expect(tests.library.to("PATCH", "/admin/config")[0]!.body).toEqual({
      gateway: { memoryLimitMb: 1024, analyticsMemoryLimitMb: null },
    });
    await ui.act("memory-restart");
    await ui.act("memory-restart-confirm", "choose", "confirm");
    expect(commands()).toContain("restart");
    expect(ui.find("memory-restart-needed")).toBeUndefined();
  });

  it("names the computer to restart when it is another one", async () => {
    withMemory();
    const { ui } = await tests.open("memory", joined);
    await ui.act("memory-charts", "select", "custom");
    await ui.act("memory-save");
    expect(ui.get("memory-restart-elsewhere").props.title).toContain("Studio");
    expect(ui.find("memory-restart")).toBeUndefined();
  });
});
