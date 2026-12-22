// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "./loading.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { sourceAccountOf } from "../lib/source-id.js";
import { Modal } from "./modal.js";
import { SourceFilterPicker, ExactIdentifierInput } from "./source-filter-picker.js";
import { SourceFilterTable } from "./source-filter-table.js";
import { SourceAccountHeader } from "./source-account-header.js";
import { CapabilityPill, FilterModePill } from "./access-pills.js";
import { FilterPreview, retryCountsLabel, useSourceFilterPreview } from "./source-filter-preview.js";
import { rememberScopeLabels, useScopeLabelGeneration } from "./source-filter-labels.js";
import {
  FilterFieldState,
  filterApiError,
  resyncForFilters,
  useSourceFilterEditor,
  waitingFieldGroups,
} from "./source-filter-fields.js";
import {
  cloneFilter,
  newSourcePolicy,
  editableSourcePolicy,
  filterDraftError,
  filterEditingOffNotice,
  filterModeAction,
  policyFilterMode,
  setFilterMode,
  toggleScopeRef,
  uneditableFilterNotice,
} from "./source-filter-state.js";
import { capabilityName, sourceId as accountIdOf, sourceLabel } from "./grant-builder-state.js";

/** A child draft never changes its parent until its exact current preview is applied. */
export function SourceFilterEditor({
  source,
  capability,
  accessLevel = "new",
  savedPolicy,
  enabled,
  onApply,
  onRemove,
  onClose,
}) {
  const sourceId = accountIdOf(source);
  const [draft, setDraft] = useState(() =>
    savedPolicy ? cloneFilter(savedPolicy) : newSourcePolicy(sourceId, capability, accessLevel),
  );
  const [step, setStep] = useState("mode");
  const [mode, setMode] = useState(savedPolicy ? policyFilterMode(savedPolicy) : "all");
  const [openField, setOpenField] = useState(null);
  const submitting = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [resync, setResync] = useState({ starting: false, error: "" });
  const heading = useRef(null);
  const pickerMemory = useRef(new Map());
  const initialSource = useRef(sourceId);
  const generation = useScopeLabelGeneration();
  const initialGeneration = useRef(generation);
  const currentSource =
    initialSource.current === sourceId && initialGeneration.current === generation;
  const editable = editableSourcePolicy(draft);
  const readOnly = !enabled || !editable;
  const selected = editable
    ? draft.rules[0].match
    : (draft.rules ?? []).flatMap((rule) => rule.match ?? []);
  const fields = useSourceFilterEditor(sourceId, {
    watch: true,
    expectChange: resync.starting,
  });
  const editor = fields.data;
  // An account that is no longer connected has no fields to pick from and shows no counts;
  // the gateway still names its saved entries.
  const connected = source.available !== false && editor?.connected !== false;
  // The gateway's sentence for an account whose fields cannot be offered: gone, never
  // synced, or kept by a device whose Omnesis is too old.
  const profileNotice = editor?.profileText
    ? html`<p class="source-filter-notice" role="status">${editor.profileText}</p>`
    : null;
  const preview = useSourceFilterPreview(
    sourceId,
    currentSource && mode !== "all" && selected.length && (step === "builder" || readOnly)
      ? draft
      : null,
  );
  const error = mode === "all" ? null : filterDraftError(draft);
  // A gone account's fields wait on nothing the owner can do; its notice says so once.
  const waiting = connected ? waitingFieldGroups(editor) : [];
  const ready = connected && !waiting.length ? (editor?.fields ?? []) : [];
  const filtersReady = ready.length > 0;
  const needsSync = waiting.some((group) => group.state.status === "needs-resync");
  // A saved restriction remains a draft until the owner explicitly replaces or removes it.
  const preparation = html`<div class="filter-preparation">
    ${!connected ? profileNotice : fields.error
      ? html`<div class="source-filter-count-error" role="status"><p>${fields.error}</p><button type="button" class="btn-secondary" onClick=${fields.reload}>${retryCountsLabel()}</button></div>`
      : !editor ? html`<${Loading} variant="compact" label=${t("filters.common.loading")} />` : profileNotice}
    ${waiting.map((group) => html`<section class="source-filter-field-state" key=${group.key} aria-label=${group.name}>
      <${FilterFieldState} source=${source} state=${group.state} starting=${resync.starting} error=${resync.error} onResync=${() => setConfirming(true)} confirming=${confirming} onCancel=${() => setConfirming(false)} onConfirm=${() => startResync()} />
    </section>`)}
  </div>`;
  const identifiers = ready.find((field) => field.capability === "person")?.identifiers ?? [];
  // A resync the owner started shows as starting until the gateway reports it.
  useEffect(() => {
    if (!needsSync) { submitting.current = false; setConfirming(false); }
    if (resync.starting && !needsSync)
      setResync({ starting: false, error: "" });
  }, [editor]);
  const startResync = async () => {
    if (submitting.current || !needsSync) return;
    submitting.current = true;
    setConfirming(false);
    setResync({ starting: true, error: "" });
    try {
      await resyncForFilters(source);
      fields.reload();
    } catch (failure) {
      submitting.current = false;
      setResync({
        starting: false,
        error: filterApiError(failure, t("filters.editor.resyncError")),
      });
    }
  };
  // A filter of an account that is gone can only lose items: there is nothing
  // to count, so removing some of what was saved is all that Apply needs.
  const narrowed =
    Boolean(savedPolicy) &&
    editable &&
    draft.rules[0].action === savedPolicy.rules?.[0]?.action &&
    selected.length > 0 &&
    selected.length < (savedPolicy.rules?.[0]?.match?.length ?? 0);
  // Counts never hold back Apply: the gateway checks the filter when the level is saved.
  const applyBlocked = connected ? !filtersReady || Boolean(error) : !narrowed;
  const title = readOnly
    ? t("filters.editor.titleSaved")
    : step === "mode"
      ? t("filters.editor.titleMode")
      : t("filters.editor.titleBuilder");
  const freshItems =
    preview.pending || preview.error
      ? []
      : (preview.data?.items ?? []).map((item) => (connected ? item : { ...item, count: null }));
  useEffect(() => {
    heading.current?.focus?.();
  }, [step]);
  useEffect(() => {
    if (initialSource.current !== sourceId || initialGeneration.current !== generation) onClose();
  }, [sourceId, generation]);
  const chooseMode = (next) => {
    setMode(next);
    if (next !== "all") setDraft(setFilterMode(draft, next));
  };
  const toggle = (ref, item) => {
    if (item) rememberScopeLabels(sourceId, [item]);
    setDraft((current) => toggleScopeRef(current, ref));
  };
  if (!currentSource) return null;
  return html`<${Modal}
    open
    onClose=${onClose}
    title=${title}
    ariaLabel=${t("filters.editor.ariaLabel", {
      title,
      source: sourceLabel(source) || t("filters.editor.sourceFallback"),
      account: sourceAccountOf(sourceId) || t("filters.account.connected"),
      capability: capabilityName(capability),
    })}
    size="lg"
    initialFocus=${() => heading.current}
  >
    <div class="source-filter-editor guided-filter-editor">
      <div class="filter-task-context">
        <${SourceAccountHeader} source=${source} />${step === "builder" && editable ? html`<${FilterModePill} action=${filterModeAction(mode)} />` : null}<${CapabilityPill}
          capability=${capability}
        />
      </div>
      <div class="filter-task-scroll">
        <h3 ref=${heading} tabindex="-1" class="sr-only">${title}</h3>
        ${readOnly ? html`<p class="source-filter-notice" role="status">${!enabled ? filterEditingOffNotice() : uneditableFilterNotice()}</p>` : null}
        ${
          !readOnly && step === "mode"
            ? html`<div class="source-filter-mode">
                ${[
                  ["all", t("filters.editor.modeAll"), t("filters.editor.modeAllDetail")],
                  ["only", t("filters.editor.modeOnly"), t("filters.editor.modeOnlyDetail")],
                  ["except", t("filters.editor.modeExcept"), t("filters.editor.modeExceptDetail")],
                ].filter(([id]) => id === "all" || filtersReady).map(
                  ([id, label, detail]) =>
                    html`<label
                      ><input
                        type="radio"
                        name="source-filter-mode"
                        checked=${mode === id}
                        onChange=${() => chooseMode(id)}
                      /><span><strong>${label}</strong><small>${detail}</small></span></label
                    >`,
                )}
                ${!filtersReady ? preparation : null}
                ${!filtersReady && savedPolicy && mode !== "all" ? html`<p class="source-filter-mode-note">${t("filters.editor.savedKept")}</p>` : null}
                ${savedPolicy && mode === "all" ? html`<p class="source-filter-mode-note">${t("filters.editor.removesSaved")}</p>` : null}
              </div>`
            : null
        }
        ${
          step === "builder" || readOnly
            ? html`<div class="filter-builder-stage">
                ${!readOnly ? html`<div class="filter-builder-inputs">
                      ${!filtersReady ? preparation : null}
                      ${
                        filtersReady
                          ? html`<div class="filter-builder-searches">
                              ${ready.map(
                                (field) =>
                                  html`<${SourceFilterPicker}
                                    key=${`${sourceId}:${field.field}`}
                                    source=${source}
                                    editor=${editor}
                                    field=${field}
                                    selected=${selected}
                                    onToggle=${toggle}
                                    overlay
                                    open=${openField === field.field}
                                    onOpen=${() => setOpenField(field.field)}
                                    onClose=${() => setOpenField(null)}
                                    memory=${pickerMemory.current}
                                  />`,
                              )}
                            </div>`
                          : null
                      }
                      ${filtersReady && identifiers.length ? html`<${ExactIdentifierInput} types=${identifiers} selected=${selected} onToggle=${toggle} />` : null}
                    </div>` : null}
                <div class="filter-selection-heading">
                  <strong>${t("filters.editor.selectedHeading")}</strong
                  ><span>${t("filters.editor.selectedCount", { count: selected.length, n: formatNumber(selected.length) })}</span>
                </div>
                ${selected.length ? html`<${SourceFilterTable}
                  source=${source}
                  refs=${selected}
                  items=${freshItems}
                  pending=${connected && preview.pending}
                  onRemove=${readOnly || (connected && !filtersReady) ? undefined : (ref) => toggle(ref)}
                />` : html`<p class="filter-selection-empty">${t("filters.editor.searchAbove")}</p>`}
                ${selected.length && connected ? html`<${FilterPreview} preview=${preview} />` : null}
                ${!readOnly && connected && error && selected.length ? html`<p class="access-field-error" role="alert">${error}</p>` : null}
              </div>`
            : null
        }
      </div>
      <footer class="source-filter-actions guided-filter-footer">
        <button type="button" class=${readOnly ? "btn-secondary" : "btn-ghost"} onClick=${onClose}>
          ${readOnly ? t("filters.editor.close") : t("filters.editor.cancel")}
        </button>
        ${
          !readOnly
            ? html`<span>
                ${
                  step === "builder"
                    ? html`<button
                        type="button"
                        class="btn-secondary"
                        onClick=${() => {
                          setOpenField(null);
                          setStep("mode");
                        }}
                      >
                        ${t("filters.editor.back")}
                      </button>`
                    : null
                }
                ${
                  step === "mode" && mode !== "all"
                    ? html`<button
                        type="button"
                        class="btn-primary"
                        disabled=${!filtersReady && connected && !savedPolicy}
                        onClick=${() => { if (filtersReady || savedPolicy || !connected) setStep("builder"); }}
                      >
                        ${!filtersReady && savedPolicy && !fields.pending ? t("filters.editor.viewSaved") : t("filters.editor.continue")}
                      </button>`
                    : html`<button
                        type="button"
                        class="btn-primary"
                        disabled=${mode !== "all" && applyBlocked}
                        onClick=${() => {
                          if (mode === "all") {
                            if (savedPolicy) onRemove();
                            else onClose();
                          } else if (!applyBlocked) onApply(draft);
                        }}
                      >
                        ${mode === "all" ? t("filters.editor.done") : t("filters.editor.apply")}
                      </button>`
                }
              </span>`
            : null
        }
      </footer>
    </div>
  <//>`;
}
