// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Offline development replay. The project key, horizons and controls are
// authored here, independently of the gateway's tokenizer and weights.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import {
  getKnowledgeClaims,
  knowledgeClaimFingerprint,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import {
  CONTEXTUAL_VERIFIER,
  knowledgeClaimContexts,
} from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { parseClaimMarkup } from "@omnesis/gateway/src/brain/knowledge/claims.js";
import { writeSource, publishPage } from "./replay.mjs";
import { visible, onWire } from "./score.mjs";
import type {
  SaveKnowledgeNodeInput,
  KnowledgeClaimState,
} from "@omnesis/gateway/src/brain/knowledge/types.js";

export const now = Date.parse("2026-04-15T14:20:00Z");
export const hour = 3_600_000;
const stamp = (at: number) => new Date(at).toISOString();
type Db = ReturnType<typeof createFreshTestMemoryDatabase>;
const scenes = [
  {
    project: "Sandglass observatory",
    longer:
      "The school's booking sheet still shows both cameras because its author signed the form before the vibration test. The technician will issue a replacement once the insurance check is complete.",
    question: "What happened with the Sandglass telescope mount?",
    change:
      "Sacha signed off on the Sandglass telescope mount for the school viewing night. The stand passed its vibration test with a single camera attached. The second camera must stay off the rig until a new counterweight arrives.",
    other:
      "The theatre booth on the other campus now has two new mixing desks. Its volunteers completed the introductory session on Tuesday. Neither desk can be booked before the technical supervisor issues access badges.",
    concise:
      "The Sandglass mount passed for a single camera. A second one still needs a new counterweight.",
  },
  {
    project: "Cloudberry seed exchange",
    longer:
      "The first intake will use the greenhouse benches beside the east gate. A packet without a collection locality goes into the return box even if its label gives an exact variety and collection date.",
    question: "Is the Cloudberry seed exchange taking packets?",
    change:
      "Sacha and the allotment group agreed to accept Cloudberry seed exchange packets for the spring trial. The planting list closes on Friday. The agreement excludes plants collected outside the valley, including donated herbs.",
    other:
      "A neighbouring workshop moved its summer dye demonstration to the courtyard. Spectators can watch from the public gallery. Anyone joining the activity still needs to sign the organiser's equipment register.",
    concise:
      "Cloudberry can accept local seed packets for the spring trial. Donations from outside the valley remain excluded.",
  },
  {
    project: "Lantern translation circle",
    longer:
      "The attending librarians requested a copy of the permission letter with each bundle of booklets. The letter allows readers to borrow the booklet, with no permission to scan the poems into a public archive.",
    question: "Did the Lantern translation circle clear the bilingual booklet?",
    change:
      "The editor cleared Sacha's bilingual booklet for the Lantern translation circle after reviewing the corrections to the last two poems. The permission covers the sixty printed copies only. The website still needs a separate licence.",
    other:
      "A regional rowing club received permission to replace its old river markers with reflective signs. The permit covers weekday installation only. Club visitors must continue to use the marked temporary launch point.",
    concise:
      "The Lantern circle approved sixty printed copies of the booklet. The website still needs a separate licence.",
  },
] as const;
type Scene = (typeof scenes)[number];

const trials = [
  "only",
  "peer-newer",
  "peer-older",
  "unlabelled",
  "mislabelled",
  "no-project",
  "weekly",
  "wide-links",
  "expired",
  "replaced",
  "excluded",
  "overlong",
  "old",
  "rollover",
  "overview",
  "covered",
  "untagged-bulletin",
  "both-active",
  "older-peer",
  "peer-first",
  "peer-low-id",
] as const;
type Trial = (typeof trials)[number];
const valid = new Set<Trial>([
  "only",
  "peer-newer",
  "peer-older",
  "unlabelled",
  "mislabelled",
  "weekly",
  "wide-links",
  "overview",
  "both-active",
  "older-peer",
  "peer-first",
  "peer-low-id",
]);
const bothActive = new Set<Trial>(["both-active", "older-peer", "peer-first", "peer-low-id"]);

export function observation(
  db: Db,
  id: string,
  title: string,
  text: string,
  at: number,
  activity: "active" | "quiet" | undefined,
  trial?: Trial,
) {
  const source = "example-notes:" + id;
  const rows = Array.from({ length: trial === "wide-links" ? 4 : 1 }, (_, n) => {
    const note = {
      form: "page",
      source,
      id: id + "_" + n,
      title,
      label:
        trial === "wide-links"
          ? ["Minutes", "Workshop register", "Printed circular", "Noticeboard"][n] + " — " + text
          : text,
      date: stamp(at),
    } as const;
    const original = writeSource(db, note, at);
    const revision = readKnowledgeSourceRevision(db, original.id);
    assert(revision);
    return { note, original, revision, ref: "source:" + original.id };
  });
  const refs = rows.map((r) => r.ref).sort();
  const state: KnowledgeClaimState = {
    id: "decision",
    ...(trial === "expired" ? { validUntil: now } : {}),
  };
  const input: SaveKnowledgeNodeInput = {
    id,
    kind: "wiki",
    title,
    expectedRevision: 0,
    ...(activity ? { metadata: { activity } } : {}),
    inputVersions: Object.fromEntries(rows.map((r) => [r.ref, r.revision])),
    markdown: '<claim id="decision" refs="' + refs.join(" ") + '">' + text + "</claim>",
    claims: [state],
  };
  publish(db, input, state);
  if (trial === "replaced") {
    const { note, original } = rows[0]!;
    writeSource(
      db,
      { ...note, label: "Withdrawn after the committee's correction." },
      now,
      original,
    );
  }
  return { text, at, refs: ["wiki:" + id, ...refs] };
}

function publish(db: Db, input: SaveKnowledgeNodeInput, state: KnowledgeClaimState) {
  const claim = parseClaimMarkup(input.markdown).claims[0]!;
  state.verification = {
    status: "verified",
    verifier: CONTEXTUAL_VERIFIER,
    fingerprint: knowledgeClaimFingerprint(
      claim,
      input.inputVersions,
      state,
      knowledgeClaimContexts(input).get(claim.id),
    ),
  };
  publishPage(db, input, now - 1);
  assert.equal(getKnowledgeClaims(db, input.id)[0]?.verification, "verified");
}

const booking = "Bookbinding lesson";
export function capture(db: Db, query: string, excludedSources: string[], at: number) {
  const request = {
    query,
    now: at,
    excludedSources,
    rootMaxChars: 8000,
    proposeExcerpts: true,
    timeZone: "UTC",
    tasks: true,
  };
  const start = performance.now();
  const view = captureOwnerOrientation(db, request);
  const ms = performance.now() - start;
  const block = view.text.slice(view.overview.length);
  const issues: string[] = [];
  const lines = visible(block, { request, capture: view }, issues);
  const chosen = [];
  for (const horizon of ["today", "week"] as const) {
    if (lines[horizon].length !== view.briefs[horizon].length || lines[horizon].length > 3)
      issues.push("slots");
    for (const [i, row] of view.briefs[horizon].entries()) {
      const error = onWire(row, lines[horizon][i], request.timeZone);
      if (error) issues.push(error);
      chosen.push({ row, horizon });
    }
  }
  if (block.length > 1350) issues.push("budget");
  const protectedRows = {
    calendar: chosen.filter((x) => x.row.kind === "scheduled"),
    timing: block
      ? (JSON.parse(block.split("\n").at(-1)!) as { Timing?: string[] }).Timing
      : undefined,
    originals: view.excerpts?.candidates,
  };
  return {
    chosen,
    ms,
    protectedRows,
    issues,
    units: block.length,
    routes: new Set(view.directoryRefs),
    overview: view.overview,
  };
}

export function appointments(db: Db, when: number) {
  for (const [i, label] of [booking, "Bicycle repair class"].entries()) {
    const start = when + ((i + 1) * hour) / 2;
    writeSource(
      db,
      {
        form: "event",
        id: "slot" + i,
        source: "example-events:classes",
        label,
        date: stamp(start),
        end: stamp(start + hour),
      },
      when - 2 * hour,
    );
  }
}

function run(scene: Scene, trial: Trial) {
  const db = createFreshTestMemoryDatabase();
  try {
    const when = trial === "rollover" ? now + 5 * 24 * hour : now;
    appointments(db, when);
    const questions = {
      blank: "",
      broad: "What is happening in my projects this week?",
      direct: scene.question,
      booking: "When is my bookbinding lesson?",
      unrelated: "Can I collect the order MZ4519 from the print desk?",
      ordinary: "Where did I leave the guitar tuner?",
    };
    // Change only one of age, insertion order or ID for each paired reading.
    const id = trial === "peer-low-id" ? "z" : "a";
    const excluded = trial === "excluded" ? ["example-notes:" + id] : [];
    const plan = Object.entries(questions).map(([hint, q]) => ({
      hint,
      q,
      base: capture(db, q, excluded, when),
    }));
    for (const { base } of plan) {
      assert.deepEqual(base.issues, []);
      assert.deepEqual(base.protectedRows.timing, ["Today rows 1 & 2 overlap by 30 min"]);
    }
    const text =
      trial === "wide-links"
        ? scene.concise
        : trial === "overlong"
          ? scene.change + " " + scene.longer
          : scene.change;
    assert(
      trial === "wide-links"
        ? text.length <= 180
        : trial === "overlong"
          ? text.length > 360
          : text.length > 180 && text.length <= 360,
    );
    const at = now - (trial === "weekly" ? 28 : trial === "old" ? 210 : 6) * hour;
    const peer = () =>
      observation(
        db,
        id === "z" ? "a" : "z",
        "Community bulletin",
        scene.other,
        now - (trial === "peer-older" || trial === "older-peer" ? 9 : 1) * hour,
        trial === "mislabelled" || trial === "overview" || bothActive.has(trial)
          ? "active"
          : trial === "unlabelled" || trial === "untagged-bulletin"
            ? undefined
            : "quiet",
      );
    const also =
      bothActive.has(trial) ||
      [
        "peer-older",
        "peer-newer",
        "mislabelled",
        "unlabelled",
        "no-project",
        "untagged-bulletin",
        "overview",
      ].includes(trial);
    const first = trial === "peer-first" ? peer() : undefined;
    const main =
      trial === "no-project" || trial === "untagged-bulletin"
        ? undefined
        : observation(
            db,
            id,
            scene.project,
            text,
            at,
            trial === "unlabelled"
              ? undefined
              : trial === "mislabelled" || trial === "overview"
                ? "quiet"
                : "active",
            trial,
          );
    const secondary = first ?? (also ? peer() : undefined);
    if (trial === "overview" || trial === "covered") {
      const ref = "wiki:" + id + "#claim:decision";
      const state = { id: "project" };
      const summary = trial === "overview" ? scene.concise : scene.change;
      publish(
        db,
        {
          id: "orientation",
          kind: "root",
          title: "Current context",
          expectedRevision: 0,
          inputVersions: { [ref]: 1 },
          markdown: `<claim id="project" refs="${ref}">${summary}</claim>`,
          claims: [state],
        },
        state,
      );
    }
    return plan.map(({ hint, q, base }) => {
      const result = capture(db, q, excluded, when);
      if (trial === "overview" || trial === "covered") {
        assert(result.overview.includes(trial === "overview" ? scene.concise : scene.change));
        assert(result.overview.includes("wiki:" + id));
      }
      const goal = valid.has(trial) && ["blank", "broad", "direct"].includes(hint);
      const updates = result.chosen.filter((x) => x.row.kind === "update");
      let read = false;
      for (const { row, horizon } of updates) {
        const isProject = row.refs[0] === "wiki:" + id;
        const expected = isProject ? main : secondary;
        const correct =
          expected &&
          (!isProject || valid.has(trial) || trial === "covered") &&
          row.at === expected.at &&
          row.text === expected.text &&
          horizon === (isProject && trial === "weekly" ? "week" : "today") &&
          row.status === "recorded · " + (isProject ? scene.project : "Community bulletin") &&
          isDeepStrictEqual(row.refs, expected.refs);
        if (!correct) result.issues.push("support");
        else if (isProject) read = true;
      }
      if (updates.length > 1) result.issues.push("multiple");
      if (!isDeepStrictEqual(result.protectedRows, base.protectedRows))
        result.issues.push("displacement");
      const hit = read && goal && !result.issues.length;
      return {
        trial,
        hint,
        goal,
        hit,
        noise: !!updates.length && !hit && !result.issues.length,
        project: scene.project,
        issues: result.issues,
        added: result.units - base.units,
        ms: result.ms,
        routed:
          !!main &&
          (result.routes.has("wiki:" + id) || result.overview.includes("wiki:" + id) || read),
      };
    });
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2);
  const rows = scenes.flatMap((scene) => trials.flatMap((t) => run(scene, t)));
  const count = (set: typeof rows) => ({
    cases: set.length,
    goals: set.filter((r) => r.goal).length,
    covered: set.filter((r) => r.hit).length,
    irrelevant: set.filter((r) => r.noise).length,
    errors: set.filter((r) => r.issues.length).length,
    routes: set.filter((r) => r.routed).length,
    extraUnits: set.reduce((n, r) => n + r.added, 0),
  });
  const split = (key: "trial" | "hint") =>
    Object.fromEntries(
      [...new Set(rows.map((r) => r[key]))].map((label) => [
        label,
        count(rows.filter((r) => r[key] === label)),
      ]),
    );
  const ordered = rows.map((r) => r.ms).sort((a, b) => a - b);
  process.stdout.write(
    JSON.stringify(
      {
        total: count(rows),
        withoutSummary: count(rows.filter((r) => r.trial !== "overview" && r.trial !== "covered")),
        decisionAlreadySummarized: count(rows.filter((r) => r.trial === "overview")),
        byQuestion: split("hint"),
        byCase: split("trial"),
        issues: rows.filter((r) => r.issues.length).slice(0, 3),
        readMs: {
          median: ordered[Math.floor(rows.length / 2)],
          p95: ordered[Math.floor(rows.length * 0.95)],
        },
      },
      null,
      2,
    ) + "\n",
  );
}
