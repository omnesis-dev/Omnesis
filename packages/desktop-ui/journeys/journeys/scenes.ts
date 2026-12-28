// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import { partOf, readScenes, type Scene } from "../../scenes/scene.js";
import type { Journey } from "../journey.js";

/** The title of the page in front, unless something lies over it. */
function titleOf({ window: { slots } }: Scene): string | undefined {
  const title = slots["children"]?.at(-1)?.props["title"];
  return typeof title === "string" && !slots["overlays"]?.length ? title : undefined;
}

/** The scenes of this run: all of them, or part 2 of 4 as OMNESIS_SCENES_PART=2/4. */
function chosen(folder: string): Scene[] {
  const all = readScenes(folder);
  if (all.length === 0) throw new Error(`No scenes were recorded in ${folder}.`);
  const [, part, parts] = /^(\d+)\/(\d+)$/u.exec(process.env.OMNESIS_SCENES_PART ?? "") ?? [];
  if (!part) return all;
  return all.filter((scene) => partOf(scene, Number(parts)) === Number(part));
}

export const scenesJourneys: readonly Journey[] = [
  {
    id: "scenes",
    title: "Draw every window the interface's tests came to",
    areas: [],
    starts: "scenes",
    async run(stage) {
      const { OMNESIS_SCENES: folder, OMNESIS_SCENES_PORT: port } = process.env;
      if (!folder || !port) throw new Error("Set OMNESIS_SCENES and OMNESIS_SCENES_PORT.");
      const address = `http://127.0.0.1:${port}/`;
      // The application is there before its interface is.
      for (let turn = 0; ; turn++) {
        if (await fetch(address).catch(() => undefined)) break;
        if (turn === 100) throw new Error("The interface that draws the scenes did not start.");
        await delay(200);
      }
      const failures: string[] = [];
      let last = "the first scene";
      for (const scene of chosen(folder)) {
        const title = titleOf(scene);
        // Without an interface the application is gone, and nothing after this can be drawn.
        const answer = await fetch(`${address}${scene.id}`).catch((error: unknown) => {
          throw new Error(`The application ended at ${last}.\n${failures.join("\n")}`, {
            cause: error,
          });
        });
        last = `${scene.id} (${scene.file}: ${scene.test})`;
        try {
          if (!answer.ok) throw new Error("The interface does not know this scene.");
          if (title !== undefined) await stage.front(title);
          await stage.still();
          // A page that is still may fade a colour yet, and a dialog fades in over it.
          await delay(scene.window.slots["overlays"]?.length ? 400 : 150);
          await stage.pictureAs(scene.id);
          await stage.clean();
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          failures.push(`${last}: ${reason}`);
        }
      }
      if (failures.length > 0)
        throw new Error(`${failures.length} scenes were not drawn:\n${failures.join("\n")}`);
    },
  },
];
