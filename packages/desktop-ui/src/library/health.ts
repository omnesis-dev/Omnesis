// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../runtime/model.js";
import { isAbort, type LibraryApi } from "./api.js";

const notice = z.looseObject({
  kind: z.string(),
  severity: z.string(),
  title: z.string(),
  detail: z.string().nullish(),
  steps: z.array(z.string()).nullish(),
});
export type HealthNotice = z.infer<typeof notice>;

const report = z.looseObject({
  sourceId: z.string(),
  deviceId: z.string().nullish(),
  state: z.string(),
  lastSyncAt: z.string().nullish(),
  progress: z
    .looseObject({
      total: z.number().nullish(),
      processed: z.number().nullish(),
      percentComplete: z.number().nullish(),
      message: z.string().nullish(),
      phase: z.string().nullish(),
    })
    .nullish(),
  notices: z.array(notice).nullish(),
  errorMessage: z.string().nullish(),
  erroredAt: z.string().nullish(),
  remediation: z
    .looseObject({
      summary: z.string(),
      steps: z.array(z.string()).catch([]),
      actions: z.array(z.unknown()).nullish(),
      access: z.looseObject({ status: z.string() }).nullish(),
      executable: z.string().nullish(),
      restartRequired: z.boolean().nullish(),
    })
    .nullish(),
  unitName: z.string().nullish(),
  /** The provider's account that signs in, for the sources that share one sign-in. */
  providerId: z.string().nullish(),
});
export type MemberHealth = z.infer<typeof report>;

export const sourceHealth = report.extend({ members: z.array(report).nullish() });
export type SourceHealth = z.infer<typeof sourceHealth>;

const HEALTH_MS = 15_000;
/** How soon the very first question is asked again: a library that just opened may need a moment. */
const FIRST_RETRY_MS = 3000;
const COUNTS_MS = 15_000;

/**
 * How collection of each source is going, for the pages and for the tray. A page that shows it
 * live refreshes it more often while it is open.
 */
export class HealthMonitor extends Model {
  #reports: ReadonlyMap<string, SourceHealth> | undefined;
  readonly #api: LibraryApi;
  /** Questions in a row that went unanswered. */
  #failures = 0;
  #refreshing: Promise<void> | undefined;

  constructor(api: LibraryApi) {
    super();
    this.#api = api;
  }

  start(): void {
    this.every(HEALTH_MS, () => this.refresh());
  }

  /** False until the first answer: a page then shows no state instead of a wrong one. */
  get loaded(): boolean {
    return this.#reports !== undefined;
  }

  /** The last question went unanswered, so the reports may be out of date. */
  get failed(): boolean {
    return this.#failures > 0;
  }

  /** The library does not answer, which one failure before its first answer does not prove. */
  get unanswered(): boolean {
    return this.#failures > (this.loaded ? 0 : 1);
  }

  get(sourceId: string): SourceHealth | undefined {
    return this.#reports?.get(sourceId);
  }

  refresh(): Promise<void> {
    return (this.#refreshing ??= this.#read().finally(() => (this.#refreshing = undefined)));
  }

  async #read(): Promise<void> {
    try {
      const { items } = await this.#api.json(
        "GET",
        "/admin/sync/status",
        z.object({ items: z.array(z.unknown()) }),
      );
      if (this.disposed) return;
      this.#reports = new Map(
        items.flatMap((item) => {
          const read = sourceHealth.safeParse(item);
          return read.success ? [[read.data.sourceId, read.data] as const] : [];
        }),
      );
      this.#failures = 0;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#failures += 1;
      if (!this.loaded && this.#failures === 1) {
        const retry = setTimeout(() => void this.refresh(), FIRST_RETRY_MS);
        this.own(() => clearTimeout(retry));
      }
    }
    this.changed();
  }
}

const counted = z.record(z.string(), z.number()).nullish().catch(null);
const statusCounts = z.looseObject({
  documents: z
    .looseObject({ total: z.number().nullish(), bySource: counted, unitCountBySource: counted })
    .nullish(),
  analyticsCountByType: counted,
  latestActivityBySource: z
    .record(z.string(), z.looseObject({ latestActivityAt: z.string().nullish() }))
    .nullish()
    .catch(null),
});
const indexCounts = z.looseObject({
  enabled: z.boolean().nullish(),
  bySource: z
    .record(z.string(), z.looseObject({ percentIndexed: z.number().nullish() }))
    .nullish()
    .catch(null),
});

/** What each source has brought into the library so far. */
export class CountsMonitor extends Model {
  #status: z.infer<typeof statusCounts> | undefined;
  #index: z.infer<typeof indexCounts> | undefined;
  readonly #api: LibraryApi;

  constructor(api: LibraryApi) {
    super();
    this.#api = api;
    this.every(COUNTS_MS, () => this.#refresh());
  }

  get loaded(): boolean {
    return this.#status !== undefined;
  }

  /** Every document in the library, whatever its source counts in. */
  get documents(): number | undefined {
    return this.#status?.documents?.total ?? undefined;
  }

  /** In the unit the source counts in, when it says which of its records are the items. */
  items(source: { id: string; type: string }, primaryCount?: string | null): number | undefined {
    if (!this.#status) return undefined;
    const documents = this.#status.documents?.bySource?.[source.id] ?? 0;
    const units = this.#status.documents?.unitCountBySource?.[source.id];
    const analytics = this.#status.analyticsCountByType?.[source.type] ?? 0;
    if (primaryCount === "documents") return documents;
    if (primaryCount === "analytics") return analytics;
    if (units && units !== documents) return units;
    return analytics > 0 ? analytics : documents;
  }

  latest(sourceId: string): string | undefined {
    return this.#status?.latestActivityBySource?.[sourceId]?.latestActivityAt ?? undefined;
  }

  /** The searchable share, from 0 to 100. */
  indexed(sourceId: string): number | undefined {
    if (this.#index?.enabled !== true) return undefined;
    return this.#index.bySource?.[sourceId]?.percentIndexed ?? undefined;
  }

  async #refresh(): Promise<void> {
    const [status, index] = await Promise.allSettled([
      this.#api.json("GET", "/status", statusCounts),
      this.#api.json("GET", "/index/stats", indexCounts),
    ]);
    if (this.disposed) return;
    if (status.status === "fulfilled") this.#status = status.value;
    if (index.status === "fulfilled") this.#index = index.value;
    this.changed();
  }
}
