// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { withKnowledgeLookups } from "./read-lookups.js";
import { orientationWindow } from "./orientation-clock.js";
import { renderOrientationBriefs } from "./orientation-briefs.js";
import { taskCandidates } from "./orientation-tasks.js";
import { calendarCandidates } from "./orientation-calendar.js";
import { wikiCandidates } from "./orientation-wiki.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { ownerRouteLookup } from "./page-directory.js";
import type { OwnerOrientationRequest } from "./orientation-types.js";
import type Database from "better-sqlite3";

/** Read-only views over the Brain, refreshed even when no question mentions
 * a date. There is no second journal to purge or index as primary evidence.
 * Each eligible model request sees one version of the underlying store. */
export function captureOwnerOrientation(
  db: Database.Database,
  request: OwnerOrientationRequest,
  check: () => void = () => {},
) {
  return db.transaction(() =>
    withKnowledgeLookups(db, () => {
      check();
      const { canOpen, otherPages } = ownerRouteLookup(db, check);
      const root = ownerLifeOverview(db, request.now, request.rootMaxChars, check, canOpen);
      check();
      const overview = root.text + otherPages(root.linked);
      check();
      if (request.retainedOnly)
        return { overview, briefs: { today: [], week: [] }, text: overview };
      const window = orientationWindow(request);
      const candidates = [
        ...taskCandidates(db, window, check),
        ...calendarCandidates(db, window, check),
        ...wikiCandidates(db, window, check).filter((row) =>
          row.refs.every((ref) => !ref.startsWith("wiki:") || canOpen(ref)),
        ),
      ];
      check();
      const { text, briefs } = renderOrientationBriefs(candidates, window);
      return { overview, briefs, text: overview + text };
    }),
  )();
}
