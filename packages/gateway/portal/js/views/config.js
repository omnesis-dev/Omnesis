// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Config view facade for Settings → Config.
 *
 * This module owns config loading, live refresh, draft staging, the shared
 * Save → review-diff → confirm flow, mode switching, and the raw JSON
 * editor. Recursive layout, records, and filtering live in
 * config-structured-form.js; leaf widgets, defaults, and field validation live
 * in config-field-controls.js; draft helpers and the review list live in
 * config-draft.js. Add behavior to the focused collaborator.
 */

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  getAdminConfig,
  getAdminConfigRaw,
  getAdminConfigStatus,
  getAdminConfigSchema,
  patchAdminConfig,
  putAdminConfig,
  getAdminSources,
} from "../api.js";
import { JsonEditor } from "../lib/json-editor.js";
import { Segmented } from "../components/segmented.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { StructuredForm } from "./config-structured-form.js";
import { PrivacyPolicyDiff } from "./policies/policy.js";
import { setRouteLeaveGuard } from "../lib/router.js";
import { t, tRich } from "../lib/i18n.js";
import {
  applyMergePatchToDraft,
  canonicalJson,
  diffConfigs,
  dirtyPathsFor,
  jsonEqual,
  mergePatchFromDiffs,
  parseRawText,
} from "./config-draft.js";

// ---------------------------------------------------------------------------
// Live-refresh event bridge
// ---------------------------------------------------------------------------

/**
 * Subscribe to config-change events from the gateway's admin SSE stream.
 * Re-invokes `onChange` any time another writer (CLI, vim, another tab)
 * mutates the file. EventSource carries the portal session cookie on the
 * same-origin `/admin/config/events` request and auto-reconnects across
 * gateway restarts or transient network errors.
 *
 * Returns an unsubscribe that closes the socket and stops reconnects.
 */
function connectConfigEvents(onChange) {
  if (typeof EventSource === "undefined") return () => {};
  const es = new EventSource("/admin/config/events", { withCredentials: true });
  es.addEventListener("message", (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (Array.isArray(msg?.changedPaths)) onChange();
    } catch { /* ignore parse errors */ }
  });
  return () => {
    es.close();
  };
}

export function isLatestConfigRefresh(sequence, latestSequence) {
  return sequence === latestSequence;
}

/**
 * Another writer changed the file while a save review was open. The review
 * stays open so the user sees what happened, but confirming is disabled
 * until they close it and re-review: the stored diff and payload reference
 * the older committed config and could silently revert the other writer's
 * keys. A closed review (null) stays closed.
 */
export function markReviewStale(review) {
  if (!review) return null;
  return { ...review, stale: true };
}

// ---------------------------------------------------------------------------
// Tiny helpers
// ---------------------------------------------------------------------------

function fmtPath(path) {
  return path || "/";
}

function renderErrors(errors) {
  if (!errors?.length) return null;
  return html`
    <ul class="config-errors">
      ${errors.map((e, i) => html`
        <li key=${i}><code>${fmtPath(e.path)}</code> ${e.message}</li>
      `)}
    </ul>
  `;
}

// ---------------------------------------------------------------------------
// Raw JSON editor
// ---------------------------------------------------------------------------

function RawEditor({ text, onTextChange, busy, serverErrors }) {
  // Client-side JSON check mirrors what the editor itself shows inline; we
  // surface it as a pill. The shared Save bar stays disabled until the text
  // parses — nothing here writes to the gateway directly. Read-only while a
  // save is in flight so typed-during-flight input can't be silently
  // discarded by the post-save draft clear.
  const parsed = parseRawText(text);
  const parseError = parsed.ok ? null : parsed.error;

  return html`
    <div class="config-raw">
      <div class="config-raw-toolbar">
        <span class=${`config-raw-status ${parseError ? "bad" : "good"}`}>
          ${parseError ? t("settings.config.jsonError", { error: parseError }) : t("settings.config.validJson")}
        </span>
      </div>
      ${serverErrors ? renderErrors(serverErrors) : null}
      <div class="config-raw-editor">
        <${JsonEditor} value=${text} onChange=${onTextChange} readOnly=${busy} />
      </div>
      <p class="config-raw-hint">
        ${t("settings.config.rawHint")}
      </p>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

export function ConfigView() {
  const [mode, setMode] = useState("structured");
  const [config, setConfig] = useState(null);
  const [schema, setSchema] = useState(null);
  const [version, setVersion] = useState(0);
  const [rawText, setRawText] = useState("");
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null);
  const [loadError, setLoadError] = useState(null);
  // Known bug: #88 — a rejected field keeps its server error until the
  // next mutation, Discard or an external change, even once it is corrected.
  const [serverErrors, setServerErrors] = useState(null);
  const [externalRevision, setExternalRevision] = useState(0);
  // Staged working copy. `draft` is the edited config object (null = clean);
  // `rawTextLocal` is the raw editor's uncommitted text (null = showing the
  // derived text). Both views edit the same draft: raw keystrokes that parse
  // adopt into it, structured edits fold into it, and mode switches need no
  // transfer. Unmounting (tab switch, route away) drops both unwritten.
  const [draft, setDraft] = useState(null);
  const [rawTextLocal, setRawTextLocal] = useState(null);
  // Open save-review modal: the diff plus what confirming persists.
  const [review, setReview] = useState(null);
  // Another writer touched the file while edits were staged. The draft is
  // kept; the review diff is computed against the latest committed config.
  const [externalNotice, setExternalNotice] = useState(false);
  const draftRef = useRef(null);
  const rawTextLocalRef = useRef(null);
  const configRef = useRef(null);
  useEffect(() => { draftRef.current = draft; }, [draft]);
  useEffect(() => { rawTextLocalRef.current = rawTextLocal; }, [rawTextLocal]);
  useEffect(() => { configRef.current = config; }, [config]);
  const configVersionRef = useRef(null);
  const patchInFlightRef = useRef(false);
  const pendingEventRefreshRef = useRef(false);
  const refreshSequenceRef = useRef(0);
  const successTimerRef = useRef(null);
  // Set of sourceIds the gateway reports as push-based (hosted on a phone
  // app). The Structured form uses it to disable the inert per-source knobs
  // (syncInterval, extractAttachments, …) for those sources. Derived field, so
  // the form gates without knowing any specific source name.
  const [pushBasedSources, setPushBasedSources] = useState(() => new Set());

  const clearSuccessTimer = () => {
    if (successTimerRef.current !== null) {
      clearTimeout(successTimerRef.current);
      successTimerRef.current = null;
    }
  };

  const refresh = async ({ fromEvent = false } = {}) => {
    if (fromEvent && patchInFlightRef.current) {
      pendingEventRefreshRef.current = true;
      return;
    }
    const sequence = ++refreshSequenceRef.current;
    try {
      const [c, r, s] = await Promise.all([getAdminConfig(), getAdminConfigRaw(), getAdminConfigStatus()]);
      if (!isLatestConfigRefresh(sequence, refreshSequenceRef.current)) return;
      const previousVersion = configVersionRef.current;
      const externalChange =
        fromEvent && previousVersion !== null && c.version !== previousVersion;
      setConfig(c.config);
      setVersion(c.version);
      configVersionRef.current = c.version;
      setRawText(r);
      setStatus(s);
      setLoadError(null);
      if (externalChange) {
        clearSuccessTimer();
        setServerErrors(null);
        setFlash(null);
        // Staged edits survive another writer's change: the form keeps
        // rendering the draft, and the toolbar diff recomputes against the
        // refreshed committed config. An open review stays open but goes
        // stale — confirming is disabled until it is closed and re-reviewed
        // against the latest base.
        if (draftRef.current !== null || rawTextLocalRef.current !== null) {
          setExternalNotice(true);
          setReview((prev) => markReviewStale(prev));
        }
        // Leaf editors use this token to discard a rejected local draft whose
        // committed value may be unchanged after external repair. The form's
        // search/filter/record state remains intact.
        setExternalRevision((revision) => revision + 1);
      }
    } catch (e) {
      if (!isLatestConfigRefresh(sequence, refreshSequenceRef.current)) return;
      setLoadError(e?.message ?? String(e));
    }
  };

  useEffect(() => { refresh(); }, []);
  useEffect(() => connectConfigEvents(() => refresh({ fromEvent: true })), []);
  useEffect(() => () => clearSuccessTimer(), []);
  // The schema descriptor is static (derived from the build's schema), so
  // fetch it once rather than on every config refresh.
  useEffect(() => { getAdminConfigSchema().then(setSchema).catch(() => {}); }, []);
  // Which sources are push-based — needed to gate the inert per-source knobs.
  // Registration changes are rare relative to config edits, so fetch once on
  // mount (best-effort; an empty set just means no knob is gated).
  useEffect(() => {
    getAdminSources()
      .then((res) => {
        const ids = (res.items || []).filter((s) => s.pushBased).map((s) => s.id);
        setPushBasedSources(new Set(ids));
      })
      .catch(() => {});
  }, []);

  const flashBanner = useMemo(() => {
    if (!flash) return null;
    return html`<div class=${`config-banner ${flash.kind}`}>${flash.message}</div>`;
  }, [flash]);

  const flashOk = (msg) => {
    clearSuccessTimer();
    const next = { kind: "success", message: msg };
    setFlash(next);
    successTimerRef.current = setTimeout(() => {
      setFlash((current) => (current === next ? null : current));
      successTimerRef.current = null;
    }, 2500);
  };
  const flashErr = (msg) => {
    clearSuccessTimer();
    setFlash({ kind: "error", message: msg });
  };

  // A structured field edit stages into the draft; nothing reaches the
  // gateway until Save + confirm. The raw buffer is cleared when it holds
  // the serialization of the pre-edit draft, so the Raw view reflects the
  // new draft; an out-of-sync buffer (invalid or diverged JSON the user
  // typed) is left alone for them to reconcile on return.
  function stagePatch(patch) {
    const before = draftRef.current ?? configRef.current;
    const next = applyMergePatchToDraft(before, patch);
    // Keystrokes now commit live: typing then deleting (or focusing and
    // blurring an untouched field) nets no change, so stage nothing and
    // keep Discard and the leave guard quiet on phantoms.
    if (jsonEqual(next, before)) return;
    setDraft(next);
    setRawTextLocal((prev) => {
      if (prev === null) return prev;
      try {
        return jsonEqual(JSON.parse(prev), before) ? null : prev;
      } catch {
        return prev;
      }
    });
  }

  // Raw keystrokes update the text buffer; states that parse adopt into the
  // shared draft so switching views never loses work. Echoes are ignored:
  // the editor re-fires onChange for its prop-sync overwrites (e.g. the
  // canonical text arriving after a save), which must not resurrect a draft.
  function handleRawTextChange(text) {
    const current = rawTextLocal ?? (draft ? `${JSON.stringify(draft, null, 2)}\n` : rawText);
    if (text === current) return;
    setRawTextLocal(text);
    try {
      setDraft(JSON.parse(text));
    } catch {
      // Keep the last valid draft; Save stays disabled until it parses.
    }
  }

  function discardDrafts() {
    setDraft(null);
    setRawTextLocal(null);
    setExternalNotice(false);
    setServerErrors(null);
    // A rejection banner describes the draft being dropped; a success flash
    // describes the committed state and stays.
    setFlash((current) => (current?.kind === "error" ? null : current));
    setReview(null);
    // Record editors hold unpersisted added keys outside the draft; the
    // token tells them to drop rows that never materialized server-side.
    setExternalRevision((revision) => revision + 1);
  }

  // One wrapper for both persistence paths: stale-refresh invalidation, the
  // in-flight guard that defers SSE refreshes, error mapping, and the
  // deferred-refresh drain. The `commit` callback runs the mutation and
  // settles committed state; it returns true when the gateway accepted it.
  async function runMutation(commit) {
    // A refresh that started before this mutation can only contain older
    // state. Invalidate it; an SSE event during the mutation is deferred and
    // fetches the authoritative snapshot afterward.
    refreshSequenceRef.current += 1;
    patchInFlightRef.current = true;
    setBusy(true);
    setServerErrors(null);
    try {
      return await commit();
    } catch (e) {
      flashErr(e?.message ?? String(e));
      return false;
    } finally {
      patchInFlightRef.current = false;
      setBusy(false);
      if (pendingEventRefreshRef.current) {
        pendingEventRefreshRef.current = false;
        void refresh({ fromEvent: true });
      }
    }
  }

  // PATCH persists the structured draft. An unparseable raw buffer is kept
  // (not cleared): it was never part of this payload, and dropping it would
  // surprise the user on return to Raw. The optimistic raw text avoids a
  // stale-text flash before the canonical refetch lands.
  async function submitPatch(patch) {
    await runMutation(async () => {
      const { ok, body } = await patchAdminConfig(patch);
      if (!ok) {
        setServerErrors(Array.isArray(body?.detail) ? body.detail : null);
        flashErr(body?.error || t("settings.config.validationFailed"));
        return false;
      }
      // Response carries the fresh config; skip the extra round-trip.
      setConfig(body.config);
      setVersion(body.version);
      configVersionRef.current = body.version;
      setDraft(null);
      setExternalNotice(false);
      setExternalRevision((revision) => revision + 1);
      // A raw buffer holding exactly the saved state is consumed; anything
      // else (unparseable keystrokes the draft never adopted) is kept for
      // the user to reconcile on return to Raw.
      setRawTextLocal((prev) => {
        if (prev === null) return prev;
        try {
          return jsonEqual(JSON.parse(prev), body.config) ? null : prev;
        } catch {
          return prev;
        }
      });
      setRawText(`${JSON.stringify(body.config, null, 2)}\n`);
      if (body.changedPaths?.length) {
        flashOk(t("settings.config.savedPaths", { count: body.changedPaths.length }));
      } else {
        flashOk(t("settings.config.alreadyUpToDate"));
      }
      // Pull the canonical text so the Raw tab reflects the latest write.
      try { setRawText(await getAdminConfigRaw()); } catch { /* best-effort */ }
      return true;
    });
  }

  // PUT persists the raw draft. The buffer is consumed by the save, so it
  // clears alongside the draft.
  async function submitPut(value) {
    await runMutation(async () => {
      const { ok, body } = await putAdminConfig(value);
      if (!ok) {
        setServerErrors(Array.isArray(body?.detail) ? body.detail : null);
        flashErr(body?.error || t("settings.config.validationFailed"));
        return false;
      }
      setConfig(body.config);
      setVersion(body.version);
      configVersionRef.current = body.version;
      setDraft(null);
      setRawTextLocal(null);
      setExternalNotice(false);
      setExternalRevision((revision) => revision + 1);
      setRawText(`${JSON.stringify(value, null, 2)}\n`);
      if (body.changedPaths?.length) {
        flashOk(t("settings.config.replaced"));
      } else {
        flashOk(t("settings.config.alreadyUpToDate"));
      }
      // Re-read the canonical text rather than trusting the echo.
      try { setRawText(await getAdminConfigRaw()); } catch { /* best-effort */ }
      return true;
    });
  }

  // Text the raw editor shows: uncommitted keystrokes first, then the
  // serialization of a structured draft, then the committed file text.
  const rawDisplayText = rawTextLocal ?? (draft ? `${JSON.stringify(draft, null, 2)}\n` : rawText);

  const rawParse = useMemo(() => {
    if (mode !== "raw") return null;
    return parseRawText(rawDisplayText);
  }, [mode, rawDisplayText]);

  // What Save would ask to confirm: the working copy (structured) or the
  // parsed raw text (raw) diffed against the committed config.
  const pendingDiffs = useMemo(() => {
    if (config === null) return [];
    if (mode === "structured") {
      if (!draft) return [];
      return diffConfigs(config, draft);
    }
    if (!rawParse?.ok) return [];
    return diffConfigs(config, rawParse.value);
  }, [mode, config, draft, rawParse]);

  // Mode-independent dirty set for the form's modified-field highlighting.
  const dirtyPaths = useMemo(
    () => dirtyPathsFor(config ?? {}, draft),
    [config, draft],
  );

  const hasStagedEdits = draft !== null || rawTextLocal !== null;
  const saveDisabled = busy || pendingDiffs.length === 0 || (mode === "raw" && !rawParse?.ok);

  // Leaving with staged edits discards them: the native dialog for reload /
  // tab-close (same precedent as the omnesis-md and policy editors), plus
  // the router guard for in-app navigation (settings tabs, sidebar).
  useEffect(() => {
    if (!hasStagedEdits) return undefined;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasStagedEdits]);

  useEffect(() => {
    setRouteLeaveGuard(
      hasStagedEdits
        ? () => t("settings.config.leaveGuard")
        : null,
    );
    return () => setRouteLeaveGuard(null);
  }, [hasStagedEdits]);

  const openReview = () => {
    if (saveDisabled) return;
    // A root-level diff (the whole document replaced — only reachable from
    // raw text that parses to a non-object) is not expressible as a merge
    // patch, so even Structured persists it with a full PUT.
    const rootReplaced = pendingDiffs.some((entry) => entry.path.length === 0);
    const candidate = mode === "raw" ? rawParse.value : draft;
    if (mode === "raw" || rootReplaced) {
      setReview({
        diffs: pendingDiffs,
        saveKind: "put",
        payload: candidate,
        beforeText: canonicalJson(config),
        afterText: canonicalJson(candidate),
      });
    } else {
      setReview({
        diffs: pendingDiffs,
        saveKind: "patch",
        payload: mergePatchFromDiffs(pendingDiffs),
        beforeText: canonicalJson(config),
        afterText: canonicalJson(candidate),
      });
    }
  };

  const confirmReview = () => {
    const current = review;
    setReview(null);
    if (!current) return;
    if (current.saveKind === "patch") void submitPatch(current.payload);
    else void submitPut(current.payload);
  };

  if (loadError) {
    return html`
      <div class="config-view">
        <div class="config-banner error">${t("settings.config.loadFailed", { error: loadError })}</div>
      </div>
    `;
  }

  if (config === null) {
    return html`<div class="config-view"><${Loading} variant="cards" label=${t("settings.config.loadingConfig")} /></div>`;
  }

  return html`
    <div class="config-view">
      <header class="config-header">
        <div>
          <p class="config-subtitle">
            ${tRich("settings.config.subtitle", { path: html`<code>~/.config/omnesis/omnesis.json</code>` })}
          </p>
        </div>
        <div class="config-version">${t("settings.config.version", { version })}</div>
      </header>

      ${flashBanner}
      ${externalNotice && hasStagedEdits ? html`
        <div class="config-banner notice">
          ${t("settings.config.externalNotice")}
        </div>
      ` : null}

      <div class="config-toolbar">
        <div class="config-toolbar-mode">
          <span class="segmented-row-label">${t("settings.config.editAs")}</span>
          <${Segmented}
            options=${[
              { value: "structured", label: t("settings.config.modeStructured") },
              { value: "raw", label: t("settings.config.modeRaw") },
            ]}
            value=${mode}
            onChange=${setMode}
          />
        </div>
        <div class="config-toolbar-actions">
          <span class="config-savebar-status">
            ${busy
              ? t("settings.config.saving")
              : pendingDiffs.length === 0
                ? (mode === "raw" && rawTextLocal !== null && !rawParse?.ok
                  ? t("settings.config.invalidJsonStatus")
                  : t("settings.config.noChanges"))
                : t("settings.config.unsavedChanges", { count: pendingDiffs.length })}
          </span>
          <button type="button" class="btn-secondary" onClick=${discardDrafts} disabled=${busy || !hasStagedEdits}>${t("settings.config.discard")}</button>
          <button type="button" class="btn-primary" onClick=${openReview} disabled=${saveDisabled}>${t("settings.config.save")}</button>
        </div>
      </div>

      ${mode === "structured"
        ? html`<${StructuredForm}
            schema=${schema}
            config=${draft ?? config}
            onPatch=${stagePatch}
            busy=${busy}
            lastError=${status?.ok === false ? status.lastError : null}
            pushBasedSources=${pushBasedSources}
            serverErrors=${serverErrors}
            reconcileToken=${externalRevision}
            dirtyPaths=${dirtyPaths}
          />`
        : html`<${RawEditor}
            text=${rawDisplayText}
            onTextChange=${handleRawTextChange}
            busy=${busy}
            serverErrors=${serverErrors}
          />`}

      <${ConfirmModal}
        open=${!!review}
        title=${review ? t("settings.config.reviewTitle", { count: review.diffs.length }) : ""}
        body=${review ? html`<div>
          ${review.stale ? html`<p class="config-banner notice">
            ${t("settings.config.reviewStale")}
          </p>` : null}
          <p>${t("settings.config.diffLegend")}</p>
          <${PrivacyPolicyDiff} before=${review.beforeText} after=${review.afterText} label=${t("settings.config.diffLabel")} />
        </div>` : null}
        confirmLabel=${t("settings.config.confirmSave")}
        confirmDisabled=${busy || review?.stale}
        cancelDisabled=${busy}
        onCancel=${() => setReview(null)}
        onConfirm=${confirmReview}
      />
    </div>
  `;
}
