// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { plainName, providerName } from "../../library/model-names.js";
import { BUILT_IN, nativeRuntimes } from "./ai-native.js";
import { modelReason } from "./ai-reason.js";
import type { SymbolName } from "../../protocol/shapes.js";
import type {
  Apply,
  Assignment,
  Backend,
  Capability,
  CatalogEntry,
  ModelCredential,
  ModelsOverview,
  Preset,
  RecentModel,
  SignedInService,
} from "./ai-schema.js";

/** Models one kind of work can use, and how each is chosen. */
export interface ModelChoice {
  readonly id: string;
  /** The service that runs it, as `ModelService.key`. */
  readonly service: string;
  readonly model: string;
  readonly name: string;
  readonly apply: Apply;
  /** Runs on the library's computer, so nothing leaves it. */
  readonly onHost: boolean;
  readonly recommended: boolean;
  /** Suggested for this work. Others stay hidden until the owner asks for them. */
  readonly suggested: boolean;
  /** Bytes to download before it can be used. */
  readonly download?: number;
  /** Why it can’t do this work, when a check found that. */
  readonly refused?: string;
}

export interface ModelService {
  readonly key: string;
  readonly name: string;
  readonly brand: string;
  readonly onHost: boolean;
  readonly confidential: boolean;
  /** Whether it answers now. */
  readonly available: boolean;
  /** It does not list its models, so the owner types a name. */
  readonly typed: boolean;
  readonly choices: readonly ModelChoice[];
}

/** Which catalog models can do a kind of work, for the kinds the catalog knows. */
const catalogRoles: Readonly<Record<string, string>> = {
  embedder: "embed",
  agent: "agent",
  "privacy-reviewer": "agent",
  "entailment-verifier": "agent",
  "background-agent": "agent",
  "watch-compiler": "agent",
  "watch-judge": "agent",
  "image-captioner": "agent",
  transcriber: "transcribe",
};
export const catalogRole = (role: string): string | undefined => catalogRoles[role];

/** Chat work the private models can’t do: they read no pictures. */
const noPrivateModel = new Set(["image-captioner"]);

/** Work whose choice of model can be tried on a real request before it is made. */
const checkable = new Set([
  "embedder",
  "agent",
  "privacy-reviewer",
  "background-agent",
  "watch-compiler",
  "watch-judge",
  "entailment-verifier",
  "transcriber",
]);
export const canCheck = (role: string, service: string, overview: ModelsOverview): boolean =>
  checkable.has(role) && overview.inference.backends[service]?.type === "http";

/** An address on the library's own computer, which nothing leaves. */
export function isOnHost(url: string | null | undefined): boolean {
  const host = URL.parse(url ?? "")?.hostname.toLowerCase() ?? "";
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

export interface RoleWords {
  readonly title: string;
  readonly detail: string;
  readonly symbol: SymbolName;
}

const roleWords: Readonly<Record<string, RoleWords>> = {
  agent: {
    title: "Answers questions",
    detail: "Writes answers from your library when you ask.",
    symbol: "answer",
  },
  embedder: {
    title: "Understands meaning",
    detail: "Finds things by what they mean, not only exact words.",
    symbol: "search",
  },
  "image-embedder": {
    title: "Image search",
    detail: "Finds photos and picture attachments by what they show.",
    symbol: "image",
  },
  "image-captioner": {
    title: "Image descriptions",
    detail: "Writes a short description of each photo and picture attachment.",
    symbol: "note",
  },
  ocr: {
    title: "Reads images",
    detail: "Reads the text in photos and scanned documents.",
    symbol: "image",
  },
  transcriber: {
    title: "Transcribes voice",
    detail: "Turns voice notes and recordings into text.",
    symbol: "microphone",
  },
  "privacy-reviewer": {
    title: "Reviews privacy",
    detail: "Checks answers before other apps receive them.",
    symbol: "shield",
  },
};
export const wordsForRole = (capability: Capability): RoleWords =>
  roleWords[capability.role] ?? {
    title: capability.title,
    // The library explains the rest of these at length, for whoever runs it.
    detail: capability.description.split(/(?<=\.)\s/, 1)[0]!,
    symbol: "sparkle",
  };

/** A kind of work by its identifier alone, where the library is not running to describe it. */
export const roleTitle = (role: string): string =>
  roleWords[role]?.title ?? `Model for ${role.replaceAll("-", " ")}`;

export const USES_AGENT = "Uses the model for answers";

/** Whether the model for answers does this work until the owner chooses one for it. */
export const defaultsToAgent = ({ role, fallbackRole }: Capability): boolean =>
  // Libraries that don't name the default yet have it for this work alone.
  fallbackRole === "agent" || (fallbackRole == null && role === "watch-compiler");

/** The model in use can be the same one chosen for this work itself, so the saved choice decides. */
export const followsAgent = (capability: Capability, overview: ModelsOverview): boolean =>
  defaultsToAgent(capability) && overview.modelSettings?.[capability.role]?.assignment === null;

/** Why the model meant for this work can't do it, such as a service that was removed. */
export function unresolvedReason(
  capability: Capability,
  overview: ModelsOverview,
): string | undefined {
  const assignment = overview.inference.assignments[capability.role];
  return assignment?.kind === "unresolved" ? modelReason(assignment) : undefined;
}

/** The kinds of work the owner can choose a model for, answers first. */
export function capabilities(overview: ModelsOverview): Capability[] {
  const shown = overview.capabilities.filter((capability) => !capability.backendFamily);
  return [
    ...shown.filter(({ role }) => role === "agent"),
    ...shown.filter(({ role }) => role !== "agent"),
  ];
}

/** Every service the library knows how to reach, including those offered for one kind of work only. */
export const knownPresets = (overview: ModelsOverview): Preset[] => [
  ...overview.presets,
  ...overview.capabilities.flatMap(({ providers }) => providers ?? []),
];

const presetOf = (backend: Backend, overview: ModelsOverview): Preset | undefined =>
  knownPresets(overview).find(({ id }) => id === backend.preset);

/**
 * Whether a connected service may do work that only certain services can: it lists a model for it,
 * or it is a server of the owner's own, whose models can have any name.
 */
function mayServe(key: string, backend: Backend, role: string, overview: ModelsOverview): boolean {
  if (!overview.capabilities.find((capability) => capability.role === role)?.providers) return true;
  const general = overview.presets.some(({ id }) => id === key || id === backend.preset);
  return !general || Object.values(backend.modelRoles ?? {}).some((able) => able.includes(role));
}

const byName = (a: string, b: string): number =>
  a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

function catalogChoice(
  entry: CatalogEntry,
  role: string,
  service: string,
  installed: ReadonlySet<string>,
): ModelChoice {
  const local = entry.kind === "gguf";
  const missing = local && !installed.has(entry.id);
  return {
    id: `${service}/${entry.id}`,
    service,
    model: entry.id,
    name: plainName(entry.name),
    apply: { type: "activate", catalogId: entry.id, catalogRole: role },
    onHost: local,
    recommended: entry.recommended === true,
    suggested: true,
    ...(missing ? { download: entry.sizeBytes ?? 0 } : {}),
  };
}

function httpService(key: string, backend: Backend, role: string, overview: ModelsOverview) {
  const preset = presetOf(backend, overview);
  const onHost = isOnHost(backend.url);
  const refusals = new Map(
    (backend.verdicts ?? [])
      .filter((item) => item.role === role && !item.supported && !item.inconclusive)
      .map((item) => [item.model, item.detail ?? "This model can’t do this."]),
  );
  const known = preset?.knownModels ?? [];
  const suggests = (id: string) => backend.modelRoles?.[id]?.includes(role) === true;
  const ids = [...new Set([...(backend.models ?? []), ...Object.keys(backend.modelRoles ?? {})])]
    // Only a model made for calls can hold one, so the others are not offered at all.
    .filter((id) => role !== "speech-to-speech" || suggests(id))
    .sort(byName);
  const first = known.find((id) => ids.includes(id) && suggests(id));
  return {
    key,
    name: providerName(preset?.name ?? key),
    brand: preset?.id ?? key,
    onHost,
    confidential: Boolean(backend.confidential ?? preset?.confidential),
    available: backend.status !== "unreachable",
    typed: ids.length === 0 && backend.status !== "unreachable" && role !== "speech-to-speech",
    choices: ids.map((id): ModelChoice => {
      const refused = refusals.get(id);
      return {
        id: `${key}/${id}`,
        service: key,
        model: id,
        name: id,
        apply: { type: "assign", value: `${key}/${id}` },
        onHost,
        recommended: id === first,
        suggested: suggests(id),
        ...(refused === undefined ? {} : { refused }),
      };
    }),
  } satisfies ModelService;
}

function planService(
  key: "codex" | "claude-code",
  name: string,
  service: SignedInService | null | undefined,
  role: string,
): ModelService | undefined {
  const ids = (service?.models ?? []).filter((id) => service?.modelRoles?.[id]?.includes(role));
  if (!service?.loggedIn || service.runtime?.supported === false || ids.length === 0) {
    return undefined;
  }
  return {
    key,
    name,
    brand: key,
    onHost: false,
    confidential: false,
    available: service.status !== "unreachable",
    typed: false,
    choices: ids.map((id) => {
      const detail = service.modelDetails?.find((item) => item.id === id);
      return {
        id: `${key}/${id}`,
        service: key,
        model: id,
        name: detail?.name ?? id,
        apply: { type: "assign", value: `${key}/${id}` },
        onHost: false,
        recommended: detail?.recommended === true,
        suggested: true,
      };
    }),
  };
}

/** Every connected service with a model for this work: the library's own computer first. */
export function servicesFor(role: string, overview: ModelsOverview): ModelService[] {
  const { inference, catalog } = overview;
  const kind = catalogRole(role);
  const installed = new Set(overview.installed.map(({ id }) => id));
  const services: (ModelService | undefined)[] = nativeRuntimes(role, overview)
    .filter(({ available }) => available)
    .map(({ id, name }) => ({
      key: id,
      name: BUILT_IN,
      brand: "local",
      onHost: true,
      confidential: false,
      available: true,
      typed: false,
      choices: [
        {
          id,
          service: id,
          model: id,
          name,
          apply: { type: "assign", value: id },
          onHost: true,
          recommended: true,
          suggested: true,
        },
      ],
    }));
  const entries = (of: string) =>
    catalog.filter(
      (entry) => kind !== undefined && entry.kind === of && entry.roles.includes(kind),
    );
  const local = noPrivateModel.has(role) ? [] : entries("gguf");
  if (local.length > 0) {
    services.push({
      key: "local",
      name: "Private model",
      brand: "local",
      onHost: true,
      confidential: false,
      available: true,
      typed: false,
      choices: local.map((entry) => catalogChoice(entry, kind!, "local", installed)),
    });
  }
  const http = Object.entries(inference.backends)
    .filter(([, backend]) => backend.type === "http" && backend.url)
    // The library can't ask such a service for the short verdicts this work needs.
    .filter(([, backend]) => role !== "watch-judge" || backend.protocol !== "responses")
    .filter(([key, backend]) => mayServe(key, backend, role, overview))
    .map(([key, backend]) => httpService(key, backend, role, overview))
    .filter((service) => role !== "speech-to-speech" || service.choices.length > 0)
    .sort((a, b) => byName(a.name, b.name));
  const shared = new Map<string, number>();
  for (const { name } of http) shared.set(name, (shared.get(name) ?? 0) + 1);
  services.push(
    // Two connections to one provider stay apart, here and in every question about them.
    ...http.map((service) =>
      shared.get(service.name)! > 1
        ? { ...service, name: `${service.name} · ${service.key}` }
        : service,
    ),
    planService("codex", "ChatGPT", inference.codex, role),
    planService("claude-code", "Claude Code", inference.claudeCode, role),
  );
  const claude = entries("anthropic-api");
  const key = inference.backends.anthropic;
  if (claude.length > 0 && key?.hasApiKey) {
    services.push({
      key: "anthropic",
      name: "Claude",
      brand: "anthropic",
      onHost: false,
      confidential: false,
      available: key.status !== "unreachable",
      typed: false,
      choices: claude.map((entry) => ({
        ...catalogChoice(entry, kind!, "anthropic", installed),
        // Written with its settings in one change, so the library checks the model before any applies.
        ...(role === "image-captioner" && { apply: { type: "assign", value: entry.id } as const }),
      })),
    });
  }
  return services.filter((service) => service !== undefined);
}

const serviceKey = (assignment: Assignment): string =>
  assignment.nativeRuntime ?? assignment.backendKey ?? assignment.kind;

/** The service in use, else the one asked for, else the first with something to choose. */
export function selectService(
  services: readonly ModelService[],
  chosen: string | undefined,
  role: string,
  overview: ModelsOverview,
): ModelService | undefined {
  const assignment = overview.inference.assignments[role];
  const current = assignment && serviceKey(assignment);
  return (
    services.find(({ key }) => key === chosen) ??
    services.find(({ key }) => key === current) ??
    services.find(({ choices }) => choices.some(({ suggested }) => suggested)) ??
    services[0]
  );
}

export function currentChoice(
  role: string,
  services: readonly ModelService[],
  overview: ModelsOverview,
): ModelChoice | undefined {
  const assignment = overview.inference.assignments[role];
  if (!assignment) return undefined;
  const key = serviceKey(assignment);
  const model = assignment.catalogId ?? assignment.model;
  return services
    .find((service) => service.key === key)
    ?.choices.find((choice) => choice.model === model || choice.model === `${key}/${model}`);
}

/** Models used lately that this work can still use, without the one in use now. */
export function recentChoices(
  recent: readonly RecentModel[],
  services: readonly ModelService[],
  current: ModelChoice | undefined,
): ModelChoice[] {
  const available = services.flatMap(({ choices }) => choices);
  const same = (a: Apply, b: Apply): boolean =>
    a.type === "assign"
      ? b.type === "assign" && a.value === b.value
      : b.type === "activate" && a.catalogId === b.catalogId && a.catalogRole === b.catalogRole;
  const found = recent.flatMap(
    (entry) => available.find((choice) => same(choice.apply, entry.apply)) ?? [],
  );
  return [...new Set(found)].filter(
    (choice) =>
      choice.id !== current?.id && choice.download === undefined && choice.refused === undefined,
  );
}

export interface ListedChoices {
  readonly shown: readonly ModelChoice[];
  /** How many more there are, not suggested for this work. */
  readonly others: number;
  /** How many matches are left out because the list is long. */
  readonly beyond: number;
}

const LONGEST_LIST = 50;

export function listChoices(service: ModelService, query: string, all: boolean): ListedChoices {
  const words = query.trim().toLowerCase();
  const matches = service.choices.filter(
    ({ name, model }) => name.toLowerCase().includes(words) || model.toLowerCase().includes(words),
  );
  const suggested = matches.filter((choice) => choice.suggested);
  const others = matches.filter((choice) => !choice.suggested);
  const listed = all || words !== "" ? [...suggested, ...others] : suggested;
  const ordered = [
    ...listed.filter(({ recommended }) => recommended),
    ...listed.filter(({ recommended }) => !recommended),
  ];
  return {
    shown: ordered.slice(0, LONGEST_LIST),
    others: others.length,
    beyond: Math.max(0, ordered.length - LONGEST_LIST),
  };
}

/** The model of one service that answers the owner’s questions, when it is this service’s. */
export function answeringModel(service: string, overview: ModelsOverview): string | undefined {
  const assignment = overview.inference.assignments.agent;
  const display = overview.assignmentDisplays.agent;
  return assignment && display?.configured && serviceKey(assignment) === service
    ? plainName(display.modelName) || undefined
    : undefined;
}

/** ChatGPT models that can answer questions with the plan that is signed in. */
export const chatGptModels = ({ inference: { codex } }: ModelsOverview): readonly string[] =>
  codex?.loggedIn ? codex.models.filter((id) => codex.modelRoles?.[id]?.includes("agent")) : [];

/** Whether signing in to ChatGPT is all it takes to get answers. */
export const canOfferChatGpt = (overview: ModelsOverview): boolean =>
  overview.inference.codex?.runtime?.supported === true &&
  overview.inference.codex.loggedIn !== true &&
  overview.assignmentDisplays.agent?.configured !== true;

export type ServiceKind = "chatgpt" | "claude-code" | "credential" | "preset" | "custom";

/** A service the owner can connect, or has connected. */
export interface AiService {
  readonly id: string;
  readonly kind: ServiceKind;
  readonly name: string;
  readonly detail: string;
  readonly brand: string;
  readonly connected: boolean;
  /** Connected, but it does not answer now. */
  readonly silent: boolean;
  readonly confidential: boolean;
  /** The kinds of work its models can do, as the catalog names them. */
  readonly works: readonly string[];
}

export const backendOf = (preset: Preset, overview: ModelsOverview): string | undefined =>
  Object.entries(overview.inference.backends).find(
    ([key, backend]) =>
      backend.type === "http" && (key === preset.id || backend.preset === preset.id),
  )?.[0];

const silent = (service: { readonly status?: string | null | undefined } | undefined): boolean =>
  service?.status === "unreachable";

const presetService = (preset: Preset, overview: ModelsOverview): AiService => {
  const backend = backendOf(preset, overview);
  return {
    id: `preset-${preset.id}`,
    kind: "preset",
    name: providerName(preset.name),
    detail: preset.kind === "local" ? "Runs on your own computer" : "API key",
    brand: preset.id,
    connected: backend !== undefined,
    silent: backend !== undefined && silent(overview.inference.backends[backend]),
    confidential: Boolean(preset.confidential),
    works: preset.capabilities ?? [],
  };
};

/** The service a preset describes, whether or not it is connected. */
export function serviceOf(id: string, overview: ModelsOverview): AiService | undefined {
  const preset = knownPresets(overview).find((known) => `preset-${known.id}` === id);
  return preset && presetService(preset, overview);
}

/** `libraryHere`: this application keeps the library itself, and it never runs Claude Code there. */
export function aiServices(
  overview: ModelsOverview,
  credentials: readonly ModelCredential[],
  libraryHere: boolean,
): AiService[] {
  const { inference } = overview;
  // A service for one kind of work is offered there, and listed here once it is connected.
  const presets = knownPresets(overview).filter(
    (preset) => overview.presets.includes(preset) || backendOf(preset, overview) !== undefined,
  );
  const services: AiService[] = [];
  const answers = ["agent"];
  if (inference.codex) {
    const connected = inference.codex.loggedIn === true;
    services.push({
      id: "chatgpt",
      kind: "chatgpt",
      name: "ChatGPT",
      detail: connected ? "Your ChatGPT plan" : "Sign in with your plan",
      brand: "openai",
      connected,
      silent: connected && silent(inference.codex),
      confidential: false,
      works: answers,
    });
  }
  if (inference.claudeCode && !libraryHere) {
    const connected = inference.claudeCode.loggedIn === true;
    services.push({
      id: "claude-code",
      kind: "claude-code",
      name: "Claude Code",
      detail: connected ? "Your Claude plan" : "Use your Claude plan",
      brand: "anthropic",
      connected,
      silent: connected && silent(inference.claudeCode),
      confidential: false,
      works: answers,
    });
  }
  for (const entry of credentials) {
    if (entry.spec.fields.length === 0) continue;
    const claude = entry.providerType === "anthropic";
    services.push({
      id: `credential-${entry.fileKey}`,
      kind: "credential",
      name: claude ? "Claude" : providerName(entry.providerName),
      detail: claude ? "Anthropic API key" : "API key",
      brand: entry.providerType,
      connected: entry.configured,
      silent: entry.configured && silent(inference.backends[entry.providerType]),
      confidential: false,
      works: claude ? answers : [],
    });
  }
  const used = new Set<string>();
  for (const preset of [...presets].sort((a, b) => byName(a.name, b.name))) {
    const backend = backendOf(preset, overview);
    if (backend) used.add(backend);
    if (!preset.defaultUrl || preset.builtIn) continue;
    services.push(presetService(preset, overview));
  }
  for (const [key, backend] of Object.entries(inference.backends)) {
    if (backend.type !== "http" || !backend.url || used.has(key)) continue;
    services.push({
      id: `custom-${key}`,
      kind: "custom",
      name: key,
      detail: URL.parse(backend.url)?.host ?? "Your own server",
      brand: key,
      connected: true,
      silent: silent(backend),
      confidential: Boolean(backend.confidential),
      works: ["agent", "embed", "transcribe"],
    });
  }
  return services;
}

const reserved = new Set(["local", "anthropic", "codex", "claude-code", "replay", "typesafe"]);

/** Why a name can't be given to a server, or undefined when it can. */
export function serverNameProblem(name: string, overview: ModelsOverview): string | undefined {
  const text = name.trim();
  if (text === "") return "Give this server a name.";
  if (text.length > 64) return "Choose a name of at most 64 characters.";
  if (text.includes("/")) return "Choose a name without a slash.";
  const taken = [...reserved, ...Object.keys(overview.inference.backends)];
  if (taken.some((key) => key.toLowerCase() === text.toLowerCase())) {
    return "Another service already has this name.";
  }
  return undefined;
}

export function serverAddressProblem(address: string): string | undefined {
  const url = URL.parse(address.trim());
  if (!url || !["http:", "https:"].includes(url.protocol) || url.hostname === "") {
    return "Enter an address that starts with http:// or https://.";
  }
  if (url.username || url.password) return "Put the key in its own field, not in the address.";
  return undefined;
}

/** What the library is doing to prepare a private model, or why it can’t, in one line. */
export function setupLine(
  role: string,
  overview: ModelsOverview,
  bytes: (value: number) => string,
): { readonly state: "working" | "failed" | "off"; readonly text: string } | undefined {
  const setup = overview.localSetup[role];
  if (!setup || overview.assignmentDisplays[role]?.configured) return undefined;
  const name = setup.name ? plainName(setup.name) : "a private model";
  if (setup.state === "failed") {
    return {
      state: "failed",
      text: `Setting up ${name} didn’t work. Omnesis tries again shortly.`,
    };
  }
  if (setup.state === "unavailable") {
    return {
      state: "off",
      text: setup.reason || "No private model can do this on your library’s computer.",
    };
  }
  if (setup.state !== "downloading") return undefined;
  const progress = overview.activeDownloads.find(
    ({ modelId }) => modelId === setup.modelId,
  )?.progress;
  const total = progress?.totalBytes ?? setup.sizeBytes;
  return {
    state: "working",
    text: total
      ? `Setting up ${name}: ${bytes(progress?.downloadedBytes ?? 0)} of ${bytes(total)}`
      : `Setting up ${name}…`,
  };
}
