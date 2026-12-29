// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Image Understanding experiment, switched on and off on a running
 * gateway. While it is off the gateway says and does nothing about pictures:
 * no route, setting, model role, search option or copy of a photo. Switching
 * it on needs no restart, and switching it off hides everything without
 * deleting it, so that switching it on again asks no model a second time.
 */

import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import {
  PictureLibrary,
  WAIT,
  sceneName,
  startScriptedVision,
  type ScriptedVision,
} from "./scripted-vision.js";

/** Words the scripted model's description of every picture has and nothing else does. */
const DESCRIBED = "turquoise card";

let harness: MultiCollectorHarness;
let library: PictureLibrary;
let vision: ScriptedVision;

interface Hit {
  documentId: string;
  title: string;
  preview?: unknown;
  snippet?: string;
}

const search = async (text: string, extra: Record<string, unknown> = {}) =>
  (await library.owner<{ results: Hit[] }>("POST", "/search", { text, limit: 10, ...extra }))
    .results;

const refusal = async (request: Promise<unknown>) =>
  request.then(
    () => "accepted",
    (error: unknown) => String(error),
  );

/** Everything a client reads to learn what this gateway offers, as one text. */
const offered = async () => {
  const [status, config, models] = await Promise.all([
    library.owner<Record<string, unknown>>("GET", "/status"),
    library.owner<Record<string, unknown>>("GET", "/admin/config/schema"),
    library.owner<Record<string, unknown>>("GET", "/admin/models"),
  ]);
  const { lab, ...rest } = status;
  return { lab: lab as Record<string, boolean>, text: JSON.stringify([rest, config, models]) };
};

const expectNothingOfPictures = async () => {
  const { lab, text } = await offered();
  expect(lab.imageUnderstanding).toBe(false);
  // Each mention with what is around it, so that a failure says where it is.
  const mentions =
    /.{0,160}(image-embedder|image-captioner|imageSearch|imageCaptions|imagesOnly|search\/image).{0,40}/g;
  expect(text.match(mentions) ?? []).toEqual([]);
  for (const path of ["/admin/image-search", "/admin/image-captions"])
    expect(await refusal(library.owner("GET", path)), path).toContain(": 404");
  // As for any search without words.
  expect(await refusal(search("", { imagesOnly: true })), "a search for pictures only").toContain(
    ": 400",
  );
};

beforeAll(async () => {
  vision = await startScriptedVision();
  harness = new MultiCollectorHarness({ labFeatures: [] });
  await harness.start();
  library = new PictureLibrary(harness);
  await library.pair();
}, gatewayBootBudgetMs() + 60_000);

afterAll(async () => {
  await harness?.destroy();
  await vision?.close();
});

test("off, there is nothing about pictures, and a phone's copy is turned away", async () => {
  await expectNothingOfPictures();
  expect(await refusal(library.add(1))).toContain("PREVIEWS_NOT_ACCEPTED");
  const photo = await vi.waitFor(async () => {
    const [first] = await search(sceneName(1));
    expect(first?.title).toBe(sceneName(1));
    return first;
  }, WAIT);
  expect(photo).not.toHaveProperty("preview");
});

test("on, a photo is kept, described and found by its description, with no restart", async () => {
  await harness.setLabFeature("imageUnderstanding", true);
  await library.owner("PATCH", "/admin/config", {
    inference: { backends: { vision: { type: "http", url: vision.url } } },
  });
  const { lab, text } = await offered();
  expect(lab.imageUnderstanding).toBe(true);
  for (const part of ["image-embedder", "image-captioner"]) expect(text).toContain(part);
  await library.addCopy(1);
  await library.assign("vision/sees");
  await library.reaches({ state: "ready", described: 1 });
  await vi.waitFor(async () => {
    const [photo] = await search("", { imagesOnly: true });
    expect(photo).toMatchObject({ title: sceneName(1), preview: expect.anything() });
  }, WAIT);
});

test("off again, it all disappears and the words of the description find nothing", async () => {
  await vi.waitFor(
    async () => expect((await search(DESCRIBED)).map((hit) => hit.title)).toContain(sceneName(1)),
    WAIT,
  );
  const [{ documentId }] = (await search(DESCRIBED)) as [Hit];
  await harness.setLabFeature("imageUnderstanding", false);
  await expectNothingOfPictures();
  await vi.waitFor(async () => {
    const hits = await search(DESCRIBED);
    expect(hits.map((hit) => hit.title)).not.toContain(sceneName(1));
  }, WAIT);
  // The document page has always shown a saved picture; what a model wrote about it goes.
  const document = JSON.stringify(await library.owner("GET", `/documents/${documentId}`));
  expect(document).toContain(sceneName(1));
  expect(document).not.toContain("turquoise");
});

test("on once more, everything is back and no model is asked again", async () => {
  const asked = vision.asked.length;
  await harness.setLabFeature("imageUnderstanding", true);
  await library.reaches({ state: "ready", described: 1 });
  await vi.waitFor(async () => {
    const photo = (await search(DESCRIBED)).find((hit) => hit.title === sceneName(1));
    expect(photo).toMatchObject({ preview: expect.anything() });
  }, WAIT);
  expect(vision.asked.length).toBe(asked);
});

test(
  "a restart keeps the choice",
  async () => {
    await harness.restartGateway();
    expect((await offered()).lab.imageUnderstanding).toBe(true);
    await library.reaches({ state: "ready", described: 1 });
  },
  gatewayBootBudgetMs() + 60_000,
);
