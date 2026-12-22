// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, LibraryRefusal, pathPart } from "../../library/api.js";
import { OwnerError, plainFailure } from "../../library/failure.js";
import { Model } from "../../runtime/model.js";
import { deviceInSentence, deviceName, sourceName } from "./identity.js";
import { sourcePolicy, type SourcePolicy } from "./policy.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";
import type { MenuItem } from "../../protocol/shapes.js";

const DONE_MS = 3_000;
const FALLBACK = "Omnesis couldn’t finish this. Check that the computer collecting it is on.";
const revision = z.object({ revision: z.string() });

interface Progress {
  readonly label: string;
  readonly busy: boolean;
}

interface Work {
  readonly source: SourceRow;
  readonly working: string;
  readonly done: string;
  readonly failure: string;
  readonly run: (source: SourceRow, policy: SourcePolicy) => Promise<unknown>;
}

export const policyOf = (app: App, source: SourceRow): SourcePolicy =>
  sourcePolicy(source, app.library.devices ?? []);

/** Changes to a source from its row or its page, each saying what it is doing beside the source. */
export class SourceActions extends Model {
  readonly #app: App;
  readonly #progress = new Map<string, Progress>();
  readonly #failures = new Map<string, { title: string; message: string }>();
  readonly #timers = new Set<NodeJS.Timeout>();

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(() => this.#timers.forEach((timer) => clearTimeout(timer)));
  }

  progress(id: string): Progress | undefined {
    return this.#progress.get(id);
  }

  get failures(): readonly { id: string; title: string; message: string }[] {
    return [...this.#failures].map(([id, failure]) => ({ id, ...failure }));
  }

  dismiss(id: string): void {
    this.#failures.delete(id);
    this.changed();
  }

  sync(source: SourceRow): void {
    void this.#perform({
      source,
      working: "Collecting…",
      done: "Collection started",
      failure: `Couldn’t collect ${this.#name(source)} now`,
      run: async ({ id }, policy) => {
        if (!policy.canSync) throw new OwnerError(this.#noComputer(source));
        await this.#send("POST", `/admin/sources/${pathPart(id)}/sync`);
      },
    });
  }

  setEnabled(source: SourceRow, enabled: boolean): void {
    void this.#perform({
      source,
      working: enabled ? "Resuming…" : "Pausing…",
      done: enabled ? "Resumed" : "Paused",
      failure: `Couldn’t ${enabled ? "resume" : "pause"} ${this.#name(source)}`,
      run: async ({ id }, policy) => {
        if (enabled && !policy.canResume) throw new OwnerError(this.#noComputer(source));
        await this.#send("PATCH", `/admin/sources/${pathPart(id)}`, { enabled });
      },
    });
  }

  join(source: SourceRow, deviceId: string): void {
    void this.#perform({
      source,
      working: "Adding computer…",
      done: "Computer added",
      failure: `Couldn’t add a computer to ${this.#name(source)}`,
      run: ({ id }) => this.#send("POST", `/admin/sources/${pathPart(id)}/members`, { deviceId }),
    });
  }

  /** Resolves to whether that device no longer collects it. */
  async detach(source: SourceRow, deviceId: string): Promise<boolean> {
    const app = this.#app;
    const agreed = await app.nav.confirm({
      name: "source-detach",
      title: `Stop collecting ${this.#name(source)} on ${deviceInSentence(app, deviceId)}?`,
      message:
        source.multiDeviceMode === "partitioned"
          ? "What this computer contributed is deleted. The other computers keep collecting. Your originals are not touched."
          : "What it already collected stays in your library. The other computers keep collecting.",
      action: "Stop collecting there",
      destructive: true,
    });
    if (!agreed) return false;
    return this.#perform({
      source,
      working: "Stopping…",
      done: "Stopped there",
      failure: `Couldn’t stop collecting ${this.#name(source)} there`,
      run: ({ id }) =>
        this.#send("DELETE", `/admin/sources/${pathPart(id)}/members/${pathPart(deviceId)}`),
    });
  }

  async readAgain(source: SourceRow, deviceId?: string): Promise<void> {
    const app = this.#app;
    const name = this.#name(source);
    const startsOver = policyOf(app, source).startsOver;
    const where = deviceId === undefined ? "" : ` on ${deviceInSentence(app, deviceId)}`;
    const choice = await app.nav.alert(
      `Read ${name} again${where}?`,
      startsOver
        ? `Updating keeps everything, and search keeps working. Starting over deletes what Omnesis collected from ${name}${where}, then imports it again.`
        : `Omnesis reads ${name} again and updates what it already has. Nothing is deleted.`,
      [
        { id: "cancel", title: "Cancel", style: "cancel" },
        ...(startsOver
          ? [
              {
                id: "from-scratch",
                title: "Delete and start over",
                style: "destructive",
              } as const,
            ]
          : []),
        { id: "in-place", title: "Update what’s here", style: "suggested" },
      ],
      "source-read-again",
    );
    if (choice !== "in-place" && choice !== "from-scratch") return;
    await this.#perform({
      source,
      working: choice === "in-place" ? "Starting…" : "Starting over…",
      done: "Reading again",
      failure: `Couldn’t read ${name} again`,
      run: ({ id }) =>
        this.#send("POST", `/admin/sources/${pathPart(id)}/resync`, {
          mode: choice,
          ...(deviceId === undefined ? {} : { deviceId }),
        }),
    });
  }

  /** Resolves to whether the source is being removed. */
  async remove(source: SourceRow): Promise<boolean> {
    const name = this.#name(source);
    const agreed = await this.#app.nav.confirm({
      name: "source-remove",
      title: `Remove ${name}?`,
      message:
        "Omnesis stops collecting it and deletes what it collected, on every computer. Your original accounts and files are not touched.",
      action: "Remove",
      destructive: true,
    });
    if (!agreed) return false;
    return this.#perform({
      source,
      working: "Removing…",
      done: "Removing",
      failure: `Couldn’t remove ${name}`,
      run: async ({ id }) => {
        const path = `/admin/sources/${pathPart(id)}`;
        const { api } = this.#app.library;
        const current = await api.json("GET", path, revision);
        try {
          await api.send("DELETE", path, { headers: { "if-match": `"${current.revision}"` } });
        } catch (error) {
          // The answer can get lost after the library accepted the removal.
          await this.#app.library.refresh();
          if (this.#app.library.sources?.some((row) => row.id === id) !== false) throw error;
        }
      },
    });
  }

  #name(source: SourceRow): string {
    return sourceName(this.#app, source);
  }

  #noComputer(source: SourceRow): string {
    const id = policyOf(this.#app, source).members[0];
    return id === undefined
      ? "Choose a computer to collect it before trying again."
      : `Reconnect ${deviceName(this.#app, id, source)} before collecting from this source.`;
  }

  #send(method: string, path: string, body?: unknown): Promise<void> {
    return this.#app.library.api.send(method, path, body === undefined ? {} : { body });
  }

  async #perform(work: Work): Promise<boolean> {
    const { id } = work.source;
    if (this.#progress.get(id)?.busy) return false;
    const { library } = this.#app;
    this.#failures.delete(id);
    this.#show(id, { label: work.working, busy: true });
    try {
      await library.refresh();
      const current = library.sources?.find((row) => row.id === id);
      if (!current) throw new OwnerError("This source has been removed.");
      await work.run(current, policyOf(this.#app, current));
      await library.refresh();
    } catch (error) {
      if (isAbort(error) || this.disposed) return false;
      this.#show(id, undefined);
      const message =
        error instanceof LibraryRefusal && error.code === "SETTINGS_CHANGED"
          ? "The source changed in the meantime. Try again."
          : plainFailure(error, FALLBACK);
      this.#failures.set(id, { title: work.failure, message });
      this.changed();
      return false;
    }
    if (this.disposed) return true;
    const done: Progress = { label: work.done, busy: false };
    this.#show(id, done);
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      if (this.#progress.get(id) === done) this.#show(id, undefined);
    }, DONE_MS);
    this.#timers.add(timer);
    return true;
  }

  #show(id: string, progress: Progress | undefined): void {
    if (progress) this.#progress.set(id, progress);
    else this.#progress.delete(id);
    if (!this.disposed) this.changed();
  }
}

/** The commands of a source, for the menu of its row. */
export function sourceMenu(app: App, source: SourceRow): MenuItem[] {
  const policy = policyOf(app, source);
  const history = app.library.catalog.descriptor(source.type)?.historyImport;
  const items: (MenuItem | false | undefined)[] = [
    policy.pulled &&
      source.enabled && {
        id: "sync",
        title: "Collect now",
        symbol: "refresh",
        disabled: !policy.canSync,
      },
    !policy.historical &&
      (source.enabled
        ? { id: "pause", title: "Pause", symbol: "pause" }
        : { id: "resume", title: "Resume", symbol: "play", disabled: !policy.canResume }),
    ...policy.joinable.map((id) => ({
      id: `join:${id}`,
      title: `Also collect on ${deviceInSentence(app, id)}`,
      symbol: "add" as const,
    })),
    ...policy.detachable.map((id) => ({
      id: `detach:${id}`,
      title: `Stop collecting on ${deviceInSentence(app, id)}…`,
      symbol: "disconnect" as const,
    })),
    policy.canReadAgain && {
      id: "read-again",
      title: "Read everything again…",
      symbol: "history",
    },
    history != null &&
      !policy.historical && { id: "history", title: `${history.label}…`, symbol: "download" },
    { id: "remove", title: "Remove…", symbol: "delete", destructive: true, sectionStart: true },
  ];
  return items.filter((item): item is MenuItem => Boolean(item));
}
