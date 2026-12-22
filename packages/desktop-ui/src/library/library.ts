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
  archived: z.boolean().nullish(),
  lastSyncedAt: z.string().nullish(),
});
export type SourceRow = z.infer<typeof sourceRow>;

export const deviceRow = z.looseObject({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  online: z.boolean().nullish(),
  pairedAt: z.number().nullish(),
  revokedAt: z.number().nullish(),
  needsPairing: z.boolean().nullish(),
});
export type DeviceRow = z.infer<typeof deviceRow>;

const REFRESH_MS = 30_000;

/** One open library: its connection and what every page needs to know about it. */
export class Library extends Model {
  readonly api: LibraryApi;
  /** Names and icons of the sources. */
  readonly catalog: SourceCatalog;
  #sources: readonly SourceRow[] | undefined;
  #devices: readonly DeviceRow[] | undefined;
  #failure: string | undefined;
  readonly #deleted = new Set<string>();

  constructor(api: LibraryApi) {
    super();
    this.api = api;
    this.own(() => api.close());
    this.catalog = this.adopt(new SourceCatalog(api));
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

  get failure(): string | undefined {
    return this.#failure;
  }

  /** Lists drawn before the owner deleted a document leave it out at once. */
  hasDocument(id: string): boolean {
    return !this.#deleted.has(id);
  }

  forgetDocument(id: string): void {
    this.#deleted.add(id);
    this.changed();
  }

  async refresh(): Promise<void> {
    try {
      const [sources, devices] = await Promise.all([
        this.api.json("GET", "/admin/sources", z.object({ items: z.array(sourceRow) })),
        this.api.json("GET", "/admin/devices", z.object({ items: z.array(deviceRow) })),
      ]);
      this.#sources = sources.items;
      this.#devices = devices.items;
      this.#failure = undefined;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#failure = "The current sources and devices could not be checked. Omnesis keeps trying.";
    }
    this.changed();
  }
}
