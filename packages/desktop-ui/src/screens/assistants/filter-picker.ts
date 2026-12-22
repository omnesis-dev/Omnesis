// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { plainFailure } from "../../app/plain-failure.js";
import { isAbort } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { refKey, type ScopeRef } from "./filter-policy.js";
import {
  checkIdentifier,
  nounOf,
  readFilterOptions,
  type FilterField,
  type FilterOption,
} from "./filters.js";
import { plural, Trouble } from "./shared.js";
import type { App } from "../../app/app.js";

const TYPING_MS = 200;
const COUNTING_MS = 2_000;

const identifierWords: { readonly [type: string]: readonly [title: string, example: string] } = {
  email: ["Email address", "person@example.com"],
  domain: ["Domain", "example.com"],
  phone: ["Phone number", "+1 555 010 0123"],
};

interface Place {
  readonly option: FilterOption;
  readonly label: string;
}

const isDevice = (ref: ScopeRef): boolean => ref.capability !== "person" && ref.id === "";

/** Finds what one list of a source holds: by searching it, or by walking down its levels. */
export class FilterPicker extends Model {
  readonly #app: App;
  readonly #sourceId: string;
  readonly #field: FilterField;
  /** The list starts at the devices when the account has several. */
  readonly #devices: boolean;
  readonly #toggle: (ref: ScopeRef, label: string) => void;
  readonly #trouble = this.adopt(new Trouble("filter-picker-failure"));
  #query = "";
  #trail: readonly Place[] = [];
  #items: readonly FilterOption[] | undefined;
  #next: string | undefined;
  #busy = false;
  #reading = new AbortController();
  #typing: NodeJS.Timeout | undefined;
  #type: string;
  #typed = "";
  #invalid: string | undefined;
  #checking = false;

  constructor(
    app: App,
    sourceId: string,
    field: FilterField,
    showsDevices: boolean,
    toggle: (ref: ScopeRef, label: string) => void,
  ) {
    super();
    this.#app = app;
    this.#sourceId = sourceId;
    this.#field = field;
    this.#devices = showsDevices && field.scope === "device";
    this.#toggle = toggle;
    this.#type = this.#identifiers[0] ?? "email";
    this.own(() => {
      clearTimeout(this.#typing);
      this.#reading.abort();
    });
    void this.#load();
  }

  get #identifiers(): string[] {
    return (this.#field.identifiers ?? []).filter((type) => type in identifierWords);
  }

  get #browses(): boolean {
    return this.#field.picker === "tree" || this.#devices;
  }

  /** Starts this place's list again, or adds the page after `cursor`. */
  async #load(cursor?: string, quiet = false): Promise<void> {
    this.#reading.abort();
    clearTimeout(this.#typing);
    const reading = new AbortController();
    this.#reading = reading;
    if (!quiet) {
      this.#busy = true;
      this.#trouble.clear();
      this.changed();
    }
    const place = this.#trail.at(-1)?.option.ref;
    const device = this.#devices ? this.#trail[0]?.option.ref : undefined;
    const q = this.#query.trim();
    try {
      const page = await readFilterOptions(
        this.#app.library,
        this.#sourceId,
        {
          field: this.#field.field,
          ...(q ? { q } : {}),
          ...(!q && place && place.capability !== "person" && !isDevice(place)
            ? { parentId: place.id }
            : {}),
          ...(device && device.capability !== "person" && device.device
            ? { device: device.device }
            : {}),
          ...(cursor === undefined ? {} : { cursor }),
        },
        reading.signal,
      );
      if (reading.signal.aborted) return;
      const { items } = page;
      this.#items = cursor === undefined ? items : [...(this.#items ?? []), ...items];
      this.#next = page.nextCursor ?? undefined;
      const retryAfterMs = page.retryAfterMs ?? 0;
      if (cursor === undefined && retryAfterMs > 0) {
        const wait = Math.max(COUNTING_MS, retryAfterMs);
        this.#typing = setTimeout(() => void this.#load(undefined, true), wait);
      }
    } catch (error) {
      if (reading.signal.aborted || isAbort(error) || quiet) return;
      this.#trouble.show(error, "This list could not be loaded. Your choices are kept.");
    } finally {
      if (this.#reading === reading) {
        this.#busy = false;
        if (!this.disposed) this.changed();
      }
    }
  }

  #search(query: string): void {
    this.#query = query;
    this.#items = undefined;
    this.#busy = true;
    this.#reading.abort();
    clearTimeout(this.#typing);
    this.#typing = setTimeout(() => void this.#load(), TYPING_MS);
    this.changed();
  }

  #go(trail: readonly Place[]): void {
    this.#trail = trail;
    this.#query = "";
    this.#items = undefined;
    void this.#load();
  }

  async #add(entries: readonly ScopeRef[]): Promise<void> {
    const typed = this.#typed.trim();
    if (!typed || this.#checking) return;
    this.#checking = true;
    this.#invalid = undefined;
    this.changed();
    try {
      const answer = await checkIdentifier(this.#app.library, this.#type, typed);
      if (this.disposed) return;
      if ("error" in answer) {
        this.#invalid = answer.error;
        return;
      }
      const { identifier } = answer;
      const ref: ScopeRef = {
        capability: "person",
        label: identifier.value,
        identifiers: [identifier],
      };
      const known = entries.some((entry) => refKey(entry) === refKey(ref));
      if (!known) this.#toggle(ref, identifier.value);
      this.#typed = "";
    } catch (error) {
      if (!this.disposed && !isAbort(error)) {
        this.#invalid = plainFailure(error, "This could not be checked. Try again.");
      }
    } finally {
      this.#checking = false;
      if (!this.disposed) this.changed();
    }
  }

  render(entries: readonly ScopeRef[]): Children {
    const field = this.#field;
    const many = nounOf(field, true);
    const levels = [...new Set((field.levels ?? []).map((level) => level.many).reverse())];
    const names = levels.length > 1 ? new Intl.ListFormat("en").format(levels) : many;
    return [
      ui.searchField({
        name: "filter-picker-search",
        value: this.#query,
        placeholder: `Search ${names}`,
        busy: this.#busy && this.#query !== "",
        onChange: (query) => this.#search(query),
      }),
      this.#browses && !this.#query && this.#location(entries),
      field.capability === "person" &&
        ui.text({
          text: "Choosing a person includes all the numbers and addresses Omnesis knows for them now. Ones it learns later are not added.",
          style: "caption",
          tone: "secondary",
        }),
      this.#trouble.render(
        ui.button({
          name: "filter-picker-again",
          title: "Try Again",
          onActivate: () => void this.#load(),
        }),
      ),
      !this.#items
        ? this.#trouble.title === undefined && ui.skeleton({ shape: "rows", count: 4 })
        : this.#items.length === 0
          ? ui.text({
              name: "filter-picker-none",
              text: this.#query ? `No ${many} match this search.` : `No ${many} here.`,
              tone: "secondary",
            })
          : ui.group(
              { name: "filter-picker-results", busy: this.#busy },
              this.#items.map((option) => this.#option(option, entries)),
            ),
      this.#next !== undefined &&
        ui.button({
          name: "filter-picker-more",
          title: "Load More",
          busy: this.#busy,
          onActivate: () => void this.#load(this.#next),
        }),
      this.#identifiers.length > 0 && this.#typedAddress(entries),
    ];
  }

  #option(option: FilterOption, entries: readonly ScopeRef[]): UiNode {
    const chosen = new Set(entries.map(refKey));
    const refs = [option.ref, ...(option.relatedRefs ?? [])];
    const held = refs.filter((ref) => chosen.has(refKey(ref)));
    const all = held.length === refs.length;
    const label = this.#query ? option.label : option.shortLabel || option.label;
    const path = this.#query && (option.path?.length ?? 0) > 1 ? option.path!.slice(0, -1) : [];
    const addresses =
      option.ref.capability === "person" ? option.ref.identifiers.map(({ value }) => value) : [];
    const key = refKey(option.ref);
    const opens = this.#browses && (option.hasChildren === true || isDevice(option.ref));
    return ui.stack(
      { key, gap: "none" },
      ui.checkRow({
        name: `filter-picker-item-${key}`,
        title: label,
        subtitle: [
          path.join(" / "),
          addresses.length > 0 && addresses.join(", ") !== label ? addresses.join(", ") : "",
          option.count == null ? "Counting…" : plural(this.#app, option.count, "matching item"),
          held.length > 0 && !all ? "Partly chosen" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        value: all,
        onChange: () => {
          for (const ref of refs)
            if (all || !chosen.has(refKey(ref))) this.#toggle(ref, option.label);
        },
      }),
      opens &&
        ui.button({
          name: `filter-picker-open-${key}`,
          title: `Open ${label}`,
          style: "link",
          symbol: "chevronRight",
          onActivate: () => this.#go([...(this.#query ? [] : this.#trail), { option, label }]),
        }),
    );
  }

  #location(entries: readonly ScopeRef[]): Children {
    const here = this.#trail.at(-1);
    const root = this.#devices ? "All devices" : `All ${nounOf(this.#field, true, 0)}`;
    if (!here) {
      return this.#field.insideText
        ? ui.text({ text: this.#field.insideText, style: "caption", tone: "secondary" })
        : undefined;
    }
    const { ref } = here.option;
    const key = refKey(ref);
    return [
      ui.chips({
        name: "filter-picker-location",
        label: "Location",
        items: [
          { id: "0", title: root },
          ...this.#trail.map((place, index) => ({
            id: String(index + 1),
            title: place.label,
            selected: place === here,
          })),
        ],
        onSelect: (id) => this.#go(this.#trail.slice(0, Number(id))),
      }),
      ui.checkRow({
        name: "filter-picker-here",
        title: isDevice(ref)
          ? "Choose this device"
          : `Choose this ${nounOf(this.#field, false, here.option.depth)}`,
        value: entries.some((entry) => refKey(entry) === key),
        onChange: () => this.#toggle(ref, here.option.label),
      }),
    ];
  }

  #typedAddress(entries: readonly ScopeRef[]): UiNode {
    const types = this.#identifiers;
    const [label, example] = identifierWords[this.#type]!;
    return ui.group(
      {
        title: "Or type an address",
        description: "Only this exact value is matched. Other addresses and numbers stay separate.",
      },
      types.length > 1 &&
        ui.selectRow({
          name: "filter-picker-identifier-type",
          title: "Type",
          value: this.#type,
          options: types.map((type) => ({ value: type, title: identifierWords[type]![0] })),
          onChange: (type) => {
            this.#type = type;
            this.#invalid = undefined;
            this.changed();
          },
        }),
      ui.textRow({
        name: "filter-picker-identifier",
        label,
        value: this.#typed,
        placeholder: example,
        error: this.#invalid,
        onChange: (typed) => {
          this.#typed = typed;
          this.#invalid = undefined;
          this.changed();
        },
        onSubmit: () => void this.#add(entries),
        trailing: ui.button({
          name: "filter-picker-add-identifier",
          title: "Add",
          busy: this.#checking,
          disabled: !this.#typed.trim(),
          onActivate: () => void this.#add(entries),
        }),
      }),
    );
  }
}
