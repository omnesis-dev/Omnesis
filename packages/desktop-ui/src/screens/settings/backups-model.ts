// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, pathPart } from "../../library/api.js";
import { withPasskey } from "../../library/step-up.js";
import { Model } from "../../runtime/model.js";
import { passkeyPrompt } from "../passkey.js";
import { saveDownload } from "./save-download.js";
import { paced, type Work } from "./shared.js";
import type { App } from "../../app/app.js";

const artifact = z.looseObject({
  id: z.string(),
  kind: z.string(),
  createdAt: z.union([z.string(), z.number()]).nullish(),
  bytes: z.number(),
  encrypted: z.boolean(),
  protection: z.string().nullish(),
  format: z.string().nullish(),
});
export type Artifact = z.infer<typeof artifact>;

const generation = z.looseObject({
  running: z.boolean(),
  lastResult: z.looseObject({ ok: z.boolean(), exportId: z.string().nullish() }).nullish(),
});
type Generation = z.infer<typeof generation>;

const RUNNING_MS = 2_000;
const IDLE_MS = 60_000;

export type ExportFormat = "json" | "csv";

export interface Copy {
  readonly artifact: Artifact;
  readonly bytes: number;
}

/** When it was made, or undefined when the library gives no usable date. */
export function madeAt({ createdAt }: Artifact): Date | undefined {
  const date = new Date(createdAt ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Whether anyone holding the file could read some of it. */
export const isReadable = ({ encrypted, protection }: Artifact): boolean =>
  !encrypted || protection !== "encrypted-payloads";

/** Whether the library described the file well enough to ask for it. */
export const canSave = ({ id, bytes }: Artifact): boolean =>
  /^[0-9a-f]{64}$/.test(id) && Number.isSafeInteger(bytes) && bytes > 0;

/** The backups and exports the library keeps, making new ones, and saving copies of them here. */
export class Backups extends Model {
  readonly #app: App;
  #artifacts: readonly Artifact[] | undefined;
  #backup: Generation | undefined;
  #export: Generation | undefined;
  #failed = false;
  #reads = 0;
  #copy: Copy | undefined;
  #saved: string | undefined;
  #stop: AbortController | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(() => this.#stop?.abort());
    this.every(
      1000,
      paced(
        () => (this.backingUp || this.exporting ? RUNNING_MS : IDLE_MS),
        () => this.load(),
      ),
    );
  }

  /** Newest first. Undefined until they are first read. */
  get artifacts(): readonly Artifact[] | undefined {
    return this.#artifacts;
  }

  get failed(): boolean {
    return this.#failed;
  }

  get backingUp(): boolean {
    return this.#backup?.running === true;
  }

  get backupFailed(): boolean {
    return this.#backup?.lastResult?.ok === false;
  }

  get exporting(): boolean {
    return this.#export?.running === true;
  }

  get exportFailed(): boolean {
    return this.#export?.lastResult?.ok === false;
  }

  /** The export that finished last. */
  get exported(): string | undefined {
    const result = this.#export?.lastResult;
    return result?.ok ? (result.exportId ?? undefined) : undefined;
  }

  /** The copy being written now. */
  get copy(): Copy | undefined {
    return this.#copy;
  }

  /** Where the last copy went. */
  get saved(): string | undefined {
    return this.#saved;
  }

  async load(): Promise<void> {
    const read = ++this.#reads;
    const { api } = this.#app.library;
    try {
      const [backup, exported] = await Promise.all([
        api.json("GET", "/admin/backup/status", generation),
        api.json("GET", "/admin/export/status", generation),
      ]);
      // The library lists a file before it reports that it finished, so the list is read last.
      const { items } = await api.json(
        "GET",
        "/admin/artifacts",
        z.object({ items: z.array(artifact) }),
      );
      if (this.disposed || read !== this.#reads) return;
      const time = (item: Artifact): number => madeAt(item)?.getTime() ?? 0;
      this.#artifacts = items.toSorted((a, b) => time(b) - time(a));
      this.#backup = backup;
      this.#export = exported;
      this.#failed = false;
    } catch (error) {
      if (this.disposed || read !== this.#reads || isAbort(error)) return;
      this.#failed = true;
    }
    this.changed();
  }

  async backUp(): Promise<void> {
    await this.#app.library.api.send("POST", "/admin/backup", { body: {} });
    this.#reads++;
    this.#backup = { running: true };
    this.changed();
    await this.load();
  }

  /** Resolves to the id of the export that started. */
  async export(format: ExportFormat): Promise<string | undefined> {
    const started = await this.#app.library.api.json(
      "POST",
      "/admin/export",
      z.looseObject({ exportId: z.string().nullish() }),
      { body: { format } },
    );
    this.#reads++;
    this.#export = { running: true };
    this.changed();
    await this.load();
    return started.exportId ?? undefined;
  }

  /** Asks where to keep a copy and writes it there. */
  async save(item: Artifact, readable: boolean, work: Work): Promise<void> {
    if (this.#copy || !canSave(item)) return;
    const [destination] = await this.#app.call("saveFile", {
      title: readable ? "Save a readable copy" : "Save a copy",
      suggestedName: `Omnesis-${item.kind === "backup" ? "backup" : "export"}-${item.id.slice(0, 12)}${readable ? "-readable" : ""}.tar`,
    });
    if (!destination || this.disposed || this.#copy) return;
    const stop = new AbortController();
    this.#stop = stop;
    this.#saved = undefined;
    this.#copy = { artifact: item, bytes: 0 };
    this.changed();
    let shown = 0;
    const finished = await work.run(
      "copy",
      "The copy wasn’t saved. Check the free space where you saved it and try again.",
      async () => {
        const response = await this.#open(item, readable, stop.signal);
        await saveDownload(response, destination, stop.signal, (bytes) => {
          this.#copy = { artifact: item, bytes };
          if (Date.now() - shown < 250) return;
          shown = Date.now();
          this.changed();
        });
      },
    );
    this.#copy = undefined;
    this.#stop = undefined;
    if (finished) this.#saved = destination;
    this.changed();
  }

  stopSaving(): void {
    this.#stop?.abort();
  }

  #open(item: Artifact, readable: boolean, signal: AbortSignal) {
    const { api } = this.#app.library;
    if (!readable)
      return api.download(`/admin/artifacts/${pathPart(item.id)}/download`, { signal });
    const change = {
      method: "POST",
      path: `/admin/artifacts/${pathPart(item.id)}/readable-download`,
      body: { acknowledgeUnencryptedCopy: true },
    };
    return withPasskey(api, change, passkeyPrompt(this.#app), (headers) =>
      api.open(change.method, change.path, "*/*", { body: change.body, headers, signal }),
    );
  }
}
