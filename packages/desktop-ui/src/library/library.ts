// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { isAbort, type LibraryApi } from "./api.js";
import { SourceCatalog } from "./catalog.js";

export const sourceRow = z.looseObject({
  id: z.string(),
  type: z.string(),
  accountId: z.string(),
  account: z.object({ id: z.string(), label: z.string().nullish() }).nullish(),
  enabled: z.boolean(),
  deviceId: z.string(),
  members: z.array(z.string()).nullish(),
  multiDeviceMode: z.string().nullish(),
  config: z.record(z.string(), z.unknown()).nullish(),
  archived: z.boolean().nullish(),
  archivedDevices: z
    .array(z.looseObject({ deviceId: z.string(), name: z.string().nullish() }))
    .nullish(),
  dormantHosts: z.array(z.string()).nullish(),
  joinCandidates: z.array(z.string()).nullish(),
  pushBased: z.boolean().nullish(),
  resyncModes: z.array(z.string()).nullish(),
  hasSettings: z.boolean().nullish(),
  lastSyncedAt: z.string().nullish(),
});
export type SourceRow = z.infer<typeof sourceRow>;

export const deviceRow = z.looseObject({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  online: z.boolean().nullish(),
  lastSeenAt: z.number().nullish(),
  pairedAt: z.number().nullish(),
  revokedAt: z.number().nullish(),
  needsPairing: z.boolean().nullish(),
});
export type DeviceRow = z.infer<typeof deviceRow>;

const removal = z.looseObject({ id: z.string(), type: z.string(), accountId: z.string() });
export type SourceRemoval = z.infer<typeof removal>;

const sourceList = z.object({
  items: z.array(sourceRow),
  pendingRemovals: z.array(removal).nullish(),
});

const REFRESH_MS = 30_000;

/** One open library: its connection and what every page needs to know about it. */
export class Library extends Model {
  readonly api: LibraryApi;
  #sources: readonly SourceRow[] | undefined;
  #devices: readonly DeviceRow[] | undefined;
  #removing: readonly SourceRemoval[] = [];
  #failure: string | undefined;
  #catalog: SourceCatalog | undefined;
  #asked = 0;
  #answered = 0;

  constructor(api: LibraryApi) {
    super();
    this.api = api;
    this.own(() => api.close());
  }

  start(): void {
    this.every(REFRESH_MS, () => this.refresh());
  }

  /** Undefined until they are first read. */
  get sources(): readonly SourceRow[] | undefined {
    return this.#sources;
  }

  get devices(): readonly DeviceRow[] | undefined {
    return this.#devices;
  }

  /** Sources whose collected items are still being deleted. */
  get removing(): readonly SourceRemoval[] {
    return this.#removing;
  }

  /** The kinds of source, read when a page first needs them. */
  get catalog(): SourceCatalog {
    return (this.#catalog ??= this.adopt(new SourceCatalog(this.api)));
  }

  get failure(): string | undefined {
    return this.#failure;
  }

  async refresh(): Promise<void> {
    const turn = ++this.#asked;
    try {
      const [sources, devices] = await Promise.all([
        this.api.json("GET", "/admin/sources", sourceList),
        this.api.json("GET", "/admin/devices", z.object({ items: z.array(deviceRow) })),
      ]);
      // An answer that started before a change must not undo what a later one showed.
      if (this.disposed || turn < this.#answered) return;
      this.#answered = turn;
      this.#sources = sources.items;
      this.#removing = sources.pendingRemovals ?? [];
      this.#devices = devices.items;
      this.#failure = undefined;
    } catch (error) {
      if (isAbort(error) || this.disposed || turn < this.#answered) return;
      this.#failure = "The current sources and devices could not be checked. Omnesis keeps trying.";
    }
    this.changed();
  }
}
