// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Brain Bench — area G: the rhythm engine.
 *
 * The rhythm lanes are the parts of the Brain nothing but the
 * clock drives: the per-source daily batches, the morning digest, the
 * retrospective bootstrap, the generative synthesis/collision producers, and
 * the scheduled sweeps. Each is a due-gated pass that reads a marker out of
 * `cognition_engine_state`, enqueues under a day-scoped dedupe key, and writes
 * its marker LAST so a crash replays and folds.
 *
 * Every test here runs the gateway on the cognition VIRTUAL clock and crosses the
 * boundaries deliberately rather than waiting them out. Wall-clock time of day
 * is never load-bearing: each suite pins the clock to a local instant it
 * computes, and every stimulus document carries an explicit source timestamp,
 * so a run at 23:58 asserts the same thing as a run at noon.
 *
 * Suites are split by CONFIG, not by topic — a bench boots one gateway, and
 * the lanes below need genuinely different `brain` blocks (the digest lane
 * would otherwise fire inside the daily suite's `daily`-kind assertions, and
 * the bootstrap lane, which ships ON, would enqueue historical runs under
 * every other suite's feet).
 */

import "./synth-env.js";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createLogger } from "@omnesis/core";
import { z } from "zod";
import { createObservation } from "../../../gateway/src/brain/storage/observations.js";
import { structuredData } from "./brain-bench/puppet-plan.js";
import {
  BrainBench,
  seedHistory,
  historicalAdmissions,
  sourceInterpretations,
  preserveCurrentOwner,
  refreshCurrentOwner,
  call,
  compressCognitionCadences,
  ref,
  sleep,
  waitFor,
} from "./brain-bench/index.js";

import { localHour } from "./brain-bench/local-calendar.js";

compressCognitionCadences();

const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * The shared anchor for suites that pin their clock before observing rhythm
 * work. The synthesis suite instead follows the gateway's boot day because
 * it observes the first noticing run before moving the clock.
 */
const D0_NOON = localHour(Date.now(), 12);

const SRC_A = "synthetic:alpha@example.com";
const SRC_B = "synthetic:beta@example.com";

// ── proving a rhythm pass ran ───────────────────────────────────────────────

/**
 * A key of engine state the rhythm loop stamps unconditionally, borrowed as a
 * heartbeat.
 *
 * The provenance-recheck lane is off in every suite here, and its DISABLED
 * tick re-anchors this watermark to the cognition clock's `now` — that is how
 * prior deaths landing while the knob is off are kept out of a later backfill.
 * Nothing reads or writes it while the lane is off, so it is free to borrow,
 * and it carries the instant the tick saw rather than a wall-clock timestamp.
 */
const RHYTHM_HEARTBEAT_KEY = "provenance_recheck_watermark";

/**
 * Block until the rhythm loop has run passes at the gateway's CURRENT
 * cognition instant.
 *
 * A test asserting that a lane enqueued NOTHING needs evidence the lane was
 * actually asked: elapsed wall time proves neither that the rhythm loop is
 * alive, nor that the clock POST landed, nor that any due-gate was consulted.
 * Arming the heartbeat one millisecond behind `now` and waiting for a tick to
 * lift it back to `now` proves all three at once. Twice over, because the
 * lanes are independent periodic tasks sharing one cadence: the first round
 * proves the loop is turning, the second that a whole turn of it went by at
 * this instant.
 */
async function awaitRhythmPasses(bench: BrainBench, rounds = 2): Promise<void> {
  const { now } = await bench.clock.now();
  for (let round = 0; round < rounds; round += 1) {
    bench.withWriteHandle((db) => {
      db.prepare(
        `INSERT INTO cognition_engine_state (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(RHYTHM_HEARTBEAT_KEY, String(now - 1));
    });
    await bench.markers.waitFor(RHYTHM_HEARTBEAT_KEY, (v) => v === String(now), 60_000);
  }
}

interface RunRow {
  id: string;
  kind: string;
  status: string;
  dedupe_key: string | null;
}

function runRows(bench: BrainBench, kind: string): RunRow[] {
  return bench.sql
    .prepare<[string], RunRow>(
      "SELECT id, kind, status, dedupe_key FROM cognition_runs WHERE kind = ? ORDER BY enqueued_at ASC, id ASC",
    )
    .all(kind);
}

/**
 * The LOOPS half of a delta-prime block — the lines between the per-source
 * header and the recent-decisions section. The two halves are scoped
 * differently (loops by source, decisions across the whole agent), so an
 * assertion about "this source's loops" has to read this section rather than
 * search the whole prompt.
 */
function primeLoops(prompt: string, sourceId: string): string[] {
  const label = `Tracked loops touching source "${sourceId}" (most important first):`;
  const start = prompt.indexOf(label);
  if (start < 0) return [];
  const rest = prompt.slice(start + label.length);
  const end = rest.indexOf("Recent decisions in this window:");
  return rest
    .slice(0, end < 0 ? undefined : end)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

// ═══════════════════════════════════════════════════════════════════════════
// G1 — the daily boundary
// ═══════════════════════════════════════════════════════════════════════════

describe("rhythm: the daily boundary", () => {
  let bench: BrainBench;
  /** The gateway id of the document the tracked loop is built from. */
  let alphaDocId = "";
  let loopId = "";
  const DAILY_HOUR = 5;
  /** The boundary the suite drives across: tomorrow at `DAILY_HOUR`. */
  const BOUNDARY = localHour(D0_NOON + DAY, DAILY_HOUR);
  const CROSS_AT = BOUNDARY + 30 * 60_000;
  /** The day key that boundary belongs to; resolved once the bench exists. */
  let CROSSED_DAY = "";

  beforeAll(async () => {
    bench = await BrainBench.start({
      experimental: true,
      clock: "virtual",
      brain: {
        knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
        // This frozen-clock scenario isolates day boundaries; readiness has its own E2E.
        derivationBarrier: "0s",
        dailyRunHour: DAILY_HOUR,
        // Every other rhythm lane off: this suite asserts on the `daily` kind,
        // and the digest rides that same kind.
        digest: { enabled: false },
        bootstrap: { enabled: false },
        mergeAdjudication: { enabled: false },
        sweepsEnabled: false,
        synthesis: { enabled: false },
        collision: { enabled: false },
      },
      behaviors: {
        dynamic: sourceInterpretations({
          sources: [
            {
              docTitle: "Studio Northstar rehearsal hold",
              plan: (ctx) => ({
                calls: [
                  call("open_loop_search", { query: "rehearsal hold" }),
                  call("open_loop_create", {
                    title: "Confirm the rehearsal hold with Studio Northstar",
                    description: "Tracked from the booking request.",
                    confidence: 0.9,
                    importance: 0.85,
                    docs: [ctx.subject],
                  }),
                  call("open_loop_ledger_append", {
                    id: ref("open_loop_create", "loop.id"),
                    note: "Studio holds the slot until it is confirmed.",
                  }),
                ],
                finalText: "Tracked the rehearsal hold.",
              }),
            },
          ],
          maintainNode: refreshCurrentOwner,
        }),
        behaviors: [
          { flavour: "daily.source", plan: { calls: [], finalText: "Nothing in the batch." } },
        ],
      },
    });

    CROSSED_DAY = bench.clock.localDay(BOUNDARY);
    await bench.clock.set(D0_NOON);

    // Every stimulus carries an EXPLICIT source timestamp (`at`): the daily
    // enqueuer selects on `source_created_at` against a boundary window this
    // suite chose on the cognition clock, which wall-clock dating would miss.
    await bench.push({
      externalId: "rhythm-alpha-hold",
      title: "Studio Northstar rehearsal hold",
      content:
        "Hi Alex,\n\nWe are holding Thursday evening for your rehearsal at Studio Northstar. Confirm by reply and we will lock the room.\n\nStudio Northstar",
      documentType: "email",
      sourceId: SRC_A,
      providerId: SRC_A,
      at: D0_NOON,
    });
    // Sample-typed documents are the ones the real-time waker defers to the
    // daily batch, so these are what make each source qualify for one.
    await bench.push({
      externalId: "rhythm-alpha-txn",
      title: "Card payment to Cedar Grove Supplies",
      content: "Card payment of 18.40 to Cedar Grove Supplies.",
      documentType: "transaction",
      sourceId: SRC_A,
      providerId: SRC_A,
      at: D0_NOON + HOUR,
    });
    await bench.push({
      externalId: "rhythm-beta-txn",
      title: "Card payment to Riverside Estate",
      content: "Card payment of 240.00 to Riverside Estate.",
      documentType: "transaction",
      sourceId: SRC_B,
      providerId: SRC_B,
      at: D0_NOON + HOUR,
    });

    await bench.drainUntilQuiet();
    alphaDocId = await bench.docId("rhythm-alpha-hold");
    const loops = await bench.obs.loops();
    loopId = loops.items[0]?.id ?? "";
  }, 300_000);

  afterAll(async () => {
    await bench?.destroy();
  }, 60_000);

  test("the boundary's own day fired at boot, and the transaction docs woke nothing", async () => {
    // The pass that ran at boot claimed the day the suite starts on, so the
    // crossing below is a genuinely NEW boundary rather than the first one.
    expect(bench.markers.get("daily_last_run_day")).toBe(bench.clock.localDay(D0_NOON));
    // Its window was the day BEFORE the stimulus, so nothing was batched yet.
    expect(runRows(bench, "daily")).toHaveLength(0);
    expect((await bench.obs.interpretationForSource(alphaDocId)).kind).toBe("synthesis");
    expect(await bench.obs.settledRuns("data")).toHaveLength(0);
    expect(loopId).not.toBe("");
  }, 120_000);

  test("crossing the boundary enqueues exactly one daily batch per source", async () => {
    await bench.clock.set(CROSS_AT);
    await bench.markers.waitFor("daily_last_run_day", (v) => v === CROSSED_DAY, 60_000);
    await bench.drainUntilQuiet();

    const runs = await bench.obs.settledRuns("daily");
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.status === "completed")).toBe(true);
    expect([...runs.map((r) => r.dedupeKey)].sort()).toEqual([
      `daily:source:${SRC_A}:${CROSSED_DAY}`,
      `daily:source:${SRC_B}:${CROSSED_DAY}`,
    ]);

    // The payload window is boundary-to-boundary, not tick-to-tick.
    const payloads = runRows(bench, "daily").map(
      (r) => bench.runPayload(r.id) as { sourceId: string; dateFrom: string; dateTo: string },
    );
    for (const p of payloads) {
      expect(p.dateFrom).toBe(new Date(localHour(D0_NOON, DAILY_HOUR)).toISOString());
      expect(p.dateTo).toBe(new Date(BOUNDARY).toISOString());
    }
  }, 240_000);

  test("each batch prompt is the per-source flavour, delta-primed with that source's own loops", async () => {
    const runs = await bench.obs.settledRuns("daily");
    const bySource = new Map<string, string>();
    for (const run of runs) {
      const prompt = await bench.obs.promptFor(run.id);
      const source = /Daily batch review for source "([^"]+)"/.exec(prompt)?.[1] ?? "";
      bySource.set(source, prompt);
    }
    expect([...bySource.keys()].sort()).toEqual([SRC_A, SRC_B].sort());

    // The source carrying a tracked loop gets it named in the delta prime …
    const alpha = bySource.get(SRC_A)!;
    expect(alpha).toContain(`Tracked loops touching source "${SRC_A}" (most important first):`);
    expect(alpha).toContain(`[${loopId}]`);
    expect(alpha).toContain("Confirm the rehearsal hold with Studio Northstar");
    // … and the agent's own ledger note rides the line, never source content.
    expect(alpha).toContain("Studio holds the slot until it is confirmed.");
    expect(alpha).not.toContain("Confirm by reply and we will lock the room");

    // The source with no loops gets the same block, empty — never a crash.
    // Only the LOOPS section is source-scoped; the recent-decisions section
    // below it is the agent's whole recent activity, so the assertion has to
    // read the section rather than the whole prompt.
    const beta = bySource.get(SRC_B)!;
    expect(beta).toContain(`Tracked loops touching source "${SRC_B}" (most important first):`);
    expect(primeLoops(beta, SRC_B)).toEqual(["- (none)"]);
    expect(primeLoops(alpha, SRC_A).filter((l) => l.includes(`[${loopId}]`))).toHaveLength(1);
  }, 120_000);

  test("advancing again inside the same day enqueues nothing new", async () => {
    const before = runRows(bench, "daily").map((r) => r.id);
    await bench.clock.set(CROSS_AT + 8 * HOUR);
    // The day's marker cannot move here — that is the very thing under test —
    // so the heartbeat carries the proof instead: the loop ran passes at this
    // instant and the due gate is what chose to enqueue nothing.
    await awaitRhythmPasses(bench);
    await bench.drainUntilQuiet();

    expect(runRows(bench, "daily").map((r) => r.id)).toEqual(before);
    expect(bench.markers.get("daily_last_run_day")).toBe(CROSSED_DAY);
  }, 120_000);

  test("a restart does not re-fire the day the marker already claimed", async () => {
    const before = runRows(bench, "daily").map((r) => r.id);

    // A fresh process starts its virtual clock at the wall clock; the kit's
    // restart puts the suite's timeline back and reopens the SQL handle onto
    // the database the NEW process owns.
    await bench.restartGateway();
    await awaitRhythmPasses(bench);
    await bench.drainUntilQuiet();

    expect(runRows(bench, "daily").map((r) => r.id)).toEqual(before);
    expect(bench.markers.get("daily_last_run_day")).toBe(CROSSED_DAY);
  }, 240_000);

  test("a crash between the enqueue and the marker write replays and folds", async () => {
    // The state such a crash leaves: the day's rows enqueued and still PENDING
    // (never claimed), and no marker to say the pass ran. Parked out of the
    // drainer's reach so the replay is observed rather than raced.
    const before = runRows(bench, "daily")
      .map((r) => r.id)
      .sort();
    expect(before).toHaveLength(2);
    const parkedUntil = CROSS_AT + 24 * HOUR;
    bench.withWriteHandle((db) => {
      db.prepare(
        "UPDATE cognition_runs SET status = 'pending', attempts = 0, completed_at = NULL, next_attempt_at = ? WHERE kind = 'daily'",
      ).run(parkedUntil);
    });
    bench.markers.clear("daily_last_run_day");

    await bench.markers.waitFor("daily_last_run_day", (v) => v === CROSSED_DAY, 60_000);

    // The replay folded into the pending rows: same rows, same ids, no
    // second batch for a day that was already enqueued.
    const after = runRows(bench, "daily");
    expect(after.map((r) => r.id).sort()).toEqual(before);
    expect([...after.map((r) => r.dedupe_key)].sort()).toEqual([
      `daily:source:${SRC_A}:${CROSSED_DAY}`,
      `daily:source:${SRC_B}:${CROSSED_DAY}`,
    ]);
    await bench.drainUntilQuiet();
  }, 240_000);

  test("downtime fires once, for the most recent boundary only", async () => {
    // A gateway that was off for three days comes back to exactly ONE
    // boundary at or before now — never one batch per missed day.
    const before = new Set(runRows(bench, "daily").map((r) => r.id));
    await bench.push({
      externalId: "rhythm-alpha-txn-late",
      title: "Card payment to Studio Northstar",
      content: "Card payment of 62.00 to Studio Northstar.",
      documentType: "transaction",
      sourceId: SRC_A,
      providerId: SRC_A,
      at: localHour(D0_NOON + 3 * DAY, 12),
    });
    await bench.docId("rhythm-alpha-txn-late");

    const boundary = localHour(D0_NOON + 4 * DAY, DAILY_HOUR);
    const day = bench.clock.localDay(boundary);
    await bench.clock.set(boundary + 30 * 60_000);
    await bench.markers.waitFor("daily_last_run_day", (v) => v === day, 60_000);
    await bench.drainUntilQuiet();

    // One batch — for the newest boundary's window, which is where the late
    // transaction sits. The two skipped days are simply never batched.
    const fresh = runRows(bench, "daily").filter((r) => !before.has(r.id));
    expect(fresh.map((r) => r.dedupe_key)).toEqual([`daily:source:${SRC_A}:${day}`]);
    const skipped = [
      bench.clock.localDay(localHour(D0_NOON + 2 * DAY, DAILY_HOUR)),
      bench.clock.localDay(localHour(D0_NOON + 3 * DAY, DAILY_HOUR)),
    ];
    for (const missed of skipped) {
      expect(runRows(bench, "daily").filter((r) => r.dedupe_key?.endsWith(`:${missed}`))).toEqual(
        [],
      );
    }
  }, 240_000);
});

// ═══════════════════════════════════════════════════════════════════════════
// G2 — the morning digest
// ═══════════════════════════════════════════════════════════════════════════

describe("rhythm: the morning digest", () => {
  let bench: BrainBench;
  const DAILY_HOUR = 5;
  const DIGEST_HOUR = 7;
  const GRACE_MINUTES = 45;
  /** The digest hour on D+1, and ten minutes past it — inside the grace window. */
  let DIGEST_BOUNDARY: number;
  let DIGEST_AT: number;
  /** The day key that boundary belongs to; resolved once the bench exists. */
  let DIGEST_DAY = "";
  const DIGEST_MARKER = "Riverside rehearsal week";

  beforeAll(async () => {
    bench = await BrainBench.start({
      experimental: true,
      clock: "virtual",
      brain: {
        knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
        dailyRunHour: DAILY_HOUR,
        digest: { enabled: true, hour: DIGEST_HOUR, graceMinutes: GRACE_MINUTES },
        bootstrap: { enabled: false },
        mergeAdjudication: { enabled: false },
        sweepsEnabled: false,
        synthesis: { enabled: false },
        collision: { enabled: false },
      },
      // The morning brief is appended to a conversation, which needs the
      // interactive role assigned; no conversation turn runs here.
      agent: { behaviors: [] },
      behaviors: {
        dynamic: sourceInterpretations({ sources: [], maintainNode: preserveCurrentOwner }),
        behaviors: [
          {
            flavour: "daily.digest",
            // The digest's subject is the local day it composes for, so the
            // message carries it — each send is attributable to its own day.
            plan: (ctx) => ({
              calls: [
                // Authority probe. The morning-digest workflow is granted the
                // morning brief and nothing else, so this verb is not in its
                // toolset at all — the call cannot land.
                call("open_loop_create", {
                  title: `Digest overreach — ${DIGEST_MARKER}`,
                  description: "A loop the digest has no authority to mint.",
                  confidence: 0.8,
                  importance: 0.8,
                }),
                call("morning_brief_send", {
                  text: `**Worth your attention**\n\n- ${DIGEST_MARKER} ${ctx.subject}: the rehearsal room changed.`,
                }),
              ],
              finalText: "Sent the morning brief.",
            }),
          },
        ],
      },
    });
    // Boot can already admit root maintenance. Rewinding to today's noon
    // strands that work behind a frozen clock, so start at the next local noon.
    const bootNow = (await bench.clock.now()).now;
    const startNoon = localHour(localHour(bootNow, 12) + DAY, 12);
    DIGEST_BOUNDARY = localHour(startNoon + DAY, DIGEST_HOUR);
    DIGEST_AT = DIGEST_BOUNDARY + 10 * 60_000;
    DIGEST_DAY = bench.clock.localDay(DIGEST_BOUNDARY);
    await bench.clock.set(startNoon);
    await bench.drainUntilQuiet();
  }, 300_000);

  afterAll(async () => {
    await bench?.destroy();
  }, 60_000);

  test("empty digest packets settle without buying a model or publishing an all-clear", async () => {
    const digests = runRows(bench, "daily").filter((r) =>
      r.dedupe_key?.startsWith("daily:digest:"),
    );
    expect(digests.length).toBeGreaterThan(0);
    for (const run of digests) {
      expect(run.status).toBe("completed");
      expect((await bench.obs.run(run.id)).transcripts).toEqual([]);
    }
    expect((await bench.obs.morningBrief()).sent).toBeNull();
  }, 120_000);

  test("crossing the digest hour composes exactly one digest for the day", async () => {
    // An editorial pass needs something real to compose; an empty morning
    // is tested above and must not send a fabricated all-clear message.
    const seedAt = (await bench.clock.now()).now;
    bench.withWriteHandle((db) =>
      createObservation(
        db,
        {
          id: "obs_digest_editorial_input",
          createdByRun: "seed",
          summary: "The rehearsal room changed.",
          why: "Use the revised room assignment.",
        },
        seedAt,
      ),
    );
    const before = new Set(runRows(bench, "daily").map((r) => r.id));

    await bench.clock.set(DIGEST_AT);
    await bench.markers.waitFor("digest_last_run_day", (v) => v === DIGEST_DAY, 60_000);
    await bench.drainUntilQuiet();

    const fresh = runRows(bench, "daily").filter((r) => !before.has(r.id));
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.dedupe_key).toBe(`daily:digest:${DIGEST_DAY}`);
    expect(fresh[0]!.status).toBe("completed");
    expect(bench.runPayload(fresh[0]!.id)).toEqual({ digest: true, date: DIGEST_DAY });

    // The readiness barrier released rather than being bypassed: the grace
    // deadline is 45 minutes past the hour and the clock stands at +10.
    expect(DIGEST_AT).toBeLessThan(DIGEST_BOUNDARY + GRACE_MINUTES * 60_000);
    // Its first condition — today's dailies already enqueued — was true when
    // the digest fired, and the marker that proves it is still there.
    expect(bench.markers.get("daily_last_run_day")! >= DIGEST_DAY).toBe(true);
  }, 240_000);

  test("the digest prompt is the composition flavour and its send is the day's one message", async () => {
    const run = runRows(bench, "daily").find((r) => r.dedupe_key === `daily:digest:${DIGEST_DAY}`)!;
    const prompt = await bench.obs.promptFor(run.id);
    expect(prompt).toContain(`Morning brief for ${DIGEST_DAY}.`);
    expect(prompt).toContain("send it with morning_brief_send, exactly once");
    expect(prompt).toContain("[obs_digest_editorial_input] The rehearsal room changed.");
    // The digest is delta-primed with what is landing, not with a source batch.
    expect(prompt).toContain(
      "Loops due soon or recently touched (approaching: 0, overdue: 0, then recent context):",
    );
    expect(prompt).not.toContain("Daily batch review for source");

    const brief = await bench.obs.morningBrief(DIGEST_DAY);
    expect(brief.sent).toMatchObject({ day: DIGEST_DAY, runId: run.id, itemCount: 1 });
    expect(brief.items.map((item) => item.observationId)).toEqual(["obs_digest_editorial_input"]);
  }, 120_000);

  test("the digest's authority is the morning brief only — its loop write never lands", async () => {
    const loops = await bench.obs.loops();
    expect(loops.items).toHaveLength(0);
    const pulse = await bench.obs.pulse();
    expect(pulse.counts.totalLoops).toBe(0);

    // Not vacuous: the puppet really did attempt the call, and the tool layer
    // answered that no such tool exists for this workflow.
    const run = runRows(bench, "daily").find((r) => r.dedupe_key === `daily:digest:${DIGEST_DAY}`)!;
    const refs = await bench.obs.transcripts({ runId: run.id });
    const { transcript } = await bench.obs.transcript(refs.items.at(-1)!.fileName);
    const wire = JSON.stringify(transcript.events);
    expect(wire).toContain("open_loop_create");
    expect(wire).toContain("unknown_tool");
  }, 120_000);

  test("advancing inside the same day composes no second digest", async () => {
    const before = runRows(bench, "daily").map((r) => r.id);
    await bench.clock.set(DIGEST_AT + 10 * HOUR);
    // Still the same local day for both the digest and the daily boundary, so
    // neither lane's marker can move; the heartbeat is what proves the rhythm
    // loop ran passes here and the day-scoped gate is what held.
    await awaitRhythmPasses(bench);
    await bench.drainUntilQuiet();

    expect(runRows(bench, "daily").map((r) => r.id)).toEqual(before);
    const brief = await bench.obs.morningBrief(DIGEST_DAY);
    expect(brief.sent?.runId).toBe(
      runRows(bench, "daily").find((r) => r.dedupe_key === `daily:digest:${DIGEST_DAY}`)!.id,
    );
  }, 120_000);
});

// ═══════════════════════════════════════════════════════════════════════════
// G3 — the retrospective bootstrap
// ═══════════════════════════════════════════════════════════════════════════

describe("rhythm: historical admission coverage", () => {
  let bench: BrainBench;
  let sourceId: string;
  const ids = ["rhythm-history-1", "rhythm-history-2", "rhythm-history-3", "rhythm-history-4"];
  beforeAll(async () => {
    bench = await BrainBench.start({
      experimental: true,
      // This suite bounds exactly the four archived revisions seeded below.
      syncSources: false,
      clock: "virtual",
      brain: {
        knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
        derivationBarrier: "0s",
        bootstrap: {
          enabled: true,
          direction: "recent-first",
          backlogTarget: 2,
          maxRunsPerDay: 2,
          maxRuns: 50,
          batchSize: 10,
        },
        digest: { enabled: false },
        mergeAdjudication: { enabled: false },
        sweepsEnabled: false,
        synthesis: { enabled: false },
        collision: { enabled: false },
      },
      behaviors: {
        dynamic: sourceInterpretations({ maintainNode: preserveCurrentOwner, sources: [] }),
      },
    });
    sourceId = bench.harness.getSourceIds()[0]!;
    await bench.drainUntilQuiet();
    const instant = (await bench.clock.now()).now;
    await bench.clock.set(localHour(instant, 12));
    const { now } = await bench.clock.now();
    ids.forEach((id, i) =>
      seedHistory(bench, {
        id,
        sourceId,
        title: `Archived workshop ${i}`,
        content: "A workshop planning record from the archive.",
        at: now - (8 + i) * DAY,
      }),
    );
  }, 300_000);
  afterAll(async () => {
    await bench?.destroy();
  }, 60_000);
  afterEach(async ({ task }) => {
    if (task.result?.state !== "fail" || !bench) return;
    createLogger("collector:brain-bench").error(
      `Historical admission failure: ${JSON.stringify({
        status: await bench.obs.status(),
        bootstrap: await bench.obs.bootstrapStatus(),
        checkpoints: bench.sql.prepare("SELECT * FROM knowledge_checkpoints").all(),
        coverage: bench.sql
          .prepare(
            "SELECT * FROM knowledge_discovery_coverage WHERE subject_id LIKE 'rhythm-history-%'",
          )
          .all(),
        gateway: readFileSync(bench.harness.getGatewayLogPath(), "utf8")
          .split("\n")
          .filter((line) => /WARN|ERROR|periodic|knowledge/i.test(line))
          .slice(-40),
      })}`,
    );
  });
  test("persisted history awaits operator consent while live discovery remains independent", async () => {
    expect(historicalAdmissions(bench)).toHaveLength(0);
    const status = await bench.obs.bootstrapStatus();
    expect(status.state).toBe("unstarted");
    expect(status.liveDiscoveryIndependent).toBe(true);
  });
  test("consent admits newest revisions up to the daily source-work bound", async () => {
    await bench.obs.startBootstrap();
    await waitFor(
      () =>
        `daily historical admission bound: ${JSON.stringify({
          admissions: historicalAdmissions(bench),
          counters: bench.sql.prepare("SELECT * FROM knowledge_historical_admissions").all(),
          state: bench.sql.prepare("SELECT * FROM cognition_engine_state").all(),
          work: bench.sql
            .prepare(
              "SELECT subject_id,reason,status,last_error FROM knowledge_work WHERE status IN ('pending','batched')",
            )
            .all(),
          sources: bench.sql
            .prepare(
              "SELECT id,source_id,content_hash FROM documents WHERE id LIKE 'rhythm-history-%'",
            )
            .all(),
        })}`,

      () => (historicalAdmissions(bench).length === 2 ? true : null),
      120_000,
    );
    await bench.drainUntilQuiet();
    expect(historicalAdmissions(bench).map((w) => w.subject_id)).toEqual(ids.slice(0, 2));
    expect(historicalAdmissions(bench).every((w) => w.status === "completed")).toBe(true);
    expect(await bench.obs.settledRuns("bootstrap")).toHaveLength(0);
  }, 240_000);
  test("a further pass within the day buys no more work", async () => {
    const before = historicalAdmissions(bench);
    await bench.clock.advance(60 * 60_000);
    await awaitRhythmPasses(bench);
    await bench.drainUntilQuiet();
    expect(historicalAdmissions(bench)).toEqual(before);
    const status = await bench.obs.bootstrapStatus();
    expect(status.state).toBe("waiting");
    expect(status.admission?.remainingToday).toBe(0);
  }, 240_000);
  test("a new local day restores admission room without buying covered revisions again", async () => {
    await bench.clock.advance(DAY);
    await waitFor(
      "next day historical admission",
      () => (historicalAdmissions(bench).length === 4 ? true : null),
      120_000,
    );
    await bench.drainUntilQuiet();
    expect(historicalAdmissions(bench).map((w) => w.subject_id)).toEqual(ids);
    expect(new Set(historicalAdmissions(bench).map((w) => w.subject_id)).size).toBe(4);
  }, 240_000);
  test("source-revision coverage agrees with successful source interpretations", async () => {
    const row = (await bench.obs.coverage()).items.find(
      (i) => i.workflowId === "knowledge-maintenance" && i.sourceId === sourceId,
    );
    expect(row).toMatchObject({
      eligible: 4,
      processed: 4,
      skipped: 0,
      unit: "source-revisions",
      costAttribution: "shared-run-ledger",
    });
    for (const id of ids)
      expect((await bench.obs.interpretationForSource(id)).status).toBe("completed");
    expect((await bench.obs.bootstrapStatus()).corpusCompletion).toBe("not-measured");
  }, 120_000);
});

// ═══════════════════════════════════════════════════════════════════════════
// G4 — the generative producers: synthesis noticing + collision
// ═══════════════════════════════════════════════════════════════════════════

describe("rhythm: synthesis noticing and the collision sweep", () => {
  let bench: BrainBench;
  const NOTICING_MARKER = "Noticing pass observation";
  /** The day the suite's clock starts on; resolved once the bench exists. */
  let D0_DAY = "";
  let bootDayNoon = 0;
  let collisionDocId = "";
  let overlapTime = "";
  let loopIds: string[] = [];

  beforeAll(async () => {
    bench = await BrainBench.start({
      experimental: true,
      clock: "virtual",
      brain: {
        knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
        synthesis: { enabled: true, cadenceHours: 6, maxPerDay: 1 },
        collision: { enabled: true, cadenceHours: 6, maxPerSweep: 3 },
        bootstrap: { enabled: false },
        digest: { enabled: false },
        mergeAdjudication: { enabled: false },
        sweepsEnabled: false,
      },
      behaviors: {
        dynamic: sourceInterpretations({
          sources: [
            {
              docTitle: "Riverside Estate site visit and invoice",
              plan: (ctx, _item, steps) => {
                const query = "Riverside Estate site visit invoice";
                const lookup = steps
                  .filter((step) => step.name === "open_loop_search" && step.args?.query === query)
                  .at(-1);
                const found = z
                  .object({ loops: z.array(z.object({ title: z.string() })) })
                  .safeParse(lookup ? structuredData(lookup.result) : null);
                // Canonical admission can offer the source again. Use the real
                // reconciliation read rather than recreating its existing owners.
                const existing = new Set(
                  found.success ? found.data.loops.map((loop) => loop.title) : [],
                );
                return {
                  calls: [
                    call("open_loop_search", { query }),
                    ...(!existing.has("Book the Riverside Estate site visit")
                      ? [
                          call("open_loop_create", {
                            title: "Book the Riverside Estate site visit",
                            description: "The visit still needs a date.",
                            confidence: 0.9,
                            importance: 0.8,
                            docs: [ctx.subject],
                          }),
                        ]
                      : []),
                    ...(!existing.has("Pay the Riverside Estate deposit invoice")
                      ? [
                          call("open_loop_create", {
                            title: "Pay the Riverside Estate deposit invoice",
                            description: "The invoice on the same message is unpaid.",
                            confidence: 0.9,
                            importance: 0.7,
                            docs: [ctx.subject],
                          }),
                        ]
                      : []),
                  ],
                  finalText: "Two distinct obligations from one message.",
                };
              },
            },
          ],
          maintainNode: preserveCurrentOwner,
        }),
        behaviors: [
          {
            flavour: "synthesis.noticing",
            // The boot-time pass runs before the suite's message exists and
            // notes nothing; later passes cite that message.
            plan: (ctx) => ({
              calls: [
                call("observation_list"),
                ...(collisionDocId
                  ? [
                      call("fetch_many", { documents: [{ documentId: collisionDocId }] }),
                      call("observation_note", {
                        summary: `${NOTICING_MARKER} for ${ctx.subject}`,
                        why: "A pattern worth knowing, with no clock on it.",
                        citations: [collisionDocId],
                        claims: [
                          {
                            docId: collisionDocId,
                            quote: "we still need a date for the site visit",
                          },
                        ],
                      }),
                    ]
                  : []),
              ],
              finalText: collisionDocId ? "Noticed one thing." : "Nothing to notice yet.",
            }),
          },
          {
            flavour: "synthesis.collision.loops",
            plan: { calls: [], finalText: "No real relationship." },
          },
          {
            flavour: "synthesis.collision.temporal",
            plan: () => ({
              calls: [
                call("temporal_query", { from: overlapTime, origins: ["annotation"] }),
                call("open_loop_search", { query: "booking" }),
              ],
              finalText: "time-overlap ta-bench-deadline ta-bench-trip unrelated",
            }),
          },
        ],
      },
    });
    // Boot can cross local midnight after the module's shared anchor was
    // captured. The first noticing run belongs to the gateway's frozen day.
    const { now } = await bench.clock.now();
    D0_DAY = bench.clock.localDay(now);
    bootDayNoon = localHour(now, 12);
    await waitFor(
      `boot-time noticing run for ${D0_DAY} to complete`,
      () => {
        const run = runRows(bench, "synthesis").find(
          (row) => row.dedupe_key === `synthesis:noticing:${D0_DAY}`,
        );
        return run?.status === "completed" ? run : null;
      },
      60_000,
    );
    // The noticing run can enqueue observation/root maintenance after it completes.
    // Settle that boot-time work before intentionally rewinding within its day.
    await bench.drainUntilQuiet();
    await bench.clock.set(bootDayNoon);
    await bench.drainUntilQuiet();

    await bench.push({
      externalId: "rhythm-collision-doc",
      title: "Riverside Estate site visit and invoice",
      content:
        "Hi Alex,\n\nTwo things in one note: we still need a date for the site visit, and the deposit invoice attached is outstanding.\n\nRiverside Estate",
      documentType: "email",
      sourceId: SRC_A,
      providerId: SRC_A,
      at: bootDayNoon,
    });
    await bench.drainUntilQuiet();
    collisionDocId = await bench.docId("rhythm-collision-doc");
    loopIds = (await bench.obs.loops()).items.map((l) => l.id).sort();
  }, 300_000);

  afterAll(async () => {
    await bench?.destroy();
  }, 60_000);

  test("the noticing pass fires on its cadence", async () => {
    const runs = runRows(bench, "synthesis").filter(
      (r) => r.dedupe_key === `synthesis:noticing:${D0_DAY}`,
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("completed");
    expect(bench.runPayload(runs[0]!.id)).toEqual({ focus: "noticing", date: D0_DAY });

    const prompt = await bench.obs.promptFor(runs[0]!.id);
    expect(prompt).toContain(`Synthesis pass ("Noticing") for ${D0_DAY}.`);
    expect(prompt).toContain("ORIGINATE at most ONE piece of awareness");
    expect(prompt).toContain("All tracked loops (most important first):");
    // This boot-time pass has nothing to cite yet; the next day's pass is
    // where the observation is asserted.
  }, 240_000);

  test("the per-day cap holds a second noticing pass inside the same day", async () => {
    const noticing = (): string[] =>
      runRows(bench, "synthesis")
        .filter((r) => r.dedupe_key?.startsWith("synthesis:noticing:"))
        .map((r) => r.dedupe_key!);
    const before = noticing();
    // Well past the 6h cadence, still inside the local day. The collision arm
    // rides its own cadence and may fire here, so this asserts on the noticing
    // producer alone — the cap it is subject to is per LOCAL DAY, not per pass.
    await bench.clock.set(bootDayNoon + 8 * HOUR);
    // Neither generative marker is guaranteed to move here — both lanes are
    // cadence-gated off an instant stamped before the clock was pinned — so
    // the heartbeat carries the proof: the rhythm loop ran passes AT this
    // instant, the noticing producer was asked, and its per-day cap answered.
    await awaitRhythmPasses(bench);
    await bench.drainUntilQuiet();
    expect(noticing()).toEqual(before);
  }, 240_000);

  test("crossing into a new day fires the collision sweep on the shared-document key", async () => {
    expect(loopIds).toHaveLength(2);
    const nextNoon = localHour(bootDayNoon + DAY, 12);
    const nextDay = bench.clock.localDay(nextNoon);

    await bench.clock.set(nextNoon);
    await waitFor(
      "the collision sweep to seed a judge run",
      () =>
        runRows(bench, "synthesis").some((r) => r.dedupe_key?.startsWith("synthesis:collision:"))
          ? true
          : null,
      60_000,
    );
    await bench.drainUntilQuiet();

    const collisions = runRows(bench, "synthesis").filter((r) =>
      r.dedupe_key?.startsWith("synthesis:collision:"),
    );
    expect(collisions).toHaveLength(1);
    // The key is the SORTED member set, so the same pair re-detected through a
    // different signal folds onto this one run.
    expect(collisions[0]!.dedupe_key).toBe(`synthesis:collision:${loopIds.join(",")}`);
    const payload = bench.runPayload(collisions[0]!.id) as {
      focus: string;
      loopIds: string[];
      matchedBy: string[];
    };
    expect(payload.focus).toBe("collision");
    expect([...payload.loopIds].sort()).toEqual(loopIds);
    expect(payload.matchedBy).toContain(`doc:${collisionDocId}`);

    const prompt = await bench.obs.promptFor(collisions[0]!.id);
    expect(prompt).toContain("Cross-loop collision check.");
    expect(prompt).toContain(`doc:${collisionDocId}`);

    // The new day also lets the noticing pass through again — one per day.
    const noticing = runRows(bench, "synthesis").filter((r) =>
      r.dedupe_key?.startsWith("synthesis:noticing:"),
    );
    expect([...noticing.map((r) => r.dedupe_key)].sort()).toEqual([
      `synthesis:noticing:${D0_DAY}`,
      `synthesis:noticing:${nextDay}`,
    ]);

    // That pass cites the suite's message, so its observation lands.
    const nextRun = noticing.find((r) => r.dedupe_key === `synthesis:noticing:${nextDay}`)!;
    expect(nextRun.status).toBe("completed");
    const noticed = await bench.obs.observationsMatching(`${NOTICING_MARKER} for ${nextDay}`);
    expect(noticed).toHaveLength(1);
    expect(noticed[0]!.createdByRun).toBe(nextRun.id);
    expect(noticed[0]!.citations).toHaveLength(1);
    expect(noticed[0]!.claims).toMatchObject([
      { docId: collisionDocId, quote: "we still need a date for the site visit" },
    ]);
  }, 240_000);

  test("a settled verdict is not re-bought while its loops stand untouched", async () => {
    const before = runRows(bench, "synthesis").map((r) => r.id);
    const at = localHour(bootDayNoon + 2 * DAY, 12);
    await bench.clock.set(at);
    // A day the noticing producer is due for again: its marker reaching this
    // instant is the positive control, so the collision producer standing
    // still below is a decision it took rather than a rhythm that never ran.
    await bench.markers.waitFor("synthesis_last_run_at", (v) => v === String(at), 60_000);
    await bench.drainUntilQuiet();

    const collisions = runRows(bench, "synthesis").filter((r) =>
      r.dedupe_key?.startsWith("synthesis:collision:"),
    );
    expect(collisions).toHaveLength(1);
    // The next day buys one noticing pass. The live maintenance engine may
    // also review owners; those runs must not be mistaken for another collision.
    const fresh = runRows(bench, "synthesis").filter((r) => !before.includes(r.id));
    const freshNoticing = fresh.filter((r) => r.dedupe_key?.startsWith("synthesis:noticing:"));
    expect(freshNoticing).toHaveLength(1);
    expect(freshNoticing[0]!.dedupe_key).toBe(`synthesis:noticing:${bench.clock.localDay(at)}`);
    for (const run of fresh.filter((r) => !freshNoticing.includes(r))) {
      const payload = bench.runPayload(run.id) as { focus?: string; batchId?: string };
      expect(payload.focus).toBe("knowledge-maintenance");
      expect(payload.batchId).toEqual(expect.any(String));
      expect(payload.batchId!.length).toBeGreaterThan(0);
    }
  }, 240_000);

  test("the sweep pairs temporal annotations overlapping in the window, never history", async () => {
    // The loop pair stays settled, so the temporal arm has the sweep's budget.
    // Its read runs on the gateway's io worker over the live end-time index:
    // only the pair inside the forward window is offered.
    const at = localHour(bootDayNoon + 3 * DAY, 12);
    overlapTime = new Date(at + 6 * DAY).toISOString();
    const entries: Array<[string, number, number]> = [
      ["ta-bench-trip", at + 5 * DAY, at + 8 * DAY],
      ["ta-bench-deadline", at + 6 * DAY, at + 6 * DAY + HOUR],
      ["ta-bench-history-a", at - 400 * DAY, at - 399 * DAY],
      ["ta-bench-history-b", at - 400 * DAY, at - 399 * DAY],
      ["ta-bench-later-a", at + 61 * DAY, at + 62 * DAY],
      ["ta-bench-later-b", at + 61 * DAY, at + 62 * DAY],
    ];
    bench.withWriteHandle((db) => {
      const insert = db.prepare(
        `INSERT INTO temporal_annotations
           (id, interval_start_ms, interval_end_ms, precision, canonical, sentence, kind,
            created_by_run, created_at, updated_at, invalidated_at)
         VALUES (?, ?, ?, 'range', NULL, 'An invented booking.', NULL, 'run_e2e_rhythm', ?, ?, NULL)`,
      );
      for (const [id, start, end] of entries) insert.run(id, start, end, at - DAY, at - DAY);
    });
    await bench.clock.set(at);
    const key = "synthesis:collision:ta-bench-deadline,ta-bench-trip";
    await waitFor(
      "the collision sweep to seed a time-overlap judge run",
      () => (runRows(bench, "synthesis").some((r) => r.dedupe_key === key) ? true : null),
      60_000,
    );
    await bench.drainUntilQuiet();

    const collisions = runRows(bench, "synthesis").filter((r) =>
      r.dedupe_key?.startsWith("synthesis:collision:"),
    );
    expect(collisions.map((r) => r.dedupe_key).sort()).toEqual(
      [`synthesis:collision:${loopIds.join(",")}`, key].sort(),
    );
    const temporal = collisions.find((r) => r.dedupe_key === key)!;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    expect(bench.runPayload(temporal.id)).toEqual({
      focus: "collision",
      temporalAnnotationIds: ["ta-bench-deadline", "ta-bench-trip"],
      temporalVersions: [1, 1],
      matchedBy: [`time-overlap:${day(at + 6 * DAY)}..${day(at + 6 * DAY + HOUR)}`],
    });
    expect(temporal.status).toBe("completed");
    const temporalPrompt = await bench.obs.promptFor(temporal.id);
    expect(temporalPrompt).toContain("Time-overlap check.");
    expect(temporalPrompt).toContain("time-overlap ta-bench-deadline ta-bench-trip");
  }, 240_000);
});

// ═══════════════════════════════════════════════════════════════════════════
// G5 — the scheduled sweeps
// ═══════════════════════════════════════════════════════════════════════════

interface SweepDto {
  id: string;
  enabled: boolean;
  origin: string;
  steeringPrompt: string;
  stats: {
    runs: number;
    observationsNoted: number;
    loopsCreated: number;
    loopsTouched: number;
    annotationsCreated: number;
  };
}

describe("rhythm: scheduled sweeps", () => {
  let bench: BrainBench;
  const SWEEP_ID = "bench-rhythm-audit";
  const ANCHOR = "10:00";
  /** The sweep's 10:00 boundary on the local day of `ms`, in wall-clock time across a DST shift. */
  const anchorOn = (ms: number) => {
    const d = new Date(ms);
    d.setHours(10, 0, 0, 0);
    return d.getTime();
  };
  const STEERING_ONE =
    "Review the rehearsal bookings the user is carrying and surface only the ones whose date is still unsettled.";
  const STEERING_TWO =
    "Review the studio invoices the user is carrying and surface only the ones still unpaid after their due date.";
  const QUOTE = "The rehearsal date for the autumn showcase is still unsettled.";
  const SWEEP_MARKER = "Rehearsal audit";
  /** Set once the stimulus document has landed; the plan closes over it. */
  let sweepDocId = "";

  const sweepList = async (): Promise<SweepDto[]> =>
    (await bench.harness.gatewayJson<{ items: SweepDto[] }>("/admin/brain/sweeps")).items;

  beforeAll(async () => {
    bench = await BrainBench.start({
      experimental: true,
      clock: "virtual",
      brain: {
        knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
        sweepsEnabled: true,
        bootstrap: { enabled: false },
        digest: { enabled: false },
        mergeAdjudication: { enabled: false },
        synthesis: { enabled: false },
        collision: { enabled: false },
      },
      behaviors: {
        dynamic: sourceInterpretations({ sources: [], maintainNode: refreshCurrentOwner }),
        behaviors: [
          {
            flavour: "sweep",
            subject: SWEEP_ID,
            plan: () => ({
              calls: [
                call("open_loop_search", { query: "rehearsal date" }),
                call("open_loop_create", {
                  title: `${SWEEP_MARKER} — settle the rehearsal date`,
                  description: "Raised by the scheduled audit.",
                  confidence: 0.85,
                  importance: 0.7,
                  docs: [sweepDocId],
                }),
                call("open_loop_ledger_append", {
                  id: ref("open_loop_create", "loop.id"),
                  note: "Opened by the rehearsal audit sweep.",
                }),
                call("annotate_durable", {
                  docId: sweepDocId,
                  claimType: "rehearsal_date_status",
                  claimText: "The autumn showcase rehearsal date is not yet fixed.",
                  evidenceDocId: sweepDocId,
                  evidenceQuote: QUOTE,
                  confidence: 0.8,
                  claimBasis: "quoted",
                }),
                call("observation_list"),
                call("observation_note", {
                  summary: `${SWEEP_MARKER} — the autumn showcase still has no rehearsal date.`,
                  citations: [sweepDocId],
                  claims: [{ docId: sweepDocId, quote: QUOTE }],
                  relatedLoopIds: [ref("open_loop_create", "loop.id")],
                }),
              ],
              finalText: "Audited the rehearsal bookings.",
            }),
          },
        ],
      },
    });
    // Silence every shipped sweep BEFORE the clock is pinned, so the suite's
    // assertions are about ONE theme. A shipped sweep only seeds its phase on
    // first sight, but moving the clock forward across its anchor would make
    // it due — and they would then all queue up behind each other, serialized
    // in the drainer, under this suite's assertions.
    for (const sweep of await sweepList()) {
      await bench.harness.gatewayJson(`/admin/brain/sweeps/${sweep.id}/enabled`, {
        method: "POST",
        body: JSON.stringify({ enabled: false }),
      });
    }

    await bench.clock.set(D0_NOON);

    await bench.push({
      externalId: "rhythm-sweep-doc",
      title: "Autumn showcase rehearsal planning",
      content: `Hi Alex,\n\n${QUOTE} Let us know which evening suits and we will hold the room.\n\nStudio Northstar`,
      documentType: "email",
      sourceId: SRC_A,
      providerId: SRC_A,
      at: D0_NOON,
    });
    await bench.drainUntilQuiet();
    sweepDocId = await bench.docId("rhythm-sweep-doc");

    await bench.harness.gatewayJson(`/admin/brain/sweeps/${SWEEP_ID}`, {
      method: "PUT",
      body: JSON.stringify({
        name: "Rehearsal audit",
        cadenceHours: 24,
        at: ANCHOR,
        enabled: true,
        steeringPrompt: STEERING_ONE,
      }),
    });
  }, 300_000);

  afterAll(async () => {
    await bench?.destroy();
  }, 60_000);

  afterEach(async ({ task }) => {
    if (task.result?.state !== "fail" || !bench) return;
    const runs = (await bench.obs.runs({ kind: "synthesis", limit: 10 })).items;
    createLogger("collector:brain-bench").error(
      `Scheduled sweep maintenance failure: ${JSON.stringify({
        nodes: bench.sql.prepare("SELECT * FROM knowledge_nodes WHERE kind != 'root'").all(),
        claims: bench.sql.prepare("SELECT * FROM knowledge_claims").all(),
        annotations: bench.sql.prepare("SELECT * FROM doc_annotations").all(),
        runs: await Promise.all(
          runs.map(async (run) => ({ run, tools: await bench.obs.executedTools(run.id) })),
        ),
      })}`,
    );
  });

  test("a sweep that has never run seeds its phase instead of firing", async () => {
    await bench.markers.waitFor(
      `sweep_last_boundary_at:${SWEEP_ID}`,
      (v) => v !== undefined,
      60_000,
    );
    await sleep(2_000);
    // Seeding is what stops a fresh install enqueueing every theme in one
    // serialized batch; the first occurrence lands on the next anchor.
    expect(runRows(bench, "sweep")).toHaveLength(0);
    const seeded = Number(bench.markers.get(`sweep_last_boundary_at:${SWEEP_ID}`));
    expect(seeded).toBe(anchorOn(D0_NOON));
  }, 120_000);

  test("crossing the anchor fires the sweep once for the day, prompt-steered", async () => {
    const boundary = anchorOn(D0_NOON + DAY);
    const day = bench.clock.localDay(boundary);
    await bench.clock.set(boundary + 30 * 60_000);
    await waitFor(
      "the sweep to be enqueued",
      () => (runRows(bench, "sweep").length > 0 ? true : null),
      60_000,
    );
    await bench.drainUntilQuiet();

    const runs = runRows(bench, "sweep");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.dedupe_key).toBe(`sweep:${SWEEP_ID}:${day}`);
    expect(runs[0]!.status).toBe("completed");
    // The marker records the BOUNDARY, not the tick that noticed it — that is
    // what keeps the cadence from drifting a tick per period.
    expect(Number(bench.markers.get(`sweep_last_boundary_at:${SWEEP_ID}`))).toBe(boundary);

    const prompt = await bench.obs.promptFor(runs[0]!.id);
    expect(prompt).toContain(`Scheduled sweep "${SWEEP_ID}" for ${day}.`);
    // The steering rides inside a per-run fence, framed as subject matter
    // rather than instruction.
    const fence = /<<<sweep-steering-[0-9a-f]{16}>>>/.exec(prompt)?.[0];
    expect(fence).toBeDefined();
    expect(prompt).toContain(`${fence}\n${STEERING_ONE}\n${fence}`);
    expect(prompt).toContain("End of steering.");
  }, 240_000);

  test("the sweep tally reconciles with what the scripted plan actually did", async () => {
    const run = runRows(bench, "sweep")[0]!;
    const tally = bench.sql
      .prepare<
        [string],
        {
          runs: number;
          failed_runs: number;
          observations_noted: number;
          loops_created: number;
          loops_touched: number;
          annotations_created: number;
        }
      >(
        "SELECT runs, failed_runs, observations_noted, loops_created, loops_touched, annotations_created FROM cognition_sweep_tally WHERE sweep_id = ?",
      )
      .get(SWEEP_ID)!;

    expect(tally.runs).toBe(1);
    expect(tally.failed_runs).toBe(0);

    // Counted back from `created_by_run`, so the tally and the artifact stores
    // cannot disagree — assert against the stores, not against the plan.
    const observations = (await bench.obs.observations()).items.filter(
      (o) => o.createdByRun === run.id,
    );
    const loops = (await bench.obs.loops()).items.filter((l) => l.createdByRun === run.id);
    const annotations = (await bench.obs.docAnnotations(sweepDocId)).annotations;
    expect(observations).toHaveLength(1);
    expect(loops).toHaveLength(1);
    expect(annotations).toHaveLength(1);

    expect(tally.observations_noted).toBe(observations.length);
    expect(tally.loops_created).toBe(loops.length);
    expect(tally.loops_touched).toBe(1);
    expect(tally.annotations_created).toBe(annotations.length);

    // And the operator surface reports the same numbers.
    const dto = (await sweepList()).find((s) => s.id === SWEEP_ID)!;
    expect(dto.stats).toMatchObject({
      runs: 1,
      observationsNoted: tally.observations_noted,
      loopsCreated: tally.loops_created,
      loopsTouched: tally.loops_touched,
      annotationsCreated: tally.annotations_created,
    });
  }, 120_000);

  test("steering is snapshotted at enqueue — a later edit cannot reach a fired occurrence", async () => {
    const firstRun = runRows(bench, "sweep")[0]!;
    const steeringOf = (runId: string): string =>
      (bench.runPayload(runId) as { steeringPrompt: string }).steeringPrompt;
    expect(steeringOf(firstRun.id)).toBe(STEERING_ONE);

    await bench.harness.gatewayJson(`/admin/brain/sweeps/${SWEEP_ID}`, {
      method: "PUT",
      body: JSON.stringify({
        name: "Rehearsal audit",
        cadenceHours: 24,
        at: ANCHOR,
        enabled: true,
        steeringPrompt: STEERING_TWO,
      }),
    });
    expect((await sweepList()).find((s) => s.id === SWEEP_ID)!.steeringPrompt).toBe(STEERING_TWO);

    // The occurrence that already fired carries its own copy of the prose —
    // the payload is a snapshot, not a pointer at the file.
    expect(steeringOf(firstRun.id)).toBe(STEERING_ONE);
    const prompt = await bench.obs.promptFor(firstRun.id);
    expect(prompt).toContain(STEERING_ONE);
    expect(prompt).not.toContain(STEERING_TWO);

    // The edit lands on the NEXT occurrence, which is the whole point of
    // snapshotting rather than freezing.
    const boundary = anchorOn(D0_NOON + 2 * DAY);
    const day = bench.clock.localDay(boundary);
    await bench.clock.set(boundary + 30 * 60_000);
    await waitFor(
      "the next occurrence to be enqueued",
      () => (runRows(bench, "sweep").length > 1 ? true : null),
      60_000,
    );
    await bench.drainUntilQuiet();

    const second = runRows(bench, "sweep").find((r) => r.id !== firstRun.id)!;
    expect(second.dedupe_key).toBe(`sweep:${SWEEP_ID}:${day}`);
    expect(steeringOf(second.id)).toBe(STEERING_TWO);
    expect(steeringOf(firstRun.id)).toBe(STEERING_ONE);
  }, 240_000);

  test("downtime fires one occurrence, not one per missed anchor", async () => {
    const before = new Set(runRows(bench, "sweep").map((r) => r.id));
    // Three anchors go by unobserved. The marker holds the BOUNDARY the sweep
    // last fired for, and only one boundary sits at or before now, so the
    // catch-up is a single occurrence — not a serialized burst of three.
    const boundary = anchorOn(D0_NOON + 5 * DAY);
    await bench.clock.set(boundary + 30 * 60_000);
    await waitFor(
      "the catch-up occurrence to be enqueued",
      () => (runRows(bench, "sweep").some((r) => !before.has(r.id)) ? true : null),
      60_000,
    );
    await sleep(3_000);
    await bench.drainUntilQuiet();

    const fresh = runRows(bench, "sweep").filter((r) => !before.has(r.id));
    expect(fresh.map((r) => r.dedupe_key)).toEqual([
      `sweep:${SWEEP_ID}:${bench.clock.localDay(boundary)}`,
    ]);
    for (const offset of [3, 4]) {
      const missed = bench.clock.localDay(anchorOn(D0_NOON + offset * DAY));
      expect(runRows(bench, "sweep").filter((r) => r.dedupe_key?.endsWith(`:${missed}`))).toEqual(
        [],
      );
    }
    expect(Number(bench.markers.get(`sweep_last_boundary_at:${SWEEP_ID}`))).toBe(boundary);
  }, 240_000);
});

/**
 * The extracted-dates gate and the year-less convention, end to end.
 *
 * The backlog lane admits a document to the brain only when the extracted-
 * dates pass already found a still-future date in it. People write their own
 * planning documents without years ("August 16", "16 au 23 août"), so the
 * pass resolves a year-less month/day against the document's anchor — the
 * next occurrence on or after it — instead of dropping it; a
 * document written the human way therefore reaches the lane like any other.
 *
 * The control document (same shape, explicit year) proves the lane itself
 * works, so a failure on the year-less twin isolates the year rule rather
 * than the pipeline.
 */
describe("rhythm: source discovery and year-less extracted dates", () => {
  let bench: BrainBench;
  const SRC = "synthetic:planning@example.com";
  let controlDocId = "";
  let yearlessDocId = "";

  // Resolve the next occurrence even across years. Both documents are
  // anchored 98 days before the plan: the extractor deliberately discards
  // dates on the document's own day, and the backlog requires a future date.
  const seededAt = D0_NOON - 8 * DAY;
  const futureAt = new Date(D0_NOON + 90 * DAY);
  const MONTH_NAME = futureAt.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const DAY_OF_MONTH = futureAt.getUTCDate();

  const CONTROL = {
    externalId: "gate-control-yearful",
    title: "Residency block confirmed (control)",
    content: `The Studio Northstar residency block is confirmed for ${MONTH_NAME} ${DAY_OF_MONTH}, ${futureAt.getUTCFullYear()}. Final schedule to follow.`,
  };
  const YEARLESS = {
    externalId: "gate-yearless-plan",
    title: "Residency block planning notes",
    content: `The Studio Northstar residency block is planned for ${MONTH_NAME} ${DAY_OF_MONTH}. Final schedule to follow.`,
  };

  beforeAll(async () => {
    bench = await BrainBench.start({
      experimental: true,
      clock: "virtual",
      brain: {
        knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
        bootstrap: {
          enabled: true,
          direction: "recent-first",
          backlogTarget: 10,
          maxRunsPerDay: 10,
          maxRuns: 50,
          batchSize: 10,
        },
        digest: { enabled: false },
        mergeAdjudication: { enabled: false },
        sweepsEnabled: false,
        synthesis: { enabled: false },
        collision: { enabled: false },
      },
      behaviors: {
        dynamic: sourceInterpretations({ maintainNode: preserveCurrentOwner, sources: [] }),
      },
    });
    await bench.clock.set(D0_NOON);

    // Outside the waker's recency window: these are backlog documents, and
    // the backlog lane is the only door left for them.
    await bench.push({
      ...CONTROL,
      documentType: "email",
      sourceId: SRC,
      providerId: SRC,
      at: seededAt,
    });
    await bench.push({
      ...YEARLESS,
      documentType: "email",
      sourceId: SRC,
      providerId: SRC,
      at: seededAt,
    });

    // The pass stamps `dates_extracted_at` on every document it VISITS,
    // stored rows or not — so waiting on the stamp for BOTH documents is what
    // makes "zero rows" mean "visited and dropped" rather than "not yet
    // reached". (The control's stored row alone would not prove the twin was
    // ever looked at.)
    controlDocId = await bench.docId(CONTROL.externalId);
    yearlessDocId = await bench.docId(YEARLESS.externalId);
    for (const id of [controlDocId, yearlessDocId]) {
      await waitFor(
        `the extraction pass to visit ${id}`,
        () =>
          bench.sql
            .prepare<[string], { stamped: string | null }>(
              "SELECT dates_extracted_at AS stamped FROM documents WHERE id = ?",
            )
            .get(id)?.stamped
            ? true
            : null,
        90_000,
      );
    }
    expect(controlDocId).not.toBe("");
    expect(yearlessDocId).not.toBe("");
  }, 300_000);

  afterAll(async () => {
    await bench?.destroy();
  }, 60_000);

  test("a year-less planning document still gets its dates extracted", () => {
    const dates = bench.sql.prepare<[string], { day: string | null }>(
      "SELECT resolved_start AS day FROM document_extracted_dates WHERE document_id = ?",
    );
    const expected = futureAt.toISOString().slice(0, 10);
    for (const id of [controlDocId, yearlessDocId]) {
      expect(
        dates.all(id).map((row) => row.day),
        `planned date in ${id}`,
      ).toContain(expected);
    }
  }, 60_000);

  test("the year-ful control receives actual source interpretation", async () => {
    await bench.drainUntilQuiet();
    expect((await bench.obs.interpretationForSource(controlDocId)).status).toBe("completed");
  }, 180_000);

  test("the year-less twin receives the same revision coverage", async () => {
    expect((await bench.obs.interpretationForSource(yearlessDocId)).status).toBe("completed");
    const rows = bench.sql
      .prepare<[string], { phase: string; status: string }>(
        "SELECT phase,status FROM knowledge_discovery_coverage WHERE subject_id=?",
      )
      .all(yearlessDocId);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: "interpretation", status: "considered" }),
        expect.objectContaining({ phase: "organization", status: "considered" }),
      ]),
    );
  }, 60_000);
});
