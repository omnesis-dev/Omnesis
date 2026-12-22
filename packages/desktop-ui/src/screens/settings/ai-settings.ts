// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort, LibraryRefusal, pathPart, type LibraryApi } from "../../library/api.js";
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
import { backendOf, type ModelChoice } from "./ai-choices.js";
import { paced } from "./shared.js";
import type { App } from "../../app/app.js";
import type { Icon, SymbolName } from "../../protocol/shapes.js";

const IDLE_MS = 30_000;
const LOGO_ID = /^[a-z0-9][a-z0-9-]{0,80}$/i;

export type ConnectOutcome = "connected" | "refused" | "unreachable";

/** The library's AI models and services, and every change to them. */
export class AiSettings extends Model {
  readonly #app: App;
  readonly #logos = new Set<string>();
  #overview: ModelsOverview | undefined;
  #credentials: readonly ModelCredential[] = [];
  #failed = false;
  #reads = 0;

  constructor(app: App) {
    super();
    this.#app = app;
    this.every(
      1000,
      paced(
        () => (this.#downloading ? 0 : IDLE_MS),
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
    } catch (error) {
      if (this.disposed || read !== this.#reads || isAbort(error)) return;
      this.#failed = true;
    }
    this.changed();
  }

  // Provider logos

  /** A provider's logo once it is here, and a plain symbol until then or without one. */
  icon(brand: string, symbol: SymbolName = "model"): Icon {
    if (brand === "local" || !LOGO_ID.test(brand)) return { symbol };
    const id = `model-logo-${brand}`;
    if (this.#app.runtime.hasAsset(id)) return { symbol, asset: id, template: true };
    if (!this.#logos.has(brand)) {
      this.#logos.add(brand);
      // Drawing asks for a logo; reading it starts afterwards.
      queueMicrotask(() => void this.#loadLogo(brand, id));
    }
    return { symbol };
  }

  async #loadLogo(brand: string, id: string): Promise<void> {
    if (this.disposed) return;
    try {
      const { mime, data } = await this.#api.file(`/model-logos/${pathPart(brand)}.svg`, {
        maxBytes: 256 * 1024,
      });
      if (this.disposed || mime !== "image/svg+xml") return;
      this.#app.runtime.asset(mime, data, id);
      this.changed();
    } catch {
      // The symbol stays.
    }
  }

  // Choosing models

  /** Whether choosing this model starts sending information away from the library's computer. */
  asksFirst(choice: ModelChoice): boolean {
    return !choice.onHost && this.#overview?.inference.allowRemoteInference !== true;
  }

  async use(role: string, choice: ModelChoice): Promise<void> {
    const allow = this.asksFirst(choice) ? { allowRemoteInference: true } : {};
    if (choice.apply.type === "assign") {
      await this.#configure({ ...allow, assignments: { [role]: choice.apply.value } });
    } else {
      if (!choice.onHost && this.asksFirst(choice)) await this.#configure(allow);
      await this.#api.send("POST", "/admin/models/activate", {
        body: {
          id: choice.apply.catalogId,
          role: choice.apply.catalogRole,
          capability: role,
        },
      });
    }
    await this.load();
  }

  async useNone(role: string): Promise<void> {
    await this.#configure({ assignments: { [role]: null } });
    await this.load();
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

  async download(id: string): Promise<void> {
    await this.#api.send("POST", "/admin/models/install", { body: { id } });
    await this.load();
  }

  async cancelDownload(id: string): Promise<void> {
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
  async connectPreset(preset: Preset, apiKey: string): Promise<ConnectOutcome> {
    const existing = this.#overview && backendOf(preset, this.#overview);
    return this.#connect(existing ?? preset.id, existing !== undefined, {
      type: "http",
      preset: preset.id,
      url: preset.defaultUrl,
      ...(preset.apiPathPrefix ? { apiPathPrefix: preset.apiPathPrefix } : {}),
      apiKey,
    });
  }

  async connectServer(name: string, url: string, apiKey: string): Promise<ConnectOutcome> {
    return this.#connect(name, false, { type: "http", url, ...(apiKey ? { apiKey } : {}) });
  }

  async replaceKey(backend: string, apiKey: string): Promise<ConnectOutcome> {
    return this.#connect(backend, true, { apiKey });
  }

  async #connect(key: string, existed: boolean, change: object): Promise<ConnectOutcome> {
    await this.#configure({ backends: { [key]: change } });
    const answer = await this.#api.json(
      "POST",
      `/admin/inference/backends/${pathPart(key)}/probe`,
      probeResult,
      { timeoutMs: 60_000 },
    );
    if (!answer.ok && !existed) await this.#configure({ backends: { [key]: null } });
    await this.load();
    if (answer.ok) return "connected";
    return /\b40[13]\b|key|auth|forbidden|denied/i.test(answer.reason ?? "")
      ? "refused"
      : "unreachable";
  }

  async removeBackend(key: string): Promise<void> {
    const assignments = Object.entries(this.#overview?.inference.assignments ?? {})
      .filter(([, assignment]) => assignment.backendKey === key)
      .map(([role]) => [role, null] as const);
    await this.#configure({
      backends: { [key]: null },
      ...(assignments.length > 0 ? { assignments: Object.fromEntries(assignments) } : {}),
    });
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

  #configure(inference: object): Promise<void> {
    return this.#api.send("PATCH", "/admin/config", { body: { inference } });
  }
}
