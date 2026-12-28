// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Panel, Work } from "./shared.js";
import type { App } from "../../app/app.js";

const telemetry = z.looseObject({
  enabled: z.boolean(),
  acknowledged: z.boolean(),
  forcedDisabled: z.boolean(),
  runtimeAllowed: z.boolean(),
});
type Telemetry = z.infer<typeof telemetry>;

/** What Omnesis reports about this installation, and the owner's choice about it. */
export class InstallationReports extends Panel {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #telemetry: Telemetry | undefined;
  #reads = 0;
  /** The choice shown while the library saves it. */
  #reports: boolean | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.every(60_000, () => this.#loadReports());
  }

  render(): Children {
    return [this.#work.card("reports-problem"), this.#telemetry && this.#group(this.#telemetry)];
  }

  /** Only while the owner has not answered it, for pages about setting up. */
  notice(): Children {
    const status = this.#telemetry;
    return [
      this.#work.card("reports-problem"),
      status && this.#asks(status) && this.#group(status),
    ];
  }

  #asks(status: Telemetry): boolean {
    const off = !status.runtimeAllowed || status.forcedDisabled;
    return !off && status.enabled && !status.acknowledged && this.#reports === undefined;
  }

  async #loadReports(): Promise<void> {
    if (this.#work.is("reports")) return;
    const read = ++this.#reads;
    let status: Telemetry | undefined;
    try {
      status = await this.#app.library.api.json("GET", "/admin/telemetry", telemetry);
    } catch {
      // A switch must never show a guess, so it stays away until the library answers.
    }
    if (this.disposed || read !== this.#reads) return;
    this.#telemetry = status;
    this.changed();
  }

  #group(status: Telemetry): UiNode {
    const off = !status.runtimeAllowed || status.forcedDisabled;
    const title = "Installation reports";
    const explanation =
      "Omnesis counts active installations using the software version, computer type, installation method and an ID that changes monthly. Daily reports never include your library contents or questions.";
    if (this.#asks(status)) {
      return ui.group(
        { title },
        ui.card(
          { name: "reports-question", padded: true },
          ui.text({ text: explanation }),
          ui.stack(
            { direction: "horizontal", gap: "normal" },
            ui.button({
              name: "reports-allow",
              title: "Keep Reports On",
              onActivate: () => void this.#report(undefined),
            }),
            ui.button({
              name: "reports-disable",
              title: "Turn Off Reports",
              onActivate: () => void this.#report(false),
            }),
          ),
        ),
      );
    }
    return ui.group(
      { title, description: explanation },
      off &&
        ui.row({
          name: "reports-off",
          title: "Reports are turned off on your library’s computer",
          icon: { symbol: "off" },
        }),
      !off &&
        ui.switchRow({
          name: "reports-toggle",
          title: "Share installation reports",
          value: this.#reports ?? status.enabled,
          onChange: (enabled) => void this.#report(enabled),
        }),
    );
  }

  /** Agreeing to the notice alone sends no choice, so it can't undo one made on another device. */
  async #report(enabled: boolean | undefined): Promise<void> {
    if (this.#work.is("reports")) return;
    this.#reports = enabled ?? this.#telemetry?.enabled;
    await this.#work.run(
      "reports",
      "Omnesis couldn’t confirm your choice about reports. Try again.",
      async () => {
        const { api } = this.#app.library;
        await api.send("PATCH", "/admin/config", {
          body: {
            telemetry: { acknowledged: true, ...(enabled === undefined ? {} : { enabled }) },
          },
        });
        this.#reads++;
        this.#telemetry = await api.json("GET", "/admin/telemetry", telemetry);
      },
    );
    this.#reports = undefined;
    this.changed();
  }
}
