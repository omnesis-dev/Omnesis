// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Hello, HostCallName, HostParams, HostResult } from "../protocol/host.js";
import { ui, type Children, type UiNode } from "../runtime/element.js";
import type { UiRuntime } from "../runtime/runtime.js";
import { setupScreen } from "../screens/setup/setup.js";
import { placeScreens } from "../screens/places.js";
import { sidebar } from "../screens/sidebar.js";
import { Formats } from "./formats.js";
import type { Lifecycle } from "./lifecycle.js";
import { Navigator, type Place, type Screen } from "./navigator.js";
import { Session } from "./session.js";
import { wordsFor, type Words } from "./words.js";
import type { Library } from "../library/library.js";

/** Everything a screen can reach. */
export class App {
  readonly runtime: UiRuntime;
  readonly hello: Hello;
  readonly words: Words;
  readonly formats: Formats;
  readonly session: Session;
  readonly nav: Navigator;
  #setup: Screen | undefined;
  #library: Library | undefined;

  constructor(runtime: UiRuntime, hello: Hello, lifecycle: Lifecycle) {
    this.runtime = runtime;
    this.hello = hello;
    this.words = wordsFor(hello.platform);
    this.formats = new Formats(hello.locale, hello.timeZone);
    this.session = new Session(lifecycle, {
      openUrl: (url) => this.run(this.call("openUrl", { url })),
      presentWindow: () => this.run(this.call("presentWindow", {})),
    });
    this.nav = new Navigator((place) => placeScreens[place](this));
    this.nav.subscribe(runtime.invalidate);
    this.session.subscribe(() => {
      this.#follow();
      runtime.invalidate();
    });
    runtime.on("command", (command) => this.#command(command));
    runtime.on("ask", () => this.show("ask"));
    this.#follow();
  }

  start(): void {
    this.session.start();
    this.runtime.start();
  }

  async close(): Promise<void> {
    this.nav.dispose();
    this.#setup?.dispose();
    this.session.dispose();
    this.runtime.close();
    await this.session.lifecycle.close();
  }

  /** The open library. Pages of a place exist only while there is one. */
  get library(): Library {
    if (!this.#library) throw new Error("No library is open.");
    return this.#library;
  }

  call<N extends HostCallName>(method: N, params: HostParams<N>): Promise<HostResult<N>> {
    return this.runtime.call(method, params);
  }

  /** Follows work started by the owner, showing a failure in the window. */
  run(work: Promise<unknown>): void {
    work.catch((error: unknown) => this.session.fail(error));
  }

  show(place: Place): void {
    if (this.#library) this.nav.show(place);
    this.run(this.call("presentWindow", {}));
  }

  render(): UiNode {
    const open = this.#library !== undefined;
    return ui.window(
      {
        title: "Omnesis",
        layout: open ? "library" : "setup",
        sidebar: open && sidebar(this),
        overlays: this.nav.overlays(),
      },
      ui.pageStack(
        { key: open ? "library" : "setup", onBack: () => this.nav.back() },
        open ? this.#withBanner(this.nav.pages()) : this.#setup?.render(),
      ),
    );
  }

  /** The strip above the page in front, when something needs the owner. */
  #withBanner(pages: UiNode[]): Children {
    const failure = this.session.failure;
    const top = pages.at(-1);
    if (!failure || !top) return pages;
    const strip = ui.statusCard({
      key: "failure",
      name: "runtime-error",
      kind: "failed",
      title: failure,
      onClose: () => this.session.dismissFailure(),
    });
    const banner = [strip, ...(top.slots.banner ?? [])];
    return [...pages.slice(0, -1), { ...top, slots: { ...top.slots, banner } }];
  }

  /** Setup and the library replace each other as the library opens and closes. */
  #follow(): void {
    const library = this.session.library;
    if (library === this.#library && (library || this.#setup)) return;
    const wasOpen = this.#library !== undefined;
    this.#library = library;
    if (library) {
      this.#setup?.dispose();
      this.#setup = undefined;
      // A new connection starts every page again, in the place the owner was in.
      this.nav.show(wasOpen ? this.nav.place : "ask");
      return;
    }
    if (wasOpen) this.nav.close();
    this.#setup = setupScreen(this);
    this.#setup.subscribe(this.runtime.invalidate);
  }

  #command(command: string): void {
    switch (command) {
      case "newConversation":
        return this.show("ask");
      case "find":
        return this.show("search");
      case "tellOmnesis":
        return this.show("notes");
      case "settings":
        return this.show("settings");
      case "back":
        return this.nav.back();
      case "quit":
        return this.run(this.call("quit", {}));
    }
  }
}
