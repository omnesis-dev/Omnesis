// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Repeated sessions with the same title. Does the right occurrence
 * make it to the owner with a usable, current original? */
import { CitationReads } from "@omnesis/agent";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { openOriginals } from "@omnesis/gateway/src/agent/open-originals.js";
import { originalFence } from "@omnesis/gateway/src/agent/returning-store.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { openingAnnotations } from "./arrival-opening.mjs";
import { writeSource } from "./replay.mjs";

// Book at a fixed UTC hour and check the local date independently.
// Tokyo's morning is on the previous UTC day. The last Sunday in
// October and the first Sunday in November include two clock changes.
const series = [
  ["Europe/London", "2026-10-19", 9, "Indigo dye workshop"],
  ["America/New_York", "2026-10-26", 15, "Dry plate printing"],
  ["Asia/Tokyo", "2026-11-02", -1, "Salt glaze classes"],
] as const;
const labels = [
  ["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  ["mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"],
  ["Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"],
];
export async function occurrences(reverse = false) {
  const results: { present: boolean; hit: boolean; extra: number; characters: number }[] = [];
  for (const [timeZone, date, hour, title] of series) {
    const db = createFreshTestMemoryDatabase();
    try {
      const clock = new Intl.DateTimeFormat("sv-SE", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
      const now = Date.parse(date + "T00:00:00Z") + hour * 3600000;
      const keys = new Map<string, string>();
      const days = Array.from({ length: 6 }, (_, i) => i + 1);
      for (const day of reverse ? [...days].reverse() : days) {
        if (day === 3) continue;
        const start = now + day * 86400000;
        const source = writeSource(
          db,
          {
            form: "event",
            source: "example-events:classes",
            id: "class-" + day,
            label: title,
            date: new Date(start).toISOString(),
            end: new Date(start + 3600000).toISOString(),
          },
          now - 7200000,
        );
        keys.set(source.id, clock.format(start));
      }
      const fence = originalFence(db);
      const original = db
        .prepare<[string], string>("SELECT content FROM documents WHERE id=?")
        .pluck();
      for (const day of days) {
        const target = clock.format(now + day * 86400000);
        const present = day !== 3;
        const queries = [
          "Start time for " + title + " on " + labels[0]![day - 1] + "?",
          "À quelle heure " + title + " le " + labels[1]![day - 1] + " ?",
          "Wann beginnt " + title + " am " + labels[2]![day - 1] + "?",
          title + " on " + target,
        ];
        for (const query of queries) {
          const owner = captureOwnerOrientation(db, {
            query,
            now,
            timeZone,
            tasks: false,
            rootMaxChars: 2000,
            excludedSources: [],
            proposeExcerpts: true,
          });
          const view = owner.excerpts;
          const turn = { sessionId: "calendar", messageId: "day-" + results.length };
          const reads = new CitationReads();
          const packet =
            view &&
            (
              await openOriginals(
                turn,
                new AbortController().signal,
                createGatewayDocumentPort(db),
                reads,
                (rows) => !!fence(rows),
                { reason: "current_highlights", view },
              )
            )?.packet();
          const section = packet?.section ?? owner.text.slice(owner.overview.length);
          const visible = openingAnnotations(section);
          packet?.confirm();
          const opened = [];
          for (const [id, local] of keys) {
            const revision = reads.deliveredSourceRevision(turn, id);
            const body = visible.find((r) => r.documentId === id);
            if (!body && !revision) continue;
            if (
              !body ||
              body.quote !== original.get(id) ||
              !revision ||
              revision !== view?.candidates.find((r) => r.documentId === id)?.revision
            )
              throw Error("Unconfirmed opening");
            opened.push(local);
          }
          if (opened.length !== visible.length || section.length > 1350)
            throw Error("Invalid display");
          results.push({
            present,
            hit: opened.includes(target),
            extra: opened.filter((d) => d !== target).length,
            characters: section.length,
          });
        }
      }
    } finally {
      db.close();
    }
  }
  const answered = results.filter((r) => r.present);
  return {
    planned: answered.length,
    missing: results.length - answered.length,
    hit: answered.filter((r) => r.hit).length,
    only: answered.filter((r) => r.hit && !r.extra).length,
    otherDates: results.reduce((a, r) => a + r.extra, 0),
    wrongWhenMissing: results.filter((r) => !r.present && r.extra).length,
    max: Math.max(...results.map((r) => r.characters)),
  };
}
if (import.meta.main) process.stdout.write(JSON.stringify(await occurrences()) + "\n");
