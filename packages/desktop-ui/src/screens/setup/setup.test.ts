// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleError, type LifecycleState } from "../../app/lifecycle.js";
import { openTestApp } from "../../testing/harness.js";
import { pass, stopClock } from "../../testing/timers.js";
import { openAtLoginByDefault } from "../../app/desktop-choices.js";
import type { App } from "../../app/app.js";

const accountRequired: LifecycleState = {
  phase: "accountRequired",
  mode: "home",
  signup: { policy: "invite", acmeTermsUrl: "https://example.com/terms" },
};

let opened: App | undefined;
async function open(...parameters: Parameters<typeof openTestApp>) {
  const harness = await openTestApp(...parameters);
  opened = harness.app;
  return harness;
}

afterEach(async () => {
  await opened?.close();
  opened = undefined;
  vi.useRealTimers();
});

describe("setup", () => {
  it("creates a library here, in a folder the owner chose", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    expect(ui.page.props.title).toBe("Welcome to Omnesis");
    await ui.act("create-library");
    expect(ui.page.props.title).toBe("Where should your library live?");
    ui.results.set("pickFolder", ["/media/archive"]);
    await ui.act("library-choose-folder");
    expect(ui.get("library-location").props.text).toBe("/media/archive");
    lifecycle.answers.set("prepare", () => (lifecycle.state = accountRequired));
    await ui.act("use-this-computer");
    expect(lifecycle.requests).toEqual([{ command: "prepare", params: { mode: "home" } }]);
    expect(ui.page.props.title).toBe("Create your Omnesis account");
  });

  it("offers to try again when Omnesis can’t start", async () => {
    stopClock();
    const { ui, lifecycle } = await open({ phase: "welcome" });
    lifecycle.answers.set("status", () => {
      throw new LifecycleError("X", "Omnesis couldn’t start. Try again.");
    });
    await pass(ui, 10_000);
    expect(ui.page.props.title).toBe("Welcome to Omnesis");
    expect(ui.get("runtime-error").props.title).toBe("Omnesis couldn’t start. Try again.");
    lifecycle.answers.delete("status");
    await ui.act("runtime-error-retry");
    expect(ui.find("runtime-error")).toBeUndefined();
    expect(ui.get("create-library")).toBeDefined();
  });

  it("takes back a failed check once one works, but not what the owner still has to read", async () => {
    stopClock();
    const { app, ui, lifecycle } = await open({ phase: "welcome" });
    const fails = () => {
      throw new LifecycleError("X", "Omnesis couldn’t start. Try again.");
    };
    lifecycle.answers.set("status", fails);
    await pass(ui, 10_000);
    expect(ui.get("runtime-error")).toBeDefined();
    lifecycle.answers.delete("status");
    await pass(ui, 5_000);
    expect(ui.find("runtime-error")).toBeUndefined();

    app.session.fail(new LifecycleError("Y", "That code was not accepted."));
    lifecycle.answers.set("status", fails);
    await pass(ui, 5_000);
    lifecycle.answers.delete("status");
    await pass(ui, 5_000);
    expect(app.session.failure).toBe("That code was not accepted.");
  });

  it("keeps the location when the chosen folder is refused", async () => {
    const { ui } = await open({ phase: "welcome" });
    await ui.act("create-library");
    ui.results.set("pickFolder", ["/refused"]);
    await ui.act("library-choose-folder");
    expect(ui.get("library-location-refused").props.message).toContain("hasn’t changed");
    await ui.act("library-location-refused", "choose", "ok");
    expect(ui.find("library-location-refused")).toBeUndefined();
    expect(ui.get("library-location").props.text).toContain("Your home folder");
  });

  it("needs the terms before connecting, and sends the invitation without stray line breaks", async () => {
    const { ui, lifecycle } = await open(accountRequired);
    expect(ui.get("connect-account").props.disabled).toBe(true);
    await ui.act("invitation-code", "change", "INVITE-1\n");
    expect(ui.get("invitation-code").props.value).toBe("INVITE-1");
    await ui.act("account-terms", "change", true);
    await ui.act("connect-account");
    expect(lifecycle.requests.at(-1)).toEqual({
      command: "connect",
      params: { intent: "create", termsAccepted: true, invite: "INVITE-1" },
    });
  });

  it("asks again when the terms are not the ones the owner agreed to", async () => {
    const { ui, app } = await open(accountRequired);
    await ui.act("account-terms", "change", true);
    expect(ui.get("connect-account").props.disabled).toBe(false);
    app.session.accept({
      ...accountRequired,
      signup: { policy: "invite", acmeTermsUrl: "https://example.com/terms-2" },
    });
    await ui.settle();
    expect(ui.get("account-terms").props.value).toBe(false);
    expect(ui.get("connect-account").props.disabled).toBe(true);
  });

  it("offers no new account while sign-up is closed", async () => {
    const { ui, lifecycle } = await open({
      ...accountRequired,
      signup: { policy: "closed", acmeTermsUrl: "https://example.com/terms" },
    });
    expect(ui.find("account-intent-switch")).toBeUndefined();
    expect(ui.find("invitation-code")).toBeUndefined();
    await ui.act("account-terms", "change", true);
    await ui.act("connect-account");
    expect(lifecycle.requests.at(-1)?.params).toMatchObject({ intent: "existing" });
  });

  it("lets a library without an account be kept or erased instead of connected", async () => {
    const { ui, app } = await open(accountRequired);
    await ui.act("setup-settings");
    await ui.act("settings-remove");
    expect(ui.page.props.title).toBe("Remove Omnesis");
    expect(ui.get("removal-choice").props.value).toBe("keep");
    await ui.act("removal-cancel");
    app.nav.back();
    await ui.settle();
    expect(ui.page.props.title).toBe("Create your Omnesis account");
  });

  it("asks for no invitation while anyone may sign up", async () => {
    const { ui, lifecycle } = await open({
      ...accountRequired,
      signup: { policy: "open", acmeTermsUrl: "https://example.com/terms" },
    });
    expect(ui.find("invitation-code")).toBeUndefined();
    await ui.act("account-terms", "change", true);
    await ui.act("connect-account");
    expect(lifecycle.requests.at(-1)?.params).toEqual({ intent: "create", termsAccepted: true });
  });

  it("opens the terms and the privacy policy from one line", async () => {
    const { ui } = await open(accountRequired);
    await ui.act("account-documents", "link", "https://example.com/terms");
    expect(ui.calls.at(-1)).toEqual({
      method: "openUrl",
      params: { url: "https://example.com/terms" },
    });
  });

  it("waits for the internet before anyone can agree to terms", async () => {
    const { ui, app } = await open({ ...accountRequired, signup: { policy: "invite" } });
    expect(ui.get("account-terms-unavailable").props.title).toBe("Can’t reach the internet");
    expect(ui.get("account-terms").props.disabled).toBe(true);
    expect(ui.get("connect-account").props.disabled).toBe(true);
    expect(JSON.stringify(ui.get("account-documents").props.spans)).not.toContain("terms");
    app.session.accept(accountRequired);
    await ui.settle();
    expect(ui.find("account-terms-unavailable")).toBeUndefined();
  });

  it("warns that a library beside a command-line setup starts empty", async () => {
    const { ui } = await open({ phase: "welcome", commandLineSetup: true });
    expect(ui.get("command-line-setup")).toBeDefined();
    expect(ui.get("find-library").props.isDefault).toBe(true);
    await ui.act("create-library");
    expect(ui.get("home-separate-warning").props.message).toContain("starts an empty library");
    expect(ui.get("use-this-computer").props.title).toBe("Create a Separate Library");
  });

  it("keeps the first choice on the page above which it says what failed", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    await ui.act("create-library");
    lifecycle.answers.set("prepare", () => {
      throw new LifecycleError("X", "The disk is full.");
    });
    await ui.act("use-this-computer");
    expect(ui.get("runtime-error").props.title).toBe("The disk is full.");
    expect(ui.get("home-choice")).toBeDefined();
    await ui.act("runtime-error", "close");
    expect(ui.find("runtime-error")).toBeUndefined();
  });

  it("keeps saying why a refused sign-in ended above the choice it was started from", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    await ui.act("find-library");
    const message = "Your account could not connect. Check your internet connection and try again.";
    lifecycle.answers.set("connect", () => ({ phase: "error", message }));
    await ui.act("join-sign-in");
    await ui.settle();
    expect(ui.get("runtime-error").props.title).toBe(message);
    expect(ui.get("join-choice")).toBeDefined();
    lifecycle.answers.set("connect", () => new Promise(() => {}));
    await ui.act("join-sign-in");
    expect(ui.find("runtime-error")).toBeUndefined();
  });

  it("keeps saying why an account was refused above the form", async () => {
    const { ui, lifecycle } = await open(accountRequired);
    await ui.act("account-terms", "change", true);
    const message = "That invitation code was not accepted. Check the code and try again.";
    lifecycle.answers.set("connect", () => ({ phase: "error", message }));
    await ui.act("connect-account");
    await ui.settle();
    expect(ui.get("runtime-error").props.title).toBe(message);
    expect(ui.get("account-terms").props.value).toBe(true);
    expect(ui.get("connect-account").props.disabled).toBe(false);
  });

  it("offers to create a library when the account has none", async () => {
    const { ui, lifecycle } = await open({
      phase: "chooseHome",
      message: "Set up Omnesis on the computer that will keep it.",
    });
    expect(ui.get("home-not-found").props.title).toContain("didn’t find a library");
    await ui.act("home-choice", "change", "elsewhere");
    await ui.act("home-elsewhere-sign-in");
    expect(lifecycle.requests.at(-1)?.command).toBe("dismissHomeChoice");
    expect(ui.get("join-choice")).toBeDefined();
  });

  it("lists what connecting an account goes through, and what it is doing", async () => {
    const { ui, lifecycle } = await open(accountRequired);
    const report = (stage: object) =>
      lifecycle.raise({ id: "a", kind: "accountConnect", intent: "create", ...stage });
    const states = () =>
      (ui.get("account-steps").props.items as { state: string }[]).map(({ state }) => state);
    report({ stage: "verify", url: "https://example.com/verify" });
    await ui.settle();
    report({
      stage: "signIn",
      url: "https://example.com/sign-in",
      code: "WXYZ-1234",
      connectUrl: "https://example.com/connect",
    });
    await ui.settle();
    expect(states()).toEqual(["done", "active", "pending", "pending"]);
    expect(ui.get("account-step-code").props).toMatchObject({
      text: "WXYZ-1234",
      copyTitle: "Copy Code",
    });
    expect(ui.get("account-step-reopen").props.title).toBe("Continue on This Computer");
    report({ stage: "secureAddress", step: "certificate" });
    await ui.settle();
    expect(states()).toEqual(["done", "done", "active", "pending"]);
    expect(ui.get("account-step-detail").props.text).toContain("certificate");
    expect(ui.find("account-step-reopen")).toBeUndefined();
    report({ stage: "done" });
    await ui.settle();
    expect(ui.page.props.title).toBe("You’re connected");
    expect(states()).toEqual(["done", "done", "done", "done"]);
    expect(ui.find("account-step-cancel")).toBeUndefined();
  });

  it("confirms the connected account while it prepares the library", async () => {
    const { ui, app, lifecycle } = await open(accountRequired);
    lifecycle.raise({
      id: "a",
      kind: "accountConnect",
      intent: "existing",
      stage: "done",
      existingAccount: true,
    });
    await ui.settle();
    app.session.accept({ phase: "preparing", mode: "home" });
    await ui.settle();
    expect(ui.get("account-connected").props).toMatchObject({
      kind: "ready",
      title: "Connected to your Omnesis account",
    });
    expect(ui.get("setup-preparing")).toBeDefined();
  });

  it("asks which of several libraries to connect to", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    lifecycle.raise({
      id: "q",
      kind: "chooseGateway",
      message: "Choose the library you set up on your other computer.",
      choices: [
        { id: "studio", name: "Studio", online: true },
        { id: "attic", name: "Attic", online: true },
      ],
    });
    await ui.settle();
    expect(ui.page.props.title).toBe("Choose your library");
    await ui.act("runtime-prompt-choice-attic");
    expect(lifecycle.requests.at(-1)?.params).toEqual({ interactionId: "q", value: "attic" });
  });

  it("creates a separate library instead of using the one that was found", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    lifecycle.raise({
      id: "q",
      kind: "chooseGateway",
      canCreateSeparate: true,
      choices: [{ id: "studio", name: "Studio", online: true }],
    });
    await ui.settle();
    expect(ui.page.props.title).toBe("We found your library");
    await ui.act("create-separate-library");
    expect(lifecycle.requests.at(-1)?.params).toEqual({
      interactionId: "q",
      value: "createSeparate",
    });
  });

  it("says how to reach the only library while its computer is offline", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    lifecycle.raise({
      id: "q",
      kind: "chooseGateway",
      choices: [{ id: "studio", name: "Studio", online: false }],
    });
    await ui.settle();
    expect(ui.get("runtime-prompt-choice-studio").props).toMatchObject({
      value: "Offline",
      disabled: true,
    });
    expect(ui.text()).toContain("wake the computer that keeps it");
    expect(ui.get("runtime-prompt-cancel")).toBeDefined();
  });

  it("connects to the library the owner picks, and to none that is offline", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    lifecycle.raise({
      id: "q",
      kind: "chooseGateway",
      canCreateSeparate: true,
      choices: [
        { id: "studio", name: "Studio", online: true },
        { id: "attic", name: "Attic", online: false },
      ],
    });
    await ui.settle();
    expect(ui.page.props.title).toBe("Choose your library");
    expect(ui.get("runtime-prompt-choice-attic").props).toMatchObject({
      value: "Offline",
      disabled: true,
    });
    expect(ui.text()).toContain("wake the computer that keeps it");
    await ui.act("runtime-prompt-choice-studio");
    expect(lifecycle.requests.at(-1)?.params).toEqual({ interactionId: "q", value: "studio" });
  });

  it("says when the only library on the account is offline", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    lifecycle.raise({
      id: "q",
      kind: "chooseGateway",
      choices: [{ id: "studio", name: "Studio", online: false }],
    });
    await ui.settle();
    expect(ui.page.props.title).toBe("Your library is offline");
    expect(ui.get("runtime-prompt-choice-studio").props.disabled).toBe(true);
    expect(ui.text()).toContain("wake the computer that keeps it");
  });

  it("says when the only library on the account was found", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    lifecycle.raise({
      id: "q",
      kind: "chooseGateway",
      choices: [{ id: "studio", name: "Studio", online: true }],
    });
    await ui.settle();
    expect(ui.page.props.title).toBe("We found your library");
    expect(ui.find("create-separate-library")).toBeUndefined();
    await ui.act("runtime-prompt-cancel");
    expect(lifecycle.requests.at(-1)).toEqual({
      command: "cancel",
      params: { interactionId: "q" },
    });
  });

  it("explains a start that takes long, first while setting up", async () => {
    stopClock();
    const { ui, lifecycle } = await open({ phase: "preparing", mode: "home" });
    const report = (step: string) =>
      lifecycle.raise({
        id: "s",
        kind: "setupProgress",
        mode: "home",
        step,
        steps: ["install", "background", "start", "search"],
      });
    const active = () =>
      (ui.get("setup-progress").props.items as { state: string; detail?: string }[]).find(
        ({ state }) => state === "active",
      )!;
    report("background");
    await ui.settle();
    expect(active().detail).toContain("when this window is closed");
    report("start");
    await ui.settle();
    expect(active().detail).not.toContain("a few minutes");
    await pass(ui, 31_000);
    expect(active().detail).toContain("can take a few minutes");
  });

  it("explains a launch that takes long, and offers settings then", async () => {
    stopClock();
    const { ui } = await open({ phase: "waiting", mode: "home" });
    expect(ui.find("setup-settings")).toBeUndefined();
    expect(ui.find("waiting-local-prolonged")).toBeUndefined();
    await pass(ui, 31_000);
    expect(ui.get("setup-settings")).toBeDefined();
    expect(ui.get("waiting-local-prolonged").props.title).toContain("taking longer");
    expect(ui.get("waiting-local-prolonged").props.message).toContain("restart this computer");
  });

  it.each([
    ["damaged", "Your library is damaged", true],
    ["settings", "Your library’s settings are damaged", true],
    ["forbidden", "Omnesis can’t save in your library’s folder", false],
    ["newer", "Your library needs a newer version of Omnesis", false],
    ["full", "There isn’t enough free space on this computer", false],
  ])("says why the library can’t start: %s", async (startFailure, title, restores) => {
    const { ui } = await open({ phase: "waiting", mode: "home", startFailure });
    expect(ui.get("library-start-failure").props).toMatchObject({ kind: "failed", title });
    expect(ui.find("library-start-restore") !== undefined).toBe(restores);
    expect(ui.get("setup-settings")).toBeDefined();
  });

  it("installs search when it is missing, and says why that failed", async () => {
    const missing: LifecycleState = {
      phase: "error",
      mode: "home",
      searchModel: { state: "needs-download" },
    };
    const { ui, lifecycle } = await open(missing);
    expect(ui.get("onboarding-error-explanation").props).toMatchObject({
      kind: "attention",
      title: "Search isn’t installed yet",
    });
    lifecycle.answers.set("prepare", () => {
      throw new LifecycleError("X", "The disk is full.");
    });
    await ui.act("onboarding-error-retry");
    expect(lifecycle.requests.at(-1)).toEqual({ command: "prepare", params: { mode: "home" } });
    expect(ui.get("runtime-error").props.title).toBe("The disk is full.");
  });

  it("offers another library when the one it joined cannot be trusted", async () => {
    const joined = await open({ phase: "error", mode: "joined", message: "Somebody answered." });
    expect(joined.ui.get("account-other-library")).toBeDefined();
    const home = await open({ phase: "error", mode: "home", message: "Somebody answered." });
    expect(home.ui.find("account-other-library")).toBeUndefined();
  });

  it("says why the keyring did not open", async () => {
    const { ui, lifecycle } = await open({ phase: "error", mode: "home", locked: true });
    lifecycle.answers.set("unlock", () => {
      throw new LifecycleError("X", "The keyring stayed locked.");
    });
    await ui.act("unlock-library");
    expect(ui.get("runtime-error").props.title).toBe("The keyring stayed locked.");
    expect(ui.get("unlock-library").props.disabled).toBeFalsy();
  });

  it("names the computer it waits for", async () => {
    const { ui } = await open({ phase: "waiting", mode: "joined", homeName: "Studio" });
    expect(ui.get("waiting-disconnected-summary").props.title).toBe("Waiting for Studio");
  });

  it("stays stopped on a computer that uses a library elsewhere until it is started", async () => {
    const { ui, lifecycle } = await open({ phase: "waiting", mode: "joined", stopped: true });
    expect(ui.get("waiting-stopped-summary").props.message).toContain("Nothing is collected");
    expect(lifecycle.requests.map(({ command }) => command)).not.toContain("connect");
    await ui.act("waiting-stopped-start");
    expect(lifecycle.requests.at(-1)?.command).toBe("connect");
  });

  it("keeps saying why a sign-in to a library elsewhere ended until it is continued", async () => {
    const pending: LifecycleState = {
      phase: "waiting",
      mode: "joined",
      pendingSignIn: "interactive",
    };
    const { ui, app, lifecycle } = await open(pending);
    expect(ui.find("library-sign-in-failure")).toBeUndefined();
    lifecycle.answers.set("connect", () => ({
      phase: "error",
      message: "Omnesis could not finish this step.",
    }));
    await ui.act("resume-library-sign-in");
    app.session.accept(pending);
    await ui.settle();
    expect(ui.get("library-sign-in-failure").props.title).toContain("could not finish");
    lifecycle.answers.set("connect", () => pending);
    await ui.act("resume-library-sign-in");
    expect(ui.find("library-sign-in-failure")).toBeUndefined();
  });

  it("asks for the second sign-in, which lets this computer collect", async () => {
    const { ui } = await open({ phase: "waiting", mode: "joined", pendingSignIn: "collector" });
    expect(ui.text()).toContain("You’ve approved access to your library.");
    expect(ui.get("resume-library-sign-in").props.title).toBe("Continue Sign-In");
  });

  it("lets the owner go on without collecting, or leave, before the second sign-in", async () => {
    const { ui, lifecycle } = await open({
      phase: "waiting",
      mode: "joined",
      pendingSignIn: "collector",
    });
    lifecycle.answers.set(
      "setCollecting",
      () => (lifecycle.state = { phase: "waiting", mode: "joined", homeName: "Studio" }),
    );
    expect(ui.get("setup-settings")).toBeDefined();
    await ui.act("pending-use-only");
    expect(lifecycle.requests.at(-1)).toEqual({
      command: "setCollecting",
      params: { collect: false },
    });
    expect(ui.get("waiting-disconnected-summary")).toBeDefined();
  });

  it("offers another library beside the first sign-in, which may have been declined", async () => {
    const { ui } = await open({ phase: "waiting", mode: "joined", pendingSignIn: "interactive" });
    expect(ui.find("pending-use-only")).toBeUndefined();
    expect(ui.get("account-other-library").props.disabled).toBeFalsy();
    expect(ui.get("setup-settings")).toBeDefined();
  });

  it("shows what the sign-in found instead of the page it was started from", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    await ui.act("find-library");
    lifecycle.answers.set(
      "connect",
      () =>
        (lifecycle.state = {
          phase: "chooseHome",
          message: "If you already have a library, check that it’s encrypted.",
        }),
    );
    await ui.act("join-sign-in");
    expect(ui.find("join-choice")).toBeUndefined();
    expect(ui.get("home-not-found")).toBeDefined();
    // The owner may still look again.
    await ui.act("home-choice", "change", "elsewhere");
    await ui.act("home-elsewhere-sign-in");
    expect(ui.get("join-choice")).toBeDefined();
  });

  it("goes back to the choice, without a failure, when the owner declines a question", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    await ui.act("find-library");
    lifecycle.answers.set("connect", () => {
      throw new LifecycleError("CANCELLED", "The operation was cancelled.");
    });
    await ui.act("join-sign-in");
    expect(ui.find("runtime-error")).toBeUndefined();
    expect(ui.get("join-choice")).toBeDefined();
  });

  it("opens a backup before anything is set up", async () => {
    const { app, ui } = await open({ phase: "welcome" });
    await ui.act("welcome-restore");
    expect(ui.page.props.title).toBe("Restore a backup");
    app.nav.back();
    await ui.settle();
    expect(ui.get("create-library")).toBeDefined();
  });

  it("leaves a library that has no account yet for one on another computer", async () => {
    const { ui, lifecycle } = await open(accountRequired);
    const confirmationId = "b".repeat(64);
    lifecycle.answers.set("removePreview", () => ({
      available: true,
      mode: "erase-data",
      confirmationId,
      dataKept: false,
      keyKept: false,
    }));
    lifecycle.answers.set("remove", () => {
      lifecycle.state = {
        phase: "waiting",
        retired: true,
        retirement: { mode: "erase-data", phase: "complete" },
      };
      return { status: "retired", data: "erased", keyring: "cleared" };
    });
    await ui.act("account-other-library");
    const question = ui.get("settings-reset-confirm").props;
    expect(question.title).toBe("Use a library on another computer?");
    expect(question.message).toContain("permanently deletes the library on this computer");
    await ui.act("settings-reset-confirm", "choose", "confirm");
    expect(ui.get("reset-setup")).toBeDefined();
  });

  it("names the folder a failure is about", async () => {
    const message = "Omnesis can't find your library. Connect its disk, then try again.";
    const { ui } = await open({ phase: "error", message, folder: "/media/disk/Omnesis Library" });
    expect(ui.get("onboarding-error-explanation").props).toMatchObject({
      title: message,
      message: "/media/disk/Omnesis Library",
    });
  });

  it("starts again without a library whose disk is lost", async () => {
    const { ui } = await open({
      phase: "error",
      message: "Omnesis can't find your library.",
      folder: "/media/disk/Omnesis Library",
      libraryMissing: true,
    });
    await ui.act("missing-library-leave");
    expect(ui.get("missing-library-confirm").props.message).toContain("/media/disk");
    await ui.act("missing-library-confirm", "choose", "cancel");
    expect(ui.get("missing-library-leave")).toBeDefined();
    await ui.act("missing-library-leave");
    await ui.act("missing-library-confirm", "choose", "confirm");
    expect(ui.get("create-library")).toBeDefined();
    expect(ui.get("welcome-restore")).toBeDefined();
  });

  it("says so when the keyring was not unlocked", async () => {
    const { ui, lifecycle } = await open({ phase: "error", mode: "home", locked: true });
    expect(ui.find("unlock-library-declined")).toBeUndefined();
    await ui.act("unlock-library");
    expect(ui.get("unlock-library-declined").props.title).toContain("the login keyring");
    lifecycle.answers.set("unlock", () => (lifecycle.state = accountRequired));
    await ui.act("unlock-library");
    expect(ui.get("connect-account")).toBeDefined();
  });

  it("reconnects a joined computer whose access to the library ended", async () => {
    const { ui, lifecycle } = await open({
      phase: "error",
      mode: "joined",
      pairingRepairRequired: true,
    });
    expect(ui.page.props.title).toBe("Reconnect this computer");
    expect(ui.get("pairing-repair-explanation").props.kind).toBe("attention");
    await ui.act("pairing-repair-sign-in");
    expect(lifecycle.requests.at(-1)).toMatchObject({
      command: "connect",
      params: { intent: "existing" },
    });
  });

  it("says why a computer that has to reconnect could not", async () => {
    const { ui, lifecycle } = await open({
      phase: "error",
      mode: "joined",
      pairingRepairRequired: true,
    });
    lifecycle.answers.set("connect", () => {
      throw new LifecycleError("X", "Omnesis lost its background connection. Try again.");
    });
    await ui.act("pairing-repair-sign-in");
    expect(ui.get("runtime-error").props.title).toContain("lost its background connection");
    expect(ui.get("pairing-repair-sign-in").props.disabled).toBeFalsy();
    const message = "The sign-in took too long, so nothing was changed. Sign in again.";
    lifecycle.answers.set("connect", () => ({ phase: "error", message }));
    await ui.act("pairing-repair-sign-in");
    await ui.settle();
    expect(ui.get("runtime-error").props.title).toBe(message);
    expect(ui.get("pairing-repair-sign-in")).toBeDefined();
  });

  it.each([
    ["has to reconnect", { phase: "error", mode: "joined", pairingRepairRequired: true }],
    ["waits for its library", { phase: "waiting", mode: "joined", homeName: "Studio" }],
  ] as const)("lets a computer that %s use another library instead", async (_, state) => {
    const { ui, lifecycle } = await open(state);
    lifecycle.answers.set("removePreview", () => ({
      available: true,
      mode: "erase-data",
      confirmationId: "b".repeat(64),
      dataKept: false,
      keyKept: false,
    }));
    await ui.act("account-other-library");
    const question = ui.get("settings-reset-confirm").props;
    expect(question.title).toBe("Use a different library?");
    expect(question.message).toContain("Your library on the other computer");
    await ui.act("settings-reset-confirm", "choose", "cancel");
    expect(ui.get("account-other-library").props.disabled).toBeFalsy();
  });

  it("asks for no new sign-in when a library elsewhere only could not be reached", async () => {
    const { app, ui } = await open({ phase: "waiting", mode: "joined", homeName: "Studio" });
    app.session.fail(new LifecycleError("X", "Your library could not be reached."));
    await ui.settle();
    expect(ui.get("runtime-error").props.title).toBe("Your library could not be reached.");
    expect(ui.find("pairing-repair-sign-in")).toBeUndefined();
  });

  it("joins an older library in two approvals and opens each sign-in page once", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    await ui.act("find-library");
    let finish: ((state: LifecycleState) => void) | undefined;
    lifecycle.answers.set("connect", () => new Promise((resolve) => (finish = resolve)));
    await ui.act("join-sign-in");
    expect(lifecycle.requests.at(-1)?.params).toEqual({ intent: "existing", collect: true });
    const report = {
      id: "a",
      kind: "accountConnect",
      intent: "find",
      role: "interactive",
      stage: "signIn",
      url: "https://example.com/sign-in",
    };
    lifecycle.raise(report);
    lifecycle.raise(report);
    await ui.settle();
    expect(ui.page.props.title).toBe("Approve access to your library");
    expect(ui.calls.filter(({ method }) => method === "openUrl")).toHaveLength(1);
    lifecycle.raise({ id: "a", kind: "ended" });
    lifecycle.raise({ ...report, id: "b", role: "collector" });
    await ui.settle();
    expect(ui.page.props.title).toBe("Approve collection from this computer");
    await ui.act("account-step-reopen");
    expect(ui.calls.filter(({ method }) => method === "openUrl")).toHaveLength(3);
    finish!({ phase: "waiting", mode: "joined" });
    lifecycle.raise({ id: "b", kind: "ended" });
    await ui.settle();
    expect(ui.page.props.title).toBe("Looking for your library");
  });

  it("says that it is connecting once the codes are confirmed", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    await ui.act("find-library");
    let refuse: ((error: Error) => void) | undefined;
    lifecycle.answers.set("connect", () => new Promise((_, reject) => (refuse = reject)));
    await ui.act("join-sign-in");
    expect(ui.find("join-choice")).toBeDefined();
    lifecycle.raise({ id: "q", kind: "compareCode", code: "4821" });
    await ui.settle();
    await ui.act("runtime-prompt-approve");
    expect(ui.page.props.title).toBe("Connecting to your library…");
    expect(ui.find("join-choice")).toBeUndefined();
    refuse!(new Error("lost"));
    await ui.settle();
    expect(ui.find("join-choice")).toBeDefined();
  });

  it("returns to the choice when the owner cancels the sign-in", async () => {
    const { ui, lifecycle } = await open({ phase: "welcome" });
    await ui.act("find-library");
    lifecycle.answers.set("connect", () => new Promise(() => {}));
    await ui.act("join-sign-in");
    const report = { id: "a", kind: "accountConnect", intent: "find", stage: "starting" };
    lifecycle.raise(report);
    await ui.settle();
    await ui.act("account-step-cancel");
    expect(lifecycle.requests.at(-1)?.command).toBe("cancel");
    lifecycle.raise(report);
    await ui.settle();
    expect(ui.find("account-steps")).toBeUndefined();
    expect(ui.find("join-choice")).toBeDefined();
  });

  it("refuses a sign-in page that is not served over HTTPS", async () => {
    const { ui, lifecycle } = await open(accountRequired);
    lifecycle.raise({
      id: "a",
      kind: "accountConnect",
      intent: "create",
      stage: "signIn",
      url: "http://example.com/",
    });
    await ui.settle();
    expect(ui.calls.some(({ method }) => method === "openUrl")).toBe(false);
    expect(ui.get("runtime-error").props.title).toContain("invalid sign-in step");
  });

  it("asks the owner to compare codes and passes the answer on", async () => {
    const { ui, lifecycle } = await open({ phase: "waiting", mode: "joined" });
    lifecycle.raise({ id: "q", kind: "compareCode", code: "4821" });
    await ui.settle();
    expect(ui.get("comparison-code").props).toMatchObject({ text: "4821", compare: true });
    await ui.act("runtime-prompt-approve");
    expect(lifecycle.requests.at(-1)).toEqual({
      command: "respond",
      params: { interactionId: "q", value: "approve" },
    });
    expect(ui.find("comparison-code")).toBeUndefined();
  });

  it("shows download progress in the owner's format", async () => {
    const { ui } = await open({
      phase: "preparing",
      mode: "home",
      searchModel: { state: "downloading", downloadedBytes: 150e6, totalBytes: 600e6 },
    });
    expect(ui.get("search-download").props).toMatchObject({
      value: 0.25,
      detail: "150 MB of 600 MB",
    });
  });

  it("unlocks the keyring that holds the library's key", async () => {
    const { ui, lifecycle } = await open({ phase: "error", mode: "home", locked: true });
    expect(ui.page.props.title).toBe("Unlock the login keyring");
    lifecycle.answers.set("unlock", () => Promise.resolve({ phase: "waiting", mode: "home" }));
    await ui.act("unlock-library");
    expect(ui.page.props.title).toBe("Starting your library");
  });

  it("names the computer as its system does", async () => {
    const { ui } = await open({ phase: "waiting", mode: "home" }, { platform: "windows" });
    expect(ui.text()).toContain("on this PC");
    expect(ui.text()).not.toMatch(/Mac|this computer/);
  });

  it("opens no library whose encryption is not confirmed", async () => {
    const connection = { url: "https://localhost:1", token: "t" };
    const { ui, app } = await open({ phase: "ready", mode: "home", encrypted: false, connection });
    expect(app.session.library).toBeUndefined();
    expect(ui.page.props.title).toBe("Checking your library");
    expect(ui.get("starting-progress").props.title).toContain("protected");
  });

  it("keeps one page in place while an ordinary launch goes on", async () => {
    const { ui, app } = await open({ phase: "waiting", mode: "home", encrypted: true });
    const { id } = ui.get("starting-progress");
    expect(ui.get("starting-progress").props).toMatchObject({
      kind: "working",
      title: "Starting your library on this computer",
    });
    app.session.accept({ phase: "ready", mode: "home", encrypted: false });
    await ui.settle();
    expect(ui.get("starting-progress")).toMatchObject({
      id,
      props: { title: "Checking that your library is protected…" },
    });
  });

  it("sets Omnesis up again after a removal that kept the library", async () => {
    const { ui, lifecycle } = await open({
      phase: "waiting",
      retired: true,
      retirement: { mode: "keep-data", phase: "complete" },
    });
    expect(ui.get("waiting-retired-summary").props.title).toContain("stopped on this computer");
    expect(ui.get("waiting-stopped-start").props.title).toBe("Set Up Omnesis Again");
    await ui.act("waiting-stopped-start");
    expect(lifecycle.requests.at(-1)?.command).toBe("connect");
  });

  describe("after everything here was erased", () => {
    const erased: LifecycleState = {
      phase: "waiting",
      retired: true,
      retirement: { mode: "erase-data", phase: "complete" },
    };
    const confirmationId = "b".repeat(64);
    const answer = (lifecycle: Awaited<ReturnType<typeof open>>["lifecycle"]) => {
      lifecycle.answers.set("freshInstallPreview", () => ({
        kind: "desktopFreshInstallPreview",
        available: true,
        relaunchRequired: true,
        confirmationId,
      }));
      lifecycle.answers.set("freshInstall", () => ({
        kind: "desktopFreshInstallResult",
        status: "ready-for-relaunch",
        relaunchRequired: true,
      }));
    };

    it("starts over by opening the application again", async () => {
      const { ui, lifecycle } = await open(erased);
      expect(ui.page.props.title).toBe("Ready to set up Omnesis");
      expect(ui.find("waiting-review-removal")).toBeUndefined();
      answer(lifecycle);
      await ui.act("reset-setup");
      expect(lifecycle.requests).toEqual([
        { command: "freshInstallPreview", params: undefined },
        { command: "freshInstall", params: { confirmationId } },
      ]);
      expect(ui.calls.map(({ method }) => method)).toContain("relaunch");
      expect(ui.get("reset-setup").props.disabled).toBe(true);
    });

    it("says how to go on when that is refused, and does not open again", async () => {
      const { ui, lifecycle } = await open(erased);
      answer(lifecycle);
      lifecycle.answers.set("freshInstallPreview", () => ({
        kind: "desktopFreshInstallPreview",
        available: false,
        relaunchRequired: true,
      }));
      await ui.act("reset-setup");
      expect(ui.get("reset-setup-failure").props.title).toContain("Quit and reopen");
      expect(lifecycle.requests.map(({ command }) => command)).toEqual(["freshInstallPreview"]);
      expect(ui.calls.map(({ method }) => method)).not.toContain("relaunch");
    });

    it("finishes the removal first while its key is still saved", async () => {
      const { ui } = await open({
        ...erased,
        retirement: { mode: "erase-data", phase: "keyCleanupPending" },
      });
      expect(ui.find("reset-setup")).toBeUndefined();
      expect(ui.find("waiting-stopped-start")).toBeUndefined();
      expect(ui.get("waiting-review-removal")).toBeDefined();
    });
  });
});

describe("settings while no library is open", () => {
  const broken: LifecycleState = {
    phase: "error",
    mode: "home",
    installationId: "home-1",
    message: "ENOENT: no such file, open '/srv/home/key.json'",
  };

  it("leads from a library that can't open to the recovery key, a backup and the removal", async () => {
    const { ui, lifecycle } = await open(broken);
    lifecycle.answers.set("recoveryStatus", () => ({
      available: true,
      hasEnvelope: true,
      envelopeValid: true,
    }));
    await ui.act("setup-settings");
    expect(ui.page.props.title).toBe("Settings");
    for (const name of [
      "settings-restore",
      "settings-updates",
      "settings-stop",
      "settings-reset",
    ]) {
      expect(ui.get(name)).toBeDefined();
    }
    expect(ui.get("settings-remove")).toBeDefined();
    await ui.act("settings-recovery-key");
    await ui.act("recovery-restore");
    expect(ui.get("recovery-import-choose")).toBeDefined();
  });

  it("names a key that is gone, and leads to the recovery file instead of to signing in", async () => {
    const { ui, lifecycle } = await open({ phase: "error", mode: "home", keyMissing: true });
    lifecycle.answers.set("recoveryStatus", () => ({
      available: true,
      hasEnvelope: true,
      envelopeValid: false,
    }));
    expect(ui.text()).toContain("Your library’s key is missing");
    expect(ui.get("onboarding-error-retry").props.style).not.toBe("suggested");
    await ui.act("key-missing-recover");
    expect(ui.find("recovery-prepare")).toBeUndefined();
    await ui.act("recovery-restore");
    expect(ui.get("recovery-import-choose")).toBeDefined();
  });

  it("lets a computer that lost the key to its saved connection connect again", async () => {
    const { ui } = await open({ phase: "error", mode: "joined", keyMissing: true });
    expect(ui.text()).toContain("Connect this computer again");
    expect(ui.find("key-missing-recover")).toBeUndefined();
    const connect = ui.get("account-other-library").props;
    expect(connect).toMatchObject({ title: "Connect Again…", style: "suggested" });
    expect(ui.get("onboarding-error-retry").props.style).not.toBe("suggested");
  });

  it("opens from the tray, and keeps the page the owner already has open", async () => {
    const { app, ui } = await open(broken);
    app.show("settings");
    await ui.settle();
    await ui.act("settings-remove");
    app.show("settings");
    await ui.settle();
    expect(ui.page.props.title).toBe("Remove Omnesis");
  });

  it("offers no recovery key where the library is kept elsewhere", async () => {
    const { ui } = await open({ phase: "waiting", mode: "joined" });
    await ui.act("setup-settings");
    expect(ui.find("settings-recovery-key")).toBeUndefined();
    expect(ui.find("settings-restore")).toBeUndefined();
  });

  it("says that the library is still starting", async () => {
    const { app, ui } = await open({ phase: "waiting", mode: "home" });
    app.show("settings");
    await ui.settle();
    expect(ui.get("settings-library-status").props).toMatchObject({
      kind: "working",
      title: "Starting your library",
    });
    expect(ui.find("settings-collecting")).toBeUndefined();
  });

  it("keeps the choices that need no library", async () => {
    const { app, ui } = await open({ phase: "waiting", mode: "home", installationId: "home-1" });
    app.show("settings");
    await ui.settle();
    await ui.act("desktop-appearance", "change", "dark");
    expect(ui.get("desktop-appearance").props.value).toBe("dark");
    expect(ui.get("settings-startup").props.subtitle).toBe("For requests and notifications.");
    await ui.act("settings-startup", "change", false);
    expect(ui.calls).toContainEqual({ method: "setOpenAtLogin", params: { enabled: false } });
    // Opening the library for the first time does not turn it on again.
    await openAtLoginByDefault(app, "home-1");
    expect(ui.calls).not.toContainEqual({ method: "setOpenAtLogin", params: { enabled: true } });
  });

  it("offers only the appearance before anything is set up", async () => {
    const { app, ui } = await open({ phase: "welcome" });
    app.show("settings");
    await ui.settle();
    expect(ui.get("desktop-appearance")).toBeDefined();
    expect(ui.find("settings-startup")).toBeUndefined();
  });

  it("says that a joined computer collects, and changes that only with its library", async () => {
    const { ui } = await open({ phase: "waiting", mode: "joined", collecting: true });
    await ui.act("setup-settings");
    expect(ui.get("settings-library-status").props.title).toBe("Looking for your library");
    await ui.act("settings-collecting");
    expect(ui.page.props.title).toBe("Collecting on this computer");
    expect(ui.get("collecting-on").props.title).toBe("This computer collects for your library");
    expect(ui.find("collecting-stop")).toBeUndefined();
  });

  it.each([
    ["ready", "On", "Used when your library is on the same network."],
    [
      "finding",
      "Not in use",
      "Omnesis connects directly when it finds your library on this network.",
    ],
    ["unavailable", "Not available", "Omnesis can’t look for your library on this network."],
    ["denied", "Not available", "Omnesis can’t look for your library on this network."],
  ] as const)("says how the nearby connection stands: %s", async (nearby, label, subtitle) => {
    const { ui } = await open({ phase: "waiting", mode: "joined", nearby });
    await ui.act("setup-settings");
    const { props } = ui.get("settings-nearby");
    expect(props).toMatchObject({ title: "Nearby connection", subtitle, status: { label } });
    expect(props).toHaveProperty("status.kind", nearby === "ready" ? "ready" : "off");
  });

  it("has no nearby connection where the library is kept, or with an older service", async () => {
    for (const state of [
      { phase: "waiting", mode: "home", nearby: "finding" },
      { phase: "waiting", mode: "joined" },
    ] as const) {
      const { app, ui } = await open(state);
      app.show("settings");
      await ui.settle();
      expect(ui.page.props.title).toBe("Settings");
      expect(ui.find("settings-nearby")).toBeUndefined();
    }
  });

  it("returns to setup once Omnesis has stopped", async () => {
    const { ui, lifecycle } = await open(broken);
    lifecycle.answers.set(
      "stop",
      () => (lifecycle.state = { phase: "waiting", mode: "home", stopped: true }),
    );
    await ui.act("setup-settings");
    await ui.act("settings-stop");
    await ui.act("settings-stop-confirm", "choose", "confirm");
    expect(ui.get("waiting-stopped-start")).toBeDefined();
    expect(ui.find("settings-stop")).toBeUndefined();
  });

  it("never shows what the system said about a failure", async () => {
    const { ui } = await open(broken);
    expect(ui.get("onboarding-error-explanation").props.title).toBe(
      "Omnesis couldn’t finish this step.",
    );
    expect(ui.text()).not.toContain("ENOENT");
  });

  it("does not offer settings while an ordinary start goes on", async () => {
    const { ui } = await open({ phase: "preparing", mode: "home" });
    expect(ui.find("setup-settings")).toBeUndefined();
  });
});
