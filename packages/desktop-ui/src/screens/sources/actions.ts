// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, LibraryRefusal, pathPart } from "../../library/api.js";
import { OwnerError, plainFailure } from "../../app/plain-failure.js";
import { Model } from "../../runtime/model.js";
import { collectorInSentence, hereOrThere, sourceName } from "./identity.js";
import { askWhatToRead, contentsOf, type Content, type Reading } from "./read-again.js";
import { sourcePolicy, type SourcePolicy } from "./policy.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";

const DONE_MS = 3_000;
const FALLBACK = "Omnesis couldn’t finish this. Check that the computer collecting it is on.";
const revision = z.object({ revision: z.string() });

export type WaitingDecision = "keep-waiting" | "stop-waiting";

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
  readonly #failures = new Map<string, { work: Work; message: string }>();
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
    return [...this.#failures].map(([id, { work, message }]) => ({
      id,
      title: work.failure,
      message,
    }));
  }

  /** Does again what failed, which the owner already agreed to. */
  retry(id: string): void {
    const failure = this.#failures.get(id);
    if (failure) void this.#perform(failure.work);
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

  /** Whether to go on waiting for a device that went quiet. */
  decideWaiting(source: SourceRow, deviceId: string, decision: WaitingDecision): void {
    const { library } = this.#app;
    void this.#perform({
      source,
      working: "Saving…",
      done: "Saved",
      failure: `Couldn’t change whether Omnesis waits for ${collectorInSentence(this.#app, deviceId, source)}`,
      run: async ({ id }) => {
        const path = `/admin/sources/${pathPart(id)}/devices/${pathPart(deviceId)}/waiting`;
        await this.#send("POST", path, { decision });
        await library.health.refresh();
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
    const where = hereOrThere(app, deviceId);
    const others =
      policyOf(app, source).members.length > 2
        ? "The other computers keep"
        : "The other computer keeps";
    const agreed = await app.nav.confirm({
      name: "source-detach",
      title: `Stop collecting ${this.#name(source)} on ${collectorInSentence(app, deviceId, source)}?`,
      message:
        source.multiDeviceMode === "partitioned"
          ? `What it contributed is deleted. ${others} collecting. Your originals are not touched.`
          : `What it already collected stays in your library. ${others} collecting.`,
      action: where === "here" ? "Stop Collecting Here" : "Stop Collecting There",
      destructive: true,
    });
    if (!agreed) return false;
    return this.#perform({
      source,
      working: "Stopping…",
      done: `Stopped ${where}`,
      failure: `Couldn’t stop collecting ${this.#name(source)} ${where}`,
      run: ({ id }) =>
        this.#send("DELETE", `/admin/sources/${pathPart(id)}/members/${pathPart(deviceId)}`),
    });
  }

  /** Reads only the pictures or the PDFs of a source again, after an attempt that stopped early. */
  readContent(source: SourceRow, content: Content): Promise<void> {
    return this.#read(source, this.#name(source), { mode: "in-place", content }, undefined);
  }

  /** Stops reading only the pictures or the PDFs. What it already brought stays. */
  async stopReading(source: SourceRow, content: Content): Promise<void> {
    await this.#perform({
      source,
      working: "Stopping…",
      done: "Stopped",
      failure: `Couldn’t stop reading ${this.#name(source)}`,
      run: ({ id }) =>
        this.#send("POST", `/admin/sources/${pathPart(id)}/content-passes/${content}/cancel`),
    });
  }

  async readAgain({ id }: SourceRow, deviceId?: string): Promise<void> {
    if (this.#progress.get(id)?.busy) return;
    const app = this.#app;
    const page = app.nav.top;
    // Lab settings can change on another computer between two polls. Ask what this
    // source can read now before offering the owner a choice.
    this.#show(id, { label: "Checking…", busy: true });
    await app.library.refresh();
    this.#show(id, undefined);
    if (this.disposed || app.nav.top !== page) return;
    if (app.library.failure) throw new OwnerError(app.library.failure);
    const source = app.library.sources?.find((row) => row.id === id);
    if (!source) return;
    const policy = policyOf(app, source);
    const alone = deviceId !== undefined;
    if (!policy.canReadAgain) return;
    if (alone && !(policy.readsAgainAlone && policy.members.includes(deviceId))) return;
    // Computers that share what they collect have nothing of their own to delete or to read by kind.
    const whole = !alone || policy.keepsItsOwn;
    const startsOver = policy.startsOver && whole;
    const name = this.#name(source);
    const where = deviceId === undefined ? "" : ` on ${collectorInSentence(app, deviceId, source)}`;
    const contents = whole ? contentsOf(source) : [];
    if (contents.length > 0) {
      const answer = await askWhatToRead(app, { name, where, startsOver, contents });
      if (answer) await this.#read(source, name, answer, deviceId);
      return;
    }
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
                title: "Delete and Start Over",
                style: "destructive",
              } as const,
            ]
          : []),
        { id: "in-place", title: "Update What’s Here", style: "suggested" },
      ],
      "source-read-again",
    );
    if (choice !== "in-place" && choice !== "from-scratch") return;
    await this.#read(source, name, { mode: choice }, deviceId);
  }

  async #read(
    source: SourceRow,
    name: string,
    reading: Reading,
    deviceId: string | undefined,
  ): Promise<void> {
    await this.#perform({
      source,
      working: reading.mode === "in-place" ? "Starting…" : "Starting over…",
      done: "Reading again",
      failure: `Couldn’t read ${name} again`,
      run: ({ id }) =>
        this.#send("POST", `/admin/sources/${pathPart(id)}/resync`, {
          ...reading,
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
      : `Reconnect ${collectorInSentence(this.#app, id, source)} before collecting from this source.`;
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
      this.#failures.set(id, { work, message });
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
