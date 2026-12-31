// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { keepsLibraryHere, libraryComputer, Panel, unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";

const config = z.looseObject({
  config: z.looseObject({
    gateway: z
      .looseObject({
        memoryLimitMb: z.number().nullish(),
        analyticsMemoryLimitMb: z.number().nullish(),
      })
      .nullish(),
  }),
});
const vitals = z.looseObject({
  memory: z.looseObject({ current: z.looseObject({ rssBytes: z.number() }).nullish() }),
});

const SMALLEST_MB = 256;
const LARGEST_MB = 1_048_576;

type LimitKey = "memoryLimitMb" | "analyticsMemoryLimitMb";
/** What each limit is, as typed; undefined lets Omnesis decide. */
type Limits = Readonly<Record<LimitKey, string | undefined>>;

const limitRows: readonly {
  key: LimitKey;
  name: string;
  title: string;
  detail: string;
  start: string;
}[] = [
  {
    key: "memoryLimitMb",
    name: "memory-library",
    title: "Library",
    detail: "Searching, answering and keeping your information.",
    start: "2048",
  },
  {
    key: "analyticsMemoryLimitMb",
    name: "memory-charts",
    title: "Charts and numbers",
    detail: "Health, activity and other measurements.",
    start: "512",
  },
];

/** A limit in MB, null for automatic, or undefined when the text is not one. */
function megabytes(text: string | undefined): number | null | undefined {
  if (text === undefined) return null;
  const value = Number(text.trim());
  return Number.isInteger(value) && value >= SMALLEST_MB && value <= LARGEST_MB ? value : undefined;
}

/** How much memory the library uses, and how much it may. */
export class PerformancePanel extends Panel {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #used: number | undefined;
  #usageFailed = false;
  #saved: Limits | undefined;
  #limits: Limits | undefined;
  #limitsFailed = false;
  /** New limits are saved and the library still runs with the old ones. */
  #waiting = false;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.session.subscribe(() => this.changed()));
    this.every(10_000, async () => {
      await this.#measure();
      if (!this.#limits) await this.#loadLimits();
    });
  }

  async #measure(): Promise<void> {
    try {
      const { memory } = await this.#app.library.api.json(
        "GET",
        "/admin/process-vitals?window=10",
        vitals,
      );
      this.#used = memory.current?.rssBytes;
      this.#usageFailed = this.#used === undefined;
    } catch {
      this.#usageFailed = true;
    }
    this.changed();
  }

  async #loadLimits(): Promise<void> {
    try {
      const { gateway } = (await this.#app.library.api.json("GET", "/admin/config", config)).config;
      const text = (value: number | null | undefined) =>
        typeof value === "number" ? String(value) : undefined;
      this.#saved = {
        memoryLimitMb: text(gateway?.memoryLimitMb),
        analyticsMemoryLimitMb: text(gateway?.analyticsMemoryLimitMb),
      };
      this.#limits = this.#saved;
      this.#limitsFailed = false;
    } catch {
      this.#limitsFailed = true;
    }
    this.changed();
  }

  render(): Children {
    return [
      this.#work.card(),
      this.#usage(),
      this.#limits
        ? this.#limitGroup(this.#limits)
        : this.#limitsFailed
          ? unavailable(
              "memory-limits-unavailable",
              "The memory limits aren’t available right now.",
            )
          : ui.skeleton({ shape: "rows", count: 2 }),
      this.#restart(),
    ];
  }

  #usage(): UiNode {
    const { formats } = this.#app;
    const place = libraryComputer(this.#app);
    if (this.#used === undefined) {
      return this.#usageFailed
        ? unavailable("memory-usage", "Memory use isn’t available right now.")
        : ui.statusCard({
            name: "memory-usage",
            kind: "working",
            title: "Measuring memory use…",
          });
    }
    return ui.statusCard({
      name: "memory-usage",
      kind: "ready",
      title: `Your library is using ${formats.binaryBytes(this.#used)}`,
      message: `Measured on ${place}.`,
    });
  }

  #limitGroup(limits: Limits): UiNode {
    const values = limitRows.map(({ key }) => megabytes(limits[key]));
    const changed = limitRows.some(({ key }) => limits[key] !== this.#saved?.[key]);
    const valid = values.every((value) => value !== undefined);
    const busy = this.#work.is("save");
    return ui.group(
      {
        title: "Memory limits",
        description: `Omnesis sets what suits ${libraryComputer(this.#app)}. A lower limit can slow down searches and charts; with none, Omnesis manages memory by itself. AI models there use memory separately.`,
      },
      limitRows.map(({ key, name, title, detail, start }) => {
        const text = limits[key];
        const change = (value: string | undefined): void => {
          this.#limits = { ...limits, [key]: value };
          this.changed();
        };
        return [
          ui.row({
            key: name,
            title,
            subtitle: detail,
            disabled: busy,
            trailing: ui.tabs({
              name,
              style: "segments",
              selected: text === undefined ? "automatic" : "custom",
              items: [
                { id: "automatic", title: "Automatic" },
                { id: "custom", title: "Custom" },
              ],
              onSelect: (choice) => {
                const custom = choice === "custom";
                if (custom === (text !== undefined)) return;
                change(custom ? (this.#saved?.[key] ?? start) : undefined);
              },
            }),
          }),
          text !== undefined &&
            ui.textRow({
              name: `${name}-size`,
              label: "Largest size, in MB",
              input: "number",
              value: text,
              disabled: busy,
              ...(megabytes(text) === undefined
                ? { error: `Enter a whole number of at least ${SMALLEST_MB}.` }
                : {}),
              onChange: change,
            }),
        ];
      }),
      ui.stack(
        { direction: "horizontal" },
        ui.button({
          name: "memory-save",
          title: "Save Limits",
          ...(changed ? { style: "suggested" as const } : {}),
          busy,
          disabled: !changed || !valid,
          onActivate: () => void this.#save(limits),
        }),
      ),
    );
  }

  #restart(): UiNode | undefined {
    if (!this.#waiting) return undefined;
    if (!keepsLibraryHere(this.#app)) {
      return ui.statusCard({
        name: "memory-restart-elsewhere",
        kind: "attention",
        title: `Restart Omnesis on ${libraryComputer(this.#app)}`,
        message: "The new limits take effect when your library starts again there.",
      });
    }
    const { session } = this.#app;
    const restarting = session.running === "restart";
    return ui.statusCard({
      name: "memory-restart-needed",
      kind: restarting ? "working" : "attention",
      title: restarting ? "Restarting your library…" : "Restart to use the new limits",
      message: restarting ? undefined : "They take effect when your library starts again.",
      actions:
        !restarting &&
        ui.button({
          name: "memory-restart",
          title: "Restart…",
          style: "suggested",
          disabled: session.busy,
          onActivate: () => void this.#restartNow(),
        }),
    });
  }

  async #save(limits: Limits): Promise<void> {
    await this.#work.run("save", "Omnesis couldn’t save the limits. Try again.", async () => {
      await this.#app.library.api.send("PATCH", "/admin/config", {
        body: {
          gateway: {
            memoryLimitMb: megabytes(limits.memoryLimitMb),
            analyticsMemoryLimitMb: megabytes(limits.analyticsMemoryLimitMb),
          },
        },
      });
      this.#saved = limits;
      this.#waiting = true;
    });
  }

  async #restartNow(): Promise<void> {
    const { nav, session } = this.#app;
    const agreed = await nav.confirm({
      name: "memory-restart-confirm",
      title: "Restart your library now?",
      message:
        "Search, answers and collection pause for a moment. Your other devices reconnect by themselves.",
      action: "Restart",
    });
    if (!agreed) return;
    await this.#work.run("restart", "Your library didn’t restart. Try again.", async () => {
      session.accept(await session.request("restart"));
      this.#waiting = false;
      this.#app.run(
        this.#app.call("toast", { text: "Your library restarted with the new limits." }),
      );
    });
  }
}
