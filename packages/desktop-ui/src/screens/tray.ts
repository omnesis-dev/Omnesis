// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { CollectionPause, ownSources } from "../app/collection-pause.js";
import { ui, type UiNode } from "../runtime/element.js";
import { Model } from "../runtime/model.js";
import { libraryStatus } from "./library-status.js";
import { needsAttention, sourceName } from "./sources/index.js";
import { trayModel, type TrayCommand, type TrayFacts, type TrayModel } from "./tray-model.js";
import type { App } from "../app/app.js";
import type { Library, SourceRow } from "../library/library.js";

const COUNT_MS = 60_000;
/** How many sources the library starts for one request. */
const SYNC_BATCH = 50;
const counts = z.looseObject({
  documents: z.looseObject({ total: z.number().nullish() }).nullish(),
});

/** What Omnesis shows and does from the system tray while its window may be closed. */
export class Tray extends Model {
  readonly #app: App;
  readonly #pause: CollectionPause;
  readonly #note: (line: string) => void;
  #problem: { readonly library: Library; readonly text: string } | undefined;
  #counted: { readonly library: Library; readonly items: number } | undefined;

  /** `note` hears what each choice from the menu did, free of the owner's content. */
  constructor(app: App, record: (error: unknown) => void, note: (line: string) => void = () => {}) {
    super();
    this.#app = app;
    this.#note = note;
    this.#pause = this.adopt(new CollectionPause(app.preferences, record, note));
    this.every(COUNT_MS, () => this.#count());
  }

  /** A library opened or closed. */
  libraryChanged(): void {
    void this.#count();
  }

  render(): UiNode {
    const { status, items } = this.#model();
    return ui.tray({
      key: "tray",
      name: "tray",
      tooltip: `Omnesis: ${status.label}`,
      status: { kind: status.kind },
      items,
      onActivate: () => this.#app.present(),
      onChoose: (choice) => this.#choose(choice as TrayCommand),
    });
  }

  #model(): TrayModel {
    return trayModel(this.#facts(), this.#app.words, this.#app.formats);
  }

  #facts(): TrayFacts {
    const { session } = this.#app;
    const { library, state } = session;
    const facts = {
      library: libraryStatus(this.#app),
      open: library !== undefined,
      home: state?.mode !== "joined",
      changingPause: this.#pause.working,
      problem: this.#problem?.library === library ? this.#problem?.text : undefined,
    };
    if (!library) {
      const none = { needsYou: [], syncing: [], unknown: false, synced: false, items: undefined };
      return {
        ...facts,
        ...none,
        sources: "checking" as const,
        enabled: 0,
        own: 0,
        collecting: false,
        paused: false,
      };
    }
    const sources = library.sources ?? [];
    const enabled = sources.filter((source) => source.enabled);
    const health = library.health;
    const collector = library.api.connection.collectorDeviceId;
    const named = (chosen: readonly SourceRow[]): string[] =>
      [...new Set(chosen.map((source) => sourceName(this.#app, source)))].sort();
    const inState = (...states: string[]) =>
      enabled.filter(({ id }) => states.includes(health.get(id)?.state ?? ""));
    const attention = enabled.filter(({ id }) => {
      const report = health.get(id);
      return report !== undefined && needsAttention(report);
    });
    // The tray has room to name the source that Setup only counts among its checks.
    const names = attention.length > 0 && this.#app.readiness.first?.id === "sources";
    return {
      ...facts,
      ...(names ? { library: { ...facts.library, attention: undefined } } : {}),
      needsYou: named(attention),
      syncing: named(inState("syncing")),
      unknown: health.failed || library.failure !== undefined,
      synced: enabled.length > 0 && inState("synced", "completed").length === enabled.length,
      items: this.#counted?.library === library ? this.#counted.items : undefined,
      sources: library.sources?.length ?? (library.failure === undefined ? "checking" : "failed"),
      enabled: enabled.length,
      own: ownSources(sources, collector).length,
      collecting:
        collector !== undefined &&
        enabled.some(({ deviceId, members }) => (members ?? [deviceId]).includes(collector)),
      paused: this.#pause.isPaused(state?.installationId, sources),
    };
  }

  #choose(command: TrayCommand): void {
    const app = this.#app;
    this.#note(`tray: chose ${command}`);
    switch (command) {
      case "location":
        // It only says where the library is.
        return;
      case "open":
        return app.present();
      case "status": {
        const { target } = this.#model();
        return target ? app.show(target) : undefined;
      }
      case "sources":
        return app.show("sources");
      case "ask":
        return app.show("ask");
      case "search":
        return app.show("search");
      case "tell":
        return app.show("notes");
      case "settings":
        return app.show("settings");
      case "sync":
        return app.run(this.#sync());
      case "pause":
        return app.run(this.#togglePause());
      case "quit":
        return app.run(app.call("quit", {}));
    }
  }

  async #sync(): Promise<void> {
    const { library } = this.#app.session;
    const ids = library?.sources?.filter(({ enabled }) => enabled).map(({ id }) => id) ?? [];
    if (!library) return;
    this.#report(library, undefined);
    try {
      for (let at = 0; at < ids.length; at += SYNC_BATCH) {
        const body = { sourceIds: ids.slice(at, at + SYNC_BATCH) };
        await library.api.send("POST", "/admin/sync-now", { body });
      }
    } catch (error) {
      this.#report(library, "Your sources couldn’t sync");
      throw error;
    }
    await library.health.refresh();
  }

  async #togglePause(): Promise<void> {
    const { library, state } = this.#app.session;
    const installation = state?.installationId;
    if (!library || installation === undefined) {
      this.#note(`tray: pause toggle ignored, no ${library ? "installation" : "library"}`);
      return;
    }
    this.#report(library, undefined);
    const sources = library.sources;
    const paused = this.#pause.isPaused(installation, sources ?? []);
    this.#note(
      paused
        ? "tray: pause toggle resumes"
        : `tray: pause toggle pauses${sources ? "" : ", sources not read yet"}`,
    );
    const refused = await (paused
      ? this.#pause.resume(installation, library)
      : this.#pause.pause(installation, library));
    if (refused > 0)
      this.#report(library, `Some sources couldn’t be ${paused ? "resumed" : "paused"}`);
  }

  /** Says in the menu what the last choice could not do, until the next one. */
  #report(library: Library, text: string | undefined): void {
    this.#problem = text === undefined ? undefined : { library, text };
    this.changed();
  }

  async #count(): Promise<void> {
    const { library } = this.#app.session;
    if (!library) return;
    try {
      const { documents } = await library.api.json("GET", "/status", counts);
      const items = documents?.total;
      if (this.disposed || items === null || items === undefined) return;
      this.#counted = { library, items };
      this.changed();
    } catch {
      // The menu says the library is ready without a number until the next count.
    }
  }
}
