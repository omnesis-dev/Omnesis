// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, LibraryRefusal, pathPart, type LibraryApi } from "../../library/api.js";
import { loadProviderLogo, providerIcon } from "../../library/provider-logo.js";
import { Model } from "../../runtime/model.js";
import {
  loginFlow,
  modelCredentials,
  modelsOverview,
  probeResult,
  verifyResult,
  type LoginFlow,
  type ModelCredential,
  type ModelsOverview,
  type Preset,
} from "./ai-schema.js";
import {
  aiServices,
  backendOf,
  servicesFor,
  type AiService,
  type ModelChoice,
} from "./ai-choices.js";
import { CAPTION_ROLE, ImageDescriptions } from "./ai-descriptions.js";
import { IMAGE_ROLE, ImageSearch } from "./ai-images.js";
import { ModelPending } from "./ai-pending.js";
import { keepsLibraryHere, paced } from "./shared.js";
import type { App } from "../../app/app.js";
import type { Icon, SymbolName } from "../../protocol/shapes.js";

const IDLE_MS = 30_000;
/** How long a model just chosen may take to load before it counts as not responding. */
const START_MS = 60_000;
/** How long a model may take over the test that decides whether it is used. */
const CHECKED_MS = 150_000;

export type ConnectOutcome = "connected" | "refused" | "unreachable";

/** The library's AI models and services, and every change to them. */
export class AiSettings extends Model {
  readonly #app: App;
  readonly images: ImageSearch;
  readonly descriptions: ImageDescriptions;
  readonly pending: ModelPending;
  readonly #logos = new Set<string>();
  #overview: ModelsOverview | undefined;
  #credentials: readonly ModelCredential[] = [];
  #failed = false;
  #reads = 0;
  /** When each kind of work last got another model. */
  readonly #chosen = new Map<string, number>();
  /** Private models the owner chose for some work that are still downloading. */
  readonly #awaited = new Map<string, ModelChoice>();

  constructor(app: App) {
    super();
    this.#app = app;
    this.descriptions = this.adopt(new ImageDescriptions(app));
    this.images = this.adopt(new ImageSearch(app, () => void this.descriptions.load()));
    this.pending = this.adopt(new ModelPending(app));
    // Pictures start and finish waiting when their own status changes.
    for (const work of [this.images, this.descriptions]) {
      let state = work.state?.state;
      this.own(
        work.subscribe(() => {
          if (state === work.state?.state) return;
          state = work.state?.state;
          void this.pending.load();
        }),
      );
    }
    // The library lists the work with pictures only while the owner has it on.
    this.own(app.library.followImageUnderstanding(() => void this.load()));
    this.every(
      1000,
      paced(
        () => (this.#downloading || this.#starting ? 0 : IDLE_MS),
        () => this.load(),
      ),
    );
  }

  get overview(): ModelsOverview | undefined {
    return this.#overview;
  }

  get credentials(): readonly ModelCredential[] {
    return this.#credentials;
  }

  /** The services the library can use, connected or not. */
  get services(): AiService[] {
    if (!this.#overview) return [];
    return aiServices(this.#overview, this.#credentials, keepsLibraryHere(this.#app));
  }

  /** The last read failed. What was read before stays. */
  get failed(): boolean {
    return this.#failed;
  }

  get #api(): LibraryApi {
    return this.#app.library.api;
  }

  get #downloading(): boolean {
    const overview = this.#overview;
    if (!overview) return false;
    return (
      overview.activeDownloads.length > 0 ||
      Object.values(overview.localSetup).some(({ state }) => state === "downloading")
    );
  }

  get #starting(): boolean {
    return [...this.#chosen.keys()].some((role) => this.starting(role));
  }

  /** Whether the model chosen for this work is still loading. */
  starting(role: string): boolean {
    const chosen = this.#chosen.get(role);
    const display = this.#overview?.assignmentDisplays[role];
    return (
      chosen !== undefined &&
      Date.now() < chosen + START_MS &&
      display?.configured === true &&
      !display.available
    );
  }

  async load(): Promise<void> {
    const read = ++this.#reads;
    try {
      const [overview, credentials] = await Promise.all([
        this.#api.json("GET", "/admin/models", modelsOverview),
        this.#api.json("GET", "/admin/model-credentials", modelCredentials),
      ]);
      // A read that started before a change must not undo what the change showed.
      if (this.disposed || read !== this.#reads) return;
      this.#overview = overview;
      this.#credentials = credentials.items;
      this.#failed = false;
      this.#useDownloaded(overview);
    } catch (error) {
      if (this.disposed || read !== this.#reads || isAbort(error)) return;
      this.#failed = true;
    }
    this.changed();
  }

  /** A provider's logo once it is here, and a plain symbol until then or without one. */
  icon(brand: string, symbol: SymbolName = "sparkle"): Icon {
    if (!this.#logos.has(brand)) {
      this.#logos.add(brand);
      // Drawing asks for a logo; reading it starts afterwards.
      queueMicrotask(() => {
        if (this.disposed) return;
        void loadProviderLogo(this.#app, brand).then(() => this.changed());
      });
    }
    return providerIcon(this.#app, brand, symbol);
  }

  // Choosing models

  /** Whether this model can only be used once the owner allows services outside the library's computer. */
  needsPermission(choice: Pick<ModelChoice, "onHost">): boolean {
    return !choice.onHost && this.#overview?.inference.allowRemoteInference !== true;
  }

  /** `settings` go with the model in one change, so it never works without them. */
  async use(role: string, choice: ModelChoice, settings: object = {}): Promise<void> {
    const allow = {
      ...(this.needsPermission(choice) ? { allowRemoteInference: true } : {}),
      ...settings,
    };
    if (choice.apply.type === "assign") {
      await this.#configure(
        { ...allow, assignments: { [role]: choice.apply.value } },
        // The library shows the model a test picture before it answers.
        role === CAPTION_ROLE ? CHECKED_MS : undefined,
      );
    } else {
      if (Object.keys(allow).length > 0) await this.#configure(allow);
      await this.#api.send("POST", "/admin/models/activate", {
        body: {
          id: choice.apply.catalogId,
          role: choice.apply.catalogRole,
          capability: role,
        },
      });
    }
    this.#chosen.set(role, Date.now());
    await this.#reload(role);
  }

  /**
   * The first service connected starts answering with the model it recommends, so nothing more has
   * to be chosen. A model the owner chose is never replaced.
   */
  async answerWith(service: string): Promise<void> {
    const overview = this.#overview;
    if (!overview || overview.assignmentDisplays.agent?.configured) return;
    const choices = servicesFor("agent", overview)
      .find(({ key }) => key === service)
      ?.choices.filter(({ suggested, refused }) => suggested && refused === undefined);
    const choice = choices?.find(({ recommended }) => recommended) ?? choices?.[0];
    // Reaching the service was agreed to as its key was saved. Anything further is asked elsewhere.
    if (choice && !this.needsPermission(choice)) await this.use("agent", choice);
  }

  async useNone(role: string): Promise<void> {
    await this.#configure({ assignments: { [role]: null } });
    await this.#reload(role);
  }

  async #reload(role: string): Promise<void> {
    await Promise.all([
      this.load(),
      this.pending.load(),
      role === IMAGE_ROLE && this.images.load(),
      role === CAPTION_ROLE && this.descriptions.load(),
    ]);
  }

  async allowRemote(allow: boolean): Promise<void> {
    await this.#configure({ allowRemoteInference: allow });
    await this.load();
  }

  /** Tries a model on a real request. */
  verify(role: string, choice: Pick<ModelChoice, "service" | "model">, force: boolean) {
    return this.#api.json(
      "POST",
      `/admin/inference/backends/${pathPart(choice.service)}/verify`,
      verifyResult,
      { body: { model: choice.model, role, force }, timeoutMs: 120_000 },
    );
  }

  async setBehavior(
    role: string,
    assignment: string,
    values: Readonly<Record<string, unknown>>,
    expectedValues: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.#api.send("PATCH", `/admin/models/behavior/${pathPart(role)}`, {
      body: { assignment, values, expectedValues },
    });
    await this.load();
  }

  // Private models

  /** Downloads a model, and uses it for the work it was chosen for once it is here. */
  async download(role: string, choice: ModelChoice): Promise<void> {
    await this.#api.send("POST", "/admin/models/install", { body: { id: choice.model } });
    this.#awaited.set(role, choice);
    await this.load();
  }

  #useDownloaded(overview: ModelsOverview): void {
    for (const [role, choice] of this.#awaited) {
      if (!overview.installed.some(({ id }) => id === choice.model)) continue;
      this.#awaited.delete(role);
      this.#app.run(this.use(role, choice));
    }
  }

  /** Whether this work starts to use the model once its download is here. */
  awaits(role: string, { model }: ModelChoice): boolean {
    return this.#awaited.get(role)?.model === model;
  }

  /** Another choice for the same work replaces the one that still downloads. */
  forgetAwaited(role: string): void {
    this.#awaited.delete(role);
  }

  async cancelDownload(id: string): Promise<void> {
    for (const [role, choice] of this.#awaited) if (choice.model === id) this.#awaited.delete(role);
    await this.#api.send("POST", "/admin/models/cancel-download", { body: { id } });
    await this.load();
  }

  async deleteModel(id: string): Promise<void> {
    await this.#api.send("DELETE", `/admin/models/${pathPart(id)}`);
    await this.load();
  }

  // Services

  /**
   * Connects a service, and takes it away again when it refused the key, so a service that never
   * worked is not left behind.
   */
  async connectPreset(preset: Preset, apiKey: string, allow: boolean): Promise<ConnectOutcome> {
    const existing = this.#overview && backendOf(preset, this.#overview);
    return this.#connect(existing ?? preset.id, existing !== undefined, allow, {
      type: "http",
      preset: preset.id,
      url: preset.defaultUrl,
      ...(preset.apiPathPrefix ? { apiPathPrefix: preset.apiPathPrefix } : {}),
      apiKey,
    });
  }

  async connectServer(
    name: string,
    url: string,
    apiKey: string,
    allow: boolean,
  ): Promise<ConnectOutcome> {
    return this.#connect(name, false, allow, { type: "http", url, ...(apiKey ? { apiKey } : {}) });
  }

  async replaceKey(backend: string, apiKey: string, allow: boolean): Promise<ConnectOutcome> {
    return this.#connect(backend, true, allow, { apiKey });
  }

  /** @param allow Whether the owner just agreed to use services outside the library's computer. */
  async #connect(
    key: string,
    existed: boolean,
    allow: boolean,
    change: object,
  ): Promise<ConnectOutcome> {
    const permission = (value: boolean) => (allow ? { allowRemoteInference: value } : {});
    await this.#configure({ ...permission(true), backends: { [key]: change } });
    let answer: z.infer<typeof probeResult> | undefined;
    try {
      answer = await this.#api.json(
        "POST",
        `/admin/inference/backends/${pathPart(key)}/probe`,
        probeResult,
        { timeoutMs: 60_000 },
      );
    } finally {
      if (!answer?.ok && !existed) {
        await this.#configure({ ...permission(false), backends: { [key]: null } });
      }
      await this.load();
    }
    if (answer.ok) return "connected";
    return /\b40[13]\b|key|auth|forbidden|denied/i.test(answer.reason ?? "")
      ? "refused"
      : "unreachable";
  }

  /**
   * Forgets a service. The work its models were chosen for keeps that choice and stops: with no
   * choice saved it would go to the model for answers, and so its information to a service nobody
   * chose for it.
   */
  async removeBackend(key: string): Promise<void> {
    await this.#configure({ backends: { [key]: null } });
    await this.load();
  }

  async saveCredential(
    credential: ModelCredential,
    fields: Readonly<Record<string, string>>,
  ): Promise<void> {
    await this.#api.send("POST", `/admin/model-credentials/${pathPart(credential.fileKey)}`, {
      body: { fields },
    });
    await this.load();
  }

  async removeCredential(credential: ModelCredential): Promise<void> {
    await this.#api.send("DELETE", `/admin/model-credentials/${pathPart(credential.fileKey)}`);
    await this.load();
  }

  // Plans the owner signs in to

  startChatGptSignIn(): Promise<LoginFlow> {
    return this.#api.json("POST", "/admin/inference/codex/login", loginFlow, { body: {} });
  }

  async chatGptSignIn(): Promise<LoginFlow | undefined> {
    const answer = await this.#api.json(
      "GET",
      "/admin/inference/codex/login",
      z.object({ flow: loginFlow.nullish() }),
    );
    return answer.flow ?? undefined;
  }

  cancelChatGptSignIn(): Promise<void> {
    return this.#api.send("DELETE", "/admin/inference/codex/login");
  }

  /** Signing in fills an empty role, and never replaces a model the owner chose. */
  async finishChatGptSignIn(): Promise<void> {
    await this.#api.send("POST", "/admin/inference/codex/refresh", { body: {} });
    await this.load();
    const codex = this.#overview?.inference.codex;
    if (!codex || this.#overview?.assignmentDisplays.agent?.configured) return;
    const able = codex.models.filter((id) => codex.modelRoles?.[id]?.includes("agent"));
    const recommended = codex.modelDetails?.find(
      (item) => item.recommended && able.includes(item.id),
    );
    const model = recommended?.id ?? able[0];
    if (!model) return;
    try {
      await this.#api.send("POST", "/admin/inference/codex/agent", { body: { model } });
    } catch (error) {
      // Another device chose a model during the sign-in. That choice stays.
      if (!(error instanceof LibraryRefusal && error.status === 409)) throw error;
    }
    await this.load();
  }

  async signOutOfChatGpt(): Promise<void> {
    await this.#api.send("DELETE", "/admin/inference/codex");
    await this.load();
  }

  async checkClaudeCode(): Promise<void> {
    await this.#api.send("POST", "/admin/inference/claude-code/refresh", { body: {} });
    await this.load();
  }

  #configure(inference: object, timeoutMs?: number): Promise<void> {
    return this.#api.send("PATCH", "/admin/config", {
      body: { inference },
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  }
}
