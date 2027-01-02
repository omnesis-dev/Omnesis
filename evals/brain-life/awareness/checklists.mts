// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { ProviderId, SourceId } from "@omnesis/types";
import { prepareTurnContext } from "@omnesis/gateway/src/agent/turn-context.js";
import { prepareDecisionPayloadErasureReader } from "@omnesis/gateway/src/brain/decision-payload.js";
import {
  KNOWLEDGE_CONTEXT_READS,
  readOwnerOrientation,
} from "@omnesis/gateway/src/brain/knowledge/context-reads.js";
import { orientationWindow } from "@omnesis/gateway/src/brain/knowledge/orientation-clock.js";
import { calendarCandidates } from "@omnesis/gateway/src/brain/knowledge/orientation-calendar.js";
import { createOpenLoop } from "@omnesis/gateway/src/brain/storage/open-loops.js";
import { upsertDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { directReadPort } from "@omnesis/gateway/src/scheduler/read-port.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { readAnalyticsSchedule } from "@omnesis/gateway/src/brain/knowledge/orientation-analytics.js";
import { parse } from "../standing/score.mjs";
import { openSchedule } from "./checklist-calendar.mjs";
import { writeSource, type Source } from "./replay.mjs";
import type { AnalyticsDb } from "@omnesis/gateway/src/analytics-db.js";

// A museum lending day. Each list item has two dates, neither live.
// The four groups flank now and fall on two other days of the same week.
const lists = [
  [
    "15T08:30",
    "15T08:45",
    [
      "Fit the compass needle",
      "Print six scale cards",
      "Glue felt to the lens tray",
      "Wrap the sample slides",
      "Number the prism sleeves",
      "Oil the handle on the blue cart",
      "Count the quartz samples",
      "Measure the fern display",
      "Label the tide chart",
      "Replace two foam corners",
      "Pack the wire easel",
      "Collect the blank field journals",
    ],
  ],
  [
    "15T10:00",
    "15T10:30",
    [
      "Book a spare tent",
      "Ask for an outdoor table",
      "Reserve the red awning",
      "Chalk a path from the gate",
      "Set up lawn seating",
      "Fill the outdoor tanks",
      "Hang the orchard pennants",
      "Borrow four folding stools",
      "Check the wind vane",
      "Assemble the gazebo",
      "Run an extra extension lead",
      "Find a stand for the weather map",
    ],
  ],
  [
    "14T16:00",
    "14T16:30",
    ["Repair the paper model", "Return loan magnets", "File the crate receipts", "Sweep the shelf"],
  ],
  [
    "17T07:00",
    "17T07:30",
    [
      "Pump up the display globe",
      "Source a second trolley",
      "Hire a projector",
      "Reserve the workshop",
    ],
  ],
] as const;
const instant = (stamp: string) => "2026-04-" + stamp + ":00Z";
const base = Date.parse(instant("15T09:00"));
const sourceId = SourceId("example-lists:museum");
function history(db: Database.Database, depth: number) {
  if (!depth) return 0;
  const status = {
    from: "status",
    map: { finished: "completed", withdrawn: "cancelled" },
    default: "active",
  } as const;
  const docs = lists.flatMap(([from, to, items], group) =>
    items.slice(0, depth).map((title, i) => ({
      providerId: ProviderId("example-lists"),
      sourceId,
      externalId: "batch-" + group + "-" + i,
      title,
      content: title,
      contentHash: createHash("sha256").update(title).digest("hex"),
      sourceCreatedAt: instant("12T10:00"),
      sourceUpdatedAt: instant("15T08:55"),
      metadata: {
        scheduledAt: instant(from),
        dueAt: instant(to),
        status: group % 2 ? "withdrawn" : "finished",
      },
    })),
  );
  upsertDocuments(db, docs, {
    documentTemporalProjection: {
      sourceId,
      specs: [
        { slot: "plan", start: "scheduledAt", kind: "event", modality: "asserted", status },
        { slot: "by", start: "dueAt", kind: "deadline", modality: "asserted", status },
      ],
    },
  });
  const count = db
    .prepare(
      "SELECT count(*) FROM document_temporal_projections WHERE source_id=? AND status IN ('completed','cancelled')",
    )
    .pluck()
    .get(sourceId);
  if (count !== docs.length * 2) throw Error("Incomplete history");
  return docs.length;
}

const prompts = [
  ["Good morning.", "press", "van", "cart", "globe", "order", "form"],
  ["What time are the globe handover and the cart pickup?", "cart", "globe"],
  ["When were the van inspection and the press demonstration scheduled?", "press", "van"],
  ["When are the label order and volunteer form due?", "order", "form"],
] as const;
const settings = { rootMaxChars: 2000, excludedSources: [] };
async function capture(db: Database.Database, now: number, query: string, analytics?: AnalyticsDb) {
  const context = directReadPort(KNOWLEDGE_CONTEXT_READS, db);
  let visible: string | undefined;
  const prepare = prepareTurnContext(
    {
      contextErasureGeneration: prepareDecisionPayloadErasureReader(db),
      ownerClock: () => now,
      ownerOrientation: {
        settings: () => settings,
        dataVersion: () => Number(db.prepare("PRAGMA data_version").pluck().get()),
        schedule: (request, signal) => readAnalyticsSchedule(analytics, request, signal),
        read: async (request, signal) => {
          const value = await readOwnerOrientation(context, request, signal);
          const content = typeof value === "string" ? value : value.content;
          visible = typeof content === "string" ? content : content.text;
          return value;
        },
      },
    },
    { kind: "operator" },
    query,
    (name) => name === "brain" || name === "tasks",
    "UTC",
  );
  const view = await prepare!(new AbortController().signal, {
    sessionId: "museum",
    messageId: "greeting",
  });
  const dispatch = view.guardStart?.();
  if (
    !visible ||
    !dispatch?.readSections?.().systemPromptSection.includes(visible) ||
    view.sourcePassages ||
    !dispatch?.()
  )
    throw Error("Missing owner context");
  return visible;
}

type Entry = ReturnType<typeof parse>["units"][number];
const horizon = () => ({ requested: 0, hits: 0, retained: 0, lost: 0 });
export function checklistCounts() {
  return {
    documents: 0,
    liveSlots: 0,
    candidateSlots: 0,
    prompts: 0,
    identical: 0,
    complete: 0,
    rows: 0,
    incorrect: 0,
    duplicates: 0,
    bookingErrors: 0,
    updated: 0,
    neededUpdates: 0,
    withdrawnRefs: 0,
    bytes: 0,
    maxUnits: 0,
    Today: horizon(),
    "This week": horizon(),
  };
}
type Reference = { visible: string; hits: Set<string> };
export function scoreChecklist(
  visible: string,
  eligible: Map<string, Entry>,
  wanted: readonly string[],
  events: Map<string, Source>,
  total: ReturnType<typeof checklistCounts>,
  reference?: Reference,
) {
  const { units, briefSize } = parse(visible);
  const hits = new Set<string>();
  total.prompts++;
  total.bytes += Buffer.byteLength(visible);
  total.maxUnits = Math.max(total.maxUnits, briefSize);
  if (visible === (reference?.visible ?? visible)) total.identical++;
  const prior = total.incorrect + total.duplicates;
  for (const row of units) {
    total.rows++;
    const match = [...eligible].find(
      ([, item]) =>
        row.surface === item.surface &&
        row.when === item.when &&
        row.status === item.status &&
        row.text === item.text &&
        row.links === item.links,
    );
    if (!match) {
      total.incorrect++;
      if ([...events.values()].some((e) => row.links === "source:" + e.id)) total.bookingErrors++;
    } else {
      if (hits.has(match[0])) total.duplicates++;
      hits.add(match[0]);
    }
  }
  if (wanted.some((key) => !eligible.has(key) && !events.has(key))) throw Error("Unknown target");
  const targets = wanted.filter((key) => eligible.has(key));
  if (prior === total.incorrect + total.duplicates && targets.every((key) => hits.has(key)))
    total.complete++;
  for (const key of targets) {
    const item = eligible.get(key)!;
    const h = item.surface === "Today" ? total.Today : total["This week"];
    h.requested++;
    if (hits.has(key)) h.hits++;
    if ((reference?.hits ?? hits).has(key)) {
      if (hits.has(key)) h.retained++;
      else h.lost++;
    }
  }
  return { visible, hits };
}

const diary = "example-diary:museum";

// Each list entry also has two optional sessions on the calendar. The
// first invitation was declined, the second cancelled by its organizer.
// Both can retain active projection slots on a metadata-only update.
// In the two-store version the organizer keeps both sessions and the
// owner declines both. Only the matching document carries this RSVP.
function invitations(db: Database.Database, depth: number, analytics: boolean) {
  const calendar = SourceId(analytics ? diary : "example-diary:workshops");
  const docs = lists.flatMap(([from, to, items], group) =>
    items.slice(0, depth).flatMap((topic, i) =>
      [from, to].map((time, j) => {
        const title = (j ? "Demonstration: " : "Hands-on session: ") + topic;
        const content =
          j && !analytics
            ? "The demonstration room is unavailable. This session has been cancelled."
            : "Please bring an apron. I declined this session while I cover the lending desk.";
        return {
          title,
          content,
          providerId: ProviderId("example-diary"),
          sourceId: calendar,
          externalId: "session-" + group + "-" + i + "-" + j,
          contentHash: createHash("sha256")
            .update(title + content)
            .digest("hex"),
          sourceCreatedAt: instant("10T12:00"),
          sourceUpdatedAt: instant("13T07:15"),
          metadata: {
            documentType: "event",
            scheduledAt: instant(time),
            extra: analytics
              ? {
                  start: instant(time),
                  end: new Date(Date.parse(instant(time)) + 900000).toISOString(),
                  status: "confirmed",
                  selfResponseStatus: "declined",
                }
              : j
                ? { status: "cancelled" }
                : { selfResponseStatus: "declined" },
          },
        };
      }),
    ),
  );
  if (!docs.length) return 0;
  if (analytics) {
    upsertDocuments(db, docs);
    return docs.length;
  }
  upsertDocuments(db, docs, {
    documentTemporalProjection: {
      sourceId: calendar,
      specs: [
        {
          slot: "lesson",
          start: "scheduledAt",
          kind: "appointment",
          modality: "scheduled",
          status: "active",
        },
      ],
    },
  });
  const actual = db
    .prepare<[string], { n: number }>(
      "SELECT COUNT(*) n FROM document_temporal_projections WHERE source_id=? AND status='active'",
    )
    .get(calendar);
  if (actual?.n !== docs.length) throw Error("Missing active sessions");
  return docs.length;
}

export async function checklists(mode: "closed" | "invitations" | "schedule" = "closed") {
  const calendar = mode === "schedule";
  const db = createFreshTestMemoryDatabase();
  const eligible = new Map<string, Entry>();
  const events = new Map<string, Source>();
  const histories = [0, 3, 4, 11, 12].map((depth) => ({ depth, ...checklistCounts() }));
  let now = base - 86400000 * 3;
  function appointment(
    key: string,
    text: string,
    day: string,
    from: string,
    to: string,
    cancel = false,
  ) {
    const saved = writeSource(
      db,
      {
        form: "event",
        source: diary,
        id: key,
        label: text,
        date: instant(day + "T" + from),
        end: instant(day + "T" + to),
        ...(cancel ? { cancelled: true } : {}),
      },
      now,
      events.get(key),
      calendar ? "calendar" : "document",
    );
    events.set(key, saved);
    if (cancel) eligible.delete(key);
    else
      eligible.set(key, {
        text,
        links: "source:" + saved.id,
        status: "scheduled",
        surface: day === "15" ? "Today" : "This week",
        when: "2026-04-" + day + " " + from + "–" + to,
      });
  }
  try {
    appointment("press", "Press demonstration at the ink bench", "15", "08:10", "09:45");
    appointment("van", "Van inspection in garage nine", "14", "13:00", "13:30");
    for (const [id, title, day] of [
      ["order", "Approve label order", "15"],
      ["form", "Return volunteer form", "18"],
    ] as const) {
      const deadline = "2026-04-" + day;
      createOpenLoop(
        db,
        {
          id,
          title,
          confidence: 1,
          importance: 0.8,
          createdByRun: "example-museum",
          origin: "user",
          deadline,
        },
        now,
      );
      eligible.set(id, {
        text: title,
        when: deadline,
        status: "open, due",
        links: "loop:" + id,
        surface: day === "15" ? "Today" : "This week",
      });
    }
    for (const [step, phase] of ["scheduled", "moved", "withdrawn", "rebooked"].entries()) {
      now = base + step * 600000;
      const changed = phase !== "scheduled";
      const cancel = phase === "withdrawn";
      appointment(
        "cart",
        changed ? "Cart pickup at the goods lift" : "Cart pickup at the service door",
        changed ? "17" : "15",
        "13:45",
        "14:15",
        cancel,
      );
      appointment(
        "globe",
        changed ? "Globe handover in gallery three" : "Globe handover in the map room",
        changed ? "15" : "17",
        "14:30",
        "15:00",
        cancel,
      );
      const controls: Reference[] = [];
      for (const total of histories) {
        const clone = new Database(db.serialize());
        let schedule: Awaited<ReturnType<typeof openSchedule>> | undefined;
        try {
          total.documents =
            mode === "closed"
              ? history(clone, total.depth)
              : invitations(clone, total.depth, calendar);
          if (calendar) schedule = await openSchedule(clone, diary, events.size + total.documents);
          const request = { ...settings, now, query: "", timeZone: "UTC", tasks: true };
          const candidates = calendarCandidates(
            clone,
            orientationWindow({
              ...request,
              schedule: await readAnalyticsSchedule(
                schedule?.db,
                request,
                new AbortController().signal,
              ),
            }),
            () => {},
          );
          for (const key of events.keys()) {
            const live = eligible.get(key);
            if (!live) continue;
            total.liveSlots++;
            if (candidates.some((item) => item.refs[0] === live.links && item.text === live.text))
              total.candidateSlots++;
          }
          for (const [i, [query, ...wanted]] of prompts.entries()) {
            const visible = await capture(clone, now, query, schedule?.db);
            const read = scoreChecklist(visible, eligible, wanted, events, total, controls[i]);
            for (const key of ["cart", "globe"] as const) {
              if (cancel && visible.includes("source:" + events.get(key)!.id))
                total.withdrawnRefs++;
              if (changed && !cancel && wanted.some((k) => k === key)) {
                total.neededUpdates++;
                if (read.hits.has(key)) total.updated++;
              }
            }
            if (!total.depth) controls.push(read);
          }
        } finally {
          clone.close();
          await schedule?.close();
        }
      }
    }
    return histories;
  } finally {
    db.close();
  }
}
if (import.meta.main)
  process.stdout.write(
    JSON.stringify(
      await checklists(
        process.argv.includes("--invitations")
          ? "invitations"
          : process.argv.includes("--schedule")
            ? "schedule"
            : "closed",
      ),
      null,
      2,
    ) + "\n",
  );
