// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { nextUpdateStep, updateProgressText, type UpdateState } from "../../app/updates.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { copyable } from "../copyable.js";
import type { App } from "../../app/app.js";
import type { StatusKind } from "../../protocol/shapes.js";

/** Opens the application again after another version was installed over it. */
export const relaunchButton = (app: App): UiNode =>
  ui.button({
    name: "application-relaunch",
    title: "Reopen Omnesis",
    style: "suggested",
    onActivate: () => void app.updates.relaunch(),
  });

/** Where an update stands, and what the owner can do about it. */
export interface UpdateMatter {
  readonly kind: StatusKind;
  readonly title: string;
  readonly message?: string | undefined;
  readonly actions?: Children;
  /** How far the work is, or another way to install. */
  readonly details?: Children;
}

export class UpdatesScreen extends Screen {
  readonly #app: App;
  readonly #steps: UpdateSteps;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#steps = new UpdateSteps(app, "update");
    this.own(
      app.updates.subscribe(() => {
        if (app.nav.top === this) app.updates.acknowledge();
        this.changed();
      }),
    );
    this.own(app.session.subscribe(() => this.changed()));
  }

  override shown(): void {
    // Opening the page is being told about the version it shows.
    this.#app.updates.acknowledge();
    if (!this.#app.session.busy) void this.#app.updates.run("updateStatus");
  }

  render(): UiNode {
    const { updates, session } = this.#app;
    const { update } = updates;
    const reading = !update && updates.running;
    const { details, ...matter } = this.#steps.matter;
    return ui.page(
      { name: "updates", title: "Updates", width: "reading" },
      reading
        ? ui.skeleton({ shape: "rows", count: 1 })
        : ui.statusCard({ name: "update-status", ...matter }, details),
      update?.codeCleanup && this.#cleanup(update.codeCleanup),
      session.library && update && !update.codeCleanup && this.#checks(update),
    );
  }

  #cleanup(cleanup: NonNullable<UpdateState["codeCleanup"]>): UiNode {
    const { updates, formats, session } = this.#app;
    const done = (title: string) =>
      ui.button({
        name: "update-cleanup-close",
        title,
        disabled: session.busy,
        onActivate: () => void updates.run("updateStatus"),
      });
    if (cleanup.phase === "complete") {
      return ui.statusCard({
        name: "update-cleanup",
        kind: "ready",
        title: `Removed ${formats.bytes(cleanup.removedBytes)} of older app files`,
        actions: done("Done"),
      });
    }
    return ui.statusCard({
      name: "update-cleanup",
      kind: "info",
      title: `${formats.bytes(cleanup.reclaimableBytes)} of older app files can be removed`,
      message: "The running version, the previous one, your library and your backups are kept.",
      actions: [
        done("Not Now"),
        cleanup.confirmationId &&
          ui.button({
            name: "update-cleanup-remove",
            title: "Remove…",
            style: "suggested",
            disabled: session.busy,
            onActivate: () => void this.#confirmCleanup(cleanup.confirmationId!),
          }),
      ],
    });
  }

  async #confirmCleanup(confirmation: string): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "update-cleanup-question",
      title: "Remove older app files?",
      message:
        "Only older copies of Omnesis are removed. The running version and the previous one stay, and so do your library and backups.",
      action: "Remove",
      destructive: true,
    });
    if (agreed) await this.#app.updates.run("updateCleanup", confirmation);
  }

  #checks(update: UpdateState): UiNode | false {
    if (!["idle", "available", "complete", "resumed"].includes(update.phase)) return false;
    const { updates, formats, session } = this.#app;
    const checked = updates.checkFailed
      ? "The last check failed. You can check again now."
      : updates.checkedAt && `Last checked ${formats.relative(updates.checkedAt)}`;
    return ui.group(
      {
        title: "Automatic updates",
        description: "Omnesis doesn’t install new versions by itself. You choose when.",
        actions: ui.button({
          name: "update-check",
          title: "Check Now",
          style: "flat",
          busy: updates.running === "updateCheck",
          disabled: session.busy,
          onActivate: () => void updates.run("updateCheck"),
        }),
      },
      ui.switchRow({
        name: "update-check-automatically",
        title: "Look for new versions every day",
        subtitle: checked || undefined,
        value: updates.checksAutomatically,
        onChange: (value) => (updates.checksAutomatically = value),
      }),
    );
  }
}

/** The steps of the update that is under way, for whichever page shows them. */
export class UpdateSteps {
  readonly #app: App;
  /** Begins the names of its controls: the setup page can lie below the page of updates. */
  readonly #page: "update" | "pending-update";

  constructor(app: App, page: "update" | "pending-update") {
    this.#app = app;
    this.#page = page;
  }

  get matter(): UpdateMatter {
    const { update } = this.#app.updates;
    return update ? this.#matter(update) : this.#unknown();
  }

  #unknown(): UpdateMatter {
    const { updates, session } = this.#app;
    return {
      kind: "attention",
      title: "Omnesis couldn’t look for updates",
      message: updates.unread,
      actions: ui.button({
        name: `${this.#page}-retry`,
        title: "Try Again",
        style: "suggested",
        disabled: session.busy,
        onActivate: () => void updates.run("updateStatus"),
      }),
    };
  }

  #matter(update: UpdateState): UpdateMatter {
    const current = `Omnesis ${update.currentVersion}`;
    const target = update.targetVersion ? `Omnesis ${update.targetVersion}` : "The new version";
    const status = (
      kind: StatusKind,
      title: string,
      message?: string,
      actions?: Children,
    ): UpdateMatter => ({
      kind,
      title,
      message,
      actions,
      details: [
        this.#app.updates.installing && this.#progress(),
        update.phase === "verified" && this.#installByHand(),
      ],
    });
    if (this.#app.updates.installing && ["available", "verified"].includes(update.phase)) {
      return status(
        "working",
        `Updating to ${update.targetVersion ? target : "the new version"}…`,
        `You have ${update.currentVersion}. Your library stays as it is until the new version is checked.`,
      );
    }
    // The files are in place, so only the library has to follow.
    if (["updateApplyCurrent", "updateFinish"].includes(this.#app.updates.running ?? "")) {
      return status("working", "Finishing the update…");
    }
    switch (update.phase) {
      case "idle":
      case "resumed":
        return status(
          "ready",
          current,
          update.phase === "resumed"
            ? "You went back to this version. Your library is running."
            : this.#app.updates.releaseChecked
              ? "Omnesis is up to date."
              : undefined,
        );
      case "available":
        return status(
          "attention",
          `${target} is available`,
          `You have ${update.currentVersion}. Omnesis downloads and checks the new version, opens its installer, then restarts.`,
          this.#next(update),
        );
      case "verified":
        return status(
          "attention",
          `${target} is ready`,
          this.#app.updates.unopenedInstaller
            ? "It’s downloaded and checked, but no app opened its installer. You can install the file yourself."
            : "It’s downloaded and checked. Its installer opens when you finish the update.",
          [this.#next(update), this.#showInstaller()],
        );
      case "application-replaced":
        return status(
          "attention",
          "Finish updating Omnesis",
          "Omnesis still has to check the installed version and restart its background service before it collects again.",
          this.#next(update),
        );
      case "application-relaunch":
        return status(
          "attention",
          `Omnesis was updated to ${update.currentVersion}`,
          "Open it again to use the new version.",
          relaunchButton(this.#app),
        );
      case "application-older":
        return status(
          "failed",
          "This Omnesis is older than your library",
          `Install Omnesis ${update.currentVersion} or newer, then open it again.`,
        );
      case "stopping":
      case "quiesced":
      case "backed-up":
        return status(
          "working",
          `Installing ${target}…`,
          "Collection pauses while Omnesis switches versions.",
          this.#goBack(update),
        );
      case "installer-opened":
        // The new version is already the one that runs.
        if (update.currentVersion === update.targetVersion) {
          return status("working", "Finishing the update");
        }
        return status(
          "attention",
          "Finish installing in the window that opened",
          "Omnesis notices by itself when the new version is in place.",
          this.#goBack(update),
        );
      case "candidate-started":
        return status(
          "attention",
          "Finishing the update",
          `You’re on ${update.targetVersion ?? update.currentVersion}. Omnesis finishes once your library is ready.`,
          [this.#next(update), this.#goBack(update)],
        );
      case "complete":
        return status(
          "ready",
          `Updated to ${update.targetVersion ?? update.currentVersion}`,
          "Your library is running on the new version.",
          [
            this.#app.session.library &&
              ui.button({
                name: `${this.#page}-cleanup-preview`,
                title: "Free Up Space…",
                disabled: this.#app.session.busy,
                onActivate: () => void this.#app.updates.run("updateCleanupPreview"),
              }),
            this.#goBack(update),
          ],
        );
      case "recovery-required":
        return status(
          "failed",
          "The update didn’t finish",
          "Go back to the previous version to keep using your library.",
          this.#canGoBack(update) &&
            ui.button({
              name: `${this.#page}-primary`,
              title: "Go Back…",
              style: "suggested",
              disabled: this.#app.session.busy,
              onActivate: () => void this.#confirmGoBack(update),
            }),
        );
    }
  }

  #showInstaller(): UiNode | undefined {
    const path = this.#app.updates.unopenedInstaller;
    if (path === undefined) return undefined;
    return ui.button({
      name: `${this.#page}-show-installer`,
      title: `Show in ${this.#app.words.fileManager}`,
      onActivate: () => this.#app.run(this.#app.call("openPath", { path })),
    });
  }

  #installByHand(): UiNode | undefined {
    const { updates, words } = this.#app;
    const path = updates.unopenedInstaller;
    if (path === undefined || !words.installCommand) return undefined;
    return copyable(this.#app, {
      name: `${this.#page}-install-command`,
      label: "Install it from a terminal",
      text: words.installCommand(path),
      wrap: true,
    });
  }

  #progress(): UiNode {
    const { updates, formats, session } = this.#app;
    const { progress } = updates;
    const name = `${this.#page}-progress`;
    const label = updateProgressText(progress, formats);
    return ui.stack(
      { gap: "normal" },
      progress?.stage === "download" && progress.totalBytes
        ? ui.progress({
            name,
            label,
            value: Math.min(1, (progress.bytes ?? 0) / progress.totalBytes),
          })
        : // In a card, the sign of the card already turns while it works.
          this.#page === "pending-update"
          ? ui.progress({ name, label })
          : ui.text({ name, text: label, tone: "secondary" }),
      updates.canCancel &&
        ui.button({
          name: `${this.#page}-cancel`,
          title: "Cancel",
          onActivate: () => session.cancel(),
        }),
    );
  }

  #next(update: UpdateState): UiNode | undefined {
    const step = nextUpdateStep(update);
    return (
      step &&
      ui.button({
        name: `${this.#page}-primary`,
        title: step.title,
        style: "suggested",
        disabled: this.#app.session.busy,
        onActivate: () => void this.#app.updates.run(step.command, step.confirmation),
      })
    );
  }

  #canGoBack(update: UpdateState): boolean {
    return (
      update.confirmationId !== undefined &&
      update.codeCleanup === undefined &&
      (update.recovery === "snapshot" || update.recovery === "resume")
    );
  }

  #goBack(update: UpdateState): UiNode | false {
    return (
      this.#canGoBack(update) &&
      ui.menuButton({
        name: `${this.#page}-actions`,
        title: "More update actions",
        symbol: "more",
        iconOnly: true,
        disabled: this.#app.session.busy,
        items: [{ id: "back", title: "Go Back to the Previous Version…" }],
        onChoose: () => void this.#confirmGoBack(update),
      })
    );
  }

  async #confirmGoBack(update: UpdateState): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "update-go-back",
      title: `Go back to Omnesis ${update.currentVersion}?`,
      message:
        update.recovery === "resume"
          ? "The previous version will reopen your library. Your data stays in place."
          : "Omnesis restores the backup taken before this update and opens the previous version. Changes made since then are replaced.",
      action: "Go Back",
    });
    if (agreed) await this.#app.updates.run("updateRestore", update.confirmationId);
  }
}
