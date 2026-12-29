// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises the plain-JS portal renderer from vitest.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getModelsOverview: vi.fn(), getSystemInfo: vi.fn(), getCodexRuntimeUpdate: vi.fn(), patchAdminConfig: vi.fn(),
  getRecentModels: vi.fn(), probeBackend: vi.fn(), getImageSearch: vi.fn(), reembedImages: vi.fn(), deleteSourcePreviews: vi.fn(), getAdminSources: vi.fn(),
}));
vi.mock("../api.js", async (importOriginal) => ({ ...(await importOriginal()), ...api }));
import { ModelsView } from "./models.js";

const MODEL = "Qwen3-VL-Embedding-2B";
const backends = {
  home: { type: "http", url: "http://127.0.0.1:9001/v1", status: "ok", models: [MODEL], modelRoles: { [MODEL]: ["embedder", "image-embedder"] } },
  cloud: { type: "http", url: "https://models.example.com/v1", status: "ok", models: [MODEL], modelRoles: { [MODEL]: ["image-embedder"] } },
};
const overview = ({ assigned = false, allowRemote = false } = {}) => ({
  capabilities: [{ role: "image-embedder", title: "Image search", description: "Finds pictures by what they show.", icon: "image", section: "core" }],
  catalog: [], installed: [], presets: [],
  assignmentDisplays: assigned ? { "image-embedder": { providerId: "http", providerLabel: "HTTP", modelName: MODEL, available: true, configured: true } } : {},
  inference: {
    allowRemoteInference: allowRemote, backends,
    assignments: { "image-embedder": assigned ? { kind: "http", backendKey: "home", model: MODEL, available: true } : { kind: "disabled", available: false } },
  },
});
const status = (fields) => ({
  state: "ready", model: `home/${MODEL}`, remote: false, images: 1240, embedded: 1240, failed: 0, bytes: 96_000_000,
  sources: [{ sourceId: "example-photos:local", images: 1200, bytes: 93_000_000 }, { sourceId: "example-mail:maya@example.com", images: 40, bytes: 3_000_000 }],
  ...fields,
});

describe("Image search on the Models tab", () => {
  let host, originalDocument, originalWindow;
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const button = (text) => [...host.querySelectorAll("button")].find((entry) => entry.textContent.trim() === text);
  const click = async (text) => {
    expect(button(text), text).toBeTruthy();
    await act(async () => { button(text).dispatchEvent(new window.Event("click", { bubbles: false })); });
    await settle();
  };
  const open = async (section = "image-embedder") => {
    await act(async () => { render(h(ModelsView, { section }), host); });
    await settle();
    await settle();
  };
  const pick = async (assignment) => {
    api.getRecentModels.mockResolvedValue({ entries: [{ assignment, providerId: "x", providerLabel: "x", modelName: MODEL, apply: { type: "assign", value: assignment } }] });
    await open();
    await click("Choose model");
    await click("Use");
  };
  beforeEach(() => {
    originalDocument = globalThis.document; originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root");
    for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue({});
    api.getModelsOverview.mockResolvedValue(overview());
    api.getCodexRuntimeUpdate.mockResolvedValue({ plan: { state: "up-to-date" } });
    api.getRecentModels.mockResolvedValue({ entries: [] });
    api.patchAdminConfig.mockResolvedValue({ ok: true });
    api.getImageSearch.mockResolvedValue(status({ state: "off", model: null, images: 0, embedded: 0, bytes: 0, sources: [] }));
  });
  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
  });

  it("says once what it does, and what it needs, while it is off", async () => {
    await open();
    expect(host.textContent).toContain("a model that understands both pictures and words");
    expect(host.textContent.match(/by what they show\b/g)).toHaveLength(2); // the description, and the phone's switch
    expect(host.querySelectorAll(".image-search-steps li").length).toBe(3);
    expect(host.querySelector(".image-search-steps a").getAttribute("href")).toBe("https://omnesis.dev/docs/experimental#image-search");
    expect(host.textContent).toContain("Phone photos are included only after you turn on");
    expect(button("Read all pictures again")).toBeUndefined();
  });

  it("shows progress, the previous model still serving and unreadable pictures", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status({ state: "indexing", embedded: 310, servingPrevious: true, failed: 1 }));
    await open();
    expect(host.textContent).toContain("Preparing for the new model: 310 of 1,240 pictures");
    expect(host.textContent).not.toContain("searchable");
    expect(host.querySelector("[role=progressbar]").getAttribute("aria-valuenow")).toBe("310");
    expect(host.textContent).toContain("Search keeps using the previous model until then.");
    expect(host.textContent).toContain("could not read 1 picture. It can still be found by its text.");
    await open("capability-grid-fallback");
    expect(host.querySelector(".cap-card").textContent).toContain("Preparing for the new model: 310 of 1,240 pictures");
  });

  it("gives the reason it cannot run", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status({ state: "unavailable", reason: "The backend is not answering." }));
    await open();
    expect(host.textContent).toContain("The backend is not answering.");
  });

  it("deletes one source's copies only after a confirmation", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status());
    api.deleteSourcePreviews.mockResolvedValue({ deleted: 1200 });
    await open();
    expect(host.querySelectorAll(".image-search-copies li").length).toBe(2);
    await click("Delete copies");
    expect(host.querySelector("[role=dialog]").textContent).toContain("New pictures still get copies while “Keep small image copies” is on.");
    expect(api.deleteSourcePreviews).not.toHaveBeenCalled();
    const focused = vi.fn();
    window.HTMLElement.prototype.focus = function focus() { focused(this.textContent.trim()); };
    await act(async () => { host.querySelector("[role=dialog] .btn-primary").dispatchEvent(new window.Event("click")); });
    await settle();
    expect(focused).toHaveBeenLastCalledWith("Small copies");
    expect(api.deleteSourcePreviews).toHaveBeenCalledExactlyOnceWith("example-photos:local");
    expect(host.textContent).toContain("1,200 small copies deleted.");
    expect(api.getImageSearch).toHaveBeenCalledTimes(2);
  });

  it("names the account of the source whose copies it asks about", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status());
    await open();
    const [, mail] = [...host.querySelectorAll(".image-search-copies li button")];
    expect(mail.getAttribute("aria-label")).toContain("(maya@example.com)");
    await act(async () => { mail.dispatchEvent(new window.Event("click")); });
    expect(host.querySelector("[role=dialog]").textContent).toMatch(/Delete the small copies of .+ \(maya@example\.com\)\?/);
  });

  it("names the phone's own switch when a phone sends the pictures", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status());
    api.getAdminSources.mockResolvedValue({ items: [{ id: "example-photos:local", pushBased: true }] });
    await open();
    await click("Delete copies");
    const dialog = host.querySelector("[role=dialog]").textContent;
    expect(dialog).toContain("turn off “Find photos by what they show” on the phone");
    expect(dialog).not.toContain("Keep small image copies");
  });

  it("says who runs a remote model, and names the backend and place of the one in use", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status({ remote: true, recipient: "models.example.com", model: `cloud/${MODEL}` }));
    await open();
    expect(host.textContent).toContain(`sends the small copies to models.example.com, which runs cloud/${MODEL}.`);
    expect(host.querySelector(".cap-detail-active-provider").textContent).toBe("home · On this machine");
  });

  it("offers only what can serve it, and marks the model in use", async () => {
    const seen = overview({ assigned: true });
    seen.presets = [{ id: "openai", name: "OpenAI", kind: "cloud", defaultUrl: "https://api.openai.com", capabilities: [] }];
    seen.inference.backends = { ...backends, openai: { type: "http", url: "https://api.openai.com", status: "ok", models: ["gpt"], modelRoles: { gpt: ["agent"] } } };
    seen.capabilities[0].providers = [
      { id: "vllm", name: "vLLM", kind: "local", defaultUrl: "http://localhost:8004", capabilities: [] },
      { id: "voyage", name: "Voyage", kind: "cloud", defaultUrl: "https://api.voyageai.com", capabilities: [] },
    ];
    api.getModelsOverview.mockResolvedValue(seen);
    api.getImageSearch.mockResolvedValue(status());
    await open();
    await click("Choose model");
    const titles = [...host.querySelectorAll(".backend-opt-title")].map((entry) => entry.textContent);
    expect(titles).toEqual(["home", "cloud", "Your own server (vLLM)", "Voyage", "Other server"]);
    await act(async () => { host.querySelector(".backend-opt").dispatchEvent(new window.Event("click")); });
    await settle();
    expect(host.querySelector(".picker-row-state").textContent).toBe("In use");
    expect(button("Use anyway")).toBeUndefined();
  });

  it("reads everything again only after a confirmation, and says when it cannot", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status());
    api.reembedImages.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ started: true });
    await open();
    await click("Read all pictures again");
    expect(api.reembedImages).not.toHaveBeenCalled();
    expect(host.querySelector("[role=dialog]").textContent).not.toContain("paid service");
    await click("Read again");
    expect(host.querySelector("[role=alert]").textContent).toContain("could not be started");
    api.getImageSearch.mockResolvedValue(status({ state: "indexing" }));
    await click("Read all pictures again");
    await click("Read again");
    expect(host.textContent).toContain("Started.");
    api.getImageSearch.mockResolvedValue(status());
    await click("Read all pictures again");
    await click("Read again");
    expect(host.textContent).not.toContain("Started.");
  });

  it("says what reading everything again costs when the model runs elsewhere", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageSearch.mockResolvedValue(status({ remote: true, recipient: "models.example.com" }));
    await open();
    await click("Read all pictures again");
    expect(host.querySelector("[role=dialog]").textContent).toContain("A paid service charges for every picture.");
  });

  it("does not choose a model id with Enter and answer the next question with the same key", async () => {
    await open();
    await click("Choose model");
    await act(async () => { [...host.querySelectorAll(".backend-opt")].find((entry) => entry.textContent.includes("cloud")).dispatchEvent(new window.Event("click")); });
    await settle();
    const input = host.querySelector(".picker-custom-input");
    input.value = "typed-model";
    await act(async () => { input.dispatchEvent(new window.Event("input", { bubbles: true })); });
    const enter = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" });
    await act(async () => { input.dispatchEvent(enter); });
    await settle();
    expect(enter.defaultPrevented).toBe(true);
    expect([...host.querySelectorAll("[role=dialog]")].at(-1).textContent).toContain("Send small copies of your pictures to models.example.com?");
  });

  it.each([true, false])("asks before a remote model receives the copies (cloud inference allowed: %s)", async (allowRemote) => {
    api.getModelsOverview.mockResolvedValue(overview({ allowRemote }));
    await pick(`cloud/${MODEL}`);
    const dialog = [...host.querySelectorAll("[role=dialog]")].at(-1).textContent;
    expect(dialog).toContain("Send small copies of your pictures to models.example.com?");
    expect(dialog).toContain("models.example.com will receive the small copy of every picture Omnesis keeps, including phone photos");
    expect(dialog).toContain("web page screenshots, and the words you search for. Originals are not sent.");
    expect(dialog).toContain("A paid service charges for every picture.");
    expect(dialog.includes("also turns on cloud inference")).toBe(!allowRemote);
    await click("Cancel");
    expect(api.patchAdminConfig).not.toHaveBeenCalled();
    await pick(`cloud/${MODEL}`);
    await click("Send copies and use");
    expect(api.patchAdminConfig).toHaveBeenCalledExactlyOnceWith({
      inference: { assignments: { "image-embedder": `cloud/${MODEL}` }, ...(allowRemote ? {} : { allowRemoteInference: true }) },
    });
  });

  it("assigns a model on the gateway's own machine without a question", async () => {
    await pick(`home/${MODEL}`);
    expect(api.patchAdminConfig).toHaveBeenCalledExactlyOnceWith({ inference: { assignments: { "image-embedder": `home/${MODEL}` } } });
  });
});
