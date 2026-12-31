// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { refusal } from "../../testing/library-stub.js";
import { credentialsAnswer, display, modelsAnswer, settingsTests } from "../../testing/settings.js";

const tests = settingsTests();
const PHOTOS = "photos:maya@example.com";

const state = (more: object = {}) => ({
  state: "ready",
  model: "studio/picture-embed",
  remote: false,
  images: 1240,
  embedded: 1240,
  failed: 0,
  bytes: 96_000_000,
  sources: [{ sourceId: PHOTOS, images: 1240, bytes: 96_000_000 }],
  ...more,
});
const off = state({ state: "off", model: null, images: 0, embedded: 0, bytes: 0, sources: [] });

function withImages(answer: object | (() => never), assigned = true, providers?: object[]) {
  const server = (url: string) => ({
    type: "http",
    url,
    status: "ready",
    models: ["picture-embed"],
    modelRoles: { "picture-embed": ["image-embedder"] },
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
            acme: { ...server("https://ai.example.com/v1"), preset: "acme" },
          },
          assignments: assigned
            ? { "image-embedder": { kind: "http", backendKey: "studio", model: "picture-embed" } }
            : {},
        },
        {
          capabilities: [
            {
              role: "image-embedder",
              title: "Image search",
              description: "Finds pictures.",
              providers,
            },
          ],
          assignmentDisplays: assigned
            ? { "image-embedder": display("http", "studio", "picture-embed") }
            : {},
        },
      ),
    )
    .on("GET", "/admin/model-credentials", credentialsAnswer())
    .on("GET", "/admin/image-search", answer)
    .on("PATCH", "/admin/config", {});
}

async function open() {
  const opened = await tests.open("ai");
  return { ...opened, page: () => opened.ui.act("model-capability-image-embedder") };
}

describe("image search", () => {
  it("says what a model adds and what it needs while there is none", async () => {
    withImages(off, false);
    const { ui, page } = await open();
    expect(ui.get("model-capability-image-embedder").props).toMatchObject({
      title: "Image search",
      value: "Not set up",
    });
    await page();
    const { message } = ui.get("image-search-state").props;
    expect(message).toContain("by what they show");
    expect(message).toContain("a server running a model that understands both pictures and words");
    expect(message).toContain("Text search works the same");
    expect(ui.find("image-search-reembed")).toBeUndefined();
    expect(ui.get("image-search-phones").props.text).toContain("Find photos by what they show");
  });

  it("shows how far it is, and that the previous model still answers", async () => {
    withImages(state({ state: "indexing", embedded: 310, failed: 2, servingPrevious: true }));
    const { ui, page } = await open();
    const progress = "Preparing for the new model: 310 of 1,240 pictures";
    expect(ui.get("model-capability-image-embedder").props.subtitle).toBe(progress);
    await page();
    expect(ui.get("image-search-state").props).toMatchObject({
      kind: "working",
      title: progress,
      message:
        "Search keeps using the previous model until then. The model could not read 2 pictures. They can still be found by their text.",
    });
    expect(ui.all().find(({ kind }) => kind === "progress")?.props.value).toBe(0.25);
  });

  it("gives the reason it can’t run", async () => {
    withImages(state({ state: "unavailable", reason: "The model server is not answering." }));
    const { ui, page } = await open();
    await page();
    expect(ui.get("image-search-state").props).toMatchObject({
      kind: "attention",
      message: "The model server is not answering.",
    });
  });

  it("says a reason the library names in its own words", async () => {
    withImages(
      state({
        state: "unavailable",
        reason: 'Unknown backend "acme" in assignment "acme/acme-large"',
        reasonCode: "service_removed",
      }),
    );
    const { ui, page } = await open();
    await page();
    expect(ui.get("image-search-state").props.message).toBe(
      "The service this used was removed. Choose another model.",
    );
  });

  it("follows the work more closely while it runs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    withImages(state({ state: "indexing", embedded: 1 }));
    await tests.open("ai");
    const reads = () => tests.library.to("GET", "/admin/image-search").length;
    await vi.advanceTimersByTimeAsync(5000);
    const working = reads();
    expect(working).toBeGreaterThan(1);
    tests.library.on("GET", "/admin/image-search", state());
    await vi.advanceTimersByTimeAsync(5000);
    const ready = reads();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads()).toBe(ready);
  });

  it("deletes the copies of one source once the owner agrees", async () => {
    withImages(state());
    tests.library.on("DELETE", "/documents/previews", { deleted: 1240 });
    const { ui, page } = await open();
    await page();
    await ui.act(`image-copies-delete-${PHOTOS}`);
    expect(ui.get("image-copies-delete-confirm").props.message).toContain(
      "New pictures still get copies while “Keep small image copies” is on.",
    );
    await ui.act("image-copies-delete-confirm", "choose", "cancel");
    expect(tests.library.to("DELETE", "/documents/previews")).toEqual([]);
    await ui.act(`image-copies-delete-${PHOTOS}`);
    await ui.act("image-copies-delete-confirm", "choose", "confirm");
    expect(tests.library.to("DELETE", "/documents/previews")[0]!.query.get("sourceId")).toBe(
      PHOTOS,
    );
  });

  it("reads everything again once the owner agrees, and says when that fails", async () => {
    withImages(state());
    tests.library.on("POST", "/admin/image-search/reembed", () => {
      throw refusal(500);
    });
    const { ui, page } = await open();
    await page();
    expect(ui.get("image-search-reembed").props.title).toMatch(/^Read all pictures again$/i);
    await ui.act("image-search-reembed");
    expect(ui.get("image-search-reembed-confirm").props.message).not.toContain("paid service");
    expect(tests.library.to("POST", "/admin/image-search/reembed")).toEqual([]);
    await ui.act("image-search-reembed-confirm", "choose", "confirm");
    expect(ui.get("image-search-problem").props.kind).toBe("failed");
  });

  it("says that a service receives the small copies before it is used", async () => {
    withImages(off, false);
    const { ui, page } = await open();
    await page();
    await ui.act("model-backend-image-embedder", "change", "acme");
    await ui.act("model-choice-image-embedder-acme/picture-embed");
    const { title, message } = ui.get("model-role-confirm-image-embedder").props;
    expect(title).toBe("Send small copies of your pictures to ai.example.com?");
    expect(message).toContain(
      "ai.example.com will receive the small copy of every picture Omnesis keeps, including phone photos, pictures from messages, email and files, and web page screenshots, and the words you search for. Originals are not sent. A paid service charges for every picture.",
    );
    expect(ui.get("model-role-confirm-image-embedder").props.actions).toContainEqual(
      expect.objectContaining({ title: expect.stringMatching(/^Send copies and use$/i) }),
    );
    expect(tests.library.to("PATCH", "/admin/config")).toEqual([]);
    await ui.act("model-role-confirm-image-embedder", "choose", "confirm");
    expect(tests.library.to("PATCH", "/admin/config")[0]!.body).toEqual({
      inference: {
        allowRemoteInference: true,
        assignments: { "image-embedder": "acme/picture-embed" },
      },
    });
  });

  it("uses a model on the library’s own computer without a question", async () => {
    withImages(off, false);
    const { ui, page } = await open();
    await page();
    await ui.act("model-backend-image-embedder", "change", "studio");
    await ui.act("model-choice-image-embedder-studio/picture-embed");
    expect(tests.library.to("PATCH", "/admin/config")).toHaveLength(1);
  });

  it("offers only the services made for it, and starts the owner's own server filled in", async () => {
    withImages(off, false, [
      { id: "vllm", name: "vLLM", kind: "local", defaultUrl: "http://localhost:8004" },
      { id: "voyage", name: "Voyage", kind: "cloud", defaultUrl: "https://api.voyageai.com" },
    ]);
    const { app, ui, page } = await open();
    await page();
    expect(ui.get("model-service-image-embedder-preset-vllm").props.title).toBe(
      "Your own server (vLLM)",
    );
    expect(ui.get("model-connect-image-embedder").props.title).toBe("Other server");
    await ui.act("model-service-image-embedder-preset-voyage");
    expect(ui.find("model-credential-voyage-apiKey")).toBeDefined();
    app.nav.back();
    await ui.settle();
    await ui.act("model-service-image-embedder-preset-vllm");
    expect(ui.get("server-address").props.value).toBe("http://localhost:8004");
  });

  it("names who receives the copies while a remote model reads them", async () => {
    withImages(state({ remote: true, recipient: "ai.example.com" }));
    const { ui, page } = await open();
    await page();
    expect(ui.get("image-search-state").props.message).toBe(
      "Your library sends the small copies to ai.example.com, which runs studio/picture-embed.",
    );
    expect(ui.get("model-current-image-embedder").props).toMatchObject({
      title: "Using picture-embed · studio",
      message: "It runs on your library’s computer.",
    });
    await ui.act("image-search-reembed");
    expect(ui.get("image-search-reembed-confirm").props.message).toContain(
      "A paid service charges for every picture.",
    );
  });

  it("fetches older pictures one source at a time, and stops when asked", async () => {
    const MAIL = "mail:maya@example.com";
    const older = (sourceId: string, more: object) => ({
      ...{ sourceId, narrow: true, state: "offered", seen: 0, added: 0 },
      ...more,
    });
    const passes = (...olderPictures: object[]) => state({ olderPictures });
    withImages(passes(older(PHOTOS, {}), older(MAIL, { note: "may-miss-expired" })));
    const resync = `/admin/sources/${PHOTOS}/resync`;
    const cancel = `/admin/sources/${PHOTOS}/content-passes/pictures/cancel`;
    const running = older(PHOTOS, { state: "running", seen: 1200, added: 1 });
    tests.library.on("POST", resync, () => {
      tests.library.on("GET", "/admin/image-search", passes(running));
    });
    tests.library.on("POST", cancel, () => {
      tests.library.on("GET", "/admin/image-search", passes(older(PHOTOS, { state: "failed" })));
    });
    const { ui, page } = await open();
    await page();
    expect(ui.get("older-pictures").props.description).toMatch(
      /^New pictures are included automatically\..*Nothing is deleted\./,
    );
    expect(ui.get(`older-pictures-row-${MAIL}`).props.subtitle).toBe(
      "Pictures the service no longer keeps cannot be fetched.",
    );
    expect(ui.find("image-search-phones")).toBeUndefined();
    expect(ui.get("older-pictures-phones").props.text).toContain("catch up by themselves");
    // Opening the page starts nothing.
    expect(tests.library.to("POST", resync)).toEqual([]);

    await ui.act(`older-pictures-start-${PHOTOS}`);
    expect(tests.library.to("POST", resync).map(({ body }) => body)).toEqual([
      { mode: "in-place", content: "pictures" },
    ]);
    expect(ui.get(`older-pictures-row-${PHOTOS}`).props).toMatchObject({
      subtitle: "1,200 pictures checked, 1 added",
      status: { kind: "working" },
    });
    await ui.act(`older-pictures-stop-${PHOTOS}`);
    expect(tests.library.to("POST", cancel)).toHaveLength(1);
    expect(ui.get(`older-pictures-start-${PHOTOS}`).props.title).toMatch(/^Try again$/i);
  });

  it("says what a source could not read, what waits, and what cannot be stopped", async () => {
    const at = (id: string, more: object) => ({ sourceId: `mail:${id}@example.com`, ...more });
    withImages(
      state({
        olderPictures: [
          at("whole", { state: "offered", narrow: false }),
          at("reading", { state: "running", narrow: false }),
          at("paused", { state: "waiting", paused: true }),
          at("unread", { state: "done", added: 33, failed: 17 }),
          at("finished", { state: "done", added: 1 }),
        ],
      }),
    );
    const { ui, page } = await open();
    await page();
    const row = (id: string) => `mail:${id}@example.com`;
    const subtitle = (id: string) => ui.get(`older-pictures-row-${row(id)}`).props.subtitle;
    expect(subtitle("whole")).toBe("The whole source is read again.");
    expect(subtitle("reading")).toContain("This source is read in one go and can’t be stopped.");
    expect(ui.get(`older-pictures-row-${row("reading")}`).props.status).toEqual({
      kind: "working",
    });
    expect(ui.get(`older-pictures-row-${row("paused")}`).props.status).toBeUndefined();
    expect(ui.find(`older-pictures-stop-${row("reading")}`)).toBeUndefined();
    expect(subtitle("paused")).toBe("The source is paused. This continues when you resume it.");
    expect(subtitle("unread")).toBe("Done. 33 pictures added.\n17 pictures could not be fetched.");
    expect(ui.get(`older-pictures-start-${row("unread")}`).props.title).toMatch(/^Try again$/i);
    expect(ui.find(`older-pictures-start-${row("finished")}`)).toBeUndefined();
  });

  it("tells what is gone for good from what can be tried again", async () => {
    const at = (id: string, more: object) => ({ sourceId: `mail:${id}@example.com`, ...more });
    withImages(
      state({
        olderPictures: [
          at("some", {
            state: "done",
            added: 33,
            failed: 17,
            gone: 5,
            note: "may-miss-cloud-only",
          }),
          at("all", { state: "done", added: 2, failed: 1, gone: 1, note: "may-miss-cloud-only" }),
          at("stopped", { state: "failed", failed: 3, gone: 3 }),
        ],
      }),
    );
    const { ui, page } = await open();
    await page();
    const row = (id: string) => ui.get(`older-pictures-row-mail:${id}@example.com`).props.subtitle;
    const start = (id: string) => ui.find(`older-pictures-start-mail:${id}@example.com`);
    const cloud = "Files that are only in the cloud, not on the computer, can’t be fetched.";
    expect(row("some")).toBe(
      `Done. 33 pictures added.\n12 pictures could not be fetched.\n5 pictures are no longer available.\n${cloud}`,
    );
    expect(start("some")).toBeDefined();
    expect(row("all")).toBe("Done. 2 pictures added.\n1 picture is no longer available.");
    expect(start("all")).toBeUndefined();
    expect(row("stopped")).toBe(
      "It stopped before the end. What it brought stays.\n3 pictures are no longer available.",
    );
    expect(start("stopped")).toBeDefined();
  });

  it.each([
    ["ai.example.com", "ai.example.com", "ai.example.com"],
    ["ai.example.com", "Anthropic", "ai.example.com and Anthropic"],
    [undefined, "Anthropic", "Anthropic"],
  ])("says who receives fetched pictures (%s, %s)", async (search, describing, recipient) => {
    withImages(
      state({ recipient: search, olderPictures: [{ sourceId: PHOTOS, state: "offered" }] }),
    );
    tests.library.on("GET", "/admin/image-captions", { state: "ready", recipient: describing });
    const { ui, page } = await open();
    await page();
    expect(ui.get("older-pictures").props.description).toContain(
      ` Fetched pictures are sent to ${recipient}, like new ones.`,
    );
  });

  it("names no one while the models are on the library’s own computer or off", async () => {
    withImages(state({ olderPictures: [{ sourceId: PHOTOS, state: "offered" }] }));
    tests.library.on("GET", "/admin/image-captions", { state: "off", recipient: "Anthropic" });
    const { ui, page } = await open();
    await page();
    expect(ui.get("older-pictures").props.description).not.toContain("sent to");
  });

  it("offers no Stop for a whole source being read again, and says what can be missed", async () => {
    const MAIL = "mail:maya@example.com";
    withImages(
      state({
        olderPictures: [
          { sourceId: PHOTOS, state: "running", narrow: false },
          { sourceId: MAIL, state: "offered", narrow: true, note: "may-miss-inline" },
        ],
      }),
    );
    const { ui, page } = await open();
    await page();
    expect(ui.find(`older-pictures-stop-${PHOTOS}`)).toBeUndefined();
    expect(ui.get(`older-pictures-row-${PHOTOS}`).props.subtitle).toContain("can’t be stopped");
    expect(ui.get(`older-pictures-row-${MAIL}`).props.subtitle).toBe(
      "Pictures placed inside the text of a message can be missed.",
    );
  });

  it("says when older pictures could not be started", async () => {
    withImages(state({ olderPictures: [{ sourceId: PHOTOS, state: "offered" }] }));
    tests.library.on("POST", `/admin/sources/${PHOTOS}/resync`, () => {
      throw refusal(500);
    });
    const { ui, page } = await open();
    await page();
    await ui.act(`older-pictures-start-${PHOTOS}`);
    expect(ui.get(`older-pictures-row-${PHOTOS}`).props.subtitle).toBe(
      "This could not be started. Try again.",
    );
    // The next try starts clean.
    tests.library.on("POST", `/admin/sources/${PHOTOS}/resync`, {});
    await ui.act(`older-pictures-start-${PHOTOS}`);
    expect(ui.get(`older-pictures-row-${PHOTOS}`).props.subtitle).toBeUndefined();
  });

  it("asks before it reads a whole source for its pictures", async () => {
    const MAIL = "mail:maya@example.com";
    withImages(state({ olderPictures: [{ sourceId: MAIL, state: "offered", narrow: false }] }));
    tests.library.on("GET", "/admin/sources", {
      items: [
        {
          id: MAIL,
          type: "mail",
          accountId: "maya@example.com",
          enabled: true,
          deviceId: "device-1",
        },
      ],
    });
    const resync = `/admin/sources/${MAIL}/resync`;
    tests.library.on("POST", resync, {});
    const { ui, page } = await open();
    await page();
    await ui.act(`older-pictures-start-${MAIL}`);
    const { title, message } = ui.get("older-pictures-whole-confirm").props;
    expect(title).toMatch(/^Read all of .+ \(maya@example\.com\) again\?$/);
    expect(message).toBe(
      "This can take long and cannot be stopped, only paused in Sources. Nothing is deleted.",
    );
    await ui.act("older-pictures-whole-confirm", "choose", "cancel");
    expect(tests.library.to("POST", resync)).toEqual([]);
    await ui.act(`older-pictures-start-${MAIL}`);
    await ui.act("older-pictures-whole-confirm", "choose", "confirm");
    expect(tests.library.to("POST", resync)).toHaveLength(1);
  });

  it("says why a source stopped early, where the library knows", async () => {
    const MAIL = "mail:maya@example.com";
    withImages(
      state({
        olderPictures: [
          { sourceId: PHOTOS, state: "failed", narrow: true },
          { sourceId: MAIL, state: "failed", narrow: true, reason: "The folder is locked." },
        ],
      }),
    );
    const { ui, page } = await open();
    await page();
    expect(ui.get(`older-pictures-row-${PHOTOS}`).props.subtitle).toBe(
      "It stopped before the end. What it brought stays.",
    );
    expect(ui.get(`older-pictures-row-${MAIL}`).props.subtitle).toBe(
      "It stopped before the end: The folder is locked.\nThe pictures already fetched are kept.",
    );
  });

  it("says what fetching older pictures is good for while no model reads them", async () => {
    withImages({ ...off, olderPictures: [{ sourceId: PHOTOS, state: "offered" }] }, false);
    const { ui, page } = await open();
    await page();
    expect(ui.get("older-pictures").props.description).toContain(
      "They become searchable or described once you choose a model.",
    );
  });

  it.each([false, undefined])("is never asked about while it is off (%s)", async (on) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    withImages(state());
    tests.library.imageUnderstanding = on;
    await tests.open("ai");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tests.library.to("GET", "/admin/image-search")).toEqual([]);
    expect(tests.library.to("GET", "/admin/image-captions")).toEqual([]);
  });

  it("appears and goes as the owner turns it on and off", async () => {
    withImages(state());
    tests.library.imageUnderstanding = false;
    const listed = modelsAnswer();
    const { library } = tests;
    library.on("GET", "/admin/models", () =>
      library.imageUnderstanding
        ? modelsAnswer(
            {},
            { capabilities: [{ role: "image-embedder", title: "Image search", description: "x" }] },
          )
        : listed,
    );
    const { app, ui } = await tests.open("ai");
    expect(ui.find("model-capability-image-embedder")).toBeUndefined();
    await library.switchImageUnderstanding(app, true);
    await ui.settle();
    expect(ui.find("model-capability-image-embedder")).toBeDefined();
    await library.switchImageUnderstanding(app, false);
    await ui.settle();
    expect(ui.find("model-capability-image-embedder")).toBeUndefined();
  });

  it("names the owner’s server beside a model only while it is on", async () => {
    withImages(state());
    tests.library.imageUnderstanding = false;
    const { app, ui, page } = await open();
    await page();
    const message = () => ui.get("model-current-image-embedder").props.message;
    expect(message()).toBeUndefined();
    await tests.library.switchImageUnderstanding(app, true);
    await ui.settle();
    expect(message()).toBe("It runs on your library’s computer.");
  });
});
