// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:http";
import { ui, type UiNode } from "../src/runtime/element.js";
import { serve } from "../src/serve.js";
import { elementOf, readScenes, type Scene } from "./scene.js";

// The interface's process of an application that draws recorded scenes instead of a library. It draws
// the scene somebody last asked for at http://127.0.0.1:$OMNESIS_SCENES_PORT/<identifier>.
const { OMNESIS_SCENES: folder, OMNESIS_SCENES_PORT: port } = process.env;
if (!folder || !port) throw new Error("Set OMNESIS_SCENES and OMNESIS_SCENES_PORT.");
const scenes = new Map(readScenes(folder).map((scene) => [scene.id, scene]));

/** The window stays and its contents are new, so that nothing of one scene is left in the next. */
function draw(scene: Scene | undefined): UiNode {
  if (!scene) return ui.window({ title: "Omnesis", layout: "setup" });
  const { name: _, ...window } = elementOf(scene.window);
  const fresh = (nodes: readonly UiNode[]): UiNode[] =>
    nodes.map((node, index) => ({ ...node, key: `${scene.id}-${index}` }));
  return {
    ...window,
    key: undefined,
    name: undefined,
    slots: Object.fromEntries(
      Object.entries(window.slots).map(([slot, children]) => [slot, fresh(children)]),
    ),
  };
}

await serve(
  {
    input: process.stdin,
    output: process.stdout,
    onError: (error) => process.stderr.write(`${error instanceof Error ? error.stack : error}\n`),
  },
  (runtime) => {
    let shown: Scene | undefined;
    const asked = createServer((request, response) => {
      const scene = scenes.get((request.url ?? "").slice(1));
      if (scene) {
        for (const [id, { mime, data }] of Object.entries(scene.assets))
          runtime.asset(mime, Buffer.from(data, "base64"), id);
        shown = scene;
        runtime.invalidate();
      }
      response.writeHead(scene ? 204 : 404).end();
    });
    return {
      render: () => draw(shown),
      start: () => {
        asked.listen(Number(port), "127.0.0.1");
        runtime.start();
      },
      close: () => new Promise((resolve) => void asked.close(() => resolve())),
    };
  },
);
