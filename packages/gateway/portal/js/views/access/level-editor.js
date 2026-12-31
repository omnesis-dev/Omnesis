// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Access-level pages own persistence, revision conflicts and draft lifetime.
// Focused decision components render the create path and targeted edits.

import { html } from "htm/preact";
import { Fragment } from "preact";
import { t } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "preact/hooks";

import { expectedFilterRevisions } from "../../components/source-filter-state.js";
import { createAccessLevel, updateAccessLevel, getAccessOverview } from "../../api.js";
import {
  defaultPolicyFamilyId,
  newGrantRule,
  serializeGrantRules,
  serializeNewAuthorityRules,
  newAuthorityFilterError,
  validateGrantRules,
  keepsWatches,
} from "../../components/grant-builder-state.js";
import { LevelFlow } from "./level-flow.js";
import { useLevelExitGuard } from "./level-exit-guard.js";
import { directMirrorsAnswer, sameDecision } from "./level-flow-state.js";
import { levelNameTakenMessage, LevelNameField, validNewLevelName } from "./name-fields.js";
import { PageHeader } from "./page-header.js";
import {
  accessRules,
  errorMessage,
  levelDevices,
  overviewPolicies,
} from "./shared.js";

/**
 * The lock a page holds on its draft while it saves. `inFlightRef` is set the
 * moment a save starts, since the disabled controls only follow on the next
 * render; `whenIdle(set)` is `set`, ignored while the draft is locked.
 */
function useDraftLock(busy) {
  const inFlightRef = useRef(false);
  const locked = () => inFlightRef.current || busy;
  const whenIdle = (set) => (next) => {
    if (!locked()) set(next);
  };
  return { inFlightRef, locked, whenIdle };
}

const changedElsewhereMessage = () => t("access.levelEditor.changedElsewhere");
/** Shown for a refused selection when the gateway does not say why. */
const invalidSelectionMessage = () => t("access.levelEditor.invalidSelection");

/**
 * @param {object} props
 * @param {object} props.level        the level as the overview lists it.
 * @param {Array<{ id: string, name: string }>} props.connections  the connections using it.
 * @param {() => Promise<void>} props.onGone  re-reads the overview when the level no longer exists.
 */
export function LevelEditorPage({
  level,
  connections,
  overview,
  offerWatches = false,
  onSaved,
  onConflict,
  onGone,
  onClose,
  headingRef,
}) {
  const policies = overviewPolicies(overview);
  const sources = overview.sources ?? [];
  const [baseline, setBaseline] = useState(level);
  const initial = accessRules(baseline, overview);
  const [value, setValue] = useState(initial);
  const [name, setName] = useState(baseline.name);
  const [step, setStep] = useState("overview");
  // A saved Direct that reads exactly what Answer uses opens linked to it.
  const [linkDirect, setLinkDirect] = useState(() => directMirrorsAnswer(initial));
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const savedRef = useRef(false);
  const reloadController = useRef(null);
  const { inFlightRef, locked, whenIdle } = useDraftLock(busy);
  const validationError = validateGrantRules(value, sources);
  // The level's name is one of its decisions; other levels' names are taken.
  const otherLevels = (overview.levels ?? []).filter((candidate) => candidate.id !== baseline.id);
  const renamed = name.trim() !== baseline.name;
  const nameValid = validNewLevelName(name, otherLevels);
  const unchanged = sameDecision(initial, value) && !renamed;
  const exit = useLevelExitGuard(!unchanged, busy, onClose, inFlightRef);
  // The draft as it stood when the open decision was entered, and the page it
  // was entered from: cancelling the decision returns to both.
  const entered = useRef(null);
  const hub = step === "overview" || step === "changes";
  const moveTo = (target) => {
    if (locked()) return;
    // Direct switched on goes straight on to the sources it reads.
    const next =
      step === "permissions" && target === "overview" && value.direct && !entered.current?.value.direct
        ? "direct-data"
        : target;
    if (hub && next !== "overview" && next !== "changes")
      entered.current = { from: step, value, linkDirect, name };
    setStep(next);
  };
  const cancelDecision = () => {
    if (locked()) return;
    const origin = entered.current;
    entered.current = null;
    if (origin) {
      setValue(origin.value);
      setLinkDirect(origin.linkDirect);
      setName(origin.name);
    }
    setStep(origin?.from ?? "overview");
  };

  useEffect(() => {
    return () => {
      mounted.current = false;
      reloadController.current?.abort();
    };
  }, []);
  // The page keeps reading the level while it is open, so a change made
  // elsewhere is said here before the owner reaches Save.
  useEffect(() => {
    if (level.revision !== baseline.revision && !savedRef.current) {
      setStale(true);
      setError(changedElsewhereMessage());
    }
  }, [level.revision, baseline.revision]);

  async function reloadLatest() {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const controller = new AbortController();
    reloadController.current?.abort();
    reloadController.current = controller;
    setBusy(true);
    try {
      const fresh = await getAccessOverview(controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      const current = fresh.levels?.find((candidate) => candidate.id === baseline.id);
      if (!current) {
        await onGone();
        return;
      }
      await onConflict();
      if (!mounted.current || controller.signal.aborted) return;
      setBaseline(current);
      const latest = accessRules(current, fresh);
      setValue(latest);
      setName(current.name);
      setLinkDirect(directMirrorsAnswer(latest));
      setStale(false);
      setError("");
      entered.current = null;
      setStep("overview");
    } catch (error) {
      if (!controller.signal.aborted && mounted.current)
        setError(
          errorMessage(
            error,
            t("access.levelEditor.reloadErrorKept"),
          ),
        );
    } finally {
      inFlightRef.current = false;
      if (mounted.current && !controller.signal.aborted) setBusy(false);
    }
  }

  async function save() {
    if (validationError || stale || unchanged || !nameValid || inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      await updateAccessLevel(baseline.id, {
        expectedRevision: baseline.revision,
        ...(renamed ? { name: name.trim() } : {}),
        ...(sameDecision(initial, value)
          ? {}
          : {
              expectedFilterRevisions: expectedFilterRevisions(initial),
              rules: serializeGrantRules(value),
            }),
      });
      if (!mounted.current) return;
      savedRef.current = true;
      exit.saved();
      await onSaved();
      if (mounted.current) onClose();
    } catch (error) {
      if (!mounted.current) return;
      if (error?.serverMessage === "invalid-selection") {
        setError(error.serverDetail || invalidSelectionMessage());
      } else if (error?.status === 409 && error?.serverMessage !== "level-in-use") {
        setStale(true);
        setError(changedElsewhereMessage());
      } else if (error?.serverMessage === "level-name-taken") {
        setError(levelNameTakenMessage());
      } else if (error?.status === 404) {
        await onGone();
      } else if (error?.serverMessage === "level-in-use") {
        setError(t("access.levelEditor.levelInUseError"));
      } else {
        setError(errorMessage(error, t("access.levelEditor.updateError")));
      }
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }

  const count = connections.length;
  const devices = levelDevices(level);
  return html`<${Fragment}><div class="access-editor-page">
    <${PageHeader}
      eyebrow=${t("access.levelEditor.eyebrow")}
      title=${t("access.levelEditor.editTitle", { name: level.name })}
      busy=${busy}
      backTo=${step === "overview" ? "access" : level.name}
      onClose=${step === "overview" ? exit.close : hub ? () => moveTo("overview") : cancelDecision}
      headingRef=${headingRef}
    />
    <${LevelFlow}
      initial=${initial}
      step=${step}
      onStep=${moveTo}
      rules=${value}
      sourceFiltersEnabled=${overview.sourceFilters?.enabled === true}
      accessLevel=${level.id}
      onRules=${whenIdle(setValue)}
      sources=${sources}
      policies=${policies}
      linkDirect=${linkDirect}
      onLinkDirect=${whenIdle(setLinkDirect)}
      disabled=${busy}
      offerWatches=${offerWatches}
      isLocked=${locked}
      error=${error || (step === "changes" ? validationError : "")}
      impact=${html` <section
        class="access-impact"
        aria-label=${t("access.levelEditor.impactAria")}
      >
        <strong>${t("access.levelEditor.affected")}</strong>
        ${
          count || devices.length
            ? html`<ul>
                  ${connections.map((connection) => html`<li key=${connection.id}>${connection.name}</li>`)}
                  ${devices.map((device) => html`<li key=${device.id}>${device.name} <span class="portal-pill">${t("access.levelEditor.integrationPill")}</span></li>`)}
                </ul>
                <p>${t("access.levelEditor.impactNote")}</p>
                ${
                  keepsWatches(initial) && !keepsWatches(value)
                    ? html`<p class="access-impact-watches">${t("access.levelEditor.impactWatchesNote")}</p>`
                    : null
                }`
            : html`<p>${t("access.list.noConnectionsYet")}</p>`
        }
      </section>`}
      unchanged=${unchanged}
      name=${{
        value: name,
        initial: baseline.name,
        valid: nameValid,
        field: html`<div class="access-level-name-form">
          <${LevelNameField}
            id="access-edit-level-name"
            value=${name}
            onInput=${whenIdle(setName)}
            levels=${otherLevels}
            disabled=${busy}
          />
        </div>`,
      }}
      recovery=${stale ? html`<button type="button" class="btn-secondary guided-conflict-recovery" disabled=${busy} onClick=${reloadLatest}>${t("access.levelEditor.reloadDiscard")}</button>` : null}
      leadAction=${step === "changes" ? null : html`<button type="button" class="btn-ghost" disabled=${busy} onClick=${hub ? exit.close : cancelDecision}>${t("access.levelEditor.cancel")}</button>`}
      finalAction=${html`<button type="button" class="btn-primary" disabled=${busy || stale || unchanged || !nameValid || Boolean(validationError)} onClick=${save}>${busy ? t("access.levelEditor.saving") : t("access.levelEditor.saveChanges")}</button>`}
    />
  </div>
    ${exit.confirmation}
  <//>`;
}

/** Guided decisions, followed by naming and review. `onCreated(level)` follows a save. */
export function NewLevelPage({ overview, offerWatches = false, onCreated, onClose, headingRef }) {
  const policies = overviewPolicies(overview);
  const sources = overview.sources ?? [];
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [value, setValue] = useState(() => ({
    answer: newGrantRule("answer", defaultPolicyFamilyId(policies, overview.defaultPolicyFamilyId)),
  }));
  const [step, setStep] = useState("permissions");
  const [linkDirect, setLinkDirect] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { inFlightRef, locked, whenIdle } = useDraftLock(busy);
  const mounted = useRef(true);
  // A name a listed level already has is refused while it is typed; the
  // gateway's own refusal stays the backstop for a level created meanwhile.
  const levels = overview.levels ?? [];
  const creationError = newAuthorityFilterError(value, overview.sourceFilters?.enabled === true);
  const ready =
    validNewLevelName(name, levels) && !creationError && !validateGrantRules(value, sources);
  const initialDraft = useRef(value);
  const exit = useLevelExitGuard(
    Boolean(name.trim()) || !sameDecision(initialDraft.current, value),
    busy,
    onClose,
    inFlightRef,
  );

  useEffect(() => {
    return () => {
      mounted.current = false;
    };
  }, []);

  // Navigation preserves the draft; name validation belongs to its final step.
  const moveTo = (next) => {
    if (locked()) return;
    setStep(next);
  };

  async function create() {
    if (!ready) {
      setNameTouched(true);
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await createAccessLevel({
        name: name.trim(),
        rules: serializeNewAuthorityRules(value),
      });
      if (!mounted.current) return;
      exit.saved();
      await onCreated(result?.level ?? { name: name.trim() });
      if (mounted.current) onClose();
    } catch (error) {
      if (!mounted.current) return;
      setError(
        error?.serverMessage === "level-name-taken"
          ? levelNameTakenMessage()
          : error?.serverMessage === "invalid-selection"
            ? error.serverDetail || invalidSelectionMessage()
            : errorMessage(error, t("access.levelEditor.createError")),
      );
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }

  return html`<${Fragment}><div class="access-editor-page">
    <${PageHeader}
      eyebrow=${t("access.levelEditor.eyebrow")}
      title=${t("access.levelEditor.newTitle")}
      busy=${busy}
      onClose=${exit.close}
      headingRef=${headingRef}
    />
    <${LevelFlow}
      step=${step}
      onStep=${moveTo}
      rules=${value}
      isNew
      sourceFiltersEnabled=${overview.sourceFilters?.enabled === true}
      onRules=${whenIdle(setValue)}
      sources=${sources}
      policies=${policies}
      linkDirect=${linkDirect}
      onLinkDirect=${whenIdle(setLinkDirect)}
      disabled=${busy}
      offerWatches=${offerWatches}
      isLocked=${locked}
      error=${error || creationError || (step === "review" ? validateGrantRules(value, sources) : "")}
      review=${html`<div class="access-level-name-form">
        <${LevelNameField}
          id="access-new-level-name"
          value=${name}
          onInput=${whenIdle((next) => {
            setName(next);
            setNameTouched(true);
          })}
          levels=${levels}
          touched=${nameTouched}
          disabled=${busy}
        />
      </div>`}
      leadAction=${html`<button type="button" class="btn-ghost" disabled=${busy} onClick=${exit.close}>${t("access.levelEditor.cancel")}</button>`}
      finalAction=${html`<button type="button" class="btn-primary" disabled=${busy || !ready} onClick=${create}>${busy ? t("access.levelEditor.creating") : t("access.levelEditor.createBtn")}</button>`}
    />
  </div>
    ${exit.confirmation}
  <//>`;
}
