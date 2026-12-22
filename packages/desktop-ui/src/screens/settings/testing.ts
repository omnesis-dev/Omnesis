// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, vi } from "vitest";
import { openTestApp } from "../../testing/harness.js";
import { readyState, StubLibrary } from "../../testing/library-stub.js";
import { settingsScreen, type SettingsSection } from "./index.js";
import type { App } from "../../app/app.js";
import type { LifecycleState } from "../../app/lifecycle.js";
import type { Screen } from "../../app/navigator.js";

export const home: LifecycleState = readyState;
export const joined: LifecycleState = {
  ...readyState,
  mode: "joined",
  homeName: "Studio",
  connection: { ...readyState.connection!, collectorDeviceId: "device-1" },
};
export const useOnly: LifecycleState = { ...joined, collecting: false };

/** A stubbed library and an application over it, both taken down after each test. */
export function settingsTests() {
  let library: StubLibrary;
  let opened: App[] = [];
  beforeEach(() => {
    library = new StubLibrary();
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const app of opened) await app.close();
    opened = [];
    library.restore();
  });
  const open = async (section?: SettingsSection, state = home, screen?: (app: App) => Screen) => {
    const harness = await openTestApp(state);
    opened.push(harness.app);
    harness.app.nav.show("settings", settingsScreen(harness.app, section));
    if (screen) harness.app.nav.push(screen(harness.app));
    await harness.ui.settle();
    const commands = () => harness.lifecycle.requests.map(({ command }) => command);
    return { ...harness, commands };
  };
  return {
    get library() {
      return library;
    },
    open,
  };
}

type Json = Record<string, unknown>;

const capability = (role: string) => ({ role, title: role, description: `Does ${role}.` });
const display = (
  providerId: string,
  providerLabel: string,
  modelName: string,
  more: Json = {},
) => ({
  providerId,
  providerLabel,
  modelName,
  available: true,
  configured: true,
  ...more,
});

/** A library with a private search model, one connected service and answers not set up. */
export function modelsAnswer(inference: Json = {}, more: Json = {}): Json {
  return {
    catalog: [
      {
        kind: "gguf",
        id: "small-embed",
        name: "small-embed",
        roles: ["embed"],
        sizeBytes: 500_000_000,
        recommended: true,
      },
      {
        kind: "gguf",
        id: "large-embed",
        name: "large-embed",
        roles: ["embed"],
        sizeBytes: 2_000_000_000,
      },
    ],
    installed: [{ id: "small-embed" }],
    inference: {
      allowRemoteInference: false,
      backends: {
        acme: {
          type: "http",
          url: "https://ai.example.com/v1",
          status: "ready",
          hasApiKey: true,
          preset: "acme",
          models: ["acme-large", "acme-old", "acme-small"],
          modelRoles: { "acme-large": ["agent"], "acme-small": ["agent"], "acme-old": [] },
        },
      },
      assignments: { embedder: { kind: "local", catalogId: "small-embed" } },
      codex: { loggedIn: false, models: [] },
      claudeCode: { installed: true, loggedIn: false, models: [] },
      ...inference,
    },
    presets: [
      {
        id: "acme",
        name: "Acme AI",
        kind: "cloud",
        defaultUrl: "https://ai.example.com/v1",
        capabilities: ["agent"],
        knownModels: ["acme-large"],
      },
      {
        id: "sealed",
        name: "Sealed AI",
        kind: "cloud",
        defaultUrl: "https://sealed.example.com/v1",
        capabilities: ["agent"],
        confidential: true,
      },
    ],
    assignmentDisplays: { embedder: display("local", "Private model", "small-embed") },
    capabilities: ["embedder", "agent", "transcriber"].map(capability),
    recentModels: {
      agent: [
        { assignment: "acme/acme-small", apply: { type: "assign", value: "acme/acme-small" } },
      ],
    },
    ...more,
  };
}

/** The same library with one of the service's models answering. */
export const answeringModels = (more: Json = {}): Json =>
  modelsAnswer(
    {
      allowRemoteInference: true,
      assignments: {
        agent: { kind: "http", backendKey: "acme", model: "acme-large", onHost: false },
      },
      ...more,
    },
    { assignmentDisplays: { agent: display("acme", "Acme AI", "acme-large") } },
  );

export const credentialsAnswer = (configured = false): Json => ({
  items: [
    {
      fileKey: "claude-key",
      providerType: "anthropic",
      providerName: "Anthropic",
      configured,
      spec: {
        fields: [{ name: "apiKey", label: "API key", pattern: "^sk-" }],
        wizard: { steps: [{ title: "Create a key", url: "https://keys.example.com/" }] },
      },
    },
  ],
});
