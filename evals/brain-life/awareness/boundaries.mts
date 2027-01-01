// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Keep the question and another session of the same course fixed.
 * Add, withdraw or move the requested occurrence across a week boundary.
 * Read the actual dispatch packet and check every receipt against the store. */
import { CitationReads } from "@omnesis/agent";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { openOriginals } from "@omnesis/gateway/src/agent/open-originals.js";
import { originalFence } from "@omnesis/gateway/src/agent/returning-store.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { openingAnnotations } from "./arrival-opening.mjs";
import { writeSource } from "./replay.mjs";

// The hour is UTC relative to the local date label. Use independent
// civil labels including a 23h day, a 25h day, and the international date line.
const trips = [
  ["Europe/London", "2026-10-25", "2026-10-23", "2026-10-26", 15, "Clay bird workshop", "tomorrow"],
  ["Europe/London", "2026-03-30", "2026-04-03", "2026-03-29", 15, "Thread dye class", "yesterday"],
  [
    "America/New_York",
    "2026-03-08",
    "2026-03-06",
    "2026-03-09",
    19,
    "North room rehearsal",
    "demain",
  ],
  [
    "America/New_York",
    "2026-11-02",
    "2026-11-05",
    "2026-11-01",
    19,
    "Scenic art seminar",
    "gestern",
  ],
  ["Pacific/Kiritimati", "2026-12-27", "2026-12-24", "2026-12-28", -2, "Wool rug clinic", "domani"],
  [
    "Pacific/Pago_Pago",
    "2026-12-28",
    "2027-01-01",
    "2026-12-27",
    25,
    "Red glass collection",
    "ayer",
  ],
  ["Asia/Tokyo", "2026-11-01", "2026-10-31", "2027-01-28", -1, "Studio rental", ""],
  ["Europe/Paris", "2026-01-05", "2026-01-06", "2025-11-12", 16, "Curtain fittings", ""],
] as const;
const variations = [
  "live",
  "allDay",
  "busy",
  "twice",
  "absent",
  "cancelled",
  "excluded",
  "moved",
] as const;
const base = (date: string, hour: number) => Date.parse(date + "T00:00:00Z") + hour * 3600000;

export async function boundaries(reverse = false) {
  const data: {
    want: number;
    hits: number;
    wrong: number;
    reads: number;
    characters: number;
    ms: number;
  }[] = [];
  for (const [timeZone, today, distractor, day, hour, label, relative] of trips)
    for (const variant of variations) {
      const db = createFreshTestMemoryDatabase();
      try {
        const now = base(today, hour);
        const date = new Intl.DateTimeFormat("sv-SE", {
          timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        });
        if (date.format(now) !== today || date.format(base(day, hour)) !== day)
          throw Error("Setup crossed midnight");
        const wants = new Set<string>();
        const seen = new Set<string>();
        const rows: { id: string; date: string }[] = [{ id: "sibling", date: distractor }];
        if (variant !== "absent") rows.push({ id: "requested", date: day });
        if (variant === "twice") rows.push({ id: "second", date: day });
        const hidden = "example-events:drafts";
        if (variant === "busy")
          for (let i = 0; i < 16; i++) rows.push({ id: "crowd" + i, date: day });
        for (const row of reverse ? rows.reverse() : rows) {
          const requested = row.id === "requested";
          const other = row.id.startsWith("crowd");
          const at = base(row.date, hour) + (other ? -1 : row.id === "second" ? 1 : 0) * 3600000;
          const allDay = requested && variant === "allDay";
          const record = {
            form: "event" as const,
            label: other ? "Review samples " + row.id : label,
            id: row.id,
            source: requested && variant === "excluded" ? hidden : "example-events:gallery",
            date: allDay ? day : new Date(at).toISOString(),
            end: allDay ? undefined : new Date(at + 1800000).toISOString(),
            ...(requested && variant === "cancelled" ? { cancelled: true as const } : {}),
          };
          const original = writeSource(db, record, now - 7200000);
          seen.add(original.id);
          if (requested && variant === "moved") {
            writeSource(
              db,
              {
                ...record,
                date: new Date(now).toISOString(),
                end: new Date(now + 1800000).toISOString(),
              },
              now - 3600000,
              original,
            );
          } else if (
            row.id === "second" ||
            (requested && variant !== "excluded" && variant !== "cancelled")
          )
            wants.add(original.id);
        }
        const originals = createGatewayDocumentPort(db);
        const fence = originalFence(db);
        for (const term of [day, relative].filter(Boolean)) {
          const started = performance.now();
          const owner = captureOwnerOrientation(db, {
            now,
            timeZone,
            query: "When is " + label + (term === day ? " on " : " ") + term + "?",
            tasks: false,
            rootMaxChars: 2000,
            excludedSources: [hidden],
            proposeExcerpts: true,
          });
          const view = owner.excerpts;
          const turn = { sessionId: "repetition", messageId: String(data.length) };
          const citations = new CitationReads();
          const packet =
            view &&
            (
              await openOriginals(
                turn,
                new AbortController().signal,
                originals,
                citations,
                (rows) => !!fence(rows),
                { reason: "current_highlights", view },
              )
            )?.packet();
          const section = packet?.section ?? owner.text.slice(owner.overview.length);
          packet?.confirm();
          const ms = performance.now() - started;
          const opened = openingAnnotations(section);
          const reads = view?.candidates.length ?? 0;
          if (reads > 3 || section.length > 1350 || opened.length > reads)
            throw Error("Exceeded prompt or read limits");
          const hits = new Set<string>();
          for (const id of seen) {
            const receipt = citations.deliveredSourceRevision(turn, id);
            const body = opened.find((r) => r.documentId === id);
            if (!body && !receipt) continue;
            if (
              !body ||
              !receipt ||
              receipt !== view?.candidates.find((c) => c.documentId === id)?.revision ||
              db.prepare("SELECT content FROM documents WHERE id=?").pluck().get(id) !== body.quote
            )
              throw Error("Wrong receipt");
            if (wants.has(id)) hits.add(id);
          }
          data.push({
            want: wants.size,
            hits: hits.size,
            wrong: opened.length - hits.size,
            reads,
            characters: section.length,
            ms,
          });
        }
      } finally {
        db.close();
      }
    }
  const active = data.filter((r) => r.want > 0);
  return {
    planned: active.length,
    missing: data.length - active.length,
    found: active.filter((r) => r.hits === r.want).length,
    only: active.filter((r) => r.hits === r.want && !r.wrong).length,
    openedElsewhere: data.reduce((a, b) => a + b.wrong, 0),
    wrongWhenMissing: data.filter((r) => !r.want && r.wrong).length,
    proposed: data.reduce((a, b) => a + b.reads, 0),
    max: Math.max(...data.map((r) => r.characters)),
    p95ms: data.map((r) => r.ms).sort((a, b) => a - b)[Math.ceil(0.95 * data.length) - 1],
  };
}
if (import.meta.main) process.stdout.write(JSON.stringify(await boundaries()) + "\n");
