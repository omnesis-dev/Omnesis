// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Gallery } from "../src/gallery/gallery.js";
import { onSettled, TestApplication } from "../src/testing/harness.js";
import { copyOf, elementOf, partOf, readScenes, sceneId, type Scene } from "./scene.js";

/** A window with every control, as an application has it. */
async function drawn(): Promise<TestApplication> {
  const application: TestApplication = new TestApplication(() => gallery.render());
  const gallery = new Gallery(application.runtime);
  gallery.start();
  await application.settle();
  return application;
}

describe("a scene", () => {
  it("is drawn again exactly as it was", async () => {
    const window = copyOf((await drawn()).root!);
    const again = new TestApplication(() => elementOf(window));
    again.runtime.start();
    await again.settle();
    expect(copyOf(again.root!)).toEqual(window);
    expect(sceneId(copyOf(again.root!))).toBe(sceneId(window));
  });

  it("has the same identifier whatever the run made up or read from the clock", async () => {
    const said = (words: string): string => sceneId({ ...window, props: { title: words } });
    const window = copyOf((await drawn()).root!);
    expect(said("Backup, 07:38 4d9b96c2-33c3-4a56-8b7c-0123456789ab")).toBe(
      said("Backup, 07:59 5c97a7b1-b6f4-4a56-8b7c-ba9876543210"),
    );
    expect(said("Backup, 07:38")).not.toBe(said("Copy, 07:38"));
  });

  it("is a copy that later changes leave alone", async () => {
    const application = await drawn();
    const window = copyOf(application.root!);
    application.root!.props["title"] = "Changed";
    expect(window.props["title"]).not.toBe("Changed");
  });

  it("is told of each time a drawn application comes to rest", async () => {
    let rests = 0;
    const count = (): void => void rests++;
    onSettled.add(count);
    try {
      await drawn();
    } finally {
      onSettled.delete(count);
    }
    expect(rests).toBe(1);
  });
});

describe("recorded scenes", () => {
  let folder: string;
  beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "omnesis-scenes-"))));
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const scene = (id: string, file: string): Scene => ({
    id,
    file,
    test: "a test",
    step: 0,
    window: { kind: "window", props: { title: "Omnesis", layout: "setup" }, events: [], slots: {} },
    assets: {},
  });

  it("are read once each, in the order of the tests", () => {
    const lines = (...scenes: Scene[]): string =>
      scenes.map((entry) => `${JSON.stringify(entry)}\n`).join("");
    writeFileSync(join(folder, "b.jsonl"), lines(scene("3", "b"), scene("1", "b")));
    writeFileSync(join(folder, "a.jsonl"), lines(scene("1", "a"), scene("2", "a")));
    writeFileSync(join(folder, "notes.txt"), "not a scene");
    expect(readScenes(folder).map(({ id, file }) => `${file}${id}`)).toEqual(["a1", "a2", "b3"]);
  });

  it("are drawn by the same part, whatever else was recorded", () => {
    const tests = Array.from({ length: 200 }, (_, index) => ({ file: "a", test: `test ${index}` }));
    const parts = tests.map((entry) => partOf(entry, 2));
    expect(new Set(parts)).toEqual(new Set([1, 2]));
    expect(tests.slice(1).map((entry) => partOf(entry, 2))).toEqual(parts.slice(1));
    expect(tests.every((entry) => partOf(entry, 1) === 1)).toBe(true);
  });
});
