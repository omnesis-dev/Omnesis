// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { SourceFilterScreen } from "./filter-page.js";
import { policyIntent, type ScopePolicy } from "./filter-policy.js";
import { previewFilter } from "./filters.js";
import {
  allow,
  allowNewSources,
  allowsNewSources,
  filterOf,
  isAllowed,
  type ReadingCapability,
  type Rule,
} from "./rules.js";
import { accountOf, contentTerm, sharedTerm } from "./terms.js";
import type { LevelSource } from "./access.js";
import type { RulesForm } from "./rules-form.js";

/** From this many on, a list is searched rather than read. */
const SEARCHED_FROM = 9;

/** Which accounts one capability may read, and which of their content. */
export class SourceList extends Model {
  readonly #counting = new AbortController();
  /** What each filter shares, once counted; undefined while it is not known. */
  readonly #counts = new Map<string, string | undefined>();
  #query = "";

  constructor(
    private readonly form: RulesForm,
    private readonly capability: ReadingCapability,
  ) {
    super();
    this.own(() => this.#counting.abort());
  }

  /** "12 shared · 30 hidden", asked for once per filter. A filter that cannot be counted says nothing. */
  #countOf(policy: ScopePolicy): string | undefined {
    const { app } = this.form;
    const key = policyIntent(policy);
    if (!this.#counts.has(key)) {
      this.#counts.set(key, undefined);
      previewFilter(app.library, policy, this.#counting.signal).then(
        (preview) => {
          this.#counts.set(key, sharedTerm(app, preview));
          if (!this.disposed) this.changed();
        },
        () => {},
      );
    }
    return this.#counts.get(key);
  }

  /** A saved filter cannot be put back while filters are turned off. */
  #locked(sourceId: string): boolean {
    const { access, original } = this.form;
    const rule = original[this.capability];
    return !access.filters && !!rule && !!filterOf(rule, sourceId);
  }

  render(title: string, rule: Rule, disabled: boolean, before?: Children): UiNode {
    const { form, capability } = this;
    const { app } = form;
    const prefix = form.sourcesName(capability);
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
        .filter((source) => isAllowed(rule, source.id) !== allowed)
        // A filter that cannot be edited would be lost with its account.
        .filter((source) => (allowed ? source.available : !this.#locked(source.id)));
    // Blocking everything also blocks what is connected later; blocking what a search found does not.
    const blocksLater = !query && allowsNewSources(rule);
    const all = (allowed: boolean, words: string): UiNode =>
      ui.button({
        name: `${prefix}-${allowed ? "allow" : "block"}-all`,
        title: words,
        disabled: disabled || (changeable(allowed).length === 0 && !(blocksLater && !allowed)),
        onActivate: () => {
          const next = changeable(allowed).reduce((now, { id }) => allow(now, id, allowed), rule);
          form.setRule(
            capability,
            blocksLater && !allowed ? allowNewSources(next, false, form.sourceIds) : next,
          );
        },
      });
    const { formats } = app;
    const allowedCount = sources.filter(({ source }) => isAllowed(rule, source.id)).length;
    return ui.group(
      {
        name: prefix,
        title,
        actions: sources.length > 0 && [all(true, "Allow All"), all(false, "Block All")],
      },
      before,
      ui.text({
        name: `${prefix}-count`,
        text:
          sources.length === 0
            ? "No sources connected yet. Connect one, then choose here whether an assistant may use it."
            : `${formats.number(allowedCount)} of ${formats.number(sources.length)} allowed`,
        tone: "secondary",
      }),
      sources.length >= SEARCHED_FROM &&
        ui.searchField({
          name: `${prefix}-search`,
          value: this.#query,
          placeholder: "Find a source",
          onChange: (value) => {
            this.#query = value;
            this.changed();
          },
        }),
      query && shown.length === 0 && ui.text({ text: "No sources match.", tone: "secondary" }),
      shown.map(({ source, name, icon, account }) => {
        const allowed = isAllowed(rule, source.id);
        const policy = filterOf(rule, source.id);
        const opens = allowed && (policy || (form.access.filters && source.filterable));
        return [
          ui.checkRow({
            name: `${prefix}-${source.id}`,
            title: name,
            subtitle: account || undefined,
            icon,
            value: allowed,
            // Nothing new is shared from an account that is no longer connected.
            disabled: disabled || (allowed ? this.#locked(source.id) : !source.available),
            onChange: (on) => form.setRule(capability, allow(rule, source.id, on)),
          }),
          opens &&
            ui.row({
              name: `${prefix}-filter-${source.id}`,
              title: `What ${name} shares`,
              subtitle: policy && source.available ? this.#countOf(policy) : undefined,
              value: contentTerm(app, policy),
              disabled,
              onActivate: () => app.nav.push(new SourceFilterScreen(app, form, capability, source)),
            }),
        ];
      }),
      ui.checkRow({
        name: `${prefix}-future`,
        title: "Also sources you add later",
        subtitle: allowsNewSources(rule) ? undefined : "They stay blocked until you allow them.",
        value: allowsNewSources(rule),
        disabled,
        onChange: (on) => form.setRule(capability, allowNewSources(rule, on, form.sourceIds)),
      }),
    );
  }
}
