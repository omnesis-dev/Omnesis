// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Model } from "../../runtime/model.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { paced } from "./shared.js";
import type { App } from "../../app/app.js";
import type { StatusKind } from "../../protocol/shapes.js";

const FEATURE = "modelPending";
const WORKING_MS = 3000;
const IDLE_MS = 30_000;

const states = ["off", "idle", "working", "paused"] as const;

/** One and several of what a model works through. */
const units: ReadonlyMap<string | null | undefined, readonly [string, string]> = new Map([
  ["document", ["document", "documents"]],
  ["picture", ["picture", "pictures"]],
  ["recording", ["recording", "recordings"]],
  ["file", ["file", "files"]],
]);
const ANYTHING = ["item", "items"] as const;

const roleWork = z
  .looseObject({
    role: z.string(),
    /** `off` while no model is chosen; `paused` while the chosen one cannot run. */
    state: z.string(),
    pending: z.number().int().nonnegative(),
    unit: z.string().nullish().catch(null),
    /** Absent when the library cannot tell how much there is in all. */
    total: z.number().positive().nullish().catch(null),
  })
  .transform(({ role, state, pending, unit, total }) => {
    const known = states.find((name) => name === state) ?? "idle";
    return {
      role,
      state: pending === 0 && known !== "off" ? ("idle" as const) : known,
      pending,
      unit,
      total,
    };
  });
export type PendingWork = z.output<typeof roleWork>;

const pendingWork = z.looseObject({
  // One entry this application cannot read leaves the others.
  roles: z.array(z.unknown()).transform((entries) =>
    entries.flatMap((entry) => {
      const read = roleWork.safeParse(entry);
      return read.success ? [read.data] : [];
    }),
  ),
});

/** How much waits for each model that prepares the library, read while a page shows it. */
export class ModelPending extends Model {
  readonly #app: App;
  readonly #pages = new Set<() => boolean>();
  #roles: ReadonlyMap<string, PendingWork> = new Map();
  #reads = 0;

  constructor(app: App) {
    super();
    this.#app = app;
    let offered = this.#offered;
    this.own(
      app.library.approvals.subscribe(() => {
        if (offered === this.#offered) return;
        offered = this.#offered;
        void this.load();
      }),
    );
    this.every(
      1000,
      paced(
        () => (this.#working ? WORKING_MS : IDLE_MS),
        () => this.load(),
      ),
    );
  }

  /** What waits for the model of one role; nothing when the library does not say. */
  of(role: string): PendingWork | undefined {
    return this.#roles.get(role);
  }

  /** Keeps the numbers current while `visible` says that a page with them is in front. */
  follow(visible: () => boolean): () => void {
    this.#pages.add(visible);
    return () => void this.#pages.delete(visible);
  }

  async load(): Promise<void> {
    const read = ++this.#reads;
    if (!this.#offered) {
      if (this.#roles.size === 0) return;
      this.#roles = new Map();
      this.changed();
      return;
    }
    if (![...this.#pages].some((visible) => visible())) return;
    try {
      const { roles } = await this.#app.library.api.json(
        "GET",
        "/admin/models/pending",
        pendingWork,
      );
      if (this.disposed || read !== this.#reads) return;
      this.#roles = new Map(roles.map((work) => [work.role, work]));
      this.changed();
    } catch {
      // What was read before stays, and the next read follows on its own.
    }
  }

  get #offered(): boolean {
    return this.#app.library.approvals.features.has(FEATURE);
  }

  get #working(): boolean {
    return [...this.#roles.values()].some(({ state }) => state === "working");
  }
}

/** "1,240 documents waiting", and nothing when nothing waits. */
export function waitingLine(app: App, work: PendingWork | undefined): string | undefined {
  if (!work || work.pending === 0 || work.state === "idle") return undefined;
  const [one, many] = units.get(work.unit) ?? ANYTHING;
  const count = `${app.formats.number(work.pending)} ${work.pending === 1 ? one : many}`;
  return work.state === "off" ? `${count} waiting for a model` : `${count} waiting`;
}

/** How much is done, in words and as a bar, where the library knows how much there is in all. */
function pendingProgress(app: App, { pending, total }: PendingWork): UiNode | undefined {
  if (total == null) return undefined;
  const done = Math.max(0, total - pending);
  return ui.progress({
    name: "model-pending-progress",
    label: `${app.formats.number(done)} of ${app.formats.number(total)} done`,
    value: done / total,
  });
}

/** The same line under the reason a model cannot run. */
export function pendingText(app: App, work: PendingWork | undefined): UiNode | undefined {
  const text = waitingLine(app, work);
  return text === undefined ? undefined : ui.text({ name: "model-pending", text });
}

interface Waiting {
  readonly kind: StatusKind;
  readonly title: string;
  readonly note: string | undefined;
  readonly progress: UiNode | undefined;
}

/**
 * What waits for a chosen model, as a card says it; nothing when nothing waits. Paused work goes on
 * by itself, unless the page says what the owner must do first (`needsOwner`).
 */
export function waitingWork(
  app: App,
  work: PendingWork | undefined,
  needsOwner = false,
): Waiting | undefined {
  const title = waitingLine(app, work);
  if (!work || work.state === "off" || title === undefined) return undefined;
  const paused = work.state === "paused";
  return {
    kind: paused ? "attention" : "working",
    title,
    note: paused && !needsOwner ? "Work continues when the model is available again." : undefined,
    progress: pendingProgress(app, work),
  };
}

interface PendingOptions {
  /** What the number leaves out. */
  readonly note?: string | undefined;
  /** Whether the page says what the owner must do before the model can run. */
  readonly needsOwner?: boolean;
}

/** What waits for one model, on its own page. */
export function pendingCard(
  app: App,
  work: PendingWork | undefined,
  { note, needsOwner }: PendingOptions = {},
): UiNode | undefined {
  if (!work) return undefined;
  const name = "model-pending";
  if (work.state === "off") {
    const title = waitingLine(app, work);
    return title === undefined ? undefined : ui.statusCard({ name, kind: "off", title });
  }
  const waiting = waitingWork(app, work, needsOwner);
  const message = [waiting?.note, note].filter(Boolean).join(" ");
  return ui.statusCard(
    {
      name,
      kind: waiting?.kind ?? "ready",
      title: waiting?.title ?? "Nothing waiting",
      ...(message ? { message } : {}),
    },
    waiting?.progress,
  );
}
