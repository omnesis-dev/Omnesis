// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import {
  chooseOpenAtLogin,
  chooseTheme,
  chosenTheme,
  opensAtLogin,
  type Theme,
} from "../../app/desktop-choices.js";
import { isSecureUrl } from "../../app/lifecycle.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { openCollecting } from "../links.js";
import { recoveryScreen, removalScreen, resetOmnesis, updatesScreen } from "../lifecycle/index.js";
import { ConnectionScreen, relayStatus, type RelayStatus } from "./connection.js";
import { keepsLibraryHere, libraryComputer, Panel, Work } from "./shared.js";
import type { App } from "../../app/app.js";

const themes: readonly { value: Theme; title: string }[] = [
  { value: "system", title: "Same as the system" },
  { value: "light", title: "Light" },
  { value: "dark", title: "Dark" },
];

/** The account pages of the service this library is connected through. */
export function accountPage(status: RelayStatus | undefined): string | undefined {
  const service = status?.config?.relayUrl;
  if (!status?.account?.linked || !service || !isSecureUrl(service)) return undefined;
  return new URL("/_relay/account", service).href;
}

export class GeneralPanel extends Panel {
  readonly #app: App;
  readonly #openStorage: () => void;
  readonly #work = this.adopt(new Work());
  #relay: RelayStatus | undefined;
  /** Choices shown while the application applies them. */
  #theme: Theme | undefined;
  #login: boolean | undefined;

  constructor(app: App, openStorage: () => void) {
    super();
    this.#app = app;
    this.#openStorage = openStorage;
    this.every(60_000, () => this.#loadAccount());
  }

  async #loadAccount(): Promise<void> {
    try {
      const status = await this.#app.library.api.json("GET", "/admin/cloud-relay", relayStatus);
      if (this.disposed) return;
      this.#relay = status;
      this.changed();
    } catch (error) {
      // Without the account there is no link to it; the rest of the page does not depend on it.
      if (error instanceof z.ZodError) this.#relay = undefined;
    }
  }

  render(): Children {
    const home = keepsLibraryHere(this.#app);
    return [
      this.#work.card(),
      this.#storageWarning(),
      this.#library(home),
      this.#computer(home),
      ui.group(
        { title: "Appearance" },
        ui.selectRow({
          name: "desktop-appearance",
          title: "Colours",
          icon: { symbol: "eye" },
          value: this.#theme ?? chosenTheme(this.#app),
          options: themes,
          onChange: (value) => this.#setTheme(value as Theme),
        }),
      ),
      home &&
        ui.group(
          { title: "Protection" },
          ui.row({
            name: "settings-recovery-key",
            title: "Recovery key",
            subtitle: `Lets you open your library again if ${this.#app.words.thisComputer} is lost.`,
            icon: { symbol: "key" },
            onActivate: () => this.#app.nav.push(recoveryScreen(this.#app)),
          }),
        ),
      this.#maintenance(home),
    ];
  }

  #storageWarning(): UiNode | undefined {
    const admission = this.#app.session.state?.storageAdmission;
    if (admission?.state !== "blocked") return undefined;
    // An old answer says nothing about the space there is now.
    if (admission.validUntil !== undefined && admission.validUntil <= Date.now()) return undefined;
    return ui.statusCard({
      name: "settings-storage",
      kind: "paused",
      title: "Collection paused",
      message: "Free up space or change your limits to continue.",
      actions: ui.button({
        name: "settings-open-storage",
        title: "Open Storage",
        style: "suggested",
        onActivate: this.#openStorage,
      }),
    });
  }

  #library(home: boolean): UiNode {
    const account = accountPage(this.#relay);
    const place = libraryComputer(this.#app);
    const route = this.#app.session.state?.remoteRoute?.state;
    return ui.group(
      { title: "Your library" },
      ui.row({
        name: "settings-library-status",
        title: home ? `On ${place}` : `On ${place}, connected`,
        subtitle: "Kept encrypted.",
        icon: { symbol: home ? "home" : "connection" },
      }),
      home &&
        ui.row({
          name: "settings-connection",
          title: "Access away from home",
          subtitle:
            route === "blocked"
              ? "Other devices can’t reach your library right now."
              : "How your phone and other computers reach your library.",
          icon: { symbol: "globe" },
          ...(route === "blocked" ? { status: { kind: "attention" as const } } : {}),
          onActivate: () => this.#app.nav.push(new ConnectionScreen(this.#app)),
        }),
      account &&
        ui.row({
          name: "settings-manage-account",
          title: "Manage my account",
          icon: { symbol: "person" },
          external: true,
          onActivate: () => this.#app.run(this.#app.call("openUrl", { url: account })),
        }),
    );
  }

  #computer(home: boolean): UiNode {
    const { words, session } = this.#app;
    const collects = session.state?.collecting !== false;
    return ui.group(
      {
        title: words.ThisComputer,
        ...(home
          ? {
              description: `While ${words.thisComputer} sleeps or is off, your other devices can’t reach your library and nothing is collected. To keep it available, turn off automatic sleep in the system’s power settings.`,
            }
          : {}),
      },
      ui.switchRow({
        name: "settings-startup",
        title: "Open Omnesis when you sign in",
        subtitle:
          "For requests and notifications. " +
          (home
            ? "Your library starts when you sign in either way."
            : collects
              ? "Collection starts when you sign in either way."
              : "Your library stays where it is either way."),
        icon: { symbol: "power" },
        value: this.#login ?? opensAtLogin(this.#app),
        onChange: (enabled) => this.#setOpenAtLogin(enabled),
      }),
      !home &&
        ui.row({
          name: "settings-collecting",
          title: collects ? `Collects from ${words.thisComputer}` : `Only uses your library`,
          subtitle: collects
            ? "Its mail, messages and files are added to your library."
            : `Nothing on ${words.thisComputer} is added to your library.`,
          icon: { symbol: "collection" },
          onActivate: () => openCollecting(this.#app),
        }),
    );
  }

  #maintenance(home: boolean): UiNode {
    const { words, session } = this.#app;
    return ui.group(
      { title: "Maintenance" },
      ui.row({
        name: "settings-updates",
        title: "Updates",
        icon: { symbol: "update" },
        onActivate: () => this.#app.nav.push(updatesScreen(this.#app)),
      }),
      ui.row({
        name: "settings-open-portal",
        title: "Open web portal",
        subtitle: home
          ? "Opens your library in your browser, already signed in."
          : "Opens your library in your browser. You may need to sign in.",
        icon: { symbol: "browser" },
        external: true,
        busy: this.#work.is("portal"),
        disabled: session.busy && !this.#work.is("portal"),
        onActivate: () => this.#openPortal(),
      }),
      ui.row({
        name: "settings-stop",
        title: "Stop Omnesis",
        subtitle: `Omnesis stops on ${words.thisComputer} until you start it again.`,
        icon: { symbol: "stop" },
        busy: session.running === "stop",
        disabled: session.busy && session.running !== "stop",
        onActivate: () => void this.#stop(home),
      }),
      ui.row({
        name: "settings-reset",
        title: `Reset ${words.thisComputer}`,
        subtitle: home
          ? `Erase the library on ${words.thisComputer} and set up Omnesis again. Save a backup elsewhere first.`
          : "Disconnect from your library and set up Omnesis again.",
        icon: { symbol: "reset" },
        busy: this.#work.is("reset"),
        disabled: session.busy && !this.#work.is("reset"),
        onActivate: () => void this.#reset(),
      }),
      ui.row({
        name: "settings-remove",
        title: `Remove Omnesis from ${words.thisComputer}`,
        subtitle: "Choose what to keep before anything is removed.",
        icon: { symbol: "delete" },
        onActivate: () => this.#app.nav.push(removalScreen(this.#app)),
      }),
    );
  }

  #setTheme(theme: Theme): void {
    this.#theme = theme;
    void this.#work
      .run("theme", "The appearance didn’t change. Try again.", () => chooseTheme(this.#app, theme))
      .finally(() => {
        this.#theme = undefined;
        this.changed();
      });
  }

  #setOpenAtLogin(enabled: boolean): void {
    this.#login = enabled;
    void this.#work
      .run(
        "login",
        `Omnesis couldn’t turn this ${enabled ? "on" : "off"}. Check the apps your system starts when you sign in.`,
        () => chooseOpenAtLogin(this.#app, enabled),
      )
      .finally(() => {
        this.#login = undefined;
        this.changed();
      });
  }

  async #stop(home: boolean): Promise<void> {
    const { nav, session, words } = this.#app;
    const agreed = await nav.confirm({
      name: "settings-stop-confirm",
      title: `Stop Omnesis on ${words.thisComputer}?`,
      message: home
        ? `Your phone, the browser extension and your assistants can’t reach your library, and nothing is collected, until you start it again. Your information stays on ${words.thisComputer}.`
        : `Nothing is collected on ${words.thisComputer} until you start Omnesis again. Your library and its information are not affected.`,
      action: "Stop Omnesis",
    });
    if (agreed) await session.command("stop");
  }

  async #reset(): Promise<void> {
    let refusal: string | undefined;
    await this.#work.run("reset", "The reset didn’t finish. Try again.", async () => {
      refusal = await resetOmnesis(this.#app);
    });
    if (refusal !== undefined) this.#work.fail(refusal);
  }

  #openPortal(): void {
    void this.#work.run("portal", "The web portal didn’t open. Try again.", () =>
      this.#app.session.request("openPortal"),
    );
  }
}
