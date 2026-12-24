// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { sourcesJourneys } from "./sources.js";
import type { Stage } from "../stage.js";

const settings = sourcesJourneys.find(({ id }) => id === "source-settings")!;

/** A delayed recent-events list and a save notice each move the editor. */
function calendar(initial: string, loseSave?: number) {
  const edits: string[] = [];
  let saved = initial;
  let draft = initial;
  let page: "search" | "table" | "loading" | "ready" | "notice" = "search";
  const stage: Pick<Stage, "part" | "click" | "read" | "see" | "fill" | "gone" | "picture"> = {
    part() {
      return Promise.resolve("calendar");
    },
    click(name: string) {
      if (name === "sidebar-place-search") {
        expect(page).toBe("notice");
        page = "search";
      } else if (name === "sidebar-place-sources") {
        expect(page).toBe("search");
        page = "table";
      } else if (name === "sources-table") {
        expect(page).toBe("table");
        draft = saved;
        page = "loading";
      } else if (name === "source-settings-omnesis-save") {
        if (edits.length !== loseSave) saved = draft;
        page = "notice";
      }
      return Promise.resolve();
    },
    read(pattern: RegExp) {
      expect("Recently collected").toMatch(pattern);
      expect(page).toBe("loading");
      page = "ready";
      return Promise.resolve();
    },
    see(name: string) {
      if (name === "source-settings-omnesis-notice") expect(page).toBe("notice");
      if (name === "library-search-input") expect(page).toBe("search");
      return Promise.resolve({
        id: 1,
        name,
        kind: "textRow",
        visible: true,
        enabled: true,
        focused: false,
        parts: [],
        props: { value: draft },
      });
    },
    fill(name: string, text: string) {
      expect(name).toBe("source-setting-syncInterval");
      expect(page).toBe("ready");
      edits.push(text);
      draft = text;
      return Promise.resolve();
    },
    gone: () => Promise.resolve(),
    picture: () => Promise.resolve(),
  };
  return { run: () => settings.run(stage as Stage), edits };
}

it.each(["", "15m", "25m"])("edits only a settled interval and restores %j", async (before) => {
  const journey = calendar(before);
  await journey.run();
  expect(journey.edits).toEqual([before === "25m" ? "30m" : "25m", before]);
});

it.each([1, 2])(
  "detects a lost write on save %i even if the draft still looks right",
  async (save) => {
    await expect(calendar("15m", save).run()).rejects.toThrow("not retained");
  },
);
