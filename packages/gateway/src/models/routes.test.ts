// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SCOPE_ADMIN, type DeviceId, type Scope, type TokenId } from "@omnesis/types";
import {
  CATALOG,
  type CapabilityRole,
  type CapabilityVerdict,
  type CatalogEntry,
  type ClaudeCodeBackendStatus,
  type CodexBackendStatus,
  type CodexLoginFlow,
  type CodexRuntimeUpdateSnapshot,
  type InferenceOverview,
  type Manifest,
  type ModelsOverview,
  type NativeRuntimeStatus,
} from "@omnesis/core";

import { ConfigStore } from "../config-store.js";
import { InsufficientStorageError, HttpError, errorResponse } from "../http/errors.js";
import { strictRoute } from "../http/scope.js";
import { InferenceRegistry } from "../inference/registry.js";
import { getSystemInfo } from "../system-info.js";
import { ModelManager } from "./manager.js";
import { ModelHistoryStore } from "./model-history.js";
import { computeRecentModels } from "./recent-models.js";
import { CodexRuntimeUpdateConflictError } from "./codex-runtime-updater.js";
import { CodexRuntimeLifecycleConflictError } from "./codex-runtime-lifecycle.js";
import { registerModelRoutes } from "./routes.js";
import {
  AgentSetupConflictError,
  setupAgentAssignment,
  type AgentSetupResult,
} from "./agent-assignment-setup.js";
import type { AppEnv } from "../http/routes/types.js";

const DYNAMIC_ANTHROPIC_ENTRY: CatalogEntry = {
  kind: "anthropic-api",
  id: "anthropic/claude-sonnet-5",
  apiModelId: "claude-sonnet-5",
  name: "Claude Sonnet 5 (Anthropic API)",
  roles: ["agent"],
  author: "Anthropic",
  license: "Anthropic Commercial Terms",
  description: "Dynamic test model.",
  adaptiveThinking: true,
};

describe("POST /admin/models/activate", () => {
  let dir: string;
  let configStore: ConfigStore;
  let app: Hono<AppEnv>;
  let refreshAnthropicStatus: ReturnType<typeof vi.fn>;
  let refreshCodexStatus: ReturnType<typeof vi.fn<() => Promise<CodexBackendStatus>>>;
  let setupCodexAgentHook: (model: string) => Promise<AgentSetupResult>;
  let getCodexRuntimeUpdate: ReturnType<typeof vi.fn>;
  let startCodexRuntimeUpdate: ReturnType<typeof vi.fn>;
  let cancelCodexRuntimeUpdate: ReturnType<typeof vi.fn>;
  let startCodexLogin: ReturnType<typeof vi.fn<() => Promise<CodexLoginFlow>>>;
  let refreshClaudeCodeStatus: ReturnType<typeof vi.fn<() => Promise<ClaudeCodeBackendStatus>>>;
  let logoutCodex: ReturnType<
    typeof vi.fn<() => Promise<{ ok: true; status: CodexBackendStatus }>>
  >;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-model-routes-"));
    configStore = new ConfigStore({ filePath: join(dir, "omnesis.json") });
    await configStore.load();
    const initial = await configStore.put({
      inference: {
        allowRemoteInference: true,
        assignments: { agent: "anthropic/claude-haiku-4-5-20251001" },
      },
    });
    if (!initial.ok) throw new Error("test config should be valid");

    const manifest: Manifest = { version: 1, models: [] };
    const registry = new InferenceRegistry({
      modelsDir: dir,
      configDir: dir,
      manifest: () => manifest,
      hasAnthropicApiKey: () => true,
    });
    const overview = () => {
      registry.loadConfig(configStore.get());
      return registry.getOverview();
    };

    app = new Hono<AppEnv>();
    refreshAnthropicStatus = vi.fn(() =>
      Promise.resolve({
        type: "anthropic" as const,
        status: "ok" as const,
        hasApiKey: true,
        models: [DYNAMIC_ANTHROPIC_ENTRY.apiModelId],
      }),
    );
    refreshCodexStatus = vi.fn(async () => ({
      type: "codex",
      configured: true,
      status: "ok",
      loggedIn: true,
      models: ["gpt-5.6-luna"],
    }));
    refreshClaudeCodeStatus = vi.fn(async () => ({
      type: "claude-code",
      installed: true,
      status: "ok",
      loggedIn: true,
      models: ["sonnet", "opus"],
    }));
    setupCodexAgentHook = (model) =>
      setupAgentAssignment({
        configStore,
        backend: "codex",
        label: "Codex",
        refreshStatus: refreshCodexStatus,
        model,
      });
    const updateSnapshot: CodexRuntimeUpdateSnapshot = {
      plan: {
        state: "update-available",
        action: "update",
        currentVersion: "0.150.0",
        targetVersion: "0.151.0",
        canUpdate: true,
        preservesLogin: true,
        preservesAssignments: true,
        requiresGatewayRestart: false,
      },
      operation: null,
    };
    getCodexRuntimeUpdate = vi.fn(async () => updateSnapshot);
    startCodexRuntimeUpdate = vi.fn(async () => updateSnapshot);
    cancelCodexRuntimeUpdate = vi.fn(async () => updateSnapshot);
    startCodexLogin = vi.fn(async () => ({
      id: "synthetic-login",
      status: "pending" as const,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }));
    logoutCodex = vi.fn(async () => ({
      ok: true as const,
      status: {
        type: "codex" as const,
        configured: false,
        status: "unreachable" as const,
        loggedIn: false,
        models: [],
      },
    }));
    app.onError((err, c) => {
      if (err instanceof HttpError) return errorResponse(c, err);
      throw err;
    });
    app.use("*", async (c, next) => {
      c.set("auth", {
        authMethod: "bearer",
        deviceId: "test-device" as DeviceId,
        tokenId: "test-token" as TokenId,
        scopes: [SCOPE_ADMIN] as Scope[],
      });
      await next();
    });

    registerModelRoutes(strictRoute(app), {
      modelManager: new ModelManager({
        modelsDir: dir,
        catalog: () => [...CATALOG, DYNAMIC_ANTHROPIC_ENTRY],
      }),
      configStore,
      getSystemInfo: () => getSystemInfo(dir),
      getInferenceOverview: overview,
      probeBackend: vi.fn(),
      verifyModel: vi.fn(
        (_key: string, model: string, role: CapabilityRole): Promise<CapabilityVerdict> =>
          Promise.resolve({
            role,
            model,
            supported: true,
            detail: "test",
          }),
      ),
      refreshAnthropicStatus,
      refreshCodexStatus,
      setupCodexAgent: (model) => setupCodexAgentHook(model),
      refreshClaudeCodeStatus,
      setupClaudeCodeAgent: (model) =>
        setupAgentAssignment({
          configStore,
          backend: "claude-code",
          label: "Claude Code",
          refreshStatus: refreshClaudeCodeStatus,
          model,
        }),
      getCodexRuntimeUpdate,
      startCodexRuntimeUpdate,
      cancelCodexRuntimeUpdate,
      startCodexLogin,
      logoutCodex,
    });
  });

  test("preserves actionable 507 storage admission errors from model installation", async () => {
    const install = vi.spyOn(ModelManager.prototype, "install").mockImplementation(() => {
      throw new InsufficientStorageError("open settings/storage before downloading this model");
    });
    try {
      const response = await app.request("/admin/models/install", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "bge-small-en-v1.5.Q8_0" }),
      });
      expect(response.status).toBe(507);
      expect(await response.json()).toMatchObject({
        code: "INSUFFICIENT_STORAGE",
        error: "open settings/storage before downloading this model",
      });
    } finally {
      install.mockRestore();
    }
  });

  test("refreshes Claude Code and assigns an unassigned agent to a listed model", async () => {
    const refreshed = await app.request("/admin/inference/claude-code/refresh", { method: "POST" });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ type: "claude-code", status: "ok" });

    const cleared = await configStore.patch({
      inference: { allowRemoteInference: false, assignments: { agent: null } },
    });
    if (!cleared.ok) throw new Error("test config should be valid");
    const res = await app.request("/admin/inference/claude-code/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "sonnet" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      assignment: "claude-code/sonnet",
      allowRemoteInference: true,
    });
    expect(configStore.get().inference?.assignments?.agent).toBe("claude-code/sonnet");
    expect(configStore.get().inference?.allowRemoteInference).toBe(true);

    const again = await app.request("/admin/inference/claude-code/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "opus" }),
    });
    expect(again.status).toBe(409);
    const unknown = await app.request("/admin/inference/claude-code/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "not-listed" }),
    });
    expect(unknown.status).toBe(400);
  });

  test("assigns the Claude Code agent from a body carrying a field a newer client adds", async () => {
    const cleared = await configStore.patch({ inference: { assignments: { agent: null } } });
    if (!cleared.ok) throw new Error("test config should be valid");
    const res = await app.request("/admin/inference/claude-code/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "sonnet", fieldFromANewerClient: true }),
    });
    expect(res.status, await res.text()).toBe(200);
    expect(configStore.get().inference?.assignments?.agent).toBe("claude-code/sonnet");
  });

  test("shows a Claude Code assignment to the 0.6.0 CLI in the HTTP shape it renders", async () => {
    const patched = await configStore.patch({
      inference: { assignments: { agent: "claude-code/sonnet" } },
    });
    if (!patched.ok) throw new Error("test config should be valid");
    const agentFor = async (userAgent: string) => {
      const res = await app.request("/admin/models", { headers: { "User-Agent": userAgent } });
      expect(res.status).toBe(200);
      return ((await res.json()) as ModelsOverview).inference.assignments.agent;
    };

    expect(await agentFor("omnesis/0.7.0")).toMatchObject({
      kind: "claude-code",
      model: "sonnet",
    });
    expect(await agentFor("omnesis")).toMatchObject({
      role: "agent",
      kind: "http",
      backendKey: "claude-code",
      model: "claude-code/sonnet",
    });
  });

  test("atomically opts into remote inference and assigns an available Codex model", async () => {
    const cleared = await configStore.patch({
      inference: {
        allowRemoteInference: false,
        assignments: { agent: null, "privacy-reviewer": "codex/gpt-5.4" },
      },
    });
    if (!cleared.ok) throw new Error("test config should be valid");

    const res = await app.request("/admin/inference/codex/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-5.6-luna" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      assignment: "codex/gpt-5.6-luna",
      allowRemoteInference: true,
    });
    expect(configStore.get().inference).toMatchObject({
      allowRemoteInference: true,
      assignments: {
        agent: "codex/gpt-5.6-luna",
        "privacy-reviewer": "codex/gpt-5.4",
      },
    });
  });

  test("preserves an assignment made while Codex status is refreshing", async () => {
    const cleared = await configStore.patch({ inference: { assignments: { agent: null } } });
    if (!cleared.ok) throw new Error("test config should be valid");
    let releaseRefresh!: () => void;
    refreshCodexStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseRefresh = () =>
            resolve({
              type: "codex",
              configured: true,
              status: "ok",
              loggedIn: true,
              models: ["gpt-5.6-luna"],
            });
        }),
    );

    const request = app.request("/admin/inference/codex/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-5.6-luna" }),
    });
    await vi.waitFor(() => expect(refreshCodexStatus).toHaveBeenCalledOnce());
    await configStore.patch({ inference: { assignments: { agent: "local/fictional-model" } } });
    releaseRefresh();

    const res = await request;
    expect(res.status).toBe(409);
    expect(configStore.get().inference?.assignments?.agent).toBe("local/fictional-model");
  });

  test("rejects unavailable Codex models without changing config", async () => {
    const before = configStore.get();
    const res = await app.request("/admin/inference/codex/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-fictional-unavailable" }),
    });

    expect(res.status).toBe(400);
    expect(configStore.get()).toEqual(before);
  });

  test.each(["codex", "claude-code"])(
    "the %s agent setup names what its body must include, and ignores the rest",
    async (backend) => {
      const setup = (body: unknown) =>
        app.request(`/admin/inference/${backend}/agent`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const missing = await setup({ effort: "high" });
      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({
        error: "body must include model, a non-empty string",
      });

      const cleared = await configStore.patch({ inference: { assignments: { agent: null } } });
      if (!cleared.ok) throw new Error("test config should be valid");
      const extra = await setup({
        model: backend === "codex" ? "gpt-5.6-luna" : "sonnet",
        effort: "high",
      });
      expect(extra.status).toBe(200);
    },
  );

  test("reports lifecycle contention as a conflict", async () => {
    setupCodexAgentHook = async () => {
      throw new AgentSetupConflictError(
        ["Another", "Codex lifecycle operation is in progress."].join(" "),
      );
    };
    const res = await app.request("/admin/inference/codex/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-5.6-luna" }),
    });

    expect(res.status).toBe(409);
  });

  afterEach(() => {
    configStore.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  test("targets privacy-reviewer without overwriting the Agent assignment", async () => {
    const res = await app.request("/admin/models/activate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "anthropic/claude-sonnet-4-6",
        role: "agent",
        capability: "privacy-reviewer",
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      role: "agent",
      capability: "privacy-reviewer",
      activeId: "anthropic/claude-sonnet-4-6",
    });
    expect(configStore.get().inference?.assignments).toEqual({
      agent: "anthropic/claude-haiku-4-5-20251001",
      "privacy-reviewer": "anthropic/claude-sonnet-4-6",
    });
  });

  test.each(["watch-compiler", "watch-judge"])(
    "targets %s without overwriting the background agent assignment",
    async (capability) => {
      const seeded = await configStore.patch({
        inference: { assignments: { "background-agent": "codex/gpt-5.6-luna" } },
      });
      if (!seeded.ok) throw new Error("test config should be valid");

      const res = await app.request("/admin/models/activate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "anthropic/claude-sonnet-4-6",
          role: "agent",
          capability,
        }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        role: "agent",
        capability,
        activeId: "anthropic/claude-sonnet-4-6",
      });
      expect(configStore.get().inference?.assignments?.["background-agent"]).toBe(
        "codex/gpt-5.6-luna",
      );
      expect(
        configStore.get().inference?.assignments?.[capability as "watch-compiler" | "watch-judge"],
      ).toBe("anthropic/claude-sonnet-4-6");
    },
  );

  test("keeps the legacy role-only request targeting Agent", async () => {
    const res = await app.request("/admin/models/activate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "anthropic/claude-sonnet-4-6", role: "agent" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ role: "agent", capability: "agent" });
    expect(configStore.get().inference?.assignments?.agent).toBe("anthropic/claude-sonnet-4-6");
    expect(configStore.get().inference?.assignments?.["privacy-reviewer"]).toBeUndefined();
  });

  test("activates a dynamically discovered Anthropic model", async () => {
    const res = await app.request("/admin/models/activate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: DYNAMIC_ANTHROPIC_ENTRY.id,
        role: "agent",
      }),
    });

    expect(res.status).toBe(200);
    expect(configStore.get().inference?.assignments?.agent).toBe(DYNAMIC_ANTHROPIC_ENTRY.id);
  });

  test("refreshes the Anthropic model catalog on demand", async () => {
    const res = await app.request("/admin/inference/anthropic/refresh", {
      method: "POST",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      type: "anthropic",
      status: "ok",
      models: [DYNAMIC_ANTHROPIC_ENTRY.apiModelId],
    });
    expect(refreshAnthropicStatus).toHaveBeenCalledOnce();
  });

  test("reads, starts, dry-runs, and cancels Codex runtime updates through service hooks", async () => {
    const read = await app.request("/admin/inference/codex/runtime/update");
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ plan: { targetVersion: "0.151.0" } });
    expect(getCodexRuntimeUpdate).toHaveBeenCalledOnce();

    const start = await app.request("/admin/inference/codex/runtime/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(start.status).toBe(200);
    expect(startCodexRuntimeUpdate).toHaveBeenLastCalledWith({ dryRun: false });

    const dryRun = await app.request("/admin/inference/codex/runtime/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true }),
    });
    expect(dryRun.status).toBe(200);
    expect(startCodexRuntimeUpdate).toHaveBeenLastCalledWith({ dryRun: true });

    const cancel = await app.request("/admin/inference/codex/runtime/update", {
      method: "DELETE",
    });
    expect(cancel.status).toBe(200);
    expect(cancelCodexRuntimeUpdate).toHaveBeenCalledOnce();
  });

  test("strictly rejects invalid Codex runtime update bodies", async () => {
    for (const body of [
      "not-json",
      "null",
      JSON.stringify({ version: "latest" }),
      JSON.stringify({ dryRun: "yes" }),
    ]) {
      const res = await app.request("/admin/inference/codex/runtime/update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(res.status).toBe(400);
    }
    expect(startCodexRuntimeUpdate).not.toHaveBeenCalled();
  });

  test("reports Codex lifecycle conflicts as HTTP 409", async () => {
    startCodexRuntimeUpdate.mockRejectedValueOnce(
      new CodexRuntimeUpdateConflictError("Codex login is pending."),
    );
    const res = await app.request("/admin/inference/codex/runtime/update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(409);
  });

  test.each([
    ["login", "POST"],
    ["logout", "DELETE"],
  ] as const)("reports Codex %s lifecycle contention as HTTP 409", async (operation, method) => {
    const conflict = new CodexRuntimeLifecycleConflictError(
      ["Another", "Codex lifecycle operation is in progress."].join(" "),
    );
    if (operation === "login") startCodexLogin.mockRejectedValueOnce(conflict);
    else logoutCodex.mockRejectedValueOnce(conflict);

    const path = operation === "login" ? "/admin/inference/codex/login" : "/admin/inference/codex";
    const res = await app.request(path, { method });
    expect(res.status).toBe(409);
  });

  test("does not disguise internal Codex update failures as lifecycle conflicts", async () => {
    startCodexRuntimeUpdate.mockRejectedValueOnce(new Error("Synthetic filesystem failure."));
    await expect(
      app.request("/admin/inference/codex/runtime/update", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    ).rejects.toThrow("Synthetic filesystem failure");
  });

  test("rejects a capability whose model class does not match the catalog role", async () => {
    const res = await app.request("/admin/models/activate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "anthropic/claude-sonnet-4-6",
        role: "agent",
        capability: "embedder",
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringMatching(/embedder.*role=agent/),
    });
    expect(configStore.get().inference?.assignments).toEqual({
      agent: "anthropic/claude-haiku-4-5-20251001",
    });
  });
});

describe("GET /admin/models with runtimes built into the gateway's system", () => {
  async function overview(nativeRuntimes: NativeRuntimeStatus[]): Promise<InferenceOverview> {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-native-runtimes-"));
    try {
      const configStore = new ConfigStore({ filePath: join(dir, "omnesis.json") });
      await configStore.load();
      const saved = await configStore.put({
        inference: { assignments: { ocr: "apple-vision", transcriber: "apple-speech" } },
      });
      if (!saved.ok) throw new Error("test config should be valid");
      const registry = new InferenceRegistry({
        modelsDir: dir,
        configDir: dir,
        manifest: () => ({ version: 1, models: [] }),
        hasAnthropicApiKey: () => false,
      });
      registry.loadConfig(configStore.get());
      const app = new Hono<AppEnv>();
      app.use("*", async (c, next) => {
        c.set("auth", {
          authMethod: "bearer",
          deviceId: "test-device" as DeviceId,
          tokenId: "test-token" as TokenId,
          scopes: [SCOPE_ADMIN] as Scope[],
        });
        await next();
      });
      registerModelRoutes(strictRoute(app), {
        modelManager: new ModelManager({ modelsDir: dir, catalog: () => [...CATALOG] }),
        configStore,
        getSystemInfo: () => getSystemInfo(dir),
        getInferenceOverview: () => registry.getOverview(),
        getNativeRuntimes: async () => nativeRuntimes,
        probeBackend: vi.fn(),
        verifyModel: vi.fn(),
      });
      const response = await app.request("/admin/models");
      expect(response.status).toBe(200);
      return ((await response.json()) as ModelsOverview).inference!;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  test("offers them, and shows an assigned one that cannot run as unavailable", async () => {
    const runtimes: NativeRuntimeStatus[] = [
      { id: "apple-vision", role: "ocr", name: "Apple Vision", available: true },
      {
        id: "apple-speech",
        role: "transcriber",
        name: "Apple Speech",
        available: false,
        issue: "macos-too-old",
        reason: "Apple Speech needs a newer macOS.",
      },
    ];
    const inference = await overview(runtimes);
    expect(inference.nativeRuntimes).toEqual(runtimes);
    expect(inference.assignments.ocr).toMatchObject({ nativeRuntime: "apple-vision" });
    expect(inference.assignments.transcriber).toMatchObject({
      nativeRuntime: "apple-speech",
      available: false,
      reason: "Apple Speech needs a newer macOS.",
    });
  });

  test("offers none on a system without them", async () => {
    expect(await overview([])).not.toHaveProperty("nativeRuntimes");
  });
});

describe("GET /admin/models/recent/:capability", () => {
  let dir: string;
  let configStore: ConfigStore;
  let app: Hono<AppEnv>;
  let history: ModelHistoryStore;

  const resolveValue = (role: CapabilityRole, value: string | null | undefined) => {
    if (value === "openai/gpt-4o") {
      return {
        role,
        kind: "http",
        backendKey: "openai",
        url: "https://api.openai.com",
        model: "gpt-4o",
        allowRemoteInference: true,
        available: true,
      } as const;
    }
    if (value === "codex/gpt-5.4") {
      return {
        role,
        kind: "codex",
        model: "gpt-5.4",
        allowRemoteInference: true,
        available: true,
      } as const;
    }
    return { role, kind: "disabled" } as const;
  };

  async function buildApp(wireRecent: boolean) {
    dir = mkdtempSync(join(tmpdir(), "omnesis-model-recent-routes-"));
    configStore = new ConfigStore({ filePath: join(dir, "omnesis.json") });
    await configStore.load();
    const initial = await configStore.put({
      inference: {
        allowRemoteInference: true,
        assignments: { agent: "openai/gpt-4o", "privacy-reviewer": "codex/gpt-5.4" },
      },
    });
    if (!initial.ok) throw new Error("test config should be valid");
    history = new ModelHistoryStore({ filePath: join(dir, "model-history.json") });
    history.load();
    const registry = new InferenceRegistry({
      modelsDir: dir,
      configDir: dir,
      manifest: () => ({ version: 1, models: [] }),
      hasAnthropicApiKey: () => false,
    });

    app = new Hono<AppEnv>();
    app.onError((err, c) => {
      if (err instanceof HttpError) return errorResponse(c, err);
      throw err;
    });
    app.use("*", async (c, next) => {
      c.set("auth", {
        authMethod: "bearer",
        deviceId: "test-device" as DeviceId,
        tokenId: "test-token" as TokenId,
        scopes: [SCOPE_ADMIN] as Scope[],
      });
      await next();
    });

    registerModelRoutes(strictRoute(app), {
      modelManager: new ModelManager({ modelsDir: dir, catalog: () => [...CATALOG] }),
      configStore,
      getSystemInfo: () => getSystemInfo(dir),
      getInferenceOverview: () => {
        registry.loadConfig(configStore.get());
        return registry.getOverview();
      },
      probeBackend: vi.fn(),
      verifyModel: vi.fn(),
      ...(wireRecent
        ? {
            getRecentModels: (capability: CapabilityRole) =>
              computeRecentModels({
                reference: capability,
                current: configStore.get().inference?.assignments ?? {},
                history: history.snapshot(),
                resolveValue,
              }),
            getLocalModelSetup: () => ({
              transcriber: {
                state: "downloading" as const,
                modelId: "whisper-small",
                name: "Whisper small",
                sizeBytes: 488_000_000,
              },
            }),
          }
        : {}),
    });
  }

  beforeEach(async () => {
    await buildApp(true);
  });

  afterEach(() => {
    configStore.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  test("excludes the currently assigned model", async () => {
    const res = await app.request("/admin/models/recent/agent");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      capability: "agent",
      entries: [
        {
          assignment: "codex/gpt-5.4",
          providerId: "codex",
          providerLabel: "Codex",
          modelName: "gpt-5.4",
          apply: { type: "assign", value: "codex/gpt-5.4" },
        },
      ],
    });
  });

  test("includes remembered replacements and answers empty for the verifier", async () => {
    // Simulate a switch the onChange hook would have recorded: the config
    // moves on, the history remembers what was replaced.
    const patched = await configStore.patch({
      inference: { assignments: { agent: "codex/gpt-5.4" } },
    });
    if (!patched.ok) throw new Error("test config should be valid");
    history.record("agent", "openai/gpt-4o", "codex/gpt-5.4");

    const agent = await app.request("/admin/models/recent/agent");
    expect(await agent.json()).toMatchObject({
      entries: [{ assignment: "openai/gpt-4o" }],
    });

    const verifier = await app.request("/admin/models/recent/entailment-verifier");
    expect(verifier.status).toBe(200);
    expect(await verifier.json()).toEqual({ capability: "entailment-verifier", entries: [] });
  });

  test("includes recent entries in the models overview", async () => {
    const res = await app.request("/admin/models");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      recentModels: {
        agent: [{ assignment: "codex/gpt-5.4" }],
        "entailment-verifier": [],
      },
    });
  });

  test("serves the automatic private-model setup in the models overview", async () => {
    const res = await app.request("/admin/models");
    expect(await res.json()).toMatchObject({
      localSetup: { transcriber: { state: "downloading", modelId: "whisper-small" } },
    });
  });

  test("rejects an unknown capability", async () => {
    const res = await app.request("/admin/models/recent/nonsense");
    expect(res.status).toBe(400);
  });

  test("answers no recent entries and no local setup when neither is wired", async () => {
    configStore.stop();
    rmSync(dir, { recursive: true, force: true });
    await buildApp(false);
    const res = await app.request("/admin/models/recent/agent");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ capability: "agent", entries: [] });
    const overview = await app.request("/admin/models");
    expect(await overview.json()).toMatchObject({ localSetup: {} });
  });
});

describe("/admin/inference/backends/:key/attestation", () => {
  let dir: string;
  let configStore: ConfigStore;
  let app: Hono<AppEnv>;
  const backendAttestation = vi.fn();

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-model-attestation-routes-"));
    configStore = new ConfigStore({ filePath: join(dir, "omnesis.json") });
    await configStore.load();
    // The routes only look the backend up; nothing here probes a provider.
    const overview = {
      backends: {
        tinfoil: { type: "http", url: "https://inference.tinfoil.sh", status: "ok" },
        ollama: { type: "http", url: "http://127.0.0.1:18099", status: "ok" },
      },
    } as unknown as InferenceOverview;
    backendAttestation.mockReset();
    backendAttestation.mockImplementation(async (key: string, opts?: { fresh?: boolean }) =>
      key === "tinfoil"
        ? { provider: "tinfoil", state: opts?.fresh ? "failed" : "verified", steps: {}, report: {} }
        : undefined,
    );

    app = new Hono<AppEnv>();
    app.onError((err, c) => {
      if (err instanceof HttpError) return errorResponse(c, err);
      throw err;
    });
    app.use("*", async (c, next) => {
      c.set("auth", {
        authMethod: "bearer",
        deviceId: "test-device" as DeviceId,
        tokenId: "test-token" as TokenId,
        scopes: [SCOPE_ADMIN] as Scope[],
      });
      await next();
    });
    registerModelRoutes(strictRoute(app), {
      modelManager: new ModelManager({ modelsDir: dir, catalog: () => [...CATALOG] }),
      configStore,
      getSystemInfo: () => getSystemInfo(dir),
      getInferenceOverview: () => overview,
      probeBackend: vi.fn(),
      verifyModel: vi.fn(),
      backendAttestation,
    });
  });

  afterEach(() => {
    configStore.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  test("GET serves the current evidence without verifying again", async () => {
    const res = await app.request("/admin/inference/backends/tinfoil/attestation");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ provider: "tinfoil", state: "verified" });
    expect(backendAttestation).toHaveBeenCalledWith("tinfoil", { fresh: false });
  });

  test("POST verifies the enclave again first", async () => {
    const res = await app.request("/admin/inference/backends/tinfoil/attestation", {
      method: "POST",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: "failed" });
    expect(backendAttestation).toHaveBeenCalledWith("tinfoil", { fresh: true });
  });

  test("refuses a backend that is not confidential, and one that does not exist", async () => {
    const plain = await app.request("/admin/inference/backends/ollama/attestation");
    expect(plain.status).toBe(400);
    expect(await plain.text()).toMatch(/not a confidential backend/);
    const missing = await app.request("/admin/inference/backends/nope/attestation");
    expect(missing.status).toBe(400);
    expect(backendAttestation).toHaveBeenCalledTimes(1);
  });
});
