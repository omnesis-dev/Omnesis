// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ getCognitionNotes: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
vi.mock("../components/agent/assistant-markdown.js", () => ({
  AssistantMarkdown: ({ text }: { text: string }) => h("div", {}, text),
}));
// @ts-expect-error — portal modules are plain JavaScript.
import { BehavioralNotesTab } from "./cognition.js";
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
it("presents readable notes and retains the exact source in Raw text", async () => {
  const content = "## Working preferences\n\n- Keep project summaries concise.\n";
  api.getCognitionNotes.mockResolvedValue({ content });
  await act(async () => render(h(BehavioralNotesTab, {}), host));
  await act(async () => {});
  expect(host.querySelector(".brain-notes-reader")?.textContent).toBe(content);
  const raw = [...host.querySelectorAll("button")].find((item) => item.textContent === "Raw text");
  await act(async () => raw?.click());
  expect(host.querySelector("pre")?.textContent).toBe(content);
});
it("explains an empty notes file", async () => {
  api.getCognitionNotes.mockResolvedValue({ content: "" });
  await act(async () => render(h(BehavioralNotesTab, {}), host));
  await act(async () => {});
  expect(host.textContent).toContain("No behavioral notes yet");
});
