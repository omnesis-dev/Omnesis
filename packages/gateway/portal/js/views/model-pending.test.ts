// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises the plain-JS portal renderer from vitest.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getModelsOverview: vi.fn(), getSystemInfo: vi.fn(), getCodexRuntimeUpdate: vi.fn(), getRecentModels: vi.fn(),
  getImageSearch: vi.fn(), getImageCaptions: vi.fn(), getAdminSources: vi.fn(), getModelsPending: vi.fn(), getStatus: vi.fn(), redescribeImages: vi.fn(),
}));
vi.mock("../api.js", async (importOriginal) => ({ ...(await importOriginal()), ...api }));
import { ModelsView } from "./models.js";

const fixture = () => JSON.parse(readFileSync(fileURLToPath(new URL("../../../../../wire-fixtures/model-pending.json", import.meta.url)), "utf8"));
const TITLES = {
  embedder: "Embeddings", "image-embedder": "Image search", "image-captioner": "Image descriptions",
  transcriber: "Transcription", ocr: "Text recognition", agent: "Agent",
};
const overview = ({ without = [], unavailable = [] } = {}) => {
  const on = Object.keys(TITLES).filter((role) => !without.includes(role));
  return {
    capabilities: Object.entries(TITLES).map(([role, title]) => ({ role, title, description: `${title}.`, icon: "image", section: "core" })),
    catalog: [], installed: [], presets: [],
    assignmentDisplays: Object.fromEntries(on.map((role) => [role, { providerId: "http", providerLabel: "HTTP", modelName: `${role}-model` }])),
    inference: {
      allowRemoteInference: true, backends: {},
      assignments: Object.fromEntries(Object.keys(TITLES).map((role) => [role, without.includes(role)
        ? { kind: "disabled", available: false }
        : { kind: "http", backendKey: "home", model: `${role}-model`, available: !unavailable.includes(role) }])),
    },
  };
};
const only = (entry) => ({ roles: [entry] });

let host;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const open = async (section = "grid") => {
  await act(async () => { render(h(ModelsView, { section }), host); });
  await settle();
  await settle();
};
const card = (title) => [...host.querySelectorAll(".cap-card")].find((entry) => entry.querySelector(".cap-card-title").textContent.trim() === title).textContent;
const bar = () => host.querySelector("[role=progressbar]");

beforeEach(() => {
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = parsed.document.querySelector("#root");
  for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue({});
  api.getModelsOverview.mockResolvedValue(overview());
  api.getCodexRuntimeUpdate.mockResolvedValue({ plan: { state: "up-to-date" } });
  api.getRecentModels.mockResolvedValue({ entries: [] });
  api.getImageSearch.mockResolvedValue({ state: "indexing", images: 9000, embedded: 3400, failed: 0, bytes: 1, sources: [] });
  api.getImageCaptions.mockResolvedValue({ state: "ready", images: 9000, described: 9000, waiting: 0, failed: 0, describeExisting: true });
  api.getModelsPending.mockResolvedValue(fixture());
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("work waiting for a model, on the cards", () => {
  it("is one line for each capability that has some", async () => {
    await open();
    expect(card("Embeddings")).toContain("1,240 documents waiting");
    expect(card("Image search")).toContain("5,600 pictures waiting");
    expect(card("Image search")).not.toContain("3,400 of 9,000");
    expect(card("Image descriptions")).toContain("7,150 pictures waiting");
    expect(card("Transcription")).toContain("12 recordings waiting");
    expect(card("Text recognition")).toContain("3 files waiting");
    expect(card("Agent")).not.toContain("waiting");
  });

  it("says that recordings wait for a model to be chosen", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ without: ["transcriber"] }));
    api.getModelsPending.mockResolvedValue(only({ role: "transcriber", state: "off", pending: 12, unit: "recording" }));
    await open();
    expect(card("Transcription")).toContain("12 recordings waiting for a model");
  });

  it("is left out when nothing waits, and when the gateway does not report it", async () => {
    api.getModelsPending.mockResolvedValue({ roles: fixture().roles.map((entry) => ({ ...entry, state: "idle", pending: 0 })) });
    await open();
    expect(host.textContent.toLowerCase()).not.toContain("waiting");
    expect(card("Image descriptions")).toContain("9,000 pictures described");
    api.getModelsPending.mockRejectedValue(new Error("404"));
    await act(() => render(null, host));
    await open();
    expect(host.textContent).not.toContain("waiting");
    expect(card("Image search")).toContain("3,400 of 9,000 pictures");
  });
});

describe("work waiting for a model, on its page", () => {
  it("shows how much of a known total is done", async () => {
    await open("embedder");
    expect(host.textContent).toContain("1,240 documents waiting");
    expect(host.textContent).toContain("96,760 of 98,000 done");
    expect([bar().getAttribute("aria-valuenow"), bar().getAttribute("aria-valuemax"), bar().getAttribute("aria-label")])
      .toEqual(["96760", "98000", "Embeddings"]);
  });

  it("shows a number alone for work without a total, and what the files leave out", async () => {
    await open("transcriber");
    expect(host.textContent).toContain("12 recordings waiting");
    expect(bar()).toBeNull();
    await open("ocr");
    expect(host.textContent).toContain("3 files waiting");
    expect(host.textContent).toContain("Files in items a source has not reached yet are not counted.");
    expect(bar()).toBeNull();
  });

  it("says that paused work goes on later", async () => {
    api.getModelsPending.mockResolvedValue(only({ role: "embedder", state: "paused", pending: 1, unit: "document", total: 98000 }));
    await open("embedder");
    expect(host.textContent).toContain("1 document waiting");
    expect(host.textContent).toContain("Work continues when the model is available again.");
    expect(bar().getAttribute("aria-valuenow")).toBe("97999");
  });

  it.each(["embedder", "image-embedder", "image-captioner", "transcriber", "ocr"])(
    "does not say that the work of %s goes on while the owner has to choose another model", async (role) => {
      const gone = { kind: "unresolved", available: false, reason: "Unknown backend.", reasonCode: "service_removed" };
      const answer = overview();
      answer.inference.assignments[role] = gone;
      api.getModelsOverview.mockResolvedValue(answer);
      api.getModelsPending.mockResolvedValue(only({ role, state: "paused", pending: 12, unit: "file" }));
      api.getImageSearch.mockResolvedValue({ ...gone, state: "unavailable", images: 9000, embedded: 0, failed: 0, bytes: 1, sources: [] });
      api.getImageCaptions.mockResolvedValue({ ...gone, state: "unavailable", images: 9000, described: 0, waiting: 12, failed: 0 });
      await open(role);
      expect(host.textContent).toContain("12 files waiting");
      expect(host.textContent).toContain("The service this used was removed. Choose another model.");
      expect(host.textContent).not.toContain("Work continues");
      expect(host.textContent).not.toContain("try again by itself");
    });

  it("says when nothing waits, and nothing at all without a model", async () => {
    api.getModelsPending.mockResolvedValue(only({ role: "ocr", state: "idle", pending: 0, unit: "file" }));
    await open("ocr");
    expect(host.textContent).toContain("Nothing waiting");
    api.getModelsPending.mockResolvedValue(only({ role: "ocr", state: "off", pending: 0, unit: "file" }));
    await act(() => render(null, host));
    await open("ocr");
    expect(host.querySelector(".model-pending")).toBeNull();
  });

  it("names a unit it does not know and skips an entry it cannot read", async () => {
    api.getModelsPending.mockResolvedValue({ roles: [null, { role: "ocr" }, { role: "embedder", state: "working", pending: 2, unit: "scroll" }] });
    await open("embedder");
    expect(host.textContent).toContain("2 items waiting");
  });

  it("takes the place of the progress of pictures and keeps what can be done", async () => {
    await open("image-embedder");
    expect(host.textContent).toContain("5,600 pictures waiting");
    expect(host.textContent).not.toContain("3,400 of 9,000 pictures");
    expect(host.querySelectorAll("[role=progressbar]").length).toBe(1);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent.trim() === "Read all pictures again")).toBe(true);
  });

  it("stands beside the reason the pictures wait", async () => {
    api.getImageCaptions.mockResolvedValue({ state: "unavailable", images: 9000, described: 1850, waiting: 7150, failed: 0, reason: "The model server does not answer." });
    api.getModelsPending.mockResolvedValue(only({ role: "image-captioner", state: "paused", pending: 7150, unit: "picture", total: 9000 }));
    await open("image-captioner");
    expect(host.textContent).toContain("The model server does not answer.");
    expect(host.textContent).toContain("7,150 pictures waiting");
  });
});

it("asks again soon while a model works, and keeps the last answer when that fails", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await open("embedder");
  expect(api.getModelsPending).toHaveBeenCalledTimes(1);
  api.getModelsPending.mockRejectedValue(new Error("offline"));
  await act(async () => { vi.advanceTimersByTime(3_000); });
  await settle();
  expect(api.getModelsPending).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("1,240 documents waiting");
});

it("asks at once when the status of pictures changes", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const status = { images: 9000, described: 9000, waiting: 0, failed: 0, describeExisting: true };
  const waits = (state, pending) => only({ role: "image-captioner", state, pending, unit: "picture", total: 9000 });
  api.getModelsPending.mockResolvedValue(waits("idle", 0));
  await open("image-captioner");
  expect(host.textContent).toContain("9,000 pictures described");

  api.getImageCaptions.mockResolvedValue({ ...status, state: "describing", described: 0, waiting: 9000 });
  api.getModelsPending.mockResolvedValue(waits("working", 9000));
  const again = [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Describe all again");
  await act(async () => { again.click(); });
  api.redescribeImages.mockResolvedValue({ ok: true });
  const confirm = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Describe again");
  await act(async () => { confirm.click(); });
  await settle();
  await settle();
  expect(host.textContent).toContain("9,000 pictures waiting");
});
