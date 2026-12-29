// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children } from "../../runtime/element.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";
import type { SourceActions } from "./actions.js";
import type { Content } from "./read-again.js";

const words = {
  pictures: { title: "pictures", one: "picture", many: "pictures" },
  pdfs: { title: "PDFs", one: "PDF", many: "PDFs" },
} as const;

/** How reading only the pictures or the PDFs of a source stands, while it runs and once it failed. */
export function contentReadings(app: App, actions: SourceActions, source: SourceRow): Children {
  const busy = actions.progress(source.id)?.busy === true;
  const n = (count: number) => app.formats.number(count);
  return source.contentPasses?.map(
    ({ content, state, seen, added, failed, gone, whole, reason }) => {
      if (!Object.hasOwn(words, content)) return null;
      const { title, one, many } = words[content as Content];
      const name = `source-settings-reading-${content}`;
      if (state === "failed") {
        return ui.statusCard({
          name,
          kind: "failed",
          title: `Only ${title}`,
          message: [
            reason
              ? `It stopped before the end: ${reason}\nThe ${title} already fetched are kept.`
              : "It stopped before the end. What it brought stays.",
            failed > gone &&
              `${n(failed - gone)} ${failed - gone === 1 ? one : many} could not be fetched.`,
            gone > 0 &&
              `${n(gone)} ${gone === 1 ? `${one} is` : `${many} are`} no longer available.`,
          ]
            .filter(Boolean)
            .join("\n"),
          actions: ui.button({
            name: `${name}-retry`,
            title: "Try again",
            disabled: busy,
            onActivate: () => app.run(actions.readContent(source, content as Content)),
          }),
        });
      }
      if (state !== "waiting" && state !== "running") return null;
      const progress = !source.enabled
        ? "The source is paused. This continues when you resume it."
        : state === "waiting"
          ? "Waiting to start"
          : `${n(seen)} checked, ${n(added)} added`;
      return ui.statusCard({
        name,
        kind: source.enabled ? "working" : "paused",
        title: whole ? `Reading everything again for ${title}` : `Only ${title}`,
        message: whole
          ? `${progress}\nThis source is read in one go and can’t be stopped.`
          : progress,
        actions:
          !whole &&
          ui.button({
            name: `${name}-stop`,
            title: "Stop",
            disabled: busy,
            onActivate: () => app.run(actions.stopReading(source, content as Content)),
          }),
      });
    },
  );
}
