// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { scopeDisplayLabel, useScopeLabelVersion } from "./source-filter-labels.js";
import { isDeviceRef, refField, scopeRefKey } from "./source-filter-state.js";
import {
  exactIdentifier,
  fieldNoun,
  missingEntryNote,
  refTypeLabel,
  useSourceFilterEditor,
} from "./source-filter-fields.js";
import { sourceId } from "./grant-builder-state.js";

/** Stands where a count will appear. */
export function CountSpinner() {
  return html`<span class="source-filter-spinner" role="img" aria-label=${t("filters.table.counting")}></span>`;
}

/** What stands for a filter's counts while they are worked out. */
export function CountingRecords() {
  return html`<${CountSpinner} />${t("filters.table.countingRecords")}`;
}

/** The name a saved entry is shown by when no list has named it yet. */
function entryDisplay(id, ref, editor) {
  const field = refField(editor, ref);
  const display = scopeDisplayLabel(id, ref, field ? fieldNoun(field) : null);
  if (display.unavailable && isDeviceRef(ref)) {
    const device = editor?.devices?.find((item) => item.id === ref.device);
    if (device) return { ...display, label: device.name, unavailable: false };
  }
  return display;
}

function entryLabel(ref, item, display) {
  return exactIdentifier(ref)?.value ||
    (item?.label && !(item.missing && item.label === ref.id) ? item.label : display.label);
}

/** Use the same label and fallback as the expanded table, including for disconnected accounts. */
export function FilterEntrySummary({ source, entry, item }) {
  useScopeLabelVersion();
  const id = sourceId(source);
  const { data: editor } = useSourceFilterEditor(id);
  const display = entryDisplay(id, entry, editor);
  const type = refTypeLabel(refField(editor, entry), entry, item?.depth ?? display.depth);
  return html`${type} · ${entryLabel(entry, item, display)}${item?.missing ? ` · ${missingEntryNote(item)}` : ""}`;
}

/**
 * Counts and names describe selections; this component never validates a grant.
 * `marks` tags a row, by its reference key, as "added" or "removed".
 */
export function SourceFilterTable({
  source,
  refs = [],
  comparisonRefs = [],
  items = [],
  onRemove,
  disabled = false,
  pending = false,
  marks,
}) {
  useScopeLabelVersion();
  const id = sourceId(source);
  const { data: editor } = useSourceFilterEditor(id);
  const byRef = new Map(items.map((item) => [scopeRefKey(item.ref), item]));
  const knownDepth = (ref) => {
    const depth = byRef.get(scopeRefKey(ref))?.depth ?? entryDisplay(id, ref, editor).depth;
    return Number.isInteger(depth) ? depth : undefined;
  };
  const identitiesByName = new Map();
  for (const ref of [...refs, ...comparisonRefs]) {
    if (typeof ref.id !== "string") continue;
    const display = entryDisplay(id, ref, editor);
    const item = byRef.get(scopeRefKey(ref));
    const name =
      item?.label && !(item.missing && item.label === ref.id)
        ? item.label
        : display.unavailable
          ? null
          : display.label;
    if (!name) continue;
    const key = JSON.stringify([ref.field, name]);
    if (!identitiesByName.has(key)) identitiesByName.set(key, new Set());
    identitiesByName.get(key).add(ref.id);
  }
  return html`<div class="compact-filter-table-wrap">
    <table class="compact-filter-table" aria-label=${t("filters.table.ariaLabel")}>
      <thead>
        <tr>
          <th scope="col">${t("filters.table.type")}</th>
          <th scope="col">${t("filters.table.value")}</th>
          <th scope="col" class="compact-filter-count">${t("filters.table.matches")}</th>
          ${onRemove ? html`<th scope="col"><span class="sr-only">${t("filters.table.actions")}</span></th>` : null}
        </tr>
      </thead>
      <tbody>
        ${refs.map((ref) => {
          const item = byRef.get(scopeRefKey(ref));
          const display = entryDisplay(id, ref, editor);
          const label = entryLabel(ref, item, display);
          const ambiguous =
            typeof ref.id === "string" &&
            identitiesByName.get(JSON.stringify([ref.field, label]))?.size > 1;
          const count = Number.isFinite(item?.count) && item.count >= 0 ? item.count : null;
          const mark = marks?.get(scopeRefKey(ref));
          return html`<tr key=${scopeRefKey(ref)} class=${mark ? `is-${mark}` : undefined}>
            <td class="compact-filter-kind">${refTypeLabel(refField(editor, ref), ref, knownDepth(ref))}</td>
            <td class="compact-filter-value">
              <span class="compact-filter-name">${label}</span>${item?.unreadableIdentifiers?.length ? html`<small>${t("filters.table.unreadableIdentifiers", { count: item.unreadableIdentifiers.length, values: item.unreadableIdentifiers.join(", ") })}</small>` : null}${mark ? html`<span class="compact-filter-diff">${mark === "added" ? t("filters.table.added") : t("filters.table.removed")}</span>` : null}${ambiguous ? html`<small class="compact-filter-ref">${t("filters.table.selectionId", { id: ref.id })}</small>` : null}${item?.missing ? html`<small>${missingEntryNote(item)}</small>` : display.unavailable ? html`<small>${pending ? t("filters.table.loadingName") : t("filters.table.nameUnavailableSaved")}</small>` : null}
            </td>
            <td
              class="compact-filter-count"
              aria-label=${count == null ? t("filters.table.countUnavailable") : undefined}
            >
              ${count == null ? (pending ? html`<${CountSpinner} />` : "—") : formatNumber(count)}
            </td>
            ${
              onRemove
                ? html`<td class="compact-filter-action">
                    <button
                      type="button"
                      class="compact-filter-remove"
                      disabled=${disabled}
                      aria-label=${t("filters.table.removeItem", { label })}
                      title=${t("filters.table.remove")}
                      onClick=${() => {
                        if (!disabled) onRemove(ref);
                      }}
                    >
                      <svg
                        aria-hidden="true"
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.6"
                        stroke-linecap="round"
                      >
                        <path d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </button>
                  </td>`
                : null
            }
          </tr>`;
        })}
        ${
          !refs.length
            ? html`<tr>
                <td colspan=${onRemove ? 4 : 3} class="compact-filter-empty">
                  ${t("filters.table.empty")}
                </td>
              </tr>`
            : null
        }
      </tbody>
    </table>
  </div>`;
}
