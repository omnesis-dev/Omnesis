// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Backend-option derivation for the Models flows — the grid of "where can a
 * model for this capability come from" cards, and the grid of "what backend do
 * you want to add" cards. Both are pure projections of the `/admin/models`
 * overview, so they're unit-testable without a DOM.
 *
 * Backends are GLOBAL (an HTTP backend or the Anthropic key, once configured,
 * is shared by every capability) — so these helpers read the same backend set
 * regardless of which capability the user is on. Configuring OpenAI while
 * enabling the Agent makes it available the moment you open the Embedder
 * picker; that "intent-based" sharing is the data model, surfaced here.
 */

import { filterBackendModels } from "./backend-model-filter.js";
import { isLoopbackInferenceUrl } from "./cloud-inference.js";
import { t } from "./i18n.js";
import { addablePresets, backendServes, presetServes } from "./backend-setup.js";
import { formatNumber } from "./locale-format.js";

/**
 * Capability role → bundled-catalog role. A capability with no bundled catalog
 * (ocr, image-embedder) maps to `undefined`: it has no Local or
 * Anthropic-catalog card, only HTTP backends.
 */
export const CAPABILITY_TO_CATALOG = {
  embedder: "embed",
  "image-embedder": undefined,
  "image-captioner": "agent",
  agent: "agent",
  "privacy-reviewer": "agent",
  "background-agent": "agent",
  "entailment-verifier": "agent",
  "watch-compiler": "agent",
  "watch-judge": "agent",
  // A decision is read from a chat model's next token.
  decision: "agent",
  transcriber: "transcribe",
  ocr: undefined,
  "speech-to-speech": undefined,
};

/**
 * TypeSafe model the Decision picker offers first. The operator can edit it;
 * the gateway accepts any `typesafe/<model>` id TypeSafe serves.
 */
export const TYPESAFE_DEFAULT_MODEL = "jev-1.13.0";

/**
 * Whether a capability is the Decision model. The gateway serves it from
 * TypeSafe or a backend's decision API, and in experimental mode from a local
 * chat model or an OpenAI-compatible HTTP backend that returns token
 * probabilities; it refuses the cloud chat runtimes (Codex, Claude Code,
 * Anthropic), which return none, and refuses TypeSafe for every other role.
 */
export function isDecisionRole(role) {
  return role === "decision";
}

/** Effective Anthropic key presence, including environment-backed credentials. */
export function isAnthropicConfigured(backends) {
  const anthropic = backends?.anthropic;
  return (
    anthropic?.hasApiKey === true ||
    (anthropic?.hasApiKey === undefined && anthropic?.status === "ok")
  );
}

/** The two roles that read pictures. */
export function isImageRole(role) {
  return role === "image-embedder" || role === "image-captioner";
}

/**
 * Whether this gateway offers models that read pictures, which it does while
 * Image Understanding is on. The model pages then also say which server runs a
 * model, and list the sources that need setting up last.
 */
export function offersImageModels(overview) {
  return (overview?.capabilities ?? []).some((cap) => isImageRole(cap.role));
}

/** Chat roles the bundled GGUF models cannot serve: they read no pictures. */
const NO_LOCAL_MODEL = new Set(["image-captioner"]);

/** The bundled-catalog entries of one kind ("gguf" or "anthropic-api") offered for a capability. */
export function catalogEntriesFor(catalog, role, kind) {
  const catalogRole = CAPABILITY_TO_CATALOG[role];
  if (!catalogRole || (kind === "gguf" && NO_LOCAL_MODEL.has(role))) return [];
  return (catalog ?? []).filter((entry) => entry.kind === kind && (entry.roles ?? []).includes(catalogRole));
}

/** Role-matching ("suggested") model count a configured HTTP backend serves. */
function httpFitCount(backend, role) {
  return filterBackendModels(backend?.modelRoles ?? {}, role).suggestedCount;
}

/** Every model a configured HTTP backend lists, whatever it is for. */
const listedCount = (backend) => Object.keys(backend?.modelRoles ?? {}).length;

/**
 * Card summary for a configured HTTP backend: how many models it serves for
 * the role, that it has models but none known to serve it (only for an option
 * with a `listedCount`), or that it doesn't list them. A server that answers but has no
 * model list (whisper.cpp's server, for one) would otherwise read as serving
 * none, though it serves the model id typed into its picker.
 */
export function httpBackendModelSummary(opt) {
  if (opt.status === "reachable") return "Doesn't list its models";
  if (opt.fitCount === 0 && opt.listedCount > 0) {
    return t("settings.modelCfg.grid.noneRecognized", { count: opt.listedCount, n: formatNumber(opt.listedCount) });
  }
  return `${opt.fitCount} model${opt.fitCount !== 1 ? "s" : ""}`;
}

/** Models a built-in CLI backend (Codex, Claude Code) advertises for a role. */
function cliBackendFitCount(status, role) {
  if (!status?.models?.length) return 0;
  const rolesByModel = status.modelRoles ?? {};
  return status.models.filter((model) => rolesByModel[model]?.includes(role)).length;
}

/** Whether Claude Code can serve assignments: signed in with a model catalog. */
export function isClaudeCodeReady(claudeCode) {
  return claudeCode?.status === "ok" && claudeCode?.loggedIn === true;
}

/**
 * Who runs an HTTP assignment's model and where: the provider's name, or the
 * backend's own when no provider is known, then this machine or the host.
 */
export function httpModelSource(overview, assignment, display) {
  const url = overview.inference?.backends?.[assignment.backendKey]?.url ?? assignment.url;
  const name = !display || display.providerId === "http" ? assignment.backendKey : display.providerLabel;
  if (isLoopbackInferenceUrl(url)) return { name, where: t("settings.modelCfg.grid.onThisMachine") };
  try {
    return { name, where: new URL(url).hostname };
  } catch {
    return { name, where: "" };
  }
}

/** Exact serving-provider logo identity for a configured HTTP backend. */
export function catalogProviderForBackend(overview, backendKey) {
  const prefix = `${backendKey}/`;
  for (const [assignment, facts] of Object.entries(overview?.modelControls ?? {})) {
    if (assignment.startsWith(prefix) && facts?.source === "models.dev") {
      return facts.providerId;
    }
  }
  return null;
}

/**
 * The runtimes the gateway's operating system provides for a role (Apple Vision
 * and Apple Speech on a Mac), runnable or not.
 */
export function nativeRuntimesFor(overview, role) {
  return (overview?.inference?.nativeRuntimes ?? []).filter((runtime) => runtime.role === role);
}

/** The only providers the gateway offers for a role, or null when every general one fits. */
export function roleProviders(overview, role) {
  return overview.capabilities?.find((cap) => cap.role === role)?.providers ?? null;
}

/**
 * Options for a role only its own providers serve: the backends already
 * configured that may, those providers, then "Other server". A backend made
 * from a general provider shows only when it lists a model for the role; any
 * other may serve one under a name nothing recognizes.
 */
function roleProviderOptions(overview, role, providers) {
  const general = new Set((overview.presets ?? []).map((preset) => preset.id));
  const backends = Object.entries(overview.inference?.backends ?? {})
    .filter(([, backend]) => backend.type === "http" && backendServes(backend) !== "decision")
    .map(([key, backend]) => ({ key, backend, fitCount: httpFitCount(backend, role) }))
    .filter(({ key, backend, fitCount }) => fitCount > 0 || !(general.has(key) || general.has(backend.preset)));
  return [
    ...backends.map(({ key, backend, fitCount }) => ({
      kind: "custom",
      id: key,
      logoProviderId: catalogProviderForBackend(overview, key),
      configured: true,
      fitCount,
      listedCount: listedCount(backend),
      status: backend.status,
    })),
    ...providers
      .filter((preset) => !backends.some(({ key }) => key === preset.id))
      .map((preset) => ({ kind: "preset", id: preset.id, preset, roleOnly: true, configured: false, fitCount: 0 })),
    { kind: "add-custom" },
  ];
}

/**
 * Options for the capability model picker — the grid the user picks a model
 * source from. Ordered: the operating system's own runtimes, Local, each preset with an OpenAI-compatible API,
 * each other backend that has one, Codex and Claude Code for roles they
 * advertise, Anthropic, then "Other server". A backend or preset that serves
 * only decision models has no card here.
 * Local/Anthropic cards appear only when the role has bundled catalog entries
 * for them. For a decision role this is the chat-model grid of its picker:
 * the TypeSafe card first, then — only when the gateway allows chat models for
 * it (`decisionChatModels`, experimental mode) — Local and the Chat
 * Completions HTTP backends; Codex, Claude Code and
 * Anthropic return no token probabilities, so they are withheld, and TypeSafe
 * serves nothing else.
 *
 * Each option carries the data a card needs: `configured` (is the backend set
 * up), `fitCount` (role-matching models it serves, when configured), and the
 * probe `status`.
 *
 * @returns {Array<object>} option descriptors keyed by `kind`:
 *   "native" | "local" | "preset" | "custom" | "codex" | "claude-code" | "anthropic" |
 *   "add-custom" | "typesafe".
 */
export function buildModelPickerOptions(overview, role) {
  const pictures = offersImageModels(overview);
  const providers = roleProviders(overview, role);
  if (providers) return roleProviderOptions(overview, role, providers);

  const decision = isDecisionRole(role);
  // Roles that need a Chat Completions backend (the Responses API has no
  // single-token judgement shape they use).
  const needsChatCompletions = decision || role === "watch-judge";

  const presets = overview.presets ?? [];
  const backends = overview.inference?.backends ?? {};
  const codex = overview.inference?.codex;
  const claudeCode = overview.inference?.claudeCode;
  const catalog = overview.catalog ?? [];
  if (role === "speech-to-speech") {
    const options = Object.entries(backends)
      .filter(([, backend]) => backend.type === "http" && Object.values(backend.modelRoles ?? {}).some((roles) => roles.includes(role)))
      .map(([key, backend]) => ({kind:"custom",id:key,logoProviderId:"openai",configured:true,fitCount:httpFitCount(backend,role),status:backend.status}));
    const preset = presets.find((item) => item.id === "openai");
    if (preset && !options.some((option) => option.id === "openai")) {
      let key = "openai";
      let suffix = 2;
      while (backends[key]) key = `openai-${suffix++}`;
      options.unshift({kind:"preset",id:key,preset:{...preset,id:key},providerId:"openai",configured:false,fitCount:0});
    }
    return options;
  }


  const options = decision ? [{ kind: "typesafe" }] : nativeRuntimesFor(overview, role).map((runtime) => ({ kind: "native", id: runtime.id, runtime }));
  if (decision && overview.inference?.decisionChatModels !== true) return options;

  const localCount = catalogEntriesFor(catalog, role, "gguf").length;
  if (localCount > 0) options.push({ kind: "local", count: localCount });

  const presetIds = new Set(presets.map((p) => p.id));
  // `presets` are the providers with an OpenAI-compatible API; a backend that
  // serves only decision models has no card here.
  for (const preset of presets) {
    const backend = backends[preset.id];
    if (pictures && role !== "transcriber" && presetServes(preset) === "transcription") continue;
    if (needsChatCompletions && backend?.protocol === "responses") continue;
    const configured = backend?.type === "http" && backendServes(backend) !== "decision";
    options.push({
      kind: "preset",
      id: preset.id,
      preset,
      configured,
      fitCount: configured ? httpFitCount(backend, role) : 0,
      ...(pictures ? { listedCount: listedCount(backend) } : {}),
      status: backend?.status,
    });
  }

  for (const [key, backend] of Object.entries(backends)) {
    if (backend.type !== "http" || backendServes(backend) === "decision" || presetIds.has(key)) continue;
    if (pictures && role !== "transcriber" && backendServes(backend) === "transcription") continue;
    if (needsChatCompletions && backend.protocol === "responses") continue;
    options.push({
      kind: "custom",
      id: key,
      logoProviderId: catalogProviderForBackend(overview, key),
      configured: true,
      fitCount: httpFitCount(backend, role),
      ...(pictures ? { listedCount: listedCount(backend) } : {}),
      status: backend.status,
    });
  }

  const codexCount = decision ? 0 : cliBackendFitCount(codex, role);
  if (codex?.configured === true && codexCount > 0) {
    options.push({
      kind: "codex",
      configured: codex.status === "ok" && codex.loggedIn === true,
      fitCount: codexCount,
      status: codex.status,
      loggedIn: codex.loggedIn === true,
    });
  }

  const claudeCodeCount = decision ? 0 : cliBackendFitCount(claudeCode, role);
  if (claudeCode?.installed === true && claudeCodeCount > 0) {
    options.push({
      kind: "claude-code",
      configured: isClaudeCodeReady(claudeCode),
      fitCount: claudeCodeCount,
      status: claudeCode.status,
      loggedIn: claudeCode.loggedIn === true,
      installed: true,
    });
  }

  const anthropicCount = decision ? 0 : catalogEntriesFor(catalog, role, "anthropic-api").length;
  if (anthropicCount > 0) {
    options.push({
      kind: "anthropic",
      configured: isAnthropicConfigured(backends),
      count: anthropicCount,
    });
  }

  if (!pictures) return [...options, { kind: "add-custom" }];
  // What can be used now comes before what still needs a key or an address.
  const needsSetup = (option) => option.configured === false;
  return [
    ...options.filter((option) => !needsSetup(option)),
    ...options.filter(needsSetup),
    { kind: "add-custom" },
  ];
}

/**
 * Options for the "Add a backend" grid — not capability-scoped, so no Local
 * card and no per-role counts. Every preset a backend can be made from (all
 * but the built-in TypeSafe), whatever it serves; each preset and Anthropic
 * carry a `configured` flag so the grid can mark backends you've already set
 * up; "add-custom" (Other server) is always last. Claude Code is offered whenever the gateway reports on it, even
 * when the CLI is missing, so its pane can explain how to install it.
 */
export function buildAddBackendOptions(overview) {
  const backends = overview.inference?.backends ?? {};
  const codex = overview.inference?.codex;
  const claudeCode = overview.inference?.claudeCode;
  const options = addablePresets(overview).map((preset) => ({
    kind: "preset",
    id: preset.id,
    preset,
    configured: backends[preset.id]?.type === "http",
    status: backends[preset.id]?.status,
  }));
  options.push({
    kind: "anthropic",
    configured: isAnthropicConfigured(backends),
  });
  if (codex) {
    options.push({
      kind: "codex",
      configured: codex.configured === true,
      fitCount: codex.models?.length ?? 0,
      status: codex.status,
      loggedIn: codex.loggedIn === true,
    });
  }
  if (claudeCode) {
    options.push({
      kind: "claude-code",
      configured: isClaudeCodeReady(claudeCode),
      fitCount: claudeCode.models?.length ?? 0,
      status: claudeCode.status,
      loggedIn: claudeCode.loggedIn === true,
      installed: claudeCode.installed === true,
    });
  }
  options.push({ kind: "add-custom" });
  return options;
}
