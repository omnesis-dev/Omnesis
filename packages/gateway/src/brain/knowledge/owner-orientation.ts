// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { withKnowledgeLookups } from "./read-lookups.js";
import { KnowledgeProofInputs } from "./reference-reader.js";
import { localDay, orientationWindow } from "./orientation-clock.js";
import { renderOrientationBriefs } from "./orientation-briefs.js";
import { taskCandidates } from "./orientation-tasks.js";
import { calendarCandidates } from "./orientation-calendar.js";
import { wikiCandidates } from "./orientation-wiki.js";
import { liveOriginals } from "./related-originals.js";
import { ownerLifeOverview } from "./orientation-root.js";
import { ownerRouteLookup } from "./page-directory.js";
import type {
  HighlightContext,
  OrientationPreview,
  OwnerOrientationRequest,
} from "./orientation-types.js";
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
  text: string;
  directoryRefs: readonly string[];
  excerpts?: HighlightContext;
  briefs: ReturnType<typeof renderOrientationBriefs>["briefs"];
} {
  return db.transaction(() =>
    withKnowledgeLookups(db, () => {
      check();
      const { canOpen, otherPages } = ownerRouteLookup(db, check, request.recheckRefs);
      // Only a neutral owner preview collects structured fields. Ordinary
      // turns keep their normal wire payload, including on revalidation.
      const preview: OrientationPreview | undefined =
        request.preview && !request.query && !request.proposeExcerpts && !request.retainedOnly
          ? {
              asOf: request.now,
              date: localDay(request.now, request.timeZone),
              timeZone: request.timeZone,
              overview: null,
              directory: [],
              today: [],
              week: [],
              timing: [],
            }
          : undefined;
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
        { inputs, excludedSources: request.excludedSources, preview },
      );
      check();
      let validUntil = root.validUntil ?? Infinity;
      // Dispatch can cross an expiry even if no excerpt was requested
      // and the database saw no writes. Keep the deadline on the host.
      const metadata = (text: string) =>
        preview || Number.isFinite(validUntil)
          ? {
              excerpts: {
                text,
                ...(Number.isFinite(validUntil) ? { validUntil } : {}),
                highlights: "",
                candidates: [],
                ...(preview ? { preview } : {}),
              },
            }
          : {};
      if (request.retainedOnly) {
        const directory = otherPages(root.linked);
        const overview = root.text + directory.text;
        check();
        return {
          overview,
          directoryRefs: directory.refs,
          briefs: { today: [], week: [] },
          text: overview,
          ...metadata(overview),
        };
      }
      const window = orientationWindow(request);
      const tasks = taskCandidates(db, window, check);
      const calendar = calendarCandidates(db, window, check);
      const wiki = wikiCandidates(db, window, check, canOpen, calendar, inputs, root);
      const candidates = [...tasks, ...calendar, ...wiki.current];
      check();
      const rendered = renderOrientationBriefs(
        candidates,
        window,
        wiki.earlier,
        preview,
        wiki.spareUpdates,
      );
      const { text, briefs, proposals, timing, earlier } = rendered;
      if (preview && timing) preview.timing = timing;
      const directory = otherPages(root.linked, {
        query: request.query,
        displayed: [...briefs.today, ...briefs.week],
        preview,
      });
      check();
      validUntil = Math.min(validUntil, rendered.validUntil ?? Infinity);
      const overview = root.text + directory.text;
      const view = {
        overview,
        briefs,
        directoryRefs: directory.refs,
        text: overview + text,
        ...metadata(overview + text),
      };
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
