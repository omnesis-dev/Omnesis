// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { refusal } from "../../testing/library-stub.js";
import { credentialsAnswer, display, modelsAnswer, settingsTests } from "../../testing/settings.js";

const tests = settingsTests();
const ROLE = "image-captioner";
const STATUS = "/admin/image-captions";

const state = (more: object = {}) => ({
  state: "ready",
  model: "studio/see",
  images: 1240,
  described: 1240,
  describeExisting: true,
  waiting: 0,
  failed: 0,
  ...more,
});
const off = state({ state: "off", model: null, described: 0 });

async function open(answer: object, assigned = true) {
  const server = (url: string) => ({
    type: "http",
    url,
    status: "ready",
    models: ["see"],
    modelRoles: { see: [ROLE] },
  });
  tests.library.imageUnderstanding = true;
  tests.library
    .on(
      "GET",
      "/admin/models",
      modelsAnswer(
        {
          backends: {
            studio: server("http://127.0.0.1:9001/v1"),
            anthropic: { type: "anthropic", status: "ok", hasApiKey: true },
            acme: { ...server("https://ai.example.com/v1"), preset: "acme" },
          },
          assignments: assigned
            ? { [ROLE]: { kind: "http", backendKey: "studio", model: "see" } }
            : {},
        },
        {
          capabilities: [
            { role: ROLE, title: "Image descriptions", description: "Describes. At length." },
            { role: "image-embedder", title: "Image search", description: "Finds pictures." },
          ],
          catalog: [
            { kind: "gguf", id: "northstar-1b", name: "Northstar 1B", roles: ["agent"] },
            {
              kind: "anthropic-api",
              id: "anthropic/claude-example",
              name: "Claude Example",
              roles: ["agent"],
            },
          ],
          assignmentDisplays: assigned ? { [ROLE]: display("http", "studio", "see") } : {},
        },
      ),
    )
    .on("GET", "/admin/model-credentials", credentialsAnswer())
    .on("GET", STATUS, answer)
    .on("PATCH", "/admin/config", {});
  const opened = await tests.open("ai");
  return { ...opened, page: () => opened.ui.act(`model-capability-${ROLE}`) };
}
const saved = () => tests.library.to("PATCH", "/admin/config").map(({ body }) => body);

describe("image descriptions", () => {
  it("say what turning them on does, and how many pictures there are", async () => {
    const { ui, page } = await open(off, false);
    expect(ui.get(`model-capability-${ROLE}`).props).toMatchObject({
      title: "Image descriptions",
      value: "Not set up",
    });
    await page();
    expect(ui.get("image-descriptions-state").props.kind).toBe("off");
    expect(ui.text()).toContain("Descriptions are written by AI and can be wrong.");
    expect(ui.get("image-descriptions-existing").props.text).toContain("1,240 pictures");
  });

  it("ask before a model is used, and describe existing pictures unless told not to", async () => {
    const { ui, page } = await open(off, false);
    await page();
    await ui.act(`model-backend-${ROLE}`, "change", "studio");
    await ui.act(`model-choice-${ROLE}-studio/see`);
    expect(ui.get("image-descriptions-confirm").props.title).toBe(
      "Use see for image descriptions?",
    );
    expect(ui.get("image-descriptions-describe-existing").props).toMatchObject({
      title: "Describe the 1,240 existing pictures too",
      subtitle: "Without this, only new pictures are described.",
      value: true,
    });
    expect(ui.text()).not.toContain("A paid service charges");
    await ui.act("image-descriptions-cancel");
    expect(saved()).toEqual([]);

    await ui.act(`model-choice-${ROLE}-studio/see`);
    await ui.act("image-descriptions-describe-existing", "change", false);
    await ui.act("image-descriptions-use");
    expect(saved()).toEqual([
      {
        inference: {
          imageCaptions: { describeExisting: false },
          assignments: { [ROLE]: "studio/see" },
        },
      },
    ]);
  });

  it("say where the existing pictures come from, each source once, when the library knows", async () => {
    tests.library.on("GET", "/portal/source-meta.json", {
      photos: { label: "Photos" },
      mail: { label: "Mail" },
    });
    const { ui, page } = await open(
      { ...off, sources: ["photos:a@example.com", "photos:b@example.com", "mail:a@example.com"] },
      false,
    );
    await page();
    await ui.act(`model-backend-${ROLE}`, "change", "studio");
    await ui.act(`model-choice-${ROLE}-studio/see`);
    expect(ui.get("image-descriptions-describe-existing").props.subtitle).toBe(
      "They come from Photos and Mail.\nWithout this, only new pictures are described.",
    );
  });

  it("name who receives the pictures before a service is used", async () => {
    const { ui, page } = await open({ ...off, images: 0 }, false);
    await page();
    await ui.act(`model-backend-${ROLE}`, "change", "acme");
    await ui.act(`model-choice-${ROLE}-acme/see`);
    expect(ui.get("image-descriptions-confirm").props.title).toBe(
      "Send small copies of your pictures to ai.example.com?",
    );
    expect(ui.text()).toContain("Originals are not sent.");
    expect(ui.text()).toContain("A paid service charges for every picture.");
    expect(ui.text()).toContain("A description of each picture is written");
    expect(ui.find("image-descriptions-describe-existing")).toBeUndefined();
    await ui.act("image-descriptions-use");
    expect(saved()).toEqual([
      { inference: { allowRemoteInference: true, assignments: { [ROLE]: "acme/see" } } },
    ]);
  });

  it("say so when a model can’t read pictures", async () => {
    const { ui, page } = await open(off, false);
    tests.library.on("PATCH", "/admin/config", () => {
      throw refusal(400);
    });
    await page();
    await ui.act(`model-backend-${ROLE}`, "change", "studio");
    await ui.act(`model-choice-${ROLE}-studio/see`);
    await ui.act("image-descriptions-use");
    expect(ui.get("settings-problem").props.title).toBe(
      "see can’t describe pictures. Choose another model.",
    );
  });

  it("show how far they are", async () => {
    const { ui, page } = await open(
      state({ state: "describing", described: 310, nothing: 308, failed: 2 }),
    );
    const progress = "310 of 1,240 pictures described";
    expect(ui.get(`model-capability-${ROLE}`).props.subtitle).toBe(progress);
    await page();
    const { props } = ui.get("image-descriptions-state");
    expect(props).toMatchObject({ kind: "working", title: progress });
    expect(props.message).toContain("The model could not describe 2 pictures.");
    expect(ui.all().find(({ kind }) => kind === "progress")?.props.value).toBe(0.5);
  });

  it("end also when the model had nothing to say about some pictures", async () => {
    const { ui, page } = await open(
      state({ state: "describing", images: 10, described: 5, nothing: 3, failed: 1, waiting: 1 }),
    );
    await page();
    const { props } = ui.get("image-descriptions-state");
    expect(props.title).toBe("5 of 10 pictures described");
    expect(props.message).toContain("The model had nothing to say about 3 pictures.");
    expect(ui.all().find(({ kind }) => kind === "progress")?.props.value).toBe(0.9);
  });

  it("say that descriptions stay while every picture is described again", async () => {
    const { ui, page } = await open(
      state({ state: "describing", images: 10, described: 4, waiting: 6, again: 6 }),
    );
    await page();
    const { props } = ui.get("image-descriptions-state");
    expect(props.title).toBe("Describing again: 4 of 10 done");
    expect(props.message).toContain("Each picture keeps its earlier description");
  });

  it("count only the pictures asked for while existing ones are left out", async () => {
    const { ui, page } = await open(
      state({ state: "describing", described: 2, waiting: 2, describeExisting: false }),
    );
    await page();
    expect(ui.get("image-descriptions-state").props.title).toBe("2 of 4 pictures described");
  });

  it("can be written by Claude, never by a private model, once the owner agrees", async () => {
    const { ui, page } = await open(off, false);
    await page();
    const offered = ui.get(`model-backend-${ROLE}`).props.options as { value: string }[];
    expect(offered.map(({ value }) => value)).not.toContain("local");
    await ui.act(`model-backend-${ROLE}`, "change", "anthropic");
    await ui.act(`model-choice-${ROLE}-anthropic/anthropic/claude-example`);
    expect(ui.get("image-descriptions-confirm").props.title).toBe(
      "Send small copies of your pictures to Anthropic?",
    );
    expect(ui.get("image-descriptions-describe-existing").props.value).toBe(true);
    expect(saved()).toEqual([]);
    await ui.act("image-descriptions-use");
    expect(saved()).toEqual([
      {
        inference: {
          allowRemoteInference: true,
          imageCaptions: { describeExisting: true },
          assignments: { [ROLE]: "anthropic/claude-example" },
        },
      },
    ]);
    expect(tests.library.to("POST", "/admin/models/activate")).toEqual([]);
  });

  it("are written again only once the owner agrees", async () => {
    const path = `${STATUS}/redescribe`;
    tests.library.on("POST", path, {});
    const { ui, page } = await open(state());
    await page();
    await ui.act("image-descriptions-again");
    expect(ui.get("image-descriptions-again-confirm").props.message).toContain(
      "a paid service charges for every picture",
    );
    await ui.act("image-descriptions-again-confirm", "choose", "cancel");
    expect(tests.library.to("POST", path)).toEqual([]);
    await ui.act("image-descriptions-again");
    await ui.act("image-descriptions-again-confirm", "choose", "confirm");
    expect(tests.library.to("POST", path)).toHaveLength(1);
  });

  it("can include the pictures left out at first", async () => {
    const { ui, page } = await open(state({ describeExisting: false }));
    await page();
    await ui.act("image-descriptions-include-existing");
    expect(saved()).toEqual([{ inference: { imageCaptions: { describeExisting: true } } }]);
  });

  it("give the reason they can’t be written", async () => {
    const { ui, page } = await open(
      state({ state: "unavailable", described: 12, again: 3, reason: "No answer." }),
    );
    await page();
    expect(ui.get("image-descriptions-state").props).toMatchObject({
      kind: "attention",
      title: "Pictures can’t be described right now",
      message:
        "Your library will try again by itself. 12 pictures described. Each picture keeps its earlier description until the new one is written.",
    });
    expect(ui.get("image-descriptions-reason").props.text).toBe("No answer.");
    expect(ui.find("image-descriptions-again")).toBeUndefined();
  });

  it("say a reason the library names in its own words", async () => {
    const reason = 'Unknown backend "acme" in assignment "acme/acme-large"';
    const { ui, page } = await open(
      state({ state: "unavailable", reason, reasonCode: "service_removed" }),
    );
    await page();
    expect(ui.get("image-descriptions-state").props.message).toMatch(
      /^The service this used was removed\. Choose another model\./,
    );
    expect(ui.find("image-descriptions-reason")).toBeUndefined();
    expect(ui.text()).not.toContain("try again by itself");
  });

  it("try the failed pictures again without a question, where the library can", async () => {
    const path = `${STATUS}/redescribe`;
    const failed = state({ described: 1238, failed: 2, retriesFailed: true });
    tests.library.on("POST", path, {});
    const { ui, page } = await open(failed);
    await page();
    await ui.act("image-descriptions-retry-failed");
    const [request, ...more] = tests.library.to("POST", path);
    expect(request!.query.get("only")).toBe("failed");
    expect(more).toEqual([]);
  });

  it.each([
    ["the library cannot do it alone", { failed: 2 }],
    ["nothing failed", { retriesFailed: true }],
    ["it still describes", { state: "describing", failed: 2, retriesFailed: true }],
  ])("offer no retry of failed pictures when %s", async (_when, more) => {
    const { ui, page } = await open(state(more));
    await page();
    expect(ui.find("image-descriptions-retry-failed")).toBeUndefined();
    expect(ui.find("image-descriptions-again") !== undefined).toBe(!("state" in more));
  });

  it("offer older pictures here too, and outlive the copies they came from", async () => {
    const PHOTOS = "photos:maya@example.com";
    tests.library.on("GET", "/admin/image-search", {
      state: "ready",
      images: 2,
      embedded: 2,
      sources: [{ sourceId: PHOTOS, images: 2, bytes: 900 }],
      olderPictures: [{ sourceId: PHOTOS, state: "offered" }],
    });
    const { app, ui, page } = await open(state({ recipient: "ai.example.com" }));
    await page();
    expect(ui.find(`older-pictures-start-${PHOTOS}`)).toBeDefined();
    expect(ui.get("older-pictures").props.description).toContain(
      "Fetched pictures are sent to ai.example.com, like new ones.",
    );
    expect(ui.get("model-choice-image-captioner-none").props.subtitle).toBe(
      "If you turn this off, new pictures get no description. Descriptions already written stay.",
    );
    app.nav.back();
    await ui.settle();
    await ui.act("model-capability-image-embedder");
    await ui.act(`image-copies-delete-${PHOTOS}`);
    expect(ui.get("image-copies-delete-confirm").props.message).toContain(
      "Image descriptions already written stay.",
    );
  });

  it("are counted again as soon as older pictures arrive", async () => {
    const PHOTOS = "photos:maya@example.com";
    const search = (images: number, passState: string) => ({
      state: "off",
      images,
      sources: [],
      olderPictures: [{ sourceId: PHOTOS, narrow: true, state: passState }],
    });
    tests.library
      .on("GET", "/admin/image-search", search(1240, "offered"))
      .on("POST", `/admin/sources/${PHOTOS}/resync`, {});
    const { ui, page } = await open(state());
    await page();
    tests.library
      .on("GET", "/admin/image-search", search(1241, "running"))
      .on("GET", STATUS, state({ state: "describing", images: 1241, waiting: 1 }));
    await ui.act(`older-pictures-start-${PHOTOS}`);
    await ui.settle();
    expect(ui.get("image-descriptions-state").props.title).toBe(
      "1,240 of 1,241 pictures described",
    );
  });

  it("leave older pictures out until a model describes them", async () => {
    tests.library.on("GET", "/admin/image-search", {
      state: "ready",
      olderPictures: [{ sourceId: "photos:maya@example.com", state: "offered" }],
    });
    const { ui, page } = await open(off, false);
    await page();
    expect(ui.find("older-pictures")).toBeUndefined();
  });
});
