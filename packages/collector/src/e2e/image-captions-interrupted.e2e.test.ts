// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Describing pictures while things go wrong, on a real gateway with a scripted
 * vision server: the gateway is killed part way, the owner changes the model
 * or turns it off, pictures and documents go while the model looks at them,
 * and pictures fail and are tried again. Asserts what is stored at the end and
 * how often each picture was sent, since a cloud model charges for each.
 */

import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import {
  PictureLibrary,
  WAIT,
  answer,
  sceneName,
  sentence,
  startScriptedVision,
  type ScriptedVision,
} from "./scripted-vision.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 90_000 });

const PICTURES = 12;
const SCENES = Array.from({ length: PICTURES }, (_, i) => sceneName(i + 1));

let harness: MultiCollectorHarness;
let vision: ScriptedVision;
let library: PictureLibrary;

/** Every document of the library with the description stored for it, by title. */
function stored(): Map<string, { id: string; text: string | null; model: string | null }> {
  const db = new Database(harness.getDbPath(), { readonly: true });
  try {
    return new Map(
      db
        .prepare<[string], { id: string; title: string; text: string | null; model: string }>(
          `SELECT d.id, d.title, c.text, c.model
             FROM documents d LEFT JOIN document_captions c ON c.document_id = d.id
            WHERE d.source_id = ?`,
        )
        .all(library.sourceId)
        .map(({ title, ...row }) => [title, row]),
    );
  } finally {
    db.close();
  }
}
const texts = () => Object.fromEntries([...stored()].map(([title, { text }]) => [title, text]));
const allDescribed = (suffix: string) =>
  Object.fromEntries(SCENES.map((scene) => [scene, sentence(scene) + suffix]));
const inFlight = (count: number) =>
  vi.waitFor(() => expect(vision.waiting()).toHaveLength(count), WAIT);
/** Scenes that were sent more than `times` times. */
const sentMoreThan = (times: number) => SCENES.filter((scene) => vision.timesAsked(scene) > times);

/** Kill the gateway with two pictures at the model, and start it again. Returns those two. */
async function killWhileDescribing(after: number): Promise<string[]> {
  await inFlight(2);
  await library.reaches({ described: after });
  const cutOff = vision.waiting();
  await harness.restartGateway({
    signal: "SIGKILL",
    whileStopped: async () => vision.release(),
  });
  return cutOff;
}

beforeAll(async () => {
  vision = await startScriptedVision();
  harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
  await harness.start();
  library = new PictureLibrary(harness);
  await library.pair();
  for (let n = 1; n <= PICTURES; n++) await library.add(n);
  await library.owner("PATCH", "/admin/config", {
    inference: { backends: { vision: { type: "http", url: vision.url } } },
  });
}, gatewayBootBudgetMs() + 60_000);

// One that failed leaves nothing held for the next.
afterEach(() => vision.release());

afterAll(async () => {
  await harness?.destroy();
  await vision?.close();
}, 30_000);

describe("describing pictures, interrupted", () => {
  test("a gateway killed part way goes on, and sends again only what it was waiting for", async () => {
    vision.hold(5);
    await library.assign("vision/sees");
    const cutOff = await killWhileDescribing(5);
    await library.reaches({ state: "ready", described: PICTURES, images: PICTURES, waiting: 0 });
    expect(texts()).toEqual(allDescribed(""));
    expect(sentMoreThan(1).sort()).toEqual(cutOff.sort());
    expect(sentMoreThan(2)).toEqual([]);
  });

  test("killed while describing all again, it does each picture once more", async () => {
    vision.asked.length = 0;
    vision.suffix = " Second look.";
    vision.hold(5);
    await library.owner("POST", "/admin/image-captions/redescribe");
    const cutOff = await killWhileDescribing(5);
    await library.reaches({
      state: "ready",
      described: PICTURES,
      images: PICTURES,
      waiting: 0,
      again: 0,
    });
    expect(texts()).toEqual(allDescribed(" Second look."));
    expect(sentMoreThan(1).sort()).toEqual(cutOff.sort());
    expect(sentMoreThan(2)).toEqual([]);
  });

  test("asked twice to describe all again, it does so once", async () => {
    vision.asked.length = 0;
    vision.suffix = " Third look.";
    vision.hold(6);
    await library.owner("POST", "/admin/image-captions/redescribe");
    await inFlight(2);
    await library.reaches({ described: 6, again: 6 });
    await library.owner("POST", "/admin/image-captions/redescribe");
    vision.release();
    await library.reaches({ state: "ready", described: PICTURES, again: 0 });
    expect(texts()).toEqual(allDescribed(" Third look."));
    expect(sentMoreThan(1)).toEqual([]);
  });

  test("another model takes over the rest, and turning it off sends nothing more", async () => {
    vision.asked.length = 0;
    vision.suffix = " Fourth look.";
    vision.hold(4);
    await library.owner("POST", "/admin/image-captions/redescribe");
    await inFlight(2);
    const abandoned = vision.waiting();
    vision.hold(4);
    await library.assign("vision/sees-too");
    // The requests of the model that was replaced are given up.
    await vi.waitFor(() => {
      expect(vision.waiting()).toHaveLength(2);
      expect(vision.asked.filter(({ model }) => model === "sees-too")).toHaveLength(6);
    }, WAIT);
    expect(sentMoreThan(1).sort()).toEqual(abandoned.sort());

    await library.assign(null);
    await vi.waitFor(() => expect(vision.waiting()).toEqual([]), WAIT);
    vision.release();
    const sent = vision.asked.length;
    await library.reaches({ state: "off", described: 8, images: PICTURES });
    // What each picture had stays until the next is written.
    expect(Object.values(texts()).filter((text) => text!.endsWith("Fourth look."))).toHaveLength(8);
    expect(Object.values(texts()).filter((text) => text!.endsWith("Third look."))).toHaveLength(4);
    expect(vision.asked).toHaveLength(sent);

    await library.assign("vision/sees-too");
    await library.reaches({ state: "ready", described: PICTURES, waiting: 0 });
    expect(texts()).toEqual(allDescribed(" Fourth look."));
    const byModel = [...stored().values()].map(({ model }) => model).sort();
    expect(byModel).toEqual([
      ...Array.from({ length: 4 }, () => "sees"),
      ...Array.from({ length: 8 }, () => "sees-too"),
    ]);
  });

  test("a document deleted while the model looks at it does not come back", async () => {
    vision.asked.length = 0;
    vision.hold();
    await library.addCopy(1, "scene-01 retaken");
    await inFlight(1);
    await library.addCopy(2, "scene-02 retaken");
    const { id } = stored().get(sceneName(1))!;
    await library.owner("DELETE", `/documents/${id}`);
    vision.suffix = " Retaken.";
    vision.release();
    await library.reaches({ state: "ready", images: PICTURES - 1, described: PICTURES - 1 });
    expect(stored().has(sceneName(1))).toBe(false);
    expect(texts()[sceneName(2)]).toBe(`${sentence(sceneName(2))} Retaken.`);
    const db = new Database(harness.getDbPath(), { readonly: true });
    const left = db.prepare("SELECT 1 FROM document_captions WHERE document_id = ?").get(id);
    db.close();
    expect(left).toBeUndefined();
    // The phone still has the photo; sending it again brings nothing back.
    await expect(library.addCopy(1)).rejects.toThrow("410");
  });

  test("copies deleted while the model looks at them leave no work behind", async () => {
    vision.asked.length = 0;
    const before = texts();
    vision.hold();
    await library.owner("POST", "/admin/image-captions/redescribe");
    await inFlight(2);
    expect(
      await library.owner(
        "DELETE",
        `/documents/previews?sourceId=${encodeURIComponent(library.sourceId)}`,
      ),
    ).toEqual({ deleted: PICTURES - 1 });
    vision.suffix = " Too late.";
    vision.release();
    await library.reaches({ state: "ready", images: 0, described: 0, waiting: 0, again: 0 });
    // The two that were paid for may be kept; nothing else was sent or lost.
    expect(vision.asked).toHaveLength(2);
    for (const [scene, text] of Object.entries(texts())) {
      expect([before[scene], `${sentence(scene)} Too late.`]).toContain(text);
    }
  });

  test("pictures that fail are left alone, and trying them again sends no other", async () => {
    vision.asked.length = 0;
    vision.suffix = "";
    const left = SCENES.slice(1);
    const failing = [sceneName(3), sceneName(7)];
    vision.script = (scene) => (failing.includes(scene) ? answer(400) : undefined);
    const redraw = (n: number) => library.addCopy(n, `${sceneName(n)} redrawn`);
    for (let n = 2; n <= PICTURES - 2; n++) await redraw(n);

    // The gateway sets failures aside after checking the model at the end
    // of the batch. A settings change before then cannot lift that pause.
    // Once both pictures have been sent, a newly arrived picture can only
    // be described by a later batch. Keep one for each pause.
    let start = 0;
    const bothSent = () => {
      const sent = vision.asked.slice(start).map(({ scene }) => scene);
      expect(sent).toEqual(expect.arrayContaining(failing));
    };
    for (const n of [PICTURES - 1, PICTURES]) {
      await vi.waitFor(bothSent, WAIT);
      await redraw(n);
      await library.reaches({ described: n - 1 - failing.length, waiting: failing.length });
      start = vision.asked.length;
      await library.owner("POST", "/admin/image-captions/redescribe?only=failed");
    }
    await library.reaches({
      state: "ready",
      described: left.length - failing.length,
      failed: failing.length,
      waiting: 0,
    });
    bothSent();
    const others = left.filter((scene) => !failing.includes(scene));
    expect(others.map((scene) => vision.timesAsked(scene))).toEqual(others.map(() => 1));

    // A restart does not take them up by itself.
    vision.asked.length = 0;
    await harness.restartGateway();
    await library.reaches({ state: "ready", failed: failing.length });
    expect(vision.asked).toEqual([]);

    vision.script = undefined;
    await library.owner("POST", "/admin/image-captions/redescribe?only=failed");
    await library.reaches({ state: "ready", described: left.length, failed: 0, waiting: 0 });
    expect(vision.asked.map(({ scene }) => scene).sort()).toEqual(failing);
    expect(texts()).toEqual(Object.fromEntries(left.map((scene) => [scene, sentence(scene)])));
  });
});
