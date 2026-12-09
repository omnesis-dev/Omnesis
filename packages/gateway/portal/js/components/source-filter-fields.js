// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// An account's filterable fields, as the gateway's filter editor describes
// them: what each field calls its items, how it is picked, and whether a
// filter can use it yet. Every sentence about a field's state is the
// gateway's; this module only lays it out.

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getSourceFilterEditor, resyncSource } from "../api.js";
import { t } from "../lib/i18n.js";
import { scopeLabelGeneration, useScopeLabelGeneration } from "./source-filter-labels.js";
import { isDeviceRef } from "./source-filter-state.js";
import { sourceId as accountIdOf, sourceLabel } from "./grant-builder-state.js";

/** How long to wait before asking again about a field that is still changing, when the gateway names no time. */
export const EDITOR_POLL_MS = 5000;

/** The words for a filter error the gateway did not put in a sentence of its own. */
export function filterApiError(error, fallback) {
  return error?.serverMessage || fallback;
}

export const capitalized = (text) =>
  text ? `${text.charAt(0).toLocaleUpperCase()}${text.slice(1)}` : text;

/** What a field calls one of its items, or several. */
export function fieldNoun(field, many = false) {
  return (
    (many ? field?.noun?.many : field?.noun?.one) ||
    (many ? t("filters.fields.itemMany") : t("filters.fields.itemOne"))
  );
}

/**
 * What a tree field calls an item `depth` levels down: a word per level,
 * roots first, the last standing for every deeper level. A field without
 * levels, or an item whose depth is not known, gets the field's own noun.
 */
export function fieldLevelNoun(field, depth, many = false) {
  const levels = Array.isArray(field?.levels) && field.levels.length ? field.levels : null;
  const noun =
    levels && Number.isInteger(depth) && depth >= 0
      ? levels[Math.min(depth, levels.length - 1)]
      : null;
  return (many ? noun?.many : noun?.one) || fieldNoun(field, many);
}

/**
 * What a field's search says it looks through. A search reaches every level
 * of a tree, so a tree whose levels have names of their own names each, from
 * the deepest up: "Search repositories and owners". Any other field names its
 * items: "Search labels".
 */
export function fieldSearchPrompt(field) {
  const names = [];
  for (const level of [...(Array.isArray(field?.levels) ? field.levels : [])].reverse())
    if (level?.many && !names.includes(level.many)) names.push(level.many);
  return t("filters.fields.search", {
    names: names.length > 1 ? joinedNames(names) : fieldNoun(field, true),
  });
}

/** The typed address a person entry is, when it is one address shown as itself. */
export function exactIdentifier(ref) {
  const identifier =
    ref?.capability === "person" && ref.identifiers?.length === 1 ? ref.identifiers[0] : null;
  return identifier && ref.label === identifier.value ? identifier : null;
}

const IDENTIFIER_TYPES = {
  phone: () => t("filters.fields.typePhone"),
  email: () => t("filters.fields.typeEmail"),
  domain: () => t("filters.fields.typeDomain"),
};

/** A table row's type: "Label", "Person", "Phone", "Device", or the tree level the item sits at. */
export function refTypeLabel(field, ref, depth) {
  const exact = exactIdentifier(ref);
  if (exact) return IDENTIFIER_TYPES[exact.type]?.() ?? capitalized(exact.type);
  if (isDeviceRef(ref)) return t("filters.fields.typeDevice");
  if (!field && ref?.capability === "person") return t("filters.fields.typePerson");
  return capitalized(fieldLevelNoun(field, depth));
}

/**
 * Why a saved entry has no name from the account: the account no longer has
 * it, or the gateway has no list to name it from.
 */
export function missingEntryNote(item) {
  return item?.reason === "not-in-list"
    ? t("filters.fields.notInList")
    : t("filters.fields.nameUnavailable");
}

/** Whether a field can take new entries. */
export const fieldReady = (field) => field?.state?.status === "ready";

/** States the gateway moves out of by itself, so the editor asks again until they change. */
const CHANGING = new Set(["resyncing", "list-pending"]);

/** How long until the editor should be read again, or null when nothing in it is still changing. */
export function editorPollDelay(editor, forced = false) {
  if (!editor) return null;
  if (Number.isFinite(editor.retryAfterMs) && editor.retryAfterMs > 0) return editor.retryAfterMs;
  const changing = (editor.fields ?? []).some(
    (field) => CHANGING.has(field.state?.status) || field.counts?.status === "pending",
  );
  return changing || forced ? EDITOR_POLL_MS : null;
}

// One editor read per account is shared by every view that names its
// fields; a view that watches the account's states reads it again on its
// own schedule.
const editors = new Map();
const listeners = new Set();
const announce = (entry) => {
  for (const listener of listeners) listener(entry);
};

function editorEntry(sourceId, summary = false) {
  const key = JSON.stringify([scopeLabelGeneration(), sourceId, summary]);
  for (const stale of editors.keys())
    if (JSON.parse(stale)[0] !== scopeLabelGeneration()) editors.delete(stale);
  let entry = editors.get(key);
  if (!entry) {
    entry = { sourceId, summary, data: null, error: "", loading: false, generation: scopeLabelGeneration() };
    editors.set(key, entry);
  }
  return entry;
}

const editorQueue = [];
let activeEditorReads = 0;
const MAX_EDITOR_READS = 3;

function readEditor(entry) {
  if (entry.loading) return;
  entry.loading = true;
  editorQueue.push(entry);
  drainEditorReads();
}

function drainEditorReads() {
  if (activeEditorReads >= MAX_EDITOR_READS || !editorQueue.length) return;
  const entry = editorQueue.shift();
  if (entry.generation !== scopeLabelGeneration()) {
    entry.loading = false;
    drainEditorReads();
    return;
  }
  activeEditorReads++;
  Promise.resolve().then(() => getSourceFilterEditor(entry.sourceId, undefined, entry.summary))
    .then(
      (data) => {
        if (data?.sourceId !== entry.sourceId) throw new Error("mismatched editor");
        entry.data = data;
        entry.error = "";
      },
      (error) => {
        entry.error = filterApiError(error, t("filters.fields.loadError"));
      },
    )
    .catch(() => {
      entry.error = t("filters.fields.loadError");
    })
    .finally(() => {
      entry.loading = false;
      activeEditorReads--;
      drainEditorReads();
      if (entry.generation === scopeLabelGeneration()) {
        if (entry.refreshAgain) { entry.refreshAgain = false; readEditor(entry); }
        announce(entry);
      }
    });
}

/**
 * The filter editor of one account. `watch` reads it fresh when the view
 * opens and again while any field is still changing, or while `expectChange`
 * says the owner just asked for a change the gateway has not reported yet.
 */
export function useSourceFilterEditor(sourceId, { watch = false, expectChange = false, summary = false, refreshKey } = {}) {
  const generation = useScopeLabelGeneration();
  const [version, setVersion] = useState(0);
  const previousRefresh = useRef(refreshKey);
  const entry = sourceId ? editorEntry(sourceId, summary) : null;
  useEffect(() => {
    const update = (changed) => { if (changed === entry) setVersion((value) => value + 1); };
    listeners.add(update);
    return () => listeners.delete(update);
  }, [entry]);
  useEffect(() => {
    const changed = previousRefresh.current !== refreshKey;
    previousRefresh.current = refreshKey;
    if (entry && (watch || (!entry.data && !entry.error))) {
      if (changed && entry.loading) entry.refreshAgain = true;
      else readEditor(entry);
    }
  }, [sourceId, generation, watch, summary, refreshKey]);
  const delay = watch && entry && !entry.loading ? editorPollDelay(entry.data, expectChange) : null;
  useEffect(() => {
    if (delay == null || !entry) return;
    const timer = setTimeout(() => readEditor(entry), delay);
    return () => clearTimeout(timer);
  }, [entry, entry?.data, delay, version]);
  return {
    data: entry?.data ?? null,
    error: entry?.data ? "" : (entry?.error ?? ""),
    pending: Boolean(entry && !entry.data && !entry.error),
    reload: () => entry && readEditor(entry),
  };
}

/** A determinate bar for how far a resync has read. */
function ResyncProgress({ processed, total, label }) {
  const max = Math.max(1, Number(total) || 0);
  const value = Math.min(max, Math.max(0, Number(processed) || 0));
  return html`<progress class="source-filter-progress" max=${max} value=${value} aria-label=${label}></progress>`;
}

/** "labels", "labels and people", "labels, folders and people" in the active language. */
function joinedNames(names) {
  return names.length > 1
    ? t("filters.list.and", { items: names.slice(0, -1).join(", "), last: names.at(-1) })
    : names[0];
}

/**
 * The fields that cannot take new entries yet, as the blocks that explain
 * why, in field order. The account's resync — needed or running — is one
 * block for every field it covers, with the gateway's one sentence, placed
 * where the first of them would be; each other field has its own block. A
 * gateway that sends no account resync gives each field its own block.
 */
export function waitingFieldGroups(editor) {
  const resync = editor?.resync;
  const covered = new Set(resync?.fields ?? []);
  const groups = [];
  for (const field of editor?.fields ?? []) {
    if (fieldReady(field) && !covered.has(field.field)) continue;
    if (!covered.has(field.field)) {
      groups.push({ key: field.field, fields: [field], state: field.state ?? {} });
      continue;
    }
    if (groups.some((group) => group.resync)) continue;
    const fields = resync.fields
      .map((name) => editor.fields.find((item) => item.field === name))
      .filter(Boolean);
    groups.push({
      key: `resync\n${resync.fields.join("\n")}`,
      resync: true,
      fields,
      state: {
        status: resync.state,
        text: resync.text,
        processed: resync.processed,
        total: resync.total,
      },
    });
  }
  return groups.map((group) => ({
    ...group,
    name: capitalized(joinedNames(group.fields.map((field) => fieldNoun(field, true)))),
  }));
}

/**
 * Why fields cannot take new entries yet, in the gateway's words, with the
 * one action the owner can take: resync the account when its records are
 * too old for them. `state` is one field's state or the account's resync. `starting` is set once the owner has asked for that
 * resync and the gateway has not reported it running yet.
 */
export function FilterFieldState({ source, state, starting = false, error = "", onResync }) {
  const name = sourceLabel(source);
  if (state.status === "needs-resync" && !starting)
    return html`<div class="source-filter-state" role="status">
      <p>${state.text}</p>
      ${error ? html`<p class="access-field-error" role="alert">${error}</p>` : null}
      <button type="button" class="btn-secondary" onClick=${onResync}>
        ${t("filters.fields.resync", { source: name })}
      </button>
    </div>`;
  // A first read has no total to measure against: its count is in the sentence.
  if (state.status === "resyncing" && state.total == null)
    return html`<div class="source-filter-state" role="status">
      <p><span class="source-filter-spinner" aria-hidden="true"></span>${state.text}</p>
    </div>`;
  if (state.status === "resyncing")
    return html`<div class="source-filter-state" role="status">
      <p>${state.text}</p>
      <${ResyncProgress} processed=${state.processed} total=${state.total} label=${state.text} />
    </div>`;
  if (state.status === "needs-resync")
    return html`<div class="source-filter-state" role="status">
      <p><span class="source-filter-spinner" aria-hidden="true"></span>${t("filters.fields.resyncing", { source: name })}</p>
    </div>`;
  if (state.status === "list-pending")
    return html`<div class="source-filter-state" role="status">
      <p><span class="source-filter-spinner" aria-hidden="true"></span>${state.text}</p>
    </div>`;
  return html`<div class="source-filter-state" role="status"><p>${state.text}</p></div>`;
}

/** Start the in-place resync a field asked for. */
export async function resyncForFilters(source) {
  const sourceId = accountIdOf(source);
  const result = await resyncSource(sourceId, { mode: "in-place" });
  // The modal reloads its full editor. The page has a separate summary
  // cache, which must begin watching this resync as well.
  for (const entry of editors.values()) {
    if (!entry.summary || entry.sourceId !== sourceId || entry.generation !== scopeLabelGeneration()) continue;
    if (entry.loading) entry.refreshAgain = true;
    else readEditor(entry);
  }
  return result;
}

/** Filter readiness remains visible while the owner does other work. */
export function SourceFilterReadinessSummary({ sourceId, refreshKey }) {
  const { data, error, reload } = useSourceFilterEditor(sourceId, { watch: true, summary: true, refreshKey });
  if (error) return html`<div class="source-filter-readiness" role="status">
    <p>${error}</p><button type="button" class="btn-secondary" onClick=${reload}>${t("filters.common.tryAgain")}</button>
  </div>`;
  if (!data?.fields?.length) return null;
  const groups = waitingFieldGroups(data);
  return html`<div class="source-filter-readiness" role="status">
    ${groups.length
      ? groups.map((group) => html`<div key=${group.key}>
          <p>${group.state.text}</p>
          ${group.state.status === "resyncing" && group.state.total != null
            ? html`<${ResyncProgress} processed=${group.state.processed} total=${group.state.total} label=${group.state.text} />`
            : null}
        </div>`)
      : html`<p>${t("filters.fields.ready")}</p>`}
  </div>`;
}
