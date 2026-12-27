// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { isRefusal, plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";

const verdict = z.looseObject({ readable: z.boolean(), text: z.string() });
const access = z.looseObject({
  title: z.string(),
  sourceId: z.string(),
  accountLabel: z.string().nullish(),
  notes: z.looseObject({ answer: z.string(), owner: z.string() }),
  levels: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      agents: z.array(z.looseObject({ id: z.string(), name: z.string(), kind: z.string() })),
      answer: verdict,
      direct: verdict,
    }),
  ),
});
type Access = z.infer<typeof access>;

const filterDetails = z.looseObject({
  fields: z.array(
    z.looseObject({
      field: z.string(),
      noun: z.looseObject({ many: z.string() }),
      state: z.string(),
      stateText: z.string().nullish(),
      items: z.array(z.looseObject({ label: z.string(), listed: z.boolean() })),
    }),
  ),
});
type FilterField = z.infer<typeof filterDetails>["fields"][number];

/** Which assistants may use one document, and why. */
export class DocumentAccess extends Screen {
  #access: Access | undefined;
  #failure: string | undefined;
  #detailsOpen = false;
  #details: readonly FilterField[] | "failed" | undefined;
  readonly #path: string;

  constructor(
    private readonly app: App,
    documentId: string,
  ) {
    super();
    this.#path = `/admin/documents/${pathPart(documentId)}`;
    this.own(app.library.subscribe(() => this.changed()));
    void this.#load();
  }

  async #load(): Promise<void> {
    this.#failure = undefined;
    this.changed();
    try {
      const answer = await this.app.library.api.json("GET", `${this.#path}/access`, access);
      if (this.disposed) return;
      this.#access = answer;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#failure = isRefusal(error, 403)
        ? "Only the library owner can check who can read this document."
        : isRefusal(error, 404)
          ? "This document or its access information is no longer available."
          : plainFailure(error, "Access to this document could not be checked. Try again.");
    }
    this.changed();
  }

  async #toggleDetails(open: boolean): Promise<void> {
    this.#detailsOpen = open;
    this.changed();
    if (!open || Array.isArray(this.#details)) return;
    this.#details = undefined;
    this.changed();
    try {
      const path = `${this.#path}/filter-details`;
      const answer = await this.app.library.api.json("GET", path, filterDetails);
      if (this.disposed) return;
      this.#details = answer.fields;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#details = "failed";
    }
    this.changed();
  }

  render(): UiNode {
    return ui.page(
      {
        title: "Who can read this?",
        subtitle: "Only you can see this check.",
        width: "reading",
      },
      this.#content(),
    );
  }

  #content(): Children {
    if (this.#failure) {
      return ui.statusCard({
        key: "failure",
        name: "document-access-failed",
        kind: "failed",
        title: this.#failure,
        actions: ui.button({
          name: "document-access-retry",
          title: "Try Again",
          onActivate: () => void this.#load(),
        }),
      });
    }
    const current = this.#access;
    if (!current) return ui.skeleton({ key: "loading", shape: "rows", count: 5 });
    const source = sourceIdentity(this.app, current.sourceId);
    return [
      ui.group(
        { key: "document" },
        ui.row({
          title: current.title || "Untitled",
          subtitle: [source.name, current.accountLabel].filter(Boolean).join(" · "),
          icon: source.icon,
        }),
      ),
      current.levels.length === 0 &&
        ui.text({
          key: "nobody",
          text: "There are no access levels, so no assistant can read this document.",
        }),
      current.levels.map((level) =>
        ui.group(
          {
            key: level.id,
            name: `document-access-${level.id}`,
            title: level.name,
            description: level.agents.length === 0 ? "No connections" : undefined,
          },
          level.agents.map((agent) =>
            ui.row({
              key: agent.id,
              title: agent.name,
              subtitle: agent.kind === "device" ? "Integration" : undefined,
              icon: { symbol: "assistants" },
            }),
          ),
          verdictRow("answer", "Use for answers", level.answer),
          verdictRow("direct", "Read the original", level.direct),
        ),
      ),
      current.levels.length > 0 &&
        ui.text({ key: "note", style: "caption", tone: "secondary", text: current.notes.answer }),
      ui.group(
        { key: "details" },
        ui.expander(
          {
            name: "document-filter-details",
            title: "Filter details",
            subtitle: "What this item’s source filters look at",
            expanded: this.#detailsOpen,
            onToggle: (open) => void this.#toggleDetails(open),
          },
          this.#detailsOpen && this.#filterDetails(),
        ),
      ),
    ];
  }

  #filterDetails(): Children {
    const details = this.#details;
    if (details === undefined) return ui.skeleton({ key: "loading", shape: "rows", count: 2 });
    if (details === "failed") {
      return ui.row({
        name: "document-filter-details-retry",
        title: "The filter details could not be loaded",
        value: "Try Again",
        icon: { symbol: "error" },
        onActivate: () => void this.#toggleDetails(true),
      });
    }
    if (details.length === 0) {
      return ui.text({ key: "none", text: "This document has no filter details." });
    }
    return details.map((field) =>
      ui.row({
        key: field.field,
        title: field.noun.many.slice(0, 1).toUpperCase() + field.noun.many.slice(1),
        subtitle: describe(field),
      }),
    );
  }
}

const verdictRow = (key: string, title: string, value: z.infer<typeof verdict>): UiNode =>
  ui.row({
    key,
    title,
    subtitle: value.text,
    icon: { symbol: value.readable ? "check" : "lock" },
    status: value.readable
      ? { kind: "ready", label: "Allowed" }
      : { kind: "off", label: "Blocked" },
  });

function describe(field: FilterField): string {
  if (field.state !== "present") return field.stateText || "Not recorded";
  if (field.items.length === 0) return "None";
  return field.items.map((item) => (item.listed ? item.label : "No longer listed")).join(", ");
}
