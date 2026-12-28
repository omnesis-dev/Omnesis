// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { isAbort, pathPart, query } from "../../library/api.js";
import { plainFailure } from "../../app/plain-failure.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { sourceField } from "./fields.js";
import { deviceInSentence, sourceIcon, sourceName, thisCollector } from "./identity.js";
import type { App } from "../../app/app.js";
import type { HistoryImport } from "../../library/descriptors.js";
import type { SourceRow } from "../../library/library.js";

const importEvent = z.looseObject({
  type: z.string().nullish(),
  state: z.string().nullish(),
  processed: z.number().nullish(),
  total: z.number().nullish(),
  detail: z.string().nullish(),
  ok: z.boolean().nullish(),
  imported: z.number().nullish(),
  merged: z.number().nullish(),
  skipped: z.number().nullish(),
});
type ImportEvent = z.infer<typeof importEvent>;

type Phase = "editing" | "starting" | "running" | "finished" | "failed";

/** Brings the older history of a source in from a file or backup the owner has. */
export class HistoryImportScreen extends Screen {
  readonly #app: App;
  readonly #source: SourceRow;
  readonly #spec: HistoryImport;
  readonly #values = new Map<string, string>();
  readonly #stop = new AbortController();
  #phase: Phase = "editing";
  #failure: string | undefined;
  #progress: ImportEvent = {};

  constructor(app: App, source: SourceRow, spec: HistoryImport) {
    super();
    this.#app = app;
    this.#source = source;
    this.#spec = spec;
    // The import goes on without this page; only following it ends.
    this.own(() => this.#stop.abort());
  }

  render(): UiNode {
    return ui.page(
      {
        title: this.#spec.label,
        subtitle: this.#spec.description,
        icon: sourceIcon(this.#app, this.#source),
        width: "reading",
      },
      this.#body(),
    );
  }

  get #visible(): HistoryImport["fields"] {
    return this.#spec.fields.filter(
      ({ when }) => !when || this.#values.get(when.field) === when.equals,
    );
  }

  #body(): Children {
    const { formats } = this.#app;
    switch (this.#phase) {
      case "running": {
        const { processed, total, detail } = this.#progress;
        const known = processed != null && total != null && total > 0;
        return [
          ui.progress({
            name: "history-import-running",
            label: "Importing…",
            detail:
              detail ??
              (known
                ? `${formats.number(processed)} of ${formats.number(total)}`
                : processed
                  ? `${formats.number(processed)} so far`
                  : "Omnesis is reading the history you chose."),
            value: known ? Math.min(processed / total, 1) : undefined,
          }),
          ui.text({
            tone: "secondary",
            text: "You can leave this page. The import keeps going.",
          }),
        ];
      }
      case "finished":
        return ui.statusCard({
          name: "history-import-finished",
          kind: "ready",
          title: "Import finished",
          message: this.#summary(),
          actions: ui.button({
            name: "history-import-done",
            title: "Done",
            style: "suggested",
            onActivate: () => this.#app.nav.leave(this),
          }),
        });
      case "failed":
        return ui.statusCard({
          name: "history-import-failed",
          kind: "failed",
          title: "The import stopped",
          message: this.#failure,
          actions: ui.button({
            name: "history-import-again",
            title: "Check the Details",
            style: "suggested",
            onActivate: () => this.#show("editing"),
          }),
        });
      default:
        return this.#form();
    }
  }

  #form(): Children {
    const app = this.#app;
    const starting = this.#phase === "starting";
    const { deviceId } = this.#source;
    const local = deviceId === thisCollector(app);
    const missing = this.#visible.some(
      ({ key, required }) => required && !this.#values.get(key)?.trim(),
    );
    return [
      this.#failure !== undefined &&
        ui.statusCard({
          name: "history-import-error",
          kind: "failed",
          title: "The import didn’t start",
          message: this.#failure,
        }),
      ui.card(
        { name: "history-import-form", padded: true },
        !local &&
          ui.text({
            tone: "secondary",
            text: `Folders and files are on ${deviceInSentence(app, deviceId)}, the computer that collects ${sourceName(app, this.#source)}.`,
          }),
        this.#visible.map((field) =>
          sourceField(app, {
            name: `history-${field.key}`,
            field: {
              ...field,
              kind: ["file", "directory"].includes(field.type) ? "path" : field.type,
              mustExist: field.type,
            },
            value: this.#values.get(field.key) ?? "",
            disabled: starting,
            local,
            onChange: (value) => {
              this.#values.set(field.key, String(value));
              this.#failure = undefined;
              this.changed();
            },
          }),
        ),
        ui.stack(
          { direction: "horizontal", justify: "end" },
          ui.button({
            name: "history-import-start",
            title: "Start Import",
            style: "suggested",
            busy: starting,
            disabled: starting || missing,
            onActivate: () => void this.#start(),
          }),
        ),
      ),
    ];
  }

  #summary(): string {
    const { imported, merged, skipped } = this.#progress;
    const counts = [
      [imported, "imported"],
      [merged, "already there"],
      [skipped, "skipped"],
    ] as const;
    return (
      counts
        .flatMap(([count, label]) =>
          count == null ? [] : [`${this.#app.formats.number(count)} ${label}`],
        )
        .join(" · ") || "Your older history is in your library."
    );
  }

  #show(phase: Phase, failure?: string): void {
    this.#phase = phase;
    this.#failure = failure;
    this.changed();
  }

  async #start(): Promise<void> {
    const values = Object.fromEntries(
      this.#visible.flatMap(({ key }) => {
        const value = this.#values.get(key);
        return value ? [[key, value]] : [];
      }),
    );
    this.#show("starting");
    const { api } = this.#app.library;
    const path = `/admin/sources/${pathPart(this.#source.id)}/import-history`;
    const { signal } = this.#stop;
    try {
      const { flowId } = await api.json("POST", path, z.object({ flowId: z.string() }), {
        body: { values },
      });
      if (this.disposed) return;
      for (const [key] of this.#values) {
        if (this.#spec.fields.find((field) => field.key === key)?.type === "secret") {
          this.#values.delete(key);
        }
      }
      this.#progress = {};
      this.#show("running");
      for await (const { data } of api.events("GET", `${path}/events${query({ flowId })}`, {
        signal,
      })) {
        const event = importEvent.safeParse(JSON.parse(data));
        if (event.success && this.#follow(event.data)) return;
      }
      throw new Error("The import ended without an answer.");
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      if (this.#phase === "starting") {
        this.#show(
          "editing",
          plainFailure(
            error,
            "Check the details below and that the computer collecting this source is on.",
          ),
        );
      } else {
        this.#show(
          "failed",
          "Omnesis lost track of the import. What it already imported stays in your library.",
        );
      }
    }
  }

  /** Whether the import ended. */
  #follow(event: ImportEvent): boolean {
    this.#progress = { ...this.#progress, ...event };
    if (event.state === "error" || (event.type === "complete" && event.ok === false)) {
      this.#show(
        "failed",
        "Check the details you entered and try again. What it already imported stays in your library.",
      );
      return true;
    }
    const finished = event.type === "complete" || event.state === "completed";
    if (finished) this.#show("finished");
    else this.changed();
    return finished;
  }
}
