// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises the plain-JS portal renderer from vitest.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getModelsOverview: vi.fn(), getSystemInfo: vi.fn(), getCodexRuntimeUpdate: vi.fn(), patchAdminConfig: vi.fn(),
  getRecentModels: vi.fn(), getImageSearch: vi.fn(), getImageCaptions: vi.fn(), redescribeImages: vi.fn(),
  deleteSourcePreviews: vi.fn(), getAdminSources: vi.fn(), resyncSource: vi.fn(), cancelContentPass: vi.fn(),
}));
vi.mock("../api.js", async (importOriginal) => ({ ...(await importOriginal()), ...api }));
import { ModelsView } from "./models.js";

const ROLE = "image-captioner";
const MODEL = "vision-chat";
const capabilities = [
  { role: "image-embedder", title: "Image search", description: "Finds pictures by what they show.", icon: "image", section: "core" },
  { role: ROLE, title: "Image descriptions", description: "Describes pictures.", icon: "captions", section: "core" },
];
const overview = ({ assigned = false, allowRemote = true, captions = true } = {}) => ({
  capabilities: captions ? capabilities : capabilities.slice(0, 1),
  catalog: [], installed: [], presets: [],
  assignmentDisplays: assigned ? { [ROLE]: { providerId: "http", providerLabel: "HTTP", modelName: MODEL, available: true, configured: true } } : {},
  inference: {
    allowRemoteInference: allowRemote,
    backends: {
      home: { type: "http", url: "http://127.0.0.1:9001/v1", status: "ok", models: [MODEL] },
      cloud: { type: "http", url: "https://models.example.com/v1", status: "ok", models: [MODEL] },
    },
    assignments: { [ROLE]: assigned ? { kind: "http", backendKey: "home", model: MODEL, available: true } : { kind: "disabled", available: false } },
  },
});
const captions = (fields = {}) => ({
  state: "ready", model: `home/${MODEL}`, described: 1240, images: 1240, waiting: 0, failed: 0, describeExisting: true, ...fields,
});
const search = (fields = {}) => ({ state: "off", model: null, images: 1240, embedded: 0, failed: 0, bytes: 9_000_000, sources: [], ...fields });
const older = (fields = {}) => ({ sourceId: "example-mail:maya@example.com", narrow: true, state: "offered", seen: 0, added: 0, ...fields });

let host;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const button = (text, within = host) => [...within.querySelectorAll("button")].find((entry) => entry.textContent.trim() === text);
const click = async (text) => {
  expect(button(text), text).toBeTruthy();
  await act(async () => { button(text).dispatchEvent(new window.Event("click", { bubbles: false })); });
  await settle();
};
const dialog = () => [...host.querySelectorAll("[role=dialog]")].at(-1);
const open = async (section = ROLE) => {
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
const untick = () => act(async () => {
  const box = dialog().querySelector("input[type=checkbox]");
  box.checked = false;
  box.dispatchEvent(new window.Event("change", { bubbles: false }));
});

beforeEach(() => {
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = parsed.document.querySelector("#root");
  for (const mock of Object.values(api)) mock.mockReset().mockResolvedValue({});
  api.getModelsOverview.mockResolvedValue(overview());
  api.getCodexRuntimeUpdate.mockResolvedValue({ plan: { state: "up-to-date" } });
  api.getRecentModels.mockResolvedValue({ entries: [] });
  api.patchAdminConfig.mockResolvedValue({ ok: true });
  api.getImageSearch.mockResolvedValue(search());
  api.getImageCaptions.mockResolvedValue(captions({ state: "off", model: null, described: 0 }));
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

describe("Image descriptions on the Models tab", () => {
  it("says what they need, that AI writes them, and how many pictures are already here", async () => {
    await open();
    expect(host.textContent).toContain("It needs a chat model that can read pictures.");
    expect(host.textContent).toContain("Descriptions are written by AI and can be wrong.");
    expect(host.textContent).toContain("Your gateway already keeps 1,240 pictures.");
    expect(button("Describe all again")).toBeUndefined();
  });

  it("shows how far it is, on its page and on its card", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ state: "describing", described: 310, failed: 2 }));
    await open();
    expect(host.textContent).toContain("310 of 1,240 pictures described");
    expect(host.querySelector("[role=progressbar]").getAttribute("aria-valuenow")).toBe("312");
    expect(host.textContent).toContain("could not describe 2 pictures");
    await open("capability-grid-fallback");
    expect(host.querySelector(".models-overview").textContent).toContain("310 of 1,240 pictures described");
  });

  it("counts pictures the model had nothing to say about as done, and says how many", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ state: "describing", images: 10, described: 5, nothing: 3, failed: 1, waiting: 1 }));
    await open();
    expect(host.textContent).toContain("5 of 10 pictures described");
    expect(host.textContent).toContain("The model had nothing to say about 3 pictures.");
    expect(host.querySelector("[role=progressbar]").getAttribute("aria-valuenow")).toBe("9");
    await act(() => render(null, host));
    api.getImageCaptions.mockResolvedValue(captions({ images: 10, described: 7, nothing: 3 }));
    await open();
    expect(host.textContent).toContain("7 pictures described");
    expect(host.textContent).toContain("The model had nothing to say about 3 pictures.");
  });

  it("says that descriptions stay while every picture is described again", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ state: "describing", images: 10, described: 0, waiting: 10, again: 10 }));
    await open();
    expect(host.textContent).toContain("Describing again: 0 of 10 done");
    expect(host.textContent).toContain("Each picture keeps its earlier description until the new one is written.");
    expect(host.textContent).not.toContain("pictures described");
  });

  it("counts only the pictures it is asked for while existing ones are left out", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ state: "describing", described: 2, waiting: 2, describeExisting: false }));
    await open();
    expect(host.textContent).toContain("2 of 4 pictures described");
    expect(host.querySelector("[role=progressbar]").getAttribute("aria-valuemax")).toBe("4");
  });

  it("offers Anthropic's models, never the bundled ones, and asks before one is used", async () => {
    const data = overview();
    api.getModelsOverview.mockResolvedValue({
      ...data,
      catalog: [
        { kind: "gguf", id: "northstar-1b", name: "Northstar 1B", roles: ["agent"] },
        { kind: "anthropic-api", id: "anthropic/claude-example", apiModelId: "claude-example", name: "Claude Example", roles: ["agent"] },
      ],
      inference: { ...data.inference, backends: { ...data.inference.backends, anthropic: { type: "anthropic", status: "ok", hasApiKey: true } } },
    });
    await open();
    await click("Choose model");
    expect(dialog().textContent).not.toContain("Local");
    await act(async () => {
      [...dialog().querySelectorAll("button")].find((entry) => entry.textContent.includes("Anthropic")).dispatchEvent(new window.Event("click", { bubbles: false }));
    });
    await settle();
    await click("Use");
    expect(dialog().textContent).toContain("Send small copies of your pictures to Anthropic?");
    expect(dialog().textContent).toContain("Describe the 1,240 existing pictures too");
    expect(dialog().textContent).toContain("A paid service charges for every picture.");
    expect(api.patchAdminConfig).not.toHaveBeenCalled();
    await untick();
    await click("Send copies and use");
    expect(api.patchAdminConfig).toHaveBeenCalledExactlyOnceWith({
      inference: { assignments: { [ROLE]: "anthropic/claude-example" }, imageCaptions: { describeExisting: false } },
    });
  });

  it("says it cannot describe right now, what is described so far, and then why", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ state: "unavailable", described: 310, failed: 2, retriesFailed: true, reason: "The model is not answering." }));
    await open();
    expect([...host.querySelector(".image-search-status").children].map((line) => line.textContent)).toEqual([
      "Pictures can't be described right now. Your gateway will try again by itself.",
      "310 pictures described",
      "The model is not answering.",
    ]);
    expect(button("Describe all again")).toBeUndefined();
    expect(button("Try these again")).toBeUndefined();
  });

  it("promises no retry while the owner has to choose another model", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ state: "unavailable", described: 310, reason: "Unknown backend.", reasonCode: "service_removed" }));
    await open();
    expect([...host.querySelector(".image-search-status").children].map((line) => line.textContent)).toEqual([
      "Pictures can't be described right now.",
      "310 pictures described",
      "The service this used was removed. Choose another model.",
    ]);
  });

  it("says the earlier descriptions still serve when it stops in the middle of describing again", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ state: "unavailable", described: 0, waiting: 310, again: 310 }));
    await open();
    expect(host.querySelector(".image-search-status").textContent).toContain("Each picture keeps its earlier description until the new one is written.");
  });

  it.each([
    [{ failed: 3, retriesFailed: true }, true],
    [{ failed: 3 }, false],
    [{ failed: 0, retriesFailed: true }, false],
    [{ failed: 3, retriesFailed: true, state: "describing" }, false],
  ])("offers to retry only the failed pictures with %o: %s", async (fields, offered) => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions(fields));
    await open();
    expect(button("Try these again") !== undefined).toBe(offered);
    expect(button("Describe all again") !== undefined).toBe(fields.state !== "describing");
    if (!offered) return;
    await click("Try these again");
    expect(dialog()).toBeUndefined();
    expect(api.redescribeImages).toHaveBeenCalledExactlyOnceWith({ onlyFailed: true });
  });

  it("offers to describe all again only when there is a picture", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ images: 0, described: 0 }));
    await open();
    expect(button("Describe all again")).toBeUndefined();
  });

  it("says beside Disable what turning it off leaves", async () => {
    const kept = "If you turn this off, new pictures get no description. Descriptions already written stay.";
    await open();
    expect(host.textContent).not.toContain(kept);
    await act(() => render(null, host));
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions());
    await open();
    expect(host.querySelector(".cap-detail-actions").textContent).toContain(kept);
  });

  it("asks about the pictures already here before a model on this machine is used", async () => {
    await pick(`home/${MODEL}`);
    expect(dialog().textContent).toContain(`Use ${MODEL} for image descriptions?`);
    expect(dialog().textContent).toContain("A description of each picture is written and kept on this gateway.");
    expect(dialog().querySelector("input[type=checkbox]").hasAttribute("checked")).toBe(true);
    expect(dialog().textContent).not.toContain("paid service");
    expect(api.patchAdminConfig).not.toHaveBeenCalled();
    await click("Use this model");
    expect(api.patchAdminConfig).toHaveBeenCalledExactlyOnceWith({
      inference: { assignments: { [ROLE]: `home/${MODEL}` }, imageCaptions: { describeExisting: true } },
    });
  });

  it("names the sources the existing pictures come from", async () => {
    api.getImageCaptions.mockResolvedValue(captions({ state: "off", described: 0, sources: ["example-mail:maya@example.com", "example-mail:jamie@example.com"] }));
    await pick(`home/${MODEL}`);
    expect(dialog().textContent.match(/They come from [^.]*\./g)).toHaveLength(1);
  });

  it("describes only new pictures when the owner says so", async () => {
    await pick(`home/${MODEL}`);
    await untick();
    await click("Use this model");
    expect(api.patchAdminConfig.mock.calls[0][0].inference.imageCaptions).toEqual({ describeExisting: false });
  });

  it("asks nothing about existing pictures when there are none", async () => {
    api.getImageCaptions.mockResolvedValue(captions({ state: "off", images: 0, described: 0 }));
    await pick(`home/${MODEL}`);
    expect(dialog().querySelector("input[type=checkbox]")).toBeNull();
    await click("Use this model");
    expect(api.patchAdminConfig).toHaveBeenCalledExactlyOnceWith({ inference: { assignments: { [ROLE]: `home/${MODEL}` } } });
  });

  it.each([
    [`cloud/${MODEL}`, "models.example.com"],
    ["codex/vision", "OpenAI"],
    ["claude-code/vision", "Anthropic"],
    ["anthropic/vision", "Anthropic"],
  ])("names who receives the pictures with %s, also when cloud inference is already on", async (assignment, recipient) => {
    await pick(assignment);
    expect(dialog().textContent).toContain(`Send small copies of your pictures to ${recipient}`);
    expect(dialog().textContent).toContain("A description of each picture is written");
    expect(dialog().textContent.match(/A paid service charges for every picture\./g)).toHaveLength(1);
    await click("Cancel");
    expect(api.patchAdminConfig).not.toHaveBeenCalled();
  });

  it("turns cloud inference on with the same answer when it is off, and says so", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ allowRemote: false }));
    await pick(`cloud/${MODEL}`);
    expect(dialog().textContent).toContain("also turns on cloud inference");
    await click("Send copies and use");
    expect(api.patchAdminConfig.mock.calls[0][0].inference).toMatchObject({ allowRemoteInference: true, assignments: { [ROLE]: `cloud/${MODEL}` } });
  });

  it("shows why the gateway refused a model that cannot read pictures", async () => {
    api.patchAdminConfig.mockResolvedValue({ ok: false, body: { errors: [{ message: "vision-chat cannot read pictures." }] } });
    await pick(`home/${MODEL}`);
    await click("Use this model");
    expect(host.textContent).toContain("vision-chat cannot read pictures.");
  });

  it("describes everything again only after a confirmation", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions());
    await open();
    await click("Describe all again");
    expect(dialog().textContent).toContain("a paid service charges for every picture");
    expect(api.redescribeImages).not.toHaveBeenCalled();
    api.getImageCaptions.mockResolvedValue(captions({ state: "describing", described: 0, waiting: 1240 }));
    await click("Describe again");
    expect(api.redescribeImages).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("Started.");
  });

  it("stops saying it started once every picture is described", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions());
    await open();
    await click("Describe all again");
    await click("Describe again");
    expect(api.redescribeImages).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("1,240 pictures described");
    expect(host.textContent).not.toContain("Started.");
  });

  it("can include the existing pictures later", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions({ describeExisting: false, described: 3 }));
    await open();
    expect(host.textContent).toContain("Only pictures that arrived after you chose a model are described.");
    await click("Describe existing pictures too");
    expect(api.patchAdminConfig).toHaveBeenCalledExactlyOnceWith({ inference: { imageCaptions: { describeExisting: true } } });
  });

  it("keeps descriptions when it is turned off, and when small copies are deleted", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions());
    await open();
    await click("Disable");
    expect(dialog().textContent).toContain("Descriptions already written stay.");
    await act(() => render(null, host));
    api.getImageSearch.mockResolvedValue(search({ sources: [{ sourceId: "example-mail:maya@example.com", images: 40, bytes: 3_000_000 }] }));
    await open("image-embedder");
    await click("Delete copies");
    expect(dialog().textContent).toContain("Image descriptions already written stay.");
  });

  it("says nothing about descriptions on a gateway without them", async () => {
    api.getModelsOverview.mockResolvedValue(overview({ captions: false }));
    api.getImageSearch.mockResolvedValue(search({ sources: [{ sourceId: "example-mail:maya@example.com", images: 40, bytes: 3_000_000 }] }));
    await open("image-embedder");
    await click("Delete copies");
    expect(dialog().textContent).not.toContain("descriptions");
    expect(api.getImageCaptions).not.toHaveBeenCalled();
  });
});

/** Presses the button the owner sees with `text`, within one element. */
const press = async (text, within) => {
  await act(async () => { button(text, within).dispatchEvent(new window.Event("click")); });
  await settle();
};

describe.each([ROLE, "image-embedder"])("Older pictures on the page of %s", (role) => {
  const section = () => host.querySelector(".older-pictures");
  const rows = () => [...section().querySelectorAll("li")];
  const text = (element) => element.textContent.replace(/\s+/g, " ").trim();
  beforeEach(() => {
    api.getModelsOverview.mockResolvedValue(overview({ assigned: true }));
    api.getImageCaptions.mockResolvedValue(captions());
  });

  it("offers each source on its own, says what it means, and starts nothing by itself", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [
      older(),
      older({ sourceId: "example-files:maya", narrow: false, note: "whole-source" }),
      older({ sourceId: "example-chat:maya", note: "may-miss-expired" }),
    ] }));
    await open(role);
    expect(section().textContent).toContain("New pictures are included automatically. Pictures from before need to be fetched again from each source.");
    expect(section().textContent).toContain("Nothing is deleted. What can no longer be fetched keeps what Omnesis already read from it.");
    expect(section().textContent).toContain("Phone photos catch up by themselves once “Find photos by what they show” is on, on that phone.");
    const [mail, files, chat] = section().querySelectorAll("li");
    expect(mail.textContent).not.toContain("whole source");
    expect(files.textContent.match(/The whole source is read again\./g)).toHaveLength(1);
    expect(files.textContent).not.toContain("Nothing is deleted.");
    expect(chat.textContent).toContain("Pictures the service no longer keeps cannot be fetched.");
    expect(section().textContent).not.toMatch(/scratch/i);
    expect(api.resyncSource).not.toHaveBeenCalled();
    await press("Include older pictures", mail);
    expect(api.resyncSource).toHaveBeenCalledExactlyOnceWith("example-mail:maya@example.com", { mode: "in-place", content: "pictures" });
  });

  it("says that pictures inside a message can be missed", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ note: "may-miss-inline" })] }));
    await open(role);
    expect(section().textContent).toContain("Pictures placed inside the text of a message can be missed.");
  });

  it.each(["waiting", "running"])("offers no Stop for a whole source being read again (%s)", async (state) => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ state, narrow: false })] }));
    await open(role);
    expect(section().querySelector("li button")).toBeNull();
    expect(section().textContent).toContain("This source is read in one go and can't be stopped.");
    expect(section().querySelector(".source-filter-spinner")).not.toBeNull();
  });

  it("asks before a source is read whole for its pictures, naming the account", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ narrow: false, note: "whole-source" })] }));
    await open(role);
    await press("Include older pictures", section());
    expect(api.resyncSource).not.toHaveBeenCalled();
    expect(dialog().querySelector(".confirm-modal-title").textContent).toBe("Read all of Example Mail (maya@example.com) again?");
    expect(dialog().textContent).toContain("This can take long and cannot be stopped, only paused in Sources. Nothing is deleted.");
    await press("Cancel", dialog());
    expect(api.resyncSource).not.toHaveBeenCalled();
    await press("Include older pictures", section());
    await press("Read again", dialog());
    expect(api.resyncSource).toHaveBeenCalledExactlyOnceWith("example-mail:maya@example.com", { mode: "in-place", content: "pictures" });
  });

  it("says why one stopped early, and that the fetched pictures are kept", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ state: "failed", failed: 2, reason: "The mail server closed the connection." })] }));
    await open(role);
    expect(text(rows()[0])).toContain("It stopped before the end: The mail server closed the connection.");
    expect(text(rows()[0])).toContain("The pictures already fetched are kept.");
    expect(text(rows()[0])).toContain("2 pictures could not be fetched.");
    expect(text(rows()[0])).not.toContain("What it brought stays.");
  });

  it("keeps the line about phone photos when no source has older pictures", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [] }));
    await open(role);
    expect(section().querySelector("ul")).toBeNull();
    expect(section().textContent).toContain("Phone photos catch up by themselves");
  });

  it("follows a started one and stops it", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ state: "running", seen: 1200, added: 34 })] }));
    await open(role);
    expect(section().textContent).toContain("1,200 pictures checked, 34 added");
    await click("Stop");
    expect(api.cancelContentPass).toHaveBeenCalledExactlyOnceWith("example-mail:maya@example.com", "pictures");
  });

  it("moves the focus with the row, and says what a stopped one had added", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older()] }));
    await open(role);
    const focused = vi.fn();
    window.HTMLElement.prototype.focus = function focus() { focused(this.textContent.trim()); };
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ state: "running", seen: 5, added: 1 })] }));
    await press("Include older pictures", section());
    expect(focused).toHaveBeenLastCalledWith("Stop");
    // One more came in since the page last asked.
    api.getImageSearch.mockResolvedValueOnce(search({ olderPictures: [older({ state: "running", seen: 9, added: 2 })] }));
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older()] }));
    await press("Stop", section());
    expect(text(rows()[0])).toContain("Stopped. 2 pictures added.");
    expect(focused).toHaveBeenLastCalledWith("Include older pictures");
  });

  it("says when one waits, is done or stopped early", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [
      older({ state: "waiting" }), older({ sourceId: "example-files:maya", state: "done", added: 1 }), older({ sourceId: "example-chat:maya", state: "failed" }),
    ] }));
    await open(role);
    const [waiting, done, failed] = section().querySelectorAll("li");
    expect(waiting.textContent).toContain("Waiting to start");
    expect(done.textContent).toContain("Done. 1 picture added.");
    expect(done.querySelector("button")).toBeNull();
    expect(failed.textContent).toContain("It stopped before the end. What it brought stays.");
    expect(button("Try again", failed)).toBeTruthy();
  });

  it("says how many could not be read, and lets them be asked for again", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ state: "done", added: 33, failed: 17 })] }));
    await open(role);
    expect(section().textContent).toContain("Done. 33 pictures added.");
    expect(section().textContent).toContain("17 pictures could not be fetched.");
    await click("Try again");
    expect(api.resyncSource).toHaveBeenCalledOnce();
  });

  it("tells the ones that are gone from the ones worth another try", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [
      older({ state: "done", added: 33, failed: 17, gone: 16 }),
      older({ sourceId: "example-chat:maya", state: "done", added: 3, failed: 9, gone: 9, note: "may-miss-expired" }),
    ] }));
    await open(role);
    const [some, all] = rows();
    expect(text(some)).toContain("1 picture could not be fetched.");
    expect(text(some)).toContain("16 pictures are no longer available.");
    expect(button("Try again", some)).toBeTruthy();
    expect(text(all)).toContain("9 pictures are no longer available.");
    expect(text(all)).not.toContain("could not be fetched");
    expect(text(all)).not.toContain("the service no longer keeps");
    expect(all.querySelector("button")).toBeNull();
  });

  it("says who is sent the fetched pictures, each once", async () => {
    api.getImageSearch.mockResolvedValue(search({ state: "ready", remote: true, recipient: "models.example.com", olderPictures: [older()] }));
    api.getImageCaptions.mockResolvedValue(captions({ recipient: "OpenAI" }));
    await open(role);
    expect(section().textContent).toContain("Fetched pictures are sent to models.example.com and OpenAI, like new ones.");
    await act(() => render(null, host));
    api.getImageCaptions.mockResolvedValue(captions({ recipient: "models.example.com" }));
    await open(role);
    expect(section().textContent).toContain("Fetched pictures are sent to models.example.com, like new ones.");
    await act(() => render(null, host));
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ note: "may-miss-cloud-only" })] }));
    api.getImageCaptions.mockResolvedValue(captions());
    await open(role);
    expect(section().textContent).not.toContain("Fetched pictures are sent");
    expect(section().textContent).toContain("Files that are only in the cloud, not on the computer, can’t be fetched.");
  });

  it("says a paused source goes on later, and offers no stop for a source read as a whole", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [
      older({ state: "waiting", paused: true }), older({ sourceId: "example-files:maya", state: "running", narrow: false }),
    ] }));
    await open(role);
    const [paused, whole] = section().querySelectorAll("li");
    expect(paused.textContent).toContain("The source is paused. This continues when you resume it.");
    expect(paused.textContent).not.toContain("Waiting to start");
    expect(button("Stop", paused)).toBeTruthy();
    expect(whole.querySelector("button")).toBeNull();
  });

  it("shows a refusal and keeps the row", async () => {
    api.getImageSearch.mockResolvedValue(search({ olderPictures: [older({ sourceId: "example-chat:maya" }), older()] }));
    api.resyncSource.mockRejectedValue(new Error("offline"));
    await open(role);
    await press("Include older pictures", rows()[1]);
    expect(rows()[0].querySelector("[role=alert]")).toBeNull();
    expect(rows()[1].querySelector("[role=alert]").textContent).toContain("could not be started");
    expect(button("Include older pictures", rows()[1])).toBeTruthy();
  });

  it("is absent on a gateway that cannot do it", async () => {
    await open(role);
    expect(section()).toBeNull();
  });
});

describe("Older pictures while no model is chosen", () => {
  beforeEach(() => api.getImageSearch.mockResolvedValue(search({ olderPictures: [older()] })));

  it("are left off the page of image descriptions", async () => {
    await open(ROLE);
    expect(host.querySelector(".older-pictures")).toBeNull();
  });

  it("say on the page of image search that a model is still needed", async () => {
    await open("image-embedder");
    expect(host.querySelector(".older-pictures").textContent).toContain(
      "Fetching older pictures gives them a small copy. They become searchable or described once you choose a model.",
    );
    expect(host.querySelector(".older-pictures").textContent).not.toContain("included automatically");
  });
});
