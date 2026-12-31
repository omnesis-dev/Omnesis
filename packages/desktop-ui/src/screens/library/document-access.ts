// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { isRefusal, plainFailure } from "../../app/plain-failure.js";
import { isAbort, pathPart } from "../../library/api.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { agentIcon } from "../assistants/agents.js";
import { failureCard, unavailableCard } from "./failure-card.js";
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
      agents: z.array(
        z.looseObject({
          id: z.string(),
          name: z.string(),
          kind: z.string(),
          app: z.string().nullish(),
        }),
      ),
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
  /** Why there is no answer, where asking again would not change it. */
  #unavailable: string | undefined;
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
    this.#unavailable = undefined;
    this.changed();
    try {
      const answer = await this.app.library.api.json("GET", `${this.#path}/access`, access);
      if (this.disposed) return;
      this.#access = answer;
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      this.#unavailable = isRefusal(error, 403)
        ? "Only the library owner can check who can read this document. Check it on the computer that keeps your library."
        : isRefusal(error, 404)
          ? "This document or its access information is no longer available."
          : undefined;
      if (!this.#unavailable) {
        this.#failure = plainFailure(
          error,
          "Access to this document could not be checked. Try again.",
        );
      }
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
    return ui.page({ title: "Who can read this?", width: "reading" }, this.#content());
  }

  #content(): Children {
    if (this.#unavailable) {
      return unavailableCard("document-access-unavailable", this.#unavailable, () =>
        this.app.nav.leave(this),
      );
    }
    if (this.#failure) {
      return failureCard("document-access-failed", this.#failure, {
        name: "document-access-retry",
        again: () => void this.#load(),
      });
    }
    const current = this.#access;
    if (!current) return ui.skeleton({ key: "loading", shape: "rows", count: 5 });
    const source = sourceIdentity(this.app, current.sourceId);
    const { answer, owner } = current.notes;
    return [
      ui.stack(
        { key: "document", gap: "tight" },
        ui.text({ style: "title", text: current.title || "Untitled" }),
        ui.stack(
          { direction: "horizontal", gap: "tight", align: "center" },
          ui.icon({ icon: source.icon, size: 16 }),
          ui.text({
            tone: "secondary",
            text: [source.name, current.accountLabel].filter(Boolean).join(" · "),
          }),
        ),
      ),
      ui.stack(
        { key: "notes", gap: "tight" },
        [answer, owner || "Only you can see this check."].map(
          (note, index) =>
            note !== "" &&
            ui.text({ key: String(index), style: "caption", tone: "secondary", text: note }),
        ),
      ),
      current.levels.length === 0 &&
        ui.text({
          key: "nobody",
          text: "There are no access levels, so no assistant can read this document.",
        }),
      current.levels.map(({ id, name, agents, answer: use, direct }) =>
        ui.card(
          { key: id, name: `document-access-${id}`, padded: true },
          ui.text({ style: "heading", text: name }),
          agents.length === 0
            ? ui.text({ key: "nobody", tone: "secondary", text: "No connections" })
            : ui.stack(
                { key: "agents", direction: "horizontal", gap: "normal", wrap: true },
                agents.map((agent) =>
                  ui.stack(
                    { key: agent.id, direction: "horizontal", gap: "tight", align: "center" },
                    ui.icon({ icon: agentIcon(this.app, agent.app), size: 16 }),
                    ui.text({
                      text: agent.kind === "device" ? `${agent.name} (integration)` : agent.name,
                    }),
                  ),
                ),
              ),
          ui.divider({ key: "rule" }),
          verdictLine(`document-access-${id}-answer`, "Use for answers", use),
          verdictLine(`document-access-${id}-direct`, "Read the original", direct),
        ),
      ),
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

/** "Use for answers · Allowed" with its sign, and why. */
const verdictLine = (name: string, title: string, value: z.infer<typeof verdict>): UiNode =>
  ui.stack(
    { key: name, direction: "horizontal", gap: "tight", align: "start" },
    ui.icon({
      icon: value.readable ? { symbol: "check", tint: "mint" } : { symbol: "lock" },
      size: 18,
    }),
    ui.stack(
      { gap: "tight" },
      ui.text({
        name,
        spans: [
          { text: `${title} · `, bold: true },
          value.readable
            ? { text: "Allowed", bold: true, tone: "success" }
            : { text: "Blocked", bold: true, tone: "secondary" },
        ],
      }),
      ui.text({ style: "caption", tone: "secondary", text: value.text }),
    ),
  );

function describe(field: FilterField): string {
  if (field.state !== "present") return field.stateText || "Not recorded";
  if (field.items.length === 0) return "None";
  return field.items.map((item) => (item.listed ? item.label : "No longer listed")).join(", ");
}
