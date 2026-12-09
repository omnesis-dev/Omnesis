// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { useEffect, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { scopeRefKey } from "./source-filter-state.js";

// Display hints only. Counts, readiness and permission validation always come
// from a fresh exact-policy preview, never from these retained names.
const labels = new Map();
const LIMIT = 2048;
let generation = 0;
let version = 0;
const subscribers = new Set();
const notify = () => {
  version++;
  for (const subscriber of subscribers) subscriber();
};
export const scopeLabelGeneration = () => generation;
export function useScopeLabelGeneration() {
  const [current, setCurrent] = useState(generation);
  useEffect(() => {
    const update = () => setCurrent(generation);
    subscribers.add(update);
    update();
    return () => subscribers.delete(update);
  }, []);
  return current;
}
export function useScopeLabelVersion() {
  const [current, setCurrent] = useState(version);
  useEffect(() => {
    const update = () => setCurrent(version);
    subscribers.add(update);
    update();
    return () => subscribers.delete(update);
  }, []);
  return current;
}
export function rememberScopeLabels(sourceId, items = [], expectedGeneration = generation) {
  if (expectedGeneration !== generation) return;
  let changed = false;
  for (const item of items) {
    if (!item?.ref || typeof item.label !== "string" || !item.label.trim()) continue;
    const key = JSON.stringify([sourceId, scopeRefKey(item.ref)]);
    const prior = labels.get(key);
    const opaqueMissing =
      item.missing === true && item.ref.capability !== "person" && item.label === item.ref.id;
    const depth = Number.isInteger(item.depth) ? item.depth : prior?.depth;
    const value = {
      // A missing entry never named before keeps no label: it reads as a saved
      // selection in whatever language is active when it is shown.
      label: opaqueMissing ? (prior?.label ?? null) : item.label,
      missing: item.missing === true,
      ...(depth !== undefined ? { depth } : {}),
      ...(opaqueMissing && (!prior || prior.unavailable) ? { unavailable: true } : {}),
    };
    if (JSON.stringify(labels.get(key)) !== JSON.stringify(value)) changed = true;
    labels.delete(key);
    labels.set(key, value);
  }
  while (labels.size > LIMIT) labels.delete(labels.keys().next().value);
  if (changed) notify();
}
/**
 * The name to show for a filter entry: the one the gateway last gave it, a
 * person's own label, or a placeholder in the field's words until a name
 * arrives. `noun` is what the field calls one item, when the field is known.
 */
export function scopeDisplayLabel(sourceId, ref, noun = null) {
  const saved = labels.get(JSON.stringify([sourceId, scopeRefKey(ref)]));
  if (saved) return saved.label == null ? { ...saved, label: savedSelection() } : saved;
  if (ref.capability === "person") {
    const values = ref.identifiers?.map((id) => id.value) ?? [];
    return {
      label: ref.label || anyOf(values) || savedSelection(noun),
    };
  }
  return { label: savedSelection(noun), unavailable: true };
}
/** "a", "a or b", "a, b or c" in the active language. */
function anyOf(values) {
  return values.length > 1
    ? t("filters.list.or", { items: values.slice(0, -1).join(", "), last: values.at(-1) })
    : values[0];
}
function savedSelection(noun = null) {
  return noun
    ? t("filters.labels.savedNounSelection", { noun })
    : t("filters.labels.savedSelection");
}
export function clearScopeLabels() {
  generation++;
  labels.clear();
  notify();
}
