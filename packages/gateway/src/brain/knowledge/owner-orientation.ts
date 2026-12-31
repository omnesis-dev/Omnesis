// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { withKnowledgeLookups } from "./read-lookups.js";
import { KnowledgeProofInputs } from "./reference-reader.js";
import { orientationWindow } from "./orientation-clock.js";
import { renderOrientationBriefs } from "./orientation-briefs.js";
import { taskCandidates } from "./orientation-tasks.js";
import { calendarCandidates } from "./orientation-calendar.js";
import { wikiCandidates } from "./orientation-wiki.js";
import { liveOriginals } from "./related-originals.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { ownerRouteLookup } from "./page-directory.js";
import type { HighlightContext, OwnerOrientationRequest } from "./orientation-types.js";
import type Database from "better-sqlite3";

/** Read-only views over the Brain, refreshed even when no question mentions
 * a date. There is no second journal to purge or index as primary evidence.
 * Each eligible model request sees one version of the underlying store. */
export function captureOwnerOrientation(
  db: Database.Database,
  request: OwnerOrientationRequest,
  check: () => void = () => {},
): {
  overview: string;
  briefs: ReturnType<typeof renderOrientationBriefs>["briefs"];
  text: string;
  excerpts?: HighlightContext;
} {
  return db.transaction(() =>
    withKnowledgeLookups(db, () => {
      check();
      const { canOpen, otherPages } = ownerRouteLookup(db, check);
      // This snapshot ends before dispatch. Each horizon still walks
      // its own selectors, source budget, deadlines and verification.
      const inputs = new KnowledgeProofInputs(db);
      const root = ownerLifeOverview(
        db,
        request.now,
        request.rootMaxChars,
        check,
        canOpen,
        request.retainedOnly ? "" : request.query,
        { inputs, excludedSources: request.excludedSources },
      );
      check();
      let validUntil = root.validUntil ?? Infinity;
      // Dispatch can cross an expiry even if no excerpt was requested
      // and the database saw no writes. Keep the deadline on the host.
      const deadlineOnly = (text: string) =>
        Number.isFinite(validUntil)
          ? {
              excerpts: { text, validUntil, highlights: "", candidates: [] },
            }
          : {};
      // A first directory entry can arrive after we prepared a turn
      // with only the root. Do not expand that turn on recheck. The
      // host still requires identical text, deadlines and read offers.
      const checkRootAlone = request.recheckChars === root.text.length;
      if (request.retainedOnly) {
        const overview = checkRootAlone ? root.text : root.text + otherPages(root.linked);
        check();
        return {
          overview,
          briefs: { today: [], week: [] },
          text: overview,
          ...deadlineOnly(overview),
        };
      }
      const window = orientationWindow(request);
      const tasks = taskCandidates(db, window, check);
      const calendar = calendarCandidates(db, window, check);
      const wiki = wikiCandidates(db, window, check, canOpen, calendar, inputs);
      const candidates = [...tasks, ...calendar, ...wiki.current];
      check();
      const rendered = renderOrientationBriefs(candidates, window, wiki.earlier);
      const { text, briefs, proposals, timing, earlier } = rendered;
      const overview =
        checkRootAlone && !text
          ? root.text
          : root.text +
            otherPages(root.linked, {
              query: request.query,
              displayed: [...briefs.today, ...briefs.week],
            });
      check();
      validUntil = Math.min(validUntil, rendered.validUntil ?? Infinity);
      const view = { overview, briefs, text: overview + text, ...deadlineOnly(overview + text) };
      if (!proposals.length && !rendered.ambiguousBooking) return view;
      check();
      const rows = liveOriginals(
        db,
        proposals.map((p) => p.documentId),
      );
      return {
        ...view,
        excerpts: {
          text: view.text,
          ...(Number.isFinite(validUntil) ? { validUntil } : {}),
          highlights: text,
          ...(rendered.ambiguousBooking ? { ambiguousBooking: true } : {}),
          ...(timing ? { timing } : {}),
          ...(earlier ? { earlier } : {}),
          candidates: proposals.some((p) => p.joint && !rows.get(p.documentId)?.revision)
            ? []
            : proposals.flatMap((p) => {
                const row = rows.get(p.documentId);
                return row?.revision
                  ? [{ ...p, sourceId: row.source, revision: row.revision }]
                  : [];
              }),
        },
      };
    }),
  )();
}
