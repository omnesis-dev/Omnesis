// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { linkSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LifecycleError, type LifecycleState } from "../../app/lifecycle.js";
import { openTestApp, type TestApplication } from "../../testing/harness.js";
import { StubLibrary } from "../../testing/library-stub.js";
import { removalFinished } from "./removing.js";
import { recoveryScreen, removalScreen, restoreScreen, updatesScreen } from "./index.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

const token = "a".repeat(64);
const id = "5b0d8c1e-6f0a-4f43-9a51-0f7c1c1f2a10";
const home: LifecycleState = {
  phase: "ready",
  mode: "home",
  encrypted: true,
  installationId: "home-1",
  connection: { url: "https://127.0.0.1:1", token: "test" },
};

let folder: string;
let opened: App | undefined;
let library: StubLibrary;

beforeEach(() => {
  library = new StubLibrary();
  folder = mkdtempSync(join(tmpdir(), "omnesis-lifecycle-"));
});
afterEach(async () => {
  vi.useRealTimers();
  await opened?.close();
  opened = undefined;
  library.restore();
  rmSync(folder, { recursive: true, force: true });
});

const idle = { kind: "desktopUpdate", phase: "idle", currentVersion: "1.2.0", message: "" };

async function open(
  state: LifecycleState = home,
  screen?: (app: App) => Screen,
  answers: Record<string, (params?: Record<string, unknown>) => unknown> = {},
) {
  const harness = await openTestApp({ phase: "preparing" });
  opened = harness.app;
  harness.lifecycle.answers.set("updateStatus", () => idle);
  for (const [name, answer] of Object.entries(answers)) harness.lifecycle.answers.set(name, answer);
  harness.lifecycle.state = state;
  harness.app.session.accept(state);
  await harness.ui.settle();
  if (screen) harness.app.nav.push(screen(harness.app));
  await harness.ui.settle();
  const commands = () => harness.lifecycle.requests.map(({ command }) => command);
  return { ...harness, commands };
}

describe("an application whose files were replaced", () => {
  const replaced: LifecycleState = { phase: "waiting", mode: "home", pending: "relaunch" };

  const relaunches = (ui: TestApplication) =>
    ui.calls.filter(({ method }) => method === "relaunch").length;

  it("opens itself again, once", async () => {
    const { ui, app } = await open(replaced);
    expect(relaunches(ui)).toBe(1);
    app.session.accept({ ...replaced, message: "Still waiting" });
    await ui.settle();
    expect(relaunches(ui)).toBe(1);
  });

  it("leaves it to the owner when it was just opened again without success", async () => {
    const { ui, app } = await open({ phase: "preparing" });
    app.preferences.set("updates", { checks: true, relaunchedAt: Date.now() });
    app.session.accept(replaced);
    await ui.settle();
    expect(relaunches(ui)).toBe(0);
    expect(ui.text()).toContain("Omnesis was updated");
    await ui.act("application-relaunch");
    expect(relaunches(ui)).toBe(1);
  });

  it("is only offered while the new files may still be unpacking", async () => {
    const { ui } = await open(home, updatesScreen, {
      updateStatus: () => ({ ...idle, phase: "application-relaunch", currentVersion: "1.3.0" }),
    });
    expect(ui.get("update-status").props.title).toBe("Omnesis was updated to 1.3.0");
    expect(ui.calls.map(({ method }) => method)).not.toContain("relaunch");
    await ui.act("application-relaunch");
    expect(ui.calls.map(({ method }) => method)).toContain("relaunch");
  });
});

describe("updates", () => {
  const available = {
    ...idle,
    phase: "available",
    targetVersion: "1.3.0",
    confirmationId: token,
  };

  it("refreshes recovery after a failed switch without retrying the install", async () => {
    let switched = false;
    const { app, commands } = await open(home, undefined, {
      updateStatus: () => (switched ? { ...available, phase: "recovery-required" } : available),
      updateApply: () => {
        switched = true;
        throw new Error("Switch failed.");
      },
    });
    await app.updates.run("updateApply", token);
    expect(app.updates.update?.phase).toBe("recovery-required");
    expect(app.session.failure).toBeDefined();
    expect(commands().filter((command) => command === "updateApply")).toHaveLength(1);
  });

  it("discovers releases after returning to the previous version", async () => {
    const { app } = await open(home, undefined, {
      updateStatus: () => ({ ...idle, phase: "resumed" }),
      updateCheck: () => available,
    });
    app.runtime.receive({ type: "app", name: "focus", value: false });
    await app.updates.consider(Date.now() + 25 * 3_600_000);
    expect(app.updates.update?.phase).toBe("available");
  });

  it("tells the owner about a new version once, and opens its installer", async () => {
    const { ui, app, commands } = await open(home, undefined, {
      updateStatus: () => available,
      updateApply: () => ({
        ...available,
        phase: "installer-opened",
        installerPath: "/srv/new.pkg",
      }),
    });
    expect(ui.page.slots.get("corner")).toEqual([ui.get("available-update")]);
    expect(ui.get("available-update").props.message).toBe("Omnesis 1.3.0");
    await ui.act("available-update-action");
    expect(app.nav.place).toBe("settings");
    expect(ui.get("settings-tabs").props.selected).toBe("updates");
    expect(ui.find("available-update")).toBeUndefined();
    await ui.act("update-primary");
    expect(commands()).toContain("updateApply");
    expect(ui.calls).toContainEqual({ method: "openInstaller", params: { path: "/srv/new.pkg" } });
    expect(app.updates.notice).toBeUndefined();
  });

  it("says how to install a downloaded version that no app opened", async () => {
    const installerPath = "/srv/Maya's files/new.deb";
    const { ui } = await open(home, updatesScreen, {
      updateStatus: () => available,
      updateApply: () => ({ ...available, phase: "verified", installerPath }),
    });
    ui.results.set("openInstaller", new Error("No application opens this kind of package."));
    await ui.act("update-primary");
    expect(ui.get("update-status").props.message).toContain("no app opened its installer");
    expect(ui.get("update-install-command").props.text).toBe(
      "sudo apt install '/srv/Maya'\\''s files/new.deb'",
    );
    await ui.act("update-show-installer");
    expect(ui.calls).toContainEqual({ method: "openPath", params: { path: installerPath } });

    ui.results.delete("openInstaller");
    await ui.act("update-primary");
    expect(ui.find("update-install-command")).toBeUndefined();
    expect(ui.find("update-show-installer")).toBeUndefined();
  });

  it("opens a downloaded installer only when the owner finishes the update", async () => {
    const { ui } = await open(home, updatesScreen, {
      updateStatus: () => ({ ...available, phase: "verified", installerPath: "/srv/new.pkg" }),
    });
    expect(ui.get("update-primary").props.title).toBe("Finish Update");
    expect(ui.calls.map(({ method }) => method)).not.toContain("openInstaller");
  });

  it("doesn’t announce a version that the page of updates in front already shows", async () => {
    const { ui, app } = await open(home, updatesScreen, { updateCheck: () => available });
    await ui.act("update-check");
    expect(ui.get("update-status").props.title).toBe("Omnesis 1.3.0 is available");
    expect(ui.get("update-status").props.message).toContain("then restarts");
    expect(ui.text()).toContain("Omnesis doesn’t install new versions by itself.");
    expect(ui.find("available-update")).toBeUndefined();
    expect(app.updates.notice).toBeUndefined();
  });

  it("doesn’t offer a version again once its card was closed", async () => {
    const { ui, app } = await open(home, undefined, { updateStatus: () => available });
    await ui.act("available-update", "close");
    expect(ui.find("available-update")).toBeUndefined();
    expect(ui.page.props.title).not.toBe("Updates");
    expect(app.updates.notice).toBeUndefined();
  });

  it("keeps the card back while something above the page needs the owner", async () => {
    const { ui, app } = await open(home, undefined, { updateStatus: () => available });
    app.session.fail(new Error("The library didn’t answer. Try again."));
    await ui.settle();
    expect(ui.find("runtime-error")).toBeDefined();
    expect(ui.find("available-update")).toBeUndefined();
    await ui.act("runtime-error", "close");
    expect(ui.find("available-update")).toBeDefined();
  });

  it("asks for nothing in setup while an update runs", async () => {
    let finish = (_: unknown) => {};
    const { ui, app } = await open({ ...home, storageAdmission: { state: "blocked" } }, undefined, {
      updateStatus: () => available,
      updateApply: () => new Promise((resolve) => (finish = resolve)),
    });
    expect(ui.find("required-setup")).toBeDefined();
    const running = app.updates.run("updateApply", token);
    await ui.settle();
    expect(app.updates.installing).toBe(true);
    expect(ui.find("required-setup")).toBeUndefined();
    finish({ ...available, phase: "idle" });
    await running;
    await ui.settle();
    expect(ui.find("required-setup")).toBeDefined();
  });

  it("asks for no installer once the new version runs", async () => {
    const { ui } = await open(home, updatesScreen, {
      updateStatus: () => ({ ...available, phase: "installer-opened", currentVersion: "1.3.0" }),
    });
    expect(ui.get("update-status").props).toMatchObject({
      kind: "working",
      title: "Finishing the update",
    });
  });

  it("shows the download, and lets the owner stop it before the switch", async () => {
    let finish = (_: unknown) => {};
    const { ui, app, lifecycle } = await open(home, updatesScreen, {
      updateStatus: () => available,
      updateApply: () => new Promise((resolve) => (finish = resolve)),
    });
    await ui.act("update-primary");
    const report = (payload: object) =>
      lifecycle.raise({ id: "p", kind: "desktopUpdateProgress", ...payload });
    report({ stage: "download", bytes: 5e6, totalBytes: 2e7 });
    await ui.settle();
    expect(ui.get("update-progress").props).toMatchObject({
      label: "Downloaded 5 MB of 20 MB",
      value: 0.25,
    });
    expect(ui.get("update-status").props).toMatchObject({
      kind: "working",
      title: "Updating to Omnesis 1.3.0…",
    });
    expect(ui.find("update-primary")).toBeUndefined();
    expect(ui.find("update-cancel")).toBeDefined();
    report({ stage: "something new" });
    await ui.settle();
    expect(ui.get("update-progress").props.value).toBe(0.25);
    report({ stage: "prepare" });
    await ui.settle();
    expect(ui.get("update-progress").kind).toBe("text");
    expect(ui.get("update-progress").props.text).toBe("Preparing the update…");
    report({ stage: "switch" });
    await ui.settle();
    expect(ui.find("update-cancel")).toBeUndefined();
    finish({ ...idle, currentVersion: "1.3.0" });
    await ui.settle();
    expect(app.updates.running).toBeUndefined();
  });

  it("says why a step of an update failed while no library is open", async () => {
    const replaced = {
      ...idle,
      phase: "candidate-started",
      targetVersion: "1.3.0",
      confirmationId: token,
    };
    const { ui } = await open({ phase: "waiting", mode: "home", pending: "update" }, undefined, {
      updateStatus: () => replaced,
      updateFinish: () => {
        throw new LifecycleError("X", "The new version did not start.");
      },
    });
    expect(ui.page.props.title).toBe("Finishing the update");
    expect(ui.get("setup-pending").props.message).toContain("Omnesis finishes once");
    await ui.act("pending-update-primary");
    expect(ui.get("runtime-error").props.title).toBe("The new version did not start.");
  });

  it("finishes an update on the setup page while no library is open", async () => {
    const { ui, commands } = await open(
      { phase: "waiting", mode: "home", pending: "update" },
      undefined,
      {
        updateStatus: () => ({ ...idle, phase: "application-replaced" }),
        updateApplyCurrent: () => new Promise(() => {}),
      },
    );
    expect(ui.page.props.title).toBe("Finish updating Omnesis");
    await ui.act("pending-update-primary");
    expect(commands()).toContain("updateApplyCurrent");
    expect(ui.page.props.title).toBe("Finishing the update…");
    expect(ui.get("pending-update-progress").kind).toBe("progress");
    expect(ui.find("pending-update-primary")).toBeUndefined();
  });

  it("offers to look again when an unfinished update could not be read", async () => {
    let refuse = true;
    const { ui } = await open({ phase: "waiting", mode: "home", pending: "update" }, undefined, {
      updateStatus: () => {
        if (refuse) throw new LifecycleError("X", "The update service did not answer.");
        return { ...idle, phase: "application-replaced" };
      },
    });
    expect(ui.page.props.title).toBe("Omnesis couldn’t look for updates");
    refuse = false;
    await ui.act("pending-update-retry");
    expect(ui.page.props.title).toBe("Finish updating Omnesis");
  });

  it("offers no step on the setup page to an application older than its library", async () => {
    const { ui } = await open({ phase: "waiting", mode: "home", pending: "update" }, undefined, {
      updateStatus: () => ({ ...idle, phase: "application-older" }),
    });
    expect(ui.page.props.title).toBe("This Omnesis is older than your library");
    expect(ui.find("pending-update")).toBeUndefined();
    expect(ui.get("setup-settings")).toBeDefined();
  });

  it("leads from setup to the page of updates when no step is left to take there", async () => {
    const { ui } = await open({ phase: "waiting", mode: "home", pending: "update" });
    expect(ui.page.props.title).toBe("Omnesis is finishing an update");
    await ui.act("pending-update");
    expect(ui.page.props.title).toBe("Updates");
  });

  it("says once that looking for updates failed, with a way to try again", async () => {
    let refuse = true;
    const { ui } = await open(home, updatesScreen, {
      updateStatus: () => {
        if (refuse) throw new LifecycleError("X", "The update service did not answer.");
        return idle;
      },
    });
    expect(ui.find("runtime-error")).toBeUndefined();
    expect(ui.get("update-status").props).toMatchObject({
      title: "Omnesis couldn’t look for updates",
      message: "The update service did not answer.",
    });
    refuse = false;
    await ui.act("update-retry");
    expect(ui.get("update-status").props.title).toBe("Omnesis 1.2.0");
    expect(ui.find("runtime-error")).toBeUndefined();
  });

  it("asks to finish an update whose files are already in place", async () => {
    const { ui, commands } = await open(home, updatesScreen, {
      updateStatus: () => ({ ...idle, phase: "application-replaced" }),
    });
    expect(ui.get("update-status").props.title).toBe("Finish updating Omnesis");
    expect(ui.get("update-status").props.message).toContain("restart its background service");
    await ui.act("update-primary");
    expect(commands()).toContain("updateApplyCurrent");
  });

  it("shows how far finishing an update is, and lets the owner cancel it", async () => {
    const { ui, lifecycle } = await open(home, updatesScreen, {
      updateStatus: () => ({ ...idle, phase: "application-replaced" }),
      updateApplyCurrent: () => new Promise(() => {}),
    });
    await ui.act("update-primary");
    lifecycle.raise({ id: "p", kind: "desktopUpdateProgress", stage: "prepare" });
    await ui.settle();
    expect(ui.get("update-status").props).toMatchObject({
      kind: "working",
      title: "Finishing the update…",
    });
    // The card turns while it works, so its last line is only words.
    expect(ui.get("update-progress").kind).toBe("text");
    expect(ui.get("update-progress").props.text).toBe("Preparing the update…");
    expect(ui.get("update-cancel")).toBeDefined();
    expect(ui.find("update-primary")).toBeUndefined();
  });

  it("offers no step to an application older than its library", async () => {
    const { ui } = await open(home, updatesScreen, {
      updateStatus: () => ({ ...idle, phase: "application-older" }),
    });
    expect(ui.get("update-status").props).toMatchObject({
      kind: "failed",
      title: "This Omnesis is older than your library",
    });
    expect(ui.find("update-primary")).toBeUndefined();
  });

  it("offers a started version’s last step only when it can be taken", async () => {
    const started = { ...idle, phase: "candidate-started", targetVersion: "1.3.0" };
    const waiting: LifecycleState = { phase: "waiting", mode: "home", pending: "update" };
    const unconfirmed = await open(waiting, updatesScreen, { updateStatus: () => started });
    expect(unconfirmed.ui.get("update-status").props.message).toContain("You’re on 1.3.0");
    expect(unconfirmed.ui.find("update-primary")).toBeUndefined();
    expect(unconfirmed.ui.find("update-actions")).toBeUndefined();
    await unconfirmed.app.close();
    const { ui } = await open(waiting, updatesScreen, {
      updateStatus: () => ({ ...started, confirmationId: token, recovery: "snapshot" }),
    });
    expect(ui.get("update-primary").props.title).toBe("Finish Update");
    expect(ui.get("update-actions")).toBeDefined();
  });

  it("removes older files only after the owner agrees", async () => {
    const { ui, commands } = await open(home, updatesScreen, {
      updateStatus: () => ({
        ...idle,
        phase: "complete",
        codeCleanup: {
          phase: "preview",
          confirmationId: token,
          reclaimableBytes: 5e6,
          removedBytes: 0,
          retainedEpochs: 2,
        },
      }),
    });
    await ui.act("update-cleanup-remove");
    await ui.act("update-cleanup-question", "choose", "cancel");
    expect(commands()).not.toContain("updateCleanup");
    await ui.act("update-cleanup-remove");
    await ui.act("update-cleanup-question", "choose", "confirm");
    expect(commands()).toContain("updateCleanup");
  });

  it("goes back only after the owner agrees", async () => {
    const { ui, commands } = await open({ ...home, pending: "update" }, updatesScreen, {
      updateStatus: () => ({
        ...idle,
        phase: "recovery-required",
        recovery: "resume",
        confirmationId: token,
      }),
    });
    await ui.act("update-primary");
    await ui.act("update-go-back", "choose", "cancel");
    expect(commands()).not.toContain("updateRestore");
    await ui.act("update-primary");
    await ui.act("update-go-back", "choose", "confirm");
    expect(commands()).toContain("updateRestore");
  });

  it("finishes a started version by itself, once", async () => {
    const started = {
      ...idle,
      phase: "candidate-started",
      targetVersion: "1.3.0",
      confirmationId: token,
    };
    const { app, commands } = await open(home, undefined, {
      updateStatus: () => started,
      updateFinish: () => started,
    });
    await app.updates.consider();
    await app.updates.consider();
    expect(commands().filter((command) => command === "updateFinish")).toHaveLength(1);
  });

  it("reads the state and checks once, however often it is considered meanwhile", async () => {
    const { app, commands } = await open(home);
    const count = (name: string) => commands().filter((command) => command === name).length;
    const [reads, checks] = [count("updateStatus"), count("updateCheck")];
    expect(reads).toBe(1);
    const tomorrow = Date.now() + 25 * 3_600_000;
    await Promise.all([1, 2, 3].map(() => app.updates.consider(tomorrow)));
    expect([count("updateStatus"), count("updateCheck")]).toEqual([reads, checks + 1]);
  });

  it("checks daily while the window is not in use, and an hour after a failure", async () => {
    let fails = false;
    const { app, ui, commands } = await open(home, undefined, {
      updateCheck: () => {
        if (fails) throw new Error("ECONNREFUSED");
        return idle;
      },
    });
    const checks = () => commands().filter((command) => command === "updateCheck").length;
    const first = checks();
    const now = Date.now();
    app.runtime.receive({ type: "app", name: "focus", value: true });
    await app.updates.consider(now + 25 * 3_600_000);
    expect(checks()).toBe(first);
    app.runtime.receive({ type: "app", name: "focus", value: false });
    fails = true;
    await app.updates.consider(now + 25 * 3_600_000);
    expect(checks()).toBe(first + 1);
    expect(app.session.failure).toBeUndefined();
    await app.updates.consider(now + 30 * 60_000);
    expect(checks()).toBe(first + 1);
    await app.updates.consider(now + 61 * 60_000);
    expect(checks()).toBe(first + 2);
    app.updates.checksAutomatically = false;
    await app.updates.consider(now + 99 * 3_600_000);
    expect(checks()).toBe(first + 2);
    await ui.settle();
  });
});

describe("removal", () => {
  const plan = (erase: boolean) => ({
    available: true,
    mode: erase ? "erase-data" : "keep-data",
    confirmationId: token,
    dataKept: !erase,
    keyKept: !erase,
  });

  it("removes exactly what was reviewed, and stays open to say so", async () => {
    const { ui, lifecycle } = await open(home, removalScreen, {
      removePreview: (params) => plan(params!.eraseData === true),
      remove: () => {
        lifecycle.state = { phase: "waiting", retired: true };
        return { status: "retired", data: "erased", keyring: "cleared" };
      },
    });
    expect(ui.text()).toContain("Omnesis’s logs stay");
    expect(ui.get("removal-note").props.message).toContain("until you set Omnesis up again");
    await ui.act("removal-choice", "change", "erase");
    expect(ui.get("removal-note").props.message).toContain("Only a backup");
    await ui.act("removal-confirm");
    expect(ui.get("removal-question").props.title).toContain("Erase your library");
    expect(lifecycle.requests.some(({ command }) => command === "remove")).toBe(false);
    await ui.act("removal-question", "choose", "confirm");
    expect(lifecycle.requests).toContainEqual({
      command: "remove",
      params: { eraseData: true, confirmationId: token },
    });
    expect(ui.calls).toContainEqual({ method: "setOpenAtLogin", params: { enabled: false } });
    expect(ui.page.props.title).toBe("Omnesis has stopped on this computer");
    expect(ui.get("removal-outcome").props.message).toContain("was erased, except its logs");
    await ui.act("removal-quit");
    expect(ui.calls.at(-1)?.method).toBe("quit");
    await ui.act("removal-keep");
    expect(ui.find("removal-outcome")).toBeUndefined();
    expect(ui.page.props.title).toBe("Omnesis is stopped");
  });

  it("keeps the reason in front when a removal fails after it closed the library", async () => {
    const { app, ui, lifecycle } = await open(home, removalScreen, {
      removePreview: () => plan(false),
      remove: () => {
        throw new Error("The library is busy.");
      },
    });
    await ui.act("removal-confirm");
    await ui.act("removal-question", "choose", "confirm");
    lifecycle.state = { phase: "waiting", retired: true };
    app.session.accept(lifecycle.state);
    await ui.settle();
    expect(ui.get("removal-error")).toBeDefined();
    expect(ui.get("removal-confirm").props.disabled).not.toBe(true);
  });

  it("goes back to the library when the owner gives up on a removal that failed", async () => {
    const { ui } = await open(home, removalScreen, {
      removePreview: () => plan(false),
      remove: () => {
        throw new Error("The library is busy.");
      },
    });
    await ui.act("removal-confirm");
    await ui.act("removal-question", "choose", "confirm");
    await ui.act("removal-cancel");
    expect(ui.find("removal-choice")).toBeUndefined();
    expect(ui.root?.props.layout).toBe("library");
  });

  it("changes nothing when the owner cancels", async () => {
    const { ui, commands } = await open(home, removalScreen);
    await ui.act("removal-cancel");
    expect(ui.find("removal-choice")).toBeUndefined();
    expect(commands()).not.toContain("removePreview");
  });

  it("says that the library stays when this computer only joined it", async () => {
    const { ui } = await open({ ...home, mode: "joined", homeName: "Studio" }, removalScreen, {
      removePreview: (params) => plan(params!.eraseData === true),
    });
    expect(ui.get("removal-note").props.text).toBe(
      "Your library stays on the other computer. Both options affect only this computer.",
    );
    await ui.act("removal-choice", "change", "erase");
    await ui.act("removal-confirm");
    expect(ui.get("removal-question").props).toMatchObject({
      title: "Erase local Omnesis data on this computer?",
      message: expect.stringContaining("Your library on the other computer"),
    });
  });

  it("tries again while the saved key is not removed", async () => {
    let keyring = "pending";
    const { ui, lifecycle } = await open(home, removalScreen, {
      removePreview: () => plan(true),
      remove: () => {
        lifecycle.state = { phase: "waiting", retired: true };
        return { status: "retired", data: "erased", keyring };
      },
    });
    await ui.act("removal-choice", "change", "erase");
    await ui.act("removal-confirm");
    await ui.act("removal-question", "choose", "confirm");
    expect(ui.page.props.title).toBe("Almost done");
    expect(ui.get("removal-outcome").props.message).toContain("encryption key is not removed yet");
    expect(ui.find("removal-quit")).toBeUndefined();
    keyring = "cleared";
    await ui.act("removal-retry");
    await ui.act("removal-question", "choose", "confirm");
    expect(ui.get("removal-outcome").props.kind).toBe("ready");
  });

  it("refuses a plan for something else", async () => {
    const { ui, commands } = await open(home, removalScreen, { removePreview: () => plan(true) });
    await ui.act("removal-confirm");
    expect(ui.get("removal-error").props.title).toBe(
      "Omnesis couldn’t prepare the removal. Try again.",
    );
    expect(commands()).not.toContain("remove");
  });

  it("never calls an unfinished removal finished", () => {
    expect(removalFinished({ status: "retired", data: "erased", keyring: "pending" })).toBe(false);
    expect(removalFinished({ status: "retired", data: "retained", keyring: "cleared" })).toBe(
      false,
    );
    expect(removalFinished({ status: "retired", data: "retained", keyring: "retained" })).toBe(
      true,
    );
  });
});

describe("recovery key", () => {
  // These tests write real files and wait until the disk holds them.
  const DISK = { timeout: 15_000 };
  const none = { available: true, hasEnvelope: false, envelopeValid: false };
  const draft = () => ({
    draftId: id,
    expiresAt: Date.now() + 300_000,
    recoveryCode: "MAPLE-RIVER-0042",
    envelope: { version: 1 },
  });

  it("is confirmed only when the file and the code are saved apart", async () => {
    const { ui, commands } = await open(home, recoveryScreen, {
      recoveryStatus: () => none,
      recoveryPrepare: draft,
      recoveryCommit: () => ({ saved: true }),
    });
    await ui.act("recovery-prepare");
    expect(ui.text()).not.toContain("MAPLE-RIVER");
    expect(ui.get("recovery-confirm").props.disabled).toBe(true);
    const file = join(folder, "key.json");
    const code = join(folder, "code.txt");
    ui.results.set("saveFile", [file]);
    await ui.act("recovery-save-file");
    const saved = (step: string) =>
      vi.waitFor(() => expect(ui.get(step).props.status).toEqual({ kind: "ready" }), DISK);
    await saved("recovery-step-file");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ version: 1 });
    ui.results.set("saveFile", [code]);
    await ui.act("recovery-save-code");
    await saved("recovery-step-code");
    expect(readFileSync(code, "utf8")).toBe("MAPLE-RIVER-0042\n");
    if (process.platform !== "win32") expect(statSync(code).mode & 0o777).toBe(0o600);
    await ui.act("recovery-separate", "change", true);
    await vi.waitFor(() => expect(ui.get("recovery-confirm").props.disabled).toBeFalsy(), DISK);
    await ui.act("recovery-confirm");
    expect(ui.find("recovery-saved")).toBeDefined();
    expect(commands()).toContain("recoveryCommit");
  });

  it("shows the code only when asked, and marks each step as it is done", async () => {
    const { ui } = await open(home, recoveryScreen, {
      recoveryStatus: () => none,
      recoveryPrepare: draft,
    });
    await ui.act("recovery-prepare");
    expect(ui.get("recovery-step-apart").props).toMatchObject({
      status: { kind: "attention" },
      statusLeads: true,
    });
    await ui.act("recovery-reveal");
    expect(ui.get("recovery-code").props.text).toBe("MAPLE-RIVER-0042");
    await ui.act("recovery-reveal");
    expect(ui.find("recovery-code")).toBeUndefined();
    await ui.act("recovery-separate", "change", true);
    expect(ui.get("recovery-step-apart").props.status).toEqual({ kind: "ready" });
  });

  it("is managed on the computer that keeps the library", async () => {
    const { ui } = await open({ ...home, mode: "joined", homeName: "Studio" }, recoveryScreen, {
      recoveryStatus: () => ({ ...none, available: false }),
    });
    expect(ui.get("recovery-elsewhere").props.title).toBe("Managed on Studio");
    expect(ui.find("recovery-prepare")).toBeUndefined();
  });

  it("never replaces a file that is already there", async () => {
    const { ui } = await open(home, recoveryScreen, {
      recoveryStatus: () => none,
      recoveryPrepare: draft,
    });
    await ui.act("recovery-prepare");
    const file = join(folder, "taken.json");
    writeFileSync(file, "mine");
    ui.results.set("saveFile", [file]);
    await ui.act("recovery-save-file");
    await vi.waitFor(
      () => expect(ui.get("recovery-error").props.title).toContain("already there"),
      DISK,
    );
    expect(readFileSync(file, "utf8")).toBe("mine");
  });

  it("drops an unconfirmed key when the page closes", async () => {
    const { ui, app, commands } = await open(home, recoveryScreen, {
      recoveryStatus: () => none,
      recoveryPrepare: draft,
    });
    await ui.act("recovery-prepare");
    app.nav.back();
    await ui.settle();
    expect(commands()).toContain("recoveryCancel");
  });

  it("restores access from the file and the code, and forgets the code", async () => {
    const file = join(folder, "key.json");
    writeFileSync(file, JSON.stringify({ version: 1 }));
    let refuse = true;
    const { ui, lifecycle } = await open(home, recoveryScreen, {
      recoveryStatus: () => none,
      recoveryImport: () => {
        if (refuse) throw new LifecycleError("X", "unwrap failed: {code: -34018}");
        return { kind: "desktopRecoveryImport", status: "restored" };
      },
    });
    await ui.act("recovery-restore");
    expect(ui.get("recovery-import-file").props.statusLeads).toBe(true);
    ui.results.set("pickFiles", [file]);
    await ui.act("recovery-import-choose");
    await vi.waitFor(() => expect(ui.get("recovery-import-file").props.title).toBe("key.json"));
    await ui.act("recovery-import-code", "change", "MAPLE");
    await ui.act("recovery-import-confirm");
    expect(ui.get("recovery-error").props.title).toContain("Check that the file and the code");
    expect(ui.text()).not.toContain("34018");
    expect(ui.get("recovery-import-code").props.value).toBe("");
    refuse = false;
    await ui.act("recovery-import-code", "change", "MAPLE");
    await ui.act("recovery-import-confirm");
    expect(ui.find("recovery-imported")).toBeDefined();
    expect(lifecycle.requests.at(-1)?.params).toEqual({
      envelope: { version: 1 },
      recoveryCode: "MAPLE",
    });
  });
});

describe("restoring a backup", () => {
  const status = (value: string, more: object = {}) => ({
    kind: "desktopRestoreStatus",
    status: value,
    canRecover: false,
    recoveryCopyRetained: false,
    ...more,
  });
  const ready = {
    kind: "desktopRestorePreview",
    importId: id,
    status: "ready",
    needsRecoveryCode: false,
    confirmationId: token,
    protection: "encrypted-payloads",
    summary: { documents: 12, sources: 3 },
    willCreateRecoveryCopy: true,
    willPauseModelRoles: true,
    willPauseAutomaticDeletion: true,
  };
  const applied = {
    kind: "desktopRestoreResult",
    status: "committed",
    runtimeStopped: true,
    recoveryCopyRetained: true,
    modelRolesPaused: true,
    automaticDeletionPaused: true,
    sourcesPaused: 3,
    watchesPaused: 1,
  };

  function backup(answers: Record<string, (params?: Record<string, unknown>) => unknown> = {}) {
    const archive = join(folder, "backup.tar");
    writeFileSync(archive, "backup");
    return {
      archive,
      answers: {
        restoreStatus: () => status("idle"),
        restorePrepareImport: () => ({
          kind: "desktopRestoreImport",
          importId: id,
          maxBytes: 1e9,
        }),
        restoreImport: () => ({
          kind: "desktopRestoreImport",
          importId: id,
          imported: true,
          bytes: 6,
        }),
        restorePreview: () => ready,
        ...answers,
      },
    };
  }

  it("replaces the library only after the review, and finishes once the new one is checked", async () => {
    let phase = "idle";
    const { archive, answers } = backup({ restoreStatus: () => status(phase) });
    const { ui, app, lifecycle, commands } = await open(home, restoreScreen, answers);
    lifecycle.answers.set("restoreApply", () => {
      phase = "pending";
      lifecycle.state = { phase: "waiting", mode: "home", encrypted: true, pending: "restore" };
      return applied;
    });
    lifecycle.answers.set("connect", () => {
      phase = "complete";
      return (lifecycle.state = home);
    });
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-apply")).toBeDefined());
    expect(lifecycle.requests.find(({ command }) => command === "restoreImport")?.params).toEqual({
      importId: id,
      selection: expect.objectContaining({ path: archive, bytes: 6 }) as object,
    });
    await ui.act("restore-apply");
    expect(commands()).not.toContain("restoreApply");
    expect(ui.text()).toContain("Omnesis stays stopped until you start it.");
    await ui.act("restore-apply-question", "choose", "confirm");
    app.session.accept(lifecycle.state);
    await ui.settle();
    expect(ui.find("restore-applied")).toBeDefined();
    expect(app.session.library).toBeUndefined();
    await ui.act("restore-start");
    expect(ui.page.props.title).toBe("Your backup is restored");
    await ui.act("restore-done");
    expect(ui.page.props.title).toBe("Ask Omnesis");
    expect(commands()).not.toContain("restoreImportCancel");
  });

  it("signs in within the restore when the restored library needs an account", async () => {
    const accountRequired = {
      phase: "accountRequired",
      mode: "home",
      encrypted: true,
      signup: { policy: "invite", acmeTermsUrl: "https://example.com/terms" },
    } as const;
    let phase = "pending";
    const { answers } = backup({ restoreStatus: () => status(phase, { operationId: id }) });
    const { ui, lifecycle } = await open(
      { phase: "waiting", mode: "home", pending: "restore" },
      undefined,
      { ...answers, connect: () => (lifecycle.state = accountRequired) },
    );
    await ui.act("pending-restore");
    await ui.act("restore-start");
    expect(ui.page.props.title).toBe("Connect your account to finish the restore");
    expect(ui.find("setup-settings")).toBeUndefined();
    await ui.act("account-intent-switch");
    expect(ui.get("account-library-note").props.text).toContain("connects the library on");
    await ui.act("account-intent-switch");
    await ui.act("invitation-code", "change", "INVITE-1");
    await ui.act("account-terms", "change", true);
    lifecycle.answers.set("connect", () => {
      phase = "complete";
      return (lifecycle.state = home);
    });
    await ui.act("connect-account");
    expect(lifecycle.requests.findLast(({ command }) => command === "connect")?.params).toEqual({
      intent: "create",
      termsAccepted: true,
      invite: "INVITE-1",
    });
    expect(ui.find("connect-account")).toBeUndefined();
    expect(ui.find("restore-finished")).toBeDefined();
  });

  it("asks for the account before a backup is chosen, and comes back to it", async () => {
    const accountRequired: LifecycleState = {
      phase: "accountRequired",
      mode: "home",
      encrypted: true,
      signup: { policy: "open", acmeTermsUrl: "https://example.com/terms" },
    };
    const { answers } = backup({ restoreStatus: () => status("idle") });
    const { ui, app, lifecycle } = await open(accountRequired, restoreScreen, answers);
    expect(ui.find("restore-sign-in")).toBeDefined();
    await ui.act("restore-connect-account");
    expect(ui.page.props.title).toBe("Connect your account to restore your backup");
    // Nothing is replaced yet, so the owner may turn back.
    await ui.act("account-restore-back");
    expect(ui.page.name).toBe("restore");
    await ui.act("restore-connect-account");
    await ui.act("account-terms", "change", true);
    lifecycle.answers.set("connect", () => (lifecycle.state = home));
    await ui.act("connect-account");
    await vi.waitFor(() => expect(ui.find("restore-choose")).toBeDefined());
    app.nav.back();
    await ui.settle();
    expect(ui.page.props.title).toBe("Ask Omnesis");
  });

  it("connects a restored library only to an existing account while sign-up is closed", async () => {
    const { answers } = backup({ restoreStatus: () => status("pending", { operationId: id }) });
    const { ui, lifecycle } = await open(
      { phase: "waiting", mode: "home", pending: "restore" },
      undefined,
      {
        ...answers,
        connect: () =>
          (lifecycle.state = {
            phase: "accountRequired",
            mode: "home",
            encrypted: true,
            signup: { policy: "closed", acmeTermsUrl: "https://example.com/terms" },
          }),
      },
    );
    await ui.act("pending-restore");
    await ui.act("restore-start");
    expect(ui.get("account-signup-closed")).toBeDefined();
    expect(ui.page.props.title).toBe("Connect your account to finish the restore");
    expect(ui.text()).not.toContain("new library");
    expect(ui.get("connect-account").props.title).toBe("Connect My Account");
    expect(ui.find("restore-finished")).toBeUndefined();
  });

  it("does not call a library restored that was never checked", async () => {
    const { answers } = backup({
      restoreStatus: () => status("pending", { canRecover: true, operationId: id }),
    });
    const { ui, app } = await open(
      { phase: "waiting", mode: "home", pending: "restore" },
      undefined,
      { ...answers, connect: () => home },
    );
    await ui.act("pending-restore");
    expect(ui.find("restore-interrupted")).toBeDefined();
    await ui.act("restore-start");
    expect(ui.find("restore-finished")).toBeUndefined();
    expect(ui.get("restore-error").props.title).toContain("has not finished checking");
    expect(app.session.library).toBeDefined();
  });

  const refuse = () => {
    throw new LifecycleError("OPERATION_FAILED", "The restore step could not finish.");
  };

  async function replace(answers: Record<string, (params?: Record<string, unknown>) => unknown>) {
    const saved = backup(answers);
    const harness = await open(home, restoreScreen, saved.answers);
    harness.ui.results.set("pickFiles", [saved.archive]);
    await harness.ui.act("restore-choose");
    await vi.waitFor(() => expect(harness.ui.find("restore-apply")).toBeDefined());
    await harness.ui.act("restore-apply");
    await harness.ui.act("restore-apply-question", "choose", "confirm");
    await harness.ui.settle();
    return harness;
  }

  it.each([
    ["for the first time", () => status("idle")],
    ["after an earlier restore", () => status("complete", { operationId: id })],
  ])("gives the window back when a restore never began, %s", async (_when, restoreStatus) => {
    const { ui, app } = await replace({ restoreStatus, restoreApply: refuse });
    expect(ui.get("restore-error").props.title).toContain("could not finish");
    expect(ui.find("restore-unverified")).toBeUndefined();
    expect(ui.find("restore-apply")).toBeUndefined();
    expect(ui.get("restore-choose").props.disabled).toBeFalsy();
    expect(app.session.library).toBeDefined();
    app.nav.back();
    await ui.settle();
    expect(ui.page.props.title).toBe("Ask Omnesis");
  });

  it("says why the restored library did not start", async () => {
    let phase = "idle";
    const { ui, lifecycle } = await replace({
      restoreStatus: () => status(phase, phase === "idle" ? {} : { operationId: id }),
      restoreApply: () => {
        phase = "pending";
        return applied;
      },
      connect: () => ({ phase: "error", message: "The library could not start." }),
    });
    lifecycle.state = { phase: "waiting", mode: "home", encrypted: true, pending: "restore" };
    await ui.act("restore-start");
    expect(ui.get("restore-error").props.title).toBe("The library could not start.");
    expect(ui.get("restore-start").props.disabled).toBeFalsy();
  });

  it.each(["idle", "complete", "rolled-back"])(
    "drops the backup that was read when the page is left after %s",
    async (phase) => {
      const saved = backup({
        restoreStatus: () => status(phase, phase === "idle" ? {} : { operationId: id }),
      });
      const { ui, app, lifecycle } = await open(home, restoreScreen, saved.answers);
      ui.results.set("pickFiles", [saved.archive]);
      await ui.act("restore-choose");
      await vi.waitFor(() => expect(ui.find("restore-apply")).toBeDefined());
      app.nav.back();
      await vi.waitFor(() =>
        expect(lifecycle.requests.map(({ command }) => command)).toContain("restoreImportCancel"),
      );
    },
  );

  it("can be finished later, from setup", async () => {
    let phase = "idle";
    const { ui, lifecycle } = await replace({
      restoreStatus: () => status(phase, phase === "idle" ? {} : { operationId: id }),
      restoreApply: () => {
        phase = "pending";
        return applied;
      },
    });
    expect(ui.get("restore-applied").props.kind).toBe("paused");
    expect(ui.get("restore-models").props.text).toContain("connections are kept");
    expect(ui.get("restore-paused").props.items).toContainEqual({
      label: "Models",
      value: "Paused",
    });
    lifecycle.state = { phase: "waiting", mode: "home", pending: "restore" };
    await ui.act("restore-later");
    expect(ui.page.props.title).toBe("Your restore isn’t finished");
    expect(lifecycle.requests.map(({ command }) => command)).not.toContain("restoreImportCancel");
    await ui.act("pending-restore");
    expect(ui.get("restore-interrupted")).toBeDefined();
  });

  it("restores on a computer that has no library yet", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" }, restoreScreen, backup().answers);
    expect(ui.get("restore-prepare").props.disabled).toBe(true);
    await ui.act("restore-home", "change", true);
    let ready = (): void => {};
    lifecycle.answers.set("prepare", async () => {
      await new Promise<void>((resolve) => (ready = resolve));
      return (lifecycle.state = { phase: "waiting", mode: "home", encrypted: true });
    });
    await ui.act("restore-prepare");
    expect(ui.get("restore-progress").props.label).toContain("Preparing this computer");
    ready();
    await vi.waitFor(() => expect(ui.get("restore-file")).toBeDefined());
  });

  it("lists only the models that were chosen before the restore", async () => {
    let phase = "idle";
    const review = {
      version: 1,
      modelAssignments: { agent: null, embedder: "fictional-embedder", "watch-judge": null },
      storageRetention: [],
      activityRetention: {},
    };
    const { ui } = await replace({
      restoreStatus: () => status(phase, phase === "idle" ? {} : { operationId: id, review }),
      restoreApply: () => {
        phase = "pending";
        return applied;
      },
    });
    const shown = JSON.stringify(ui.all());
    expect(shown).toContain("fictional-embedder");
    expect(shown).not.toContain("watch judge");
  });

  it("offers to start the previous library when a restore was undone", async () => {
    let phase = "idle";
    const { ui } = await replace({
      restoreStatus: () => status(phase, phase === "idle" ? {} : { operationId: id }),
      restoreApply: () => {
        phase = "rolled-back";
        return refuse();
      },
    });
    expect(ui.get("restore-applied").props.title).toBe("Your previous library is back in place");
    await ui.act("restore-start");
    expect(ui.find("restore-finished")).toBeDefined();
  });

  it("knows the previous library is back when the answer to going back was lost", async () => {
    let phase = "idle";
    const { ui } = await replace({
      restoreStatus: () =>
        status(phase, phase === "idle" ? {} : { operationId: id, canRecover: phase === "pending" }),
      restoreApply: () => {
        phase = "pending";
        return applied;
      },
      restoreRecover: () => {
        phase = "rolled-back";
        return refuse();
      },
    });
    await ui.act("restore-go-back");
    await ui.act("restore-go-back-question", "choose", "confirm");
    await ui.settle();
    expect(ui.get("restore-applied").props.title).toBe("Your previous library is back in place");
    await ui.act("restore-start");
    expect(ui.page.props.title).toBe("Your previous library is running");
  });

  it("says at the top of the page that the restored library is starting", async () => {
    let phase = "idle";
    let started: (value: unknown) => void = () => {};
    const { ui } = await replace({
      restoreStatus: () => status(phase, phase === "idle" ? {} : { operationId: id }),
      restoreApply: () => {
        phase = "pending";
        return applied;
      },
      connect: () => new Promise((resolve) => (started = resolve)),
    });
    const start = ui.act("restore-start");
    await vi.waitFor(() =>
      expect(ui.get("restore-applied").props).toMatchObject({
        kind: "working",
        title: "Working on your library",
      }),
    );
    expect(ui.find("restore-progress")).toBeUndefined();
    phase = "complete";
    started(home);
    await start;
    await vi.waitFor(() => expect(ui.find("restore-finished")).toBeDefined());
  });

  it("shows no progress on a backup before one is chosen", async () => {
    let answer: (value: unknown) => void = () => {};
    const { ui } = await open(
      home,
      restoreScreen,
      backup({ restoreStatus: () => new Promise((resolve) => (answer = resolve)) }).answers,
    );
    expect(ui.find("restore-progress")).toBeUndefined();
    answer(status("idle"));
    await vi.waitFor(() => expect(ui.find("restore-choose")).toBeDefined());
  });

  it("offers the way on when a restore stopped halfway", async () => {
    let phase = "idle";
    const { ui } = await replace({
      restoreStatus: () =>
        status(phase, phase === "idle" ? {} : { operationId: id, canRecover: true }),
      restoreApply: () => {
        phase = "recovery-required";
        return refuse();
      },
    });
    expect(ui.find("restore-interrupted")).toBeDefined();
    expect(ui.find("restore-go-back")).toBeDefined();
    expect(ui.find("restore-start")).toBeUndefined();
    expect(ui.get("restore-interrupted").props.message).not.toContain("start it");
  });

  it("says that it doesn’t know while the lifecycle can’t tell, then finds out", async () => {
    let silent = false;
    const { ui } = await replace({
      restoreStatus: () => (silent ? refuse() : status("idle")),
      restoreApply: () => {
        silent = true;
        return refuse();
      },
    });
    expect(ui.find("restore-unverified")).toBeDefined();
    silent = false;
    await ui.act("restore-check");
    expect(ui.find("restore-choose")).toBeDefined();
  });

  it("asks for the recovery code and never keeps it", async () => {
    const locked = {
      kind: "desktopRestorePreview",
      importId: id,
      status: "needs-recovery-code",
      needsRecoveryCode: true,
      hasRecoveryEnvelope: true,
    };
    const { archive, answers } = backup({
      restorePreview: (params) => (params!.recoveryCode === "MAPLE" ? ready : locked),
    });
    const { ui } = await open(home, restoreScreen, answers);
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-code")).toBeDefined());
    await ui.act("restore-code", "change", "MAPLE");
    await ui.act("restore-unlock");
    expect(ui.find("restore-apply")).toBeDefined();
    expect(ui.text()).not.toContain("MAPLE");
  });

  it("goes back to choosing a backup when opening one is cancelled", async () => {
    const locked = {
      kind: "desktopRestorePreview",
      importId: id,
      status: "needs-recovery-code",
      needsRecoveryCode: true,
      hasRecoveryEnvelope: true,
    };
    let stop = () => {};
    const { archive, answers } = backup({
      restorePreview: (params) =>
        params!.recoveryCode === undefined
          ? locked
          : new Promise((_, reject) => {
              stop = () => reject(new LifecycleError("CANCELLED", "Cancelled."));
            }),
      cancel: () => stop(),
    });
    const { ui } = await open(home, restoreScreen, answers);
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-code")).toBeDefined());
    expect(ui.find("restore-cancel")).toBeUndefined();
    await ui.act("restore-code", "change", "MAPLE");
    await ui.act("restore-unlock");
    expect(ui.find("restore-another")).toBeUndefined();
    await ui.act("restore-cancel");
    await vi.waitFor(() => expect(ui.get("restore-choose").props.disabled).toBeFalsy());
    expect(ui.find("restore-error")).toBeUndefined();
    expect(ui.get("restore-file").props.title).toBe("Choose a saved backup");
  });

  it("can be cancelled while it prepares a computer without a library", async () => {
    let stop = () => {};
    const { answers } = backup({
      prepare: () =>
        new Promise((_, reject) => {
          stop = () => reject(new LifecycleError("CANCELLED", "Cancelled."));
        }),
      cancel: () => stop(),
    });
    const { ui } = await open({ phase: "welcome" }, restoreScreen, answers);
    await ui.act("restore-home", "change", true);
    expect(ui.find("restore-cancel")).toBeUndefined();
    await ui.act("restore-prepare");
    expect(ui.get("restore-progress")).toBeDefined();
    await ui.act("restore-cancel");
    await vi.waitFor(() => expect(ui.get("restore-prepare").props.disabled).toBeFalsy());
    expect(ui.find("restore-error")).toBeUndefined();
    expect(ui.find("restore-cancel")).toBeUndefined();
  });

  it("refuses a plan that keeps no recovery copy", async () => {
    const { archive, answers } = backup({
      restorePreview: () => ({ ...ready, willCreateRecoveryCopy: false }),
    });
    const { ui } = await open(home, restoreScreen, answers);
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-error")).toBeDefined());
    expect(ui.find("restore-apply")).toBeUndefined();
  });

  it("refuses a file with another name on the disk", async () => {
    const { archive, answers } = backup();
    linkSync(archive, join(folder, "other.tar"));
    const { ui, commands } = await open(home, restoreScreen, answers);
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-error")).toBeDefined());
    expect(commands()).not.toContain("restoreImport");
  });

  it("reads a good backup after a damaged one, to a new place", async () => {
    const second = "00000000-0000-4000-8000-0000000000b2";
    let places = 0;
    const { archive, answers } = backup({
      restorePrepareImport: () => ({
        kind: "desktopRestoreImport",
        importId: places++ === 0 ? id : second,
        maxBytes: 1e9,
      }),
      restoreImport: (params) => ({
        kind: "desktopRestoreImport",
        importId: params!.importId,
        imported: true,
        bytes: 6,
      }),
      restorePreview: (params) => {
        if (params!.importId === id) throw new Error("This backup is damaged.");
        return { ...ready, importId: second };
      },
    });
    const { ui, lifecycle } = await open(home, restoreScreen, answers);
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-error")).toBeDefined());
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-apply")).toBeDefined());
    expect(ui.find("restore-error")).toBeUndefined();
    expect(
      lifecycle.requests.find(({ command }) => command === "restoreImportCancel")?.params,
    ).toEqual({ importId: id });
  });

  it("measures the free space again after a file did not fit", async () => {
    let places = 0;
    const { archive, answers } = backup({
      restorePrepareImport: () => ({
        kind: "desktopRestoreImport",
        importId: id,
        maxBytes: places++ === 0 ? 1 : 1e9,
      }),
    });
    const { ui } = await open(home, restoreScreen, answers);
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-error")).toBeDefined());
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-apply")).toBeDefined());
  });

  it("makes room for another file when the wrong one was read", async () => {
    const { archive, answers } = backup();
    const { ui, commands } = await open(home, restoreScreen, answers);
    ui.results.set("pickFiles", [archive]);
    await ui.act("restore-choose");
    await vi.waitFor(() => expect(ui.find("restore-apply")).toBeDefined());
    await ui.act("restore-another");
    await vi.waitFor(() => expect(ui.find("restore-choose")).toBeDefined());
    expect(ui.get("restore-file").props.title).toBe("Choose a saved backup");
    expect(commands().filter((name) => name.startsWith("restore"))).toEqual([
      "restoreStatus",
      "restorePrepareImport",
      "restoreImport",
      "restorePreview",
      "restoreStatus",
      "restoreImportCancel",
      "restoreStatus",
      "restorePrepareImport",
    ]);
  });

  it("drops the imported copy when the owner leaves", async () => {
    const { answers } = backup();
    const { ui, app, commands } = await open(home, restoreScreen, answers);
    app.nav.back();
    await vi.waitFor(() => expect(commands()).toContain("restoreImportCancel"));
    await ui.settle();
  });

  it("leaves restoring to the computer that keeps the library", async () => {
    const { ui, commands } = await open(
      { ...home, mode: "joined", homeName: "Attic" },
      restoreScreen,
    );
    expect(ui.get("restore-elsewhere").props.title).toBe("Your library is kept on Attic");
    expect(commands()).not.toContain("restorePrepareImport");
  });
});
