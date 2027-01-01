// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Models view — the Models tab of the Settings page, a capability-card layout:
//   /portal/settings/models            → a grid of rounded cards, one per
//                                        capability. An
//                                        enabled capability shows a green tick
//                                        with its provider + model.
//   /portal/settings/models/<cap>      → a dedicated section for that
//                                        capability: the current assignment,
//                                        the catalog/HTTP/Anthropic models to
//                                        pick from, and modals to add a
//                                        backend or choose a model.
//   /portal/settings/models/backends   → manage HTTP + Anthropic backends.
//
// Capability titles, descriptions, and icon slugs come from the gateway
// (`overview.capabilities`, sourced from CAPABILITY_METADATA) — the portal
// never hardcodes that copy. Live updates come from a 1s poll while a download
// or backend probe is in flight.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  getModelsOverview,
  saveModelBehavior,
  getSystemInfo,
  installModel,
  cancelModelDownload,
  uninstallModel,
  activateModel,
  getModelCredentialsStatus,
  setModelProviderCredentials,
  assignCapability,
  removeHttpBackend,
  probeBackend,
  getBackendAttestation,
  probeBackendDecisionModels,
  verifyBackendModel,
  refreshAnthropicBackend,
  refreshCodexBackend,
  getCodexRuntimeUpdate,
  startCodexRuntimeUpdate,
  cancelCodexRuntimeUpdate,
  startCodexLogin,
  getCodexLogin,
  cancelCodexLogin,
  removeCodexBackend,
  refreshClaudeCodeBackend,
  rebuildIndex,
  getAdminConfig,
  patchAdminConfig,
  getStatus,
  verifyBackendDecision,
  verifyTypeSafeDecision,
} from "../api.js";
import { CredentialsWizard } from "./credentials-wizard.js";
import { ConfidentialShield } from "../components/confidential-shield.js";
import { CloudInferenceConsentModal } from "../components/cloud-inference-consent.js";
import { inferenceAssignmentPatch, outsideServices, remoteAssignmentConsent } from "../lib/cloud-inference.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { formatBytes } from "../lib/model-format.js";
import { CapabilityIcon } from "../components/capability-icon.js";
import { localizeCapabilities } from "../lib/capability-text.js";
import { PENDING_ROLES, pendingCardText, useModelPending } from "../lib/model-pending.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { ModelPendingSection } from "./model-pending.js";
import { ProviderIcon } from "../components/provider-icon.js";
import { Monogram, ProviderLogo } from "../components/backend-option-card.js";
import { navigate } from "../lib/router.js";
import { t, tRich, getLocale } from "../lib/i18n.js";
import { isEnabled, isConfigured, capabilityCardState } from "../lib/capability-state.js";
import { modelReasonText, needsOwner } from "../lib/model-reason.js";
import { isModelStarting, modelChosen, modelCleared } from "../lib/model-starting.js";
import { CAPABILITY_TO_CATALOG, nativeRuntimesFor, isAnthropicConfigured, catalogProviderForBackend, isDecisionRole, isImageRole, offersImageModels, httpModelSource } from "../lib/backend-options.js";
import {
  ModelConfigModal,
  AddBackendModal,
  CodexConfigModal,
  ClaudeCodeConfigModal,
  codexRuntimeUpdatePresentation,
  classifyRecentApply,
  typesafeKeyConfigured,
  claudeCodeAccountLabel,
  cliBackendAssignments,
} from "./model-config.js";
import { ModelBehaviorEditor, modelBehaviorSummary } from "./model-behavior.js";
import { ModelHealthWarnings, WarningTriangle } from "../components/model-health.js";
import { noteAgentSettingPatch } from "../lib/note-agent.js";
import { ImageSearchSection, remoteImageConfirmation } from "./image-search.js";
import { ImageCaptionsSection, captionAssignment } from "./image-captions.js";
import {
  CAPTION_ROLE,
  IMAGE_ROLE,
  imageCaptionsProgressText,
  imageCopiesRecipient,
  imageSearchProgressText,
  useImageCaptions,
  useImageSearch,
} from "../lib/image-search.js";
import { DecisionCheckLine } from "./decision-models.js";
import { assignedDecisionBackend, decisionWhere } from "../lib/decision-models.js";
import {
  backendDisplayName,
  backendPreset,
  backendServes,
  disableDecisionPatch,
  presetLogoId,
  SERVES_LABEL,
} from "../lib/backend-setup.js";

// ── Capability grid (the tab's landing view) ──────────────────────────────

/** Assignment kinds whose reasoning/behavior controls the portal can edit. */
const BEHAVIOR_KINDS = ["http", "codex", "claude-code"];
const NO_BEHAVIOR_ROLES = [
  "embedder",
  "image-embedder",
  "image-captioner",
  "transcriber",
  "ocr",
  "speech-to-speech",
];

function hasBehaviorControls(role, assignment) {
  return BEHAVIOR_KINDS.includes(assignment?.kind) && !NO_BEHAVIOR_ROLES.includes(role);
}

/**
 * What a card says while the gateway sets up a private model for its role on
 * its own (`overview.localSetup`): download progress, a retry, or why this
 * computer has none. Null when nothing is being set up.
 */
export function localSetupText(setup, activeDownloads = []) {
  if (!setup) return null;
  if (setup.state === "unavailable") return setup.reason;
  if (setup.state === "failed") return t("settings.models.localSetup.retrying", { model: setup.name });
  const download = activeDownloads.find((d) => d.modelId === setup.modelId);
  return t("settings.models.localSetup.downloading", {
    done: formatBytes(download?.progress?.downloadedBytes ?? 0),
    total: formatBytes(download?.progress?.totalBytes || setup.sizeBytes),
  });
}

/**
 * Which model does `role`, and where. The same model on another machine is
 * another recipient, so the status of the pictures is read again for it.
 */
function assignmentKey(overview, role) {
  const assignment = overview?.inference?.assignments?.[role];
  return assignment ? `${assignment.backendKey}/${assignment.model}` : null;
}

// Older gateways only support Agent inheritance for the Watch compiler.
function defaultsToAgent(cap) {
  return cap?.fallbackRole === "agent" || cap?.role === "watch-compiler";
}

function modelSourceLabel(cap, settings, assignment) {
  if (!defaultsToAgent(cap) || settings?.assignment !== null) return null;
  if (isEnabled(assignment)) return t("settings.models.cap.usesAgentModel");
  return t("settings.models.cap.agentUnavailable");
}

function CapabilityCard({ cap, assignment, starting, display, sourceLabel, behaviorSummary, warning, setupText, progress, providerName, onOpen }) {
  // "on" → green tick; "warn" → configured but unavailable (needs attention),
  // except while a model that was just chosen is still loading;
  // "off" → not configured.
  const state = capabilityCardState(assignment);
  const enabled = state === "on" && !warning;
  const warn = (state === "warn" && !starting) || !!warning;

  return html`
    <button class="cap-card ${enabled ? "cap-card--on" : ""}" onClick=${onOpen}>
      <div class="cap-card-top">
        <span class="cap-card-glyph"><${CapabilityIcon} icon=${cap.icon} /></span>
        ${warning
          ? html`<${WarningTriangle} label=${t("settings.models.repeatedFailures")} />`
          : enabled
          ? html`<span class="cap-card-tick" title=${t("settings.models.enabled")} aria-label=${t("settings.models.enabled")}>✓</span>`
          : warn
          ? html`<span class="cap-card-warn" title=${modelReasonText(assignment) ?? t("settings.models.configuredUnavailable")} aria-label=${t("settings.models.needsAttention")}>!</span>`
          : null}
      </div>
      <div class="cap-card-title">
        ${cap.title}
      </div>
      <p class="cap-card-desc">${cap.description}</p>
      <div class="cap-card-foot">
        ${(enabled || (starting && !warning)) && display
          ? html`<span class="cap-card-model">
              ${assignment.kind === "decision"
                ? html`<${ProviderLogo} providerId=${display.providerId} fallback=${html`<${Monogram} name=${display.providerLabel} />`} />`
                : html`<${ProviderIcon} providerId=${display.providerId} />`}
              ${display.modelName}
              ${display.confidential ? html`<${ConfidentialShield} focusable />` : null}
              <span class="cap-card-provider">${providerName ?? display.providerLabel}</span>
            </span>
            ${enabled ? null : html`<span class="cap-card-state cap-card-setup" role="status">${t("settings.models.starting")}</span>`}`
          : warn
          ? html`<span class="cap-card-state warn">${t("settings.models.needsAttention")}</span>`
          : setupText
          ? html`<span class="cap-card-state cap-card-setup">${setupText}</span>`
          : html`<span class="cap-card-state">${t("settings.models.notConfigured")}</span>`}
        ${sourceLabel ? html`<span class="cap-model-source">${sourceLabel}</span>` : null}
        ${progress ? html`<span class="cap-card-behavior">${progress}</span>` : null}
        ${behaviorSummary ? html`<span class="cap-card-behavior">${behaviorSummary}</span>` : null}
      </div>
    </button>
  `;
}

/** `children` sits at the start of the row that ends with the way to the backends. */
export function CapabilityGrid({ overview, imageSearch = null, imageCaptions = null, pending = {}, onConfigureBackends, children }) {
  const capabilities = overview.capabilities ?? [];
  const assignments = overview.inference.assignments;
  const displays = overview.assignmentDisplays ?? {};
  const settings = overview.modelSettings ?? {};
  const controls = overview.modelControls ?? {};

  const open = (slug) => navigate(`/portal/settings/models/${slug}`);
  const doneText = (role) => {
    if (!isEnabled(assignments[role])) return null;
    if (role === IMAGE_ROLE) return imageSearchProgressText(imageSearch);
    return role === CAPTION_ROLE ? imageCaptionsProgressText(imageCaptions) : null;
  };
  const card = (cap) => html`<${CapabilityCard}
    key=${cap.role}
    cap=${cap}
    assignment=${assignments[cap.role]}
    starting=${isModelStarting(cap.role, assignments[cap.role])}
    display=${displays[cap.role]}
    warning=${overview.inference.health?.warnings?.find((warning) => warning.role === cap.role)}
    sourceLabel=${modelSourceLabel(cap, settings[cap.role], assignments[cap.role])}
    behaviorSummary=${hasBehaviorControls(cap.role, assignments[cap.role])
      ? modelBehaviorSummary(settings[cap.role], controls[settings[cap.role]?.assignment]) : null}
    setupText=${localSetupText(overview.localSetup?.[cap.role], overview.activeDownloads)}
    progress=${pendingCardText(pending[cap.role]) ?? doneText(cap.role)}
    providerName=${offersImageModels(overview) && assignments[cap.role]?.kind === "http" ? httpModelSource(overview, assignments[cap.role], displays[cap.role]).name : null}
    onOpen=${() => open(cap.role)}
  />`;

  // Preserve the served grouping order: the core pipeline first, then the
  // roles that reason over the corpus. The gateway withholds experimental
  // capabilities in non-experimental mode, so this group renders whatever is
  // actually available — no client-side experimental logic. It is not labelled
  // experimental: the interactive Agent lives here and has shipped.
  const core = capabilities.filter((cap) => cap.section !== "cognition");
  const cognition = capabilities.filter((cap) => cap.section === "cognition");

  return html`
    <div class="models-overview">
      <div class="models-toolbar">
        ${children}
        <button class="btn-secondary models-configure-backends" onClick=${onConfigureBackends}>
          ${t("settings.models.configureBackends")}
        </button>
      </div>
      <div class="cap-grid">
        ${core.map(card)}
        ${cognition.map(card)}
      </div>
    </div>
  `;
}

// ── Backends detail ────────────────────────────────────────────────────────

function backendStatusColor(status) {
  if (status === "ok") return "var(--success)";
  if (status === "probing" || status === "reachable") return "var(--warning)";
  return "var(--danger)";
}

function backendStatusLabel(status) {
  if (status === "ok") return t("settings.models.status.connected");
  if (status === "probing") return t("settings.models.status.probing");
  if (status === "reachable") return t("settings.models.status.noModelList");
  return t("settings.models.status.unreachable");
}

function codexRuntimeLabel(codex) {
  const runtime = codex?.runtime;
  if (!runtime) return null;
  const source =
    runtime.source === "managed"
      ? t("settings.models.codex.managed", { pkg: runtime.packageVersion ? `@openai/codex ${runtime.packageVersion}` : "@openai/codex" })
      : t("settings.models.codex.override");
  const version = runtime.version ? t("settings.models.codex.cliVersion", { version: runtime.version }) : t("settings.models.codex.cliUnknown");
  return `${source}, ${version}${codex.discovery ? `, ${codex.discovery}` : ""}`;
}

/**
 * The Claude Code CLI as a listed backend: shown once it is signed in on the
 * gateway host, or while a capability still points at it (so a lapsed
 * sign-in is visible where it is fixed).
 */
export function claudeCodeBackendRow(overview) {
  const claudeCode = overview.inference?.claudeCode;
  if (!claudeCode) return null;
  const signedIn = claudeCode.installed === true && claudeCode.loggedIn === true;
  return signedIn || cliBackendAssignments(overview, "claude-code").length > 0 ? claudeCode : null;
}

const pluralModels = (n) => t("settings.models.modelsCount", { count: n });

/**
 * Mirror the three chat-API probe outcomes: ok (listed models), reachable
 * (host up but model list unavailable), fail (unreachable / bad credentials).
 */
function chatTestState(result) {
  return result.status === "ok" ? "ok" : result.status === "reachable" ? "reachable" : "fail";
}

/**
 * Whether a backend with only a decision API has something to test: the
 * Decision model it serves, or the model list of a server on this host. A
 * cloud decision API with no model assigned has neither.
 */
export function decisionTestable(overview, key, status) {
  if (!status.decision) return false;
  return assignedDecisionBackend(overview)?.key === key || status.decision.onHost === true;
}

/**
 * Test a decision-only backend: one test decision to the Decision model it
 * serves, otherwise list the models its server offers.
 */
async function testDecisionBackend(overview, key) {
  const assigned = assignedDecisionBackend(overview);
  if (assigned?.key === key) return (await verifyBackendDecision(key, assigned.model)).ok ? "ok" : "fail";
  const listing = await probeBackendDecisionModels(key);
  return !listing.ok ? "fail" : listing.listed ? "ok" : "reachable";
}

/**
 * One HTTP backend on the Backends page: what it serves (chat models,
 * decision models or both), where, its key and models, and for its decision
 * API the Decision model it serves. A backend serving
 * both can drop its decision API alone; one serving only decisions is removed
 * whole. "Change key" replaces the one key both APIs use, in place.
 */
function HttpBackendRow({ backendKey: key, status, overview, testButton, onChangeKey, onDisableDecisions, onRemove }) {
  const [editingKey, setEditingKey] = useState(false);
  const preset = backendPreset(overview, status);
  const serves = backendServes(status);
  const decision = status.decision;
  const logo = catalogProviderForBackend(overview, key) ?? (preset ? presetLogoId(preset) : null);
  const assigned = assignedDecisionBackend(overview);
  const decisionModel = assigned?.key === key ? assigned.model : null;
  const keyError = decision?.apiKeySecretError;
  return html`<div class="backend-item">
    <div class="backend-item-main">
      <div class="backend-item-title">
        <${ProviderLogo} providerId=${logo} fallback=${preset ? html`<${Monogram} name=${preset.name} />` : null} />
        ${backendDisplayName(key, preset)}
        ${status.confidential ? html`<${ConfidentialShield} focusable />` : null}
        <span class="backend-serves">${SERVES_LABEL[serves]}</span>
      </div>
      <div class="backend-item-meta">
        <code>${status.url ?? decision?.url ?? "—"}</code>
        ${status.url ? html`<span style="color: ${backendStatusColor(status.status)}">${backendStatusLabel(status.status)}</span>` : null}
        ${status.url && status.status === "reachable" ? html`<span title=${status.reason ?? ""}>${t("settings.models.reachableManual")}${status.reason ? html` (${status.reason})` : null}</span>` : null}
        ${!status.url && status.status === "unreachable" && status.reason && !keyError ? html`<span class="decision-note-danger">${modelReasonText(status)}</span>` : null}
        ${status.hasApiKey || decision?.hasApiKey ? html`<span class="backend-pill">${t("settings.models.keySet")}</span>` : null}
        ${status.models && status.models.length > 0 ? html`<span>${pluralModels(status.models.length)}</span>` : null}
        ${decisionModel ? html`<span>${t("settings.models.decisionModel", { model: decisionModel })}</span>` : null}
        ${keyError ? html`<span class="decision-note-danger">${keyError}</span>` : null}
      </div>
      ${status.confidential ? html`<${ConfidentialEvidence} backendKey=${key} summary=${status.confidential} />` : null}
      ${editingKey
        ? html`<${BackendKeyForm} backendKey=${key} onSave=${onChangeKey} onDone=${() => setEditingKey(false)} />`
        : null}
    </div>
    <div class="backend-item-actions">
      ${testButton}
      ${editingKey
        ? null
        : html`<button class="btn-tiny" aria-label=${t("settings.models.changeKeyFor", { key })} onClick=${() => setEditingKey(true)}>${t("settings.models.changeKey")}</button>`}
      ${serves === "both"
        ? html`<button class="btn-tiny" aria-label=${t("settings.models.disableDecisionsFor", { key })} onClick=${() => onDisableDecisions(key)}>${t("settings.models.disableDecisions")}</button>`
        : null}
      <button class="btn-tiny danger" aria-label=${t("settings.models.removeBackendAria", { key })} onClick=${() => onRemove(key)}>${t("settings.models.remove")}</button>
    </div>
  </div>`;
}

const ATTESTATION_STEP_KEYS = {
  envelope: "settings.models.enclave.envelope",
  provenance: "settings.models.enclave.provenance",
  quote: "settings.models.enclave.quote",
  policy: "settings.models.enclave.policy",
};

const shortHash = (value) => (value && value.length > 20 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value);

/**
 * A confidential backend's proof: whether its enclave is verified, and on
 * request what was verified — the enclave, the signed release of its code,
 * the measurements, each check — with the provider's document to keep.
 */
export function ConfidentialEvidence({ backendKey, summary }) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const shown = report ?? summary;
  const state = shown.state;
  const pill =
    state === "verified"
      ? html`<span class="confidential-pill" data-state="verified">${t("settings.models.enclave.verified")}</span>`
      : state === "failed"
      ? html`<span class="confidential-pill" data-state="failed">${t("settings.models.enclave.failed")}</span>`
      : html`<span class="confidential-pill" data-state="pending">${t("settings.models.enclave.pending")}</span>`;

  const load = async (fresh) => {
    setBusy(true);
    setError(null);
    try {
      setReport(await getBackendAttestation(backendKey, { fresh }));
    } catch (e) {
      setError(e?.message ?? t("settings.models.enclave.readError"));
    } finally {
      setBusy(false);
    }
  };
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !report) load(false);
  };
  const downloadEvidence = async () => {
    const full = report?.report ? report : await getBackendAttestation(backendKey);
    const blob = new Blob([JSON.stringify(full, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${backendKey}-enclave-verification.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const release =
    shown.configRepo && shown.releaseTag
      ? html`<a href=${`https://github.com/${shown.configRepo}/releases/tag/${encodeURIComponent(shown.releaseTag)}`} target="_blank" rel="noopener noreferrer">${shown.configRepo} ${shown.releaseTag}</a>`
      : html`<code>${shown.configRepo}</code>`;

  return html`<div class="confidential-evidence">
    <div class="confidential-evidence-head">
      ${pill}
      <button class="btn-tiny" aria-expanded=${open} onClick=${toggle}>${open ? "Hide proof" : "Show proof"}</button>
    </div>
    ${open
      ? html`<div class="confidential-evidence-body">
          <p class="detail-sub">
            Requests to this backend are encrypted to an enclave the gateway verified first: its hardware attestation is checked and the
            code it runs is matched to a signed, public release. The provider cannot read prompts, documents, images or audio.
          </p>
          <dl class="confidential-facts">
            ${shown.enclaveHost ? html`<dt>Enclave</dt><dd><code>${shown.enclaveHost}</code></dd>` : null}
            <dt>Code release</dt><dd>${release}</dd>
            ${shown.releaseDigest ? html`<dt>Release digest</dt><dd><code title=${shown.releaseDigest}>${shortHash(shown.releaseDigest)}</code></dd>` : null}
            ${shown.enclaveFingerprint ? html`<dt>Measured code</dt><dd><code title=${shown.enclaveFingerprint}>${shortHash(shown.enclaveFingerprint)}</code></dd>` : null}
            ${shown.verifiedAt ? html`<dt>Verified</dt><dd>${new Date(shown.verifiedAt).toLocaleString()}</dd>` : null}
            ${shown.verifier ? html`<dt>Verifier</dt><dd>${shown.verifier.name} ${shown.verifier.version}</dd>` : null}
          </dl>
          ${Object.keys(shown.steps ?? {}).length > 0
            ? html`<ul class="confidential-steps">
                ${Object.entries(shown.steps).map(([name, step]) => html`<li data-status=${step.status}>
                  <span class="confidential-step-mark" aria-hidden="true">${step.status === "success" ? "✓" : step.status === "failed" ? "✗" : "·"}</span>
                  ${ATTESTATION_STEP_KEYS[name] ? t(ATTESTATION_STEP_KEYS[name]) : name}${step.error ? html` — <span class="decision-note-danger">${step.error}</span>` : null}
                </li>`)}
              </ul>`
            : null}
          ${shown.error && state !== "verified" ? html`<p class="decision-note-danger">${shown.error}</p>` : null}
          ${error ? html`<p class="decision-note-danger" role="alert">${error}</p>` : null}
          <div class="confidential-actions">
            <button class="btn-tiny" disabled=${busy} onClick=${() => load(true)}>${busy ? t("settings.models.enclave.verifying") : t("settings.models.enclave.verifyAgain")}</button>
            <button class="btn-tiny" disabled=${busy || state === "pending"} onClick=${downloadEvidence}>${t("settings.models.enclave.downloadEvidence")}</button>
          </div>
        </div>`
      : null}
  </div>`;
}

/**
 * Replace one backend's API key in place. `onSave(key, apiKey)` resolves to
 * `{ok, error?}`; the backend's URLs and decision API are left as they are.
 */
function BackendKeyForm({ backendKey, onSave, onDone }) {
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e?.preventDefault?.();
    if (!apiKey.trim() || busy) return;
    setBusy(true);
    setError(null);
    const res = await onSave(backendKey, apiKey.trim());
    setBusy(false);
    if (res?.ok) onDone();
    else setError(res?.error ?? t("settings.models.keyForm.error"));
  };
  return html`<form class="backend-key-form" onSubmit=${submit}>
    <input
      class="field-input"
      type="password"
      autocomplete="off"
      aria-label=${t("settings.models.keyForm.aria", { key: backendKey })}
      placeholder=${t("settings.models.keyForm.placeholder")}
      value=${apiKey}
      onInput=${(e) => { setApiKey(e.target.value); setError(null); }}
      autofocus
    />
    <button type="submit" class="btn-tiny" disabled=${!apiKey.trim() || busy}>${busy ? t("settings.models.keyForm.saving") : t("settings.models.keyForm.save")}</button>
    <button type="button" class="btn-tiny" disabled=${busy} onClick=${onDone}>${t("settings.models.keyForm.cancel")}</button>
    ${error ? html`<span class="field-error" role="alert">${error}</span>` : null}
  </form>`;
}

function BackendsDetail({ overview, anthropicRefreshBusy, codexRefreshBusy, codexRuntimeUpdate, codexLoginPending, claudeCodeRefreshBusy, onAddBackend, onConfigureAnthropic, onConfigureCodex, onConfigureClaudeCode, onRefreshAnthropic, onRefreshCodex, onRefreshClaudeCode, onUpdateCodexRuntime, onRemoveBackend, onRemoveCodex, onTestBackend, onChangeKey, onDisableDecisions, testStates }) {
  const inference = overview.inference;
  const httpBackends = Object.entries(inference.backends).filter(([, s]) => s.type === "http");
  const hasAnthropic = !!inference.backends.anthropic;
  const anthropic = inference.backends.anthropic;
  const anthropicConfigured = isAnthropicConfigured(inference.backends);
  const anthropicBusy = anthropicRefreshBusy || anthropic?.status === "probing";
  const codex = inference.codex?.configured === true ? inference.codex : null;
  const runtimeUpdate = codexRuntimeUpdatePresentation(codexRuntimeUpdate);
  const runtimePlan = codexRuntimeUpdate?.plan;
  const codexBusy = !!codex && (codexRefreshBusy || codex.status === "probing" || runtimeUpdate.active);
  const codexRefreshLabel = codexBusy
    ? runtimeUpdate.active ? t("settings.models.backends.runtimeUpdating") : t("settings.models.backends.checking")
    : codex?.loggedIn
    ? t("settings.models.backends.refreshList")
    : t("settings.models.backends.checkStatus");
  const codexCheckedAt = codex?.refreshedAt
    ? t("settings.models.backends.lastChecked", { time: new Date(codex.refreshedAt).toLocaleTimeString(getLocale()) })
    : null;
  const codexRuntime = codexRuntimeLabel(codex);
  const claudeCode = claudeCodeBackendRow(overview);
  const claudeCodeBusy = !!claudeCode && (claudeCodeRefreshBusy || claudeCode.status === "probing");
  const claudeCodeAccount = claudeCodeAccountLabel(claudeCode?.account);

  const testBtn = (key) => {
    const state = testStates[key] || "idle";
    if (state === "testing") return html`<button class="btn-tiny" disabled>${t("settings.models.backends.testing")}</button>`;
    if (state === "ok") return html`<button class="btn-tiny" disabled style="color: var(--success); border-color: var(--success)">${t("settings.models.backends.connectedOk")}</button>`;
    if (state === "reachable") return html`<button class="btn-tiny" disabled style="color: var(--warning); border-color: var(--warning)" title=${t("settings.models.backends.reachableTitle")}>${t("settings.models.backends.reachableWarn")}</button>`;
    if (state === "fail") return html`<button class="btn-tiny" disabled style="color: var(--danger); border-color: var(--danger)">${t("settings.models.backends.failedX")}</button>`;
    return html`<button class="btn-tiny" onClick=${() => onTestBackend(key)}>${t("settings.models.backends.test")}</button>`;
  };

  return html`
    <div class="backends-detail">
      <div class="detail-section">
        <div class="detail-section-head">
          <h2>${t("settings.models.backends.title")}</h2>
          <button class="btn-primary" onClick=${onAddBackend}>${t("settings.models.backends.add")}</button>
        </div>
        <p class="detail-sub">${t("settings.models.backends.sub")}</p>

        ${httpBackends.length === 0 && !hasAnthropic && !codex && !claudeCode
          ? html`<p class="detail-empty">${t("settings.models.backends.empty")}</p>`
          : null}

        ${httpBackends.map(([key, status]) => html`<${HttpBackendRow}
          key=${key}
          backendKey=${key}
          status=${status}
          overview=${overview}
          testButton=${status.url || decisionTestable(overview, key, status) ? testBtn(key) : null}
          onChangeKey=${onChangeKey}
          onDisableDecisions=${onDisableDecisions}
          onRemove=${onRemoveBackend}
        />`)}

        ${hasAnthropic
          ? html`<div class="backend-item">
              <div class="backend-item-main">
                <div class="backend-item-title"><${ProviderIcon} providerId="anthropic" /> ${t("settings.models.backends.anthropic")}</div>
                <div class="backend-item-meta">
                  <span>${t("settings.models.backends.apiKeyState", { state: t(anthropicConfigured ? "settings.models.backends.configured" : "settings.models.backends.notConfiguredLower") })}</span>
                  ${anthropic.credentialSource === "environment"
                    ? html`<span class="backend-pill">${t("settings.models.backends.envKey")}</span>`
                    : null}
                  <span style="color: ${backendStatusColor(anthropic.status)}">${backendStatusLabel(anthropic.status)}</span>
                  ${anthropic.models && anthropic.models.length > 0 ? html`<span>${pluralModels(anthropic.models.length)}</span>` : null}
                  ${anthropic.reason ? html`<span title=${anthropic.reason}>${anthropic.reason}</span>` : null}
                </div>
              </div>
              <div class="backend-item-actions">
                <button class="btn-tiny" onClick=${onRefreshAnthropic} disabled=${anthropicBusy}>${anthropicBusy ? t("settings.models.backends.refreshing") : t("settings.models.backends.refreshList")}</button>
                ${anthropic.credentialSource === "environment"
                  ? html`<button
                      class="btn-tiny"
                      disabled
                      title=${t("settings.models.backends.envKeyTitle")}
                    >
                      ${t("settings.models.backends.envKey")}
                    </button>`
                  : html`<button class="btn-tiny" onClick=${onConfigureAnthropic}>${t(anthropicConfigured ? "settings.models.backends.manageKey" : "settings.models.backends.configureKey")}</button>`}
              </div>
            </div>`
          : null}

        ${codex
          ? html`<div class="backend-item">
              <div class="backend-item-main">
                <div class="backend-item-title"><${ProviderIcon} providerId="codex" /> ${t("settings.models.backends.codex")}</div>
                <div class="backend-item-meta">
                  <span style="color: ${backendStatusColor(codex.status)}">${backendStatusLabel(codex.status)}</span>
                  <span>${t(codex.loggedIn ? "settings.models.backends.codexLoggedIn" : "settings.models.backends.codexLoggedOut")}</span>
                  ${codexRuntime ? html`<span>${codexRuntime}</span>` : null}
                  ${codexRuntimeUpdate ? html`<span class="codex-runtime-state codex-runtime-state--${runtimeUpdate.tone}">${runtimeUpdate.label}</span>` : null}
                  ${runtimePlan?.targetVersion && runtimePlan.state !== "externally-managed"
                    ? html`<span>${t("settings.models.backends.testedVersion", { version: runtimePlan.targetVersion })}</span>`
                    : null}
                  ${codexCheckedAt ? html`<span>${codexCheckedAt}</span>` : null}
                  ${codex.models && codex.models.length > 0 ? html`<span>${pluralModels(codex.models.length)}</span>` : null}
                  ${codex.reason ? html`<span title=${codex.reason}>${codex.reason}</span>` : null}
                </div>
              </div>
              <div class="backend-item-actions">
                ${runtimeUpdate.action
                  ? html`<button class="btn-tiny" disabled=${codexLoginPending} title=${codexLoginPending ? t("settings.models.backends.finishLoginFirst") : null} onClick=${() => onUpdateCodexRuntime(runtimeUpdate.action)}>
                      ${t(runtimeUpdate.action === "repair" ? "settings.models.backends.repairRuntime" : "settings.models.backends.updateRuntime")}
                    </button>`
                  : null}
                <button class="btn-tiny" onClick=${onRefreshCodex} disabled=${codexBusy}>${codexRefreshLabel}</button>
                <button class="btn-tiny" onClick=${onConfigureCodex} disabled=${codexBusy}>${t(codex.loggedIn ? "settings.models.backends.manage" : "settings.models.backends.login")}</button>
                <button class="btn-tiny danger" onClick=${onRemoveCodex} disabled=${codexBusy}>${t("settings.models.remove")}</button>
              </div>
            </div>`
          : null}

        ${claudeCode
          ? html`<div class="backend-item">
              <div class="backend-item-main">
                <div class="backend-item-title"><${ProviderIcon} providerId="claude-code" /> ${t("settings.models.backends.claudeCode")}</div>
                <div class="backend-item-meta">
                  <span style="color: ${backendStatusColor(claudeCode.status)}">${backendStatusLabel(claudeCode.status)}</span>
                  <span>${claudeCode.loggedIn ? (claudeCodeAccount ? t("settings.models.backends.signedInAs", { account: claudeCodeAccount }) : t("settings.models.backends.signedIn")) : t("settings.models.backends.notSignedIn")}</span>
                  ${claudeCode.runtime?.version ? html`<span>${t("settings.models.codex.cliVersion", { version: claudeCode.runtime.version })}</span>` : null}
                  ${claudeCode.refreshedAt ? html`<span>${t("settings.models.backends.lastChecked", { time: new Date(claudeCode.refreshedAt).toLocaleTimeString(getLocale()) })}</span>` : null}
                  ${claudeCode.models?.length > 0 ? html`<span>${pluralModels(claudeCode.models.length)}</span>` : null}
                  ${claudeCode.status !== "ok" && claudeCode.reason ? html`<span title=${claudeCode.reason}>${claudeCode.reason}</span>` : null}
                </div>
              </div>
              <div class="backend-item-actions">
                <button class="btn-tiny" onClick=${onRefreshClaudeCode} disabled=${claudeCodeBusy}>${claudeCodeBusy ? t("settings.models.backends.checking") : claudeCode.loggedIn ? t("settings.models.backends.refreshList") : t("settings.models.backends.checkStatus")}</button>
                <button class="btn-tiny" onClick=${onConfigureClaudeCode} disabled=${claudeCodeBusy}>${t(claudeCode.loggedIn ? "settings.models.backends.manage" : "settings.models.backends.signInHelp")}</button>
              </div>
            </div>`
          : null}
      </div>
    </div>
  `;
}

// ── Capability detail ──────────────────────────────────────────────────────

/** The served descriptor for a capability role, or undefined if not advertised. */
function capabilityFor(overview, role) {
  return (overview.capabilities ?? []).find((c) => c.role === role);
}

/**
 * The Decision model's check inside its active card: a Verify button and
 * its answer.
 */
function DecisionActiveStatus({ assignment, checks, onVerify }) {
  const key = assignment.kind === "typesafe" ? "typesafe" : assignment.backendKey;
  const check = checks?.[`${key}/${assignment.model}`];
  return html`
    <div class="decision-active-status">
      ${check
        ? html`<${DecisionCheckLine} check=${check} model=${assignment.model} />`
        : html`<span class="decision-verify-hint">${t("settings.models.decision.verifyHint")}</span>`}
      <button class="btn-tiny" disabled=${check?.state === "checking"} onClick=${() => onVerify(key, assignment.model)}>${t("settings.models.decision.verify")}</button>
    </div>
  `;
}

export function CapabilityDetail({ role, overview, imageSearch, imageCaptions, pending, decisionChecks, onOpenPicker, onUseNative, onAddBackend, onDisable, onSaveBehavior, onVerifyDecision }) {
  const cap = capabilityFor(overview, role);
  const assignment = overview.inference.assignments[role];
  const display = overview.assignmentDisplays?.[role];
  const runtimeWarning = overview.inference.health?.warnings?.some((warning) => warning.role === role);
  const enabled = isEnabled(assignment);
  const configured = isConfigured(assignment);
  const unusable = modelReasonText(assignment);
  const settings = overview.modelSettings?.[role];
  const sourceLabel = modelSourceLabel(cap, settings, assignment);
  const canClear = defaultsToAgent(cap) && settings ? Boolean(settings.assignment) : configured;
  const model = overview.modelControls?.[settings?.assignment];
  const behaviorEditor = hasBehaviorControls(role, assignment) && settings?.assignment
    ? html`<${ModelBehaviorEditor} key=${`${role}:${settings.assignment}`} settings=${settings} model=${model} onSave=${onSaveBehavior} />`
    : null;
  const decisionStatus = isDecisionRole(role) && enabled && (assignment.kind === "decision" || assignment.kind === "typesafe") && onVerifyDecision
    ? html`<${DecisionActiveStatus} assignment=${assignment} checks=${decisionChecks} onVerify=${onVerifyDecision} />`
    : null;
  // With nothing assigned, a model the Mac already has is one click away.
  const suggested = configured ? null : nativeRuntimesFor(overview, role).find((runtime) => runtime.available);
  const httpSource = offersImageModels(overview) && assignment?.kind === "http" ? httpModelSource(overview, assignment, display) : null;
  const decisionLocation = assignment?.kind === "decision" ? decisionWhere(overview.inference.backends?.[assignment.backendKey]?.decision) : null;

  return html`
    <div class="cap-detail">
      <div class="cap-detail-hero">
        <span class="cap-detail-glyph"><${CapabilityIcon} icon=${cap?.icon} size=${28} /></span>
        <div>
          <h2>${cap?.title ?? role}</h2>
          <p class="cap-detail-desc">${cap?.description}</p>
        </div>
      </div>

      <div class="cap-detail-status">
        ${enabled && display
          ? html`<div class=${`cap-detail-active${runtimeWarning ? " cap-detail-active--warning" : ""}`}>
              <div class="cap-detail-active-head">
                ${runtimeWarning ? html`<${WarningTriangle} label=${t("settings.models.repeatedFailures")} />` : html`<span class="cap-detail-tick">✓</span>`}
                <div>
                  <div class="cap-detail-active-model">
                    ${assignment.kind === "decision"
                      ? html`<${ProviderLogo} providerId=${display.providerId} fallback=${html`<${Monogram} name=${display.providerLabel} />`} />`
                      : html`<${ProviderIcon} providerId=${display.providerId} />`}
                    ${display.modelName}
                    ${display.confidential ? html`<${ConfidentialShield} focusable />` : null}
                  </div>
                  <div class="cap-detail-active-provider">${[httpSource?.name ?? display.providerLabel, httpSource?.where ?? decisionLocation].filter(Boolean).join(" · ")}</div>
                  ${sourceLabel ? html`<span class="cap-model-source">${sourceLabel}</span>` : null}
                </div>
              </div>
              ${behaviorEditor}
              ${decisionStatus}
            </div>`
          : isModelStarting(role, assignment) && display
          ? html`<div class="cap-detail-starting" role="status">
              <strong>${t("settings.models.startingModel", { using: [display.modelName, httpSource?.name ?? display.providerLabel].filter(Boolean).join(" · ") })}</strong>
            </div>`
          : configured
          ? html`<div class="cap-detail-warn">
              <strong>${t("settings.models.cap.configuredUnavailable")}</strong>
              ${unusable ? html` ${unusable}` : t("settings.models.cap.unreachableFallback")}
            </div>`
          : html`<div class="cap-detail-off">${t("settings.models.cap.notConfigured", { title: cap?.title ?? role })}${suggested ? html` ${t("settings.models.cap.nativeSuggestion", { name: suggested.name })}` : null}</div>`}
        ${!enabled && sourceLabel ? html`<span class="cap-model-source">${sourceLabel}</span>` : null}
      </div>

      ${isImageRole(role) ? null : html`<${ModelPendingSection} entry=${pending?.[role]} title=${cap?.title ?? role} goesOn=${!needsOwner(assignment)} />`}

      <div class="cap-detail-actions">
        <button class="btn-primary" onClick=${onOpenPicker}>${t("settings.models.cap.chooseModel")}</button>
        ${suggested ? html`<button class="btn-secondary" onClick=${() => onUseNative(suggested)}>${t("settings.modelCfg.native.use", { name: suggested.name })}</button>` : null}
        ${isDecisionRole(role) && overview.inference.decisionChatModels !== true
          ? null
          : html`<button class="btn-secondary" onClick=${onAddBackend}>${t("settings.models.cap.addBackend")}</button>`}
        ${canClear ? html`<button class="btn-secondary" onClick=${onDisable}>${defaultsToAgent(cap) ? t("settings.models.cap.useAgentModel") : t("settings.models.cap.disable")}</button>` : null}
        ${canClear && role === CAPTION_ROLE ? html`<p class="cap-detail-desc">${t("settings.models.caption.disableBody")}</p>` : null}
      </div>

      ${enabled && display ? null : behaviorEditor}

      ${role === IMAGE_ROLE && imageSearch
        ? html`<${ImageSearchSection}
            imageSearch=${imageSearch}
            pending=${pending?.[role]}
            assignmentReason=${unusable}
            keepsDescriptions=${capabilityFor(overview, CAPTION_ROLE) !== undefined}
            imageCaptions=${imageCaptions}
            describes=${isConfigured(overview.inference.assignments[CAPTION_ROLE])}
          />`
        : null}
      ${role === CAPTION_ROLE && imageCaptions
        ? html`<${ImageCaptionsSection} imageCaptions=${imageCaptions} imageSearch=${imageSearch} pending=${pending?.[role]} assignmentReason=${unusable} />`
        : null}
      ${role === "embedder"
        ? html`<div class="cap-detail-hint">${t("settings.models.cap.embedderHint")}</div>`
        : null}
      ${role === "transcriber"
        ? html`<div class="cap-detail-hint">${tRich("settings.models.cap.transcriberHint1", { endpoint: html`<code>/v1/audio/transcriptions</code>`, whisperServer: html`<code>whisper-server</code>` })}</div>
            <div class="cap-detail-hint">${tRich("settings.models.cap.transcriberHint2", { not: html`<strong>${t("settings.models.cap.notWord")}</strong>` })}</div>
            <${GatewayDictationSetting} />`
        : null}
      ${role === "agent" ? html`<${NoteAgentSetting} statusRevision=${overview} />` : null}
      ${role === "ocr"
        ? html`<div class="cap-detail-hint">${tRich("settings.models.cap.ocrHint", { not: html`<strong>${t("settings.models.cap.notWord")}</strong>` })}</div>`
        : null}
      ${role === "entailment-verifier"
        ? html`<${EntailmentPromptStyle} />`
        : null}
    </div>
  `;
}

// Prompt-style setting for the entailment verifier — the one knob the config
// tab's "managed on the Models tab" ownership note points here. `judge` is
// the generic three-label prompt any chat model answers; `minicheck` is the
// Document/Claim Yes-No convention MiniCheck-family checkers were trained on.
function EntailmentPromptStyle() {
  const [style, setStyle] = useState(null); // null = loading
  const [error, setError] = useState(null);
  useEffect(() => {
    getAdminConfig()
      .then((cfg) => setStyle(cfg?.inference?.entailment?.promptStyle ?? "judge"))
      .catch(() => setStyle("judge"));
  }, []);
  async function pick(next) {
    const prev = style;
    setStyle(next);
    setError(null);
    const res = await patchAdminConfig({ inference: { entailment: { promptStyle: next } } });
    if (!res.ok) {
      setStyle(prev);
      setError(res.body?.error ?? t("settings.models.entailment.saveError"));
    }
  }
  return html`
    <div class="cap-detail-hint">
      <strong>${t("settings.models.entailment.title")}</strong> ${t("settings.models.entailment.intro")}
      <label class="cap-prompt-style-opt">
        <input type="radio" name="entailment-prompt-style" checked=${style === "judge"} disabled=${style === null} onChange=${() => pick("judge")} />
        ${t("settings.models.entailment.judge")}
      </label>
      <label class="cap-prompt-style-opt">
        <input type="radio" name="entailment-prompt-style" checked=${style === "minicheck"} disabled=${style === null} onChange=${() => pick("minicheck")} />
        ${t("settings.models.entailment.minicheck")}
      </label>
      ${error ? html`<div class="cap-detail-warn">${error}</div>` : null}
    </div>
  `;
}

// The gateway's dictation verdict carries feature support and live readiness.
// With the setting on, mobile apps send voice-note audio to the transcriber.
export function GatewayDictationSetting() {
  const [dictation, setDictation] = useState(null); // null = loading or hidden
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // A failed read keeps the last verdict, so one transient error never hides
  // the section.
  async function refresh() {
    try {
      const status = await getStatus();
      setDictation(status?.dictation ?? null);
    } catch {
      // keep the current verdict
    }
  }
  useEffect(() => { refresh(); }, []);

  if (!dictation?.visible) return null;

  async function toggle() {
    const next = !dictation.enabled;
    setBusy(true);
    setError(null);
    try {
      const res = await patchAdminConfig({ inference: { dictation: { transcribeOnGateway: next } } });
      if (!res.ok) setError(res.body?.error ?? t("settings.models.saveSettingError"));
      await refresh();
    } catch {
      setError(t("settings.models.saveSettingError"));
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="detail-section cap-dictation">
      <div class="models-cloud-control">
        <h2>${t("settings.models.dictation.title")}</h2>
        <button type="button" class="models-cloud-switch" role="switch"
          aria-checked=${dictation.enabled}
          aria-label=${t("settings.models.dictation.title")} disabled=${busy}
          onClick=${toggle}>
          <span class="models-cloud-switch-thumb" aria-hidden="true"></span>
        </button>
        <span role="status">${busy ? t("settings.models.keyForm.saving") : dictation.enabled ? t("settings.models.dictation.on") : t("settings.models.dictation.off")}</span>
      </div>
      <p class="cap-detail-desc">
        ${t("settings.models.dictation.desc")}
      </p>
      ${dictation.enabled && !dictation.modelAssigned
        ? html`<div class="cap-detail-hint">
            <strong>${t("settings.models.notInUseYet")}</strong> ${t("settings.models.dictation.fallback", { reason: modelReasonText(dictation) ?? t("settings.models.dictation.noModel") })}
          </div>`
        : null}
      ${error ? html`<div class="cap-detail-warn" role="alert">${error}</div>` : null}
    </div>
  `;
}

// The note agent's on/off setting, beside the model that runs it. The
// gateway's `noteAgent` verdict says whether the owner leaves it on and whether
// the Agent model can run. A gateway without the verdict hides the
// section.
export function NoteAgentSetting({ statusRevision } = {}) {
  const [noteAgent, setNoteAgent] = useState(null); // null = loading or hidden
  const statusSequence = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // A failed read keeps the last verdict, so one transient error never hides
  // the section.
  async function refresh() {
    const sequence = ++statusSequence.current;
    try {
      const status = await getStatus();
      if (sequence === statusSequence.current) setNoteAgent(status?.noteAgent ?? null);
    } catch {
      // keep the current verdict
    }
  }
  useEffect(() => { refresh(); }, [statusRevision]);

  if (!noteAgent) return null;

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      const res = await patchAdminConfig(noteAgentSettingPatch(!noteAgent.enabled));
      if (!res.ok) setError(res.body?.error ?? t("settings.models.saveSettingError"));
      await refresh();
    } catch {
      setError(t("settings.models.saveSettingError"));
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="detail-section cap-note-agent">
      <div class="models-cloud-control">
        <h2>${t("settings.models.noteAgent.title")}</h2>
        <button type="button" class="models-cloud-switch" role="switch"
          aria-checked=${noteAgent.enabled}
          aria-label=${t("settings.models.noteAgent.title")} disabled=${busy}
          onClick=${toggle}>
          <span class="models-cloud-switch-thumb" aria-hidden="true"></span>
        </button>
        <span role="status">${busy ? t("settings.models.keyForm.saving") : noteAgent.enabled ? t("settings.models.dictation.on") : t("settings.models.dictation.off")}</span>
      </div>
      <p class="cap-detail-desc">
        ${t("settings.models.noteAgent.desc")}
      </p>
      ${noteAgent.enabled && !noteAgent.modelAssigned
        ? html`<div class="cap-detail-hint">
            <strong>${t("settings.models.notInUseYet")}</strong> ${t("settings.models.noteAgent.missing")}
          </div>`
        : null}
      ${error ? html`<div class="cap-detail-warn" role="alert">${error}</div>` : null}
    </div>
  `;
}

// ── Main view ──────────────────────────────────────────────────────────────

/**
 * Resolve the `/portal/settings/models/<section>` path segment to what the tab
 * shows: no segment is the capability grid, "backends" is the backend list,
 * and anything else names a capability and opens its detail.
 *
 * `validRoles` are the roles the gateway actually advertises, so a capability
 * it doesn't serve — an experimental role on a stock install, a role from a
 * newer version — isn't routable and falls back to the grid rather than
 * rendering an empty detail.
 */
export function resolveModelsSection(section, validRoles) {
  if (section == null) return { view: "grid", role: null };
  if (section === "backends") return { view: "backends", role: null };
  if (validRoles.includes(section)) return { view: "capability", role: section };
  return { view: "grid", role: null };
}

export function ModelsView({ section, onModelsRefresh }) {
  const [served, setOverview] = useState(null);
  const locale = getLocale();
  const overview = useMemo(() => localizeCapabilities(served), [served, locale]);
  const [sys, setSys] = useState(null);
  const [error, setError] = useState(null);
  const [flash, setFlash] = useState(null);
  const [credsWizard, setCredsWizard] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const [cloudConsent, setCloudConsent] = useState(null);
  const cloudConsentRef = useRef(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [showAddBackend, setShowAddBackend] = useState(false);
  const [showCodexConfig, setShowCodexConfig] = useState(false);
  const [showClaudeCodeConfig, setShowClaudeCodeConfig] = useState(false);
  const [claudeCodeRefreshBusy, setClaudeCodeRefreshBusy] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [testStates, setTestStates] = useState({});
  const [codexLoginFlow, setCodexLoginFlow] = useState(null);
  const [codexRefreshBusy, setCodexRefreshBusy] = useState(false);
  const [codexRuntimeUpdate, setCodexRuntimeUpdate] = useState(null);
  const [codexRuntimeError, setCodexRuntimeError] = useState(null);
  const [dismissedCodexOperation, setDismissedCodexOperation] = useState(null);
  const [anthropicRefreshBusy, setAnthropicRefreshBusy] = useState(false);
  // Test decisions by assignment ("<backend>/<model>"): {state, result?}.
  const [decisionChecks, setDecisionChecks] = useState({});
  const refreshSequence = useRef(0);

  const validRoles = (overview?.capabilities ?? []).map((c) => c.role);
  const { view, role } = resolveModelsSection(section ?? null, validRoles);
  const titleOf = (targetRole) => capabilityFor(overview, targetRole)?.title ?? targetRole;
  const imageSearch = useImageSearch(
    validRoles.includes(IMAGE_ROLE) && (view === "grid" || role === IMAGE_ROLE || role === CAPTION_ROLE),
    assignmentKey(overview, IMAGE_ROLE),
  );
  const imageCaptions = useImageCaptions(
    validRoles.includes(CAPTION_ROLE) && (view === "grid" || role === CAPTION_ROLE || role === IMAGE_ROLE),
    // A picture that arrives gets a description next.
    `${assignmentKey(overview, CAPTION_ROLE)} ${imageSearch.status?.images}`,
  );
  const pending = useModelPending(
    view === "grid" ? validRoles.some((r) => PENDING_ROLES.includes(r)) : PENDING_ROLES.includes(role),
    // Pictures start and finish waiting when their own status changes.
    [...PENDING_ROLES.map((r) => assignmentKey(overview, r)), imageSearch.status?.state, imageCaptions.status?.state].join(" "),
  );
  const visibleCodexRuntimeUpdate =
    codexRuntimeUpdate?.operation?.id === dismissedCodexOperation
      ? { ...codexRuntimeUpdate, operation: null }
      : codexRuntimeUpdate;

  const refresh = async () => {
    const sequence = ++refreshSequence.current;
    try {
      const [o, s] = await Promise.all([
        getModelsOverview(),
        getSystemInfo(),
      ]);
      if (sequence !== refreshSequence.current) return;
      setOverview(o);
      // Navigation reads a fresh status rather than accepting a potentially
      // older overview that raced a newer status response.
      onModelsRefresh?.();
      setSys(s);
      setError(null);
    } catch (e) {
      if (sequence !== refreshSequence.current) return;
      setError(e?.message ?? String(e));
    }
  };

  const refreshCodexRuntimePlan = async () => {
    try {
      setCodexRuntimeUpdate(await getCodexRuntimeUpdate());
      setCodexRuntimeError(null);
    } catch (e) {
      setCodexRuntimeError(e?.message ?? String(e));
    }
  };

  useEffect(() => {
    refresh();
    refreshCodexRuntimePlan();
    return () => {
      refreshSequence.current += 1;
      cloudConsentRef.current?.resolve(false);
      cloudConsentRef.current = null;
    };
  }, []);

  // Probe HTTP backends once after first load so their status is fresh.
  const [probed, setProbed] = useState(false);
  useEffect(() => {
    if (probed || !overview) return;
    setProbed(true);
    // A backend serving only decision models has no model list to probe.
    const httpKeys = Object.entries(overview.inference.backends)
      .filter(([, s]) => s.type === "http" && backendServes(s) !== "decision")
      .map(([k]) => k);
    if (httpKeys.length === 0) return;
    Promise.allSettled(httpKeys.map((k) => probeBackend(k))).then(() => refresh());
  }, [overview, probed]);

  // Runtime failures can arrive or recover while no download or probe is active.
  useVisiblePoll(refresh, 30_000);

  const hasActiveDownload = (overview?.activeDownloads?.length ?? 0) > 0;
  useVisiblePoll(refresh, 1000, { enabled: hasActiveDownload });
  const hasProbingBackend = Object.values(overview?.inference?.backends ?? {}).some((b) => b.status === "probing");
  useVisiblePoll(refresh, 1000, { enabled: hasProbingBackend });
  const hasProbingCodex = overview?.inference?.codex?.status === "probing";
  useVisiblePoll(refresh, 1000, { enabled: hasProbingCodex });
  const hasProbingClaudeCode = overview?.inference?.claudeCode?.status === "probing";
  useVisiblePoll(refresh, 1000, { enabled: hasProbingClaudeCode });
  const hasStartingModel = validRoles.some((r) => isModelStarting(r, overview?.inference?.assignments?.[r]));
  useVisiblePoll(refresh, 1000, { enabled: hasStartingModel });
  const codexUpdateActive = codexRuntimeUpdatePresentation(codexRuntimeUpdate).active;
  useVisiblePoll(async () => {
    try {
      const next = await getCodexRuntimeUpdate();
      setCodexRuntimeUpdate(next);
      setCodexRuntimeError(null);
      if (next.operation && !codexRuntimeUpdatePresentation(next).active) await refresh();
    } catch (e) {
      setCodexRuntimeError(e?.message ?? String(e));
      flashErr(e?.message ?? String(e));
    }
  }, 1000, { enabled: codexUpdateActive });
  useVisiblePoll(async () => {
    try {
      const data = await getCodexLogin();
      setCodexLoginFlow(data.flow ?? null);
      if (data.flow?.status === "complete") await refresh();
    } catch {
      // A transient poll failure should not close the login modal.
    }
  }, 2000, { enabled: codexLoginFlow?.status === "pending" });

  const flashOk = (msg) => { setFlash({ kind: "success", message: msg }); setTimeout(() => setFlash(null), 3000); };
  const flashErr = (msg) => setFlash({ kind: "error", message: msg });

  // ── Backend management ──────────────────────────────────────────────────

  /**
   * Write one backend patch from a setup form — a new backend, a backend's
   * decision API, a Decision model assignment — then refresh. A new backend
   * with an OpenAI-compatible URL is probed so its models populate the
   * pickers; with `decisionModel`, the Decision model is checked. A null patch
   * only checks the model again.
   */
  const saveBackend = async (patch, { key, decisionModel } = {}) => {
    try {
      if (patch) {
        const res = await patchAdminConfig(patch);
        if (!res.ok) return { ok: false, error: res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to save the backend." };
      }
      await refresh();
      const saved = patch?.inference?.backends?.[key];
      if (saved?.url) probeBackend(key).then(() => refresh()).catch(() => {});
      if (decisionModel) void verifyDecision(key, decisionModel);
      else if (saved?.type === "http") {
        flashOk(patch.inference.allowRemoteInference ? `Added backend "${key}" and enabled cloud inference.` : `Added backend "${key}".`);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  };

  const onConfigureAnthropic = async () => {
    try {
      const status = await getModelCredentialsStatus();
      const credEntry = (status.items || []).find((e) => e.fileKey === "anthropic");
      if (credEntry) setCredsWizard({ entry: credEntry });
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const onRefreshCodex = async () => {
    if (codexRefreshBusy) return false;
    setCodexRefreshBusy(true);
    try {
      await refreshCodexBackend();
      await refresh();
      return true;
    } catch (e) {
      flashErr(e?.message ?? String(e));
      return false;
    } finally {
      setCodexRefreshBusy(false);
    }
  };

  const onRefreshClaudeCode = async () => {
    if (claudeCodeRefreshBusy) return false;
    setClaudeCodeRefreshBusy(true);
    try {
      await refreshClaudeCodeBackend();
      await refresh();
      return true;
    } catch (e) {
      flashErr(e?.message ?? String(e));
      return false;
    } finally {
      setClaudeCodeRefreshBusy(false);
    }
  };

  const onRefreshAnthropic = async () => {
    if (anthropicRefreshBusy) return false;
    setAnthropicRefreshBusy(true);
    try {
      const status = await refreshAnthropicBackend();
      await refresh();
      if (status.status === "ok") {
        flashOk("Refreshed the Anthropic model list.");
        return true;
      }
      flashErr(status.reason ?? "Anthropic model discovery failed.");
      return false;
    } catch (e) {
      flashErr(e?.message ?? String(e));
      await refresh();
      return false;
    } finally {
      setAnthropicRefreshBusy(false);
    }
  };

  const onUpdateCodexRuntime = (action) => {
    const plan = codexRuntimeUpdate?.plan;
    const verb = action === "repair" ? "Repair" : "Update";
    const from = plan?.currentVersion ?? "the current installation";
    const to = plan?.targetVersion ?? "the tested runtime";
    setConfirmState({
      title: `${verb} Codex runtime?`,
      body: html`<div class="codex-update-confirm">
        <p><strong>${from} → ${to}</strong>, the Codex runtime tested with this Omnesis version.</p>
        <p>Your ChatGPT login and model assignments are preserved. New Codex work pauses briefly while active turns finish and the gateway switches runtimes. The gateway stays online throughout.</p>
        <p>Omnesis verifies the replacement before activation. If activation itself fails, it restores the previous runtime.</p>
      </div>`,
      confirmLabel: `${verb} runtime`,
      onConfirm: async () => {
        try {
          setDismissedCodexOperation(null);
          setCodexRuntimeUpdate(await startCodexRuntimeUpdate());
          setCodexRuntimeError(null);
          setShowCodexConfig(true);
        } catch (e) {
          flashErr(e?.message ?? String(e));
        }
      },
    });
  };

  const onCancelCodexRuntimeUpdate = async () => {
    try {
      setCodexRuntimeUpdate(await cancelCodexRuntimeUpdate());
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const onStartCodexLogin = async () => {
    try {
      const flow = await startCodexLogin();
      setCodexLoginFlow(flow);
      if (flow.status === "complete") await onRefreshCodex();
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const onCancelCodexLogin = async () => {
    try {
      const res = await cancelCodexLogin();
      setCodexLoginFlow(res.flow ?? null);
      await refresh();
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const onRemoveCodex = () => {
    setConfirmState({
      title: "Remove Codex backend?",
      body: t("settings.models.codex.removeBody"),
      confirmLabel: "Remove",
      destructive: true,
      onConfirm: async () => {
        try {
          await removeCodexBackend();
          setCodexLoginFlow(null);
          flashOk("Removed Codex backend.");
          await refresh();
        } catch (e) {
          flashErr(e?.message ?? String(e));
        }
      },
    });
  };

  const onTestBackend = async (key) => {
    setTestStates((s) => ({ ...s, [key]: "testing" }));
    try {
      const state = overview.inference.backends[key]?.url
        ? chatTestState(await probeBackend(key))
        : await testDecisionBackend(overview, key);
      setTestStates((s) => ({ ...s, [key]: state }));
      await refresh();
    } catch {
      setTestStates((s) => ({ ...s, [key]: "fail" }));
    }
    setTimeout(() => setTestStates((s) => ({ ...s, [key]: "idle" })), 3000);
  };

  // ── Decision model ──────────────────────────────────────────────────────

  /** Send one test decision to `backendKey/model` and keep its answer. */
  const verifyDecision = async (backendKey, model) => {
    const assignment = `${backendKey}/${model}`;
    setDecisionChecks((all) => ({ ...all, [assignment]: { state: "checking" } }));
    let result;
    try {
      result = backendKey === "typesafe"
        ? await verifyTypeSafeDecision(model)
        : await verifyBackendDecision(backendKey, model);
    } catch (e) {
      result = { ok: false, reason: e?.serverMessage ?? e?.message ?? String(e) };
    }
    setDecisionChecks((all) => ({ ...all, [assignment]: { state: result?.ok ? "ok" : "fail", result } }));
    return result;
  };

  /** Replace a backend's API key; its URLs and decision API stay. */
  const changeBackendKey = async (key, apiKey) => {
    try {
      const res = await patchAdminConfig({ inference: { backends: { [key]: { apiKey } } } });
      if (!res.ok) return { ok: false, error: res.body?.errors?.[0]?.message ?? res.body?.error ?? "Could not change the key." };
      flashOk(`Changed the key for "${key}".`);
      await refresh();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  };

  const onDisableDecisions = (key) => {
    const inUse = assignedDecisionBackend(overview)?.key === key;
    setConfirmState({
      title: `Disable decisions on "${key}"?`,
      body: inUse
        ? "The Decision model uses it and will be turned off. Its chat models stay."
        : "Its chat models stay; only its decision API is removed.",
      confirmLabel: "Disable decisions",
      destructive: true,
      onConfirm: async () => {
        try {
          const res = await patchAdminConfig(disableDecisionPatch(key, overview));
          if (!res.ok) flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to disable decisions.");
          else flashOk(`"${key}" no longer serves decision models.`);
          await refresh();
        } catch (e) {
          flashErr(e?.message ?? String(e));
        }
      },
    });
  };

  const onRemoveBackend = (key) => {
    setConfirmState({
      title: `Remove backend "${key}"?`,
      body: "Any capability using this backend will become unavailable.",
      confirmLabel: "Remove",
      destructive: true,
      onConfirm: async () => {
        try {
          const res = await removeHttpBackend(key);
          if (!res.ok) flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to remove backend.");
          else flashOk(`Removed backend "${key}".`);
          await refresh();
        } catch (e) {
          flashErr(e?.message ?? String(e));
        }
      },
    });
  };

  // ── Local model lifecycle ───────────────────────────────────────────────

  const onInstall = async (entry) => {
    try {
      await installModel(entry.id);
      await refresh();
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const onCancelDownload = async (id) => {
    try { await cancelModelDownload(id); await refresh(); } catch (e) { flashErr(e?.message ?? String(e)); }
  };

  const onUninstall = (entry) => {
    setConfirmState({
      title: `Remove ${entry.id}?`,
      body: "The model file is deleted from disk. You can re-install it any time from the catalog.",
      confirmLabel: "Remove",
      destructive: true,
      onConfirm: async () => {
        try { await uninstallModel(entry.id); flashOk(`Removed ${entry.id}`); await refresh(); } catch (e) { flashErr(e?.message ?? String(e)); }
      },
    });
  };

  // ── Activation / assignment ─────────────────────────────────────────────

  const performActivation = async (entry, catalogRole) => {
    if (
      entry.kind === "anthropic-api" &&
      !isAnthropicConfigured(overview.inference.backends)
    ) {
      try {
        const status = await getModelCredentialsStatus();
        const credEntry = (status.items || []).find((e) => e.fileKey === "anthropic");
        if (credEntry && !credEntry.configured) {
          setCredsWizard({
            entry: credEntry,
            pendingActivation: { entry, catalogRole, capability: role },
          });
          return;
        }
      } catch {
        // fall through
      }
    }
    if (entry.kind === "anthropic-api") {
      await assignHttp("anthropic", entry.apiModelId);
      return;
    }
    try {
      const res = await activateModel(entry.id, catalogRole, role);
      modelChosen(role);
      flashOk(t(res.willReindex ? "settings.models.activatedReindex" : "settings.models.activated", { name: entry.name }));
      await refresh();
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const requestCloudConsent = (details) => {
    if (cloudConsentRef.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      const pending = { ...details, resolve };
      cloudConsentRef.current = pending;
      setCloudConsent(pending);
    });
  };

  /** Ask in the shared dialog; resolves to whether the owner agreed. */
  const confirmed = (question) =>
    new Promise((resolve) => setConfirmState({ ...question, cancelLabel: t("settings.models.keyForm.cancel"), onConfirm: () => resolve(true), onCancel: () => resolve(false) }));

  const finishCloudConsent = (approved) => {
    const pending = cloudConsentRef.current;
    cloudConsentRef.current = null;
    setCloudConsent(null);
    pending?.resolve(approved);
  };

  const writeAssignment = async (targetRole, patch) => {
    const res = await patchAdminConfig(patch);
    if (res.ok) modelChosen(targetRole);
    return res;
  };

  const saveAssignment = async (targetRole, backendKey, model) => {
    const consent = remoteAssignmentConsent(overview, backendKey, model, targetRole);
    if (targetRole === IMAGE_ROLE) {
      // One question names what leaves: the small copies, and the permission when it is missing.
      const recipient = imageCopiesRecipient(overview, backendKey);
      if (recipient && !await confirmed(remoteImageConfirmation({ recipient, allowsRemote: !consent }))) return null;
    } else if (targetRole === CAPTION_ROLE) {
      const { question, configPatch } = captionAssignment({
        status: imageCaptions.status,
        model,
        recipient: imageCopiesRecipient(overview, backendKey),
        allowsRemote: !consent,
      });
      if (!await confirmed(question)) return null;
      // The gateway shows the model a test picture before it answers.
      setFlash({ kind: "success", message: t("settings.models.caption.checking", { model }) });
      const patch = inferenceAssignmentPatch(targetRole, `${backendKey}/${model}`, !!consent);
      return writeAssignment(targetRole, { inference: { ...patch.inference, ...configPatch() } });
    } else if (consent && !await requestCloudConsent(consent)) return null;
    return writeAssignment(targetRole, inferenceAssignmentPatch(targetRole, `${backendKey}/${model}`, !!consent));
  };

  const setCloudPermission = async (enabled) => {
    if (enabled && !await requestCloudConsent({ services: outsideServices(overview) })) return;
    setCloudBusy(true);
    try {
      const res = await patchAdminConfig({ inference: { allowRemoteInference: enabled } });
      if (!res.ok) throw new Error(res.body?.errors?.[0]?.message ?? res.body?.error ?? t("settings.models.updateConfigError"));
      await refresh();
      flashOk(`Cloud inference ${enabled ? "enabled" : "disabled"}.`);
    } catch (e) { flashErr(e?.message ?? String(e)); }
    finally { setCloudBusy(false); }
  };

  const assignHttp = async (backendKey, model) => {
    // A transcriber is checked before it is assigned: the gateway asks the
    // backend to transcribe one second of audio. A backend that answers it
    // cannot (a chat-only server such as Ollama) is never written to the
    // config, so the role cannot show a green check for a model that will not
    // transcribe anything. A backend that gives no answer is assigned anyway
    // and verified again by the gateway until it answers.
    if (role === "transcriber") {
      flashOk(`Checking that "${backendKey}" can transcribe with ${model}…`);
      let verdict;
      try {
        verdict = await verifyBackendModel(backendKey, model, role, true);
      } catch (e) {
        flashErr(e?.message ?? String(e));
        return;
      }
      if (verdict && !verdict.supported && !verdict.inconclusive) {
        flashErr(`"${backendKey}" cannot transcribe with ${model}: ${verdict.detail}`);
        return;
      }
    }
    // mode: "graceful" (default, zero-downtime) | "hard" (immediate cutover).
    const doAssign = async (mode = "graceful") => {
      try {
        const res = await saveAssignment(role, backendKey, model);
        if (!res) return;
        if (!res.ok) {
          flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to update config.");
          return;
        }
        if (role === "embedder" && mode === "hard") {
          // The config change above kicked off a graceful swap; the hard
          // cutover request supersedes it (gateway newest-wins) — stop the old
          // model now, keyword-only search until the rebuild completes.
          await rebuildIndex("hard");
          flashOk(`Switching ${role} to ${model} — hard cutover; keyword-only search until ready.`);
        } else if (role === "embedder") {
          flashOk(`Switching ${role} to ${model} — search stays live, switches automatically when ready.`);
        } else if (isImageRole(role)) {
          flashOk(t("settings.models.nowUses", { capability: titleOf(role), name: model }));
        } else {
          flashOk(`Switched ${role} to ${model} on "${backendKey}".`);
        }
        await refresh();
        if (isDecisionRole(role) && overview.inference.backends?.[backendKey]?.decision) void verifyDecision(backendKey, model);
      } catch (e) {
        flashErr(e?.message ?? String(e));
      }
    };
    if (role === "embedder") {
      setConfirmState({
        title: `Switch embedding model to ${model}?`,
        body: "Graceful (recommended): search stays live on the current model and switches automatically when the new index is ready — no downtime. Hard cutover stops the current model immediately and drops to keyword-only search until the rebuild finishes.",
        confirmLabel: "Switch (graceful)",
        onConfirm: () => doAssign("graceful"),
        secondaryLabel: "Hard cutover",
        secondaryDestructive: true,
        onSecondary: () => doAssign("hard"),
      });
      return;
    }
    await doAssign();
  };

  const pickLocal = (entry, catalogRole = CAPABILITY_TO_CATALOG[role]) => {
    setShowPicker(false);
    if (catalogRole === "embed") {
      // Graceful swaps now cover a local target too:
      // the new local model builds in an off-main-thread build worker while the
      // active index keeps serving, then flips. Offer the same graceful-vs-hard
      // choice as an HTTP target — graceful (default), hard cutover as the opt-out.
      const doAssign = async (mode = "graceful") => {
        await performActivation(entry, catalogRole);
        if (mode === "hard") {
          try {
            await rebuildIndex("hard");
            flashOk(`Switching ${role} to ${entry.name} — hard cutover; keyword-only search until ready.`);
          } catch (e) {
            flashErr(e?.message ?? String(e));
          }
        }
      };
      setConfirmState({
        title: `Switch embedding model to ${entry.name}?`,
        body: "Graceful (recommended): search stays live on the current model and switches automatically when the new index is ready — no downtime. Hard cutover stops the current model immediately and drops to keyword-only search until the rebuild finishes.",
        confirmLabel: "Switch (graceful)",
        onConfirm: () => doAssign("graceful"),
        secondaryLabel: "Hard cutover",
        secondaryDestructive: true,
        onSecondary: () => doAssign("hard"),
      });
      return;
    }
    if (catalogRole === "transcribe") {
      setConfirmState({
        title: `Use ${entry.name} for transcription?`,
        body: "Voice notes are transcribed locally as sources sync. Already-ingested voice notes are NOT re-transcribed automatically — resync a source to reprocess it.",
        confirmLabel: "Use",
        onConfirm: () => performActivation(entry, catalogRole),
      });
      return;
    }
    void performActivation(entry, catalogRole);
  };

  const pickNative = async (runtime) => {
    setShowPicker(false);
    try {
      const res = await assignCapability(role, runtime.id);
      if (!res.ok) flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? t("settings.models.updateConfigError"));
      else {
        modelChosen(role);
        flashOk(t("settings.models.nowUses", { capability: titleOf(role), name: runtime.name }));
      }
      await refresh();
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const pickAnthropic = (entry) => {
    setShowPicker(false);
    void performActivation(entry, CAPABILITY_TO_CATALOG[role]);
  };

  const pickHttp = (backendKey, model) => {
    setShowPicker(false);
    void assignHttp(backendKey, model);
  };

  const assignCodexModel = async (targetRole, model) => {
    const targetTitle = titleOf(targetRole);
    try {
      const res = await saveAssignment(targetRole, "codex", model);
      if (!res) return false;
      if (!res.ok) {
        flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to update config.");
        return false;
      }
      flashOk(`${targetTitle} now uses ${model} on Codex.`);
      await refresh();
      return true;
    } catch (e) {
      flashErr(e?.message ?? String(e));
      return false;
    }
  };

  const assignClaudeCodeModel = async (targetRole, model) => {
    const targetTitle = titleOf(targetRole);
    try {
      const res = await saveAssignment(targetRole, "claude-code", model);
      if (!res) return false;
      if (!res.ok) {
        flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to update config.");
        return false;
      }
      flashOk(`${targetTitle} now uses ${model} on Claude Code.`);
      await refresh();
      return true;
    } catch (e) {
      flashErr(e?.message ?? String(e));
      return false;
    }
  };

  // TypeSafe serves only the Decision model. Without a key the credentials
  // wizard opens first and the assignment completes when it is saved; with
  // one, or for a self-hosted endpoint that may run without one, the model is
  // assigned straight away.
  const pickTypeSafe = async (model) => {
    setShowPicker(false);
    if (overview.inference.typesafe?.selfHosted) {
      await assignTypeSafe(role, model);
      return;
    }
    try {
      const status = await getModelCredentialsStatus();
      const credEntry = (status.items || []).find((e) => e.fileKey === "typesafe");
      if (credEntry && !typesafeKeyConfigured(credEntry, overview.inference.assignments[role])) {
        setCredsWizard({ entry: credEntry, pendingActivation: { kind: "typesafe", model, capability: role } });
        return;
      }
    } catch (e) {
      flashErr(e?.message ?? String(e));
      return;
    }
    await assignTypeSafe(role, model);
  };

  const assignTypeSafe = async (targetRole, model) => {
    const targetTitle = titleOf(targetRole);
    try {
      const res = await saveAssignment(targetRole, "typesafe", model);
      if (!res) return;
      if (!res.ok) {
        flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to update config.");
        return;
      }
      flashOk(`${targetTitle} now uses ${model} on TypeSafe.`);
      await refresh();
      void verifyDecision("typesafe", model);
    } catch (e) {
      flashErr(e?.message ?? String(e));
    }
  };

  const onConfigureTypeSafeKey = (credEntry) => {
    setShowPicker(false);
    setCredsWizard({ entry: credEntry });
  };

  const pickCodex = async (model) => {
    setShowPicker(false);
    return assignCodexModel(role, model);
  };

  const pickClaudeCode = async (model) => {
    setShowPicker(false);
    return assignClaudeCodeModel(role, model);
  };

  // Apply one "Recently used" entry: catalog models go through the same
  // local-use path (including the embedder cutover choice and the Anthropic
  // key wizard) with the server-provided catalog role — which covers chat
  // roles the portal's own catalog map doesn't list. Anything else assigns
  // the raw value, splitting backend/model for the HTTP confirm flow and
  // assigning bare values (native OCR runtimes, replay) directly. The
  // branching decision is `classifyRecentApply` (unit-tested in
  // model-config.js); this only wires it to the view's actions.
  const pickRecent = (entry) => {
    const decision = classifyRecentApply(entry, overview.catalog);
    if (decision.kind === "error") {
      setShowPicker(false);
      flashErr(decision.message);
      return;
    }
    if (decision.kind === "activate") {
      if (decision.entry.kind === "anthropic-api") {
        setShowPicker(false);
        void performActivation(decision.entry, decision.catalogRole);
      } else pickLocal(decision.entry, decision.catalogRole);
      return;
    }
    setShowPicker(false);
    if (decision.kind === "assignRaw") {
      assignCapability(role, decision.value)
        .then(async (res) => {
          if (!res.ok) {
            flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to update config.");
          } else {
            modelChosen(role);
            flashOk(`Switched ${role} to ${decision.value}.`);
          }
          await refresh();
        })
        .catch((e) => flashErr(e?.message ?? String(e)));
      return;
    }
    if (decision.backendKey === "typesafe") {
      void pickTypeSafe(decision.model);
      return;
    }
    void assignHttp(decision.backendKey, decision.model);
  };

  const onDisable = () => {
    const cap = capabilityFor(overview, role);
    const reset = defaultsToAgent(cap);
    const pictures = { [IMAGE_ROLE]: "settings.models.image", [CAPTION_ROLE]: "settings.models.caption" }[role];
    setConfirmState({
      title: pictures ? t(`${pictures}.disableTitle`) : reset ? t("settings.models.cap.resetTitle", { title: cap.title }) : `Disable ${role}?`,
      body: pictures ? t(`${pictures}.disableBody`) : reset ? t("settings.models.cap.resetBody") : "This capability will be turned off until you choose a model again.",
      confirmLabel: t(reset ? "settings.models.cap.useAgentModel" : "settings.models.cap.disable"),
      cancelLabel: pictures ? t("settings.models.keyForm.cancel") : undefined,
      destructive: !reset,
      onConfirm: async () => {
        try {
          const res = await assignCapability(role, null);
          if (res.ok) modelCleared(role);
          if (!res.ok) flashErr(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to update config.");
          else if (pictures) flashOk(t(`${pictures}.disabled`));
          else flashOk(reset ? t("settings.models.cap.resetSuccess") : `Disabled ${role}.`);
          await refresh();
        } catch (e) {
          flashErr(e?.message ?? String(e));
        }
      },
    });
  };

  const onSaveBehavior = async (assignment, values, expectedValues) => {
    try {
      await saveModelBehavior(role, assignment, values, expectedValues);
      await refresh();
      flashOk("Model settings saved.");
    } catch (error) {
      if (error?.status === 409) await refresh();
      throw error;
    }
  };

  // ── Render ──────────────────────────────────────────────────────────────

  if (error && !overview) {
    return html`<div class="config-view"><div class="config-banner error">${t("settings.models.loadError", { error })}</div></div>`;
  }
  if (!overview) {
    return html`<div class="config-view"><${Loading} variant="cards" label=${t("settings.models.loading")} /></div>`;
  }

  return html`
    <div class="config-view models-view">
      ${view !== "grid"
        ? html`<header class="config-header">
            <div>
                <button class="models-back" onClick=${() => navigate("/portal/settings/models")}>${t("settings.models.back")}</button>
                ${
                  // A capability's detail opens with its own titled hero card,
                  // so only the backend list needs a heading of its own.
                  view === "backends"
                    ? html`<h2 class="models-section-title">${t("settings.models.backendsHeading")}</h2>`
                    : null
                }
            </div>
          </header>`
        : null}

      ${flash ? html`<div class=${`config-banner ${flash.kind}`}>${flash.message}</div>` : null}
      <${ModelHealthWarnings} overview=${overview} role=${view === "capability" ? role : null} />
      ${codexRuntimeError
        ? html`<div class="config-banner error" role="alert">
            ${t("settings.models.codexStatusError", { error: codexRuntimeError })}
            <button class="btn-tiny" onClick=${refreshCodexRuntimePlan}>${t("settings.models.retry")}</button>
          </div>`
        : null}

      <${CloudInferenceConsentModal}
        open=${!!cloudConsent}
        modelName=${cloudConsent?.modelName}
        providerLabel=${cloudConsent?.providerLabel}
        services=${cloudConsent?.services}
        onConfirm=${() => finishCloudConsent(true)}
        onCancel=${() => finishCloudConsent(false)}
      />
      ${view === "grid"
        ? html`<${CapabilityGrid}
            overview=${overview}
            imageSearch=${imageSearch.status}
            imageCaptions=${imageCaptions.status}
            pending=${pending}
            onConfigureBackends=${() => navigate("/portal/settings/models/backends")}
          >
            <div class="models-cloud-control">
              <h2>${t("settings.models.cloudTitle")}</h2>
              <button type="button" class="models-cloud-switch" role="switch"
                aria-checked=${overview.inference.allowRemoteInference === true}
                aria-label=${t("settings.models.cloudAria")} disabled=${cloudBusy}
                onClick=${() => setCloudPermission(overview.inference.allowRemoteInference !== true)}>
                <span class="sr-only">${t(overview.inference.allowRemoteInference === true ? "settings.models.cloudDisableSr" : "settings.models.cloudEnableSr")}</span>
                <span class="models-cloud-switch-thumb" aria-hidden="true"></span>
              </button>
              <span role="status">${cloudBusy ? t("settings.models.keyForm.saving") : overview.inference.allowRemoteInference === true ? t("settings.models.enabled") : t("settings.models.disabled")}</span>
            </div>
          <//>`
        : null}

      ${view === "backends"
        ? html`<${BackendsDetail}
            overview=${overview}
            anthropicRefreshBusy=${anthropicRefreshBusy}
            codexRefreshBusy=${codexRefreshBusy}
            codexRuntimeUpdate=${visibleCodexRuntimeUpdate}
            codexLoginPending=${codexLoginFlow?.status === "pending"}
            claudeCodeRefreshBusy=${claudeCodeRefreshBusy}
            testStates=${testStates}
            onAddBackend=${() => setShowAddBackend(true)}
            onConfigureAnthropic=${onConfigureAnthropic}
            onConfigureCodex=${() => setShowCodexConfig(true)}
            onConfigureClaudeCode=${() => setShowClaudeCodeConfig(true)}
            onRefreshAnthropic=${onRefreshAnthropic}
            onRefreshCodex=${onRefreshCodex}
            onRefreshClaudeCode=${onRefreshClaudeCode}
            onUpdateCodexRuntime=${onUpdateCodexRuntime}
            onRemoveBackend=${onRemoveBackend}
            onRemoveCodex=${onRemoveCodex}
            onTestBackend=${onTestBackend}
            onChangeKey=${changeBackendKey}
            onDisableDecisions=${onDisableDecisions}
          />`
        : null}

      ${view === "capability"
        ? html`<${CapabilityDetail}
            role=${role}
            overview=${overview}
            imageSearch=${imageSearch}
            imageCaptions=${imageCaptions}
            pending=${pending}
            onOpenPicker=${() => setShowPicker(true)}
            onUseNative=${pickNative}
            onAddBackend=${() => setShowAddBackend(true)}
            onDisable=${onDisable}
            onSaveBehavior=${onSaveBehavior}
            decisionChecks=${decisionChecks}
            onVerifyDecision=${verifyDecision}
          />`
        : null}

      ${showAddBackend
        ? html`<${AddBackendModal}
            overview=${overview}
            onClose=${() => setShowAddBackend(false)}
            onSaveBackend=${saveBackend}
            onConfigureAnthropic=${onConfigureAnthropic}
            onConfigureCodex=${() => setShowCodexConfig(true)}
            onConfigureClaudeCode=${() => setShowClaudeCodeConfig(true)}
          />`
        : null}

      ${showClaudeCodeConfig
        ? html`<${ClaudeCodeConfigModal}
            overview=${overview}
            refreshing=${claudeCodeRefreshBusy}
            onClose=${() => setShowClaudeCodeConfig(false)}
            onRefresh=${onRefreshClaudeCode}
            onSwitchModel=${assignClaudeCodeModel}
          />`
        : null}

      ${showCodexConfig
        ? html`<${CodexConfigModal}
            overview=${overview}
            loginFlow=${codexLoginFlow}
            refreshing=${codexRefreshBusy}
            runtimeUpdate=${visibleCodexRuntimeUpdate}
            onClose=${() => setShowCodexConfig(false)}
            onStartLogin=${onStartCodexLogin}
            onCancelLogin=${onCancelCodexLogin}
            onRefresh=${onRefreshCodex}
            onRuntimeUpdate=${onUpdateCodexRuntime}
            onCancelRuntimeUpdate=${onCancelCodexRuntimeUpdate}
            onDismissRuntimeResult=${() => setDismissedCodexOperation(codexRuntimeUpdate?.operation?.id ?? null)}
            onSwitchModel=${assignCodexModel}
            onRemove=${onRemoveCodex}
          />`
        : null}

      ${showPicker && role
        ? html`<${ModelConfigModal}
            role=${role}
            capTitle=${titleOf(role)}
            overview=${overview}
            sys=${sys}
            codexLoginFlow=${codexLoginFlow}
            codexRefreshing=${codexRefreshBusy}
            codexRuntimeUpdate=${visibleCodexRuntimeUpdate}
            claudeCodeRefreshing=${claudeCodeRefreshBusy}
            onClose=${() => setShowPicker(false)}
            onSaveBackend=${saveBackend}
            onPickNative=${pickNative}
            onPickLocal=${pickLocal}
            onPickAnthropic=${pickAnthropic}
            onPickHttp=${pickHttp}
            onPickCodex=${pickCodex}
            onPickClaudeCode=${pickClaudeCode}
            onRefreshClaudeCode=${onRefreshClaudeCode}
            onPickTypeSafe=${pickTypeSafe}
            onConfigureTypeSafeKey=${onConfigureTypeSafeKey}
            onPickRecent=${pickRecent}
            decisionChecks=${decisionChecks}
            onVerifyDecision=${verifyDecision}
            onStartCodexLogin=${onStartCodexLogin}
            onCancelCodexLogin=${onCancelCodexLogin}
            onRefreshCodex=${onRefreshCodex}
            onCodexRuntimeUpdate=${onUpdateCodexRuntime}
            onCancelCodexRuntimeUpdate=${onCancelCodexRuntimeUpdate}
            onDismissCodexRuntimeResult=${() => setDismissedCodexOperation(codexRuntimeUpdate?.operation?.id ?? null)}
            onInstall=${onInstall}
            onUninstall=${onUninstall}
            onCancelDownload=${onCancelDownload}
          />`
        : null}

      ${credsWizard
        ? html`<${CredentialsWizard}
            entry=${credsWizard.entry}
            saveCredentials=${setModelProviderCredentials}
            onClose=${async (updated) => {
              const pending = credsWizard;
              setCredsWizard(null);
              if (updated && pending?.pendingActivation?.kind === "typesafe") {
                const { model, capability } = pending.pendingActivation;
                await assignTypeSafe(capability, model);
              } else if (updated && pending?.pendingActivation) {
                const { entry, catalogRole, capability } = pending.pendingActivation;
                try {
                  const res = entry.kind === "anthropic-api"
                    ? await saveAssignment(capability, "anthropic", entry.apiModelId)
                    : await activateModel(entry.id, catalogRole, capability);
                  if (!res) return;
                  if (res.ok === false) throw new Error(res.body?.errors?.[0]?.message ?? res.body?.error ?? "Failed to update config.");
                  modelChosen(capability);
                  flashOk(res.willReindex ? `Activated ${entry.name} — reindex started.` : `Activated ${entry.name}.`);
                  await refresh();
                } catch (e) {
                  flashErr(e?.message ?? String(e));
                }
              } else if (updated) {
                await refresh();
              }
            }}
          />`
        : null}

      <${ConfirmModal}
        open=${!!confirmState}
        title=${confirmState?.title}
        body=${confirmState?.body}
        confirmLabel=${confirmState?.confirmLabel}
        destructive=${!!confirmState?.destructive}
        secondaryLabel=${confirmState?.secondaryLabel ?? null}
        secondaryDestructive=${!!confirmState?.secondaryDestructive}
        cancelLabel=${confirmState?.cancelLabel}
        onCancel=${() => {
          confirmState?.onCancel?.();
          setConfirmState(null);
        }}
        onConfirm=${async () => {
          const fn = confirmState?.onConfirm;
          setConfirmState(null);
          if (fn) await fn();
        }}
        onSecondary=${async () => {
          const fn = confirmState?.onSecondary;
          setConfirmState(null);
          if (fn) await fn();
        }}
      />
    </div>
  `;
}
