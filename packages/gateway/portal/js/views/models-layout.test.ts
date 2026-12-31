// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises the plain-JS portal renderer from vitest.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CapabilityDetail, CapabilityGrid } from "./models.js";
import { modelChosen, modelCleared } from "../lib/model-starting.js";

describe("models landing layout", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  it("renders one capability grid with a separate backend action", async () => {
    const onConfigureBackends = vi.fn();
    const capabilities = [
      { role: "embedder", title: "Embedder", description: "Indexes meaning.", icon: "binary", section: "core" },
      { role: "transcriber", title: "Transcriber", description: "Transcribes audio.", icon: "mic", section: "core" },
      // A Lab-gated role is offered only once its feature is on, so its card
      // carries no Experimental pill.
      { role: "agent", title: "Agent", description: "Answers questions.", icon: "bot", section: "cognition", experimental: true },
    ];

    await act(async () => {
      render(h(CapabilityGrid, {
        overview: {
          capabilities,
          inference: { assignments: {} },
          assignmentDisplays: {},
        },
        onConfigureBackends,
      }, h("div", { class: "cloud" })), host);
    });

    expect([...host.querySelector(".models-toolbar")!.children].map((node) => node.className)).toEqual([
      "cloud",
      "btn-secondary models-configure-backends",
    ]);
    expect(host.querySelectorAll(".cap-grid")).toHaveLength(1);
    expect(host.querySelectorAll(".cap-card")).toHaveLength(capabilities.length);
    expect(
      [...host.querySelectorAll(".cap-card-title")].map((node) => node.textContent?.trim()),
    ).toEqual(["Embedder", "Transcriber", "Agent"]);
    expect(host.querySelector(".cap-section-title")).toBeNull();

    const button = host.querySelector(".models-configure-backends") as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe("Configure backends");
    button.click();
    expect(onConfigureBackends).toHaveBeenCalledOnce();
  });

  it("keeps advanced capabilities and their complete gateway descriptions in the same card grid", async () => {
    const capabilities = [
      { role: "agent", title: "Agent", description: "Chats and notes with the complete provider explanation.", icon: "bot", section: "cognition" },
      { role: "decision", title: "Decision model", description: "Complete routing and scoring explanation with provider compatibility.", icon: "scale", section: "cognition" },
    ];
    await act(async () => { render(h(CapabilityGrid, {
      overview: { capabilities, inference: { assignments: {} } },
      onConfigureBackends: vi.fn(),
    }), host); });
    expect(host.querySelectorAll(".cap-grid .cap-card")).toHaveLength(2);
    expect([...host.querySelectorAll(".cap-card-desc")].map((node) => node.textContent)).toEqual(capabilities.map((cap) => cap.description));
  });

  it("says that a model just chosen is starting, and then what it is", async () => {
    const capability = { role: "agent", title: "Agent", description: "Answers questions.", icon: "bot", section: "cognition" };
    const overview = (available) => ({
      capabilities: [capability],
      inference: { assignments: { agent: { kind: "http", available, backendKey: "local", model: "example-model" } } },
      assignmentDisplays: { agent: { providerId: "local", modelName: "Example model", providerLabel: "Local server" } },
    });
    const show = async (available) => {
      await act(async () => { render(h("div", null,
        h(CapabilityGrid, { overview: overview(available), onConfigureBackends: vi.fn() }),
        h(CapabilityDetail, { role: "agent", overview: overview(available) }),
      ), host); });
    };

    await show(false);
    expect(host.querySelector(".cap-card-warn")).not.toBeNull();
    expect(host.querySelector(".cap-detail-warn")).not.toBeNull();

    modelChosen("agent");
    await show(false);
    expect(host.querySelector(".cap-card-setup")?.textContent).toBe("Starting");
    expect(host.querySelector(".cap-card-warn")).toBeNull();
    expect(host.querySelector(".cap-detail-starting")?.textContent?.trim()).toBe("Starting Example model · Local server");
    expect(host.querySelector(".cap-detail-warn")).toBeNull();

    await show(true);
    expect(host.querySelector(".cap-card-tick")).not.toBeNull();
    expect(host.querySelector(".cap-card-setup")).toBeNull();
    expect(host.querySelector(".cap-detail-starting")).toBeNull();
    modelCleared("agent");
  });

  it("shows the saved model-native behavior on a configured capability card", async () => {
    await act(async () => {
      render(h(CapabilityGrid, {
        overview: {
          capabilities: [{ role: "agent", title: "Agent", description: "Answers questions.", icon: "bot", section: "cognition" }],
          inference: { assignments: { agent: { kind: "http", available: true } } },
          assignmentDisplays: { agent: { providerId: "openai", modelName: "Example model", providerLabel: "OpenAI" } },
          modelSettings: { agent: { assignment: "openai/example-model", values: { reasoningEnabled: true, reasoningEffort: "high" } } },
          modelControls: { "openai/example-model": { source: "models.dev", reasoning: true, controls: [{ key: "reasoningEffort", type: "enum", values: ["low", "high"] }] } },
        },
        onConfigureBackends: vi.fn(),
      }), host);
    });
    expect(host.querySelector(".cap-card-behavior")?.textContent).toBe("Reasoning on · Effort high");
  });

  it("shows provider-native behavior for a Codex assignment", async () => {
    await act(async () => {
      render(h(CapabilityGrid, {
        overview: {
          capabilities: [{ role: "agent", title: "Agent", description: "Answers questions.", icon: "bot", section: "cognition" }],
          inference: { assignments: { agent: { kind: "codex", available: true } } },
          assignmentDisplays: { agent: { providerId: "codex", modelName: "codex-example-model", providerLabel: "Codex" } },
          modelSettings: { agent: { assignment: "codex/gpt-example", values: { reasoningEffort: "high" } } },
          modelControls: { "codex/gpt-example": { source: "provider", reasoning: true, controls: [{ key: "reasoningEffort", type: "enum", values: ["low", "high"] }] } },
        },
        onConfigureBackends: vi.fn(),
      }), host);
    });
    expect(host.querySelector(".cap-card-behavior")?.textContent).toBe("Effort high");
  });

  it("shows the progress of a private model set up automatically, or why there is none", async () => {
    await act(async () => {
      render(h(CapabilityGrid, {
        overview: {
          capabilities: [
            { role: "transcriber", title: "Transcriber", description: "Transcribes audio.", icon: "mic", section: "core" },
            { role: "ocr", title: "OCR", description: "Reads images.", icon: "scan", section: "core" },
          ],
          inference: { assignments: {} },
          assignmentDisplays: {},
          localSetup: {
            transcriber: { state: "downloading", modelId: "whisper-small", name: "Whisper small", sizeBytes: 2 * 1024 ** 3 },
            ocr: { state: "unavailable", reason: "No private model can do this on this computer yet." },
          },
          activeDownloads: [
            { modelId: "whisper-small", progress: { downloadedBytes: 640 * 1024 ** 2, totalBytes: 2 * 1024 ** 3 } },
          ],
        },
        onConfigureBackends: vi.fn(),
      }), host);
    });
    expect([...host.querySelectorAll(".cap-card-setup")].map((n) => n.textContent)).toEqual([
      "Setting up · 640.0 MB of 2.00 GB",
      "No private model can do this on this computer yet.",
    ]);
  });
});
