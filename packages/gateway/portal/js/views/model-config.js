// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The Models configuration flows, shared by the capability page and the
// Backends page:
//
//   • ModelConfigModal   — "Choose a <capability> model": a grid of backend
//                          options (Local, presets, custom HTTP backends,
//                          Codex, Claude Code, Anthropic, + Other server;
//                          for the Decision model, the picker of
//                          `decision-models.js` instead), each leading to the
//                          model selection (configuring the backend inline
//                          first when it isn't set up yet).
//   • AddBackendModal    — "Add a backend": every provider, whatever it
//                          serves, in configure-only mode (no Local, no model
//                          selection at the end).
//   • BackendForm        — one provider's form, shared by both: name, URLs,
//                          the one key, and for the Decision model its model.
//
// Backends are global, so both flows read and write the same backend set: a
// backend you add anywhere is immediately available to every capability.

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getModelCredentialsStatus, getRecentModels, probeBackendDecisionModels, probeDecisionEndpoint } from "../api.js";
import { CloudInferenceConsentModal } from "../components/cloud-inference-consent.js";
import { CopyBlock, CopyValue } from "../components/copy-button.js";
import { endpointConsent } from "../lib/cloud-inference.js";
import { Modal } from "../components/modal.js";
import { t, tRich, getLocale } from "../lib/i18n.js";
import { ProviderIcon } from "../components/provider-icon.js";
import { BackendOptionCard, Monogram, ProviderLogo, LOCAL_GLYPH, NATIVE_GLYPH, TYPESAFE_GLYPH, ADD_GLYPH } from "../components/backend-option-card.js";
import { ConfidentialShield } from "../components/confidential-shield.js";
import {
  backendNameError,
  decisionUrlPlaceholders,
  fillDecisionUrl,
  freeBackendName,
  newBackendPatch,
  presetLogoId,
  presetServes,
  SERVES_LABEL,
} from "../lib/backend-setup.js";
import { IMAGE_ROLE } from "../lib/image-search.js";
import { ImageModelSteps } from "./image-search.js";
import { canProbeDecisionModels, newDecisionPresets } from "../lib/decision-models.js";
import { filterBackendModels } from "../lib/backend-model-filter.js";
import { fuzzyMatchFields } from "../lib/fuzzy-match.js";
import {
  buildModelPickerOptions,
  buildAddBackendOptions,
  catalogEntriesFor,
  isAnthropicConfigured,
  catalogProviderForBackend,
  TYPESAFE_DEFAULT_MODEL,
  isClaudeCodeReady,
  httpBackendModelSummary,
  isImageRole,
  offersImageModels,
  isDecisionRole,
} from "../lib/backend-options.js";
import {
  DecisionCheckLine,
  DecisionModelField,
  DecisionModelPane,
  DecisionProviderPicker,
  PresetMark,
  PresetNote,
  useDecisionModelProbe,
} from "./decision-models.js";
import { formatBytes, fit } from "../lib/model-format.js";

const plural = (n, noun) => `${n} ${noun}${n !== 1 ? "s" : ""}`;

const ACTIVE_CODEX_UPDATE_STATES = new Set([
  "checking",
  "downloading",
  "verifying",
  "waiting-for-turns",
  "activating",
  "refreshing-models",
]);

const CODEX_UPDATE_PHASES = {
  checking: "Checking the runtime…",
  downloading: "Downloading the tested runtime…",
  verifying: "Verifying the new runtime…",
  "waiting-for-turns": "Waiting for active Codex work to finish…",
  activating: "Switching runtimes…",
  "refreshing-models": "Refreshing the model list…",
};

const CANCELLABLE_CODEX_UPDATE_STATES = new Set(["checking", "downloading", "verifying"]);

export function codexRuntimeUpdatePresentation(update) {
  const plan = update?.plan ?? update;
  const operation = update?.operation ?? null;
  if (operation && ACTIVE_CODEX_UPDATE_STATES.has(operation.state)) {
    return { tone: "busy", label: "Updating", action: null, active: true };
  }
  switch (plan?.state) {
    case "up-to-date":
      return { tone: "good", label: "Up to date", action: null, active: false };
    case "update-available":
      return { tone: "warn", label: "Update available", action: "update", active: false };
    case "repair-needed":
      return { tone: "bad", label: "Repair needed", action: "repair", active: false };
    case "externally-managed":
      return { tone: "neutral", label: "Managed externally", action: null, active: false };
    default:
      return { tone: "neutral", label: "Runtime status unavailable", action: null, active: false };
  }
}

/** A role can pin its inherited model, so only mark explicit choices as current. */
function assignedCliModel(overview, role, kind) {
  if (!role || overview.modelSettings?.[role]?.assignment === null) return null;
  const assignment = overview.inference?.assignments?.[role];
  if (assignment?.kind === kind) return assignment.model;
  if (typeof assignment === "string" && assignment.startsWith(`${kind}/`)) return assignment.slice(kind.length + 1);
  return null;
}

/** Switching a CLI model must not turn inherited choices into overrides. */
export function cliBackendAssignments(overview, kind) {
  return Object.keys(overview.inference?.assignments ?? {}).flatMap((role) => {
    const model = assignedCliModel(overview, role, kind);
    if (model == null) return [];
    const cap = (overview.capabilities ?? []).find((entry) => entry.role === role);
    return [{ role, title: cap?.title ?? role, model }];
  });
}

export function CodexRuntimePanel({ overview, update, loginPending = false, switchPending = false, onUpdate, onCancel, onSwitchRole, onDismissResult }) {
  const codex = overview.inference?.codex;
  const runtime = codex?.runtime;
  const plan = update?.plan ?? update;
  const operation = update?.operation ?? null;
  const presentation = codexRuntimeUpdatePresentation(update);
  const currentVersion = plan?.currentVersion ?? runtime?.packageVersion ?? runtime?.version;
  const targetVersion = plan?.state === "externally-managed"
    ? null
    : plan?.targetVersion ?? operation?.toVersion;
  const finishedSuccessfully = operation?.state === "complete";
  const failed = operation && ["failed", "rolled-back", "canceled"].includes(operation.state);
  const newModels = operation?.newModels ?? [];
  const assigned = cliBackendAssignments(overview, "codex");

  return html`
    <section class="codex-runtime-card">
      <div class="codex-runtime-head">
        <div>
          <div class="codex-runtime-title">${t("settings.modelCfg.codex.title")}</div>
          <div class="codex-runtime-versions">
            ${currentVersion ? t("settings.modelCfg.codex.installed", { version: currentVersion }) : t("settings.modelCfg.codex.installedUnknown")}
            ${targetVersion ? html`<span>${t("settings.modelCfg.codex.tested", { version: targetVersion })}</span>` : null}
          </div>
        </div>
        <span class="codex-runtime-state codex-runtime-state--${presentation.tone}">${presentation.label}</span>
      </div>

      ${plan?.state === "externally-managed"
        ? html`<div class="codex-runtime-note">
            ${t("settings.modelCfg.codex.externallyManaged")}
            ${runtime?.command ? html`<code>${runtime.command}</code>` : null}
          </div>`
        : null}

      ${plan?.reason && !presentation.active ? html`<div class="codex-runtime-note">${plan.reason}</div>` : null}

      ${presentation.active
        ? html`<div class="codex-runtime-progress" role="status">
            <span class="codex-runtime-spinner" aria-hidden="true"></span>
            <div>
              <div>${CODEX_UPDATE_PHASES[operation.state] ?? t("settings.modelCfg.codex.updating")}</div>
              ${operation.state === "waiting-for-turns" && operation.activeTurns > 0
                ? html`<small>${t("settings.modelCfg.codex.activeTurns", { count: operation.activeTurns })}</small>`
                : null}
            </div>
            ${onCancel && CANCELLABLE_CODEX_UPDATE_STATES.has(operation.state)
              ? html`<button class="btn-tiny" onClick=${onCancel}>${t("settings.modelCfg.codex.cancel")}</button>`
              : null}
          </div>`
        : null}

      ${finishedSuccessfully
        ? html`<div class="codex-runtime-result codex-runtime-result--good" role="status">
            <div><strong>${t("settings.modelCfg.codex.updatedTo", { version: operation.toVersion ?? targetVersion })}</strong></div>
            ${newModels.length
              ? html`<div>${t("settings.modelCfg.codex.newModels", { models: newModels.join(", ") })}</div>`
              : codex?.loggedIn
              ? html`<div>${t("settings.modelCfg.codex.catalogCurrent")}</div>`
              : html`<div>${t("settings.modelCfg.codex.loginRefresh")}</div>`}
            ${assigned.map((entry) => html`<div class="codex-runtime-assignment" key=${entry.role}>
              <span>${t("settings.modelCfg.codex.currentlyUses", { title: entry.title, model: entry.model })}</span>
              ${onSwitchRole && newModels.length
                ? html`<button class="btn-tiny" disabled=${switchPending} aria-label=${t("settings.modelCfg.codex.switchModelAria", { title: entry.title })} onClick=${() => onSwitchRole(entry.role)}>${t("settings.modelCfg.codex.switchModel")}</button>`
                : null}
            </div>`)}
            ${onDismissResult ? html`<button class="btn-tiny" onClick=${onDismissResult}>${t("settings.modelCfg.codex.keepCurrent")}</button>` : null}
          </div>`
        : null}

      ${failed
        ? html`<div class="codex-runtime-result codex-runtime-result--bad" role="status">
            <strong>${t(operation.state === "rolled-back" ? "settings.modelCfg.codex.rolledBack" : operation.state === "canceled" ? "settings.modelCfg.codex.canceled" : "settings.modelCfg.codex.failed")}</strong>
            ${operation.reason ? html`<div>${operation.reason}</div>` : null}
          </div>`
        : null}

      ${presentation.action
        ? html`<div class="codex-runtime-actions">
            <button class="btn-primary" disabled=${loginPending} onClick=${() => onUpdate?.(presentation.action)}>
              ${t(presentation.action === "repair" ? "settings.modelCfg.codex.repairRuntime" : "settings.modelCfg.codex.updateRuntime")}
            </button>
            ${loginPending ? html`<small>${t("settings.modelCfg.codex.finishLogin")}</small>` : null}
          </div>`
        : null}
    </section>
  `;
}

// ── Backend option grid ─────────────────────────────────────────────────────

/** One short line under a preset in the Decision model's "Add a provider" grid. */
function decisionPresetSubtitle(preset) {
  const count = preset.decision?.models?.length ?? 0;
  if (count > 0) return plural(count, "model");
  return t(preset.kind === "local" ? "settings.modelCfg.grid.localServer" : "settings.modelCfg.grid.hostedApi");
}

/**
 * Render one option as a card. `mode` is "pick" (capability picker),
 * "configure" (Add backend) or "decision" (the Decision model's "Add a
 * provider"); `compact` lays it out as one row, for grids with many providers.
 */
function renderOption(opt, mode, onSelect, compact = false) {
  const pick = () => onSelect(opt);
  switch (opt.kind) {
    case "native":
      return html`<${BackendOptionCard} key=${opt.id} fallbackGlyph=${NATIVE_GLYPH} title=${opt.runtime.name} subtitle=${t(opt.runtime.available ? "settings.modelCfg.grid.nativeSub" : "settings.modelCfg.grid.nativeSetup")} muted=${!opt.runtime.available} onClick=${pick} />`;
    case "local":
      return html`<${BackendOptionCard} key="local" fallbackGlyph=${LOCAL_GLYPH} title=${t("settings.modelCfg.grid.localModel")} subtitle=${t("settings.modelCfg.grid.localSub", { models: plural(opt.count, "model") })} onClick=${pick} />`;
    case "preset":
      return html`<${BackendOptionCard}
        key=${`preset-${opt.id}`}
        compact=${compact}
        providerId=${opt.providerId ?? presetLogoId(opt.preset) ?? opt.id}
        fallbackGlyph=${compact ? html`<${Monogram} name=${opt.preset.name} />` : opt.roleOnly ? (opt.preset.kind === "local" ? LOCAL_GLYPH : html`<${Monogram} name=${opt.preset.name} />`) : null}
        title=${opt.roleOnly && opt.preset.kind === "local" ? t("settings.modelCfg.grid.ownServer", { name: opt.preset.name }) : opt.preset.name}
        confidential=${!!opt.preset.confidential}
        subtitle=${mode === "decision"
          ? decisionPresetSubtitle(opt.preset)
          : mode === "configure"
          ? opt.configured
            ? t("settings.modelCfg.grid.configured")
            : SERVES_LABEL[presetServes(opt.preset)]
          : opt.configured
          ? httpBackendModelSummary(opt)
          : opt.roleOnly && opt.preset.kind !== "local"
          ? t("settings.modelCfg.grid.hostedApi")
          : t("settings.modelCfg.grid.needsConfig")}
        muted=${!opt.configured && !opt.roleOnly && mode === "pick"}
        onClick=${pick}
      />`;
    case "custom":
      return html`<${BackendOptionCard} key=${`custom-${opt.id}`} providerId=${opt.logoProviderId} fallbackGlyph=${opt.logoProviderId ? null : LOCAL_GLYPH} title=${opt.id} subtitle=${httpBackendModelSummary(opt)} onClick=${pick} />`;
    case "anthropic":
      return html`<${BackendOptionCard}
        key="anthropic"
        compact=${compact}
        providerId="anthropic"
        title=${t("settings.modelCfg.grid.anthropic")}
        subtitle=${mode === "configure"
          ? opt.configured
            ? t("settings.modelCfg.grid.configured")
            : t("settings.modelCfg.grid.setupApiKey")
          : opt.configured
          ? plural(opt.count, "model")
          : t("settings.modelCfg.grid.needsConfig")}
        muted=${!opt.configured && mode === "pick"}
        onClick=${pick}
      />`;
    case "codex":
      return html`<${BackendOptionCard}
        key="codex"
        compact=${compact}
        providerId="codex"
        title=${t("settings.modelCfg.grid.codex")}
        subtitle=${mode === "configure"
          ? opt.configured
            ? plural(opt.fitCount, "model")
            : opt.loggedIn
            ? t("settings.modelCfg.grid.refreshCatalog")
            : t("settings.modelCfg.grid.loginChatGpt")
          : opt.configured
          ? plural(opt.fitCount, "model")
          : opt.loggedIn
          ? t("settings.modelCfg.grid.refreshCatalog")
          : t("settings.modelCfg.grid.needsLogin")}
        muted=${!opt.configured && mode === "pick"}
        onClick=${pick}
      />`;
    case "claude-code":
      return html`<${BackendOptionCard}
        key="claude-code"
        compact=${compact}
        providerId="claude-code"
        title=${t("settings.modelCfg.grid.claudeCode")}
        subtitle=${opt.configured
          ? plural(opt.fitCount, "model")
          : !opt.installed
          ? t("settings.modelCfg.grid.useClaudeSub")
          : !opt.loggedIn
          ? t("settings.modelCfg.grid.signInOnHost")
          : t("settings.modelCfg.grid.refreshCatalog")}
        muted=${!opt.configured && mode === "pick"}
        onClick=${pick}
      />`;
    case "typesafe":
      return html`<${BackendOptionCard} key="typesafe" fallbackGlyph=${TYPESAFE_GLYPH} title=${t("settings.modelCfg.grid.typeSafe")} subtitle=${t("settings.modelCfg.grid.typeSafeSub")} onClick=${pick} />`;
    case "add-custom":
      return html`<${BackendOptionCard}
        key="add-custom"
        compact=${compact}
        fallbackGlyph=${ADD_GLYPH}
        title=${t("settings.modelCfg.grid.otherServer")}
        subtitle=${t(mode === "pick" ? "settings.modelCfg.grid.anyOpenAi" : "settings.modelCfg.grid.yourOwnUrl")}
        onClick=${pick}
      />`;
    default:
      return null;
  }
}

function BackendGrid({ options, mode, onSelect }) {
  return html`<div class="backend-opt-grid">${options.map((opt) => renderOption(opt, mode, onSelect))}</div>`;
}

/**
 * A provider grid with many providers: servers on this machine (with Other
 * server last), then the cloud, each a titled grid of one-row cards.
 */
function ProviderGrid({ options, mode, onSelect }) {
  const local = options.filter((opt) => opt.preset?.kind === "local" || opt.kind === "add-custom");
  const cloud = options.filter((opt) => !local.includes(opt));
  const group = (title, entries) =>
    entries.length
      ? html`<section class="decision-provider-group">
          <h3 class="decision-provider-heading">${title}</h3>
          <div class="backend-opt-grid">${entries.map((opt) => renderOption(opt, mode, onSelect, true))}</div>
        </section>`
      : null;
  return html`<div class="decision-provider-picker">${group(t("settings.modelCfg.grid.onThisMachine"), local)}${group(t("settings.modelCfg.grid.cloud"), cloud)}</div>`;
}

/** The Decision model's "Add a provider" options: presets with decisions no backend uses yet, then Other server. */
function decisionProviderOptions(overview) {
  return [
    ...newDecisionPresets(overview).map((preset) => ({ kind: "preset", id: preset.id, preset })),
    { kind: "add-custom" },
  ];
}

// ── Backend form (a provider, or Other server) ──────────────────────────────

/** How long typing in a new server's URL or key pauses before its models are listed. */
const ENDPOINT_PROBE_DEBOUNCE_MS = 600;

/** Why a URL cannot be saved, or null. */
function urlProblem(url) {
  if (!url) return null;
  try {
    new URL(url);
  } catch {
    return "Enter a full URL, e.g. http://127.0.0.1:8080.";
  }
  return decisionUrlPlaceholders(url).length ? "The URL still has a {placeholder}." : null;
}

const OTHER_SERVER_NOTE = {
  pick: "Point Omnesis at any OpenAI-compatible server you run or pay for.",
  configure: "Point Omnesis at a server you run or pay for: its OpenAI-compatible URL, its decision URL, or both.",
  decision: "Any server that answers System One decision requests.",
};

/**
 * Add one backend: a provider preset, or Other server (`preset` null). The
 * key is asked once and serves every API the provider offers, so a preset
 * with both an OpenAI-compatible and a decision API configures both.
 *
 * `mode` "pick" adds a backend for a chat capability (Other server asks only
 * its OpenAI-compatible URL), "configure" adds one from the Backends page, and
 * "decision" also picks the Decision model and assigns it in the same write,
 * then shows a test decision's answer. `onSave(patch, {key, decisionModel})`
 * resolves to `{ok, error?}`; `onSuccess(key)` follows a save outside
 * "decision" mode.
 */
function BackendForm({ overview, preset = null, mode = "configure", checks = {}, onSave, onSuccess, onVerify, onBack, onDone }) {
  const decisionMode = mode === "decision";
  const decision = preset?.decision ?? null;
  const urlParams = decision?.urlParams ?? [];
  // A preset's decision URL is shown only for a server on this machine, whose
  // port may differ; a hosted one is fixed, or filled from `urlParams`.
  const showBaseUrl = !decisionMode && (preset ? !!preset.defaultUrl : true);
  const showDecisionUrl = preset ? !!decision && preset.kind === "local" && !urlParams.length : mode !== "pick";

  const [name, setName] = useState(() => freeBackendName(preset?.id ?? (decisionMode ? "decision-server" : ""), overview));
  const [url, setUrl] = useState(preset?.defaultUrl ?? "");
  const [decisionUrl, setDecisionUrl] = useState(decision && !urlParams.length ? decision.url : "");
  const [params, setParams] = useState({});
  const [paramsTouched, setParamsTouched] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [phase, setPhase] = useState("edit"); // edit | saving | saved
  const [savedKey, setSavedKey] = useState(null);
  const [error, setError] = useState(null);
  const [consent, setConsent] = useState(null);
  const { probe, run, reset } = useDecisionModelProbe();

  const base = showBaseUrl ? url.trim() : preset?.defaultUrl ?? "";
  const filled = urlParams.length ? fillDecisionUrl(decision, params) : { url: decisionUrl.trim() };
  const decUrl = filled.url ?? "";
  const nameError = savedKey ? null : backendNameError(name, overview);
  const baseError = urlProblem(base);
  const decisionError = urlProblem(decUrl);
  const keyRequired = decision?.keyRequired === true;
  const trimmedModel = model.trim();
  const hasEndpoint = decisionMode ? !!decUrl : !!(base || decUrl);
  const canSave =
    phase !== "saving" && !nameError && hasEndpoint && !baseError && !decisionError &&
    (!keyRequired || !!apiKey.trim() || !!savedKey) && (!decisionMode || !!trimmedModel);
  const consentAsk = endpointConsent(overview, [base, decUrl], { providerLabel: preset?.name, modelName: decisionMode ? trimmedModel : undefined });
  const assignment = savedKey && trimmedModel ? `${savedKey}/${trimmedModel}` : null;
  const check = assignment ? checks[assignment] : null;

  // A new local or Other server is asked for its models once typing pauses.
  const canProbe = decisionMode && canProbeDecisionModels(preset);
  const endpointKey = canProbe && !savedKey && decUrl && !decisionError ? JSON.stringify([decUrl, apiKey.trim()]) : null;
  useEffect(() => {
    if (!endpointKey) {
      if (!savedKey) reset();
      return undefined;
    }
    const timer = setTimeout(() => {
      void run(() => probeDecisionEndpoint({
        url: decUrl,
        auth: decision?.auth,
        apiKey: apiKey.trim() || undefined,
        protocol: decision?.protocol,
        preset: preset?.id,
      }));
    }, ENDPOINT_PROBE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [endpointKey]);

  const edit = (setter) => (value) => {
    setter(value);
    if (phase === "saved") setPhase("edit");
    setError(null);
  };

  const save = async (enableRemote) => {
    setConsent(null);
    setPhase("saving");
    setError(null);
    const key = savedKey ?? name.trim();
    // Once saved, a changed model is only a new assignment.
    const patch = savedKey
      ? { inference: { assignments: { decision: `${key}/${trimmedModel}` } } }
      : newBackendPatch({
          key,
          preset,
          url: base,
          apiPathPrefix: preset?.apiPathPrefix,
          decisionUrl: decUrl,
          apiKey,
          decisionModel: decisionMode ? trimmedModel : undefined,
          enableRemote,
        });
    const res = await onSave(patch, { key, decisionModel: decisionMode ? trimmedModel : undefined });
    if (!res?.ok) {
      setPhase("edit");
      setError(res?.error ?? "Could not add the backend.");
      return;
    }
    if (!decisionMode) { onSuccess?.(key); return; }
    setApiKey("");
    setSavedKey(key);
    setPhase("saved");
    if (canProbe) void run(() => probeBackendDecisionModels(key));
  };

  const onSubmit = (e) => {
    e?.preventDefault?.();
    if (phase === "saved") { onDone?.(); return; }
    if (!canSave) {
      if (filled.error) setError(filled.error);
      return;
    }
    if (consentAsk && !savedKey) { setConsent(consentAsk); return; }
    void save(false);
  };

  const title = preset?.name ?? "Other server";
  return html`
    <form class="backend-form decision-form" onSubmit=${onSubmit}>
      <div class="picker-pane-head">
        ${onBack ? html`<button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>` : null}
        <div class="picker-pane-title">
          ${preset ? html`<${PresetMark} preset=${preset} />` : LOCAL_GLYPH}
          ${title}
        </div>
      </div>
      ${preset
        ? html`${preset.defaultUrl && decision ? html`<p class="field-note">${t("settings.modelCfg.form.oneKeyNote")}</p>` : null}
            <${PresetNote} decision=${decision} />`
        : html`<p class="field-note">${OTHER_SERVER_NOTE[mode]}</p>`}

      ${urlParams.map((param) => html`<label class="field" key=${param.key}>
        <span class="field-label">${param.label}</span>
        <input
          class="field-input"
          type="text"
          placeholder=${param.placeholder}
          value=${params[param.key] ?? ""}
          aria-label=${param.label}
          disabled=${!!savedKey}
          onInput=${(e) => { const v = e.target.value; setParams((p) => ({ ...p, [param.key]: v })); setParamsTouched(true); setError(null); }}
        />
      </label>`)}
      ${urlParams.length && paramsTouched && filled.error ? html`<span class="field-error">${filled.error}</span>` : null}
      ${showBaseUrl
        ? html`<label class="field">
            <span class="field-label">${t("settings.modelCfg.form.baseUrl")} ${preset || mode === "pick" ? null : html`<span class="field-opt">${t("settings.modelCfg.form.openAiCompatible")}</span>`}</span>
            <input class="field-input" type="text" aria-label=${t("settings.modelCfg.form.baseUrl")} placeholder="https://api.example.com" value=${url} onInput=${(e) => edit(setUrl)(e.target.value)} />
            ${baseError ? html`<span class="field-error">${baseError}</span>` : null}
          </label>`
        : null}
      ${showDecisionUrl
        ? html`<label class="field">
            <span class="field-label">${t("settings.modelCfg.form.decisionUrl")} ${preset || decisionMode ? null : html`<span class="field-opt">${t("settings.modelCfg.form.optional")}</span>`}</span>
            <input class="field-input field-input--mono" type="text" aria-label=${t("settings.modelCfg.form.decisionUrl")} placeholder="http://127.0.0.1:8080/v1/systemone" value=${decisionUrl} disabled=${!!savedKey} onInput=${(e) => edit(setDecisionUrl)(e.target.value)} />
            ${decisionError ? html`<span class="field-error">${decisionError}</span>` : null}
          </label>`
        : null}
      <label class="field">
        <span class="field-label decision-field-label">
          <span>${t("settings.modelCfg.form.apiKey")} ${keyRequired ? null : html`<span class="field-opt">${t("settings.modelCfg.form.optional")}</span>`}</span>
          ${decision?.keyUrl ? html`<a href=${decision.keyUrl} target="_blank" rel="noreferrer">${t("settings.modelCfg.form.getKey")}</a>` : null}
        </span>
        <input
          class="field-input"
          type="password"
          autocomplete="off"
          aria-label=${t("settings.modelCfg.form.apiKey")}
          disabled=${!!savedKey}
          placeholder=${t(keyRequired ? "settings.modelCfg.form.pasteKey" : "settings.modelCfg.form.keylessPlaceholder")}
          value=${apiKey}
          onInput=${(e) => edit(setApiKey)(e.target.value)}
        />
      </label>
      ${decisionMode
        ? html`<${DecisionModelField} preset=${preset} value=${model} probe=${probe} quiet=${check?.state === "fail"} onChange=${edit(setModel)} />`
        : null}
      <label class="field">
        <span class="field-label">${t("settings.modelCfg.form.backendName")}</span>
        <input class="field-input" type="text" aria-label=${t("settings.modelCfg.form.backendName")} placeholder=${t("settings.modelCfg.form.backendPlaceholder")} value=${name} disabled=${!!savedKey} onInput=${(e) => edit(setName)(e.target.value)} />
        ${nameError && name.trim() ? html`<span class="field-error">${nameError}</span>` : null}
      </label>
      ${consentAsk && !savedKey ? html`<p class="field-note">${t("settings.modelCfg.form.cloudNote")}</p>` : null}

      <${DecisionCheckLine} check=${check} model=${trimmedModel} />
      ${error ? html`<div class="modal-error" role="alert">${error}</div>` : null}
      <${CloudInferenceConsentModal}
        open=${!!consent}
        modelName=${consent?.modelName}
        providerLabel=${consent?.providerLabel}
        onConfirm=${() => save(true)}
        onCancel=${() => setConsent(null)}
      />
      <div class="modal-actions">
        ${decisionMode && savedKey
          ? html`<button type="button" class="btn-secondary" disabled=${!trimmedModel || check?.state === "checking"} onClick=${() => onVerify?.(savedKey, trimmedModel)}>${t("settings.modelCfg.form.verify")}</button>`
          : null}
        <button type="submit" class="btn-primary" disabled=${phase === "saved" ? false : !canSave}>
          ${t(phase === "saving" ? "settings.modelCfg.form.saving" : phase === "saved" ? "settings.modelCfg.form.done" : decisionMode ? "settings.modelCfg.form.saveAndUse" : "settings.modelCfg.form.addBackend")}
        </button>
      </div>
    </form>
  `;
}

// ── Per-backend model selection (bounds the 300-models list) ────────────────

function BackendModelSelect({ backendKey, role, overview, onPick, onBack }) {
  const status = overview.inference.backends[backendKey];
  const named = isImageRole(role) ? roleTitleFor(overview, role) : role;
  const [query, setQuery] = useState("");
  const [showOthers, setShowOthers] = useState(false);
  const [custom, setCustom] = useState("");
  const q = query.trim().toLowerCase();

  const curated = filterBackendModels(status?.modelRoles ?? {}, role, { query, includeOthers: showOthers });
  const shield = status?.confidential ? html`<${ConfidentialShield} focusable />` : null;
  const probing = status?.status === "probing";
  // The backend answered but didn't return a model list (e.g. its /v1/models
  // endpoint 500s). There's nothing to suggest beyond preset hints — point the
  // user at the free-text box so they can name the model directly.
  const noModelList = role !== "speech-to-speech" && status?.status === "reachable";
  // A model the backend has already refused for this role (the gateway asked
  // it to transcribe and it answered it cannot) is shown with that answer
  // instead of a Use button, so the user does not try it again.
  const refusal = (m) =>
    (status?.verdicts ?? []).find((v) => v.role === role && v.model === m && !v.supported && !v.inconclusive);
  const assigned = offersImageModels(overview) ? overview.inference.assignments?.[role] : null;
  const useButton = (m, label) =>
    assigned?.backendKey === backendKey && assigned.model === m
      ? html`<span class="picker-row-state">${t("settings.modelCfg.select.inUse")}</span>`
      : html`<button class="btn-tiny" onClick=${() => onPick(backendKey, m)}>${t(label)}</button>`;
  const backendRefusesRole = curated.suggested.length > 0 && curated.suggested.every((m) => refusal(m));

  return html`
    <div class="picker-pane">
      <div class="picker-pane-head">
        <button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>
        <div class="picker-pane-title"><${ProviderIcon} providerId=${catalogProviderForBackend(overview, backendKey) ?? (overview.presets?.some((preset) => preset.id === backendKey) ? backendKey : null)} /> ${backendKey}</div>
      </div>
      <input class="picker-search" type="text" placeholder=${t("settings.modelCfg.select.searchPlaceholder")} value=${query} onInput=${(e) => setQuery(e.target.value)} autofocus />
      <div class="picker-scroll">
        ${role === "transcriber"
          ? html`<div class="picker-note">${t("settings.modelCfg.select.transcriberHint")}</div>`
          : null}
        ${backendRefusesRole ? html`<div class="picker-note picker-note--warn">${t("settings.modelCfg.select.cannotServe", { role: named, reason: refusal(curated.suggested[0]).detail })}</div>` : null}
        ${probing && curated.suggested.length === 0 ? html`<div class="picker-note">${t("settings.modelCfg.select.probing")}</div>` : null}
        ${noModelList ? html`<div class="picker-note">${t("settings.modelCfg.select.noList", { reason: status?.reason ? ` (${status.reason})` : "" })}</div>` : null}
        ${curated.suggested.map(
          (m) => {
            const refused = refusal(m);
            return refused
              ? html`<div class="picker-row picker-row--muted" key=${m}>
                  <div class="picker-row-info"><div class="picker-row-name">${m}${shield}</div><div class="picker-row-meta"><span>${t("settings.modelCfg.select.cannotUseRole", { role: named, reason: refused.detail })}</span></div></div>
                  <button class="btn-tiny" disabled title=${refused.detail}>${t("settings.modelCfg.select.cannotUse")}</button>
                </div>`
              : html`<div class="picker-row" key=${m}>
                  <div class="picker-row-info"><div class="picker-row-name">${m}${shield}</div></div>
                  ${useButton(m, "settings.modelCfg.select.use")}
                </div>`;
          },
        )}
        ${curated.suggestedTruncated
          ? html`<div class="picker-note">${t("settings.modelCfg.select.showingMatching", { shown: curated.suggested.length, total: curated.suggestedCount })}</div>`
          : null}
        ${!probing && curated.suggested.length === 0
          ? html`<div class="picker-note">${t(q ? "settings.modelCfg.select.noMatching" : role === "speech-to-speech" ? "settings.modelCfg.select.noSpeech" : "settings.modelCfg.select.noSuggested")}</div>`
          : null}

        ${curated.others.length > 0
          ? html`<div class="picker-others">
              ${curated.others.map(
                (m) => html`<div class="picker-row picker-row--muted" key=${`other/${m}`}>
                  <div class="picker-row-info"><div class="picker-row-name">${m}${shield}</div><div class="picker-row-meta"><span>${t("settings.modelCfg.select.notTypicallyUsed", { role: named })}</span></div></div>
                  ${useButton(m, "settings.modelCfg.select.useAnyway")}
                </div>`,
              )}
            </div>`
          : null}
        ${curated.othersTruncated
          ? html`<div class="picker-note">${t("settings.modelCfg.select.showingOthers", { shown: curated.others.length, total: curated.othersCount })}</div>`
          : null}
        ${!q && !showOthers && curated.totalCandidates > curated.suggestedCount
          ? html`<button class="picker-link" onClick=${() => setShowOthers(true)}>${t("settings.modelCfg.select.showOthers", { count: curated.totalCandidates - curated.suggestedCount })}</button>`
          : null}

        ${role === "speech-to-speech" ? null : html`<div class="picker-custom">
          <input class="picker-custom-input" type="text" placeholder=${t("settings.modelCfg.select.orTypeId", { key: backendKey })} value=${custom} onInput=${(e) => setCustom(e.target.value)} onKeyDown=${(e) => {
            if (e.key !== "Enter" || !custom.trim()) return;
            // The next question takes the focus: the same key press must not answer it.
            e.preventDefault();
            onPick(backendKey, custom.trim());
          }} />
          <button class="btn-tiny" disabled=${!custom.trim()} onClick=${() => onPick(backendKey, custom.trim())}>${t("settings.modelCfg.select.use")}</button>
        </div>`}
      </div>
    </div>
  `;
}

// ── Models that ship with the gateway's operating system ───────────────────

const NATIVE_ABOUT = {
  "apple-vision": "settings.modelCfg.native.aboutVision",
  "apple-speech": "settings.modelCfg.native.aboutSpeech",
};
const NATIVE_ISSUE = {
  "macos-too-old": "settings.modelCfg.native.macosTooOld",
  "tools-missing": "settings.modelCfg.native.toolsMissing",
  "tools-too-old": "settings.modelCfg.native.toolsTooOld",
};
const INSTALL_TOOLS_COMMAND = "xcode-select --install";

function NativeRuntimePane({ runtime, onPick, onBack }) {
  const issue = NATIVE_ISSUE[runtime.issue];
  return html`
    <div class="picker-pane">
      <div class="picker-pane-head">
        <button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>
        <div class="picker-pane-title">${NATIVE_GLYPH} ${runtime.name}</div>
      </div>
      ${NATIVE_ABOUT[runtime.id] ? html`<p class="native-runtime-about">${t(NATIVE_ABOUT[runtime.id])}</p>` : null}
      ${runtime.available
        ? html`<div><button class="btn-primary" onClick=${() => onPick(runtime)}>${t("settings.modelCfg.native.use", { name: runtime.name })}</button></div>`
        : html`<div class="cap-detail-warn">${issue ? t(issue, { name: runtime.name }) : runtime.reason}</div>
            ${runtime.issue === "tools-missing"
              ? html`<${CopyBlock} text=${INSTALL_TOOLS_COMMAND} />`
              : null}`}
    </div>
  `;
}

// ── Local model list (install + use) ────────────────────────────────────────

function LocalModelList({ role, overview, sys, onInstall, onUse, onUninstall, onCancelDownload, onBack }) {
  // Bundled-catalog GGUFs fit for this capability's role. When sideloading /
  // HF-browse lands (#21), an installed model absent from the catalog has no
  // role and would not appear here — it'll need its own home to stay listable.
  const entries = catalogEntriesFor(overview.catalog, role, "gguf");
  return html`
    <div class="picker-pane">
      <div class="picker-pane-head">
        <button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>
        <div class="picker-pane-title">${LOCAL_GLYPH} ${t("settings.modelCfg.local.title")}</div>
      </div>
      <div class="picker-scroll">
        ${entries.map((entry) => {
          const installed = overview.installed.some((m) => m.id === entry.id);
          const downloading = (overview.activeDownloads ?? []).find((d) => d.modelId === entry.id);
          const fits_ = fit(entry, sys);
          return html`<div class="picker-row" key=${entry.id}>
            <div class="picker-row-info">
              <div class="picker-row-name">${entry.name}</div>
              <div class="picker-row-meta">
                <span>${formatBytes(entry.sizeBytes)}${entry.minRamGb ? ` · ${entry.minRamGb} GB RAM` : ""}</span>
                ${entry.recommended ? html`<span class="picker-tag good">${t("settings.modelCfg.local.recommended")}</span>` : null}
                ${fits_.badges.some((b) => b.kind === "warn") ? html`<span class="picker-tag warn" title=${fits_.badges.filter((b) => b.kind === "warn").map((b) => b.text).join("\n")}>${t("settings.modelCfg.local.fitWarn")}</span>` : null}
              </div>
            </div>
            ${downloading
              ? html`<span class="picker-row-state">${Math.min(100, Math.floor((downloading.progress.downloadedBytes / (downloading.progress.totalBytes || 1)) * 100))}% <button class="btn-tiny danger" onClick=${() => onCancelDownload(entry.id)}>${t("settings.modelCfg.codex.cancel")}</button></span>`
              : installed
              ? html`<span class="picker-row-actions"><button class="btn-tiny" onClick=${() => onUse(entry)}>${t("settings.modelCfg.select.use")}</button><button class="btn-tiny danger" onClick=${() => onUninstall(entry)}>${t("settings.modelCfg.local.remove")}</button></span>`
              : html`<button class="btn-tiny" onClick=${() => onInstall(entry)}>${t("settings.modelCfg.local.install")}</button>`}
          </div>`;
        })}
        ${entries.length === 0 ? html`<div class="picker-note">${t("settings.modelCfg.local.none")}</div>` : null}
      </div>
    </div>
  `;
}

// ── Anthropic model list ────────────────────────────────────────────────────

function AnthropicModelList({ role, overview, onPick, onBack }) {
  const entries = catalogEntriesFor(overview.catalog, role, "anthropic-api");
  const configured = isAnthropicConfigured(overview.inference.backends);
  return html`
    <div class="picker-pane">
      <div class="picker-pane-head">
        <button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>
        <div class="picker-pane-title"><${ProviderIcon} providerId="anthropic" /> Anthropic</div>
      </div>
      <div class="picker-scroll">
        ${configured ? null : html`<div class="picker-note">${t("settings.modelCfg.anthropic.pickNote")}</div>`}
        ${entries.map(
          (entry) => html`<div class="picker-row" key=${entry.id}>
            <div class="picker-row-info">
              <div class="picker-row-name">${entry.name}</div>
              <div class="picker-row-meta"><span>Cloud · sends inference content to Anthropic</span></div>
            </div>
            <button class="btn-tiny" onClick=${() => onPick(entry)}>${t("settings.modelCfg.select.use")}</button>
          </div>`,
        )}
        ${entries.length === 0 ? html`<div class="picker-note">${t("settings.modelCfg.anthropic.none")}</div>` : null}
      </div>
    </div>
  `;
}

// ── Built-in CLI backend pieces (Codex, Claude Code) ────────────────────────

/** "Choose a <backend> model for <role>" banner over a role-scoped model list. */
function CliModelTarget({ backendLabel, roleTitle, currentModel }) {
  return html`<div class="cli-model-target">
    <strong>${t("settings.modelCfg.cli.chooseFor", { backend: backendLabel, role: roleTitle })}</strong>
    <span>${t("settings.modelCfg.cli.onlyRoleChanges", { role: roleTitle, current: currentModel ? t("settings.modelCfg.cli.currentModel", { model: currentModel }) : "" })}</span>
  </div>`;
}

/**
 * Searchable model rows for a CLI backend. With `onPick` each row offers
 * "Use for <role>"; without it the list is informational.
 */
function CliModelRows({ backendLabel, models, currentModel, roleTitle, busy, switchingModel, onPick }) {
  const [query, setQuery] = useState("");
  const filtered = models.filter((m) => fuzzyMatchFields([m.id, m.name, m.description, m.resolvedModel], query));
  return html`
    <input class="picker-search" type="text" placeholder=${t("settings.modelCfg.cli.searchPlaceholder", { backend: backendLabel })} value=${query} onInput=${(e) => setQuery(e.target.value)} autofocus />
    ${filtered.map(
      (model) => html`<div class="picker-row" key=${model.id}>
        <div class="picker-row-info">
          <div class="picker-row-name">${model.name ?? model.id}</div>
          <div class="picker-row-meta">
            <span>${model.id}</span>
            ${model.resolvedModel && model.resolvedModel !== model.id ? html`<span>${t("settings.modelCfg.cli.currently", { model: model.resolvedModel })}</span>` : null}
            ${model.recommended ? html`<span class="picker-tag good">${t("settings.modelCfg.local.recommended")}</span>` : null}
            ${model.description ? html`<span>${model.description}</span>` : null}
          </div>
        </div>
        ${onPick
          ? model.id === currentModel
            ? html`<span class="picker-row-state">${t("settings.modelCfg.cli.currentFor", { role: roleTitle })}</span>`
            : html`<button class="btn-tiny" disabled=${busy} onClick=${() => onPick(model.id)}>${switchingModel === model.id ? t("settings.modelCfg.cli.switching") : t("settings.modelCfg.cli.useFor", { role: roleTitle })}</button>`
          : null}
      </div>`,
    )}
    ${filtered.length === 0 ? html`<div class="picker-note">${t("settings.modelCfg.cli.noMatch", { backend: backendLabel })}</div>` : null}
  `;
}

/** A CLI backend's model details, falling back to bare ids, scoped to a role when given. */
function cliModelsForRole(status, role) {
  const details = status?.modelDetails?.length
    ? status.modelDetails
    : (status?.models ?? []).map((id) => ({ id, name: id }));
  return role ? details.filter((m) => status?.modelRoles?.[m.id]?.includes(role)) : details;
}

function roleTitleFor(overview, role) {
  return role ? (overview.capabilities ?? []).find((entry) => entry.role === role)?.title ?? role : null;
}

// ── Codex model list + device login ─────────────────────────────────────────

function CodexModelList({ overview, role, loginFlow, refreshing, runtimeUpdate, switchingModel, onStartLogin, onCancelLogin, onRefresh, onRuntimeUpdate, onCancelRuntimeUpdate, onDismissRuntimeResult, onSwitchRole, onRemove, onPick, onBack }) {
  const [lastCheckedAt, setLastCheckedAt] = useState(null);
  const codex = overview.inference?.codex;
  const configured = codex?.status === "ok" && codex?.loggedIn === true;
  const probing = codex?.status === "probing";
  const pendingLogin = loginFlow?.status === "pending";
  const runtimeUpdating = codexRuntimeUpdatePresentation(runtimeUpdate).active;
  const busy = refreshing || probing || runtimeUpdating || switchingModel != null;
  const checkedLabel = lastCheckedAt
    ? t("settings.modelCfg.cli.updatedJustNow")
    : codex?.refreshedAt
    ? t("settings.modelCfg.cli.lastChecked", { time: new Date(codex.refreshedAt).toLocaleTimeString(getLocale()) })
    : null;
  const roleDetails = cliModelsForRole(codex, role);
  const roleTitle = roleTitleFor(overview, role);
  const currentModel = assignedCliModel(overview, role, "codex");
  const checkCodex = async () => {
    const ok = await onRefresh?.();
    if (ok !== false) setLastCheckedAt(new Date());
  };

  return html`
    <div class="picker-pane">
      <div class="picker-pane-head">
        ${onBack ? html`<button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>` : null}
        <div class="picker-pane-title"><${ProviderIcon} providerId="codex" /> Codex</div>
      </div>
      ${runtimeUpdate
        ? html`<${CodexRuntimePanel}
            overview=${overview}
            update=${runtimeUpdate}
            loginPending=${loginFlow?.status === "pending"}
            onUpdate=${onRuntimeUpdate}
            onCancel=${onCancelRuntimeUpdate}
            onDismissResult=${onDismissRuntimeResult}
            onSwitchRole=${onSwitchRole}
            switchPending=${switchingModel != null}
          />`
        : null}
      ${roleTitle ? html`<${CliModelTarget} backendLabel="Codex" roleTitle=${roleTitle} currentModel=${currentModel} />` : null}
      <div class="picker-scroll">
        ${configured
          ? html`<div class="picker-row">
              <div class="picker-row-info">
                <div class="picker-row-name">${t("settings.modelCfg.codex.connected")}</div>
                <div class="picker-row-meta">
                  <span>${t("settings.modelCfg.cli.availableCount", { models: plural(roleDetails.length, "model") })}</span>
                  ${checkedLabel ? html`<span>${checkedLabel}</span>` : null}
                </div>
              </div>
              <span class="picker-row-actions">
                <button class="btn-tiny" onClick=${checkCodex} disabled=${busy}>${busy ? t("settings.modelCfg.claude.checkingBtn") : t("settings.modelCfg.claude.refreshList")}</button>
                ${onRemove ? html`<button class="btn-tiny danger" onClick=${onRemove} disabled=${busy}>Remove</button>` : null}
              </span>
            </div>`
          : null}

        ${!configured && !pendingLogin
          ? html`<div class="picker-row">
              <div class="picker-row-info">
                <div class="picker-row-name">${t("settings.modelCfg.codex.needsLogin")}</div>
                <div class="picker-row-meta">
                  <span>${t("settings.modelCfg.codex.loginPrompt")}</span>
                  ${busy ? html`<span>${t("settings.modelCfg.codex.checkingStatus")}</span>` : checkedLabel ? html`<span>${checkedLabel}</span>` : null}
                  ${codex?.reason ? html`<span>${codex.reason}</span>` : null}
                </div>
              </div>
              <span class="picker-row-actions">
                <button class="btn-tiny" onClick=${checkCodex} disabled=${busy}>${busy ? t("settings.modelCfg.claude.checkingBtn") : t("settings.models.backends.checkStatus")}</button>
                <button class="btn-tiny" onClick=${onStartLogin} disabled=${busy}>${t("settings.modelCfg.codex.loginBtn")}</button>
              </span>
            </div>`
          : null}

        ${pendingLogin
          ? html`<div class="picker-row">
              <div class="picker-row-info">
                <div class="picker-row-name">${t("settings.modelCfg.codex.completeLogin")}</div>
                <div class="picker-row-meta">
                  <span>${t("settings.modelCfg.codex.completeHint")}</span>
                  ${loginFlow.verificationUri
                    ? html`<a href=${loginFlow.verificationUri} target="_blank" rel="noreferrer">${loginFlow.verificationUri}</a>`
                    : html`<span>${t("settings.modelCfg.codex.waitingLink")}</span>`}
                  ${loginFlow.userCode
                    ? html`<${CopyValue} text=${loginFlow.userCode} title=${t("settings.modelCfg.codex.copyCode")}><strong>${loginFlow.userCode}</strong><//>`
                    : html`<strong>${t("settings.modelCfg.codex.codePending")}</strong>`}
                  ${loginFlow.expiresAt ? html`<span>${t("settings.modelCfg.codex.expires", { time: new Date(loginFlow.expiresAt).toLocaleTimeString(getLocale()) })}</span>` : null}
                </div>
              </div>
              <span class="picker-row-actions">
                <button class="btn-tiny" onClick=${checkCodex} disabled=${busy}>${busy ? t("settings.modelCfg.claude.checkingBtn") : t("settings.modelCfg.codex.checkLogin")}</button>
                <button class="btn-tiny danger" onClick=${onCancelLogin}>${t("settings.modelCfg.codex.cancel")}</button>
              </span>
            </div>`
          : null}

        ${configured
          ? html`<${CliModelRows}
              backendLabel="Codex"
              models=${roleDetails}
              currentModel=${currentModel}
              roleTitle=${roleTitle}
              busy=${busy}
              switchingModel=${switchingModel}
              onPick=${onPick}
            />`
          : null}
      </div>
    </div>
  `;
}

// ── Claude Code model list ──────────────────────────────────────────────────

const CLAUDE_CODE_INSTALL_URL = "https://claude.com/claude-code";
const CLAUDE_CODE_LOGIN_COMMAND = "claude auth login";

/** A readable label for how Claude Code is signed in, e.g. "Claude Max". */
export function claudeCodeAccountLabel(account) {
  const plan = account?.subscriptionType?.trim();
  if (plan) return `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;
  if (account?.authMethod === "oauth_token") return "long-lived token";
  return null;
}

/**
 * Which Claude Code pane to show: `ready` (signed in with a catalog),
 * `checking` (a first refresh is in flight), `not-installed`, `signed-out`,
 * or `unavailable` (signed in, but the catalog could not be read).
 */
export function claudeCodeState(claudeCode) {
  if (isClaudeCodeReady(claudeCode)) return "ready";
  if (claudeCode?.status === "probing") return "checking";
  if (claudeCode?.installed !== true) return "not-installed";
  if (claudeCode?.runtime?.supported === false) return "outdated";
  if (claudeCode?.loggedIn !== true) return "signed-out";
  return "unavailable";
}

function ClaudeCodeSetup({ state, claudeCode, busy, onRefresh }) {
  const reason =
    state === "unavailable" || state === "not-installed" ? (claudeCode?.reason ?? claudeCode?.runtime?.reason) : null;
  return html`<div class="claude-code-setup" role="status">
    ${state === "checking" ? html`<strong>${t("settings.modelCfg.claude.checking")}</strong>` : null}
    ${state === "not-installed"
      ? html`<strong>${t("settings.modelCfg.claude.notInstalled")}</strong>
          <ol>
            <li>${tRich("settings.modelCfg.claude.installStep1", { link: html`<a href=${CLAUDE_CODE_INSTALL_URL} target="_blank" rel="noreferrer">claude.com/claude-code</a>` })}</li>
            <li>${tRich("settings.modelCfg.claude.installStep2", { cmd: html`<${CopyValue} text=${CLAUDE_CODE_LOGIN_COMMAND} title=${t("settings.modelCfg.claude.copySignIn")} />` })}</li>
            <li>${t("settings.modelCfg.claude.installStep3")}</li>
          </ol>`
      : null}
    ${state === "outdated"
      ? html`<strong>${t("settings.modelCfg.claude.tooOld", { version: claudeCode?.runtime?.version ?? "" })}</strong>
          <p>${tRich("settings.modelCfg.claude.updatePrompt", { cmd: html`<${CopyValue} text="claude update" title=${t("settings.modelCfg.claude.copyUpdate")} />` })}</p>`
      : null}
    ${state === "signed-out"
      ? html`<strong>${t("settings.modelCfg.claude.notSignedIn")}</strong>
          <p>${tRich("settings.modelCfg.claude.signInPrompt", { cmd: html`<${CopyValue} text=${CLAUDE_CODE_LOGIN_COMMAND} title=${t("settings.modelCfg.claude.copySignIn")} />` })}</p>`
      : null}
    ${state === "unavailable" ? html`<strong>${t("settings.modelCfg.claude.unavailable")}</strong>` : null}
    ${reason ? html`<p class="claude-code-setup-note">${reason}</p>` : null}
    <p class="claude-code-setup-note">${t("settings.modelCfg.claude.privacyNote")}</p>
    <div class="claude-code-setup-actions">
      <button class="btn-tiny" onClick=${onRefresh} disabled=${busy}>${busy ? t("settings.modelCfg.claude.checkingBtn") : t("settings.modelCfg.claude.checkAgain")}</button>
    </div>
  </div>`;
}

function ClaudeCodeModelList({ overview, role, refreshing, switchingModel, onRefresh, onPick, onBack }) {
  const [lastCheckedAt, setLastCheckedAt] = useState(null);
  const claudeCode = overview.inference?.claudeCode;
  const state = claudeCodeState(claudeCode);
  const busy = refreshing || claudeCode?.status === "probing" || switchingModel != null;
  const models = cliModelsForRole(claudeCode, role);
  const roleTitle = roleTitleFor(overview, role);
  const currentModel = assignedCliModel(overview, role, "claude-code");
  const account = claudeCodeAccountLabel(claudeCode?.account);
  const checkedLabel = lastCheckedAt
    ? t("settings.modelCfg.cli.updatedJustNow")
    : claudeCode?.refreshedAt
    ? t("settings.modelCfg.cli.lastChecked", { time: new Date(claudeCode.refreshedAt).toLocaleTimeString(getLocale()) })
    : null;
  const check = async () => {
    const ok = await onRefresh?.();
    if (ok !== false) setLastCheckedAt(new Date());
  };

  return html`
    <div class="picker-pane">
      <div class="picker-pane-head">
        ${onBack ? html`<button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>` : null}
        <div class="picker-pane-title"><${ProviderIcon} providerId="claude-code" /> Claude Code</div>
      </div>
      ${roleTitle && state === "ready" ? html`<${CliModelTarget} backendLabel="Claude Code" roleTitle=${roleTitle} currentModel=${currentModel} />` : null}
      <div class="picker-scroll">
        ${state === "ready"
          ? html`<div class="picker-row">
                <div class="picker-row-info">
                  <div class="picker-row-name">${t("settings.modelCfg.claude.connected")}</div>
                  <div class="picker-row-meta">
                    <span>${account ? t("settings.modelCfg.claude.signedInWith", { account }) : t("settings.modelCfg.claude.signedIn")}</span>
                    ${claudeCode.runtime?.version ? html`<span>CLI ${claudeCode.runtime.version}</span>` : null}
                    <span>${t("settings.modelCfg.cli.availableCount", { models: plural(models.length, "model") })}</span>
                    ${checkedLabel ? html`<span>${checkedLabel}</span>` : null}
                  </div>
                </div>
                <span class="picker-row-actions">
                  <button class="btn-tiny" onClick=${check} disabled=${busy}>${busy ? "Checking…" : "Refresh model list"}</button>
                </span>
              </div>
              <${CliModelRows}
                backendLabel="Claude Code"
                models=${models}
                currentModel=${currentModel}
                roleTitle=${roleTitle}
                busy=${busy}
                switchingModel=${switchingModel}
                onPick=${onPick}
              />`
          : html`<${ClaudeCodeSetup} state=${state} claudeCode=${claudeCode} busy=${busy} onRefresh=${check} />`}
      </div>
    </div>
  `;
}

// ── TypeSafe (decision models) ──────────────────────────────────────────────

/**
 * Whether the gateway holds a TypeSafe key: the stored credential, or — when
 * the capability is already on TypeSafe — the resolved assignment, which also
 * sees a key supplied through the environment.
 */
export function typesafeKeyConfigured(credentialEntry, assignment) {
  return (
    credentialEntry?.configured === true ||
    credentialEntry?.environment === true ||
    (assignment?.kind === "typesafe" && assignment.hasApiKey === true)
  );
}

/**
 * Where the TypeSafe pane says scored content goes: TypeSafe's cloud, or the
 * operator's own endpoint, on this host or off it.
 */
export function typesafeEndpointNote(endpoint, allowRemoteInference) {
  if (endpoint?.onHost) {
    return `On this host · each scored document's subject, sender and opening text go to ${endpoint.url} and stay on this machine.`;
  }
  const consent = allowRemoteInference ? "" : " You'll be asked to allow cloud inference first.";
  if (endpoint?.selfHosted) {
    return `Your endpoint · each scored document's subject, sender and opening text are sent to ${endpoint.url}.${consent}`;
  }
  return `Cloud · each scored document's subject, sender and opening text are sent to TypeSafe.${consent}`;
}

/** The model id the TypeSafe pane starts from: the current one, else the default. */
export function typesafeInitialModel(assignment) {
  return assignment?.kind === "typesafe" && assignment.model ? assignment.model : TYPESAFE_DEFAULT_MODEL;
}

function TypeSafeModelPane({ role, overview, onPick, onConfigureKey, onBack }) {
  const assignment = overview.inference?.assignments?.[role];
  const [model, setModel] = useState(() => typesafeInitialModel(assignment));
  const [credential, setCredential] = useState(undefined); // undefined = loading
  useEffect(() => {
    let cancelled = false;
    getModelCredentialsStatus()
      .then((status) => {
        if (!cancelled) setCredential((status?.items ?? []).find((e) => e.fileKey === "typesafe") ?? null);
      })
      .catch(() => {
        if (!cancelled) setCredential(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const keyConfigured = typesafeKeyConfigured(credential, assignment);
  const endpoint = overview.inference?.typesafe;
  const trimmed = model.trim();
  const current = assignment?.kind === "typesafe" ? assignment.model : null;
  const use = () => {
    if (trimmed) onPick(trimmed);
  };
  return html`
    <div class="picker-pane">
      <div class="picker-pane-head">
        <button type="button" class="btn-back" onClick=${onBack}>${t("settings.modelCfg.form.back")}</button>
        <div class="picker-pane-title">${TYPESAFE_GLYPH} TypeSafe</div>
      </div>
      <div class="picker-scroll">
        <div class="picker-row">
          <div class="picker-row-info">
            <div class="picker-row-name">${t("settings.modelCfg.form.apiKey")}</div>
            <div class="picker-row-meta">
              <span>${credential === undefined
                ? t("settings.modelCfg.typesafe.checking")
                : keyConfigured
                ? t("settings.modelCfg.grid.configured")
                : endpoint?.selfHosted
                ? t("settings.modelCfg.typesafe.selfHostedUnset")
                : t("settings.modelCfg.typesafe.cloudUnset")}</span>
            </div>
          </div>
          ${credential
            ? html`<button class="btn-tiny" onClick=${() => onConfigureKey(credential)}>${t(keyConfigured ? "settings.modelCfg.typesafe.replaceKey" : "settings.modelCfg.typesafe.configureKey")}</button>`
            : null}
        </div>
        <label class="field">
          <span class="field-label">${t("settings.modelCfg.typesafe.modelLabel")}</span>
          <span class="picker-custom">
            <input
              class="picker-custom-input"
              type="text"
              aria-label=${t("settings.modelCfg.typesafe.modelAria")}
              value=${model}
              onInput=${(e) => setModel(e.target.value)}
              onKeyDown=${(e) => { if (e.key === "Enter") use(); }}
            />
            <button class="btn-tiny" disabled=${!trimmed || credential === undefined} onClick=${use}>
              ${t(current === trimmed ? "settings.modelCfg.typesafe.current" : "settings.modelCfg.select.use")}
            </button>
          </span>
        </label>
        <div class="picker-note">${typesafeEndpointNote(endpoint, overview.inference?.allowRemoteInference === true)}</div>
      </div>
    </div>
  `;
}

/**
 * Decide how one "Recently used" entry applies — the pure decision behind
 * `pickRecent` in `models.js`, unit-tested here so every "Use" click path is
 * pinned: catalog models resolve to their entry + server catalog role,
 * `backend/model` values split for the HTTP flow, bare values (native OCR
 * runtimes, replay) assign directly, and anything unusable becomes an error
 * message for the flash banner.
 */
export function classifyRecentApply(entry, catalog = []) {
  const apply = entry?.apply;
  if (apply?.type === "activate") {
    const catalogEntry = (catalog ?? []).find((e) => e.id === apply.catalogId);
    if (!catalogEntry) {
      return { kind: "error", message: t("settings.modelCfg.recent.noLongerCatalog", { id: apply.catalogId }) };
    }
    return { kind: "activate", entry: catalogEntry, catalogRole: apply.catalogRole };
  }
  const value = apply?.type === "assign" ? apply.value : entry?.assignment;
  if (typeof value !== "string" || value.length === 0) {
    return { kind: "error", message: t("settings.modelCfg.recent.noLongerAvail") };
  }
  const slash = value.indexOf("/");
  if (slash === -1) return { kind: "assignRaw", value };
  return { kind: "assignHttp", backendKey: value.slice(0, slash), model: value.slice(slash + 1) };
}

/**
 * Whether an entry may render a "Use" button at all — mirrors the native
 * clients' skip of incomplete apply payloads, so a malformed entry never
 * offers a button that can only end in an error flash.
 */
export function isUsableRecentEntry(entry) {
  const apply = entry?.apply;
  if (apply?.type === "activate") {
    return typeof apply.catalogId === "string" && apply.catalogId.length > 0;
  }
  if (apply?.type === "assign") {
    return typeof apply.value === "string" && apply.value.length > 0;
  }
  return false;
}

// ── Recently used models ──────────────────────────────────────────────────

/**
 * Flat "Recently used" list above the backend grid: the models recently used
 * for this capability or a similar one, each as a plain row (provider logo +
 * model name + Use button — deliberately not cards). Hidden entirely while
 * loading and when the gateway reports no entries.
 */
function RecentModels({ role, onPick }) {
  const [entries, setEntries] = useState(null); // null = loading
  useEffect(() => {
    let cancelled = false;
    getRecentModels(role)
      .then((res) => {
        if (!cancelled) setEntries(res?.entries ?? []);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [role]);
  const usable = (entries ?? []).filter(isUsableRecentEntry);
  if (usable.length === 0) return null;
  return html`
    <div class="recent-models">
      <h3 class="recent-models-title">${t("settings.modelCfg.recent.title")}</h3>
      <div class="recent-models-list">
        ${usable.map(
          (entry) => html`<div class="picker-row" key=${entry.assignment}>
            <div class="picker-row-info">
              <div class="picker-row-name">
                <${ProviderLogo} providerId=${entry.providerId} fallback=${html`<${Monogram} name=${entry.providerLabel} />`} />
                <span>${entry.modelName}</span>
                ${entry.confidential ? html`<${ConfidentialShield} focusable />` : null}
                <span class="picker-row-meta"><span>${entry.providerLabel}</span></span>
              </div>
            </div>
            <button class="btn-tiny" onClick=${() => onPick(entry)}>Use</button>
          </div>`,
        )}
      </div>
    </div>
  `;
}

// ── Choose-model flow ───────────────────────────────────────────────────────

export function ModelConfigModal({ role, capTitle, overview, sys, codexLoginFlow, codexRefreshing, codexRuntimeUpdate, claudeCodeRefreshing, decisionChecks, onClose, onSaveBackend, onPickHttp, onPickNative, onPickLocal, onPickAnthropic, onPickCodex, onPickClaudeCode, onRefreshClaudeCode, onPickTypeSafe, onConfigureTypeSafeKey, onPickRecent, onVerifyDecision, onStartCodexLogin, onCancelCodexLogin, onRefreshCodex, onCodexRuntimeUpdate, onCancelCodexRuntimeUpdate, onDismissCodexRuntimeResult, onInstall, onUninstall, onCancelDownload }) {
  // step.name: "grid" | "native" | "http" | "select" | "local" | "anthropic" | "codex" |
  // "claude-code" | "typesafe", and for the Decision model "decision-backend"
  // (one existing backend), "decision-add" (the providers with decisions) and
  // "decision-new" (one provider's form).
  const [step, setStep] = useState({ name: "grid" });
  const toGrid = () => setStep({ name: "grid" });
  const decisionPicker = isDecisionRole(role);

  const onSelect = (opt) => {
    if (opt.kind === "native") setStep({ name: "native", runtime: opt.runtime });
    else if (opt.kind === "local") setStep({ name: "local" });
    else if (opt.kind === "anthropic") setStep({ name: "anthropic" });
    else if (opt.kind === "codex") setStep({ name: "codex" });
    else if (opt.kind === "claude-code") setStep({ name: "claude-code" });
    else if (opt.kind === "typesafe") setStep({ name: "typesafe" });
    else if (opt.kind === "add-custom") setStep({ name: "http", preset: null });
    else if (opt.kind === "custom") setStep({ name: "select", backendKey: opt.id });
    else if (opt.kind === "preset") setStep(opt.configured ? { name: "select", backendKey: opt.id } : { name: "http", preset: opt.preset });
  };

  let body;
  if (step.name === "grid" && decisionPicker) {
    const chatOptions = overview.inference?.decisionChatModels === true
      ? buildModelPickerOptions(overview, role).filter((opt) => opt.kind !== "typesafe")
      : [];
    body = html`
      <${RecentModels} role=${role} onPick=${onPickRecent} />
      <${DecisionProviderPicker}
        overview=${overview}
        chatGrid=${chatOptions.length ? html`<${BackendGrid} options=${chatOptions} mode="pick" onSelect=${onSelect} />` : null}
        onPickBackend=${(key) => setStep({ name: "decision-backend", backendKey: key })}
        onPickTypeSafe=${() => setStep({ name: "typesafe" })}
        onAddProvider=${() => setStep({ name: "decision-add" })}
      />
    `;
  } else if (step.name === "grid") {
    body = html`
      ${role === IMAGE_ROLE ? html`<${ImageModelSteps} />` : null}
      <${RecentModels} role=${role} onPick=${onPickRecent} />
      <${BackendGrid} options=${buildModelPickerOptions(overview, role)} mode="pick" onSelect=${onSelect} />
    `;
  } else if (step.name === "decision-backend") {
    body = html`<${DecisionModelPane}
      key=${step.backendKey}
      overview=${overview}
      backendKey=${step.backendKey}
      checks=${decisionChecks}
      onVerify=${onVerifyDecision}
      onSave=${onSaveBackend}
      onBack=${toGrid}
      onDone=${onClose}
    />`;
  } else if (step.name === "decision-add") {
    body = html`<div class="picker-pane">
      <div class="picker-pane-head">
        <button type="button" class="btn-back" onClick=${toGrid}>${t("settings.modelCfg.form.back")}</button>
        <div class="picker-pane-title">Add a provider</div>
      </div>
      <${ProviderGrid}
        options=${decisionProviderOptions(overview)}
        mode="decision"
        onSelect=${(opt) => setStep({ name: "decision-new", preset: opt.preset ?? null })}
      />
    </div>`;
  } else if (step.name === "decision-new") {
    body = html`<${BackendForm}
      key=${step.preset?.id ?? "other"}
      overview=${overview}
      preset=${step.preset}
      mode="decision"
      checks=${decisionChecks}
      onVerify=${onVerifyDecision}
      onSave=${onSaveBackend}
      onBack=${() => setStep({ name: "decision-add" })}
      onDone=${onClose}
    />`;
  } else if (step.name === "http") {
    body = html`<${BackendForm}
      overview=${overview}
      preset=${step.preset}
      mode="pick"
      onSave=${onSaveBackend}
      onSuccess=${(key) => setStep({ name: "select", backendKey: key })}
      onBack=${toGrid}
    />`;
  } else if (step.name === "select") {
    body = html`<${BackendModelSelect} backendKey=${step.backendKey} role=${role} overview=${overview} onPick=${onPickHttp} onBack=${toGrid} />`;
  } else if (step.name === "native") {
    body = html`<${NativeRuntimePane} runtime=${step.runtime} onPick=${onPickNative} onBack=${toGrid} />`;
  } else if (step.name === "local") {
    body = html`<${LocalModelList} role=${role} overview=${overview} sys=${sys} onInstall=${onInstall} onUse=${onPickLocal} onUninstall=${onUninstall} onCancelDownload=${onCancelDownload} onBack=${toGrid} />`;
  } else if (step.name === "anthropic") {
    body = html`<${AnthropicModelList} role=${role} overview=${overview} onPick=${onPickAnthropic} onBack=${toGrid} />`;
  } else if (step.name === "typesafe") {
    body = html`<${TypeSafeModelPane} role=${role} overview=${overview} onPick=${onPickTypeSafe} onConfigureKey=${onConfigureTypeSafeKey} onBack=${toGrid} />`;
  } else if (step.name === "codex") {
    body = html`<${CodexModelList}
      overview=${overview}
      role=${role}
      loginFlow=${codexLoginFlow}
      refreshing=${codexRefreshing}
      runtimeUpdate=${codexRuntimeUpdate}
      onStartLogin=${onStartCodexLogin}
      onCancelLogin=${onCancelCodexLogin}
      onRefresh=${onRefreshCodex}
      onRuntimeUpdate=${onCodexRuntimeUpdate}
      onCancelRuntimeUpdate=${onCancelCodexRuntimeUpdate}
      onDismissRuntimeResult=${onDismissCodexRuntimeResult}
      onPick=${onPickCodex}
      onBack=${toGrid}
    />`;
  } else if (step.name === "claude-code") {
    body = html`<${ClaudeCodeModelList}
      overview=${overview}
      role=${role}
      refreshing=${claudeCodeRefreshing}
      onRefresh=${onRefreshClaudeCode}
      onPick=${onPickClaudeCode}
      onBack=${toGrid}
    />`;
  }

  const size = ["select", "codex", "claude-code"].includes(step.name) ? "lg" : "md";
  return html`<${Modal} open onClose=${onClose} title=${/\bmodel$/i.test(capTitle) ? t("settings.modelCfg.modal.choose", { capTitle }) : t(isImageRole(role) ? "settings.modelCfg.modal.chooseModelFor" : "settings.modelCfg.modal.chooseModel", { capTitle })} size=${size}>${body}<//>`;
}

// ── Backend management modals ───────────────────────────────────────────────

function CliSwitchResult({ result }) {
  return html`<div class="cli-switch-result" role="status">
    <strong>${t("settings.modelCfg.cli.switchResult", { title: result.title, model: result.model })}</strong>
    <div>${t("settings.modelCfg.cli.noOtherChanged")}</div>
  </div>`;
}

/**
 * Switch one role's model on a CLI backend from its management modal: tracks
 * the role being switched, the model being saved, and the last success.
 */
function useCliModelSwitch(overview, onSwitchModel) {
  const [switchRole, setSwitchRole] = useState(null);
  const [switchingModel, setSwitchingModel] = useState(null);
  const [switchResult, setSwitchResult] = useState(null);
  const switchTitle = roleTitleFor(overview, switchRole);
  const beginSwitch = (role) => {
    setSwitchResult(null);
    setSwitchRole(role);
  };
  const pick = switchRole && onSwitchModel
    ? async (model) => {
        const targetRole = switchRole;
        const targetTitle = switchTitle;
        setSwitchingModel(model);
        let ok;
        try {
          ok = await onSwitchModel(targetRole, model);
        } finally {
          setSwitchingModel(null);
        }
        if (ok !== false) {
          setSwitchResult({ title: targetTitle, model });
          setSwitchRole(null);
        }
      }
    : null;
  return { switchRole, switchTitle, switchingModel, switchResult, beginSwitch, cancelSwitch: () => setSwitchRole(null), pick };
}

export function ClaudeCodeConfigModal({ overview, refreshing, onClose, onRefresh, onSwitchModel }) {
  const { switchRole, switchTitle, switchingModel, switchResult, beginSwitch, cancelSwitch, pick } = useCliModelSwitch(overview, onSwitchModel);
  const assigned = cliBackendAssignments(overview, "claude-code");
  const ready = isClaudeCodeReady(overview.inference?.claudeCode);
  return html`
    <${Modal} open onClose=${onClose} title=${switchTitle ? t("settings.modelCfg.cli.chooseFor", { backend: t("settings.modelCfg.grid.claudeCode"), role: switchTitle }) : t("settings.modelCfg.grid.claudeCode")} size="lg">
      ${switchResult ? html`<${CliSwitchResult} result=${switchResult} />` : null}
      ${!switchRole && ready && assigned.length > 0
        ? html`<div class="claude-code-assignments">
            ${assigned.map((entry) => html`<div class="picker-row" key=${entry.role}>
              <div class="picker-row-info">
                <div class="picker-row-name">${entry.title}</div>
                <div class="picker-row-meta"><span>${t("settings.modelCfg.cli.usesModel", { model: entry.model })}</span></div>
              </div>
              ${onSwitchModel
                ? html`<button class="btn-tiny" aria-label=${t("settings.modelCfg.codex.switchModelAria", { title: entry.title })} onClick=${() => beginSwitch(entry.role)}>${t("settings.modelCfg.codex.switchModel")}</button>`
                : null}
            </div>`)}
          </div>`
        : null}
      <${ClaudeCodeModelList}
        overview=${overview}
        role=${switchRole}
        refreshing=${refreshing}
        switchingModel=${switchingModel}
        onRefresh=${onRefresh}
        onPick=${pick}
        onBack=${switchRole ? cancelSwitch : null}
      />
    <//>
  `;
}

export function CodexConfigModal({ overview, loginFlow, refreshing, runtimeUpdate, onClose, onStartLogin, onCancelLogin, onRefresh, onRuntimeUpdate, onCancelRuntimeUpdate, onDismissRuntimeResult, onSwitchModel, onRemove }) {
  const { switchRole, switchTitle, switchingModel, switchResult, beginSwitch, pick } = useCliModelSwitch(overview, onSwitchModel);
  return html`
    <${Modal} open onClose=${onClose} title=${switchTitle ? t("settings.modelCfg.cli.chooseFor", { backend: t("settings.modelCfg.grid.codex"), role: switchTitle }) : t("settings.modelCfg.grid.codex")} size="lg">
      ${switchResult ? html`<${CliSwitchResult} result=${switchResult} />` : null}
      <${CodexModelList}
        overview=${overview}
        loginFlow=${loginFlow}
        refreshing=${refreshing}
        runtimeUpdate=${runtimeUpdate}
        onStartLogin=${onStartLogin}
        onCancelLogin=${onCancelLogin}
        onRefresh=${onRefresh}
        onRuntimeUpdate=${onRuntimeUpdate}
        onCancelRuntimeUpdate=${onCancelRuntimeUpdate}
        onDismissRuntimeResult=${onDismissRuntimeResult}
        onSwitchRole=${beginSwitch}
        role=${switchRole}
        switchingModel=${switchingModel}
        onPick=${pick}
        onRemove=${onRemove}
        onBack=${null}
      />
    <//>
  `;
}

export function AddBackendModal({ overview, onClose, onSaveBackend, onConfigureAnthropic, onConfigureCodex, onConfigureClaudeCode }) {
  const [step, setStep] = useState({ name: "grid" });

  const onSelect = (opt) => {
    if (opt.kind === "anthropic") {
      onConfigureAnthropic();
      onClose();
    } else if (opt.kind === "codex") {
      onConfigureCodex();
      onClose();
    } else if (opt.kind === "claude-code") {
      onConfigureClaudeCode();
      onClose();
    } else if (opt.kind === "add-custom") {
      setStep({ name: "form", preset: null });
    } else if (opt.kind === "preset") {
      setStep({ name: "form", preset: opt.preset });
    }
  };

  const body =
    step.name === "grid"
      ? html`<${ProviderGrid} options=${buildAddBackendOptions(overview)} mode="configure" onSelect=${onSelect} />`
      : html`<${BackendForm}
          overview=${overview}
          preset=${step.preset}
          mode="configure"
          onSave=${onSaveBackend}
          onSuccess=${() => onClose()}
          onBack=${() => setStep({ name: "grid" })}
        />`;

  return html`
    <${Modal} open onClose=${onClose} title=${t("settings.modelCfg.modal.addBackendTitle")} subtitle=${step.name === "grid" ? t("settings.modelCfg.modal.addBackendSub") : null} size="md">
      ${body}
    <//>
  `;
}
