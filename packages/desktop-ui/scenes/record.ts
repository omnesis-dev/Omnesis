// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { appendFileSync, mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach } from "vitest";
import type { TestApplication } from "../src/testing/harness.js";
import type { Scene } from "./scene.js";

// Set up before each test file by vitest.config.ts here: keeps every window the tests draw.
const folder = process.env.OMNESIS_SCENES ?? "";
if (!folder) throw new Error("Set OMNESIS_SCENES to the folder the scenes go to.");
mkdirSync(folder, { recursive: true });

let file = "";
let test = "";
let step = 0;
const seen = new Set<string>();
let scenes: typeof import("./scene.js");

beforeEach(async ({ task }) => {
  // Loaded only now: anything loaded before a test file would escape what that file replaces.
  const { onSettled } = await import("../src/testing/harness.js");
  scenes = await import("./scene.js");
  onSettled.add(keep);
  file = relative(join(import.meta.dirname, "..", "src"), task.file.filepath).replaceAll("\\", "/");
  test = task.name;
  for (let suite = task.suite; suite?.name; suite = suite.suite) test = `${suite.name}: ${test}`;
  step = 0;
});

function keep(application: TestApplication): void {
  if (!application.root) return;
  const window = scenes.copyOf(application.root);
  const id = scenes.sceneId(window);
  const at = step++;
  if (seen.has(id)) return;
  seen.add(id);
  const drawn = JSON.stringify(window);
  const assets = Object.fromEntries(
    [...application.assets].filter(([name]) => drawn.includes(JSON.stringify(name))),
  );
  const scene: Scene = { id, file, test, step: at, window, assets };
  appendFileSync(join(folder, `${file.replaceAll("/", "__")}.jsonl`), `${JSON.stringify(scene)}\n`);
}
