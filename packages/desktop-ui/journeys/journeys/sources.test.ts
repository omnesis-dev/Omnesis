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
  let page: "table" | "loading" | "ready" | "notice" = "table";
  const stage: Pick<
    Stage,
    "part" | "click" | "read" | "see" | "fill" | "back" | "gone" | "picture"
  > = {
    async part() {
      return "calendar";
    },
    async click(name: string) {
      if (name === "sources-table") {
        expect(page).toBe("table");
        draft = saved;
        page = "loading";
      } else if (name === "source-settings-omnesis-save") {
        if (edits.length !== loseSave) saved = draft;
        page = "notice";
      }
    },
    async read(pattern: RegExp) {
      expect("Recently collected").toMatch(pattern);
      expect(page).toBe("loading");
      page = "ready";
    },
    async see(name: string) {
      if (name === "source-settings-omnesis-notice") expect(page).toBe("notice");
      return {
        id: 1,
        name,
        kind: "textRow",
        visible: true,
        enabled: true,
        focused: false,
        parts: [],
        props: { value: draft },
      };
    },
    async fill(name: string, text: string) {
      expect(name).toBe("source-setting-syncInterval");
      expect(page).toBe("ready");
      edits.push(text);
      draft = text;
    },
    async back() {
      expect(page).toBe("notice");
      page = "table";
    },
    async gone() {},
    async picture() {},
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
