// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { numberedCard, type NumberedStep } from "../numbered.js";
import type { App } from "../../app/app.js";
import type { Platform } from "../../protocol/host.js";

/** The words of each system’s own settings for sleep while plugged in. */
const settings: {
  readonly [P in Platform]: {
    readonly open: string;
    readonly change: string;
    readonly guide: { readonly title: string; readonly url: string };
  };
} = {
  linux: {
    open: "Open Settings, then Power.",
    change: "Turn off Automatic Suspend while plugged in.",
    guide: {
      title: "GNOME’s Guide to Automatic Suspend",
      url: "https://help.gnome.org/gnome-help/power-autosuspend.html",
    },
  },
  windows: {
    open: "Open Settings, then System, then Power.",
    change: "Under the sleep timeouts, set sleep while plugged in to Never.",
    guide: {
      title: "Microsoft’s Guide to Power Settings",
      url: "https://support.microsoft.com/windows/power-settings-in-windows-11-0d6a2b6b-2e87-4611-9980-ac9ea2175734",
    },
  },
};

/** What to change so that the library kept here can be reached. What the system reports is ticked. */
export class KeepAwakeScreen extends Screen {
  readonly #app: App;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.readiness.subscribe(() => this.changed()));
  }

  override shown(): void {
    void this.#app.readiness.refreshComputer();
  }

  render(): UiNode {
    const app = this.#app;
    const { words, readiness, hello } = app;
    const { guide } = settings[hello.platform];
    const awake = readiness.sleep === "awake";
    return ui.page(
      {
        name: "keep-awake",
        title: `Keep ${words.thisComputer} awake`,
        subtitle: `Your library is available to your other devices only while ${words.thisComputer} is on. The screen can turn off and stay locked.`,
        width: "reading",
        actions: ui.button({
          name: "keep-awake-settings",
          title: "Open Power Settings",
          style: awake ? "normal" : "suggested",
          onActivate: () => app.run(app.call("openSystemSettings", { page: "power" })),
        }),
      },
      awake &&
        ui.statusCard({
          name: "keep-awake-ready",
          kind: "ready",
          title: `${words.ThisComputer} stays awake while plugged in`,
        }),
      numberedCard(this.#steps(awake), "keep-awake-steps"),
      ui.text({
        tone: "secondary",
        text: "After a restart, your library starts again when you sign in.",
      }),
      ui.button({
        name: "keep-awake-guide",
        title: guide.title,
        style: "link",
        onActivate: () => app.run(app.call("openUrl", { url: guide.url })),
      }),
    );
  }

  #steps(awake: boolean): NumberedStep[] {
    const { hello, readiness, words } = this.#app;
    const { open, change } = settings[hello.platform];
    // A system that does not say what kind of computer this is gets the steps of both.
    const portable = readiness.portable !== false;
    return [
      ...(portable
        ? [{ text: "Plug in its power adapter.", done: readiness.onBattery === false }]
        : []),
      { text: open, done: awake },
      { text: change, done: awake },
      ...(portable
        ? [{ text: `Keep the lid open. Closing it usually puts ${words.thisComputer} to sleep.` }]
        : []),
    ];
  }
}
