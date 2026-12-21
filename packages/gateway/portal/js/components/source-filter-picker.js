// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "./loading.js";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { checkFilterIdentifier } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { useScopeLabelGeneration } from "./source-filter-labels.js";
import { readFilterOptions } from "./source-filter-requests.js";
import {
  exactIdentifier,
  fieldLevelNoun,
  fieldNoun,
  fieldSearchPrompt,
  filterApiError,
} from "./source-filter-fields.js";
import { CountSpinner } from "./source-filter-table.js";
import { sourceId as accountIdOf } from "./grant-builder-state.js";
import { identifierRef, isDeviceRef, scopeRefKey } from "./source-filter-state.js";

/** Pages of one field's items kept per picker, so going back up a tree is instant. */
const RETAINED_PAGES = 16;

/** Addresses a person's card lists before it says how many more there are. */
const CARD_ADDRESSES = 12;

/** The addresses a known person is matched by, or none for any other entry. */
export function personAddresses(ref) {
  return ref?.capability === "person" && !exactIdentifier(ref) ? (ref.identifiers ?? []) : [];
}

/** Room a person's card needs beside the list: its widest size and a gap on each side. */
const CARD_BESIDE = 260 + 16;

/**
 * Where a person's card goes for the row it describes: beside the list when
 * the window has room there, so it covers no other row; otherwise under the
 * row, or above it when the row sits in the lower half of the window.
 */
export function personCardPlacement(rect, viewport) {
  const lower = rect.top > viewport.height / 2;
  if (viewport.width - rect.right >= CARD_BESIDE)
    return {
      left: rect.right + 8,
      ...(lower ? { bottom: viewport.height - rect.bottom } : { top: rect.top }),
    };
  return {
    left: Math.max(8, rect.left),
    ...(lower ? { bottom: viewport.height - rect.top + 4 } : { top: rect.bottom + 4 }),
  };
}

/**
 * One field's items, to tick into a filter: searched, or browsed level by
 * level when the field is a tree. A field whose items belong to a device
 * starts at the devices when the account has several. Inside a tree a row
 * shows its own short name; a search result shows its full name.
 */
export function SourceFilterPicker({
  source,
  editor,
  field,
  selected,
  onToggle,
  disabled = false,
  active = true,
  scrollContainer,
  memory,
  overlay = false,
  open = false,
  onOpen,
  onClose,
}) {
  const root = useRef(null);
  const results = useRef(null);
  const restoringFocus = useRef(false);
  const resultsId = useId();
  const cardId = useId();
  // The person whose addresses are shown: the row pointed at, or the one holding focus.
  const [card, setCard] = useState(null);
  const showCard = (item, row) =>
    setCard({
      key: scopeRefKey(item.ref),
      label: item.label,
      addresses: personAddresses(item.ref),
      ...personCardPlacement(row.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    });
  const visibleActive = active && (!overlay || open);
  const sourceId = accountIdOf(source);
  const sourceKey = `${sourceId}:${field.field}`;
  const saved = memory?.get(sourceKey);
  const [query, setQuery] = useState(saved?.query ?? "");
  const [trail, setTrail] = useState(saved?.trail ?? []);
  const positions = useRef(saved?.positions ?? new Map());
  const catalogues = useRef(saved?.catalogues ?? new Map());
  const deviceLevel = Boolean(editor?.showDeviceLevel) && field.scope === "device";
  const browsable = field.picker === "tree" || deviceLevel;
  const location = trail.at(-1);
  const device = deviceLevel ? trail[0]?.ref.device : undefined;
  const parentId = query || !location || isDeviceRef(location.ref) ? undefined : location.ref.id;
  const request = {
    field: field.field,
    ...(query ? { q: query } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(device ? { device } : {}),
  };
  const generation = useScopeLabelGeneration();
  const identity = JSON.stringify([generation, sourceId, request]);
  const current = useRef(identity);
  current.current = identity;
  const requests = useRef(new Set());
  const inFlight = useRef(false);
  const [state, setState] = useState(() => {
    const retained = catalogues.current.get(identity);
    return retained
      ? { ...retained, retained: true }
      : { identity, items: [], pending: true, nextCursor: null, error: "" };
  });

  // A quiet load replaces the list it shows without a loading state in between,
  // reading as many pages as it takes to list `upTo` rows again.
  async function load(cursor, append, quiet = false, upTo = 0) {
    if ((append || quiet) && inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController();
    requests.current.add(controller);
    const requestKey = identity;
    if (!quiet)
      setState((old) => ({
        ...(old.identity === identity ? old : { identity, items: [] }),
        pending: true,
        error: "",
      }));
    try {
      const items = [];
      let nextCursor = cursor;
      let retryAfterMs;
      do {
        const result = await readFilterOptions(
          sourceId,
          { ...request, ...(nextCursor ? { cursor: nextCursor } : {}) },
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          current.current !== requestKey ||
          result.sourceId !== sourceId
        )
          return;
        items.push(...result.items);
        nextCursor = result.nextCursor;
        retryAfterMs ??= result.retryAfterMs;
      } while (nextCursor && items.length < upTo);
      setState((old) => {
        const next = {
          identity,
          items: append && old.identity === identity ? [...old.items, ...items] : items,
          nextCursor,
          retryAfterMs,
          pending: false,
          error: "",
          retained: false,
        };
        catalogues.current.delete(identity);
        catalogues.current.set(identity, next);
        while (catalogues.current.size > RETAINED_PAGES) {
          const oldest = catalogues.current.keys().next().value;
          catalogues.current.delete(oldest);
          positions.current.delete(oldest);
        }
        return next;
      });
    } catch (error) {
      if (!quiet && !controller.signal.aborted && current.current === requestKey)
        setState((old) => ({
          ...old,
          identity,
          pending: false,
          error: filterApiError(error, t("filters.picker.loadError")),
        }));
    } finally {
      requests.current.delete(controller);
      if (current.current === requestKey) inFlight.current = false;
    }
  }
  useEffect(() => {
    if (!visibleActive) return;
    const retained = catalogues.current.get(identity);
    if (retained) {
      catalogues.current.delete(identity);
      catalogues.current.set(identity, retained);
      setState({ ...retained, retained: true });
    }
    const timer = retained ? null : setTimeout(() => load(null, false), 150);
    return () => {
      clearTimeout(timer);
      for (const controller of requests.current) controller.abort();
      inFlight.current = false;
    };
  }, [identity, visibleActive]);
  // Keep each search and tree location at its own scroll position.
  useLayoutEffect(() => {
    const element = scrollContainer?.current ?? results.current;
    if (!element || !visibleActive) return;
    element.scrollTop = positions.current.get(identity) ?? 0;
    const remember = () => positions.current.set(identity, element.scrollTop);
    element.addEventListener("scroll", remember);
    return () => {
      element.removeEventListener("scroll", remember);
      memory?.set(sourceKey, {
        query,
        trail,
        positions: positions.current,
        catalogues: catalogues.current,
      });
    };
  }, [identity, visibleActive]);
  useLayoutEffect(() => {
    const element = scrollContainer?.current ?? results.current;
    if (visibleActive && state.identity === identity && !state.pending && element)
      element.scrollTop = positions.current.get(identity) ?? 0;
  }, [identity, visibleActive, state.pending]);
  useEffect(() => {
    if (!overlay || !open) return;
    const dismiss = (event) => {
      if (!root.current?.contains(event.target)) onClose?.();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [overlay, open, onClose]);
  // A card is placed for where its row was, so it goes when the list moves or closes.
  useEffect(() => {
    if (!card) return;
    if (!visibleActive) return setCard(null);
    const hide = () => setCard(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [card, visibleActive]);
  const retained = catalogues.current.get(identity);
  const visible =
    state.identity === identity
      ? state
      : retained
        ? { ...retained, retained: true }
        : { items: [], pending: true };
  // Counts the gateway is still working out are asked for again when it says.
  useEffect(() => {
    if (!visibleActive || visible.pending || visible.error || !visible.retryAfterMs) return;
    const timer = setTimeout(
      () => load(null, false, true, visible.items.length),
      visible.retryAfterMs,
    );
    return () => clearTimeout(timer);
  }, [identity, visibleActive, visible.pending, visible.error, visible.items]);
  const focusSearch = () =>
    root.current?.querySelector("input[type=search]")?.focus({ preventScroll: true });
  const navigate = (next) => {
    focusSearch();
    setQuery("");
    setTrail(next);
  };
  const selectThis = (ref, depth) =>
    isDeviceRef(ref)
      ? t("filters.picker.selectThisDevice")
      : t("filters.picker.selectThis", { noun: fieldLevelNoun(field, depth) });
  const rootLabel = deviceLevel
    ? t("filters.picker.allDevices")
    : t("filters.picker.allItems", { nouns: fieldLevelNoun(field, 0, true) });
  const many = fieldNoun(field, true);
  const matching = (count) => t("filters.picker.matching", { count, n: formatNumber(count) });
  const keys = new Set(selected.map(scopeRefKey));
  const optionRefs = (item) => [item.ref, ...(item.relatedRefs ?? [])];
  const selectedOption = (item) => optionRefs(item).every((ref) => keys.has(scopeRefKey(ref)));
  const partialOption = (item) => !selectedOption(item) && optionRefs(item).some((ref) => keys.has(scopeRefKey(ref)));
  const toggleOption = (item) => {
    const remove = selectedOption(item);
    for (const ref of optionRefs(item)) {
      if (remove || !keys.has(scopeRefKey(ref))) onToggle(ref, { ...item, ref });
    }
  };
  const openable = (item) => browsable && (item.hasChildren || isDeviceRef(item.ref));
  return html`<section
    class=${`source-filter-picker${overlay ? " source-filter-picker-overlay" : ""}`}
    aria-label=${t("filters.picker.choose", { nouns: many })}
    ref=${root}
    onFocusOut=${(event) => {
      if (overlay && open && event.relatedTarget && !root.current?.contains(event.relatedTarget))
        onClose?.();
    }}
    onKeyDown=${(event) => {
      if (!overlay || !open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        restoringFocus.current = true;
        onClose?.();
        focusSearch();
        restoringFocus.current = false;
      }
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        const controls = [
          ...(results.current?.querySelectorAll("input[type=checkbox]:not(:disabled)") ?? []),
        ];
        if (!controls.length) return;
        event.preventDefault();
        const index = controls.indexOf(document.activeElement);
        controls[
          index < 0
            ? event.key === "ArrowDown"
              ? 0
              : controls.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + controls.length) % controls.length
        ]?.focus();
      }
    }}
  >
    <div class="filter-picker-search-row"><label class="source-filter-search"
      >${fieldSearchPrompt(field)}<input
        type="search"
        value=${query}
        maxlength="256"
        aria-expanded=${overlay ? open : undefined}
        aria-controls=${overlay ? resultsId : undefined}
        onFocus=${() => {
          if (!restoringFocus.current) onOpen?.();
        }}
        onInput=${(event) => {
          setQuery(event.currentTarget.value);
          onOpen?.();
        }}
    /></label>
    ${browsable ? html`<button type="button" class="btn-secondary" onClick=${() => { navigate([]); onOpen?.(); }}>${t("filters.picker.browse", { nouns: many })}</button>` : null}
    </div>
    <div class="source-filter-results" id=${resultsId} hidden=${overlay && !open} ref=${results}>
      ${
        browsable && !query
          ? html`<nav class="source-filter-breadcrumbs" aria-label=${t("filters.picker.location")}>
                <span class="source-filter-location">${t("filters.picker.location")}</span>
                ${location ? html`<button type="button" onClick=${() => navigate([])}>${rootLabel}</button>` : html`<span aria-current="location">${rootLabel}</span>`}${trail.map((item, index) => (index === trail.length - 1 ? html`<span aria-current="location">${item.label}</span>` : html`<button type="button" onClick=${() => navigate(trail.slice(0, index + 1))}>${item.label}</button>`))}
              </nav>
              ${field.insideText ? html`<p class="filter-option-hint">${field.insideText}</p>` : null}
              ${location ? html`<label class="source-filter-select-location"><input type="checkbox" checked=${keys.has(scopeRefKey(location.ref))} disabled=${disabled} onChange=${() => onToggle(location.ref, location.item)} /><span>${selectThis(location.ref, location.item.depth)}</span>${Number.isFinite(location.item.count) ? html`<small>${matching(location.item.count)}</small>` : null}</label>` : null}`
          : null
      }
      ${field.capability === "person" ? html`<p class="filter-option-hint">${t("filters.picker.personScope")}</p>` : null}
      ${visible.pending ? html`<${Loading} variant="compact" label=${t("filters.common.loading")} />` : null}
      ${
        visible.error
          ? html`<div role="status" class="source-filter-count-error">
              <p>${visible.error}</p>
              <button
                type="button"
                class="btn-secondary"
                onClick=${() => {
                  focusSearch();
                  load(null, false);
                }}
              >
                ${t("filters.common.tryAgain")}
              </button>
            </div>`
          : null
      }
      <ul class="source-filter-options">
        ${visible.items.map((item) => {
          const label = browsable && !query ? item.shortLabel || item.label : item.label;
          const described = personAddresses(item.ref).length > 0;
          const shown = described && card?.key === scopeRefKey(item.ref);
          return html`<li
            key=${scopeRefKey(item.ref)}
            onMouseEnter=${described ? (event) => showCard(item, event.currentTarget) : undefined}
            onMouseLeave=${described ? () => setCard(null) : undefined}
            onFocusIn=${described ? (event) => showCard(item, event.currentTarget) : undefined}
            onFocusOut=${described ? () => setCard(null) : undefined}
          >
            <label
              ><input
                type="checkbox"
                checked=${selectedOption(item)}
                ref=${(input) => { if (input) input.indeterminate = partialOption(item); }}
                aria-checked=${partialOption(item) ? "mixed" : undefined}
                disabled=${disabled}
                aria-label=${item.path?.join(" / ") || label}
                aria-describedby=${shown ? cardId : undefined}
                onChange=${() => toggleOption(item)}
              /><span>${label}${query && item.path?.length > 1 ? html`<small class="filter-option-path">${item.path.slice(0, -1).join(" / ")}</small>` : null}</span>${Number.isFinite(item.count) ? html`<small>${matching(item.count)}</small>` : html`<${CountSpinner} />`}</label
            >
            ${openable(item) ? html`<button type="button" class="btn-tiny" aria-label=${t("filters.picker.open", { label })} onClick=${() => navigate([...(query ? [] : trail), { ref: item.ref, label, item }])}><span aria-hidden="true">›</span></button>` : null}
          </li>`;
        })}
      </ul>
      ${!visible.pending && !visible.error && !visible.items.length ? html`<p>${query ? t("filters.picker.noMatch", { nouns: many }) : t("filters.picker.empty", { nouns: many })}</p>` : null}
      ${
        visible.nextCursor
          ? html`<button
              type="button"
              class="btn-secondary"
              disabled=${visible.pending}
              onClick=${() => {
                focusSearch();
                load(visible.nextCursor, true);
              }}
            >
              ${t("filters.picker.loadMore")}
            </button>`
          : null
      }
    </div>
    ${
      card
        ? html`<div
            class="source-filter-person-card"
            role="tooltip"
            id=${cardId}
            style=${{
              left: `${card.left}px`,
              top: card.top === undefined ? "auto" : `${card.top}px`,
              bottom: card.bottom === undefined ? "auto" : `${card.bottom}px`,
            }}
          >
            <strong>${card.label}</strong>
            <span>${t("filters.picker.matchedBy", { count: card.addresses.length, n: formatNumber(card.addresses.length) })}</span>
            <ul>
              ${card.addresses.slice(0, CARD_ADDRESSES).map((id) => html`<li key=${`${id.type}:${id.value}`}>${id.value}</li>`)}
            </ul>
            ${card.addresses.length > CARD_ADDRESSES ? html`<span>${t("filters.picker.andMore", { count: card.addresses.length - CARD_ADDRESSES, n: formatNumber(card.addresses.length - CARD_ADDRESSES) })}</span>` : null}
          </div>`
        : null
    }
  </section>`;
}

/** Each address type: its option label and an example value for its placeholder. */
const IDENTIFIER_CHOICES = {
  email: [() => t("filters.identifier.email"), "person@example.com"],
  domain: [() => t("filters.identifier.domain"), "example.com"],
  phone: [() => t("filters.identifier.phone"), "+15550100123"],
};

/** The field's prompt for each combination of address types it takes, in their fixed order. */
const IDENTIFIER_PROMPTS = {
  email: () => t("filters.identifier.addEmail"),
  domain: () => t("filters.identifier.addDomain"),
  phone: () => t("filters.identifier.addPhone"),
  "email domain": () => t("filters.identifier.addEmailDomain"),
  "email phone": () => t("filters.identifier.addEmailPhone"),
  "domain phone": () => t("filters.identifier.addDomainPhone"),
  "email domain phone": () => t("filters.identifier.addEmailDomainPhone"),
};

/**
 * An email, domain or phone number typed by hand. The gateway reads it into
 * its own spelling, or answers the sentence to show under the field.
 */
export function ExactIdentifierInput({
  types: declaredTypes,
  selected = [],
  onToggle,
  disabled = false,
}) {
  const types = declaredTypes.filter((item) => Object.hasOwn(IDENTIFIER_CHOICES, item));
  const promptKey = ["email", "domain", "phone"].filter((item) => types.includes(item)).join(" ");
  const prompt = IDENTIFIER_PROMPTS[promptKey]?.() ?? "";
  const [type, setType] = useState(types[0]);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  // One check at a time: a second press while the gateway reads the first is ignored.
  const inFlight = useRef(false);
  const typedType = types.includes(type) ? type : types[0];
  const add = async () => {
    if (inFlight.current || !typed.trim()) return;
    inFlight.current = true;
    setChecking(true);
    setError("");
    try {
      const result = await checkFilterIdentifier(typedType, typed);
      if (result?.identifier) {
        const ref = identifierRef(result.identifier);
        if (!selected.some((item) => scopeRefKey(item) === scopeRefKey(ref))) onToggle(ref);
        setTyped("");
      } else setError(result?.error || t("filters.identifier.checkError"));
    } catch (failure) {
      setError(filterApiError(failure, t("filters.identifier.checkError")));
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  };
  if (!types.length) return null;
  return html`<div class="source-filter-exact">
    <fieldset class="source-filter-typed" disabled=${disabled}>
      <legend>${prompt}</legend>
      <select
        hidden=${types.length === 1}
        aria-label=${t("filters.identifier.type")}
        value=${typedType}
        onChange=${(event) => {
          setType(event.currentTarget.value);
          setError("");
        }}
      >
        ${types.map((item) => html`<option value=${item}>${IDENTIFIER_CHOICES[item][0]()}</option>`)}
      </select>
      <input
        aria-label=${t("filters.identifier.value")}
        value=${typed}
        maxlength="512"
        placeholder=${IDENTIFIER_CHOICES[typedType][1]}
        onInput=${(event) => {
          setTyped(event.currentTarget.value);
          setError("");
        }}
        onKeyDown=${(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
      />
      <button type="button" class="btn-secondary" disabled=${checking} onClick=${add}>
        ${t("filters.identifier.add")}
      </button>
    </fieldset>
    <p class="filter-option-hint">${t("filters.identifier.exactOnly")}</p>
    ${error ? html`<p class="access-field-error" role="alert">${error}</p>` : null}
  </div>`;
}
