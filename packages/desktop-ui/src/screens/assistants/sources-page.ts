// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { sourceIdentity } from "../../library/catalog.js";
import { accountLabel } from "../sources/identity.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { SourceFilterScreen } from "./filter-page.js";
import { entriesOf, isEditable, modeOf, type ScopePolicy } from "./filter-policy.js";
import { allow, filterOf, isAllowed, readingPurpose, type ReadingCapability } from "./rules.js";
import { plural } from "./shared.js";
import type { App } from "../../app/app.js";
import type { LevelSource } from "./access.js";
import type { RulesForm } from "./rules-form.js";

/** What one account shares, in a few words. */
export function contentTerm(app: App, policy: ScopePolicy | undefined): string {
  if (!policy) return "All content";
  if (!isEditable(policy)) return "Saved filter";
  const count = plural(app, entriesOf(policy).length, "item");
  return modeOf(policy) === "only" ? `Only ${count}` : `All except ${count}`;
}

/** The account behind a source, unless its name already says it all. */
export function accountOf(app: App, source: LevelSource): string | undefined {
  const row = app.library.sources?.find(({ id }) => id === source.id);
  const label = row && accountLabel(app, row);
  if (source.available) return label;
  return label ? `${label} · no longer connected` : "No longer connected";
}

/** Which accounts one capability may read, and which of their content. */
export class SourcesScreen extends Screen {
  #query = "";

  constructor(
    private readonly app: App,
    private readonly form: RulesForm,
    private readonly capability: ReadingCapability,
  ) {
    super();
    this.own(form.subscribe(() => this.changed()));
  }

  render(): UiNode {
    const { app, form, capability } = this;
    const prefix = form.sourcesName(capability);
    const rule = form.rules[capability];
    const sources = form.sources
      .map((source) => ({
        source,
        ...sourceIdentity(app, source.id),
        account: accountOf(app, source) ?? "",
      }))
      .sort((left, right) =>
        `${left.name}\n${left.account}`.localeCompare(`${right.name}\n${right.account}`),
      );
    const query = this.#query.trim().toLowerCase();
    const shown = sources.filter(({ name, account }) =>
      `${name} ${account}`.toLowerCase().includes(query),
    );
    /** The accounts in view that can still be turned on, or off. */
    const changeable = (allowed: boolean): LevelSource[] =>
      shown
        .map(({ source }) => source)
        .filter((source) => rule !== undefined && isAllowed(rule, source.id) !== allowed)
        // A filter that cannot be edited would be lost with its account.
        .filter((source) => (allowed ? source.available : !this.#locked(source.id)));
    const all = (allowed: boolean): void =>
      form.setRule(
        capability,
        changeable(allowed).reduce(
          (next, { id }) => allow(next, id, allowed),
          form.rules[capability]!,
        ),
      );
    return ui.page(
      {
        name: "level-sources",
        title:
          form.linked || !form.rules.answer || !form.rules.direct
            ? "Which sources may it use?"
            : `Which sources for ${readingPurpose[capability]}?`,
        width: "reading",
        actions: [
          ui.button({
            name: `${prefix}-allow-all`,
            title: "Allow All",
            disabled: changeable(true).length === 0,
            onActivate: () => all(true),
          }),
          ui.button({
            name: `${prefix}-block-all`,
            title: "Block All",
            disabled: changeable(false).length === 0,
            onActivate: () => all(false),
          }),
        ],
      },
      sources.length > 8 &&
        ui.searchField({
          name: `${prefix}-search`,
          value: this.#query,
          placeholder: "Find a source",
          onChange: (value) => {
            this.#query = value;
            this.changed();
          },
        }),
      rule && shown.length > 0
        ? ui.group(
            {
              name: "level-sources-list",
              title: `${app.formats.number(
                sources.filter(({ source }) => isAllowed(rule, source.id)).length,
              )} of ${app.formats.number(sources.length)} allowed`,
            },
            shown.map(({ source, name, icon, account }) => {
              const allowed = isAllowed(rule, source.id);
              const policy = filterOf(rule, source.id);
              const opens = allowed && (policy || (form.access.filters && source.filterable));
              return [
                ui.switchRow({
                  name: `${prefix}-${source.id}`,
                  title: name,
                  subtitle: account || undefined,
                  icon,
                  value: allowed,
                  // Nothing new is shared from an account that is no longer connected.
                  disabled: allowed ? this.#locked(source.id) : !source.available,
                  onChange: (on) => form.setRule(capability, allow(rule, source.id, on)),
                }),
                opens &&
                  ui.row({
                    name: `${prefix}-filter-${source.id}`,
                    title: `${name}: content`,
                    icon: { symbol: "filter" },
                    value: contentTerm(app, policy),
                    onActivate: () =>
                      app.nav.push(new SourceFilterScreen(app, form, capability, source)),
                  }),
              ];
            }),
          )
        : ui.empty({
            title: query ? "No accounts match" : "No sources yet",
            message: query
              ? "Try another name."
              : "Connect a source, then choose here whether an assistant may use it.",
            symbol: "source",
          }),
    );
  }

  /** A saved filter cannot be put back while filters are turned off. */
  #locked(sourceId: string): boolean {
    const { access, original } = this.form;
    const rule = original[this.capability];
    return !access.filters && !!rule && !!filterOf(rule, sourceId);
  }
}
