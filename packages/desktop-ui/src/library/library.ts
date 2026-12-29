// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { isAbort, type LibraryApi } from "./api.js";
import { Approvals } from "./approvals.js";
import { SourceCatalog } from "./catalog.js";
import { SourceDescriptors } from "./descriptors.js";
import { HealthMonitor } from "./health.js";
import { Conversations, type Unsent } from "./conversations.js";
import { OwnerApi } from "./owner.js";
import type { LibraryConnection } from "../app/lifecycle.js";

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
    .array(
      z.looseObject({
        deviceId: z.string(),
        name: z.string().nullish(),
        kind: z.string().nullish(),
      }),
    )
    .nullish(),
  dormantHosts: z.array(z.string()).nullish(),
  joinCandidates: z.array(z.string()).nullish(),
  pushBased: z.boolean().nullish(),
  resyncModes: z.array(z.string()).nullish(),
  /** What the library can read again on its own, without the rest of the source. */
  resyncContents: z
    .array(
      z.looseObject({
        content: z.string(),
        narrow: z.boolean().nullish(),
        note: z.string().nullish(),
      }),
    )
    .nullish(),
  /** Readings of only the pictures or the PDFs, asked for or offered. */
  contentPasses: z
    .array(
      z.looseObject({
        content: z.string(),
        /** `offered`, `waiting`, `running`, `done` or `failed`. */
        state: z.string(),
        seen: z.number().default(0),
        added: z.number().default(0),
        /** Items that could not be fetched. */
        failed: z.number().default(0),
        /** Of the failed ones, how many no later reading can fetch either. */
        gone: z.number().default(0),
        /** Reading the whole source does it, which goes on to the end. */
        whole: z.boolean().nullish(),
        /** Why it stopped before the end. */
        reason: z.string().nullish(),
      }),
    )
    .nullish(),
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
  /** Null until the device has opened its connection and said what it can do. */
  protocolVersion: z.number().nullish(),
  capabilities: z.looseObject({ sourceSettings: z.boolean().nullish() }).nullish().catch(null),
});
export type DeviceRow = z.infer<typeof deviceRow>;

const removal = z.looseObject({ id: z.string(), type: z.string(), accountId: z.string() });
export type SourceRemoval = z.infer<typeof removal>;

const sourceList = z.object({
  items: z.array(sourceRow),
  pendingRemovals: z.array(removal).nullish(),
});

const REFRESH_MS = 30_000;
const UNCHECKED = "The current sources and devices could not be checked. Omnesis keeps trying.";

/** One open library: its connection and what every page needs to know about it. */
export class Library extends Model {
  readonly api: LibraryApi;
  /** Changes that only the owner's own session may make. */
  readonly owner: OwnerApi;
  /** Names and icons of the sources. */
  readonly catalog: SourceCatalog;
  /** How collection of each source is going. */
  readonly health: HealthMonitor;
  #descriptors: SourceDescriptors | undefined;
  readonly conversations: Conversations;
  /** What waits for the owner's decision. */
  readonly approvals: Approvals;
  #sources: readonly SourceRow[] | undefined;
  #devices: readonly DeviceRow[] | undefined;
  #removing: readonly SourceRemoval[] = [];
  #failure: string | undefined;
  readonly #deleted = new Set<string>();
  #asked = 0;
  #answered = 0;

  constructor(api: LibraryApi, unsent?: Unsent) {
    super();
    this.api = api;
    this.owner = new OwnerApi(api);
    this.own(() => api.close());
    this.catalog = this.adopt(new SourceCatalog(api));
    this.health = this.adopt(new HealthMonitor(api));
    this.conversations = this.adopt(new Conversations(api, unsent));
    this.approvals = this.adopt(new Approvals(api));
    // What a source can read again on its own comes and goes with it.
    this.own(this.followImageUnderstanding(() => void this.refresh()));
  }

  start(): void {
    this.every(REFRESH_MS, () => this.refresh());
    this.conversations.start();
    this.health.start();
    this.approvals.start();
  }

  /** The same library under another credential or name for this computer: every page stays open. */
  renew(connection: LibraryConnection): void {
    this.api.renew(connection);
    void this.#descriptors?.refresh();
    for (const part of [this, this.health, this.approvals, this.conversations]) void part.refresh();
    this.changed();
  }

  /** The kinds of source that can be added, read when a page first needs them. */
  get descriptors(): SourceDescriptors {
    return (this.#descriptors ??= this.#readDescriptors());
  }

  #readDescriptors(): SourceDescriptors {
    const descriptors = this.adopt(new SourceDescriptors(this.api));
    this.own(
      descriptors.subscribe(() =>
        this.catalog.declare(
          Object.fromEntries(
            (descriptors.items ?? []).map(({ id, name, icon }) => [
              id,
              {
                label: name,
                icon: icon?.imageDataUri,
                accentColor: icon?.color,
                bgColor: icon?.bgColor,
              },
            ]),
          ),
        ),
      ),
    );
    return descriptors;
  }

  /**
   * Whether the owner turned on Image Understanding in Omnesis Lab. Without it, and until the
   * library says so, nothing about the content of pictures shows anywhere.
   */
  get imageUnderstanding(): boolean {
    return this.approvals.features.imageUnderstanding;
  }

  /** Calls `follow` whenever the owner turns Image Understanding on or off. */
  followImageUnderstanding(follow: (on: boolean) => void): () => void {
    let on = this.imageUnderstanding;
    return this.approvals.subscribe(() => {
      if (on === this.imageUnderstanding) return;
      on = this.imageUnderstanding;
      follow(on);
    });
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
      this.catalog.hold(sources.items.map(({ id }) => id));
      this.#removing = sources.pendingRemovals ?? [];
      this.#devices = devices.items;
      this.#failure = undefined;
    } catch (error) {
      if (isAbort(error) || this.disposed || turn < this.#answered) return;
      this.#failure = UNCHECKED;
    }
    this.changed();
  }

  /**
   * Refreshes, and tells the owner when no answer came within `withinMs`: a request to a computer
   * that went away can hang for much longer than that. An answer that still comes takes it back.
   */
  async check(withinMs: number): Promise<void> {
    const turn = this.#asked + 1;
    const timer = setTimeout(() => {
      if (this.disposed || this.#answered >= turn) return;
      this.#failure = UNCHECKED;
      this.changed();
    }, withinMs);
    try {
      await this.refresh();
    } finally {
      clearTimeout(timer);
    }
  }
}
