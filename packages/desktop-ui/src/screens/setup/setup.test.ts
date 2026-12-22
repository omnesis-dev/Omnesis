// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it, vi } from "vitest";
import { openTestApp } from "../../testing/harness.js";
import type { App } from "../../app/app.js";
import type { LifecycleState } from "../../app/lifecycle.js";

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
    expect(ui.get("library-location").props.subtitle).toContain("/media/archive");
    lifecycle.answers.set("prepare", () => (lifecycle.state = accountRequired));
    await ui.act("use-this-computer");
    expect(lifecycle.requests).toEqual([{ command: "prepare", params: { mode: "home" } }]);
    expect(ui.page.props.title).toBe("Create your Omnesis account");
  });

  it("keeps the location when the chosen folder is refused", async () => {
    const { ui } = await open({ phase: "welcome" });
    await ui.act("create-library");
    ui.results.set("pickFolder", ["/refused"]);
    await ui.act("library-choose-folder");
    expect(ui.get("library-location-refused").props.message).toContain("hasn’t changed");
    await ui.act("library-location-refused", "choose", "ok");
    expect(ui.find("library-location-refused")).toBeUndefined();
    expect(ui.get("library-location").props.subtitle).toContain("Your home folder");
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
    await ui.act("account-review-removal");
    expect(ui.page.props.title).toBe("Remove Omnesis");
    expect(ui.get("removal-choice").props.value).toBe("keep");
    app.nav.back();
    await ui.settle();
    expect(ui.page.props.title).toBe("Create your Omnesis account");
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

  it("joins in two approvals and opens each sign-in page once", async () => {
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
    expect(ui.page.props.title).toBe("Step 1 of 2 · Approve library access");
    expect(ui.calls.filter(({ method }) => method === "openUrl")).toHaveLength(1);
    lifecycle.raise({ id: "a", kind: "ended" });
    lifecycle.raise({ ...report, id: "b", role: "collector" });
    await ui.settle();
    expect(ui.page.props.title).toBe("Step 2 of 2 · Approve background collection");
    await ui.act("account-step-reopen");
    expect(ui.calls.filter(({ method }) => method === "openUrl")).toHaveLength(3);
    finish!({ phase: "waiting", mode: "joined" });
    lifecycle.raise({ id: "b", kind: "ended" });
    await ui.settle();
    expect(ui.page.props.title).toBe("Looking for your library");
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
    expect(ui.get("comparison-code").props.text).toBe("4821");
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
    expect(ui.page.props.title).toBe("Omnesis is starting…");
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
    expect(ui.page.props.title).toBe("Omnesis is starting…");
    expect(ui.get("starting-progress").props.label).toContain("protected");
  });

  it("keeps one page in place while an ordinary launch goes on", async () => {
    const { ui, app } = await open({ phase: "waiting", mode: "home", encrypted: true });
    const { id } = ui.get("starting-progress");
    expect(ui.get("starting-progress").props.label).toContain("Starting your library");
    app.session.accept({ phase: "ready", mode: "home", encrypted: false });
    await ui.settle();
    expect(ui.get("starting-progress")).toMatchObject({
      id,
      props: { label: "Checking that your library is protected…" },
    });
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
    const { ui } = await open({ phase: "waiting", mode: "joined", installationId: "joined-1" });
    await ui.act("setup-settings");
    expect(ui.find("settings-recovery-key")).toBeUndefined();
    expect(ui.find("settings-restore")).toBeUndefined();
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
